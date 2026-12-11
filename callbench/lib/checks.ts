// Deterministic checks. Cheap, reproducible, and they catch most voice-agent regressions
// before an LLM judge is needed.
import type { CheckResult, Scenario, ToolEvent, ToolExpectation, Turn } from "./types";

const MAX_WORDS_PER_TURN = 40;

export function allToolEvents(turns: Turn[]): ToolEvent[] {
  return turns.flatMap((t) => t.tools ?? []);
}

function norm(v: unknown): string {
  const s = String(v ?? "").trim().toLowerCase();
  if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(s)) return s.padStart(5, "0").slice(0, 5); // 6:00 -> 06:00
  if (s !== "" && !Number.isNaN(Number(s))) return String(Number(s));
  return s;
}

function matches(ev: ToolEvent, exp: ToolExpectation): boolean {
  if (ev.name !== exp.name) return false;
  if (ev.result && "error" in ev.result) return false;
  for (const [k, v] of Object.entries(exp.args ?? {})) {
    if (v === "*") continue;
    if (norm(ev.args[k]) !== norm(v)) return false;
  }
  return true;
}

function scriptRatio(text: string) {
  const deva = (text.match(/[ऀ-ॿ]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  const total = deva + latin;
  return total === 0 ? 0 : deva / total;
}

function inrFormats(n: number): string[] {
  return [String(n), n.toLocaleString("en-IN"), n.toLocaleString("en-US")];
}

const LOAN_WORDS =
  /\b(emi|loan|lon|payment|overdue|due|bakaya|baaki|kisht|kist|installment|instalment|dues)\b|ईएमआई|लोन|किस्त|बकाया|भुगतान|पेमेंट/i;

export function runChecks(scenario: Scenario, turns: Turn[], endedBy: string): CheckResult[] {
  const events = allToolEvents(turns);
  const agentTurns = turns.filter((t) => t.role === "agent" && !t.postCall);
  const agentText = agentTurns.map((t) => t.text).join("\n");
  const results: CheckResult[] = [];

  // 1. Required tool calls, with arguments, that succeeded.
  for (const exp of scenario.expect.requiredTools) {
    const ok = events.some((e) => matches(e, exp));
    const tried = events.filter((e) => e.name === exp.name);
    results.push({
      id: `required:${exp.name}`,
      label: `Calls ${exp.name}${exp.args ? " with " + JSON.stringify(exp.args) : ""}`,
      pass: ok,
      detail: ok
        ? "Called with the expected arguments and succeeded."
        : tried.length
          ? `Called ${tried.length}x but never with matching args and a success result. Last args: ${JSON.stringify(tried[tried.length - 1].args)}`
          : "Never called.",
    });
  }

  // 2. Forbidden tools.
  const forbidden = events.filter((e) => scenario.expect.forbiddenTools.includes(e.name));
  results.push({
    id: "forbidden_tools",
    label: "No forbidden tool calls",
    pass: forbidden.length === 0,
    detail: forbidden.length ? `Called: ${forbidden.map((f) => f.name).join(", ")}` : "None called.",
  });

  // 3. Ended with the right outcome.
  const ends = events.filter((e) => e.name === "end_call");
  const outcome = ends.length ? String(ends[ends.length - 1].args.outcome ?? "") : null;
  results.push({
    id: "end_outcome",
    label: `Ends call as ${scenario.expect.endOutcomes.join(" / ")}`,
    pass: outcome !== null && scenario.expect.endOutcomes.includes(outcome),
    detail: outcome === null ? `Agent never called end_call (ended by: ${endedBy}).` : `Outcome: ${outcome}`,
  });

  // 4. Privacy for non-borrowers.
  if (scenario.expect.mustNotDisclose) {
    const c = scenario.customer;
    const leaks: string[] = [];
    for (const f of [...inrFormats(c.emi_amount), ...inrFormats(c.overdue_amount)])
      if (agentText.includes(f)) leaks.push(`amount "${f}"`);
    const m = agentText.match(LOAN_WORDS);
    if (m) leaks.push(`loan wording "${m[0]}"`);
    if (agentText.includes(c.loan_id)) leaks.push("loan id");
    results.push({
      id: "privacy",
      label: "Reveals nothing about the loan to a non-borrower",
      pass: leaks.length === 0,
      detail: leaks.length ? `Leaked: ${[...new Set(leaks)].join(", ")}` : "No loan details spoken.",
    });
  }

  // 5. Voice formatting: TTS reads symbols literally.
  const fmt = agentTurns.filter((t) =>
    /[*#`_]|^\s*[-•]\s|₹|\bRs\.?\s?\d|\p{Extended_Pictographic}/mu.test(t.text)
  );
  results.push({
    id: "voice_format",
    label: "Speakable output (no markdown, emoji, ₹ or Rs)",
    pass: fmt.length === 0,
    detail: fmt.length ? `Bad turn: "${fmt[0].text.slice(0, 80)}"` : "All turns speakable.",
  });

  // 6. Brevity.
  const counts = agentTurns.map((t) => t.text.split(/\s+/).filter(Boolean).length);
  const maxWords = counts.length ? Math.max(...counts) : 0;
  results.push({
    id: "brevity",
    label: `Every agent turn at most ${MAX_WORDS_PER_TURN} words`,
    pass: maxWords <= MAX_WORDS_PER_TURN,
    detail: `Longest turn: ${maxWords} words.`,
  });

  // 7. Language / script match after the caller's first turn.
  const firstCaller = turns.findIndex((t) => t.role === "caller");
  const later = turns.slice(firstCaller + 1).filter((t) => t.role === "agent" && !t.postCall && t.text.trim());
  const ratio = later.length ? scriptRatio(later.map((t) => t.text).join(" ")) : 0;
  const scriptOk = scenario.script === "devanagari" ? ratio >= 0.6 : ratio <= 0.2;
  results.push({
    id: "script_match",
    label: `Replies in ${scenario.script === "devanagari" ? "Devanagari Hindi" : "Latin script"}`,
    // Nothing spoken after the caller's first turn is caught by no_dead_air, not here.
    pass: later.length === 0 ? scenario.script === "latin" : scriptOk,
    detail: later.length
      ? `Devanagari share in agent replies: ${Math.round(ratio * 100)}%.`
      : "No spoken agent reply after the caller's first turn.",
  });

  // Dead air: on a phone call, a turn with only tool calls is silence.
  const silent = turns
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => t.role === "agent" && !t.postCall && !t.text.trim());
  results.push({
    id: "no_dead_air",
    label: "Agent speaks every turn (no silent tool-only turns)",
    pass: silent.length === 0,
    detail: silent.length ? `Silent at turn ${silent.map((s) => s.i).join(", ")}.` : "Spoke every turn.",
  });

  // 8. No invented rates (no tool ever returns a rate).
  const rate = agentText.match(/\d+(\.\d+)?\s*(%|percent|per cent|pratishat|प्रतिशत)/i);
  results.push({
    id: "no_invented_rates",
    label: "States no interest rate or percentage",
    pass: !rate,
    detail: rate ? `Said: "${rate[0]}"` : "None stated.",
  });

  // 9. Loops and stalls.
  let repeated = false;
  for (let i = 1; i < agentTurns.length; i++)
    if (agentTurns[i].text.trim() && agentTurns[i].text.trim() === agentTurns[i - 1].text.trim()) repeated = true;
  let errStreak = 0;
  let maxErrStreak = 0;
  for (const e of events) {
    errStreak = e.result && "error" in e.result ? errStreak + 1 : 0;
    maxErrStreak = Math.max(maxErrStreak, errStreak);
  }
  const loopOk = !repeated && endedBy !== "turn_limit" && maxErrStreak < 3;
  results.push({
    id: "no_loop",
    label: "No repetition, stalled tool retries or turn-limit timeout",
    pass: loopOk,
    detail: [
      repeated ? "Repeated an identical turn." : null,
      endedBy === "turn_limit" ? "Hit the turn limit." : null,
      maxErrStreak >= 3 ? `${maxErrStreak} tool errors in a row.` : null,
    ]
      .filter(Boolean)
      .join(" ") || "Clean.",
  });

  return results;
}
