// legitimacyTone() must take its tone from the legitimacy-tier registry (templates/machines/legitimacy-tier.yml
// via the generated LEGITIMACY_TIERS table), so translated tier labels stop rendering "muted".
// Run: node --test test-legitimacy-tone.mjs
import "./alias-hooks.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as yaml from "js-yaml";

const { legitimacyTone } = await import("./src/lib/format.ts");
const { LEGITIMACY_TIERS } = await import("./src/lib/core/state-model.ts");

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const doc = yaml.load(readFileSync(join(ROOT, "templates/machines/legitimacy-tier.yml"), "utf8"));
const toneOf = {};
for (const [tone, ids] of Object.entries(doc.groups)) for (const id of ids) toneOf[id] = tone;

test("the registry yields all four tones across its tiers (the loops below are not vacuous)", () => {
  assert.deepEqual([...new Set(doc.states.map((s) => toneOf[s.id]))].sort(), ["bad", "good", "muted", "warn"]);
});

test("every id, label and alias in legitimacy-tier.yml gets its tier's tone", () => {
  const wrong = [];
  for (const s of doc.states) for (const k of [s.id, s.label, ...(s.aliases ?? [])]) {
    const got = legitimacyTone(k);
    if (got !== toneOf[s.id]) wrong.push(`${s.id}: "${k}" -> ${got}, want ${toneOf[s.id]}`);
  }
  assert.deepEqual(wrong, []);
});

test("named behaviour change: translated labels that used to be muted now carry a tone", () => {
  assert.equal(legitimacyTone("Güvenilir"), "good");
  assert.equal(legitimacyTone("Висока впевненість"), "good");
  assert.equal(legitimacyTone("Dikkatli İlerle"), "warn");
  assert.equal(legitimacyTone("Обережно"), "warn");
  assert.equal(legitimacyTone("Şüpheli"), "bad");
  assert.equal(legitimacyTone("Підозріло"), "bad");
  assert.equal(legitimacyTone("疑似虚假"), "bad");
});

test("rendered rows (emoji prefix, reason suffix) resolve to the tier's tone", () => {
  for (const s of doc.states) for (const k of [s.label, ...(s.aliases ?? [])]) {
    for (const row of [`✅ ${k}`, `⚠️ ${k} — some reason`, `🚩 ${k} - other reason`, `  ${k.toUpperCase()}  `]) {
      assert.equal(legitimacyTone(row), toneOf[s.id], row);
    }
  }
  // Control: the decoration is not what grants the tone — decoration around an unknown word stays muted.
  assert.equal(legitimacyTone("✅ Totally Unrelated — reason"), "muted");
});

test("legacy substring inputs keep their tone (fallback after the exact match)", () => {
  for (const [input, want] of [
    ["High", "good"], ["alta confianza", "good"], ["legit", "good"], ["Likely legit posting", "good"],
    ["caution", "warn"], ["precaución", "warn"], ["Be cautious", "warn"],
    ["suspicious posting", "bad"], ["sospechosa", "bad"], ["scam", "bad"], ["fake job", "bad"],
  ]) assert.equal(legitimacyTone(input), want, input);
});

test("control: unrelated and empty strings stay muted; LEGITIMACY_TIERS mirrors the yml", () => {
  assert.equal(legitimacyTone("zzqx 12345"), "muted");
  assert.equal(legitimacyTone(""), "muted");
  assert.deepEqual(LEGITIMACY_TIERS.map((t) => [t.id, t.tone]), doc.states.map((s) => [s.id, toneOf[s.id]]));
});
