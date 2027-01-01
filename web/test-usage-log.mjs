// Token usage read from Claude Code's logs. Run: node --test test-usage-log.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createUsageReader } from "./src/lib/core/usage-log.ts";

const NOW = Date.parse("2027-01-10T12:00:00Z");
const HOUR = 3600 * 1000;
const line = (hoursAgo, tokens, extra = {}) =>
  JSON.stringify({ timestamp: new Date(NOW - hoursAgo * HOUR).toISOString(), message: { usage: { input_tokens: tokens, output_tokens: 1, cache_creation_input_tokens: 2, cache_read_input_tokens: 9999 }, ...extra } }) + "\n";

function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jobber-usage-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "a", "nested"), { recursive: true });
  const write = (rel, text, fn = fs.writeFileSync) => {
    fn(path.join(root, rel), text);
    fs.utimesSync(path.join(root, rel), NOW / 1000, NOW / 1000);
  };
  return { root, write };
}
const sums = (u) => [u.window5h.tokens, u.window5h.messages, u.window7d.tokens, u.window7d.messages];

test("sums both windows across nested projects and ignores old, broken and non-log content", async (t) => {
  const { root, write } = sandbox(t);
  write("a/one.jsonl", line(1, 100) + "{broken \"usage\"\n" + '{"text":"no usage here"}\n' + line(24, 1000) + line(8 * 24, 50000));
  write("a/nested/two.jsonl", line(2, 200));
  write("a/notes.txt", line(1, 7777));
  assert.deepEqual(sums(await createUsageReader(root)(NOW)), [306, 2, 1309, 3]);
});

test("a second pass reads only what was appended", async (t) => {
  const { root, write } = sandbox(t);
  write("a/one.jsonl", line(1, 100));
  const read = createUsageReader(root);
  await read(NOW);
  // Blank out the part already read: a reader that starts over would lose the first entry.
  const size = fs.statSync(path.join(root, "a/one.jsonl")).size;
  write("a/one.jsonl", " ".repeat(size - 1) + "\n" + line(1, 10));
  assert.deepEqual(sums(await read(NOW)), [116, 2, 116, 2]);
  assert.deepEqual(sums(await createUsageReader(root)(NOW)), [13, 1, 13, 1]); // control: a fresh reader sees only the new line
});

test("a line still being written is counted once, when it is complete", async (t) => {
  const { root, write } = sandbox(t);
  const full = line(1, 100);
  write("a/one.jsonl", full.slice(0, 40));
  const read = createUsageReader(root);
  assert.deepEqual(sums(await read(NOW)), [0, 0, 0, 0]);
  write("a/one.jsonl", full.slice(40), fs.appendFileSync);
  assert.deepEqual(sums(await read(NOW)), [103, 1, 103, 1]);
  assert.deepEqual(sums(await read(NOW)), [103, 1, 103, 1]);
});

test("a line longer than one read chunk is parsed whole, with its non-ASCII text", async (t) => {
  const { root, write } = sandbox(t);
  write("a/one.jsonl", line(1, 100) + line(1, 200, { text: "α€".repeat(600_000) }) + line(1, 300));
  assert.deepEqual(sums(await createUsageReader(root)(NOW)), [609, 3, 609, 3]);
});

test("entries leave the windows with time, and a shortened or deleted file is recounted", async (t) => {
  const { root, write } = sandbox(t);
  write("a/one.jsonl", line(1, 100) + line(2, 200));
  write("a/two.jsonl", line(1, 1000));
  const read = createUsageReader(root);
  await read(NOW);
  assert.deepEqual(sums(await read(NOW + 3.5 * HOUR)), [1106, 2, 1309, 3]);
  write("a/one.jsonl", line(1, 5));
  fs.rmSync(path.join(root, "a/two.jsonl"));
  assert.deepEqual(sums(await read(NOW)), [8, 1, 8, 1]);
});

test("a missing log folder is zero usage, not an error", async (t) => {
  const { root } = sandbox(t);
  assert.deepEqual(sums(await createUsageReader(path.join(root, "none"))(NOW)), [0, 0, 0, 0]);
});

test("the server can do other work during a pass", async (t) => {
  const { root, write } = sandbox(t);
  write("a/big.jsonl", line(1, 1).repeat(60_000)); // about 10 MB
  let ticks = 0;
  const timer = setInterval(() => ticks++, 1);
  t.after(() => clearInterval(timer));
  const u = await createUsageReader(root)(NOW);
  assert.equal(u.window7d.messages, 60_000);
  assert.ok(ticks >= 3, `the event loop ran ${ticks} times during the pass`);
});
