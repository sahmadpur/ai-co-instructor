import { NextResponse } from "next/server";
import { z } from "zod";
import { and, eq, inArray } from "drizzle-orm";
import { auth } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { ensureOwnerUserId, getOwnerUserIds } from "@/lib/owner";
import { getSpreadsheetMeta, SheetsError } from "@/lib/google/sheets";
import {
  findCourseSheet,
  findLastSync,
  findRememberedTab,
  rememberTab,
  saveSync,
  toLink,
  toSyncStatus,
} from "@/lib/sheets-link";
import { guessTab, SyncLayoutError, syncRunToSheet } from "@/lib/sheets-sync";

export const maxDuration = 60;

async function loadRun(runId: string, ownerIds: string[]) {
  if (ownerIds.length === 0) return null;
  return (
    (await db.query.runs.findFirst({
      where: and(eq(schema.runs.id, runId), inArray(schema.runs.userId, ownerIds)),
    })) ?? null
  );
}

function sheetsErrorResponse(err: unknown) {
  if (err instanceof SheetsError) {
    return NextResponse.json(
      { error: err.message, kind: err.kind },
      { status: err.kind === "other" ? 502 : 400 },
    );
  }
  if (err instanceof SyncLayoutError) {
    return NextResponse.json({ error: err.message, kind: "layout" }, { status: 400 });
  }
  return null;
}

// Everything the sync dialog needs: the course's sheet link, its tabs, the
// remembered / suggested tab for this task, and the last sync for this run.
export async function GET(
  _req: Request,
  ctx: { params: Promise<{ runId: string }> },
) {
  const session = await auth();
  if (!session?.user?.id || !session.accessToken) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const { runId } = await ctx.params;
  const ownerIds = await getOwnerUserIds(session);
  const run = await loadRun(runId, ownerIds);
  if (!run) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  const [sheet, remembered, last] = await Promise.all([
    findCourseSheet(run.courseId, ownerIds),
    findRememberedTab(run.courseId, run.assignmentId, ownerIds),
    findLastSync(runId),
  ]);
  const lastSync = last ? toSyncStatus(last) : null;
  if (!sheet) {
    return NextResponse.json({
      link: null,
      courseId: run.courseId,
      tabs: [],
      selectedSheetId: null,
      lastSync,
    });
  }
  try {
    const meta = await getSpreadsheetMeta(session.accessToken, sheet.spreadsheetId);
    const rememberedTab =
      remembered && meta.sheets.find((t) => t.sheetId === remembered.sheetId);
    const selected =
      rememberedTab ??
      (lastSync && meta.sheets.find((t) => t.sheetId === lastSync.sheetId)) ??
      guessTab(meta.sheets, run.assignmentTitle);
    return NextResponse.json({
      link: { ...toLink(sheet), title: meta.title },
      courseId: run.courseId,
      tabs: meta.sheets,
      selectedSheetId: selected?.sheetId ?? null,
      lastSync,
    });
  } catch (err) {
    const res = sheetsErrorResponse(err);
    if (res) return res;
    throw err;
  }
}

const PostBody = z.object({ sheetId: z.number().int().nonnegative() });

export async function POST(
  req: Request,
  ctx: { params: Promise<{ runId: string }> },
) {
  const session = await auth();
  if (!session?.user?.id || !session.accessToken) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const { runId } = await ctx.params;
  const parsed = PostBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }
  const ownerIds = await getOwnerUserIds(session);
  const run = await loadRun(runId, ownerIds);
  if (!run) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  const sheet = await findCourseSheet(run.courseId, ownerIds);
  if (!sheet) {
    return NextResponse.json(
      { error: "No grading sheet is linked to this group yet.", kind: "no_link" },
      { status: 400 },
    );
  }
  const rows = await db.query.feedback.findMany({
    where: eq(schema.feedback.runId, runId),
    orderBy: (f, { asc }) => [asc(f.studentName)],
  });

  try {
    const meta = await getSpreadsheetMeta(session.accessToken, sheet.spreadsheetId);
    const tab = meta.sheets.find((t) => t.sheetId === parsed.data.sheetId);
    if (!tab) {
      return NextResponse.json(
        { error: "That tab no longer exists in the spreadsheet. Pick another.", kind: "tab_missing" },
        { status: 400 },
      );
    }
    const result = await syncRunToSheet({
      token: session.accessToken,
      spreadsheetId: sheet.spreadsheetId,
      sheetId: tab.sheetId,
      sheetTitle: tab.title,
      rows,
    });
    const userId = await ensureOwnerUserId(session);
    await rememberTab({
      userId,
      ownerIds,
      courseId: run.courseId,
      assignmentId: run.assignmentId,
      sheetId: tab.sheetId,
      sheetTitle: tab.title,
    });
    const status = await saveSync(runId, sheet.spreadsheetId, result);
    return NextResponse.json({ sync: status });
  } catch (err) {
    const res = sheetsErrorResponse(err);
    if (res) return res;
    throw err;
  }
}
