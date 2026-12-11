// Thin Sarvam API client (server only). Docs: https://docs.sarvam.ai
import type { ChatMessage, ToolCall } from "./types";

const BASE = "https://api.sarvam.ai";

export const MODELS = {
  // Built for real-time voice agents; reasoning is always off, so latency stays low.
  agent: process.env.AGENT_MODEL || "sarvam-105b-conversations",
  caller: process.env.CALLER_MODEL || "sarvam-105b-conversations",
  // Judge gets the reasoning model.
  judge: process.env.JUDGE_MODEL || "sarvam-105b",
};

export const isMock = () => process.env.CALLBENCH_MOCK === "1" || !process.env.SARVAM_API_KEY;

function headers() {
  const key = process.env.SARVAM_API_KEY ?? "";
  return {
    "Content-Type": "application/json",
    "api-subscription-key": key,
    Authorization: `Bearer ${key}`,
  };
}

export type ChatOptions = {
  model: string;
  messages: ChatMessage[];
  tools?: unknown[];
  temperature?: number;
  max_tokens?: number;
  reasoning_effort?: "low" | "medium" | "high" | null;
  json?: boolean;
  jsonSchema?: Record<string, unknown>;
};

export type ChatResult = { content: string; tool_calls: ToolCall[]; latencyMs: number };

export async function chat(opts: ChatOptions): Promise<ChatResult> {
  const body: Record<string, unknown> = {
    model: opts.model,
    messages: opts.messages,
    temperature: opts.temperature ?? 0.4,
    max_tokens: opts.max_tokens ?? 600,
  };
  if (opts.tools) {
    body.tools = opts.tools;
    body.tool_choice = "auto";
  }
  if (opts.reasoning_effort !== undefined) body.reasoning_effort = opts.reasoning_effort;
  if (opts.jsonSchema)
    body.response_format = { type: "json_schema", json_schema: { name: "result", schema: opts.jsonSchema, strict: true } };
  else if (opts.json) body.response_format = { type: "json_object" };

  const t0 = Date.now();
  let lastErr = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`${BASE}/v1/chat/completions`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(body),
    });
    if (res.ok) {
      const data = await res.json();
      const msg = data?.choices?.[0]?.message ?? {};
      const content = String(msg.content ?? "")
        .replace(/<think>[\s\S]*?<\/think>/g, "")
        .trim();
      return { content, tool_calls: msg.tool_calls ?? [], latencyMs: Date.now() - t0 };
    }
    lastErr = `${res.status} ${(await res.text()).slice(0, 300)}`;
    // If structured outputs are rejected, fall back to plain JSON mode once.
    if (res.status === 400 && opts.jsonSchema && body.response_format) {
      body.response_format = { type: "json_object" };
      opts = { ...opts, jsonSchema: undefined };
      continue;
    }
    if (res.status !== 429 && res.status < 500) break;
    await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
  }
  throw new Error(`Sarvam chat failed: ${lastErr}`);
}

export async function tts(text: string, languageCode: string): Promise<string> {
  const res = await fetch(`${BASE}/text-to-speech`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({
      text: text.slice(0, 2000),
      target_language_code: languageCode,
      model: process.env.TTS_MODEL || "bulbul:v3",
      speaker: process.env.TTS_SPEAKER || "priya",
    }),
  });
  if (!res.ok) throw new Error(`Sarvam TTS failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return (data.audios ?? []).join(""); // base64 WAV
}
