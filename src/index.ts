import { runRelay, dbg, why } from "./relay.js";

const url = process.env.SIMHOURS_RELAY_URL ?? "https://simhours.10academy.org/api/mcp/relay";
const key = process.env.SIMHOURS_RELAY_KEY;
if (!key) { console.error("Set SIMHOURS_RELAY_KEY in .env (see .env.example)"); process.exit(1); }

const ac = new AbortController();
process.on("SIGINT", () => ac.abort());
// Reconnect with backoff if the relay drops.
for (let wait = 1000; !ac.signal.aborted; wait = Math.min(wait * 2, 30000)) {
  const started = Date.now();
  try { await runRelay(url, key, ac.signal); wait = 500; }
  catch (e) {
    if (Date.now() - started > 60000) wait = 1000; // it was up for a while: start the backoff again
    console.error(new Date().toISOString().slice(11, 19), "relay error:", why(e), `retry in ${wait} ms`);
    dbg({ event: "reconnect", error: why(e), wait_ms: wait, up_ms: Date.now() - started });
    await new Promise(r => setTimeout(r, wait));
  }
}
