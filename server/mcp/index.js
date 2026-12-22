/* The connector: the dashboard's data as an MCP server, so a Claude outside
 * the dashboard (claude.ai, Claude Code) can answer questions on it.
 *
 * POST /mcp speaks the Model Context Protocol over Streamable HTTP, the
 * simplest shape of it: every request is answered in the response body as
 * JSON, there is no server-sent stream and no session, so the service keeps no
 * state between calls. The tools are the Agent's read-only ones
 * (server/agent/tools.js: the releases, a release's page, the dashboard's
 * tables, the docs) plus three of its own:
 *   start_here       the guide a Claude reads first (docs/CONNECTOR_GUIDE.md)
 *   bigquery_tables  what the service account can see: tables and columns, never a row
 *   bigquery_sql     one read-only query on BigQuery, through the guarded client
 * Everything here reads, with one exception the owner asked for on
 * 25 November 2026: set_works, the tick on a limited edition's works grid
 * (server/index.js setWorksTicked). No other tool has a path to the saved
 * inputs, the targets or any other state, and the BigQuery token is
 * read-only by scope.
 *
 * Switched off until MCP_TOKEN is set (the route answers 404). With it set,
 * every request must carry the token, as "Authorization: Bearer <token>" or
 * "X-API-Key: <token>": one shared credential, entered once on the connector
 * (README, "The connector"). The route sits before the session gate, since a
 * Claude has no browser session; the token is what lets a request in.
 *
 * Personal data: bigquery_sql runs through server/bigquery.js's query(), which
 * refuses a result with an address column, and every cell is masked for an
 * address-shaped value on the way out, as the Agent's tools do. The guard and
 * the columns that name a person are shared with the Agent, which has the same
 * two BigQuery tools since 30 November 2026 (server/agent/bigquery.js). The log line
 * names the tool, the rows, the bytes and the time; never the question, the
 * query, the result or the token.
 *
 *   MCP_TOKEN            the shared token; at least 24 characters; unset = off
 *   MCP_RATE_PER_MIN     requests a minute across everyone, default 120
 *   MCP_SQL_MAX_GB       the most one query may scan, default 10
 *   MCP_SQL_WAIT_S       how long a query may run, default 90
 *   MCP_SQL_CONCURRENCY  queries running at once, default 3 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { createTools, TOOL_DEFS, mask } = require("../agent/tools");
// the guarded query and the columns that name a person, shared with the Agent (server/agent/bigquery.js)
const { createBigQuery, checkSql, bareSql, personalRead, typedCell, PERSONAL_COLUMN, DEFAULT_ROWS, MAX_ROWS } = require("../agent/bigquery");

const SERVER = { name: "avant-arte-launch-bi", title: "Avant Arte launch data", version: "1.0.0" };
// newest first: the version answered when a client asks for one this server does not know
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const INSTRUCTIONS = "Avant Arte's launch data, read-only but for one tool (set_works, which ticks or unticks a limited edition's works, and only when a person asks): every release's dashboard page, the tables behind the dashboard, " +
  "the project's documentation, and BigQuery (the event-level funnel, orders and ad spend, back to 2019). " +
  "Call start_here once before the first question: it says which tool answers which kind of question, names the tables and columns, " +
  "and lists the caveats that change answers. Aggregate in the query and report counts, not people.";

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const rpcError = (code, message) => Object.assign(new Error(message), { rpc: code });
const posNum = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);

function install(app, opts = {}) {
  const { ROOT, DATA, SOURCES, readSnapshot } = opts;
  const setWorks = typeof opts.setWorks === "function" ? opts.setWorks : null;   // the one write, when the dashboard hands it over
  const TOKEN = String(opts.token !== undefined ? opts.token : process.env.MCP_TOKEN || "").trim();
  const bq = opts.bq || require("../bigquery");
  const accessToken = opts.accessToken || require("../googleAuth").accessToken;
  const RATE = posNum(opts.ratePerMin !== undefined ? opts.ratePerMin : process.env.MCP_RATE_PER_MIN, 120);
  const MAX_BYTES = posNum(process.env.MCP_SQL_MAX_GB, 10) * 1e9;
  const WAIT_MS = posNum(process.env.MCP_SQL_WAIT_S, 90) * 1000;
  const CONCURRENCY = posNum(process.env.MCP_SQL_CONCURRENCY, 3);
  const log = opts.log || ((line) => console.log(line));

  if (TOKEN && TOKEN.length < 24) {
    console.warn("mcp: MCP_TOKEN is shorter than 24 characters - the connector stays off until it is longer");
  }
  const enabled = TOKEN.length >= 24;
  const tools = createTools({ ROOT, DATA, SOURCES, readSnapshot });

  // ------------------------------------------------------------ the tools
  const fromAgent = (name, patch = {}) => {
    const d = TOOL_DEFS.find((t) => t.name === name);
    const schema = JSON.parse(JSON.stringify(d.input_schema));
    if (patch.schema) patch.schema(schema);
    return { name, title: patch.title, description: patch.description || d.description, inputSchema: schema, annotations: READ_ONLY };
  };
  const tableNames = Object.keys(tools.TABLES).join(", ");
  const TOOLS = [
    {
      name: "start_here", title: "Start here",
      description: "Read this first, once per conversation. The guide to this connector: what the data is, which tool answers which kind of question, the BigQuery tables and their columns, the channel groups, how Untracked and Direct are read, worked queries, and the caveats that change answers (channel attribution only starts in late 2022, part periods, funnel units against units paid).",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: READ_ONLY,
    },
    fromAgent("list_releases", { title: "List releases" }),
    fromAgent("get_release", {
      title: "Read a release's page",
      description: "Read a release's page snapshot: the exact figures its dashboard page shows. With no fields it returns an outline (top-level scalars plus the shape of each block); then ask for the blocks you need by dot path, e.g. [\"hero\", \"channels\", \"sellthrough\", \"paid.daily\"]. An array element can be picked by index or by its name (channels.Paid). Direct is spread over the other channels by default, as the page shows it; pass display \"channel\" to read Direct as a channel of its own. A live draw launch can also be read as its Targets from switch shows it on Plan: pass targets_from \"plan\" for the plan-based view (the plan card is the field \"plan\"); a page with none says so and gives the clock's. Pass settings true to get the release's target settings as saved on the Target setting tab (dates, campaign code, comparison launches, the works ticked and what is typed over Airtable), read-only.",
      schema: (s) => {
        s.properties.display.description = "Direct display: spread (the default, as the page shows it) or channel";
        s.properties.targets_from = { type: "string", enum: ["time", "plan"], description: "Which view to read: time (the campaign clock, the default) or plan (the plan-based view, where the page has one)" };
        s.properties.settings = { type: "boolean", description: "true adds the release's saved target settings to the answer" };
      },
    }),
    fromAgent("describe_table", {
      title: "Describe a dashboard table",
      description: `Describe one of the dashboard's own tables (the aggregates its pages are built from, not BigQuery): its grain, columns, row count and three sample rows; or, with column, that column's distinct values, counts and range. Use before querying a table you have not used in this conversation. Tables: ${tableNames}.`,
      schema: (s) => { s.properties.table.description = `One of: ${tableNames}`; },
    }),
    fromAgent("query_table", { title: "Query a dashboard table" }),
    fromAgent("read_docs", { title: "Read the documentation" }),
    {
      name: "bigquery_tables", title: "List BigQuery tables and columns",
      description: "What BigQuery holds for bigquery_sql. With no arguments: the tables the dashboard is built on (kind, rows, last modified, number of columns). With table: that table's columns and their types, and which of them identify a person. Names only, never a row. Kept for an hour; refresh reads again.",
      inputSchema: {
        type: "object",
        properties: {
          table: { type: "string", description: "A table name, e.g. LE_Funnel_Report (or dataset.table)" },
          refresh: { type: "boolean", description: "Read again instead of the hour's copy" },
        },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
    },
    {
      name: "bigquery_sql", title: "Query BigQuery",
      description: `Run one read-only GoogleSQL query on BigQuery and get the rows back. For what the dashboard's tables cannot answer: the whole history, the event level, questions by person or by launch. One SELECT (or WITH ... SELECT); name tables in full, in backticks, e.g. \`${bq.PROJECT || "avantarte-data-production"}.${bq.DATASET || "AA_company_tables"}.LE_Funnel_Report\`. Aggregate in the query and return counts, not rows of people: a result with an email address column is refused. Up to max_rows rows come back (default ${DEFAULT_ROWS}, at most ${MAX_ROWS}); one query may scan up to ${Math.round(MAX_BYTES / 1e9)} GB and run for ${Math.round(WAIT_MS / 1000)} seconds. start_here has the tables, the columns and worked examples.`,
      inputSchema: {
        type: "object",
        properties: {
          sql: { type: "string", description: "One SELECT or WITH statement in GoogleSQL" },
          max_rows: { type: "integer", minimum: 1, maximum: MAX_ROWS, description: `Rows to return, default ${DEFAULT_ROWS}` },
        },
        required: ["sql"],
        additionalProperties: false,
      },
      annotations: READ_ONLY,
    },
  ];
  /* The one tool that changes anything: the tick on a limited edition's works grid. It is listed only when the
   * dashboard hands the write over (server/index.js setWorksTicked), and it is marked as a write, so a client
   * asks its user before it runs. */
  if (setWorks) {
    TOOLS.push({
      name: "set_works", title: "Tick or untick a release's works",
      description: "The connector's one change to the dashboard, and only when a person has asked for it: tick or untick works of a limited edition release, as the tick on the Target setting tab's works grid does. A work left out stays on the grid and counts nothing towards the edition or the target; ticking it counts it in again. Give the release id and the works' airtable_id values, which get_release shows under economics.products (read them first, and name the works back to the person before unticking). It takes only works the release already has, will not leave a release with none ticked, changes no other setting, is recorded in the targets log, and rebuilds that one page (about a minute). It does not edit editions, prices, dates or targets.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Release id, e.g. warhol_le_26" },
          works: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 30, description: "The works' airtable_id values, from get_release economics.products" },
          ticked: { type: "boolean", description: "false leaves the works out of the release; true counts them in again" },
        },
        required: ["id", "works", "ticked"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    });
  }

  // ------------------------------------------------------------ start_here
  const GUIDE = path.join(ROOT, "docs", "CONNECTOR_GUIDE.md");
  let guide = { mtime: 0, text: "" };
  function startHere() {
    let text = "(The guide is not on this server.)";
    try {
      const st = fs.statSync(GUIDE);
      if (st.mtimeMs !== guide.mtime) guide = { mtime: st.mtimeMs, text: fs.readFileSync(GUIDE, "utf8") };
      text = guide.text;
    } catch { /* said above */ }
    const ix = tools.readIndex();
    const catalogue = Object.entries(tools.TABLES).map(([name, t]) => `- ${name} (${t.grain}): ${t.about}`).join("\n");
    const docs = tools.DOCS.filter(([n]) => tools.docExists(n)).map(([n, , about]) => `- ${n}: ${about}`).join("\n");
    return [
      `Today is ${new Date().toISOString().slice(0, 10)}. The dashboard's data runs to ${ix.asOf || "an unknown date"}; BigQuery is live.`,
      text.trim(),
      "## The dashboard's tables (describe_table, query_table)\n\n" + catalogue,
      "## The documents (read_docs)\n\n" + docs,
    ].join("\n\n");
  }

  // ------------------------------------------------------------ BigQuery
  // the guarded query and the tables' columns (server/agent/bigquery.js), with the connector's limits
  const bigquery = createBigQuery({ bq, accessToken, via: "this connector", maxBytes: MAX_BYTES, waitMs: WAIT_MS, concurrency: CONCURRENCY });

  async function run(name, input) {
    const i = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    switch (name) {
      case "start_here": return { out: startHere() };
      case "list_releases": return { out: tools.listReleases(i) };
      case "get_release": return { out: tools.getRelease(i) };
      case "describe_table": return { out: tools.describeTable(i) };
      case "query_table": return { out: tools.queryTable(i) };
      case "read_docs": return { out: tools.readDocs(i) };
      case "bigquery_tables": return bigquery.tables(i);
      case "bigquery_sql": return bigquery.sql(i);
      case "set_works": return { out: await setWorks(i), stats: `release=${String(i.id || "").replace(/[^a-z0-9_]/g, "").slice(0, 60)} works=${Array.isArray(i.works) ? i.works.length : 0} ticked=${i.ticked === true}` };
      default: throw rpcError(-32602, `Unknown tool: ${name}`);
    }
  }

  async function callTool(params) {
    const name = params && typeof params.name === "string" ? params.name : "";
    if (!TOOLS.some((t) => t.name === name)) throw rpcError(-32602, `Unknown tool: ${name || "(none)"}`);
    const started = Date.now();
    try {
      const { out, stats } = await run(name, params.arguments);
      const text = typeof out === "string" ? out : JSON.stringify(out);
      log(`mcp: ${name} ok ${stats ? stats + " " : ""}chars=${text.length} ms=${Date.now() - started}`);
      return { content: [{ type: "text", text }], isError: false };
    } catch (e) {
      if (e && e.rpc) throw e;
      // a mistake in the call or a refusal from BigQuery: the model reads it and tries again
      const message = mask(String((e && e.message) || e)).replace(/\s+/g, " ").slice(0, 1500);
      // why, in a word (a refusal's kind, else the error's class): never the message, which can quote the query
      log(`mcp: ${name} error ${(e && e.kind) || (e && e.constructor && e.constructor.name) || "Error"} ms=${Date.now() - started}`);
      return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
    }
  }

  async function dispatch(method, params) {
    switch (method) {
      case "initialize": {
        const asked = params && typeof params.protocolVersion === "string" ? params.protocolVersion : "";
        return {
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER,
          instructions: INSTRUCTIONS,
        };
      }
      case "ping": return {};
      case "tools/list": return { tools: TOOLS };
      case "tools/call": return callTool(params || {});
      default: throw rpcError(-32601, `Method not found: ${method}`);
    }
  }

  // ------------------------------------------------------------ the route
  const given = (req) => {
    const m = /^Bearer\s+(.+)$/i.exec(req.get("authorization") || "");
    return (m ? m[1] : req.get("x-api-key") || "").trim();
  };
  const digest = (s) => crypto.createHash("sha256").update(s).digest();
  const authed = (req) => { const g = given(req); return !!g && crypto.timingSafeEqual(digest(g), digest(TOKEN)); };

  let windowStart = 0, inWindow = 0;
  const allow = () => {
    const now = Date.now();
    if (now - windowStart >= 60000) { windowStart = now; inWindow = 0; }
    inWindow += 1;
    return inWindow <= RATE;
  };
  const fail = (res, status, code, message) => res.status(status).json({ jsonrpc: "2.0", error: { code, message }, id: null });

  app.all("/mcp", async (req, res) => {
    if (!enabled) return res.status(404).json({ error: "not found" });
    if (!authed(req)) {
      res.set("WWW-Authenticate", 'Bearer realm="mcp"');
      return fail(res, 401, -32001, "Unauthorized: send the connector's token as \"Authorization: Bearer <token>\".");
    }
    if (req.method !== "POST") {
      res.set("Allow", "POST");
      return fail(res, 405, -32000, "Method not allowed: this server answers POST only (no server-sent stream, no sessions).");
    }
    if (!allow()) {
      res.set("Retry-After", "30");
      return fail(res, 429, -32000, "Too many requests - try again in a minute.");
    }
    const version = req.get("mcp-protocol-version");
    if (version && !PROTOCOLS.includes(version)) return fail(res, 400, -32600, `Unsupported MCP-Protocol-Version: ${String(version).slice(0, 40)}`);
    const body = req.body;
    const batch = Array.isArray(body);
    const messages = batch ? body : [body];
    if (!messages.length || messages.some((m) => !m || typeof m !== "object" || m.jsonrpc !== "2.0")) {
      return fail(res, 400, -32600, "Invalid Request: expected a JSON-RPC 2.0 message.");
    }
    const replies = [];
    for (const m of messages) {
      if (typeof m.method !== "string") continue;                 // a response from the client: nothing to answer
      const wantsReply = m.id !== undefined && m.id !== null;     // a notification carries no id
      if (!wantsReply) continue;                                  // notifications/initialized, cancelled: acknowledged below
      try {
        replies.push({ jsonrpc: "2.0", id: m.id, result: await dispatch(m.method, m.params) });
      } catch (e) {
        const code = e && e.rpc ? e.rpc : -32603;
        if (!(e && e.rpc)) log(`mcp: ${m.method} failed ${(e && e.constructor && e.constructor.name) || "Error"}`);
        replies.push({ jsonrpc: "2.0", id: m.id, error: { code, message: e && e.rpc ? e.message : "Internal error" } });
      }
    }
    if (!replies.length) return res.status(202).end();
    res.status(200).type("application/json").send(JSON.stringify(batch ? replies : replies[0]));
  });
  // a body that is not JSON reaches here from express.json(), ahead of the route
  app.use("/mcp", (err, _req, res, next) => {
    if (!enabled) return next(err);
    if (err && (err.type === "entity.parse.failed" || err instanceof SyntaxError)) return fail(res, 400, -32700, "Parse error: the body is not JSON.");
    if (err && err.type === "entity.too.large") return fail(res, 413, -32600, "Request too large.");
    return next(err);
  });
  // a client looking for an OAuth server finds none, as JSON, instead of the sign-in page
  if (enabled) {
    app.get(/^\/\.well-known\/(oauth-|openid-configuration)/, (_req, res) => res.status(404).json({ error: "not found" }));
    log(`mcp: the connector is on at /mcp (${TOOLS.length} tools)`);
  }

  return { enabled, TOOLS, dispatch };
}

module.exports = { install, checkSql, bareSql, personalRead, typedCell, PROTOCOLS, SERVER, PERSONAL_COLUMN };
