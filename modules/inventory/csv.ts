import type { StockReviewRowDto } from "./dto";

const FORMULA_TRIGGER_REGEX = /^[\s]*[=+\-@\t\r]/;

/**
 * Neutralizes spreadsheet formula injection (CSV/Excel/Calc) by prefixing cells
 * starting with `=`, `+`, `-`, `@`, tab, or CR with a single quote `'` (F2-05 AC-12).
 */
export function sanitizeCsvCell(
  value: string | number | null | undefined,
): string {
  if (value === null || value === undefined) {
    return "";
  }
  let text = String(value);
  if (FORMULA_TRIGGER_REGEX.test(text)) {
    text = `'${text}`;
  }
  if (/[",;\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

const CSV_HEADERS = [
  "Produto",
  "EAN",
  "SKU",
  "Categoria",
  "Estoque",
  "Reservado",
  "Disponivel",
  "UltimaRevisao",
  "RevisadoPor",
] as const;

/**
 * Builds a UTF-8 CSV (with BOM for Excel PT-BR compatibility) from stock review rows.
 */
export function buildStockReviewCsv(
  rows: readonly StockReviewRowDto[],
): string {
  const lines: string[] = [CSV_HEADERS.join(",")];
  for (const row of rows) {
    lines.push(
      [
        sanitizeCsvCell(row.name),
        sanitizeCsvCell(row.ean ?? ""),
        sanitizeCsvCell(row.sku ?? ""),
        sanitizeCsvCell(row.categoryName),
        sanitizeCsvCell(row.onHand),
        sanitizeCsvCell(row.reserved),
        sanitizeCsvCell(row.available),
        sanitizeCsvCell(row.countedAt ?? "nunca revisado"),
        sanitizeCsvCell(row.countedByName ?? ""),
      ].join(","),
    );
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}
