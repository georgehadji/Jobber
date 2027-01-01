import fs from "node:fs/promises";
import path from "node:path";

// Sums Claude Code's per-message token usage over the rolling 5h and 7d windows.
// The logs can reach gigabytes and are append-only, so the reader works in small
// async chunks (the server keeps answering) and remembers where it stopped in
// each file: after the first pass only new lines are read.

export type Usage = {
  window5h: { tokens: number; messages: number };
  window7d: { tokens: number; messages: number };
  computedAt: number;
};

type FileState = { offset: number; entries: { ts: number; tokens: number }[] };

const HOUR = 3600 * 1000;
const WEEK = 7 * 24 * HOUR;
const CHUNK = 1024 * 1024;
const NEWLINE = 10;

async function* walkJsonl(dir: string): AsyncGenerator<string> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walkJsonl(p);
    else if (e.isFile() && e.name.endsWith(".jsonl")) yield p;
  }
}

/** Collect the usage entries of `lines`, which holds complete lines only. */
function collect(lines: Buffer, since: number, entries: FileState["entries"]): void {
  let hit = lines.indexOf('"usage"');
  while (hit !== -1) {
    const end = lines.indexOf(NEWLINE, hit);
    try {
      const d = JSON.parse(lines.toString("utf8", lines.lastIndexOf(NEWLINE, hit) + 1, end));
      const u = d.message?.usage;
      const ts = d.timestamp ? Date.parse(d.timestamp) : NaN;
      if (u && ts >= since) {
        entries.push({ ts, tokens: (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_creation_input_tokens || 0) });
      }
    } catch {
      /* not a usage line */
    }
    hit = lines.indexOf('"usage"', end);
  }
}

/** Read what was appended since the last pass. A line still being written waits for the next one. */
async function readAppended(file: string, state: FileState, since: number): Promise<void> {
  const fh = await fs.open(file, "r");
  try {
    const buf = Buffer.allocUnsafe(CHUNK);
    let partial: Buffer = Buffer.alloc(0);
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, CHUNK, state.offset + partial.length);
      if (bytesRead === 0) return;
      const data = Buffer.concat([partial, buf.subarray(0, bytesRead)]);
      const complete = data.lastIndexOf(NEWLINE) + 1;
      collect(data.subarray(0, complete), since, state.entries);
      state.offset += complete;
      partial = data.subarray(complete);
    }
  } finally {
    await fh.close();
  }
}

/** A reader for the logs under `root`. Do not run two passes of one reader at the same time. */
export function createUsageReader(root: string): (now?: number) => Promise<Usage> {
  let files = new Map<string, FileState>();
  return async (now = Date.now()) => {
    const since = now - WEEK;
    const seen = new Map<string, FileState>();
    const usage: Usage = { window5h: { tokens: 0, messages: 0 }, window7d: { tokens: 0, messages: 0 }, computedAt: now };
    for await (const file of walkJsonl(root)) {
      const st = await fs.stat(file).catch(() => null);
      if (!st || st.mtimeMs < since - HOUR) continue;
      let state = files.get(file);
      if (!state || st.size < state.offset) state = { offset: 0, entries: [] };
      seen.set(file, state);
      if (st.size > state.offset) await readAppended(file, state, since).catch(() => {});
      state.entries = state.entries.filter((e) => e.ts >= since);
      for (const e of state.entries) {
        usage.window7d.tokens += e.tokens;
        usage.window7d.messages += 1;
        if (e.ts >= now - 5 * HOUR) {
          usage.window5h.tokens += e.tokens;
          usage.window5h.messages += 1;
        }
      }
    }
    files = seen;
    return usage;
  };
}
