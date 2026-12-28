# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

AI Co-Instructor (package name `classroom-feedback`) is a single-teacher web app: it pulls a Google
Classroom assignment's student submissions, asks an LLM to draft per-student feedback, lets the
teacher edit / regenerate / confirm, then exports to Excel / CSV / HTML / PDF. `REQUIREMENTS.md` holds
the full spec. Feedback is written **in Azerbaijani** by design (see the prompt).

## Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Dev server on :3000 |
| `npm run build` | Production build |
| `npm run lint` | ESLint (run before claiming work complete) |
| `npm run db:generate` | Generate Drizzle SQL migrations from `lib/db/schema.ts` |
| `npm run db:migrate` | Apply pending migrations to the DB (`local.db` locally) |

There is no test suite. Verify changes via `npm run lint`, `npm run build`, and manual testing.
Running locally requires Google OAuth + an LLM API key in `.env.local` (see `.env.local.example`).

## Architecture

### Request → feedback flow
1. **Create run** (`POST /api/runs`) — lists submissions + student profiles from Classroom, inserts a
   `runs` row plus one `feedback` row per student, then **fire-and-forget** kicks off the generation
   route (forwarding the auth cookie). Returns `202` immediately.
2. **Generate** (`POST /api/runs/[runId]/generate`) — sets run `generating`, processes all `pending`
   feedback rows with `p-limit(5)` concurrency, then sets run `review`. Per row it classifies the
   submission, calls the model, writes `aiFeedback`, and logs token usage + cost to `apiLogs`.
3. **Edit / regenerate** (`app/api/feedback/[feedbackId]/...`) — regenerate runs synchronously inside
   the request (single row is fast) and supports per-row `additionalInstructions` + model override.
4. **Confirm + export** (`app/api/export/[runId]/[format]`) — PDF export reuses the HTML export with
   `?print=1` and triggers the browser print dialog.
5. **Sync to Sheets** (`POST /api/runs/[runId]/sheets`) — optional. A course is linked to one Google
   Sheets file (`course_sheets`, set via `PUT /api/courses/[courseId]/sheet` from the group page). The
   run page's "sync to sheets" dialog lists the file's tabs; the chosen tab is remembered per assignment
   (`assignment_sheet_tabs`, by numeric sheetId). `lib/sheets-sync.ts` finds the tab's `Student` and
   `Comment` columns by header text, matches rows by normalised student name (`nameKey`: lowercase,
   Azerbaijani letters folded, token order ignored), and overwrites the Comment cell with
   `editedFeedback ?? aiFeedback` passed through `toPlainText`, using RAW input. Unmatched / empty /
   ambiguous rows are reported in `sheet_syncs`, never appended or blanked. `lib/google/sheets.ts` is
   the REST v4 helper; `SheetsError.kind` maps 401/403/404 to teacher-facing messages.

### Multi-provider LLM abstraction
The app supports both Anthropic and OpenAI models, selected per run/row.
- `lib/generate.ts` is the provider-agnostic core: it fetches + **normalizes** every input (short
  answer text, Drive attachments, notes) into `NormalizedBlock`s (`text` / `pdf` / `image`), builds the
  system prompt, then dispatches to `runAnthropic` or `runOpenAI` based on `getProvider(model)`.
- `lib/anthropic/generate.ts` and `lib/openai/generate.ts` each translate `NormalizedBlock[]` into that
  SDK's content format. OpenAI uses the Responses API; reasoning models (`o*`, `gpt-5*`, `gpt-6*`) get a larger
  `max_output_tokens` and `reasoning.effort: medium`. Both runners fail the row on a cut-off
  (`max_tokens` / `incomplete`) or empty response instead of storing it.
- **`lib/anthropic/cost.ts` is the pricing table** despite its path — `PRICING_PER_MTOK` (both
  providers), `DEFAULT_MODEL`, `getProvider()`, `costUsd()`. Reprice or label models here.
- **`lib/models.ts` builds the live catalogue**: it calls each provider's `models.list()`, filters to
  text/PDF-capable chat models, decorates with pricing, and caches in memory for 1h. If a provider call
  fails, that provider falls back to the static table. `GET /api/models` serves it; the client hook
  `lib/use-models.ts` + `components/model-select.tsx` render every dropdown. API routes validate a
  submitted model with `isAllowedModel()` — never `z.enum` over a static list.
- Anthropic runner uses the catalogue's `capabilities.effort` (fallback: id regex) to send
  `output_config.effort: "medium"` with an 8192 `max_tokens` ceiling on adaptive-thinking models
  (2048 for models without effort support). `DEFAULT_MODEL` is `claude-opus-5-5`.

