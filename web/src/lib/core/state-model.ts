// Pure, node-free model of the application-status machine (STATE-MACHINES-PLAN §4.4 / Phase 4.1).
// No fs/path imports, so client components can use it. The DATA comes from templates/states.yml
// through lib/core/states.ts (the only reader); this file only interprets it. It mirrors
// lib/state-machine.mjs describe()/check() — web/test-state-model.mjs cross-checks the two.

// >>> machine:application-status:ts:begin (generated from templates/states.yml by gen-web-states.mjs -- do not edit by hand)
/** State ids, one per registry state: spell a canonical id as STATE_ID.<id>, never as a literal. */
export const STATE_ID = {
  "evaluated": "evaluated",
  "applied":   "applied",
  "responded": "responded",
  "interview": "interview",
  "offer":     "offer",
  "rejected":  "rejected",
  "discarded": "discarded",
  "skip":      "skip",
  "hired":     "hired",
} as const;

/** templates/states.yml as of generation. lib/core/states.ts uses it only when the file is unreadable. */
export const REGISTRY_FALLBACK_DOC = {
  initial: "evaluated",
  policy: { backward_between_live: "correction", unknown_input: "reject", exit_terminal: "force" },
  states: [
    { id: "evaluated", label: "Evaluated", aliases: ["evaluada"], description: "Offer evaluated with report, pending decision", terminal: false, dashboard_group: "evaluated" },
    { id: "applied", label: "Applied", aliases: ["aplicado", "enviada", "aplicada", "sent"], description: "Application submitted", terminal: false, dashboard_group: "applied" },
    { id: "responded", label: "Responded", aliases: ["respondido"], description: "Company has responded (not yet interview)", terminal: false, dashboard_group: "responded" },
    { id: "interview", label: "Interview", aliases: ["entrevista"], description: "Active interview process", terminal: false, dashboard_group: "interview" },
    { id: "offer", label: "Offer", aliases: ["oferta"], description: "Offer received", terminal: false, dashboard_group: "offer" },
    { id: "rejected", label: "Rejected", aliases: ["rechazado", "rechazada"], description: "Rejected by company", terminal: true, dashboard_group: "rejected" },
    { id: "discarded", label: "Discarded", aliases: ["descartado", "descartada", "cerrada", "cancelada"], description: "Discarded by candidate or offer closed", terminal: true, dashboard_group: "discarded" },
    { id: "skip", label: "SKIP", aliases: ["no_aplicar", "no aplicar", "skip", "monitor"], description: "Doesn't fit, don't apply", terminal: false, dashboard_group: "skip" },
    { id: "hired", label: "Hired", aliases: ["contratado", "contratada", "hired", "accepted", "accept"], description: "Offer accepted, job landed!", terminal: true, dashboard_group: "hired" },
  ],
  transitions: {
    "evaluated": ["applied", "responded", "rejected", "discarded", "skip"],
    "applied": ["responded", "interview", "rejected", "discarded", "skip"],
    "responded": ["interview", "rejected", "discarded", "skip"],
    "interview": ["offer", "rejected", "discarded", "hired"],
    "offer": ["hired", "rejected", "discarded"],
    "rejected": [],
    "discarded": [],
    "skip": ["evaluated", "discarded"],
    "hired": [],
  } as Record<string, string[]>,
};

/** templates/machines/legitimacy-tier.yml: each tier with its web badge tone (the yml `groups:`). legitimacyTone() matches against it. */
export const LEGITIMACY_TIERS: { id: string; label: string; aliases: string[]; tone: "good" | "warn" | "bad" | "muted" }[] = [
  { id: "unconfirmed", label: "Unconfirmed", aliases: ["unknown"], tone: "muted" },
  { id: "high-confidence", label: "High Confidence", aliases: ["high_confidence", "Güvenilir", "Висока впевненість", "高置信度", "高信心", "ثقة عالية"], tone: "good" },
  { id: "proceed-with-caution", label: "Proceed with Caution", aliases: ["proceed_with_caution", "Dikkatli İlerle", "Обережно", "谨慎推进", "審慎推進", "تقدم بحذر"], tone: "warn" },
  { id: "suspicious", label: "Suspicious", aliases: ["Şüpheli", "Підозріло", "疑似虚假", "疑似虚假/已过期", "疑似虛假", "疑似虛假／已過期", "مشبوهة"], tone: "bad" },
];
// <<< machine:application-status:ts:end

