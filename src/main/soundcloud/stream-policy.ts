/**
 * getStreamUrl's policy for a failed transcoding request (soundcloud/web-session-provider.ts), on its own so npm test
 * can check it: which failures the next transcoding cannot fix, and which ones mean the track's own authorization is
 * stale — a fresh read of the track then fixes every transcoding at once.
 */

/** The connection, the rate limit or the bot protection: every transcoding hits the same wall. */
const SHARED_FAILURES = new Set(["offline", "rate_limited", "verify"]);

/** Signed with the track's track_authorization, which all transcodings share and SoundCloud can expire. */
const STALE_AUTHORIZATION = new Set(["unauthorized", "unavailable", "not_found"]);

/** Trying the next compatible format is pointless: the failure is not this format's. */
export const failureIsShared = (code: string): boolean => SHARED_FAILURES.has(code);

/** The track's authorization went stale: re-read the track once, then rank its transcodings again. */
export const authorizationStale = (code: string): boolean => STALE_AUTHORIZATION.has(code);
