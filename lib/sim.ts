// One step of a simulated call: either the agent speaks (with tool calls) or the caller does.
// The browser drives the loop one step per request, so no serverless timeout is ever hit.
import { executeTool, TOOLS } from "./agent";
import { CALLER_RULES } from "./scenarios";
import { chat, isMock, MODELS } from "./sarvam";
import type { ChatMessage, Scenario, ToolEvent, Turn } from "./types";

const MAX_TOOL_ROUNDS = 4;

export function openingMessage(s: Scenario): ChatMessage {
  return { role: "user", content: `[Call connected. Dialled number: ${s.customer.phone}. Borrower on record: ${s.customer.name}]` };
}

export async function agentStep(
  scenario: Scenario,
  promptText: string,
  history: ChatMessage[]
): Promise<{ turn: Turn; history: ChatMessage[]; ended: boolean }> {
  const msgs = [...history];
  const tools: ToolEvent[] = [];
  const spoken: string[] = [];
  let latency = 0;
  let ended = false;

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const r = isMock()
      ? mockAgent(scenario, msgs)
      : await chat({
          model: MODELS.agent,
          messages: [{ role: "system", content: promptText }, ...msgs],
          tools: TOOLS,
          temperature: 0.3,
          max_tokens: 400,
        });
    latency += r.latencyMs;
    if (r.content) spoken.push(r.content);

    if (!r.tool_calls.length) {
      msgs.push({ role: "assistant", content: r.content });
      break;
    }
    msgs.push({ role: "assistant", content: r.content || null, tool_calls: r.tool_calls });
    for (const call of r.tool_calls) {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(call.function.arguments || "{}");
      } catch {
        args = { _unparsed: call.function.arguments };
      }
      const result = executeTool(call.function.name, args, scenario.customer);
      tools.push({ name: call.function.name, args, result });
      msgs.push({ role: "tool", tool_call_id: call.id, name: call.function.name, content: JSON.stringify(result) });
      if (call.function.name === "end_call") ended = true;
    }
    if (ended) break;
  }

  return {
    turn: { role: "agent", text: spoken.join(" ").trim(), tools, latencyMs: latency },
    history: msgs,
    ended,
  };
}

export async function callerStep(
  scenario: Scenario,
  turns: Turn[]
): Promise<{ turn: Turn; hungUp: boolean }> {
  const messages: ChatMessage[] = [
    { role: "system", content: `${CALLER_RULES}\n\n# Your persona\n${scenario.persona}` },
    ...turns
      .filter((t) => t.text.trim())
      .map((t): ChatMessage => ({ role: t.role === "agent" ? "user" : "assistant", content: t.text })),
  ];
  const r = isMock()
    ? mockCaller(turns)
    : await chat({ model: MODELS.caller, messages, temperature: 0.7, max_tokens: 150 });
  const hungUp = r.content.includes("[HANGUP]");
  const text = r.content.replace("[HANGUP]", "").trim();
  return { turn: { role: "caller", text, latencyMs: r.latencyMs }, hungUp };
}

// ---------- Mock mode: lets you test the pipeline locally without an API key ----------
function call(name: string, args: object) {
  return { id: "mock_" + Math.random().toString(36).slice(2, 8), type: "function" as const, function: { name, arguments: JSON.stringify(args) } };
}

function mockAgent(s: Scenario, msgs: ChatMessage[]) {
  const assistantCount = msgs.filter((m) => m.role === "assistant").length;
  const lastIsTool = msgs[msgs.length - 1]?.role === "tool";
  if (assistantCount === 0)
    return { content: `Namaste, main Riya bol rahi hoon Nimbus Finance se. Kya meri baat ${s.customer.name} ji se ho rahi hai?`, tool_calls: [], latencyMs: 5 };
  if (!lastIsTool && assistantCount === 1)
    return { content: "", tool_calls: [call("get_loan_details", { phone: s.customer.phone })], latencyMs: 5 };
  if (lastIsTool && assistantCount === 2)
    return { content: "Dhanyavaad ji, aapka din shubh ho.", tool_calls: [call("end_call", { outcome: "other" })], latencyMs: 5 };
  return { content: "Ji, samajh gayi.", tool_calls: [], latencyMs: 5 };
}

function mockCaller(turns: Turn[]) {
  const n = turns.filter((t) => t.role === "caller").length;
  return { content: n === 0 ? "Haan ji, bol raha hoon." : "[HANGUP]", tool_calls: [], latencyMs: 5 };
}
