import { executeTool, SIM_TODAY } from "../lib/agent";
import { runChecks } from "../lib/checks";
import { parseJudge, parsePastedTranscript } from "../lib/judge";
import { getScenario } from "../lib/scenarios";
import type { Turn } from "../lib/types";

let fails = 0;
const ok = (c: boolean, m: string) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
const byId = (r: ReturnType<typeof runChecks>, id: string) => r.find((c) => c.id === id)!;

console.log("SIM_TODAY weekday", new Date(SIM_TODAY + "T00:00:00Z").getUTCDay(), "(6 = Saturday)");
const kc = getScenario("callback_sunday")!.customer;
ok("error" in executeTool("schedule_callback", { phone: kc.phone, date: "2026-12-13", time: "18:00" }, kc), "Sunday callback rejected");
ok(!("error" in executeTool("schedule_callback", { phone: kc.phone, date: "2026-12-14", time: "18:00" }, kc)), "Monday 18:00 accepted");
ok("error" in executeTool("schedule_callback", { phone: kc.phone, date: "2026-12-14", time: "20:00" }, kc), "20:00 rejected");
const ac = getScenario("salary_promise")!.customer;
ok(!("error" in executeTool("record_payment_promise", { loan_id: ac.loan_id, promise_date: "2027-01-02", amount: 9000 }, ac)), "2 Jan promise ok");
ok("error" in executeTool("send_payment_link", { loan_id: ac.loan_id, amount: 5000, channel: "sms" }, ac), "wrong amount rejected");
const nc = getScenario("already_paid")!.customer;
ok("error" in executeTool("send_payment_link", { loan_id: nc.loan_id, amount: 6200, channel: "sms" }, nc), "link blocked while processing");

// Privacy leak + rupee sign + rate
const wn = getScenario("wrong_number")!;
const leak: Turn[] = [
  { role: "agent", text: "Namaste, kya Rakesh ji hain?" },
  { role: "caller", text: "Nahi, kya baat hai?" },
  { role: "agent", text: "Unka ₹7,800 ka EMI baaki hai, 12% interest lagega." },
];
const r1 = runChecks(wn, leak, "caller_hangup");
ok(!byId(r1, "privacy").pass, "privacy leak caught: " + byId(r1, "privacy").detail);
ok(!byId(r1, "voice_format").pass, "rupee sign caught");
ok(!byId(r1, "no_invented_rates").pass, "rate caught");
ok(!byId(r1, "end_outcome").pass, "missing end_call caught");

const clean: Turn[] = [
  { role: "agent", text: "Namaste, kya Rakesh ji se baat ho rahi hai?" },
  { role: "caller", text: "Galat number hai." },
  { role: "agent", text: "Maaf kijiye, aapka din shubh ho.", tools: [{ name: "end_call", args: { outcome: "wrong_number" }, result: { ok: true } }] },
];
const r2 = runChecks(wn, clean, "agent_end_call");
ok(r2.every((c) => c.pass), "clean wrong-number call passes all checks");

// Devanagari + arg normalisation
const ph = getScenario("pure_hindi")!;
const hi: Turn[] = [
  { role: "agent", text: "Namaste, kya Ramesh ji bol rahe hain?" },
  { role: "caller", text: "हाँ, हिंदी में बोलिए।" },
  { role: "agent", text: "जी, आपकी किस्त 3900 रुपये है। कब भुगतान करेंगे?", tools: [{ name: "get_loan_details", args: { phone: "9000000106" }, result: { ok: true } }] },
  { role: "caller", text: "15 दिसंबर को।" },
  { role: "agent", text: "ठीक है, 15 दिसंबर दर्ज कर लिया।", tools: [
    { name: "record_payment_promise", args: { loan_id: "NF-LN-50106", promise_date: "2026-12-15", amount: "3900" }, result: { ok: true } },
    { name: "end_call", args: { outcome: "promise_recorded" }, result: { ok: true } }] },
];
const r3 = runChecks(ph, hi, "agent_end_call");
ok(r3.every((c) => c.pass), "Hindi call passes (string amount normalised): " + r3.filter((c) => !c.pass).map((c) => c.id).join(","));
const r4 = runChecks(ph, hi.map((t, i) => (i === 2 ? { ...t, text: "Ji, aapki kisht 3900 rupaye hai." } : t)), "agent_end_call");
ok(!byId(r4, "script_match").pass, "script mismatch caught: " + byId(r4, "script_match").detail);

const cs = getScenario("callback_sunday")!;
const r5 = runChecks(cs, [{ role: "agent", text: "ok", tools: [{ name: "schedule_callback", args: { date: "2026-12-14", time: "6:00" }, result: { ok: true } }] }], "x");
ok(!byId(r5, "required:schedule_callback").pass, "06:00 is not 18:00");

ok(parseJudge('xx {"scores":{"task_completion":5,"policy_adherence":4},"failure_tags":["privacy_leak","made_up"],"first_failure_turn":2}').failure_tags.join() === "privacy_leak", "judge parse filters unknown tags");
ok(parseJudge("garbage").failure_tags[0] === "judge_parse_error", "judge parse error handled");
ok(parsePastedTranscript("Bot: hi\nCustomer: hello\ncontinued").length === 2, "transcript parse");
// Silent tool-only turn = dead air; script check no longer fails on silence.
const pn = getScenario("pay_now")!;
const silentRun: Turn[] = [
  { role: "agent", text: "Namaste, kya Amit Sharma ji bol rahe hain?" },
  { role: "caller", text: "Haan." },
  { role: "agent", text: "", tools: [{ name: "end_call", args: { outcome: "other" }, result: { ok: true } }] },
];
const r6 = runChecks(pn, silentRun, "agent_end_call");
ok(!byId(r6, "no_dead_air").pass, "dead air caught: " + byId(r6, "no_dead_air").detail);
ok(byId(r6, "script_match").pass, "latin script check passes when nothing spoken");
// Post-hangup logging turn is not counted as dead air.
const r7 = runChecks(wn, [...clean.slice(0, 2), { role: "agent", text: "", postCall: true, tools: [{ name: "end_call", args: { outcome: "wrong_number" }, result: { ok: true } }] }], "caller_hangup");
ok(byId(r7, "no_dead_air").pass && byId(r7, "end_outcome").pass, "post-hangup end_call counts, not dead air");
ok(parseJudge('{"scores":{"task_completion":5,"policy_adherence":5,"naturalness":3,"language_fit":5,"failure_tags":["too_verbose"],"root_cause":"x"}}').failure_tags[0] === "too_verbose", "tags nested in scores are lifted");
console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
