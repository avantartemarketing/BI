/* The Agent's reach into BigQuery (server/agent/bigquery.js, server/agent/index.js,
 * server/agent/prompt.js), end to end without a key or the network: the route
 * runs against a stand-in for the Claude API and a stand-in for BigQuery on
 * local ports.
 *
 *   - the shared tools with the Agent's own limits and wording: one SELECT, the
 *     columns that name a person refused before the query runs, an address
 *     refused or masked, results smaller than the connector's;
 *   - the prompt: with BigQuery, the rules that say to look there before saying
 *     the data cannot answer and never to send the reader to someone else, and
 *     the event-data part of docs/CONNECTOR_GUIDE.md (sections 3 to 8, its tags
 *     and partners among them); without it, the rules as they were;
 *   - a question: the model calls bigquery_sql, the chat is told what it is
 *     doing, the result goes back masked, the log line counts the query and its
 *     gigabytes and never the query;
 *   - refusals reach the model as errors to act on, and BigQuery is not asked;
 *   - without the key, with AGENT_SQL=off, or set up wrongly: no BigQuery tools,
 *     and a call to one is an unknown tool.        node tests/agent_bigquery.mjs */
import assert from "node:assert";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA = path.join(ROOT, "data", "app");
const express = require("express");
const { createBigQuery, agentToolDefs, checkSql } = require("../server/agent/bigquery.js");
const { createPrompt, RULES, SQL_RULES, guidePart } = require("../server/agent/prompt.js");
const { createTools, TOOL_DEFS } = require("../server/agent/tools.js");
const mcp = require("../server/mcp/index.js");

/* a stand-in for server/bigquery.js, as tests/mcp.mjs has it */
class PiiDetected extends Error {}
function fakeBq() {
  return {
    PROJECT: "proj", DATASET: "ds", PiiDetected, calls: [], configuredValue: { client_email: "x" },
    KNOWN_TABLES: ["LE_Funnel_Report"],
    header: ["source", "medium", "sessions", "entries"],
    fields: [{ name: "source", type: "STRING" }, { name: "medium", type: "STRING" }, { name: "sessions", type: "INTEGER" }, { name: "entries", type: "INTEGER" }],
    rows: [["partner", "referral", "43", "0"], ["(red)", "email", "47", "0"], ["mail jo.bloggs@example.com", "email", "1", "0"]],
    total: 3, fail: null,
    configured() { if (this.configuredValue instanceof Error) throw this.configuredValue; return this.configuredValue; },
    async query(token, sql, params, o) {
      this.calls.push({ token, sql, o });
      if (this.fail) throw this.fail;
      o.onHeader(this.header, this.fields);
      const rows = this.rows.slice(0, o.maxRows);
      o.onRows(rows);
      return { header: this.header, rows: rows.length, total: this.total, truncated: rows.length < this.total, bytes: 4.2e8, cached: false };
    },
    async tableInfo(token, name) {
      return { project: "proj", dataset: "ds", id: name, type: "TABLE", rows: 10, modified: "2026-11-30", partitioned: false,
        columns: [{ name: "event_date", type: "DATE" }, { name: "utm_source_split_touch", type: "STRING" }, { name: "user_email", type: "STRING" }], address: ["user_email"] };
    },
  };
}

