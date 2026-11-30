import NextAuth, { type DefaultSession } from "next-auth";
import Google from "next-auth/providers/google";

const SCOPES_LIST = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/classroom.courses.readonly",
  "https://www.googleapis.com/auth/classroom.coursework.students.readonly",
  "https://www.googleapis.com/auth/classroom.rosters.readonly",
  "https://www.googleapis.com/auth/classroom.profile.emails",
  "https://www.googleapis.com/auth/drive.readonly",
  // Read/write on Sheets so run comments can be pushed into the teacher's own
  // grading spreadsheet. Classroom itself stays read-only.
  "https://www.googleapis.com/auth/spreadsheets",
];
export const SCOPES = SCOPES_LIST.join(" ");

declare module "next-auth" {
  interface Session {
    accessToken?: string;
    error?: SessionError;
    user: {
      id?: string;
    } & DefaultSession["user"];
  }
}

// RefreshTokenError: the Google token could not be refreshed (expired, revoked,
// or no refresh token known). ConsentRequired: signed in, but the refresh token
// we have does not cover every scope the app needs (e.g. after a scope was
// added). Both send the teacher to /login, which then forces one consent.
export type SessionError = "RefreshTokenError" | "ConsentRequired";

interface AuthToken {
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  sub?: string;
  email?: string;
  error?: SessionError;
  [key: string]: unknown;
}

class RefreshError extends Error {
  code: string;
  constructor(code: string, status: number) {
    super(`refresh failed (${status}): ${code}`);
    this.code = code;
  }
}

async function refreshGoogleAccessToken(refreshToken: string) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID!,
      client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
  });
  const data = (await res.json()) as {
    access_token?: string;
    expires_in?: number;
    refresh_token?: string;
    error?: string;
  };
  if (!res.ok || !data.access_token) {
    throw new RefreshError(data.error ?? "unknown", res.status);
  }
  return {
    accessToken: data.access_token,
    expiresAt: Math.floor(Date.now() / 1000) + (data.expires_in ?? 3600),
    refreshToken: data.refresh_token ?? refreshToken,
  };
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: [
    Google({
      clientId: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
      // No `prompt: "consent"` here: Google shows the consent page only the
      // first time (or when /login asks for it explicitly). The refresh token
      // it issues then is kept in google_tokens for later sign-ins.
      authorization: {
        params: {
          scope: SCOPES,
          access_type: "offline",
        },
      },
    }),
  ],
  pages: {
    signIn: "/login",
  },
  session: { strategy: "jwt" },
  callbacks: {
    async jwt({ token, account }) {
      const t = token as AuthToken;
      if (account) {
        // Sign-in. The DB is touched only here and on refresh failure so the
        // route proxy (which runs this callback per request) stays cheap.
        t.accessToken = account.access_token;
        t.expiresAt = account.expires_at;
        t.error = undefined;
        const email = t.email;
        const { saveRefreshToken, loadRefreshToken, scopesCovered } = await import(
          "@/lib/google/token-store"
        );
        try {
          if (account.refresh_token) {
            t.refreshToken = account.refresh_token;
            if (email) {
              await saveRefreshToken(email, account.refresh_token, account.scope ?? "");
            }
            return t;
          }
          const stored = email ? await loadRefreshToken(email) : null;
          if (stored && scopesCovered(stored.scope, SCOPES_LIST)) {
            t.refreshToken = stored.refreshToken;
            return t;
          }
          // No usable refresh token: the access token works for an hour, but
          // the teacher should re-consent now rather than be logged out later.
          t.refreshToken = undefined;
          return { ...t, error: "ConsentRequired" } as AuthToken;
        } catch (err) {
          console.error("refresh token store failed", err);
          t.refreshToken = account.refresh_token;
          return account.refresh_token ? t : ({ ...t, error: "ConsentRequired" } as AuthToken);
        }
      }
      if (t.error) return t;
      const expiresAt = t.expiresAt ?? 0;
      if (Date.now() / 1000 < expiresAt - 60) {
        return t;
      }
      if (!t.refreshToken) {
        return { ...t, error: "RefreshTokenError" } as AuthToken;
      }
      try {
        const refreshed = await refreshGoogleAccessToken(t.refreshToken);
        return {
          ...t,
          accessToken: refreshed.accessToken,
          refreshToken: refreshed.refreshToken,
          expiresAt: refreshed.expiresAt,
          error: undefined,
        } as AuthToken;
      } catch (err) {
        console.error("token refresh failed", err);
        // A revoked/expired refresh token must not be reused on the next
        // sign-in, or the teacher would be logged out hourly forever.
        if (err instanceof RefreshError && err.code === "invalid_grant" && t.email) {
          try {
            const { deleteRefreshToken } = await import("@/lib/google/token-store");
            await deleteRefreshToken(t.email);
          } catch (e) {
            console.error("could not drop stored refresh token", e);
          }
        }
        return { ...t, error: "RefreshTokenError" } as AuthToken;
      }
    },
    async session({ session, token }) {
      const t = token as AuthToken;
      session.accessToken = t.accessToken;
      session.error = t.error;
      if (t.sub && session.user) {
        session.user.id = t.sub;
      }
      return session;
    },
  },
});
