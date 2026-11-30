// Pushes a run's comments into the task's tab of the course's grading sheet.
// Layout (see the teacher's "BA402 | Grading" file): a header row with a
// "Student" column (full name) and a "Comment" column whose position varies by
// tab. Rows are matched by student name; comments are overwritten in place.
// Students not found in the tab are reported, never appended.

import {
  columnLetter,
  getSheetValues,
  quoteSheetTitle,
  writeCells,
  type CellWrite,
} from "@/lib/google/sheets";
import { finalFeedback } from "@/lib/exports/types";
import type { schema } from "@/lib/db";

type FeedbackRow = typeof schema.feedback.$inferSelect;

export interface SyncSkip {
  studentName: string;
  reason: string;
}

export interface SyncResult {
  sheetId: number;
  sheetTitle: string;
  written: number;
  unmatched: string[]; // student names with no row in the tab
  skipped: SyncSkip[]; // rows with no comment to write, or ambiguous matches
}

// --- plain text -------------------------------------------------------------

// Safety net for models that still emit markdown: strip emphasis asterisks,
// leading heading hashes, leading bullet markers and backticks. Kept narrow on
// purpose — underscores and mid-text hashes stay (identifiers like user_id).
export function toPlainText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => {
      let l = line;
      l = l.replace(/^\s{0,3}#{1,6}\s+/, ""); // # Heading
      l = l.replace(/^(\s*)[*\-•]\s+/, "$1"); // * bullet / - bullet / • bullet
      l = l.replace(/\*\*(.+?)\*\*/g, "$1"); // **bold**
      l = l.replace(/`([^`]*)`/g, "$1"); // `code`
      l = l.replace(/(?<=[\p{L}\p{N}])\*|\*(?=[\p{L}\p{N}])/gu, ""); // stray emphasis
      return l.replace(/\s+$/, "");
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// --- matching ---------------------------------------------------------------

const AZ_FOLD: Record<string, string> = {
  ə: "e",
  ş: "s",
  ç: "c",
  ı: "i",
  ö: "o",
  ü: "u",
  ğ: "g",
};

// Lowercase, fold Azerbaijani letters (NFD does not decompose ə or ı), strip
// other diacritics, drop punctuation, and sort tokens so "Rasulov Ali" and
// "Ali Rasulov" compare equal.
export function nameKey(name: string): string {
  const folded = name
    .toLocaleLowerCase("az")
    .replace(/[əşçıöüğ]/g, (ch) => AZ_FOLD[ch] ?? ch)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9\s]/g, " ");
  return folded
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(" ");
}

function headerKey(cell: string): string {
  return cell.trim().toLowerCase().replace(/\s+/g, " ");
}

export interface TabLayout {
  headerRow: number; // 0-based
  studentCol: number; // 0-based
  commentCol: number; // 0-based
}

const STUDENT_HEADERS = new Set(["student", "students", "tələbə", "telebe", "name", "full name", "student name"]);
const COMMENT_HEADERS = new Set(["comment", "comments", "feedback", "rəy", "rey", "şərh", "serh"]);

// Finds the header row (within the first 10 rows) that has both a Student and
// a Comment column. Returns null when the tab is not laid out for grading.
export function detectLayout(values: string[][]): TabLayout | null {
  const limit = Math.min(values.length, 10);
  for (let r = 0; r < limit; r++) {
    const row = values[r] ?? [];
    let studentCol = -1;
    let commentCol = -1;
    row.forEach((cell, c) => {
      const k = headerKey(cell);
      if (studentCol < 0 && STUDENT_HEADERS.has(k)) studentCol = c;
      if (commentCol < 0 && COMMENT_HEADERS.has(k)) commentCol = c;
    });
    if (studentCol >= 0 && commentCol >= 0) {
      return { headerRow: r, studentCol, commentCol };
    }
  }
  return null;
}

export interface PlannedSync {
  cells: CellWrite[];
  written: number;
  unmatched: string[];
  skipped: SyncSkip[];
}

// Pure planning step (no I/O) so it can be checked without a live sheet.
export function planSync(
  sheetTitle: string,
  values: string[][],
  layout: TabLayout,
  rows: FeedbackRow[],
): PlannedSync {
  const byKey = new Map<string, number[]>(); // nameKey -> 0-based row indexes
  for (let r = layout.headerRow + 1; r < values.length; r++) {
    const name = values[r]?.[layout.studentCol] ?? "";
    const key = nameKey(name);
    if (!key) continue;
    const list = byKey.get(key) ?? [];
    list.push(r);
    byKey.set(key, list);
  }

  // Two run students with the same (normalised) name cannot be told apart in
  // the tab, so neither is written.
  const runNameCount = new Map<string, number>();
  for (const row of rows) {
    const k = nameKey(row.studentName);
    runNameCount.set(k, (runNameCount.get(k) ?? 0) + 1);
  }

  const cells: CellWrite[] = [];
  const unmatched: string[] = [];
  const skipped: SyncSkip[] = [];
  const claimed = new Map<number, string>(); // sheet row -> student

  for (const row of rows) {
    const key = nameKey(row.studentName);
    if ((runNameCount.get(key) ?? 0) > 1) {
      skipped.push({
        studentName: row.studentName,
        reason: "two students in this run share this name",
      });
      continue;
    }
    const text = toPlainText(finalFeedback(row));
    if (!text) {
      skipped.push({
        studentName: row.studentName,
        reason:
          row.status === "failed"
            ? "comment failed to generate"
            : row.status === "pending" || row.status === "generating"
            ? "comment not written yet"
            : "comment is empty",
      });
      continue;
    }
    const matches = byKey.get(key) ?? [];
    if (matches.length === 0) {
      unmatched.push(row.studentName);
      continue;
    }
    if (matches.length > 1) {
      skipped.push({
        studentName: row.studentName,
        reason: `name appears ${matches.length} times in the tab`,
      });
      continue;
    }
    const sheetRow = matches[0];
    const prior = claimed.get(sheetRow);
    if (prior) {
      skipped.push({
        studentName: row.studentName,
        reason: `same sheet row as ${prior}`,
      });
      continue;
    }
    claimed.set(sheetRow, row.studentName);
    cells.push({
      range: `${quoteSheetTitle(sheetTitle)}!${columnLetter(layout.commentCol)}${sheetRow + 1}`,
      value: text,
    });
  }

  return { cells, written: cells.length, unmatched, skipped };
}

export class SyncLayoutError extends Error {}

export async function syncRunToSheet(args: {
  token: string;
  spreadsheetId: string;
  sheetId: number;
  sheetTitle: string;
  rows: FeedbackRow[];
}): Promise<SyncResult> {
  const values = await getSheetValues(
    args.token,
    args.spreadsheetId,
    args.sheetTitle,
  );
  const layout = detectLayout(values);
  if (!layout) {
    throw new SyncLayoutError(
      `Tab "${args.sheetTitle}" has no header row with both a "Student" and a "Comment" column.`,
    );
  }
  const plan = planSync(args.sheetTitle, values, layout, args.rows);
  await writeCells(args.token, args.spreadsheetId, plan.cells);
  return {
    sheetId: args.sheetId,
    sheetTitle: args.sheetTitle,
    written: plan.written,
    unmatched: plan.unmatched,
    skipped: plan.skipped,
  };
}

// Pre-select a tab whose title contains the assignment title (or vice versa).
export function guessTab<T extends { title: string }>(
  tabs: T[],
  assignmentTitle: string,
): T | null {
  const a = nameKey(assignmentTitle);
  if (!a) return null;
  return (
    tabs.find((t) => nameKey(t.title) === a) ??
    tabs.find((t) => {
      const k = nameKey(t.title);
      return k.length > 0 && (k.includes(a) || a.includes(k));
    }) ??
    null
  );
}
