import assert from "node:assert/strict";
import { test } from "node:test";
import { authorizationStale, failureIsShared } from "./stream-policy.ts";

test("a stream request that failed on the connection is not retried on the next transcoding", () => {
  // the same wall for every transcoding: another format would only cost SoundCloud one more request
  assert.equal(failureIsShared("offline"), true);
  assert.equal(failureIsShared("rate_limited"), true);
  assert.equal(failureIsShared("verify"), true);
});

test("a transcoding endpoint's own failure falls through to the next compatible format", () => {
  assert.equal(failureIsShared("unknown"), false);
  assert.equal(failureIsShared("api_changed"), false);
  // the track's authorization is stale: that is the metadata's business, not the format's
  assert.equal(failureIsShared("unauthorized"), false);
  assert.equal(failureIsShared("unavailable"), false);
  assert.equal(failureIsShared("not_found"), false);
});

test("a stale track authorization is refreshed once, and the two sets stay apart", () => {
  for (const code of ["unauthorized", "unavailable", "not_found"]) {
    assert.equal(authorizationStale(code), true, code);
    assert.equal(failureIsShared(code), false, code);
  }
  for (const code of ["offline", "rate_limited", "verify"]) {
    assert.equal(authorizationStale(code), false, code);
    assert.equal(failureIsShared(code), true, code);
  }
});
