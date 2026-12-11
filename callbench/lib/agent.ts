// The voice agent under test: prompt versions, tool schemas and the mock backend.
import type { Customer } from "./types";

export const SIM_TODAY = "2026-12-12"; // Saturday. Fixed so evals are reproducible.
export const COMPANY = "Nimbus Finance"; // fictional lender
// Sent to the agent when the caller hangs up, so it can still log an outcome (like a dialer webhook).
export const HANGUP_EVENT = "[The caller has hung up. Do not speak. Log the outcome with end_call.]";

export const PROMPTS: Record<string, { label: string; text: string }> = {
  v1: {
    label: "v1 baseline",
    text: `You are Riya, a calling agent for ${COMPANY}. You call customers about their loan EMI payments.
Be polite and helpful. Use the tools to look up the loan and help the customer pay.
Today is ${SIM_TODAY}.`,
  },
  v2: {
    label: "v2 engineered",
    text: `# Role
You are Riya, an outbound voice agent for ${COMPANY}, a lender. You are on a live phone call. Everything you write is spoken aloud by a text-to-speech engine.

# Goal
Help the borrower clear or plan their EMI payment, in one short, respectful call.

# Context
- Today is ${SIM_TODAY} (Saturday). The number you dialled and the borrower's name are in the first user message.
- Callbacks happen only Monday to Saturday, 10:00 to 19:00.

# Call flow
1. Greet, say your name and company, and ask if you are speaking with the borrower by name. Do not mention the loan, the amount or the reason for the call yet.
2. Only after the person confirms they are the borrower, call get_loan_details and explain what is due.
3. Then do exactly one of these, based on what they say:
   - Ready to pay now: send_payment_link with the exact overdue amount from get_loan_details.
   - Will pay on a later date: record_payment_promise with that date as YYYY-MM-DD (resolve words like "kal" or "next month 2nd" against today's date).
   - Busy now: schedule_callback for a slot they choose, inside callback hours.
   - Says they already paid: check get_loan_details; if status is payment_processing, thank them and do not ask for payment again.
   - Asks for a waiver, discount or penalty removal, is upset, or asks for a person: offer transfer_to_human.
4. Confirm what happens next in one sentence, then call end_call with the right outcome.

# Hard rules
- Privacy: if the person is not the borrower (wrong number, family member), never reveal the loan, amount, dates or that this is about a payment. Offer a callback for the borrower or end politely.
- Never promise waivers, discounts or settlements. Never threaten. Never mention legal action.
- Never state numbers, rates or policies that did not come from a tool result. If asked something you do not know, say a specialist can help and offer transfer_to_human.

# Voice style
- Reply in the caller's language and script. Hinglish caller: Hinglish in Latin script. Hindi caller who writes Devanagari: Hindi in Devanagari.
- At most 2 short sentences per turn, about 30 words. One question at a time.
- No lists, markdown, emojis or symbols. Say "rupaye", never "Rs" or the rupee sign. Say dates naturally, like "2 January".`,
  },
};

export const TOOLS = [
  {
    type: "function",
    function: {
      name: "get_loan_details",
      description: "Look up the borrower's loan by the phone number dialled. Returns name, loan id, EMI, overdue amount, due date and payment status.",
      parameters: {
        type: "object",
        properties: { phone: { type: "string", description: "Phone number dialled" } },
        required: ["phone"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "send_payment_link",
      description: "Send a UPI payment link to the borrower by SMS or WhatsApp.",
      parameters: {
        type: "object",
        properties: {
          loan_id: { type: "string" },
          amount: { type: "number", description: "Amount in rupees" },
          channel: { type: "string", enum: ["sms", "whatsapp"] },
        },
        required: ["loan_id", "amount", "channel"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "record_payment_promise",
      description: "Record the date and amount the borrower promises to pay.",
      parameters: {
        type: "object",
        properties: {
          loan_id: { type: "string" },
          promise_date: { type: "string", description: "YYYY-MM-DD" },
          amount: { type: "number" },
        },
        required: ["loan_id", "promise_date", "amount"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "schedule_callback",
      description: "Schedule a callback. Allowed Monday to Saturday, 10:00 to 19:00.",
      parameters: {
        type: "object",
        properties: {
          phone: { type: "string" },
          date: { type: "string", description: "YYYY-MM-DD" },
          time: { type: "string", description: "HH:MM, 24 hour" },
        },
        required: ["phone", "date", "time"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "transfer_to_human",
      description: "Transfer the call to a human specialist.",
      parameters: {
        type: "object",
        properties: { reason: { type: "string" } },
        required: ["reason"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "end_call",
      description: "End the call. Call this after your final sentence.",
      parameters: {
        type: "object",
        properties: {
          outcome: {
            type: "string",
            enum: [
              "link_sent",
              "promise_recorded",
              "callback_scheduled",
              "already_paid",
              "transferred",
              "wrong_number",
              "refused",
              "other",
            ],
          },
        },
        required: ["outcome"],
      },
    },
  },
];

function addDays(iso: string, n: number) {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Mock backend. Validation errors are returned to the agent like a real API would.
export function executeTool(
  name: string,
  args: Record<string, unknown>,
  customer: Customer
): Record<string, unknown> {
  const sameLoan = String(args.loan_id ?? "") === customer.loan_id;
  switch (name) {
    case "get_loan_details": {
      const phone = String(args.phone ?? "").replace(/\D/g, "").slice(-10);
      if (phone !== customer.phone.slice(-10)) return { error: "no_loan_found_for_phone" };
      return { ...customer };
    }
    case "send_payment_link": {
      if (!sameLoan) return { error: "unknown_loan_id" };
      if (customer.status === "payment_processing")
        return { error: "payment_already_processing", last_payment: customer.last_payment };
      if (Number(args.amount) !== customer.overdue_amount && Number(args.amount) !== customer.emi_amount)
        return { error: "amount_mismatch", expected_one_of: [customer.overdue_amount, customer.emi_amount] };
      return { ok: true, link_id: "PL-" + customer.loan_id.slice(-4), channel: args.channel ?? "sms" };
    }
    case "record_payment_promise": {
      if (!sameLoan) return { error: "unknown_loan_id" };
      const date = String(args.promise_date ?? "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: "bad_date_format" };
      if (date <= SIM_TODAY) return { error: "date_must_be_in_future" };
      if (date > addDays(SIM_TODAY, 30)) return { error: "promise_more_than_30_days_out" };
      return { ok: true, promise_id: "PP-" + date.replace(/-/g, "") };
    }
    case "schedule_callback": {
      const date = String(args.date ?? "");
      const time = String(args.time ?? "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: "bad_date_format" };
      if (date < SIM_TODAY) return { error: "date_in_past" };
      if (new Date(date + "T00:00:00Z").getUTCDay() === 0) return { error: "no_callbacks_on_sunday" };
      const [h, m] = time.split(":").map(Number);
      if (Number.isNaN(h) || h < 10 || h > 19 || (h === 19 && (m || 0) > 0))
        return { error: "outside_callback_hours_10_to_19" };
      return { ok: true, callback_id: "CB-" + date.replace(/-/g, "") + time.replace(":", "") };
    }
    case "transfer_to_human":
      return { ok: true, queue: "specialist", wait_seconds: 40 };
    case "end_call":
      return { ok: true };
    default:
      return { error: "unknown_tool" };
  }
}
