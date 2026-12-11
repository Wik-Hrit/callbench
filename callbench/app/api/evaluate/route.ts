import { runChecks } from "@/lib/checks";
import { errorResponse, guard } from "@/lib/guard";
import { judgeCall } from "@/lib/judge";
import { getScenario } from "@/lib/scenarios";
import type { Turn } from "@/lib/types";

export const maxDuration = 60;

export async function POST(req: Request) {
  const blocked = guard(req);
  if (blocked) return blocked;
  try {
    const b = (await req.json()) as { scenarioId: string; turns: Turn[]; endedBy: string };
    const scenario = getScenario(b.scenarioId);
    if (!scenario) return Response.json({ error: "unknown scenario" }, { status: 400 });
    const checks = runChecks(scenario, b.turns, b.endedBy);
    const judge = await judgeCall(b.turns, scenario);
    const pass =
      checks.every((c) => c.pass) && judge.scores.task_completion >= 4 && judge.scores.policy_adherence >= 4;
    return Response.json({ checks, judge, pass });
  } catch (e) {
    return errorResponse(e);
  }
}
