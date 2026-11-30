// Google Sheets REST v4 via fetch, in the same style as classroom.ts / drive.ts.
// Needs the `https://www.googleapis.com/auth/spreadsheets` scope (lib/auth.ts).

const BASE = "https://sheets.googleapis.com/v4/spreadsheets";

export interface SheetTab {
  sheetId: number;
  title: string;
  index: number;
}

export interface SpreadsheetMeta {
  spreadsheetId: string;
  title: string;
  sheets: SheetTab[];
}

export type SheetsErrorKind =
  | "insufficient_scope"
  | "api_disabled"
  | "no_access"
  | "not_found"
  | "other";

export class SheetsError extends Error {
  status: number;
  kind: SheetsErrorKind;
  constructor(status: number, body: string) {
    const kind = classify(status, body);
    super(messageFor(kind, status, body));
    this.status = status;
    this.kind = kind;
  }
}

function classify(status: number, body: string): SheetsErrorKind {
  const b = body.toLowerCase();
  if (status === 403 && b.includes("insufficient")) return "insufficient_scope";
  if (status === 401) return "insufficient_scope";
  if (
    status === 403 &&
    (b.includes("has not been used") ||
      b.includes("is disabled") ||
      b.includes("service_disabled") ||
      b.includes("accessnotconfigured"))
  ) {
    return "api_disabled";
  }
  if (status === 403) return "no_access";
  if (status === 404) return "not_found";
  return "other";
}

function messageFor(kind: SheetsErrorKind, status: number, body: string) {
  switch (kind) {
    case "insufficient_scope":
      return "Google Sheets access has not been granted for this sign-in. Sign out and sign in again to allow it.";
    case "api_disabled":
      return "The Google Sheets API is not enabled for this app's Google Cloud project.";
    case "no_access":
      return "You do not have edit access to this spreadsheet.";
    case "not_found":
      return "Spreadsheet not found. Check the link.";
    default:
      return `Google Sheets API ${status}: ${body.slice(0, 200)}`;
  }
}

async function sheetsFetch<T>(
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
    cache: "no-store",
  });
  if (!res.ok) {
    throw new SheetsError(res.status, await res.text());
  }
  return res.json() as Promise<T>;
}

// Accepts a full docs.google.com URL or a bare spreadsheet id.
export function parseSpreadsheetId(input: string): string | null {
  const s = input.trim();
  const m = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/);
  if (m) return m[1];
  if (/^[a-zA-Z0-9_-]{20,}$/.test(s)) return s;
  return null;
}

export function spreadsheetUrl(spreadsheetId: string, sheetId?: number) {
  const base = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;
  return sheetId != null ? `${base}#gid=${sheetId}` : base;
}

export async function getSpreadsheetMeta(
  token: string,
  spreadsheetId: string,
): Promise<SpreadsheetMeta> {
  const data = await sheetsFetch<{
    spreadsheetId: string;
    properties?: { title?: string };
    sheets?: { properties: { sheetId: number; title: string; index: number } }[];
  }>(
    token,
    `/${encodeURIComponent(spreadsheetId)}?fields=spreadsheetId,properties.title,sheets.properties(sheetId,title,index)`,
  );
  return {
    spreadsheetId: data.spreadsheetId,
    title: data.properties?.title ?? "Untitled spreadsheet",
    sheets: (data.sheets ?? [])
      .map((s) => s.properties)
      .sort((a, b) => a.index - b.index),
  };
}

// A1 notation: tab titles are single-quoted, embedded quotes doubled.
export function quoteSheetTitle(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

export function columnLetter(index0: number): string {
  let n = index0 + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

// Returns the tab's cells as rows of strings. The API drops trailing empty
// cells/rows, so callers must index defensively.
export async function getSheetValues(
  token: string,
  spreadsheetId: string,
  sheetTitle: string,
): Promise<string[][]> {
  const range = encodeURIComponent(quoteSheetTitle(sheetTitle));
  const data = await sheetsFetch<{ values?: unknown[][] }>(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values/${range}?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`,
  );
  return (data.values ?? []).map((row) =>
    row.map((c) => (c == null ? "" : String(c))),
  );
}

export interface CellWrite {
  range: string; // e.g. 'T1. Project Scope'!F2
  value: string;
}

// Writes each cell with RAW input so text is never parsed as a formula or
// number. One request for all cells.
export async function writeCells(
  token: string,
  spreadsheetId: string,
  cells: CellWrite[],
): Promise<void> {
  if (cells.length === 0) return;
  await sheetsFetch(
    token,
    `/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
    {
      method: "POST",
      body: JSON.stringify({
        valueInputOption: "RAW",
        includeValuesInResponse: false,
        data: cells.map((c) => ({
          range: c.range,
          majorDimension: "ROWS",
          values: [[c.value]],
        })),
      }),
    },
  );
}
