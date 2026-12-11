import { errorResponse, guard } from "@/lib/guard";
import { judgeCall, parsePastedTranscript } from "@/lib/judge";

export const maxDuration = 60;

export async function POST(req: Request) {
  const blocked = guard(req);
  if (blocked) return blocked;
  try {
    const { transcript } = (await req.json()) as { transcript: string };
    const turns = parsePastedTranscript(String(transcript ?? "").slice(0, 20000));
    if (turns.length < 2)
      return Response.json({ error: "Paste at least two lines starting with 'Agent:' or 'Caller:'." }, { status: 400 });
    const judge = await judgeCall(turns, null);
    return Response.json({ turns, judge });
  } catch (e) {
    return errorResponse(e);
  }
}