export type MachineState = {
  id: string;
  label: string;
  aliases: string[];
  description: string;
  terminal: boolean;
};

export type StateMachineView = {
  id: string;
  initial: string;
  states: MachineState[];
  /** forward edges: state id -> target state ids */
  transitions: Record<string, string[]>;
  /** ids of terminal states */
  terminal: string[];
  policy: { backward_between_live: string; unknown_input: string; exit_terminal: string };
};

const DEFAULT_POLICY = { backward_between_live: "correction", unknown_input: "reject", exit_terminal: "force" };

/** Build the view from a parsed templates/states.yml document. Null if it has no usable states. */
export function machineFromDoc(doc: unknown): StateMachineView | null {
  const d = (doc ?? {}) as { states?: unknown; transitions?: unknown; initial?: unknown; policy?: unknown };
  if (!Array.isArray(d.states)) return null;
  const rawEdges = d.transitions && typeof d.transitions === "object" ? (d.transitions as Record<string, unknown>) : {};
  const ids = new Set<string>();
  const parsed: { s: Omit<MachineState, "terminal">; flag: boolean | undefined }[] = [];
  for (const s of d.states as Record<string, unknown>[]) {
    if (!s || typeof s.label !== "string") continue;
    const id = typeof s.id === "string" ? s.id : s.label.toLowerCase();
    ids.add(id);
    parsed.push({
      s: {
        id,
        label: s.label,
        aliases: Array.isArray(s.aliases) ? s.aliases.filter((a): a is string => typeof a === "string") : [],
        description: typeof s.description === "string" ? s.description : "",
      },
      flag: typeof s.terminal === "boolean" ? s.terminal : undefined,
    });
  }
  if (!parsed.length) return null;
  const transitions: Record<string, string[]> = {};
  for (const { s } of parsed) {
    const t = rawEdges[s.id];
    transitions[s.id] = Array.isArray(t) ? t.map(String).filter((x) => ids.has(x)) : [];
  }
  // Terminal = explicit flag, else "no forward edges" (the states.yml convention, as in the core).
  const states = parsed.map(({ s, flag }) => ({ ...s, terminal: flag ?? transitions[s.id].length === 0 }));
  const initial = typeof d.initial === "string" && ids.has(d.initial) ? d.initial : states[0].id;
  const policy = { ...DEFAULT_POLICY, ...(d.policy && typeof d.policy === "object" ? (d.policy as Record<string, string>) : {}) };
  return { id: "application-status", initial, states, transitions, terminal: states.filter((s) => s.terminal).map((s) => s.id), policy };
}

const norm = (raw: string) => String(raw ?? "").replace(/\*\*/g, "").trim().toLowerCase();

/** Label / id / alias lookup, case-insensitive, `**` stripped (same order as the core's findState). */
export function findState(machine: StateMachineView, raw: string): MachineState | null {
  const q = norm(raw);
  if (!q) return null;
  for (const s of machine.states) {
    if (s.label.toLowerCase() === q || s.id.toLowerCase() === q || s.aliases.some((a) => a.toLowerCase() === q)) return s;
  }
  return null;
}

// Same decoration lib/status-gate.mjs strips from an existing tracker cell.
const TRAILING_DATE_RE = /\s+\(?\d{4}-\d{2}-\d{2}\)?.*$/;
const ANY_DATE_RE = /\(?\d{4}-\d{2}-\d{2}\)?/g;

/** Resolve an existing (possibly decorated: `Applied 2026-01-05`, `**Rejected**`) Status cell. */
export function resolveCell(machine: StateMachineView, raw: string): MachineState | null {
  const exact = findState(machine, raw);
  if (exact) return exact;
  const stripped = String(raw ?? "").replace(/\*\*/g, "").replace(TRAILING_DATE_RE, "").replace(ANY_DATE_RE, "").trim();
  return stripped ? findState(machine, stripped) : null;
}

// Spellings the web has always accepted for DISPLAY that templates/states.yml does not define
// (they mirror lib/status-extra-aliases.mjs plus a few Spanish/legacy ones). Pending owner
// decision D2 — do NOT widen this table; values are state ids.
const EXTRA_DISPLAY_ALIASES: Record<string, string> = {
  evaluado: STATE_ID.evaluated,
  condicional: STATE_ID.evaluated,
  hold: STATE_ID.evaluated,
  evaluar: STATE_ID.evaluated,
  verificar: STATE_ID.evaluated,
  respondida: STATE_ID.responded,
  contestada: STATE_ID.responded,
  duplicado: STATE_ID.discarded,
  repost: STATE_ID.discarded,
};