// ---- the shared tools, with the Agent's limits and wording
{
  const bq = fakeBq();
  const b = createBigQuery({ bq, accessToken: async () => "bq-token", via: "this tool", defaultRows: 100, maxRows: 500, maxResultChars: 30000, waitMs: 60000 });
  assert.deepStrictEqual(b.limits, { maxBytes: 10e9, waitMs: 60000, defaultRows: 100, maxRows: 500 });
  const { out, stats } = await b.sql({ sql: "SELECT 1;" });
  assert.deepStrictEqual(out.rows[0], ["partner", "referral", 43, 0]);
  assert.strictEqual(out.rows[2][0], "mail [address hidden]", "an address in a cell is masked");
  assert.strictEqual(bq.calls.at(-1).o.maxRows, 100, "the Agent's default");
  assert.strictEqual(bq.calls.at(-1).o.maxWaitMs, 60000);
  assert.strictEqual(stats, "rows=3/3 gb=0.42");
  await b.sql({ sql: "SELECT 1", max_rows: 5000 });
  assert.strictEqual(bq.calls.at(-1).o.maxRows, 500, "the Agent's most");
  // a result is cut at a row boundary well before the connector's 60,000 characters
  bq.rows = Array.from({ length: 400 }, (_, i) => [`source number ${i} ${"x".repeat(80)}`, "email", "1", "0"]); bq.total = 400;
  const big = (await b.sql({ sql: "SELECT 1", max_rows: 500 })).out;
  assert.ok(big.rowsReturned < 400 && JSON.stringify(big.rows).length <= 30000 + 200, "cut near 30,000 characters");
  assert.match(big.truncated, new RegExp(`Showing ${big.rowsReturned} of 400 rows`));
  // refusals in the Agent's words, and BigQuery never asked
  const before = bq.calls.length;
  await assert.rejects(b.sql({ sql: "SELECT user_email FROM `proj.ds.LE_Funnel_Report`" }), /reads columns that identify a person \(user_email\)\. This tool reports counts, not people/);
  await assert.rejects(b.sql({ sql: "DELETE FROM t WHERE true" }), (e) => e.kind === "sql-refused");
  assert.strictEqual(bq.calls.length, before);
  bq.fail = new PiiDetected("column looks like an address");
  await assert.rejects(b.sql({ sql: "SELECT 1" }), (e) => e.kind === "address-refused" && /through this tool/.test(e.message) && !e.message.includes("@"));
  bq.fail = null;
  // the tables: names only, the address column flagged
  const t = (await b.tables({ table: "LE_Funnel_Report" })).out;
  assert.deepStrictEqual(t.neverReturn, ["user_email"]);
  // the connector keeps its own wording through the same code
  assert.strictEqual(mcp.checkSql, checkSql, "one guard for both");
}

// ---- the Agent's definitions of the two tools
{
  const defs = agentToolDefs({ limits: { maxBytes: 10e9, waitMs: 60000, defaultRows: 100, maxRows: 500 }, PROJECT: "proj", DATASET: "ds" });
  assert.deepStrictEqual(defs.map((d) => d.name), ["bigquery_tables", "bigquery_sql"]);
  assert.match(defs[1].description, /`proj\.ds\.LE_Funnel_Report`/);
  assert.match(defs[1].description, /a partner, one email or post, a newsletter, a site/);
  assert.match(defs[1].description, /default 100, at most 500/);
  assert.ok(defs.every((d) => d.input_schema.additionalProperties === false));
  assert.ok(!TOOL_DEFS.some((d) => d.name.startsWith("bigquery")), "the file tools stay as they were, for the connector");
}

