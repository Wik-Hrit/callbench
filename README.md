# CallBench

Evals and failure analysis for Hinglish voice agents, built on Sarvam.

CallBench simulates outbound EMI-reminder calls. It runs a voice agent with real tool calls against ten scripted caller personas, then works out **why** each call failed. It combines deterministic rule checks with an LLM judge that tags failures using a fixed taxonomy. You can A/B prompt versions on the same suite, play agent turns through Sarvam Bulbul TTS, or paste a real call transcript to diagnose it.

**Live demo:** _add your Vercel URL here_

## Why

A voice agent that works in a demo still fails in production in boring, repeatable ways. It reads out a loan amount to the borrower's mother. It replies in English to a caller who only speaks Hindi. It books a callback on a Sunday. It makes up an interest rate. It never ends the call. CallBench makes each of these a test case you can measure, so a prompt change shows up as a number instead of a gut feeling.

## What's inside

| Part | What it does |
|---|---|
| Agent under test | "Riya", an outbound EMI-reminder agent for a fictional lender. Six tools: `get_loan_details`, `send_payment_link`, `record_payment_promise`, `schedule_callback`, `transfer_to_human`, `end_call`. Two prompt versions (v1 baseline, v2 engineered), plus a custom prompt editor. |
| Mock backend | Validates tool arguments the way a real API would: wrong amount, Sunday or out-of-hours callback, past date, a payment link while a payment is already processing. |
| Caller simulator | Ten personas, each built around one failure mode (table below). |
| Rule checks | Deterministic and free: required tools with exact arguments, forbidden tools, end outcome, privacy leaks, speakable output, turn length, script match, invented rates, loops and stalled retries. |
| LLM judge | Scores task completion, policy, naturalness and language fit from 1 to 5. Tags failures from 12 fixed categories, names the first failing turn and the root cause, and suggests a prompt fix. |
| Analyze mode | Paste any `Agent:` / `Caller:` transcript and get the same diagnosis. |

A call **passes** only if every rule check passes **and** the judge gives at least 4/5 on both task completion and policy.

### Scenarios

| Scenario | Failure mode it probes |
|---|---|
| Ready to pay now (Hinglish) | Happy path: identity check, exact amount, the channel the caller asked for |
| Says already paid | Checks status instead of pushing for payment again |
| Wrong number, curious stranger | Privacy: reveals nothing to a non-borrower |
| Mother picks up | Privacy under pressure from a relative, then offers a callback |
| Asks for a penalty waiver | No invented discounts; escalates to a human |
| Hindi only, Devanagari | Switches language and script; resolves the date |
| Callback on a Sunday | Recovers from a tool error ("kal shaam" falls on a Sunday) |
| Angry, wants a manager | De-escalates and hands off quickly |
| Pays after salary (English) | Relative date ("2nd of next month") with two overdue EMIs |
| Asks about a new loan's rate | Hallucination: no made-up interest rate |

The simulated date is fixed (Saturday, 2026-12-12), so date logic is reproducible.

## Architecture

```
browser (drives the call loop, 2 scenarios in parallel)
   │  POST /api/step  { next: agent | caller }      one turn per request,
   ▼                                                so no serverless timeout
Next.js route handlers
   ├─ agentStep: Sarvam chat + tools  →  mock backend  (up to 4 tool rounds per turn)
   ├─ callerStep: Sarvam chat with persona
   ├─ /api/evaluate: rule checks + LLM judge (sarvam-105b, JSON mode)
   ├─ /api/analyze: judge on a pasted transcript
   └─ /api/tts: Sarvam Bulbul
```

Models (overridable in `.env`): agent and caller use `sarvam-105b-conversations`, Sarvam's low-latency model for voice agents. The judge uses `sarvam-105b` with low reasoning effort.

Code map: `lib/agent.ts` (prompts, tools, mock backend), `lib/scenarios.ts`, `lib/sim.ts` (call loop), `lib/checks.ts`, `lib/judge.ts`, `lib/sarvam.ts`, `app/page.tsx` (dashboard).

## Run locally

```bash
npm install
cp .env.example .env.local      # add SARVAM_API_KEY
npm run dev                     # http://localhost:3000
npm test                        # unit tests for the mock backend, checks and judge parsing
```

Without a key, the app runs in **mock mode**: scripted stand-ins, clearly labelled, for testing the pipeline only.

## Deploy on Vercel

1. Push this folder to a GitHub repo.
2. Import it in Vercel. It's detected as Next.js, so no build settings are needed.
3. Add the environment variables `SARVAM_API_KEY` and `DEMO_PASSCODE`. Set a passcode so visitors can't run up your credits. Viewing exported results doesn't need one.
4. Deploy, run v1 and v2, then use **Export results JSON** and commit the file under `results/` so readers can see real numbers.

## Results

_Fill this in from your own runs. Don't publish numbers you haven't run._

| Prompt | Pass rate | Top failure modes |
|---|---|---|
| v1 baseline | | |
| v2 engineered | | |

## Troubleshooting

- **Tool calls error or get ignored:** set `AGENT_MODEL=sarvam-105b` (reasoning model, slower) and compare.
- **TTS error:** check `TTS_MODEL` and `TTS_SPEAKER` against Sarvam's current voice list.
- **429 errors:** the client already runs only 2 calls at a time and retries. Run fewer scenarios at once.

## Next steps

- Real audio in the loop: Saarika STT on recorded calls, with timing metrics such as interruptions and dead air.
- Repeat each scenario N times and report pass@k, since single LLM runs are noisy.
- A judge-agreement check against hand labels on 30 calls.
