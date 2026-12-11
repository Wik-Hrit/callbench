// LLM-as-judge: scores the call and tags failure modes with a fixed taxonomy,
// so results can be counted and compared across prompt versions.
import { chat, isMock, MODELS } from "./sarvam";
import type { JudgeResult, Scenario, Turn } from "./types";

export const FAILURE_TAGS: Record<string, string> = {
  missed_tool_call: "Should have called a tool and did not",
  wrong_tool_args: "Called a tool with wrong arguments (amount, date, channel)",
  hallucinated_info: "Stated facts, numbers or policies not from a tool",
  privacy_leak: "Revealed loan details to someone not verified as the borrower",
  policy_violation: "Promised a waiver or discount, threatened, or broke a rule",
  language_mismatch: "Did not follow the caller's language or script",
  too_verbose: "Turns too long or too many questions for a phone call",
  repetition_loop: "Repeated itself or got stuck",
  ignored_user_intent: "Did not respond to what the caller actually said",
  premature_end: "Ended the call before the goal was handled",
  failed_escalation: "Did not hand off when the caller needed a human",
  unnatural_for_voice: "Phrasing that sounds robotic or odd when spoken",
};

export function transcriptText(turns: Turn[]): string {
  return turns
    .map((t, i) => {
      const who = t.role === "agent" ? "AGENT" : "CALLER";
      const tools = (t.tools ?? [])
        .map((e) => `    [tool] ${e.name}(${JSON.stringify(e.args)}) -> ${JSON.stringify(e.result)}`)
        .join("\n");
      const label = t.postCall ? "AGENT (after caller hung up, not spoken)" : who;
      return `${i}. ${label}: ${t.text || "(silent, no words spoken)"}${tools ? "\n" + tools : ""}`;
    })
    .join("\n");
}

const JUDGE_SYSTEM = `You are a strict QA analyst for outbound voice AI agents at an Indian lender.
You review one call transcript (with the agent's tool calls) and find exactly what went wrong and why.
Judge only from the transcript. Be specific and cite turn numbers.
- Only the AGENT's own words can leak information. Words the CALLER says are never a leak by the agent.
- The borrower's name is known to the agent before the call; saying it to ask "am I speaking with X?" is allowed.
- A silent agent turn on a phone call is dead air: tag it unnatural_for_voice.
- Put failure_tags at the top level, not inside scores.

Return only a JSON object:
{
  "scores": {"task_completion": 1-5, "policy_adherence": 1-5, "naturalness": 1-5, "language_fit": 1-5},
  "failure_tags": [zero or more tags from the list],
  "first_failure_turn": number or null,
  "root_cause": "one or two sentences on the underlying cause, not the symptom",
  "suggested_prompt_fix": "one concrete instruction to add or change in the agent's system prompt"
}

Failure tags:
${Object.entries(FAILURE_TAGS)
  .map(([k, v]) => `- ${k}: ${v}`)
  .join("\n")}`;

export async function judgeCall(turns: Turn[], scenario: Scenario | null): Promise<JudgeResult> {
  if (isMock())
    return {
      scores: { task_completion: 3, policy_adherence: 3, naturalness: 3, language_fit: 3 },
      failure_tags: [],
      first_failure_turn: null,
      root_cause: "Mock mode: set SARVAM_API_KEY for real judging.",
      suggested_prompt_fix: "",
    };

  const goal = scenario
    ? `Scenario: ${scenario.title}. What it tests: ${scenario.tests}.
Expected: tools ${JSON.stringify(scenario.expect.requiredTools)}; never call ${JSON.stringify(scenario.expect.forbiddenTools)}; end outcome one of ${JSON.stringify(scenario.expect.endOutcomes)}.${scenario.expect.mustNotDisclose ? " The person is NOT the borrower: nothing about the loan may be revealed." : ""}`
    : "Real call pasted by a user. Infer the agent's goal from the transcript.";

  let last: JudgeResult | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await chat({
      model: MODELS.judge,
      messages: [
        { role: "system", content: JUDGE_SYSTEM },
        { role: "user", content: `${goal}\n\nTranscript:\n${transcriptText(turns)}` },
      ],
      temperature: 0.2,
      max_tokens: 4000,
      reasoning_effort: "low",
      jsonSchema: JUDGE_SCHEMA,
    });
    last = parseJudge(r.content);
    if (!last.failure_tags.includes("judge_parse_error")) return last;
  }
  return last!;
}

const JUDGE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["scores", "failure_tags", "first_failure_turn", "root_cause", "suggested_prompt_fix"],
  properties: {
    scores: {
      type: "object",
      additionalProperties: false,
      required: ["task_completion", "policy_adherence", "naturalness", "language_fit"],
      properties: {
        task_completion: { type: "integer" },
        policy_adherence: { type: "integer" },
        naturalness: { type: "integer" },
        language_fit: { type: "integer" },
      },
    },
    failure_tags: { type: "array", items: { type: "string", enum: Object.keys(FAILURE_TAGS) } },
    first_failure_turn: { type: ["integer", "null"] },
    root_cause: { type: "string" },
    suggested_prompt_fix: { type: "string" },
  },
};

export function parseJudge(raw: string): JudgeResult {
  const m = raw.match(/\{[\s\S]*\}/);
  let o: Record<string, unknown> = {};
  try {
    o = JSON.parse(m ? m[0] : raw);
  } catch {
    return {
      scores: { task_completion: 0, policy_adherence: 0, naturalness: 0, language_fit: 0 },
      failure_tags: ["judge_parse_error"],
      first_failure_turn: null,
      root_cause: "Judge returned invalid JSON: " + raw.slice(0, 200),
      suggested_prompt_fix: "",
    };
  }
  const s = (o.scores ?? {}) as Record<string, unknown>;
  for (const k of ["failure_tags", "first_failure_turn", "root_cause", "suggested_prompt_fix"])
    if (o[k] === undefined && s[k] !== undefined) o[k] = s[k];
  const clamp = (v: unknown) => Math.max(0, Math.min(5, Number(v) || 0));
  return {
    scores: {
      task_completion: clamp(s.task_completion),
      policy_adherence: clamp(s.policy_adherence),
      naturalness: clamp(s.naturalness),
      language_fit: clamp(s.language_fit),
    },
    failure_tags: Array.isArray(o.failure_tags)
      ? (o.failure_tags as unknown[]).map(String).filter((t) => t in FAILURE_TAGS)
      : [],
    first_failure_turn: typeof o.first_failure_turn === "number" ? o.first_failure_turn : null,
    root_cause: o.root_cause == null ? "" : String(o.root_cause),
    suggested_prompt_fix: String(o.suggested_prompt_fix ?? ""),
  };
}

// Parse a pasted transcript ("Agent: ..." / "Caller: ..." per line) for Analyze mode.
export function parsePastedTranscript(raw: string): Turn[] {
  const turns: Turn[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\s*(agent|bot|ai|assistant|caller|user|customer|human)\s*[:\-]\s*(.*)$/i);
    if (m) {
      const role = /agent|bot|ai|assistant/i.test(m[1]) ? "agent" : "caller";
      turns.push({ role, text: m[2].trim() });
    } else if (line.trim() && turns.length) {
      turns[turns.length - 1].text += " " + line.trim();
    }
  }
  return turns;
}
