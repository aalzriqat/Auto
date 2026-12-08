import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadXlsxTemplate, parseSpreadsheetFile } from "./spreadsheet";

// SCRUM-1113: unzipper is pinned to 0.12.4 (GHSA-2756-j7rr-9464) underneath
// exceljs. These tests drive the real read (workbook.xlsx.load) and write
// (workbook.xlsx.writeBuffer) paths so an incompatible unzipper/exceljs pair
// fails here instead of in a dealer's import dialog.

async function captureDownloadedXlsx(rows: Parameters<typeof downloadXlsxTemplate>[0]["rows"]): Promise<File> {
  let captured: Blob | undefined;
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: (blob: Blob) => {
      captured = blob;
      return "blob:test";
    },
  });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: () => undefined });
  await downloadXlsxTemplate({ fileName: "t.xlsx", sheetName: "Sheet1", rows });
  if (!captured) throw new Error("no workbook was produced");
  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(captured as Blob);
  });
  const file = new File([bytes], "t.xlsx");
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes });
  return file;
}

describe("lib/spreadsheet xlsx round trip", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes an xlsx buffer and reads the same rows back", async () => {
    const rows = [
      ["Make", "Model", "Price", "Active"],
      ["Toyota", "Camry", 12500.5, true],
      ["نيسان", "صني", 0, false],
    ];
    const file = await captureDownloadedXlsx(rows);
    await expect(parseSpreadsheetFile(file)).resolves.toStrictEqual(rows);
  });

  it("rejects files that are neither .xlsx nor .csv", async () => {
    await expect(parseSpreadsheetFile(new File(["x"], "a.txt"))).rejects.toThrow(/Only .xlsx and .csv/);
  });
});
