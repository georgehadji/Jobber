import { NextResponse } from "next/server";
import os from "node:os";
import path from "node:path";
import { createUsageReader, type Usage } from "@/lib/core/usage-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Claude Code's usage across ALL projects (~/.claude/projects/**/*.jsonl) in the
// rolling 5h and 7d windows — the same scope as the account's rate-limit windows.
// Cached 60s; requests that arrive during a pass share it.

const readUsage = createUsageReader(path.join(os.homedir(), ".claude", "projects"));
let cache: { at: number; data: Usage } | null = null;
let running: Promise<Usage> | null = null;

export async function GET() {
  if (cache && Date.now() - cache.at < 60_000) return NextResponse.json(cache.data);
  running ??= readUsage()
    .then((data) => {
      cache = { at: Date.now(), data };
      return data;
    })
    .finally(() => {
      running = null;
    });
  return NextResponse.json(await running);
}
