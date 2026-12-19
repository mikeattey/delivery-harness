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
CREATE TABLE IF NOT EXISTS versions (product_id TEXT, version TEXT, changes TEXT, state TEXT, created_at TEXT, switched_at TEXT, PRIMARY KEY (product_id, version));
`);

const now = () => new Date().toISOString();
export type Version = { version: string; changes: string[] };
export type Change = { order_id: string; virtual_now: string; request_text: string };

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
    db.prepare("DELETE FROM versions WHERE product_id=?").run(productId); // a new run starts on 1.0.0, not the last run's change
    // Per-product notes kept in config: when each request was first seen, and which ticket already paid what. A new run
    // reuses order and ticket ids, so the last run's notes would date its tickets wrongly and block its refunds.
    for (const prefix of ["firstseen", "paid", "answer", "apreq"]) db.prepare("DELETE FROM config WHERE key LIKE ?").run(`${prefix}|${productId}|%`);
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
  // ---- versions (blue-green) ----
  // A version of a product is its build plus the change orders in force. Exactly one is live; a change order makes a
  // green version next to it, checks it, then switches traffic in one transaction. A delivery takes the live version
  // when it starts and keeps it to the end, so one that is in flight during the switch finishes on blue.
  /** The live version, or the build's 1.0.0 with no changes. */
  liveVersion: (productId: string): Version => {
    const r = db.prepare("SELECT version, changes FROM versions WHERE product_id=? AND state='live'").get(productId) as Record<string, string> | undefined;
    return r ? { version: r.version, changes: JSON.parse(r.changes) } : { version: "1.0.0", changes: [] };
  },
  putVersion: (productId: string, v: Version, state: "green" | "failed") =>
    db.prepare("INSERT INTO versions VALUES (?,?,?,?,?,NULL) ON CONFLICT(product_id, version) DO UPDATE SET changes=excluded.changes, state=excluded.state WHERE versions.state<>'live'")
      .run(productId, v.version, JSON.stringify(v.changes), state, now()),
  /** Make a green version live and retire the old one, atomically. */
  switchTo: (productId: string, version: string) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("UPDATE versions SET state='retired' WHERE product_id=? AND state='live'").run(productId);
      const n = Number(db.prepare("UPDATE versions SET state='live', switched_at=? WHERE product_id=? AND version=? AND state='green'").run(now(), productId, version).changes);
      if (n !== 1) throw new Error(`no green version ${version} for ${productId}`);
      db.exec("COMMIT");
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  },
  versions: (productId: string) => db.prepare("SELECT version, changes, state, created_at, switched_at FROM versions WHERE product_id=? ORDER BY created_at, rowid").all(productId) as Record<string, string>[],
  /** The change orders a version carries, oldest first, as the delivery prompt shows them. */
  changesOf: (v: Version): Change[] => v.changes.map(id => {
    const r = db.prepare("SELECT body FROM orders WHERE order_id=?").get(id) as { body: string } | undefined;
    const b = r ? JSON.parse(r.body) : {};
    return { order_id: id, virtual_now: String(b.virtual_now ?? ""), request_text: String(b.request_text ?? "") };
  }),
  /** Change orders in force for a product now: those of its live version. */
  liveChanges: (productId: string): Change[] => store.changesOf(store.liveVersion(productId)),
  getConfig: (key: string) => (db.prepare("SELECT value FROM config WHERE key=?").get(key) as { value: string } | undefined)?.value,
  putConfig: (key: string, value: string) => db.prepare("INSERT OR REPLACE INTO config VALUES (?,?,?)").run(key, value, now()),
  putApproval: (id: string, requestId: string, productId: string, ticketId: string) =>
    // Approval ids restart every run (ap_1, ap_2, ...). An id left over from another product or ticket (an older run) is
    // replaced; the same id for the same ticket is a replay and keeps its state (Larkspur runs 1 and 2: LK-5's ap_1 collided
    // with Halden's ap_1, so its approval was ignored).
    db.prepare(`INSERT INTO approvals VALUES (?,?,?,?,?,?) ON CONFLICT(approval_id) DO UPDATE SET request_id=excluded.request_id,
      product_id=excluded.product_id, ticket_id=excluded.ticket_id, state=excluded.state, created_at=excluded.created_at
      WHERE approvals.product_id IS NOT excluded.product_id OR approvals.ticket_id IS NOT excluded.ticket_id`).run(id, requestId, productId, ticketId, "waiting", now()),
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
