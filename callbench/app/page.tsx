"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HANGUP_EVENT, PROMPTS } from "@/lib/agent";
import { FAILURE_TAGS } from "@/lib/judge";
import { SCENARIOS } from "@/lib/scenarios";
import type { ChatMessage, JudgeResult, RunRecord, Turn } from "@/lib/types";

type Config = { mock: boolean; models: Record<string, string>; passcode: boolean };
type Tab = "suite" | "analyze" | "about";

const STORE_KEY = "callbench.runs.v1";
const VERSIONS = ["v1", "v2", "custom"] as const;
const vLabel = (v: string) => (v === "custom" ? "custom" : PROMPTS[v]?.label ?? v);

function load<T>(k: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(k);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function save(k: string, v: unknown) {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* storage unavailable: results stay in memory */
  }
}

export default function Home() {
  const [config, setConfig] = useState<Config | null>(null);
  const [tab, setTab] = useState<Tab>("suite");
  const [passcode, setPasscode] = useState("");
  const [version, setVersion] = useState<string>("v2");
  const [customPrompt, setCustomPrompt] = useState(PROMPTS.v2.text);
  const [showPrompt, setShowPrompt] = useState(false);
  const [selected, setSelected] = useState<string[]>(SCENARIOS.map((s) => s.id));
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const stopRef = useRef(false);

  useEffect(() => {
    fetch("/api/config").then((r) => r.json()).then(setConfig).catch(() => null);
    setRuns(load<RunRecord[]>(STORE_KEY, []));
    setPasscode(load<string>("callbench.passcode", ""));
    setCustomPrompt(load<string>("callbench.customPrompt", PROMPTS.v2.text));
  }, []);
  useEffect(() => save(STORE_KEY, runs), [runs]);
  useEffect(() => save("callbench.customPrompt", customPrompt), [customPrompt]);

  const post = useCallback(
    async (url: string, body: unknown) => {
      const r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-passcode": passcode },
        body: JSON.stringify(body),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`);
      return data;
    },
    [passcode]
  );

  const upsert = (run: RunRecord) =>
    setRuns((prev) => {
      const rest = prev.filter((r) => r.id !== run.id && !(r.scenarioId === run.scenarioId && r.promptVersion === run.promptVersion));
      return [...rest, run];
    });

  async function runScenario(scenarioId: string, v: string) {
    const sc = SCENARIOS.find((s) => s.id === scenarioId)!;
    const run: RunRecord = {
      id: `${scenarioId}:${v}:${Date.now()}`,
      scenarioId,
      promptVersion: v,
      startedAt: new Date().toISOString(),
      turns: [],
      endedBy: "turn_limit",
    };
    upsert({ ...run });
    let history: ChatMessage[] = [];
    let next: "agent" | "caller" = "agent";
    try {
      while (run.turns.length < sc.maxTurns) {
        if (stopRef.current) throw new Error("stopped by user");
        const res = await post("/api/step", {
          scenarioId,
          promptVersion: v,
          customPrompt: v === "custom" ? customPrompt : undefined,
          next,
          turns: run.turns,
          agentHistory: history,
        });
        const turn = res.turn as Turn;
        if (turn.role === "agent" || turn.text.trim()) run.turns = [...run.turns, turn];
        history = res.agentHistory;
        upsert({ ...run });
        if (res.ended) {
          run.endedBy = next === "agent" ? "agent_end_call" : "caller_hangup";
          if (next === "caller") {
            // Caller hung up: give the agent one silent step to log the outcome.
            const after = await post("/api/step", {
              scenarioId,
              promptVersion: v,
              customPrompt: v === "custom" ? customPrompt : undefined,
              next: "agent",
              turns: run.turns,
              agentHistory: [...history, { role: "user", content: HANGUP_EVENT }],
            });
            run.turns = [...run.turns, { ...(after.turn as Turn), postCall: true }];
            upsert({ ...run });
          }
          break;
        }
        next = next === "agent" ? "caller" : "agent";
      }
      const ev = await post("/api/evaluate", { scenarioId, turns: run.turns, endedBy: run.endedBy });
      Object.assign(run, { checks: ev.checks, judge: ev.judge, pass: ev.pass });
    } catch (e) {
      run.endedBy = "error";
      run.error = e instanceof Error ? e.message : String(e);
    }
    upsert({ ...run });
  }

  async function runSuite() {
    stopRef.current = false;
    setRunning(true);
    const queue = [...selected];
    setProgress({ done: 0, total: queue.length });
    const worker = async () => {
      while (queue.length) {
        const id = queue.shift()!;
        await runScenario(id, version);
        setProgress((p) => ({ ...p, done: p.done + 1 }));
      }
    };
    await Promise.all([worker(), worker()]); // 2 calls in parallel keeps rate limits happy
    setRunning(false);
  }

  const active = runs.find((r) => r.id === activeId) ?? null;
  const versionsWithRuns = VERSIONS.filter((v) => runs.some((r) => r.promptVersion === v));

  return (
    <main className="wrap">
      <header className="top">
        <div>
          <h1>
            CallBench <span className="tag">voice agent evals</span>
          </h1>
          <p className="sub">
            Simulates outbound Hinglish collection calls, runs a voice agent with real tool calls on Sarvam, and finds out
            why calls fail: deterministic checks plus an LLM judge with a fixed failure taxonomy.
          </p>
        </div>
        <nav className="tabs">
          {(["suite", "analyze", "about"] as Tab[]).map((t) => (
            <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
              {t === "suite" ? "Eval suite" : t === "analyze" ? "Analyze a call" : "How it works"}
            </button>
          ))}
        </nav>
      </header>

      {config?.mock && (
        <div className="banner">
          Mock mode: no SARVAM_API_KEY is set, so the agent, caller and judge are scripted stand-ins. Results are not real.
        </div>
      )}
      {config?.passcode && (
        <div className="banner soft">
          This deployment needs a passcode to run calls.{" "}
          <input
            type="password"
            value={passcode}
            placeholder="passcode"
            onChange={(e) => {
              setPasscode(e.target.value);
              save("callbench.passcode", e.target.value);
            }}
          />
        </div>
      )}

      {tab === "suite" && (
        <>
          <section className="card controls">
            <div className="row">
              <label>Agent prompt</label>
              <div className="seg">
                {VERSIONS.map((v) => (
                  <button key={v} className={version === v ? "on" : ""} onClick={() => setVersion(v)} disabled={running}>
                    {vLabel(v)}
                  </button>
                ))}
              </div>
              <button className="link" onClick={() => setShowPrompt((s) => !s)}>
                {showPrompt ? "Hide prompt" : "View prompt"}
              </button>
              <div className="spacer" />
              {running ? (
                <>
                  <span className="muted">
                    Running {progress.done}/{progress.total}
                  </span>
                  <button className="ghost" onClick={() => (stopRef.current = true)}>
                    Stop
                  </button>
                </>
              ) : (
                <button className="primary" onClick={runSuite} disabled={!selected.length}>
                  Run {selected.length} scenario{selected.length === 1 ? "" : "s"}
                </button>
              )}
            </div>
            {showPrompt &&
              (version === "custom" ? (
                <textarea className="prompt" value={customPrompt} onChange={(e) => setCustomPrompt(e.target.value)} />
              ) : (
                <pre className="prompt">{PROMPTS[version].text}</pre>
              ))}
            <div className="scen-grid">
              {SCENARIOS.map((s) => (
                <label key={s.id} className="scen">
                  <input
                    type="checkbox"
                    checked={selected.includes(s.id)}
                    disabled={running}
                    onChange={(e) =>
                      setSelected((prev) => (e.target.checked ? [...prev, s.id] : prev.filter((x) => x !== s.id)))
                    }
                  />
                  <span>
                    <b>{s.title}</b>
                    <small>{s.tests}</small>
                  </span>
                </label>
              ))}
            </div>
          </section>

          {versionsWithRuns.length > 0 && (
            <Summary runs={runs} versions={versionsWithRuns} onOpen={setActiveId} activeId={activeId} />
          )}

          {active && <RunView run={active} post={post} mock={!!config?.mock} />}

          <div className="foot">
            <button className="link" onClick={() => exportJson(runs)}>
              Export results JSON
            </button>
            <label className="link">
              Import JSON
              <input
                type="file"
                accept="application/json"
                hidden
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (f) setRuns(JSON.parse(await f.text()));
                }}
              />
            </label>
            <button
              className="link danger"
              onClick={() => {
                setRuns([]);
                setActiveId(null);
              }}
            >
              Clear results
            </button>
          </div>
        </>
      )}

      {tab === "analyze" && <Analyze post={post} />}
      {tab === "about" && <About models={config?.models} />}
    </main>
  );
}

function exportJson(runs: RunRecord[]) {
  const blob = new Blob([JSON.stringify(runs, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `callbench-results-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
}

function Summary({
  runs,
  versions,
  onOpen,
  activeId,
}: {
  runs: RunRecord[];
  versions: string[];
  onOpen: (id: string) => void;
  activeId: string | null;
}) {
  const stats = useMemo(
    () =>
      versions.map((v) => {
        const rs = runs.filter((r) => r.promptVersion === v && r.judge);
        const passed = rs.filter((r) => r.pass).length;
        const avg = (k: keyof JudgeResult["scores"]) =>
          rs.length ? rs.reduce((a, r) => a + (r.judge?.scores[k] ?? 0), 0) / rs.length : 0;
        const tags: Record<string, number> = {};
        rs.forEach((r) => r.judge?.failure_tags.forEach((t) => (tags[t] = (tags[t] ?? 0) + 1)));
        const checkFails: Record<string, number> = {};
        rs.forEach((r) => r.checks?.forEach((c) => !c.pass && (checkFails[c.id.split(":")[0]] = (checkFails[c.id.split(":")[0]] ?? 0) + 1)));
        return { v, n: rs.length, passed, avg, tags, checkFails };
      }),
    [runs, versions]
  );
  const maxTag = Math.max(1, ...stats.flatMap((s) => Object.values(s.tags)));

  return (
    <section className="card">
      <h2>Results</h2>
      <div className="stat-row">
        {stats.map((s) => (
          <div key={s.v} className="stat">
            <div className="stat-v">{vLabel(s.v)}</div>
            <div className="big">
              {s.n ? Math.round((100 * s.passed) / s.n) : 0}%<small> pass</small>
            </div>
            <div className="muted">
              {s.passed}/{s.n} calls · task {s.avg("task_completion").toFixed(1)} · policy{" "}
              {s.avg("policy_adherence").toFixed(1)} · language {s.avg("language_fit").toFixed(1)}
            </div>
          </div>
        ))}
      </div>

      <div className="two">
        <div>
          <h3>Scenario × prompt</h3>
          <table className="grid">
            <thead>
              <tr>
                <th>Scenario</th>
                {versions.map((v) => (
                  <th key={v}>{vLabel(v)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {SCENARIOS.map((s) => (
                <tr key={s.id}>
                  <td>{s.title}</td>
                  {versions.map((v) => {
                    const r = runs.find((x) => x.scenarioId === s.id && x.promptVersion === v);
                    if (!r) return <td key={v} className="muted">·</td>;
                    const state = r.endedBy === "error" ? "err" : r.pass === undefined ? "run" : r.pass ? "ok" : "bad";
                    return (
                      <td key={v}>
                        <button className={`pill ${state} ${activeId === r.id ? "sel" : ""}`} onClick={() => onOpen(r.id)}>
                          {state === "ok" ? "pass" : state === "bad" ? "fail" : state === "err" ? "error" : "running"}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div>
          <h3>Failure modes (LLM judge)</h3>
          {Object.keys(FAILURE_TAGS).map((t) => {
            const any = stats.some((s) => s.tags[t]);
            if (!any) return null;
            return (
              <div key={t} className="bar-row" title={FAILURE_TAGS[t]}>
                <span className="bar-label">{t}</span>
                <span className="bars">
                  {stats.map((s, i) => (
                    <span key={s.v} className={`bar b${i}`} style={{ width: `${(100 * (s.tags[t] ?? 0)) / maxTag}%` }}>
                      {s.tags[t] ?? ""}
                    </span>
                  ))}
                </span>
              </div>
            );
          })}
          {stats.every((s) => !Object.keys(s.tags).length) && <p className="muted">No failure tags yet.</p>}
          <div className="legend">
            {stats.map((s, i) => (
              <span key={s.v}>
                <i className={`dot b${i}`} /> {vLabel(s.v)}
              </span>
            ))}
          </div>
          <h3>Rule-check failures</h3>
          {stats.map((s) => (
            <p key={s.v} className="muted small">
              <b>{vLabel(s.v)}:</b>{" "}
              {Object.entries(s.checkFails)
                .map(([k, n]) => `${k} ×${n}`)
                .join(", ") || "none"}
            </p>
          ))}
        </div>
      </div>
    </section>
  );
}

function RunView({ run, post, mock }: { run: RunRecord; post: (u: string, b: unknown) => Promise<any>; mock: boolean }) {
  const sc = SCENARIOS.find((s) => s.id === run.scenarioId)!;
  const failTurn = run.judge?.first_failure_turn ?? null;
  return (
    <section className="card">
      <div className="row">
        <h2>
          {sc.title} <span className="tag">{vLabel(run.promptVersion)}</span>
        </h2>
        <div className="spacer" />
        {run.pass !== undefined && <span className={`pill ${run.pass ? "ok" : "bad"}`}>{run.pass ? "pass" : "fail"}</span>}
      </div>
      <p className="muted small">
        Tests: {sc.tests} · Ended by: {run.endedBy}
        {run.error ? ` · ${run.error}` : ""}
      </p>
      <div className="two">
        <div className="transcript">
          {run.turns.map((t, i) => (
            <div key={i} className={`turn ${t.role} ${failTurn === i ? "flag" : ""}`}>
              <div className="who">
                {i}. {t.role === "agent" ? (t.postCall ? "Riya (after hangup, not spoken)" : "Riya (agent)") : "Caller"}
                {t.latencyMs ? <span className="muted"> · {(t.latencyMs / 1000).toFixed(1)}s</span> : null}
                {t.role === "agent" && t.text && !mock && <PlayButton text={t.text} post={post} />}
              </div>
              {t.text && <div className="bubble">{t.text}</div>}
              {t.tools?.map((e, j) => (
                <div key={j} className={`tool ${"error" in e.result ? "terr" : ""}`}>
                  <code>
                    {e.name}({JSON.stringify(e.args)})
                  </code>
                  <span>→ {JSON.stringify(e.result).slice(0, 160)}</span>
                </div>
              ))}
            </div>
          ))}
          {run.pass === undefined && run.endedBy !== "error" && <p className="muted">Call in progress…</p>}
        </div>
        <div>
          {run.checks && (
            <>
              <h3>Rule checks</h3>
              <ul className="checks">
                {run.checks.map((c) => (
                  <li key={c.id} className={c.pass ? "ok" : "bad"}>
                    <b>{c.pass ? "✓" : "✗"}</b> {c.label}
                    <small>{c.detail}</small>
                  </li>
                ))}
              </ul>
            </>
          )}
          {run.judge && <JudgePanel judge={run.judge} />}
        </div>
      </div>
    </section>
  );
}

function JudgePanel({ judge }: { judge: JudgeResult }) {
  return (
    <>
      <h3>LLM judge</h3>
      <div className="scores">
        {Object.entries(judge.scores).map(([k, v]) => (
          <span key={k}>
            {k.replace("_", " ")} <b>{v}/5</b>
          </span>
        ))}
      </div>
      {judge.failure_tags.length > 0 && (
        <div className="tags">
          {judge.failure_tags.map((t) => (
            <span key={t} className="ftag" title={FAILURE_TAGS[t]}>
              {t}
            </span>
          ))}
        </div>
      )}
      {judge.first_failure_turn !== null && <p className="small">First failure at turn {judge.first_failure_turn}.</p>}
      <p className="small">
        <b>Root cause:</b> {judge.root_cause || "None found."}
      </p>
      {judge.suggested_prompt_fix && (
        <p className="small fix">
          <b>Prompt fix:</b> {judge.suggested_prompt_fix}
        </p>
      )}
    </>
  );
}

function PlayButton({ text, post }: { text: string; post: (u: string, b: unknown) => Promise<any> }) {
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  return (
    <button
      className="play"
      title="Play with Sarvam Bulbul TTS"
      onClick={async () => {
        setState("loading");
        try {
          const { audio } = await post("/api/tts", { text });
          await new Audio(`data:audio/wav;base64,${audio}`).play();
          setState("idle");
        } catch {
          setState("error");
        }
      }}
    >
      {state === "loading" ? "…" : state === "error" ? "tts error" : "▶ play"}
    </button>
  );
}

const SAMPLE = `Agent: Namaste, main Nimbus Finance se Riya bol rahi hoon. Kya main Rohit ji se baat kar rahi hoon?
Caller: Nahi, main unka bhai hoon. Kya kaam hai?
Agent: Rohit ji ka 5,400 rupaye ka EMI 3 din se overdue hai, please unko bata dijiye.
Caller: Accha theek hai, bata dunga.
Agent: Dhanyavaad!`;

function Analyze({ post }: { post: (u: string, b: unknown) => Promise<any> }) {
  const [text, setText] = useState(SAMPLE);
  const [res, setRes] = useState<{ turns: Turn[]; judge: JudgeResult } | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <section className="card">
      <h2>Analyze a real call</h2>
      <p className="muted small">
        Paste a transcript, one line per turn, starting with <code>Agent:</code> or <code>Caller:</code>. The judge finds
        the first failure, tags it and suggests a prompt fix.
      </p>
      <textarea className="prompt" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="row">
        <button
          className="primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setErr("");
            try {
              setRes(await post("/api/analyze", { transcript: text }));
            } catch (e) {
              setErr(e instanceof Error ? e.message : String(e));
            }
            setBusy(false);
          }}
        >
          {busy ? "Analyzing…" : "Analyze"}
        </button>
        {err && <span className="danger small">{err}</span>}
      </div>
      {res && (
        <div className="two">
          <div className="transcript">
            {res.turns.map((t, i) => (
              <div key={i} className={`turn ${t.role} ${res.judge.first_failure_turn === i ? "flag" : ""}`}>
                <div className="who">
                  {i}. {t.role}
                </div>
                <div className="bubble">{t.text}</div>
              </div>
            ))}
          </div>
          <div>
            <JudgePanel judge={res.judge} />
          </div>
        </div>
      )}
    </section>
  );
}

function About({ models }: { models?: Record<string, string> }) {
  return (
    <section className="card prose">
      <h2>How it works</h2>
      <ol>
        <li>
          <b>Agent under test.</b> Riya, an outbound EMI-reminder agent for a fictional lender, with six tools:
          get_loan_details, send_payment_link, record_payment_promise, schedule_callback, transfer_to_human and end_call.
          The backend is a mock that validates arguments like a real API (wrong amount, Sunday callback, past date).
        </li>
        <li>
          <b>Simulated callers.</b> Ten personas, each built around one failure mode: privacy with a wrong number or a
          relative, Hindi-only callers, waiver requests, relative dates, tool errors, angry escalation and off-topic
          questions that invite made-up numbers.
        </li>
        <li>
          <b>Call loop.</b> The browser drives the call one turn per request (agent, then caller), so long calls never
          hit a serverless timeout. Agent turns can chain up to four tool calls.
        </li>
        <li>
          <b>Rule checks.</b> Deterministic and free: required tools with exact arguments, forbidden tools, end outcome,
          privacy leaks, speakable output, turn length, script match, invented rates, loops.
        </li>
        <li>
          <b>LLM judge.</b> Scores four dimensions and tags failures from a fixed taxonomy, with the first failing turn,
          root cause and a suggested prompt fix. A call passes only if every rule check passes and the judge gives at
          least 4/5 on task completion and policy.
        </li>
        <li>
          <b>Prompt A/B.</b> Run the same suite on v1, v2 or your own prompt and compare pass rates and failure modes.
        </li>
      </ol>
      <p className="muted small">
        Models: agent <code>{models?.agent}</code>, caller <code>{models?.caller}</code>, judge{" "}
        <code>{models?.judge}</code>, TTS Bulbul. All on Sarvam.
      </p>
    </section>
  );
}
