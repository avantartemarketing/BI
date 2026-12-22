/* BigQuery for the Agent and the connector: one read-only query at a time,
 * through the guarded client, and the tables' columns by name.
 *
 * Moved here from server/mcp/index.js on 30 November 2026, when the Agent was
 * given the reach the connector already had. The owner had asked the Agent
 * whether partners brought any traffic to Harland Miller's live launch, and it
 * answered that it could not tell: partners have no channel of their own, and
 * the dashboard's tables stop at the channel. The UTM tags that name them are
 * on every event in BigQuery, so the Agent now queries the events itself
 * instead of sending the reader to someone who can.
 *
 * Personal data, the same fences for both, all against accidents rather than
 * intent:
 *   - a query that names a column that identifies a person is refused before
 *     it runs, so an alias cannot carry a name or a number out;
 *   - a result that carries one under its own name (a SELECT * does) is
 *     refused when its header arrives;
 *   - query() in server/bigquery.js refuses a result with an address column
 *     or an address-shaped cell (PiiDetected);
 *   - every text cell is masked for an address on the way out.
 * A person inside a query is aa_account_id. Only a SELECT (or a WITH that ends
 * in one) is sent, and the BigQuery token is read-only by scope. The callers
 * log the tool, the rows, the bytes and the time; never the query or a value. */
const { mask } = require("./tools");

const MAX_SQL_CHARS = 20000;
const MAX_RESULT_CHARS = 60000;    // a result past this is cut at a row boundary and says so
const DEFAULT_ROWS = 200, MAX_ROWS = 1000;

/* Columns that identify a person: a query that names one of the READ columns
 * is refused before it runs; a result that carries a PERSONAL column under its
 * own name is refused when its header arrives. */
const PERSONAL_NAMES = ["aa_account_name", "aa_account_first_name", "aa_account_username", "phone_number", "aa_account_date_of_birth",
  "instagram_handle", "discord_username", "linkedin_profile", "web3_wallet_address", "web3_signature", "shopify_order_note"];
const ADDRESS_NAMES = ["user_email", "shopify_customer_email", "email"];
const PERSONAL_COLUMN = new RegExp(`^(${[...PERSONAL_NAMES, "notes", "shopify_order_name", "user_pseudo_id"].join("|")})$`, "i");
const PERSONAL_READ = new RegExp(`\\b(${[...PERSONAL_NAMES, ...ADDRESS_NAMES].join("|")})\\b`, "gi");

/* A query with its comments, string literals and quoted names blanked out, so
 * the checks below read the statement and not what is written inside a string. */
function bareSql(sql, keepNames = false) {
  let out = "", i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i], two = sql.slice(i, i + 2), three = sql.slice(i, i + 3);
    if (two === "--" || c === "#") { while (i < n && sql[i] !== "\n") i++; continue; }
    if (two === "/*") { const end = sql.indexOf("*/", i + 2); i = end < 0 ? n : end + 2; out += " "; continue; }
    if (three === "'''" || three === '"""') { const end = sql.indexOf(three, i + 3); i = end < 0 ? n : end + 3; out += "''"; continue; }
    if (c === "'" || c === '"' || c === "`") {
      let j = i + 1;
      while (j < n && sql[j] !== c) j += sql[j] === "\\" ? 2 : 1;
      out += c !== "`" ? "''" : keepNames ? ` ${sql.slice(i + 1, j)} ` : "x";
      i = Math.min(n, j + 1); continue;
    }
    out += c; i++;
  }
  return out;
}

/* the personal columns a query names, outside its strings and comments */
function personalRead(sql) {
  const found = bareSql(String(sql || ""), true).match(PERSONAL_READ) || [];
  return [...new Set(found.map((c) => c.toLowerCase()))];
}

/* One read-only statement: a SELECT, or a WITH that ends in one. BigQuery has
 * no data-modifying CTE, so a statement that opens this way cannot write; the
 * token's read-only scope is the second fence. */
