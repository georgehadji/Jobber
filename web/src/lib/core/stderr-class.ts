// Classifies a CLI's stderr lines for POST /api/run. Pure so it is unit-testable.
//
// Why: the route used to treat ANY stderr line containing words like "error", "auth" or
// "not found" as a run failure, so a harmless warning failed (and could kill) a run that
// would have finished. Now only lines that clearly report a failure the CLI may NOT
// signal with a non-zero exit — bad/missing credentials, auth refusals, an expired session
// or subscription, exhausted quota or credits — are "fatal". Other noteworthy lines are
// "warning": shown to the user, never a failure by themselves. The exit code, the output
// check and the report check in run-outcome.ts still decide everything else.

export type StderrClass = "fatal" | "warning" | null;

// Failures a CLI may print while still exiting 0 (the "silent false success" this gate exists for).
// Each alternative needs failure wording: a bare "quota" or "rate limit" is usually informational
// ("Quota usage: 12%", "Rate limit: 4999 remaining"), and "non-fatal" is not fatal.
const FATAL = new RegExp(
  [
    // auth refused or missing
    String.raw`unauthori[sz]ed|\bforbidden\b|not authenticated|unauthenticated`,
    String.raw`authentication (?:failed|error|required)|failed to (?:authenticate|log ?in|sign ?in)`,
    String.raw`not logged in|please (?:run )?\/?log ?in|log ?in (?:required|failed)|please sign ?in|sign ?in again|sign-?in required|you (?:must|need to) sign ?in|re-?authenticate`,
    String.raw`session (?:has )?expired|(?:token|credentials?) (?:has been |was |is |are )?(?:revoked|expired)`,
    String.raw`(?:auth|access) token (?:has )?(?:expired|is invalid|invalid)`,
    String.raw`invalid (?:x-)?(?:api[ _-]?key|credentials?|token)|api[ _-]?key (?:is )?(?:missing|invalid|not (?:set|found|provided|valid))`,
    String.raw`missing (?:api[ _-]?key|credentials?)|credentials? (?:not found|missing|invalid|are invalid)`,
    String.raw`(?:subscription|plan|account) (?:is |has )?(?:inactive|expired|suspended|disabled|been suspended)`,
    // exhausted quota, rate limit or credits
    String.raw`quota (?:exceeded|exhausted|reached|limit reached)|exceeded (?:your )?(?:current )?quota|insufficient quota|out of quota|over quota`,
    String.raw`rate[ -]?limit(?:ed| exceeded| reached| hit)|too many requests|\b429\b(?!\s*(?:ms|s|kb|mb|bytes|items|lines|files)\b)`,
    String.raw`credit balance (?:is )?too low|insufficient (?:credits?|funds|balance)|out of credits`,
    // explicit refusal or fatal error
    String.raw`permission denied|access denied|(?<!non[- ])\bfatal\b`,
  ].join("|"),
  "i",
);

// A line that says the CLI WILL try again is transient (e.g. "rate limited, retrying in 5s").
const TRANSIENT =
  /\bretrying\b|will retry|retry(?:ing)? in \d|backing off|\b(?:retry|attempt) \d+\s*(?:\/|of)\s*\d+/i;
// ...unless it also says it has stopped trying, which makes it final.
const FINAL =
  /not retrying|will not retry|won'?t retry|giving up|gave up|after \d+ (?:retries|attempts)|retries exhausted|no more retries|max(?:imum)? retries/i;

// Worth showing the user (the previous single regex, plus explicit warnings).
const NOTABLE =
  /error|denied|fatal|not found|unauthori[sz]ed|forbidden|auth|login|sign ?in|credential|api[ _-]?key|quota|rate[ -]?limit|not authenticated|warn/i;

export function classifyStderrLine(raw: string): StderrClass {
  const line = raw.trim();
  if (!line) return null;
  const transient = TRANSIENT.test(line) && !FINAL.test(line);
  if (FATAL.test(line) && !transient) return "fatal";
  if (NOTABLE.test(line)) return "warning";
  return null;
}

// Splits a chunked stream into lines (chunks may hold several lines or half of one).
// A line ends at "\n", "\r\n" or a lone "\r" (progress spinners redraw with "\r"), so
// unrelated redraws are never merged into one line. `flush()` emits a trailing line with
// no terminator; a pathologically long partial line is emitted early to bound memory.
export function makeLineSplitter(onLine: (line: string) => void, maxPartial = 65536) {
  let buf = "";
  const eol = /\r\n|\r|\n/;
  return {
    push(chunk: string) {
      buf += chunk;
      for (;;) {
        const m = eol.exec(buf);
        if (!m) break;
        // A "\r" at the very end may be the first half of "\r\n" in the next chunk.
        if (m[0] === "\r" && m.index === buf.length - 1) break;
        onLine(buf.slice(0, m.index));
        buf = buf.slice(m.index + m[0].length);
      }
      if (buf.length > maxPartial) {
        onLine(buf);
        buf = "";
      }
    },
    flush() {
      const rest = buf.replace(/\r$/, "");
      if (rest) onLine(rest);
      buf = "";
    },
  };
}
