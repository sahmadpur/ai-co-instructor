import { sqliteTable, text, integer, real } from "drizzle-orm/sqlite-core";

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  name: text("name").notNull(),
  image: text("image"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
});

export const runs = sqliteTable("runs", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id),
  courseId: text("course_id").notNull(),
  courseName: text("course_name").notNull(),
  assignmentId: text("assignment_id").notNull(),
  assignmentTitle: text("assignment_title").notNull(),
  taskDescription: text("task_description"),
  feedbackFocus: text("feedback_focus"),
  status: text("status", {
    enum: ["draft", "generating", "review", "confirmed"],
  }).notNull(),
  // Legacy default: every insert sets `model` explicitly (see DEFAULT_MODEL).
  model: text("model").notNull().default("claude-sonnet-4-6"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  confirmedAt: integer("confirmed_at", { mode: "timestamp" }),
});

export const feedback = sqliteTable("feedback", {
  id: text("id").primaryKey(),
  runId: text("run_id")
    .notNull()
    .references(() => runs.id, { onDelete: "cascade" }),
  studentId: text("student_id").notNull(),
  studentName: text("student_name").notNull(),
  studentEmail: text("student_email"),
  submissionId: text("submission_id"),
  submissionType: text("submission_type", {
    enum: ["text", "gdoc", "pdf", "image", "form", "mixed", "none"],
  }).notNull(),
  submissionPreview: text("submission_preview"),
  aiFeedback: text("ai_feedback"),
  editedFeedback: text("edited_feedback"),
  status: text("status", {
    enum: ["pending", "generating", "generated", "edited", "failed"],
  }).notNull(),
  // Legacy default: rows are inserted with the run's model (app/api/runs/route.ts).
  model: text("model").notNull().default("claude-sonnet-4-6"),
  errorMessage: text("error_message"),
  generatedAt: integer("generated_at", { mode: "timestamp" }),
});

export const apiLogs = sqliteTable("api_logs", {
  id: text("id").primaryKey(),
  runId: text("run_id").references(() => runs.id),
  feedbackId: text("feedback_id").references(() => feedback.id),
  model: text("model").notNull(),
  inputTokens: integer("input_tokens").notNull(),
  outputTokens: integer("output_tokens").notNull(),
  costUsd: real("cost_usd").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
});

// One Google Sheets file per Classroom course ("group"). No FK to users: a
// teacher may link a sheet before any run (and thus any users row) exists.
// Ownership is still resolved via getOwnerUserIds + inArray(userId, …).
export const courseSheets = sqliteTable("course_sheets", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  courseId: text("course_id").notNull(),
  spreadsheetId: text("spreadsheet_id").notNull(),
  spreadsheetTitle: text("spreadsheet_title"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
});

// Which tab (sheet) of the course's spreadsheet holds a given assignment.
// Remembered by numeric sheetId (titles can be renamed); title is a label.
export const assignmentSheetTabs = sqliteTable("assignment_sheet_tabs", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  courseId: text("course_id").notNull(),
  assignmentId: text("assignment_id").notNull(),
  sheetId: integer("sheet_id").notNull(),
  sheetTitle: text("sheet_title").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
});

// Last Sheets sync per run (one row per run, replaced on every sync).
export const sheetSyncs = sqliteTable("sheet_syncs", {
  id: text("id").primaryKey(),
  runId: text("run_id")
    .notNull()
    .references(() => runs.id, { onDelete: "cascade" }),
  spreadsheetId: text("spreadsheet_id").notNull(),
  sheetId: integer("sheet_id").notNull(),
  sheetTitle: text("sheet_title").notNull(),
  written: integer("written").notNull(),
  // JSON arrays — see lib/sheets-sync.ts SyncResult
  unmatched: text("unmatched").notNull(),
  skipped: text("skipped").notNull(),
  syncedAt: integer("synced_at", { mode: "timestamp" }).notNull(),
});

// Google refresh token per account (lowercased email), AES-GCM encrypted with
// a key derived from AUTH_SECRET (lib/google/token-store.ts). Google only hands
// out a refresh token on the consent screen, so it is kept here to avoid
// forcing consent on every sign-in. `scope` is what Google granted with it.
export const googleTokens = sqliteTable("google_tokens", {
  email: text("email").primaryKey(),
  refreshTokenEnc: text("refresh_token_enc").notNull(),
  scope: text("scope").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
});

export type User = typeof users.$inferSelect;
export type Run = typeof runs.$inferSelect;
export type Feedback = typeof feedback.$inferSelect;
export type ApiLog = typeof apiLogs.$inferSelect;
export type CourseSheet = typeof courseSheets.$inferSelect;
export type AssignmentSheetTab = typeof assignmentSheetTabs.$inferSelect;
export type SheetSync = typeof sheetSyncs.$inferSelect;
