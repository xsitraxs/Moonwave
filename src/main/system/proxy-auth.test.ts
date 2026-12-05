import assert from "node:assert/strict";
import { test } from "node:test";
import { matchesProxyChallenge, maySendCustomCredentials } from "./proxy-auth.ts";

test("proxy challenges must match both host and port", () => {
  assert.equal(matchesProxyChallenge("http://proxy.example:8080", "PROXY.example", 8080), true);
  assert.equal(matchesProxyChallenge("http://proxy.example:8080", "other.example", 8080), false);
  assert.equal(matchesProxyChallenge("http://proxy.example:8080", "proxy.example", 8081), false);
  assert.equal(matchesProxyChallenge(null, "proxy.example", 8080), false);
  assert.equal(matchesProxyChallenge("http://[::1]:8080", "::1", 8080), true);
});


test("custom credentials are restricted to custom mode", () => {
  for (const mode of ["system", "auto", "builtin", "direct", undefined]) {
    assert.equal(maySendCustomCredentials(mode, "http://proxy.example:8080", "proxy.example", 8080), false);
  }
  assert.equal(maySendCustomCredentials("custom", "http://proxy.example:8080", "proxy.example", 8080), true);
  assert.equal(maySendCustomCredentials("custom", "http://proxy.example:8080", "other.example", 8080), false);
});
