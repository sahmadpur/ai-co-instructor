import { eq } from "drizzle-orm";
import type { Session } from "next-auth";
import { db, schema } from "@/lib/db";

// JWT sub claims can drift across sign-ins (re-auth, prompt=consent re-grant,
// cookie loss, etc.), so a single Google account may end up owning records
// under multiple users.id values. Resolve the full set of ids that share the
// session's email so queries can `inArray()` against all of them.
export async function getOwnerUserIds(session: Session): Promise<string[]> {
  const ids = new Set<string>();
  if (session.user?.id) ids.add(session.user.id);
  if (session.user?.email) {
    const rows = await db.query.users.findMany({
      where: eq(schema.users.email, session.user.email),
    });
    for (const u of rows) ids.add(u.id);
  }
  return Array.from(ids);
}

// The users.id to attach new records to: the first existing record for the
// session email (so ownership stays stable when the JWT sub drifts), else the
// session id — inserting a users row when none exists yet, since a teacher may
// link a sheet before creating any run.
export async function ensureOwnerUserId(session: Session): Promise<string> {
  const email = session.user?.email ?? "unknown";
  const existing = await db.query.users.findFirst({
    where: eq(schema.users.email, email),
  });
  if (existing) return existing.id;
  const id = session.user?.id;
  if (!id) throw new Error("session has no user id");
  await db
    .insert(schema.users)
    .values({
      id,
      email,
      name: session.user?.name ?? "unknown",
      image: session.user?.image ?? null,
      createdAt: new Date(),
    })
    .onConflictDoNothing();
  return id;
}
