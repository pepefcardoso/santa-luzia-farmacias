import "server-only";
import { parse } from "csv-parse/sync";
import { sanitizeCsvCell } from "@/modules/inventory/dto";

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024; // 5 MB (fits 6 MB Server Action body limit)
export const MAX_IMPORT_ROWS = 20_000;

export type CsvEncoding = "utf-8" | "windows-1252";
export type CsvDelimiter = ";" | "," | "\t";

export class ImportValidationError extends Error {
  readonly code:
    | "EMPTY_FILE"
    | "FILE_TOO_LARGE"
    | "TOO_MANY_ROWS"
    | "INVALID_CSV";

  constructor(code: ImportValidationError["code"], message: string) {
    super(message);
    this.name = "ImportValidationError";
    this.code = code;
  }
}

/**
 * Strips UTF-8 BOM, attempts strict UTF-8 decoding (`fatal: true`),
 * and falls back to `windows-1252` (Latin-1) (F2-06 AC-10).
 */
export function decodeCsvBuffer(buffer: Buffer): {
  text: string;
  encoding: CsvEncoding;
} {
  let slice = buffer;
  if (
    slice.byteLength >= 3 &&
    slice[0] === 0xef &&
    slice[1] === 0xbb &&
    slice[2] === 0xbf
  ) {
    slice = slice.subarray(3);
  }

  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    return { text: decoder.decode(slice), encoding: "utf-8" };
  } catch {
    const fallback = new TextDecoder("windows-1252");
    return { text: fallback.decode(slice), encoding: "windows-1252" };
  }
}

/**
 * Detects delimiter (`;`, `,`, or `\t`) by counting unquoted occurrences on the first non-empty line.
 */
export function detectCsvDelimiter(text: string): CsvDelimiter {
  const firstLine =
    text
      .split(/\r?\n/)
      .find((line) => line.trim().length > 0) ?? "";

  let inQuotes = false;
  const counts: Record<CsvDelimiter, number> = { ";": 0, ",": 0, "\t": 0 };

  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i]!;
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === ";") counts[";"] += 1;
      else if (ch === ",") counts[","] += 1;
      else if (ch === "\t") counts["\t"] += 1;
    }
  }

  if (counts[";"] >= counts[","] && counts[";"] >= counts["\t"] && counts[";"] > 0) {
    return ";";
  }
  if (counts["\t"] > counts[","] && counts["\t"] > counts[";"]) {
    return "\t";
  }
  return ",";
}

export interface ParsedCsvResult {
  encoding: CsvEncoding;
  delimiter: CsvDelimiter;
  headers: string[];
  rows: Array<{ rowNo: number; record: Record<string, string> }>;
}

/**
 * Validates size/row limits and parses a CSV buffer into header-keyed string records (AC-10, AC-19).
 */
export function parseCsvBuffer(buffer: Buffer): ParsedCsvResult {
  if (buffer.byteLength === 0) {
    throw new ImportValidationError("EMPTY_FILE", "O arquivo CSV está vazio.");
  }
  if (buffer.byteLength > MAX_IMPORT_BYTES) {
    throw new ImportValidationError(
      "FILE_TOO_LARGE",
      "O arquivo CSV excede o limite máximo de 5 MB.",
    );
  }

  const { text, encoding } = decodeCsvBuffer(buffer);
  const delimiter = detectCsvDelimiter(text);

  let rawRecords: string[][];
  try {
    rawRecords = parse(text, {
      delimiter,
      bom: true,
      relax_column_count: true,
      skip_empty_lines: true,
      trim: true,
    }) as string[][];
  } catch {
    throw new ImportValidationError(
      "INVALID_CSV",
      "Não foi possível interpretar o arquivo CSV. Verifique aspas e delimitadores.",
    );
  }

  if (rawRecords.length < 2) {
    throw new ImportValidationError(
      "EMPTY_FILE",
      "O arquivo CSV precisa conter cabeçalho e pelo menos uma linha de dados.",
    );
  }

  const dataRowCount = rawRecords.length - 1;
  if (dataRowCount > MAX_IMPORT_ROWS) {
    throw new ImportValidationError(
      "TOO_MANY_ROWS",
      `O arquivo excede o limite máximo de ${MAX_IMPORT_ROWS.toLocaleString("pt-BR")} linhas (${dataRowCount.toLocaleString("pt-BR")} encontradas).`,
    );
  }

  const headerRow = rawRecords[0] ?? [];
  const seenHeaders = new Map<string, number>();
  const headers = headerRow.map((h, idx) => {
    const base = h.trim() || `coluna_${idx + 1}`;
    const count = seenHeaders.get(base) ?? 0;
    seenHeaders.set(base, count + 1);
    return count === 0 ? base : `${base}_${count + 1}`;
  });

  const rows: Array<{ rowNo: number; record: Record<string, string> }> = [];
  for (let i = 1; i < rawRecords.length; i++) {
    const cells = rawRecords[i] ?? [];
    const record: Record<string, string> = {};
    for (let col = 0; col < headers.length; col++) {
      record[headers[col]!] = (cells[col] ?? "").trim();
    }
    rows.push({ rowNo: i + 1, record });
  }

  return { encoding, delimiter, headers, rows };
}

