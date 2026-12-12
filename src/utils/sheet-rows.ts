import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import os from "os";
import path from "path";

import { parseCsvStream, sniffDelimiter, sniffSampleText } from "../modules/contacts/import/parser/csv-reader.js";
import { convertXlsxFile, isOle2Magic, isXlsxMagic } from "../modules/contacts/import/parser/xlsx-to-csv.js";
import { HttpError } from "./http.error.js";

/**
 * A spreadsheet (CSV / XLSX upload, or a shared Google Sheet) as header + rows, plus a guess of
 * which columns hold the email and the name. Used by email groups.
 */

export const SHEET_MAX_BYTES = 10 * 1024 * 1024;
export const SHEET_MAX_ROWS = 100_000;

export type SheetTable = { columns: string[]; rows: string[][] };
export type SheetMapping = { email: number; name: number | null; firstName: number | null; lastName: number | null };

const ERR = "GROUP_IMPORT_INVALID";
const LOOKS_LIKE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function* once(buffer: Buffer) {
  yield buffer;
}

export async function csvToTable(buffer: Buffer): Promise<SheetTable> {
  const { text, skip } = sniffSampleText(buffer.subarray(0, 64 * 1024));
  const delimiter = sniffDelimiter(text);
  const all: string[][] = [];
  for await (const row of parseCsvStream(once(buffer.subarray(skip)), { delimiter })) {
    if (row.error) continue;
    if (row.fields.every((f) => !f.trim())) continue;
    all.push(row.fields.map((f) => f.trim()));
    if (all.length > SHEET_MAX_ROWS + 1) throw HttpError.badRequest(`Up to ${SHEET_MAX_ROWS.toLocaleString("en")} rows at a time.`, undefined, ERR);
  }
  if (!all.length) throw HttpError.badRequest("The file is empty.", undefined, ERR);
  return withHeader(all);
}

/** If the first row is data (it has an email in it), make up column names. */
function withHeader(all: string[][]): SheetTable {
  const width = Math.max(...all.map((r) => r.length));
  const first = all[0];
  const headerless = first.some((cell) => LOOKS_LIKE_EMAIL.test(String(cell ?? "").normalize("NFKC")));
  const columns = headerless
    ? Array.from({ length: width }, (_, i) => `Column ${i + 1}`)
    : Array.from({ length: width }, (_, i) => first[i]?.trim() || `Column ${i + 1}`);
  const rows = (headerless ? all : all.slice(1)).map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ""));
  return { columns, rows };
}

export async function fileToTable(buffer: Buffer, fileName: string): Promise<SheetTable> {
  if (buffer.length > SHEET_MAX_BYTES) throw HttpError.badRequest("Files up to 10 MB. Split bigger lists.", undefined, ERR);
  if (isOle2Magic(buffer)) throw HttpError.badRequest("Old Excel files (.xls) aren't supported. Save it as .xlsx or .csv.", undefined, ERR);
  if (isXlsxMagic(buffer)) {
    const dir = await mkdtemp(path.join(os.tmpdir(), "group-xlsx-"));
    try {
      const zipPath = path.join(dir, "in.xlsx");
      const csvPath = path.join(dir, "out.csv");
      await writeFile(zipPath, buffer);
      await convertXlsxFile(zipPath, csvPath);
      return await csvToTable(await readFile(csvPath));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  if (!/\.(csv|txt|tsv)$/i.test(fileName) && buffer.subarray(0, 512).includes(0)) {
    throw HttpError.badRequest("Upload a .csv or .xlsx file.", undefined, ERR);
  }
  return csvToTable(buffer);
}

/** Best guess of the email / name columns, by header first, then by content. */
export function guessMapping(table: SheetTable): SheetMapping {
  const h = table.columns.map((c) => c.toLowerCase().replace(/[^a-z]/g, ""));
  const find = (...names: string[]) => {
    const i = h.findIndex((c) => names.includes(c));
    return i >= 0 ? i : null;
  };
  let email = find("email", "emailaddress", "emailid", "mail", "email1", "workemail", "businessemail");
  if (email == null) {
    // The column with the most email-looking values in the first 50 rows.
    let best = -1;
    let bestHits = 0;
    table.columns.forEach((_, i) => {
      const hits = table.rows.slice(0, 50).filter((r) => LOOKS_LIKE_EMAIL.test(String(r[i] ?? "").normalize("NFKC"))).length;
      if (hits > bestHits) {
        best = i;
        bestHits = hits;
      }
    });
    email = best >= 0 ? best : null;
  }
  return {
    email: email ?? -1,
    name: find("name", "fullname", "contactname", "customername", "leadname"),
    firstName: find("firstname", "fname", "givenname"),
    lastName: find("lastname", "lname", "surname", "familyname"),
  };
}

/** docs.google.com/spreadsheets/d/<id>/edit#gid=<gid> → the sheet's CSV export URL (Google only). */
export function googleSheetCsvUrl(link: string): string {
  let url: URL;
  try {
    url = new URL(String(link).trim());
  } catch {
    throw HttpError.badRequest("Paste the full Google Sheets link.", undefined, ERR);
  }
  const id = url.pathname.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/)?.[1];
  if (url.protocol !== "https:" || url.hostname !== "docs.google.com" || !id) {
    throw HttpError.badRequest("That isn't a Google Sheets link (docs.google.com/spreadsheets/…).", undefined, ERR);
  }
  const gid = (url.hash.match(/gid=(\d+)/) ?? url.search.match(/gid=(\d+)/))?.[1];
  return `https://docs.google.com/spreadsheets/d/${id}/export?format=csv${gid ? `&gid=${gid}` : ""}`;
}

export type SheetFetcher = (url: string) => Promise<{ ok: boolean; status: number; type: string; body: Buffer }>;

const fetchSheet: SheetFetcher = async (url) => {
  const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(20_000) });
  const body = Buffer.from(await res.arrayBuffer());
  return { ok: res.ok, status: res.status, type: res.headers.get("content-type") ?? "", body };
};

export async function googleSheetToTable(link: string, fetcher: SheetFetcher = fetchSheet): Promise<SheetTable> {
  const res = await fetcher(googleSheetCsvUrl(link));
  // A private sheet answers with Google's sign-in page (HTML) instead of CSV.
  if (!res.ok || /text\/html/i.test(res.type)) {
    throw HttpError.badRequest(
      "We couldn't open that sheet. In Google Sheets, click Share → General access → \"Anyone with the link\" (Viewer), then try again.",
      undefined,
      "GROUP_SHEET_PRIVATE",
    );
  }
  if (res.body.length > SHEET_MAX_BYTES) throw HttpError.badRequest("That sheet is over 10 MB. Split it into smaller sheets.", undefined, ERR);
  return csvToTable(res.body);
}
