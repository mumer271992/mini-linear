import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  SESSION_COOKIE_NAME,
  SESSION_DURATION_MS,
  signSessionToken,
  verifySessionToken,
} from "@/lib/session";
import { prisma } from "@/server/db";

export async function createSession(userId: string) {
  const expiresAt = new Date(Date.now() + SESSION_DURATION_MS);

  const session = await prisma.session.create({
    data: { userId, expiresAt },
  });

  const token = await signSessionToken({
    sessionId: session.id,
    userId,
  });

  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    expires: expiresAt,
    path: "/",
  });
}

// For pages that render for both logged-in and logged-out visitors (e.g. the
// invite accept page): returns null instead of redirecting. A stale cookie is
// just treated as logged out here -- logging in again overwrites it.
export const getOptionalSession = cache(async () => {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;

  const payload = token ? await verifySessionToken(token) : null;
  const session = payload
    ? await prisma.session.findUnique({
        where: { id: payload.sessionId },
        // email rides along on the same join so the sidebar doesn't need a
        // separate user lookup (which would also read passwordHash).
        include: { user: { select: { email: true, emailVerifiedAt: true } } },
      })
    : null;

  if (!session || session.expiresAt < new Date()) {
    return null;
  }

  return {
    sessionId: session.id,
    userId: session.userId,
    lastOrganizationId: session.lastOrganizationId,
    email: session.user.email,
    isEmailVerified: session.user.emailVerifiedAt !== null,
  };
});

// Logged in, but the email may not be verified yet. Only for the few places
// an unverified user must still reach: the verify-email page, resending the
// link, and accepting an invite (which verifies the email itself).
// Everything else uses verifySession.
export const verifySessionAllowUnverified = cache(async () => {
  const session = await getOptionalSession();

  if (!session) {
    // Redirect to a Route Handler rather than clearing the cookie here —
    // cookie mutation isn't allowed during a Server Component render, so a
    // direct delete would silently fail. The Route Handler's response can
    // carry a real Set-Cookie header, so the stale cookie actually gets
    // removed before the user lands on /login.
    redirect("/api/auth/clear-session");
  }

  return session;
});

// The gate for the whole app: every dashboard page and every Server Action
// goes through here, so an unverified account can't read or write anything.
export const verifySession = cache(async () => {
  const { isEmailVerified, ...session } = await verifySessionAllowUnverified();

  if (!isEmailVerified) {
    redirect("/verify-email");
  }

  return session;
});

export async function setSessionOrganization(
  sessionId: string,
  organizationId: string,
) {
  await prisma.session.update({
    where: { id: sessionId },
    data: { lastOrganizationId: organizationId },
  });
}

export async function deleteSession() {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;

  if (token) {
    const payload = await verifySessionToken(token);
    if (payload) {
      await prisma.session.delete({ where: { id: payload.sessionId } }).catch(() => {});
    }
  }

  cookieStore.delete(SESSION_COOKIE_NAME);
}
