import { errorResponse, guard } from "@/lib/guard";
import { isMock, tts } from "@/lib/sarvam";

export async function POST(req: Request) {
  const blocked = guard(req);
  if (blocked) return blocked;
  if (isMock()) return Response.json({ error: "TTS needs SARVAM_API_KEY" }, { status: 400 });
  try {
    const { text } = (await req.json()) as { text: string };
    // Devanagari text -> hi-IN; Latin Hinglish also reads best with hi-IN on Bulbul.
    const audio = await tts(String(text ?? ""), "hi-IN");
    return Response.json({ audio });
  } catch (e) {
    return errorResponse(e);
  }
}