export type PriceColumnFormat = "pt-br" | "dot-decimal";

/**
 * Determines column price format: if ANY non-empty value in the column contains `,`,
 * format is `pt-br` (`.` thousands, `,` decimal); otherwise `.` is decimal (F2-06 AC-11).
 */
export function detectPriceColumnFormat(
  values: readonly (string | undefined)[],
): PriceColumnFormat {
  for (const val of values) {
    if (val && val.includes(",")) {
      return "pt-br";
    }
  }
  return "dot-decimal";
}

/**
 * Parses a price string into integer centavos using PURE string arithmetic (never float, AC-11).
 * Accepts `0` (product enters as `draft`). Rejects negatives, > 2 decimal places, and ambiguous values.
 */
export function parsePriceTextToCents(
  raw: string,
  format: PriceColumnFormat,
): { ok: true; cents: number } | { ok: false; message: string } {
  const cleaned = raw
    .trim()
    .replace(/^R\$\s*/i, "")
    .replace(/\s+/g, "");

  if (cleaned.length === 0) {
    return { ok: false, message: "Preço ausente." };
  }

  if (cleaned.startsWith("-")) {
    return { ok: false, message: "O preço não pode ser negativo." };
  }

  let wholeStr: string;
  let fracStr: string;

  if (format === "pt-br") {
    // Allow optional `.` thousands groups and optional `,` decimal with 1-2 digits
    if (!/^\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?$|^\d+(?:,\d{1,2})?$/.test(cleaned)) {
      return {
        ok: false,
        message: `Preço inválido ("${raw}"). Use no máximo 2 casas decimais.`,
      };
    }
    const [w, f = ""] = cleaned.split(",");
    wholeStr = w!.replace(/\./g, "");
    fracStr = f;
  } else {
    // dot-decimal: optional `.` decimal with 1-2 digits; reject comma or multiple dots
    if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) {
      return {
        ok: false,
        message: `Preço inválido ("${raw}"). Use no máximo 2 casas decimais.`,
      };
    }
    const [w, f = ""] = cleaned.split(".");
    wholeStr = w!;
    fracStr = f;
  }

  if (wholeStr.length > 9) {
    return { ok: false, message: "Preço acima do limite permitido." };
  }

  const wholeNum = Number(wholeStr);
  const fracNum = Number(fracStr.padEnd(2, "0"));
  const totalCents = wholeNum * 100 + fracNum;

  if (!Number.isSafeInteger(totalCents) || totalCents < 0 || totalCents > 100_000_000) {
    return { ok: false, message: "Preço fora da faixa permitida." };
  }

  return { ok: true, cents: totalCents };
}

/**
 * Builds a downloadable CSV error report reusing `sanitizeCsvCell` (neutralizes =, +, -, @).
 */
export function buildImportErrorsCsv(
  errors: ReadonlyArray<{ rowNo: number; field: string; message: string }>,
): string {
  const lines = ["Linha,Campo,Motivo"];
  for (const e of errors) {
    lines.push(
      [
        sanitizeCsvCell(e.rowNo),
        sanitizeCsvCell(e.field),
        sanitizeCsvCell(e.message),
      ].join(","),
    );
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}
