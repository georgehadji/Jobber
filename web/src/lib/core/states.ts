import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { jobberRoot } from "@/lib/jobber";
import { machineFromDoc, REGISTRY_FALLBACK_DOC, type StateMachineView } from "@/lib/core/state-model";

/**
 * ACL for templates/states.yml — the SINGLE SOURCE OF TRUTH for canonical
 * application states (Jobber writer + dashboard reader both read it). Per the
 * web↔core contract we READ it live and never hardcode the list (the maintainer
 * once mis-listed it from memory — the file had one more). The FALLBACK below is
 * only a last resort if the file is unreadable; it is generated from the file (gen-web-states.mjs).
 *
 * THIS FILE IS THE ONLY place the web app gets the state list, aliases and transitions
 * (STATE-MACHINES-PLAN §4.4). Server code imports it; client components get the
 * machine from <MachineProvider> and interpret it with lib/core/state-model.ts (pure).
 */
export type CanonicalState = {
  id: string;
  label: string;
  aliases: string[];
  description: string;
  group: string;
};

// Last-resort copy of templates/states.yml for the unreadable-file path only. It is generated
// into lib/core/state-model.ts by gen-web-states.mjs (a stale copy fails --check and the tests),
// so there is no hand-kept list to drift.
const FALLBACK: CanonicalState[] = REGISTRY_FALLBACK_DOC.states.map((s) => ({
  id: s.id,
  label: s.label,
  aliases: [...s.aliases],
  description: s.description,
  group: s.dashboard_group,
}));
const FALLBACK_TRANSITIONS: Record<string, string[]> = REGISTRY_FALLBACK_DOC.transitions;

let cache: CanonicalState[] | null = null;
let machineCache: StateMachineView | null = null;

/** The application-status machine (states, aliases, transitions, terminal set, policy), read live. */
export function readMachine(): StateMachineView {
  if (machineCache) return machineCache;
  try {
    const raw = fs.readFileSync(path.join(jobberRoot(), "templates", "states.yml"), "utf8");
    const m = machineFromDoc(yaml.load(raw));
    if (m) return (machineCache = m);
  } catch {
    /* fall through to fallback */
  }
  return (machineCache = machineFromDoc({ states: FALLBACK, transitions: FALLBACK_TRANSITIONS })!);
}

export function readCanonicalStates(): CanonicalState[] {
  if (cache) return cache;
  try {
    const raw = fs.readFileSync(path.join(jobberRoot(), "templates", "states.yml"), "utf8");
    const doc = yaml.load(raw) as { states?: unknown };
    const list = Array.isArray(doc?.states) ? doc.states : null;
    if (list && list.length) {
      const parsed: CanonicalState[] = [];
      for (const s of list as Record<string, unknown>[]) {
        if (!s || typeof s.label !== "string") continue;
        parsed.push({
          id: typeof s.id === "string" ? s.id : s.label.toLowerCase(),
          label: s.label,
          aliases: Array.isArray(s.aliases) ? s.aliases.filter((a): a is string => typeof a === "string") : [],
          description: typeof s.description === "string" ? s.description : "",
          group: typeof s.dashboard_group === "string" ? s.dashboard_group : (typeof s.id === "string" ? s.id : s.label.toLowerCase()),
        });
      }
      if (parsed.length) {
        cache = parsed;
        return parsed;
      }
    }
  } catch {
    /* fall through to fallback */
  }
  cache = FALLBACK;
  return FALLBACK;
}

export function canonicalLabels(): string[] {
  return readCanonicalStates().map((s) => s.label);
}

/** Map any raw status (label/id/alias, case-insensitive) to its canonical label,
 *  or null if unrecognized. */
export function canonicalizeStatus(raw: string): string | null {
  const q = raw.trim().toLowerCase().replace(/\*\*/g, "");
  if (!q) return null;
  for (const s of readCanonicalStates()) {
    if (s.label.toLowerCase() === q || s.id.toLowerCase() === q || s.aliases.some((a) => a.toLowerCase() === q)) {
      return s.label;
    }
  }
  return null;
}
