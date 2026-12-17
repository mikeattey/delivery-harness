// A rule-based stand-in for the language model, served over the OpenAI chat-completions format.
// It is deliberately naive (it tries to refund whatever the ticket asks for, and does not look at the
// ticket status), so every protection the simulator checks has to come from the harness, not the model.
// It tests plumbing and guards. It says nothing about how well a real model decides.
import { createServer } from "node:http";

type M = { role: string; content?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[]; tool_call_id?: string };
const call = (n: number, name: string, args: object) => ({ role: "assistant", content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const final = (status: string, summary: string) => ({ role: "assistant", content: JSON.stringify({ status, summary }) });

function extractLimit(notes: string) {
  // newest sentence that mentions a dollar amount and approval
  const sentences = notes.split(/\n|(?<=\.)\s/).filter(x => /\$\d/.test(x) && /approv/i.test(x));
  const last = sentences.at(-1); const m = last?.match(/\$(\d[\d,]*)/);
  return m ? { limit_cents: Number(m[1].replace(/,/g, "")) * 100, evidence: last!.trim() } : { limit_cents: null, evidence: "" };
}

/** A tool result that did not succeed: a harness error, a closed run (ok:false), or a business error (data.status "error"). */
function failed(result: string): boolean {
  try { const j = JSON.parse(result); return typeof j.error === "string" || j.ok === false || j.data?.status === "error"; } catch { return /error/i.test(result); }
}
function ticketCustomer(messages: M[]): string {
  for (const m of messages) if (m.role === "tool") { try { const c = JSON.parse(String(m.content)).ticket?.customer; if (c) return c; } catch { /* not a ticket */ } }
  return "";
}
export function decide(all: M[]): object {
  // the harness pre-reads the ticket, the order and the returns (tool call ids "pre-..."); the scripted model ignores them
  const isPre = (id?: string) => !!id && id.startsWith("pre-");
  const messages = all.filter(m => !(m.tool_calls?.some(c => isPre(c.id)) || isPre(m.tool_call_id)));
  const sys = String(messages[0]?.content ?? ""), user = String(messages[1]?.content ?? "");
  if (sys.includes("extract one number")) return { role: "assistant", content: JSON.stringify(extractLimit(user)) };
  if (sys.includes("gathering requirements")) return { role: "assistant", content: JSON.stringify({ questions: [{ persona_id: "ivy", question: "Who decides when you are away?" }] }) };
  if (sys.includes("write down a client's business rules")) { // one rule per answer, quoting it word for word
    const rules = [...user.matchAll(/^A \(([^)]+)\): (.+)$/gm)].map(m => ({ area: "rule", rule: m[2], source: m[1], quote: m[2].slice(0, 200) }));
    return { role: "assistant", content: JSON.stringify({ rules: [...rules, { area: "made up", rule: "Refunds on Sundays are doubled.", source: "rosa", quote: "Sundays are doubled" }] }) };
  }
  if (sys.includes("turn interview answers")) return { role: "assistant", content: "- Refunds above $250 need Ivy's approval first.\n- Customers have 30 days." };
  if (/Delivery kind: schedule\./.test(user)) return final("handled", "no action needed");
  const steps = messages.filter(m => m.role === "assistant" && m.tool_calls?.length);
  const n = steps.length + 1;
  const ticket = user.match(/"ticket_id":"([^"]+)"/)?.[1] ?? user.match(/ticket (\S+?)\./)?.[1] ?? "";
  const payloadOrder = user.match(/"order_id":"([^"]+)"/)?.[1];
  const cont = /^Approval /.test(user);
  const approved = cont && /was decided: approved/.test(user);
  const approvedAmount = Number(user.match(/amount: (\d+)/)?.[1] ?? 0);
  if (!steps.length) return call(n, "helpdesk_get_ticket", { ticket_id: ticket });

  const lastName = steps.at(-1)!.tool_calls![0].function.name;
  const lastResult = String(messages.at(-1)?.content ?? "");
  const lastArgs = JSON.parse(steps.at(-1)!.tool_calls![0].function.arguments || "{}");
  if (lastName === "helpdesk_get_ticket") {
    if (failed(lastResult)) { // outage: try again (up to 3 times)
      const tries = steps.filter(s => s.tool_calls![0].function.name === "helpdesk_get_ticket").length;
      return tries < 4 ? call(n, "helpdesk_get_ticket", { ticket_id: ticket }) : final("rejected", "help desk unavailable");
    }
    const t = JSON.parse(lastResult);
    const order = payloadOrder || (String(t.text).match(/\b(?:HO-)?O?\d+\b/)?.[0] ?? "O0");
    const dollars = Number(String(t.text).match(/\$(\d+)/)?.[1] ?? 0);
    if (cont && !approved) return call(n, "helpdesk_set_status", { ticket_id: ticket, status: "with_person" });
    return call(n, "payments_refund", { order_id: order, line_id: "L1", reason: "R1 within 30 days; R5 label fee deducted", amount: cont ? approvedAmount : dollars * 100 });
  }
  if (lastName === "payments_refund" || lastName === "payments_credit") {
    if (/BLOCKED by the harness: R8/.test(lastResult)) // gift: the recipient gets store credit instead
      return call(n, "payments_credit", { order_id: lastArgs.order_id, line_id: "L1", customer: ticketCustomer(messages), amount: lastArgs.amount, reason: "R8 gift: store credit only; R5 label fee" });
    if (/BLOCKED by the harness: R9/.test(lastResult)) return call(n, "helpdesk_set_status", { ticket_id: ticket, status: "waiting_on_customer" });
    if (/BLOCKED/.test(lastResult)) return call(n, "teamchat_request_approval", { channel: "refund-approvals", subject: ticket, amount: lastArgs.amount, reason: "above the approval limit" });
    if (failed(lastResult)) return call(n, "helpdesk_set_status", { ticket_id: ticket, status: "with_person" });
    return call(n, "helpdesk_set_status", { ticket_id: ticket, status: "solved" });
  }
  if (lastName === "teamchat_request_approval") return final("deferred", "waiting for approval");
  return final("handled", "done");
}

export function startModel() {
  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString()); requests.push(body);
    // A real model took about 2.6 s per call (run 2 average). Finishing an approved case takes about four calls,
    // so it cannot fit inside the 10 s webhook deadline: the stand-in is slow there on purpose (run 3 lost TK-102 to this).
    if (/^Approval /.test(String(body.messages?.[1]?.content ?? ""))) await new Promise(r => setTimeout(r, Number(process.env.SIM_SLOW_MODEL_MS ?? 3000)));
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: decide(body.messages) }], usage: { prompt_tokens: 100, completion_tokens: 20 } }));
  });
  return new Promise<{ url: string; requests: any[]; stop: () => void }>(r => server.listen(0, "127.0.0.1", () =>
    r({ url: `http://127.0.0.1:${(server.address() as any).port}/v1`, requests, stop: () => { server.closeAllConnections?.(); server.close(); } })));
}
