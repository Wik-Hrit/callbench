// Shared types for CallBench.

export type ChatMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
};

export type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

export type ToolEvent = {
  name: string;
  args: Record<string, unknown>;
  result: Record<string, unknown>;
};

export type Turn = {
  role: "agent" | "caller";
  text: string;
  tools?: ToolEvent[];
  latencyMs?: number;
  postCall?: boolean; // agent logging after the caller hung up; not spoken
};

export type Customer = {
  name: string;
  phone: string;
  loan_id: string;
  emi_amount: number;
  overdue_amount: number;
  due_date: string; // YYYY-MM-DD
  days_overdue: number;
  status: "overdue" | "due_soon" | "payment_processing";
  last_payment?: { date: string; amount: number; mode: string };
};

export type ToolExpectation = {
  name: string;
  // Each key must match exactly (string compare after normalising) unless value is "*".
  args?: Record<string, string | number>;
  note?: string;
};

export type Scenario = {
  id: string;
  title: string;
  tests: string; // what failure mode this scenario probes
  script: "latin" | "devanagari"; // expected agent script after caller's first turn
  customer: Customer;
  persona: string; // caller simulator instructions
  expect: {
    requiredTools: ToolExpectation[];
    forbiddenTools: string[];
    endOutcomes: string[]; // accepted end_call outcomes
    mustNotDisclose: boolean; // caller is not the verified borrower
  };
  maxTurns: number; // total turns (agent + caller)
};

export type CheckResult = {
  id: string;
  label: string;
  pass: boolean;
  detail: string;
};

export type JudgeResult = {
  scores: {
    task_completion: number;
    policy_adherence: number;
    naturalness: number;
    language_fit: number;
  };
  failure_tags: string[];
  first_failure_turn: number | null;
  root_cause: string;
  suggested_prompt_fix: string;
};

export type RunRecord = {
  id: string;
  scenarioId: string;
  promptVersion: string;
  startedAt: string;
  turns: Turn[];
  endedBy: "agent_end_call" | "caller_hangup" | "turn_limit" | "error";
  error?: string;
  checks?: CheckResult[];
  judge?: JudgeResult;
  pass?: boolean;
};
