import assert from "node:assert/strict";
import { test } from "node:test";
import { buildOAuthCookieDetails, checkExternalUrl, checkInitialUrl, checkMayNavigate, checkMayNavigateSubframe, isSoundCloudCookieDomain, isSoundCloudOAuthCookie, oauthCookieNeedsUpdate } from "./check-navigation.ts";

test("check navigation allows only explicit HTTPS login hosts", () => {
  for (const url of ["https://soundcloud.com/", "https://www.soundcloud.com/", "https://m.soundcloud.com/", "https://accounts.google.com/login", "https://appleid.apple.com/", "https://www.facebook.com/login", "https://login.live.com/"]) assert.equal(checkMayNavigate(url), true, url);
  for (const url of ["https://sites.google.com/", "https://evil.googleusercontent.com/", "https://accounts.google.com.evil.test/", "https://evil.soundcloud.com/", "http://soundcloud.com/", "javascript:alert(1)", "https://soundcloud.com:444/", "https://user@soundcloud.com/"]) assert.equal(checkMayNavigate(url), false, url);
});

test("only the initial check URL may use the top-level allowlist", () => {
  assert.equal(checkInitialUrl("https://soundcloud.com/track"), "https://soundcloud.com/track");
  assert.equal(checkInitialUrl("https://evil.example/"), null);
});

test("subframes allow known identity and CAPTCHA providers, but reject arbitrary or unsafe schemes", () => {
  for (const url of ["about:blank", "about:srcdoc", "https://soundcloud.com/", "https://accounts.google.com/", "https://www.google.com/recaptcha/api2/anchor", "https://www.recaptcha.net/recaptcha/api2/anchor", "https://challenges.cloudflare.com/turnstile/v0/api.js", "https://js.hcaptcha.com/1/api.js", "https://geo.captcha-delivery.com/captcha/"]) assert.equal(checkMayNavigateSubframe(url), true, url);
  for (const url of ["https://evil.example/frame", "https://www.google.com/search", "http://soundcloud.com/", "data:text/html,hello", "javascript:alert(1)", "file:///tmp/x", "moonwave://signin"]) assert.equal(checkMayNavigateSubframe(url), false, url);
});

test("oauth_token cookie must be Secure and scoped only to SoundCloud; Lax cookie keeps JS access intentional", () => {
  const cookie = buildOAuthCookieDetails("token-value", 1_700_000_000);
  assert.equal(cookie.secure, true);
  assert.equal(cookie.httpOnly, false);
  assert.equal(cookie.sameSite, "lax");
  assert.equal(cookie.domain, ".soundcloud.com");
  assert.equal(cookie.expirationDate, 1_702_592_000);
  assert.equal(isSoundCloudOAuthCookie(cookie), true);
  assert.equal(isSoundCloudCookieDomain("soundcloud.com"), true);
  assert.equal(isSoundCloudCookieDomain(".soundcloud.com"), true);
  assert.equal(isSoundCloudCookieDomain("evil-soundcloud.com"), false);
  assert.equal(isSoundCloudOAuthCookie({ ...cookie, secure: false }), false);
  assert.equal(isSoundCloudOAuthCookie({ ...cookie, domain: ".evil.test" }), false);
  assert.equal(isSoundCloudOAuthCookie({ ...cookie, name: "other" }), false);
  assert.equal(oauthCookieNeedsUpdate({ ...cookie, sameSite: "no_restriction" }, "token-value"), true);
  assert.equal(oauthCookieNeedsUpdate(cookie, "token-value"), false);
});

test("external links only open HTTPS without credentials or nonstandard ports", () => {
  for (const url of ["https://example.org/", "https://soundcloud.com/"]) assert.equal(checkExternalUrl(url), true);
  for (const url of ["http://example.org", "javascript:alert(1)", "https://user:pass@example.org", "https://example.org:444"]) assert.equal(checkExternalUrl(url), false);
});