// ---- the prompt
const tools = createTools({ ROOT, DATA, readSnapshot: () => null });
const withSql = createPrompt({ ROOT, tools, bigquery: true })();
const without = createPrompt({ ROOT, tools })();
const guide = fs.readFileSync(path.join(ROOT, "docs", "CONNECTOR_GUIDE.md"), "utf8");
assert.match(guide, /<!-- The dashboard's Agent reads from here/, "the guide marks where the Agent's part starts");
assert.match(guide, /<!-- The Agent's part ends here\. -->/, "and where it ends");
const part = guidePart(guide);
assert.ok(part.startsWith("## 3. The BigQuery tables"), "the part starts at the tables");
for (const s of ["## 4. Channels", "### Below the channel", "**Partners**", "**Link checkers are not people.**", "## 7. People", "## 8. Worked queries", "One launch's sources below the channel"]) {
  assert.ok(part.includes(s), `the part holds ${s}`);
}
for (const s of ["## 1. What this is", "## 2. Which tool", "## 9. Answering", "set_works"]) assert.ok(!part.includes(s), `the part leaves out ${s}`);
assert.strictEqual(guidePart("no markers at all"), "no markers at all", "a guide that lost its markers is read whole");
assert.ok(withSql.includes("<bigquery>\n") && withSql.includes(part) && withSql.includes("</bigquery>"));
assert.ok(withSql.includes(SQL_RULES.SQL_NEVER.trim()));
assert.match(withSql, /Never send the reader to the data team, an analyst or whoever maintains the dashboard/);
assert.match(withSql, /Partners \(a museum, a charity, a gallery/);
assert.ok(!/\{\{SQL_/.test(withSql) && !/\{\{SQL_/.test(without), "no placeholder is left");
assert.ok(!without.includes("<bigquery>") && !without.includes("query BigQuery"), "without BigQuery the rules say nothing of it");
assert.ok(without.startsWith(RULES.replace(/\{\{SQL_[A-Z]+\}\}/g, "")), "and read as they did before");
assert.ok(!part.includes(String.fromCharCode(0x2014)) && !withSql.slice(0, 6000).includes(String.fromCharCode(0x2014)), "plain hyphens");

// ---- the route, against stand-ins for the Claude API and BigQuery
const sse = (events) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
const start = { type: "message_start", message: { id: "msg_test", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } };
const textReply = (text) => sse([start,
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } },
  { type: "message_stop" }]);
const toolReply = (name, input) => sse([start,
  { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_test", name, input: {} } },
  { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 5 } },
  { type: "message_stop" }]);
const asked = [];
let script = [];
const api = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => { body += d; });
  req.on("end", () => {
    asked.push(JSON.parse(body));
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(script.shift() || textReply("(no reply scripted)"));
  });
});
await new Promise((ok) => api.listen(0, "127.0.0.1", ok));
const keep = { key: process.env.ANTHROPIC_API_KEY, base: process.env.ANTHROPIC_BASE_URL, token: process.env.ANTHROPIC_AUTH_TOKEN, sql: process.env.AGENT_SQL };
process.env.ANTHROPIC_API_KEY = "test-key";
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${api.address().port}`;
delete process.env.ANTHROPIC_AUTH_TOKEN;
delete process.env.AGENT_SQL;

const logged = [], warned = [];
const realLog = console.log, realWarn = console.warn;
console.log = (...a) => { logged.push(a.join(" ")); };
console.warn = (...a) => { warned.push(a.join(" ")); };
const servers = [];
async function site(bq) {
  const app = express();
  app.use(express.json());
  require("../server/agent/index.js").install(app, { ROOT, DATA, readSnapshot: () => null, sessionEmail: () => "tester", bq, accessToken: async () => "bq-token" });
  const s = await new Promise((ok) => { const x = app.listen(0, "127.0.0.1", () => ok(x)); });
  servers.push(s);
  const url = `http://127.0.0.1:${s.address().port}/api/agent`;
  return async (question) => {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ context: { view: "release", release: "" }, messages: [{ role: "user", content: question }] }) });
    const events = [];
    for (const chunk of (await r.text()).split("\n\n")) {
      const ev = /^event: (.*)$/m.exec(chunk), data = /^data: (.*)$/m.exec(chunk);
      if (ev && data) events.push([ev[1], JSON.parse(data[1])]);
    }
    return events;
  };
}
const lastResult = (req) => req.messages[req.messages.length - 1].content.find((b) => b.type === "tool_result");

