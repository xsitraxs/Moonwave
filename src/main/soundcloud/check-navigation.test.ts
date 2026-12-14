import assert from "node:assert/strict";
import { test } from "node:test";
import { checkMayNavigate } from "./check-navigation.ts";

test("check navigation allows only explicit HTTPS login hosts", () => {
  for (const url of ["https://soundcloud.com/", "https://www.soundcloud.com/", "https://accounts.google.com/login", "https://appleid.apple.com/"]) assert.equal(checkMayNavigate(url), true, url);
  for (const url of ["https://sites.google.com/", "https://evil.googleusercontent.com/", "https://accounts.google.com.evil.test/", "https://evil.soundcloud.com/", "http://soundcloud.com/", "javascript:alert(1)"]) assert.equal(checkMayNavigate(url), false, url);
});