### Drive attachment handling (`lib/generate.ts` → `fetchDriveBlock`)
Each attachment type is converted: Google Doc → exported PDF (document block); PDF → document block;
Google Sheet / xlsx → per-sheet CSV text (SheetJS); docx → text (mammoth); HTML → text (cheerio);
`.sql`/`.r`/`.rmd`/plain → text; images → image block. A Google Form the student built (Drive file,
Classroom `form` attachment, or form link) → its questions as text via `lib/google/forms.ts` (Forms API,
which must be enabled in the Google Cloud project; falls back to the public form page). An unreadable
form fails the row if there is nothing else to grade. Cap is 32MB (`MAX_FILE_BYTES`); text is truncated
at 60k chars. Unsupported types produce a "skipped" note instead of failing the row.

### The feedback prompt
`lib/anthropic/prompts.ts` (`buildFeedbackPrompt`) is the single iteration point for tone/structure. It
is domain-specific: Business/Data Analysis grading, output **in Azerbaijani** with two fixed headings
(plain lines, no markdown — the text lands in spreadsheet cells; `lib/exports/html.ts` bolds the
headings by content), numbered issues, deliberately critical (no praise), 150–250 words, formal "siz"
form. Small wording changes here have large effects — change it deliberately.

### Auth & data ownership
- Auth.js v5 (`lib/auth.ts`), Google provider, **JWT session strategy**. Requests Classroom + Drive
  readonly scopes plus the read/write `spreadsheets` scope (Classroom itself is never written to).
  Manually refreshes the Google access token in the `jwt` callback and exposes it as
  `session.accessToken`. On refresh failure it sets `session.error = "RefreshTokenError"`.
- **Consent is not forced on every sign-in.** Google issues a refresh token only on its consent page,
  so `lib/google/token-store.ts` keeps each account's refresh token (AES-GCM, key from `AUTH_SECRET`)
  in `google_tokens` keyed by email. On sign-in without a fresh refresh token the stored one is used if
  its granted scope covers `SCOPES`; otherwise `session.error = "ConsentRequired"`. `/login` passes
  `prompt: "consent"` to `signIn` whenever `session.error` is set (or `?consent=1`). An `invalid_grant`
  on refresh deletes the stored row. The `jwt` callback runs in `proxy.ts` on every request, so it
  touches the DB only on sign-in and on refresh failure.
- **`proxy.ts` is the route middleware** (Next.js 16 renames `middleware` → `proxy`). It gates every
  non-public path behind a login redirect.
- **Ownership is resolved by email, not just user id.** JWT `sub` can drift across sign-ins, so a Google
  account may own records under several `users.id` values. `getOwnerUserIds(session)` (`lib/owner.ts`)
  returns all ids sharing the session email; auth checks use `inArray(runs.userId, ownerIds)`. Run
  creation reuses the first existing user record for the email (`ensureOwnerUserId` does the same for
  rows created outside a run, e.g. a sheet link). Preserve this pattern in any new ownership check —
  never gate on `session.user.id` alone.

### Database
Drizzle ORM over **libSQL** (`@libsql/client`, `drizzle-orm/libsql`). One client serves both local
SQLite (`file:./local.db`) and hosted Turso (`libsql://…`); `drizzle.config.ts` uses the `turso`
dialect. Tables (`lib/db/schema.ts`): `users`, `runs`, `feedback`, `apiLogs`, `courseSheets`,
`assignmentSheetTabs`, `sheetSyncs`. Timestamps are `integer` epoch columns (`mode: "timestamp"`).
Migrations are not run by the build: after a schema change, run `npm run db:migrate` against production
(Turso) too. Feature tables are read with `.catch(() => null)` in pages so an unmigrated DB only hides
that feature.

## Conventions & gotchas

- **Display rule:** `aiFeedback` is the immutable original model output; teacher edits go to
  `editedFeedback`. The UI shows `editedFeedback ?? aiFeedback`. On regenerate, if a row was already
  generated/edited the new text goes to `editedFeedback` (not overwriting `aiFeedback`); only `failed`
  or never-generated rows overwrite `aiFeedback`.
- **Status vocabularies are split:** DB enums (`runs.status`: draft/generating/review/confirmed;
  `feedback.status`: pending/generating/generated/edited/failed) are mapped to user-facing labels in
  `lib/status-labels.ts`. Keep DB enums and label maps in sync.
- Generation routes set `export const maxDuration = 300`.
- A `confirmed` run is locked — generation/regeneration short-circuits.
- The README's stack section is slightly stale (says better-sqlite3 / Anthropic-only); the code uses
  libSQL and is multi-provider. Trust the code.
- Path alias `@/*` → repo root (`tsconfig.json`).
