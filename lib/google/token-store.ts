// Persists each account's Google refresh token so sign-in does not have to
// force the consent screen every time (Google issues a refresh token only on
// consent). Tokens are AES-256-GCM encrypted with a key derived from
// AUTH_SECRET; the DB never sees plaintext. Keyed by lowercased email.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";

function key(): Buffer {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET is not set");
  return createHash("sha256").update(secret).digest();
}

export function encryptToken(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${ct.toString("base64")}:${tag.toString("base64")}`;
}

export function decryptToken(enc: string): string {
  const [v, iv, ct, tag] = enc.split(":");
  if (v !== "v1" || !iv || !ct || !tag) throw new Error("bad token format");
  const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(ct, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

function norm(email: string) {
  return email.trim().toLowerCase();
}

export async function saveRefreshToken(
  email: string,
  refreshToken: string,
  scope: string,
): Promise<void> {
  const row = {
    email: norm(email),
    refreshTokenEnc: encryptToken(refreshToken),
    scope,
    updatedAt: new Date(),
  };
  await db
    .insert(schema.googleTokens)
    .values(row)
    .onConflictDoUpdate({
      target: schema.googleTokens.email,
      set: { refreshTokenEnc: row.refreshTokenEnc, scope: row.scope, updatedAt: row.updatedAt },
    });
}

export async function loadRefreshToken(
  email: string,
): Promise<{ refreshToken: string; scope: string } | null> {
  const row = await db.query.googleTokens.findFirst({
    where: eq(schema.googleTokens.email, norm(email)),
  });
  if (!row) return null;
  return { refreshToken: decryptToken(row.refreshTokenEnc), scope: row.scope };
}

export async function deleteRefreshToken(email: string): Promise<void> {
  await db.delete(schema.googleTokens).where(eq(schema.googleTokens.email, norm(email)));
}

// Google reports some granted scopes under a different (equivalent) name than
// the one requested. Classroom's coursework.* scopes come back as
// student-submissions.*; map both spellings to one canonical form.
const SCOPE_ALIASES: Record<string, string> = {
  "https://www.googleapis.com/auth/classroom.student-submissions.students.readonly":
    "https://www.googleapis.com/auth/classroom.coursework.students.readonly",
  "https://www.googleapis.com/auth/classroom.student-submissions.students":
    "https://www.googleapis.com/auth/classroom.coursework.students",
  "https://www.googleapis.com/auth/classroom.student-submissions.me.readonly":
    "https://www.googleapis.com/auth/classroom.coursework.me.readonly",
  "https://www.googleapis.com/auth/classroom.student-submissions.me":
    "https://www.googleapis.com/auth/classroom.coursework.me",
};

function canonicalScope(s: string): string {
  return SCOPE_ALIASES[s] ?? s;
}

// True when `granted` (space-separated, as Google returns it) covers every
// API scope in `required`. Only googleapis.com/auth/... scopes are compared:
// Google reports "email"/"profile" as userinfo URLs, which would never match.
export function scopesCovered(granted: string | undefined, required: string[]): boolean {
  const have = new Set(
    (granted ?? "").split(/\s+/).filter(Boolean).map(canonicalScope),
  );
  return required
    .filter((s) => s.startsWith("https://www.googleapis.com/auth/"))
    .every((s) => have.has(canonicalScope(s)));
}
