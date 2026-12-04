import { describe, expect, it } from "vitest";
import {
  buildImportErrorsCsv,
  decodeCsvBuffer,
  detectCsvDelimiter,
  detectPriceColumnFormat,
  ImportValidationError,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_ROWS,
  parseCsvBuffer,
  parsePriceTextToCents,
} from "./import-parser";

describe("F2-06: CSV import parser, encoding, delimiter, price arithmetic, and limits", () => {
  it("F2-06 AC-1 & AC-10: UTF-8 with BOM and Windows-1252 (Latin-1) produce identical accented names", () => {
    const utf8WithBom = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from("nome;preco\nÁgua Micelar Café;12,90\n", "utf8"),
    ]);

    // Windows-1252 / Latin-1 bytes for "Água Micelar Café;12,90"
    const latin1Bytes = Buffer.from(
      "nome;preco\n\xc1gua Micelar Caf\xe9;12,90\n",
      "latin1",
    );

    const decodedUtf8 = decodeCsvBuffer(utf8WithBom);
    const decodedLatin1 = decodeCsvBuffer(latin1Bytes);

    expect(decodedUtf8.encoding).toBe("utf-8");
    expect(decodedLatin1.encoding).toBe("windows-1252");
    expect(decodedUtf8.text).toBe(decodedLatin1.text);

    const parsed = parseCsvBuffer(latin1Bytes);
    expect(parsed.delimiter).toBe(";");
    expect(parsed.rows[0]?.record.nome).toBe("Água Micelar Café");
    expect(parsed.rows[0]?.record.preco).toBe("12,90");
  });

  it("F2-06: detects semicolon, comma, and tab delimiters", () => {
    expect(detectCsvDelimiter("a;b;c\n1;2;3")).toBe(";");
    expect(detectCsvDelimiter("a,b,c\n1,2,3")).toBe(",");
    expect(detectCsvDelimiter("a\tb\tc\n1\t2\t3")).toBe("\t");
  });

  it("F2-06 AC-11: converts price text to integer centavos by pure string arithmetic and rejects > 2 decimals or negative", () => {
    expect(detectPriceColumnFormat(["R$ 1.234,56", "1234,5"])).toBe("pt-br");
    expect(detectPriceColumnFormat(["1234.56", "0"])).toBe("dot-decimal");

    expect(parsePriceTextToCents("R$ 1.234,56", "pt-br")).toEqual({
      ok: true,
      cents: 123456,
    });
    expect(parsePriceTextToCents("1234,5", "pt-br")).toEqual({
      ok: true,
      cents: 123450,
    });
    expect(parsePriceTextToCents("12,90", "pt-br")).toEqual({
      ok: true,
      cents: 1290,
    });
    expect(parsePriceTextToCents("0", "pt-br")).toEqual({
      ok: true,
      cents: 0,
    });
    expect(parsePriceTextToCents("1234.56", "dot-decimal")).toEqual({
      ok: true,
      cents: 123456,
    });

    // Reject > 2 decimals and negative
    expect(parsePriceTextToCents("12,345", "pt-br").ok).toBe(false);
    expect(parsePriceTextToCents("-1", "pt-br").ok).toBe(false);
    expect(parsePriceTextToCents("-1.00", "dot-decimal").ok).toBe(false);
    expect(parsePriceTextToCents("12.345", "dot-decimal").ok).toBe(false);
  });

  it("F2-06 AC-8: error report CSV neutralizes spreadsheet formulas (=, +, -, @)", () => {
    const csv = buildImportErrorsCsv([
      { rowNo: 2, field: "name", message: '=HYPERLINK("http://evil","x")' },
      { rowNo: 3, field: "price", message: "-1 inválido" },
    ]);
    expect(csv).toContain(`"'=HYPERLINK(""http://evil"",""x"")"`);
    expect(csv).toContain("'-1 inválido");
  });

  it("F2-06 AC-19: rejects files > 5 MB or > 20,000 rows before processing", () => {
    const oversized = Buffer.alloc(MAX_IMPORT_BYTES + 100_000, 0x61);
    expect(() => parseCsvBuffer(oversized)).toThrow(ImportValidationError);

    const manyLines = [
      "nome,preco",
      ...Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `Item ${i},10.00`),
    ].join("\n");
    expect(() => parseCsvBuffer(Buffer.from(manyLines, "utf8"))).toThrow(
      ImportValidationError,
    );
  });
});
