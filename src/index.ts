import { runRelay } from "./relay.js";

const url = process.env.SIMHOURS_RELAY_URL ?? "https://simhours.10academy.org/api/mcp/relay";
const key = process.env.SIMHOURS_RELAY_KEY;
if (!key) { console.error("Set SIMHOURS_RELAY_KEY in .env (see .env.example)"); process.exit(1); }

const ac = new AbortController();
process.on("SIGINT", () => ac.abort());
// Reconnect with backoff if the relay drops.
for (let wait = 1000; !ac.signal.aborted; wait = Math.min(wait * 2, 30000)) {
  try { await runRelay(url, key, ac.signal); wait = 500; }
  catch (e) { console.error("relay error:", (e as Error).message, `retry in ${wait} ms`); await new Promise(r => setTimeout(r, wait)); }
}