function checkSql(sql) {
  const refuse = (message) => { throw Object.assign(new Error(message), { kind: "sql-refused" }); };
  if (typeof sql !== "string" || !sql.trim()) refuse("Give the query as sql.");
  if (sql.length > MAX_SQL_CHARS) refuse(`That query is over ${MAX_SQL_CHARS.toLocaleString("en-GB")} characters - narrow it.`);
  const stmt = bareSql(sql).trim().replace(/;\s*$/, "");
  if (stmt.includes(";")) refuse("One statement at a time: remove the semicolon and what follows it.");
  if (!/^\(*\s*(select|with)\b/i.test(stmt)) refuse("Only a SELECT (or a WITH ... SELECT) runs here: it reads, it does not change anything.");
  return sql.trim().replace(/;\s*$/, "");
}

/* A cell as BigQuery typed it: numbers as numbers where they are safe ones,
 * booleans as booleans, NULL as null, text masked for an address. */
function typedCell(v, type) {
  if (v === "" || v === null || v === undefined) return type === "STRING" ? (v === "" ? "" : null) : null;
  const t = String(type || "").toUpperCase();
  if (t === "INTEGER" || t === "INT64") { const n = Number(v); return Number.isSafeInteger(n) ? n : String(v); }
  if (t === "FLOAT" || t === "FLOAT64" || t === "NUMERIC" || t === "BIGNUMERIC") { const n = Number(v); return Number.isFinite(n) ? n : String(v); }
  if (t === "BOOLEAN" || t === "BOOL") return v === true || v === "true";
  if (typeof v === "object") return mask(JSON.stringify(v));   // a RECORD or an ARRAY, as BigQuery nests it
  return mask(String(v));
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/* The two tools for one caller. `via` names it in what a refusal says ("this
 * connector", "this tool"); the limits are the caller's. Each answers
 * { out, stats }: out for the model, stats for the caller's log line. */
function createBigQuery(opts = {}) {
  const bq = opts.bq || require("../bigquery");
  const accessToken = opts.accessToken || require("../googleAuth").accessToken;
  const via = opts.via || "this connector";
  const MAX_BYTES = opts.maxBytes || 10e9;
  const WAIT_MS = opts.waitMs || 90000;
  const CONCURRENCY = opts.concurrency || 3;
  const ROWS_MAX = opts.maxRows || MAX_ROWS;
  const ROWS_DEFAULT = Math.min(ROWS_MAX, opts.defaultRows || DEFAULT_ROWS);
  const RESULT_CHARS = opts.maxResultChars || MAX_RESULT_CHARS;

  // a table's columns for an hour: the tables are described by name (bq.tableInfo), since
  // the account is granted tables one by one and cannot list the dataset
  const described = new Map();
  async function describe(token, name, refresh) {
    const key = String(name).toLowerCase();
    const hit = described.get(key);
    if (!refresh && hit && Date.now() - hit.at < 3600 * 1000) return hit.info;
    const info = await bq.tableInfo(token, name);
    described.set(key, { at: Date.now(), info });
    return info;
  }

  async function tables({ table, refresh } = {}) {
    const sa = bq.configured();
    if (!sa) throw new Error("BigQuery is not configured on this server.");
    const token = await accessToken(sa, "bigquery");
    if (table) {
      const t = await describe(token, table, !!refresh);
      const personal = t.columns.map((c) => c.name).filter((n) => PERSONAL_COLUMN.test(n) && !t.address.includes(n));
      return { out: {
        table: `${t.project}.${t.dataset}.${t.id}`, kind: t.type, rows: t.rows, modified: t.modified,
        scan: t.partitioned ? "partitioned: filter on the partition column" : "not partitioned: a query scans every row of the columns it names, so name only the columns it needs",
        columns: t.columns.map((c) => `${c.name} ${c.type}`),
        neverReturn: t.address.length || personal.length ? [...t.address, ...personal] : undefined,
        note: t.address.length || personal.length ? "The neverReturn columns identify a person: use them inside a query to count or join if you must, never in its result." : undefined,
      } };
    }
    const list = await Promise.all(bq.KNOWN_TABLES.map(async (name) => {
      try {
        const t = await describe(token, name, !!refresh);
        return { table: `${t.dataset}.${t.id}`, kind: t.type, rows: t.rows, modified: t.modified, columns: t.columns.length };
      } catch (e) {
        return { table: name, error: mask(String(e.message || e)).slice(0, 160) };
      }
    }));
    return { out: {
      project: bq.PROJECT, tables: list,
      next: "Call bigquery_tables with table for a table's columns. A table not listed here can be described by name too, if the service account has been granted it.",
    } };
  }

  let running = 0;
  async function sql({ sql: given, max_rows: maxRows } = {}) {
    const text = checkSql(given);
    const reads = personalRead(text);
    if (reads.length) {
      throw Object.assign(new Error(`That query reads columns that identify a person (${reads.join(", ")}). ${cap(via)} reports counts, not people: join and count on aa_account_id, and leave those columns out.`), { kind: "person-refused" });
    }
    const sa = bq.configured();
    if (!sa) throw new Error("BigQuery is not configured on this server.");
    if (running >= CONCURRENCY) throw new Error("Several queries are already running - try again in a few seconds.");
    const rowCap = Math.max(1, Math.min(ROWS_MAX, Math.floor(Number(maxRows)) || ROWS_DEFAULT));
    let header = [], types = [], size = 0, cut = false;
    const rows = [];
    running += 1;
    let r;
    try {
      const token = await accessToken(sa, "bigquery");
      r = await bq.query(token, text, {}, {
        pageRows: Math.min(1000, rowCap), maxRows: rowCap, maxBytesBilled: MAX_BYTES, maxWaitMs: WAIT_MS,
        onHeader: (h, fields) => {
          const personal = h.filter((c) => PERSONAL_COLUMN.test(c));
          if (personal.length) throw Object.assign(new Error(personal.join(", ")), { personal: true });
          header = h; types = (fields || []).map((f) => (f.mode === "REPEATED" ? "ARRAY" : f.type));
        },
        onRows: (page) => {
          for (const raw of page) {
            if (cut) return;
            const row = raw.map((v, i) => typedCell(v, types[i]));
            size += JSON.stringify(row).length + 1;
            if (size > RESULT_CHARS && rows.length) { cut = true; return; }
            rows.push(row);
          }
        },
      });
    } catch (e) {
      if (e instanceof bq.PiiDetected) {
        throw Object.assign(new Error(`That result has an email address column or value, which does not leave BigQuery through ${via}. Count or group instead (under a column name that is not an email field), or join on aa_account_id and leave the address out. A UTM tag holds an address on a few rows, so a query that returns one blanks any value with an address in it.`), { kind: "address-refused" });
      }
      if (e && e.personal) {
        throw Object.assign(new Error(`That result names people (${e.message}). ${cap(via)} reports counts, not people: count or group instead, and leave those columns out of the result.`), { kind: "person-refused" });
      }
      const m = String(e.message || e);
      if (/bytes billed|bytesBilledLimitExceeded|exceeded limit for bytes billed/i.test(m)) {
        throw Object.assign(new Error(`That query would scan more than ${Math.round(MAX_BYTES / 1e9)} GB. Select fewer columns or a narrower date range.`), { kind: "over-bytes" });
      }
      if (e && !e.kind && /^BigQuery \d/.test(m)) e.kind = "bigquery-refused";   // a mistake in the SQL, as BigQuery words it
      throw e;
    } finally {
      running -= 1;
    }
    const total = Number.isFinite(r.total) ? r.total : rows.length;
    const out = {
      columns: header, rows, rowsReturned: rows.length, rowsInResult: total,
      scanned: `${(r.bytes / 1e9).toFixed(2)} GB${r.cached ? " (cached)" : ""}`,
    };
    if (rows.length < total) out.truncated = `Showing ${rows.length} of ${total} rows: aggregate further, add a filter or an ORDER BY with LIMIT, or raise max_rows (to ${ROWS_MAX} at most).`;
    return { out, stats: `rows=${rows.length}/${total} gb=${(r.bytes / 1e9).toFixed(2)}${r.cached ? " cached" : ""}` };
  }

  return { tables, sql, configured: () => !!bq.configured(), limits: { maxBytes: MAX_BYTES, waitMs: WAIT_MS, defaultRows: ROWS_DEFAULT, maxRows: ROWS_MAX }, PROJECT: bq.PROJECT, DATASET: bq.DATASET };
}

/* The Agent's two definitions, worded for the Agent (the connector words its
 * own in server/mcp/index.js, pointing at start_here). The guide to the tables
 * is in the Agent's system prompt (server/agent/prompt.js). */
function agentToolDefs({ limits, PROJECT, DATASET }) {
  const table = `\`${PROJECT || "avantarte-data-production"}.${DATASET || "AA_company_tables"}.LE_Funnel_Report\``;
  return [
    {
      name: "bigquery_tables",
      description: "What the event-level data in BigQuery holds, for bigquery_sql. With no arguments: the tables (rows, last modified, number of columns). With table: that table's columns and their types, and which of them identify a person. Names only, never a row.",
      input_schema: {
        type: "object",
        properties: {
          table: { type: "string", description: "A table name, e.g. LE_Funnel_Report" },
        },
        additionalProperties: false,
      },
    },
    {
      name: "bigquery_sql",
      description: `Run one read-only GoogleSQL query on the event-level data in BigQuery: every visit, signup, draw entry and purchase since 2019, each with its release, channel, the tags on the link it came through (source, medium, campaign, content), its page and the campaign clock; and the orders and ad spend. Use it for what the dashboard's tables do not carry: where visits came from below the channel (a partner, one email or post, a newsletter, a site), a page, a country, a question by person or over the whole history. One SELECT (or WITH ... SELECT), tables named in full in backticks, e.g. ${table}; the guide in your instructions has the tables, the columns, the traps and worked queries. Aggregate in the query and return counts, never people: a result with an address or a column that names a person is refused. Up to max_rows rows (default ${limits.defaultRows}, at most ${limits.maxRows}); a query may scan up to ${Math.round(limits.maxBytes / 1e9)} GB and run for ${Math.round(limits.waitMs / 1000)} seconds.`,
      input_schema: {
        type: "object",
        properties: {
          sql: { type: "string", description: "One SELECT or WITH statement in GoogleSQL" },
          max_rows: { type: "integer", description: `Rows to return, default ${limits.defaultRows}, at most ${limits.maxRows}` },
        },
        required: ["sql"],
        additionalProperties: false,
      },
    },
  ];
}

module.exports = {
  createBigQuery, agentToolDefs, checkSql, bareSql, personalRead, typedCell, PERSONAL_COLUMN,
  MAX_SQL_CHARS, MAX_RESULT_CHARS, DEFAULT_ROWS, MAX_ROWS,
};