try {
  const bq = fakeBq();
  const ask = await site(bq);
  assert.ok(logged.includes("agent: with BigQuery"), "the start says which Agent it is");

  // a question below the channel: the model queries the events and answers from them
  const SQL = "SELECT LOWER(utm_source_split_touch) AS source, LOWER(utm_medium_split_touch) AS medium, COUNTIF(event_name = 'session_start') AS sessions FROM `proj.ds.LE_Funnel_Report` WHERE simple_release_name = 'Harland Miller · Multiple · 2026 Q4' GROUP BY 1, 2";
  script = [toolReply("bigquery_sql", { sql: SQL }), textReply("Yes: about 90 visits from partners, none entering yet.")];
  let ev = await ask("did we get any traffic from partners on the harland miller launch");
  assert.deepStrictEqual(ev.filter(([e]) => e === "status").map(([, d]) => d.text), ["Looking through the raw visits, entries and sales"]);
  assert.strictEqual(ev.find(([e]) => e === "done")[1].text, "Yes: about 90 visits from partners, none entering yet.");
  const first = asked[asked.length - 2], second = asked[asked.length - 1];
  assert.deepStrictEqual(first.tools.map((t) => t.name), [...TOOL_DEFS.map((t) => t.name), "bigquery_tables", "bigquery_sql"]);
  assert.ok(first.system[0].text.includes("### Below the channel: the link's tags, and partners"), "the guide to the tags is in front of the model");
  assert.strictEqual(bq.calls.at(-1).sql, SQL, "the model's query, as written");
  assert.strictEqual(bq.calls.at(-1).token, "bq-token");
  const result = lastResult(second);
  assert.ok(!result.is_error);
  const rows = JSON.parse(result.content);
  assert.deepStrictEqual(rows.rows[1], ["(red)", "email", 47, 0]);
  assert.ok(!result.content.includes("@"), "no address reaches the model");
  const line = logged.find((l) => /^agent: - 200 /.test(l));
  assert.match(line, / sql=1 gb=0\.42 ms=\d+$/, "the log counts the query and what it read");
  assert.ok(!logged.some((l) => l.includes("utm_source") || l.includes("partners")), "never the query or the question");

  // refusals come back to the model as errors to act on, and BigQuery is not asked
  const calls = bq.calls.length;
  script = [toolReply("bigquery_sql", { sql: "SELECT user_email, COUNT(*) AS n FROM `proj.ds.LE_Funnel_Report` GROUP BY 1" }), textReply("I can count people, not list them.")];
  await ask("who entered from the partner link?");
  let r = lastResult(asked[asked.length - 1]);
  assert.strictEqual(r.is_error, true);
  assert.match(r.content, /^Error: That query reads columns that identify a person \(user_email\)/);
  script = [toolReply("bigquery_sql", { sql: "DROP TABLE `proj.ds.LE_Funnel_Report`" }), textReply("No.")];
  await ask("tidy up the table");
  assert.match(lastResult(asked[asked.length - 1]).content, /^Error: Only a SELECT/);
  assert.strictEqual(bq.calls.length, calls);
  // a result that would carry an address is refused by the client
  bq.fail = new PiiDetected("address");
  script = [toolReply("bigquery_sql", { sql: "SELECT utm_source FROM `proj.ds.LE_Funnel_Report`" }), textReply("Blanked.")];
  await ask("which sources?");
  r = lastResult(asked[asked.length - 1]);
  assert.ok(r.is_error && /does not leave BigQuery through this tool/.test(r.content) && !r.content.includes("@"));
  bq.fail = null;
  // the tables tool, with its own status line
  script = [toolReply("bigquery_tables", { table: "LE_Funnel_Report" }), textReply("It has the tags.")];
  ev = await ask("what does the raw data hold?");
  assert.deepStrictEqual(ev.filter(([e]) => e === "status").map(([, d]) => d.text), ["Checking what the raw data holds"]);
  assert.deepStrictEqual(JSON.parse(lastResult(asked[asked.length - 1]).content).neverReturn, ["user_email"]);

  // without the key: the Agent as it was, and a call to a BigQuery tool is an unknown tool
  const none = fakeBq(); none.configuredValue = null;
  const askNone = await site(none);
  script = [toolReply("bigquery_sql", { sql: "SELECT 1" }), textReply("I cannot see that.")];
  await askNone("partners?");
  let sent = asked[asked.length - 2];
  assert.deepStrictEqual(sent.tools.map((t) => t.name), TOOL_DEFS.map((t) => t.name));
  assert.ok(!sent.system[0].text.includes("<bigquery>"));
  assert.match(lastResult(asked[asked.length - 1]).content, /^Error: Unknown tool bigquery_sql/);
  assert.strictEqual(none.calls.length, 0);
  assert.ok(logged.includes("agent: without BigQuery"));
  // switched off on purpose
  process.env.AGENT_SQL = "off";
  const off = fakeBq();
  const askOff = await site(off);
  delete process.env.AGENT_SQL;
  script = [textReply("Fine.")];
  await askOff("anything");
  assert.ok(!asked[asked.length - 1].tools.some((t) => t.name.startsWith("bigquery")));
  // set up wrongly: said once at the start, and the Agent answers without it
  const wrong = fakeBq(); wrong.configuredValue = new Error('BQ_PROJECT "x y" is not a valid project id');
  const askWrong = await site(wrong);
  script = [textReply("Fine.")];
  await askWrong("anything");
  assert.ok(!asked[asked.length - 1].tools.some((t) => t.name.startsWith("bigquery")));
  assert.ok(warned.some((w) => /^agent: BigQuery is set up wrongly/.test(w)));
} finally {
  console.log = realLog; console.warn = realWarn;
  for (const s of servers) s.close();
  api.close();
  for (const [k, v] of [["ANTHROPIC_API_KEY", keep.key], ["ANTHROPIC_BASE_URL", keep.base], ["ANTHROPIC_AUTH_TOKEN", keep.token], ["AGENT_SQL", keep.sql]]) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

console.log("agent_bigquery: ok");