/** Display token for a raw status: the canonical label UPPERCASED; unknown text is just uppercased. */
export function canonStatus(machine: StateMachineView, s: string): string {
  const k = s.trim().toLowerCase();
  if (k === "" || k === "—" || k === "-") return "DISCARDED";
  const hit = findState(machine, k);
  if (hit) return hit.label.toUpperCase();
  const extra = Object.hasOwn(EXTRA_DISPLAY_ALIASES, k) ? EXTRA_DISPLAY_ALIASES[k] : null;
  const viaExtra = extra && machine.states.find((x) => x.id === extra);
  return viaExtra ? viaExtra.label.toUpperCase() : s.toUpperCase();
}

/**
 * States in display order. states.yml declares `hired` last (it was appended in #2050) but the
 * dashboard has always shown it as the funnel's success step, right after `offer`. This one local
 * tweak keeps that order; delete it if states.yml is reordered.
 */
export function displayStates(machine: StateMachineView): MachineState[] {
  const list = machine.states.filter((s) => s.id !== "hired");
  const hired = machine.states.find((s) => s.id === "hired");
  if (!hired) return [...machine.states];
  const at = list.findIndex((s) => s.id === "offer");
  list.splice(at < 0 ? list.length : at + 1, 0, hired);
  return list;
}

export const displayLabels = (machine: StateMachineView) => displayStates(machine).map((s) => s.label);

/** Pipeline tab values: INBOX, ALL, then every state UPPERCASED. */
export const tabValues = (machine: StateMachineView): string[] => ["INBOX", "ALL", ...displayLabels(machine).map((l) => l.toUpperCase())];

/** Analytics funnel stages: every state except SKIP (a shelved row is not a funnel stage). Local choice. */
export function funnelStages(machine: StateMachineView): { key: string; label: string }[] {
  return displayStates(machine).filter((s) => s.id !== "skip").map((s) => ({ key: s.label.toUpperCase(), label: s.label }));
}

export type LegalMoves = {
  /** the resolved current state, or null if the cell is not a state of the machine */
  current: MachineState | null;
  /** moves the server takes without ceremony (declared edges; for an unknown cell, every state) */
  forward: MachineState[];
  /** LIVE states only: every other state, allowed after an explicit confirm (D1). Empty if policy
   *  forbids it. Always empty for a terminal state: /api/status never passes --force, so the
   *  server would refuse the move (see terminalHint). */
  corrections: MachineState[];
  terminal: boolean;
};

/** What the status control should offer from `currentStatus` (any raw cell text). */
export function legalMoves(machine: StateMachineView, currentStatus: string): LegalMoves {
  const order = displayStates(machine);
  const cur = resolveCell(machine, currentStatus);
  // Unknown cell: the core treats it as a live row and accepts any state (kind 'unknown-from').
  if (!cur) return { current: null, forward: order, corrections: [], terminal: false };
  const edges = new Set(machine.transitions[cur.id] ?? []);
  const forward = order.filter((s) => edges.has(s.id));
  const corrections = cur.terminal || machine.policy.backward_between_live === "forbidden" ? [] : order.filter((s) => s.id !== cur.id && !edges.has(s.id));
  return { current: cur, forward, corrections, terminal: cur.terminal };
}

/** Confirmation text for a correction of a LIVE status (a move outside the declared forward edges). */
export function correctionPrompt(moves: LegalMoves, targetLabel: string): string {
  const from = moves.current?.label ?? "this status";
  return `${from} → ${targetLabel} is not a regular next step. It will be recorded as a correction. Continue?`;
}

/** Inline hint for a terminal status (null otherwise): the web cannot change it, the CLI can. */
export function terminalHint(moves: LegalMoves, n: string): string | null {
  if (!moves.terminal || !moves.current) return null;
  return `${moves.current.label} is a final state. To correct it, run: node set-status.mjs ${n} <State> --force`;
}

/** Prose for the assistant prompt: "Evaluated, Applied, ..." */
export const statesProse = (machine: StateMachineView) => displayLabels(machine).join(", ");
