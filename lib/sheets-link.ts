// DB helpers for the course → spreadsheet link, the remembered task tab and
// the last sync per run. All reads go through ownerIds (lib/owner.ts).
import { and, eq, inArray } from "drizzle-orm";
import { v4 as uuid } from "uuid";
import { db, schema } from "@/lib/db";
import { spreadsheetUrl } from "@/lib/google/sheets";
import type { SyncResult } from "@/lib/sheets-sync";

export interface CourseSheetLink {
  spreadsheetId: string;
  title: string | null;
  url: string;
}

export async function findCourseSheet(courseId: string, ownerIds: string[]) {
  if (ownerIds.length === 0) return null;
  return (
    (await db.query.courseSheets.findFirst({
      where: and(
        eq(schema.courseSheets.courseId, courseId),
        inArray(schema.courseSheets.userId, ownerIds),
      ),
    })) ?? null
  );
}

export function toLink(
  row: typeof schema.courseSheets.$inferSelect,
): CourseSheetLink {
  return {
    spreadsheetId: row.spreadsheetId,
    title: row.spreadsheetTitle,
    url: spreadsheetUrl(row.spreadsheetId),
  };
}

export async function findRememberedTab(
  courseId: string,
  assignmentId: string,
  ownerIds: string[],
) {
  if (ownerIds.length === 0) return null;
  return (
    (await db.query.assignmentSheetTabs.findFirst({
      where: and(
        eq(schema.assignmentSheetTabs.courseId, courseId),
        eq(schema.assignmentSheetTabs.assignmentId, assignmentId),
        inArray(schema.assignmentSheetTabs.userId, ownerIds),
      ),
    })) ?? null
  );
}

export async function rememberTab(args: {
  userId: string;
  ownerIds: string[];
  courseId: string;
  assignmentId: string;
  sheetId: number;
  sheetTitle: string;
}) {
  const existing = await findRememberedTab(
    args.courseId,
    args.assignmentId,
    args.ownerIds,
  );
  const now = new Date();
  if (existing) {
    await db
      .update(schema.assignmentSheetTabs)
      .set({ sheetId: args.sheetId, sheetTitle: args.sheetTitle, updatedAt: now })
      .where(eq(schema.assignmentSheetTabs.id, existing.id));
  } else {
    await db.insert(schema.assignmentSheetTabs).values({
      id: uuid(),
      userId: args.userId,
      courseId: args.courseId,
      assignmentId: args.assignmentId,
      sheetId: args.sheetId,
      sheetTitle: args.sheetTitle,
      updatedAt: now,
    });
  }
}

export interface SyncStatus extends SyncResult {
  spreadsheetId: string;
  url: string;
  syncedAt: string; // ISO
}

export function toSyncStatus(
  row: typeof schema.sheetSyncs.$inferSelect,
): SyncStatus {
  return {
    spreadsheetId: row.spreadsheetId,
    url: spreadsheetUrl(row.spreadsheetId, row.sheetId),
    sheetId: row.sheetId,
    sheetTitle: row.sheetTitle,
    written: row.written,
    unmatched: safeJson<string[]>(row.unmatched, []),
    skipped: safeJson<SyncResult["skipped"]>(row.skipped, []),
    syncedAt: row.syncedAt.toISOString(),
  };
}

function safeJson<T>(s: string, fallback: T): T {
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

export async function findLastSync(runId: string) {
  return (
    (await db.query.sheetSyncs.findFirst({
      where: eq(schema.sheetSyncs.runId, runId),
    })) ?? null
  );
}

export async function saveSync(
  runId: string,
  spreadsheetId: string,
  result: SyncResult,
): Promise<SyncStatus> {
  const now = new Date();
  await db.delete(schema.sheetSyncs).where(eq(schema.sheetSyncs.runId, runId));
  const row = {
    id: uuid(),
    runId,
    spreadsheetId,
    sheetId: result.sheetId,
    sheetTitle: result.sheetTitle,
    written: result.written,
    unmatched: JSON.stringify(result.unmatched),
    skipped: JSON.stringify(result.skipped),
    syncedAt: now,
  };
  await db.insert(schema.sheetSyncs).values(row);
  return toSyncStatus(row);
}
