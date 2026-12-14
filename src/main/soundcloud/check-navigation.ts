// Main-frame destinations. Assets and CAPTCHA frames belong to separate, narrower policies below.
const CHECK_HOSTS = new Set(["soundcloud.com", "www.soundcloud.com", "m.soundcloud.com", "soundcloud.app", "accounts.google.com", "appleid.apple.com", "www.facebook.com", "facebook.com", "twitter.com", "x.com", "login.microsoftonline.com", "login.live.com"]);
const CAPTCHA_HOSTS = ["captcha-delivery.com", "datadome.co", "datadome.eu", "hcaptcha.com", "recaptcha.net", "google.com", "gstatic.com", "challenges.cloudflare.com", "arkoselabs.com", "funcaptcha.com"];
const hostIs = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);
function safeHttps(value: string): URL | null {
  try {
    const u = new URL(value);
    if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return null;
    return u;
  } catch { return null; }
}
export function checkMayNavigate(value: string): boolean {
  const u = safeHttps(value);
  return !!u && CHECK_HOSTS.has(u.hostname.toLowerCase());
}
export function checkMayNavigateSubframe(value: string): boolean {
  if (value === "about:blank" || value === "about:srcdoc") return true;
  const u = safeHttps(value);
  if (!u) return false;
  const host = u.hostname.toLowerCase();
  if (["soundcloud.com", "soundcloud.app", "accounts.google.com", "appleid.apple.com", "facebook.com", "twitter.com", "x.com", "login.microsoftonline.com", "login.live.com"].some((d) => hostIs(host, d))) return true;
  if (CAPTCHA_HOSTS.some((d) => hostIs(host, d))) {
    if (host === "google.com" || host.endsWith(".google.com") || host === "gstatic.com" || host.endsWith(".gstatic.com")) return /^\/recaptcha\//.test(u.pathname);
    return true;
  }
  return false;
}
export function checkExternalUrl(value: string): boolean {
  return !!safeHttps(value);
}
export function checkInitialUrl(value: string): string | null {
  return checkMayNavigate(value) ? value : null;
}

export interface CookieLike {
  name?: string; domain?: string; secure?: boolean; sameSite?: string; httpOnly?: boolean; value?: string;
}
export function isSoundCloudCookieDomain(domain: string | undefined): boolean {
  return domain === "soundcloud.com" || domain === ".soundcloud.com";
}
export function isSoundCloudOAuthCookie(cookie: CookieLike | undefined | null): boolean {
  return !!cookie && (cookie.name === undefined || cookie.name === "oauth_token") && isSoundCloudCookieDomain(cookie.domain) && cookie.secure === true;
}
export function oauthCookieNeedsUpdate(cookie: CookieLike | undefined | null, token: string): boolean {
  if (!cookie || !isSoundCloudOAuthCookie(cookie)) return true;
  return cookie.value !== token || (cookie.sameSite !== "lax" && cookie.sameSite !== "strict");
}
export function buildOAuthCookieDetails(token: string, nowSec = Date.now() / 1000) {
  return {
    url: "https://soundcloud.com", domain: ".soundcloud.com", path: "/", name: "oauth_token", value: token,
    secure: true, httpOnly: false, sameSite: "lax" as const, expirationDate: nowSec + 30 * 24 * 3600,
  };
}
