// stderr classification for /api/run: real failures vs warnings vs noise.
// Run: node --test test-stderr-class.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyStderrLine, makeLineSplitter } from "./src/lib/core/stderr-class.ts";

const expectEach = (lines, expected) => {
  for (const line of lines) assert.equal(classifyStderrLine(line), expected, line);
};

test("real failures a CLI may print while exiting 0 are fatal", () => {
  expectEach([
    "Invalid API key · Please run /login",
    "Error: 401 Unauthorized",
    "HTTP 403 Forbidden",
    "Not logged in. Please run claude login",
    "Authentication failed: token expired",
    "Your access token has expired",
    "ANTHROPIC_API_KEY is not set",
    "Missing API key",
    "Credentials not found",
    "Credit balance is too low",
    "You exceeded your current quota",
    "Rate limit exceeded",
    "permission denied while opening ~/.config/cli",
    "fatal: could not start session",
    // auth wordings outside the first narrow list (review finding)
    "Login failed: session expired",
    "OAuth token revoked",
    "Please sign in again",
    "Your subscription is inactive",
    "429 Too Many Requests",
  ], "fatal");
});

test("informational lines that only mention quota, rate limits or non-fatal errors are NOT fatal", () => {
  expectEach([
    "non-fatal error: cache miss, continuing",
    "Quota usage: 12% of monthly plan",
    "Rate limit: 4999 requests remaining",
  ], "warning");
  expectEach(["Request took 429ms"], null);
  // control: the same topics with failure wording are fatal
  expectEach(["fatal error: cache corrupted", "Quota exceeded for this month", "Rate limit exceeded"], "fatal");
});

test("a line that says the CLI has STOPPED retrying stays fatal", () => {
  expectEach([
    "Rate limit exceeded after 3 retries, giving up",
    "Authentication failed — not retrying",
    "429 Too Many Requests: retries exhausted",
    "Quota exceeded; will not retry",
  ], "fatal");
});

test("generic noise that used to fail runs is now only a warning", () => {
  expectEach([
    "Error: could not read optional cache file",
    "warning: deprecated flag --foo",
    "module not found, falling back to bundled copy",
    "Using OAuth token from keychain",
    "Loaded credentials from ~/.config/cli",
    "Login page fetched for posting",
  ], "warning");
});

test("a retrying rate-limit or quota line is transient → warning, not fatal", () => {
  expectEach([
    "Rate limited by API, retrying in 5s",
    "429 rate limit — will retry",
    "quota pressure detected, backing off",
  ], "warning");
  // control: the same failure without a retry is fatal
  expectEach(["Rate limited by API", "429 rate limit"], "fatal");
});

test("unremarkable lines and blanks are ignored", () => {
  expectEach(["", "   ", "Compiling…", "Fetched https://example.com in 120ms"], null);
});

test("the splitter emits whole lines across chunks and flushes the tail", () => {
  const out = [];
  const s = makeLineSplitter((l) => out.push(l));
  s.push("first line\nsec");
  s.push("ond line\nthird");
  assert.deepEqual(out, ["first line", "second line"]);
  s.flush();
  assert.deepEqual(out, ["first line", "second line", "third"]);
  s.flush(); // idempotent: nothing left
  assert.deepEqual(out, ["first line", "second line", "third"]);
});

test("the splitter treats \\r and \\r\\n as line ends, so spinner redraws never merge", () => {
  const out = [];
  const s = makeLineSplitter((l) => out.push(l));
  s.push("\rRetrying request...\rInvalid API key\n");
  assert.deepEqual(out, ["", "Retrying request...", "Invalid API key"]);
  // a "\r" at the end of a chunk may be half of "\r\n": no empty line in between
  const out2 = [];
  const s2 = makeLineSplitter((l) => out2.push(l));
  s2.push("first\r");
  s2.push("\nsecond\r\n");
  assert.deepEqual(out2, ["first", "second"]);
  s2.push("tail\r");
  s2.flush();
  assert.deepEqual(out2, ["first", "second", "tail"]);
  // and so the auth failure is classified on its own, not masked by the retry redraw
  assert.equal(classifyStderrLine(out[2]), "fatal");
  assert.equal(classifyStderrLine("\rRetrying request...\rInvalid API key"), "warning", "control: merged, the retry wording masks it");
});

test("the splitter emits an overlong partial line early instead of buffering forever", () => {
  const out = [];
  const s = makeLineSplitter((l) => out.push(l), 10);
  s.push("abcdefghijKLMNOP");
  assert.deepEqual(out, ["abcdefghijKLMNOP"]);
  // control: under the limit it waits for the newline
  const out2 = [];
  const s2 = makeLineSplitter((l) => out2.push(l), 10);
  s2.push("abc");
  assert.deepEqual(out2, []);
});
