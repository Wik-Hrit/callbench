import { connection } from "next/server";
import { isMock, MODELS } from "@/lib/sarvam";

export async function GET() {
  await connection(); // read env at request time, not build time
  return Response.json({ mock: isMock(), models: MODELS, passcode: Boolean(process.env.DEMO_PASSCODE) });
}
