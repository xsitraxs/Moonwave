import test from "node:test";
import assert from "node:assert/strict";
import { signInOutcome, type SignInEvidence } from "./browser-signin-check.ts";

const user = { id: 1, permalink: "someone", username: "Someone", avatarUrl: null } as unknown as SignInEvidence["status"]["user"];
const checked = (over: Partial<SignInEvidence> = {}): SignInEvidence => ({
  status: { mode: "session", user },
  token: "link-token",
  linkToken: "link-token",
  adoptions: 0,
  ...over,
});

test("sign-in: the link's token answered — this is the person's sign-in", () => {
  assert.equal(signInOutcome(checked()), "verified");
});

test("sign-in: a session SoundCloud could not answer for is not the link being accepted", () => {
  // offline: authStatus reports a session, but no account
  assert.equal(signInOutcome(checked({ status: { mode: "session", user: null } })), "refused");
  // the token was refused twice and dropped
  assert.equal(signInOutcome(checked({ status: { mode: "public", user: null, ended: true }, token: null, adoptions: 1 })), "refused");
});

test("sign-in: the site's own token answering instead of the link's keeps a working session", () => {
  // the link's token was refused, and the cookie SoundCloud's page left in the session answered /me
  assert.equal(signInOutcome(checked({ token: "cookie-token", adoptions: 1 })), "site");
});

test("sign-in: a different token with no adoption behind it is not kept", () => {
  // nothing replaced the token, so this cannot be the site answering: restore what was there before the link
  assert.equal(signInOutcome(checked({ token: "other-token", adoptions: 0 })), "refused");
  // and a token that opened nothing keeps nothing either
  assert.equal(signInOutcome(checked({ token: null, adoptions: 1 })), "refused");
});
