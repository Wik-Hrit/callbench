import { PROMPTS } from "@/lib/agent";
import { errorResponse, guard } from "@/lib/guard";
import { getScenario } from "@/lib/scenarios";
import { agentStep, callerStep, openingMessage } from "@/lib/sim";
import type { ChatMessage, Turn } from "@/lib/types";

export const maxDuration = 60;

type Body = {
  scenarioId: string;
  promptVersion: string;
  customPrompt?: string;
  next: "agent" | "caller";
  turns: Turn[];
  agentHistory: ChatMessage[];
};

export async function POST(req: Request) {
  const blocked = guard(req);
  if (blocked) return blocked;
  try {
    const b = (await req.json()) as Body;
    const scenario = getScenario(b.scenarioId);
    if (!scenario) return Response.json({ error: "unknown scenario" }, { status: 400 });

    if (b.next === "agent") {
      const prompt = b.promptVersion === "custom" ? (b.customPrompt ?? "").slice(0, 12000) : PROMPTS[b.promptVersion]?.text;
      if (!prompt) return Response.json({ error: "unknown prompt version" }, { status: 400 });
      const history = b.agentHistory.length ? b.agentHistory : [openingMessage(scenario)];
      const r = await agentStep(scenario, prompt, history);
      return Response.json({ turn: r.turn, agentHistory: r.history, ended: r.ended });
    }

    const r = await callerStep(scenario, b.turns);
    // The caller's words become the next user message in the agent's history.
    const agentHistory: ChatMessage[] = r.turn.text
      ? [...b.agentHistory, { role: "user", content: r.turn.text }]
      : b.agentHistory;
    return Response.json({ turn: r.turn, agentHistory, ended: r.hungUp });
  } catch (e) {
    return errorResponse(e);
  }
}
