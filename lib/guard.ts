// Optional passcode so a public deployment can't burn your Sarvam credits.
export function guard(req: Request): Response | null {
  const code = process.env.DEMO_PASSCODE;
  if (!code) return null;
  if (req.headers.get("x-passcode") === code) return null;
  return Response.json({ error: "passcode_required" }, { status: 401 });
}

export function errorResponse(e: unknown) {
  return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
}
