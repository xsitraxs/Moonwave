/** Match Chromium's proxy challenge to the configured fixed proxy, never just its hostname. */
export function matchesProxyChallenge(rules: string | null, host: string, port: number): boolean {
  if (!rules) return false;
  try {
    const u = new URL(rules);
    // URL.hostname retains IPv6 brackets; Chromium's authInfo.host may omit them.
    const normalize = (h: string) => h.replace(/^\[|\]$/g, "").toLowerCase();
    return normalize(u.hostname) === normalize(host) && Number(u.port || (u.protocol === "https:" ? 443 : 80)) === port;
  } catch {
    return false;
  }
}

/** Saved custom credentials are never used on the system, auto or built-in routes. */
export function maySendCustomCredentials(mode: string | undefined, rules: string | null, host: string, port: number): boolean {
  return mode === "custom" && matchesProxyChallenge(rules, host, port);
}
