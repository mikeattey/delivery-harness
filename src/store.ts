import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";

// Each test process gets its own in-memory database (node --test sets NODE_TEST_CONTEXT), so parallel
// test files never share state or lock each other. Override with HARNESS_DB.
const dbPath = process.env.HARNESS_DB ?? (process.env.NODE_TEST_CONTEXT ? ":memory:" : "data/harness.db");
if (dbPath !== ":memory:") mkdirSync("data", { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec(`
PRAGMA busy_timeout = 5000;
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS orders (order_id TEXT PRIMARY KEY, run_id TEXT, kind TEXT, state TEXT, body TEXT, result TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS deliveries (request_id TEXT PRIMARY KEY, product_id TEXT, kind TEXT, body TEXT, result TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS approvals (approval_id TEXT PRIMARY KEY, request_id TEXT, product_id TEXT, ticket_id TEXT, state TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS messages (message_id TEXT PRIMARY KEY, result TEXT, created_at TEXT);
`);

const now = () => new Date().toISOString();

export const store = {
  getOrder: (id: string) =>
    db.prepare("SELECT * FROM orders WHERE order_id=?").get(id) as Record<string, string> | undefined,
  putOrder: (id: string, runId: string, kind: string, body: unknown, result: unknown) =>
    db.prepare("INSERT INTO orders VALUES (?,?,?,?,?,?,?)").run(id, runId, kind, "queued", JSON.stringify(body), JSON.stringify(result), now()),
  setOrderState: (id: string, state: string) =>
    db.prepare("UPDATE orders SET state=? WHERE order_id=?").run(state, id),
  /** A new run reuses ids (the contract check always sends check-order-1): forget everything of the old run for this product. */
  resetProduct: (productId: string) => {
    const rows = db.prepare("SELECT order_id, body FROM orders").all() as Record<string, string>[];
    for (const r of rows) { let b: any = {}; try { b = JSON.parse(r.body); } catch { /* keep */ } if (r.order_id === productId || b.product_id === productId) db.prepare("DELETE FROM orders WHERE order_id=?").run(r.order_id); }
    db.prepare("DELETE FROM deliveries WHERE product_id=?").run(productId);
    db.prepare("DELETE FROM approvals WHERE product_id=?").run(productId);
  },
  deleteOrder: (id: string) => db.prepare("DELETE FROM orders WHERE order_id=?").run(id),
  getDelivery: (id: string) =>
    db.prepare("SELECT * FROM deliveries WHERE request_id=?").get(id) as Record<string, string> | undefined,
  putDelivery: (id: string, productId: string, kind: string, body: unknown, result: unknown) =>
    db.prepare("INSERT INTO deliveries VALUES (?,?,?,?,?,?)").run(id, productId, kind, JSON.stringify(body), JSON.stringify(result), now()),
  /** Newest order (new product or change) for a product: its world and kind. */
  latestOrderFor: (productId: string): { kind: string; world: any } | undefined => {
    const rows = db.prepare("SELECT order_id, kind, body FROM orders ORDER BY created_at DESC LIMIT 200").all() as Record<string, string>[];
    for (const r of rows) {
      const b = JSON.parse(r.body);
      if (r.order_id === productId || b.product_id === productId) return { kind: r.kind, world: b.world };
    }
  },
  /** Change orders already reported live for a product, oldest first. Only these are in force. */
  liveChanges: (productId: string): { order_id: string; virtual_now: string; request_text: string }[] => {
    const rows = db.prepare("SELECT order_id, body FROM orders WHERE kind='change' AND state='live' ORDER BY created_at ASC, rowid ASC").all() as Record<string, string>[];
    return rows.map(r => ({ order_id: r.order_id, b: JSON.parse(r.body) })).filter(r => r.b.product_id === productId)
      .map(r => ({ order_id: r.order_id, virtual_now: String(r.b.virtual_now ?? ""), request_text: String(r.b.request_text ?? "") }));
  },
  getConfig: (key: string) => (db.prepare("SELECT value FROM config WHERE key=?").get(key) as { value: string } | undefined)?.value,
  putConfig: (key: string, value: string) => db.prepare("INSERT OR REPLACE INTO config VALUES (?,?,?)").run(key, value, now()),
  putApproval: (id: string, requestId: string, productId: string, ticketId: string) =>
    db.prepare("INSERT OR IGNORE INTO approvals VALUES (?,?,?,?,?,?)").run(id, requestId, productId, ticketId, "waiting", now()),
  getApproval: (id: string) =>
    db.prepare("SELECT * FROM approvals WHERE approval_id=?").get(id) as Record<string, string> | undefined,
  /** True only for the first caller: a duplicate approval.decided event gets false. */
  /** Fallback when a webhook names an approval id we never stored: the newest still-waiting approval for that ticket. */
  waitingApprovalForTicket: (ticketId: string) =>
    db.prepare("SELECT * FROM approvals WHERE ticket_id=? AND state='waiting' ORDER BY created_at DESC LIMIT 1").get(ticketId) as Record<string, string> | undefined,
  /** The continuation did not finish: let a repeat of the same event try again. */
  reopenApproval: (id: string) => { db.prepare("UPDATE approvals SET state='waiting' WHERE approval_id=? AND state='decided'").run(id); },
  claimApproval: (id: string) =>
    Number(db.prepare("UPDATE approvals SET state='decided' WHERE approval_id=? AND state='waiting'").run(id).changes) === 1,
  getMessage: (id: string) =>
    db.prepare("SELECT result FROM messages WHERE message_id=?").get(id) as { result: string } | undefined,
  putMessage: (id: string, result: unknown) =>
    db.prepare("INSERT OR IGNORE INTO messages VALUES (?,?,?)").run(id, JSON.stringify(result), now()),
};
