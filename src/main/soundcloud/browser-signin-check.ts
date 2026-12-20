import type { AuthStatus } from "@shared/ipc";

/**
 * What to make of the check that follows a `moonwave://signin?token=…` link, kept apart from Electron so the rules can
 * be tested without the app (processBrowserSignIn in main/index.ts applies them).
 *
 * The link's token is installed, then the account is asked for with it. Three answers are possible, and only the first
 * one is the link being accepted.
 */

export interface SignInEvidence {
  /** what authStatus() reported with the link's token installed */
  status: AuthStatus;
  /** the token in use once authStatus() returned */
  token: string | null;
  /** the token the person's link carried */
  linkToken: string;
  /** how many times the site's cookie replaced the session token while the check ran (SessionAuth.tokenAdoptions) */
  adoptions: number;
}

export type SignInOutcome =
  /** the link's token answered: the person's sign-in, done */
  | "verified"
  /** the link's token was refused, but the session's own token answers with an account: a real session, kept */
  | "site"
  /** nothing answered with an account: whatever was there before must come back */
  | "refused";

export function signInOutcome({ status, token, linkToken, adoptions }: SignInEvidence): SignInOutcome {
  if (status.mode === "session" && status.user !== null && token === linkToken) return "verified";
  // SoundCloud's own page may give the session a token of its own meanwhile (SessionAuth.adoptCookieToken, seen
  // 2026-10-28). That is not this link being accepted — but it is a working session with an account behind it, and
  // dropping it signs the person out of a session that was fine.
  if (status.mode === "session" && status.user !== null && token !== null && adoptions > 0) return "site";
  // authStatus reports a session with user:null when it could not reach SoundCloud (or signs out on a token refused
  // twice): neither is proof that the link's token is valid, so it is not kept as this sign-in.
  return "refused";
}
