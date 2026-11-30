import { NextResponse } from "next/server";
import { z } from "zod";
import { and, eq, inArray } from "drizzle-orm";
import { v4 as uuid } from "uuid";
import { auth } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { ensureOwnerUserId, getOwnerUserIds } from "@/lib/owner";
import { findCourseSheet, toLink } from "@/lib/sheets-link";
import {
  getSpreadsheetMeta,
  parseSpreadsheetId,
  SheetsError,
  spreadsheetUrl,
} from "@/lib/google/sheets";

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ courseId: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const { courseId } = await ctx.params;
  const ownerIds = await getOwnerUserIds(session);
  const row = await findCourseSheet(courseId, ownerIds);
  return NextResponse.json({ link: row ? toLink(row) : null });
}

const PutBody = z.object({ url: z.string().min(1).max(2000) });

export async function PUT(
  req: Request,
  ctx: { params: Promise<{ courseId: string }> },
) {
  const session = await auth();
  if (!session?.user?.id || !session.accessToken) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const { courseId } = await ctx.params;
  const parsed = PutBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }
  const spreadsheetId = parseSpreadsheetId(parsed.data.url);
  if (!spreadsheetId) {
    return NextResponse.json(
      { error: "That does not look like a Google Sheets link." },
      { status: 400 },
    );
  }

  // Validating via the API also confirms the token has the Sheets scope and
  // the teacher can see the file.
  let title: string;
  try {
    const meta = await getSpreadsheetMeta(session.accessToken, spreadsheetId);
    title = meta.title;
  } catch (err) {
    if (err instanceof SheetsError) {
      return NextResponse.json(
        { error: err.message, kind: err.kind },
        { status: err.kind === "other" ? 502 : 400 },
      );
    }
    throw err;
  }

  const ownerIds = await getOwnerUserIds(session);
  const userId = await ensureOwnerUserId(session);
  const now = new Date();
  const existing = await findCourseSheet(courseId, ownerIds);
  if (existing) {
    await db
      .update(schema.courseSheets)
      .set({ spreadsheetId, spreadsheetTitle: title, updatedAt: now })
      .where(eq(schema.courseSheets.id, existing.id));
    // A different file means remembered tabs no longer apply.
    if (existing.spreadsheetId !== spreadsheetId) {
      await db
        .delete(schema.assignmentSheetTabs)
        .where(
          and(
            eq(schema.assignmentSheetTabs.courseId, courseId),
            inArray(schema.assignmentSheetTabs.userId, ownerIds),
          ),
        );
    }
  } else {
    await db.insert(schema.courseSheets).values({
      id: uuid(),
      userId,
      courseId,
      spreadsheetId,
      spreadsheetTitle: title,
      createdAt: now,
      updatedAt: now,
    });
  }
  return NextResponse.json({
    link: { spreadsheetId, title, url: spreadsheetUrl(spreadsheetId) },
  });
}

export async function DELETE(
  _req: Request,
  ctx: { params: Promise<{ courseId: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const { courseId } = await ctx.params;
  const ownerIds = await getOwnerUserIds(session);
  if (ownerIds.length > 0) {
    await db
      .delete(schema.courseSheets)
      .where(
        and(
          eq(schema.courseSheets.courseId, courseId),
          inArray(schema.courseSheets.userId, ownerIds),
        ),
      );
    await db
      .delete(schema.assignmentSheetTabs)
      .where(
        and(
          eq(schema.assignmentSheetTabs.courseId, courseId),
          inArray(schema.assignmentSheetTabs.userId, ownerIds),
        ),
      );
  }
  return NextResponse.json({ ok: true });
}
