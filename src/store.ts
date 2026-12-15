import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";

mkdirSync("data", { recursive: true });
const db = new DatabaseSync("data/harness.db");
db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS orders (order_id TEXT PRIMARY KEY, run_id TEXT, kind TEXT, state TEXT, body TEXT, result TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS deliveries (request_id TEXT PRIMARY KEY, product_id TEXT, kind TEXT, body TEXT, result TEXT, created_at TEXT);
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
  getDelivery: (id: string) =>
    db.prepare("SELECT * FROM deliveries WHERE request_id=?").get(id) as Record<string, string> | undefined,
  putDelivery: (id: string, productId: string, kind: string, body: unknown, result: unknown) =>
    db.prepare("INSERT INTO deliveries VALUES (?,?,?,?,?,?)").run(id, productId, kind, JSON.stringify(body), JSON.stringify(result), now()),
  getMessage: (id: string) =>
    db.prepare("SELECT result FROM messages WHERE message_id=?").get(id) as { result: string } | undefined,
  putMessage: (id: string, result: unknown) =>
    db.prepare("INSERT OR IGNORE INTO messages VALUES (?,?,?)").run(id, JSON.stringify(result), now()),
};
