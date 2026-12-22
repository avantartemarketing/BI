/* Live data ingestion straight from BigQuery - the origin of every funnel and
 * spend number in the dashboard (docs/DATA_MODEL.md §2).
 *
 * This replaces the Google Sheet relay for the two files the ETL reads:
 *   le_funnel_report_split_touch_export -> sources/across_time.csv
 *   ads_insights_AA_export              -> data/spend_daily.csv
 *     (one row per ad a day, summed here to campaign x ad set x day)
 * Same two files, same row converters as the sheet path (sheets.js), so
 * build.py is unchanged and the two feeds are interchangeable. A third,
 * BigQuery-only feed takes the conversion events of the event-level table:
 *   LE_Funnel_Report                    -> sources/le_events.csv
 * under the personal-data rule set out at the events section below.
 * And three aggregates of the orders table, pulled in full on every refresh:
 *   Order_Line_Concept -> data/orders_by_product.csv, data/draw_products.csv,
 *                         data/units_paid.csv (the units a page counts, per
 *                         product, CET day and the channel of each order's
 *                         purchase event)
 * And the sessions through a release's pages, counted at session grain inside
 * BigQuery, the feed behind the Page funnel card (the pages section):
 *   LE_Funnel_Report                    -> sources/le_pages.csv
 * And the timed launches' pair, from TL_Funnel_Report_v2 under the same rules
 * (the TL feeds section, docs/TL_SPEC.md §3):
 *   TL_Funnel_Report_v2 -> sources/tl_events.csv, sources/tl_browsing.csv
 *   Order_Line_Concept  -> data/tl_units_hourly.csv, data/tl_buyers.csv (a
 *                          window's lines by hour, channel and status; the
 *                          buyers of several pieces)
 *
 * Why bother: the sheet tabs are query exports capped at 50,000 rows, cut mid
 * date. That cap does not error - it silently shortens the history window as
 * new launches push older days off the end, which is what limits the curve
 * panel to a handful of complete campaigns. Reading the table removes the cap.
 *
 * Incremental: a full pull is ~420k rows and takes minutes, for a few hundred
 * new rows an hour. So the hourly refresh re-pulls only the last
 * BQ_OVERLAP_DAYS (default 45) and keeps the older local rows. The overlap is
 * not a nicety: entry-to-order conversion keeps changing a day's row until the
 * draw settles, so recent history is live. A FULL pull runs every
 * BQ_FULL_EVERY_DAYS (default 7), on ?run=1&full=1, when BQ_SINCE or the
 * column set changes, or when there is no local file - and it counts how many
 * days older than the overlap changed since last time, so the assumption that
 * deep history is static is measured, not trusted. Upstream backfills (e.g.
 * announcement dates for the back catalogue) rewrite the clock columns years
 * back; the weekly full pull is what picks those up. A release renamed or
 * removed upstream is the one change the overlap cannot carry: the platform
 * renames every row at once, the rows older than the overlap keep the old
 * name locally, and the build lists the release twice (the Lichtenstein
 * quarter, 30 September 2026). So every incremental pull compares the release
 * names in the rows it keeps with the overlap's, and once a day with
 * upstream's, and pulls in full when a name has gone (renamedOutsideOverlap).
 *
 * Memory: results are STREAMED to disk a page at a time. A pull back to 2023
 * held in memory as the API's row objects is ~900 MB, and the Render instance
 * has 512. Holding it killed the process, which Render reports as a 502.
 * Nothing here keeps more than one page.
 *
 * Setup (env vars only - never commit a key):
 *   BIGQUERY_SERVICE_ACCOUNT_JSON  the key file's contents, verbatim
 *                                  (falls back to GOOGLE_SERVICE_ACCOUNT_JSON)
 *   BQ_PROJECT                     billing/query project   default avantarte-data-production
 *   BQ_DATASET                     default AA_company_tables
 *   BQ_SINCE                       history window start    default 2025-01-01
 *   BQ_TL_SINCE                    the timed-launch feeds' start, default 2019-01-01
 *                                  (every completed launch: the TL panel needs them)
 *   BQ_NAMES_CHECK_HOURS           hours between checks of the kept rows'
 *                                  release names against upstream, default 24
 * The service account needs BigQuery Data Viewer on the dataset and BigQuery
 * Job User on the project. Spend is optional - if the account cannot see
 * the spend table the funnel still refreshes (BQ_SPEND=off skips it
 * outright). BIGQUERY=off stops the funnel and spend refresh; there is no
 * sheet fallback (removed 25 November 2026). */
const fs = require("fs");
const path = require("path");
const readline = require("readline");
const { serviceAccount, accessToken } = require("./googleAuth");
const { pairDraws } = require("./drawPairs");

const ROOT = path.resolve(__dirname, "..");
// where the pulled feeds and their bookmarks live: the repo's sources/ (gitignored)
// unless SOURCES_PATH puts them on a disk that survives a deploy, so the boot
// refresh after one is incremental rather than a full pull (README, "Keeping
// state across deploys")
const SOURCES = process.env.SOURCES_PATH || path.join(ROOT, "sources");
try { fs.mkdirSync(SOURCES, { recursive: true }); } catch (e) { /* reported by the first write */ }
const ACROSS_TIME = path.join(SOURCES, "across_time.csv");
const SPEND_DAILY = path.join(ROOT, "data", "spend_daily.csv");
// the event-level feed: pseudonymous person ids only, never the address (see
// the events section). Lives under sources/ (gitignored), served by no endpoint.
const LE_EVENTS = path.join(SOURCES, "le_events.csv");
// orders and drafts by product, and the product each draw sold: aggregates
// only, written from Order_Line_Concept on every refresh (docs/DATA_MODEL.md 2.4)
const ORDERS_BY_PRODUCT = path.join(ROOT, "data", "orders_by_product.csv");
const DRAW_PRODUCTS = path.join(ROOT, "data", "draw_products.csv");
// units paid per release x product x CET day x channel (unitsPaidSql): beside
// the other two, written in the same commit, so a deploy's committed copy
// resets all three together (etl/build.py checks they are from one pull)
const UNITS_PAID = path.join(ROOT, "data", "units_paid.csv");
// units paid per release x country the order ships to (unitsByCountrySql)
const UNITS_BY_COUNTRY = path.join(ROOT, "data", "units_by_country.csv");
// claims a draw round has made that the order table has not caught up with
// (drawClaimsSql); written with the orders files, never committed (a claims
// file from another moment than the orders would count a sale twice)
const DRAW_CLAIMS = path.join(ROOT, "data", "draw_claims.csv");
// what the local funnel file is: window, columns, last date, when it was last
// pulled in full. Absent = never pulled from BigQuery (or it came from the sheet)
const META = path.join(SOURCES, "across_time.meta.json");

const PROJECT = process.env.BQ_PROJECT || "avantarte-data-production";
const DATASET = process.env.BQ_DATASET || "AA_company_tables";
const FUNNEL_TABLE = process.env.BQ_FUNNEL_TABLE || "le_funnel_report_split_touch_export";
// Meta spend by ad (account, campaign, ad set, ad, day; added by the data team
// on 9 November 2026), read at ad set grain so a release running an ad set per
// line of work can split its spend (docs/LINES_PLAN.md). Its totals agree with
// the campaign-level meta_ads_insights_export to the cent on every campaign.
const SPEND_TABLE = process.env.BQ_SPEND_TABLE || "ads_insights_AA_export";
// the campaign-level table, still read whole if BQ_SPEND_TABLE names it
const SPEND_TABLE_CAMPAIGN = "meta_ads_insights_export";
// point this at the data team's email-free view when it exists: same columns, same guards
const EVENTS_TABLE = process.env.BQ_EVENTS_TABLE || "LE_Funnel_Report";
// the timed launches' event table: the same shape, the same address column, the same rules
const TL_TABLE = process.env.BQ_TL_TABLE || "TL_Funnel_Report_v2";
const ORDERS_TABLE = process.env.BQ_ORDERS_TABLE || "Order_Line_Concept";
// links a draw entrant's account to their Shopify customer id (two id columns, nothing else is selected)
const COLLECTORS_TABLE = process.env.BQ_COLLECTORS_TABLE || "Collector_Concept";
const EVENTS_SINCE = process.env.BQ_EVENTS_SINCE || "2019-01-01";   // all time: a returning collector's history is the point
const SINCE = process.env.BQ_SINCE || "2025-01-01";
// the TL feeds run from here: all time, so the panel holds every completed launch
const TL_SINCE = process.env.BQ_TL_SINCE || "2019-01-01";
const LOCATION = process.env.BQ_LOCATION || undefined; // e.g. "EU"; omit to let BQ infer
const OVERLAP_DAYS = Math.max(1, Number(process.env.BQ_OVERLAP_DAYS) || 45);
const FULL_EVERY_DAYS = Math.max(1, Number(process.env.BQ_FULL_EVERY_DAYS) || 7);
// how often an incremental pull checks the release names of the rows it keeps
// against upstream (renamedOutsideOverlap): the check scans one column of the
// event table, 0.6 GB, so daily rather than hourly
const NAMES_CHECK_HOURS = Math.max(1, Number(process.env.BQ_NAMES_CHECK_HOURS) || 24);
// One page is the only thing held in memory. 5k rows of the 33-column funnel
// table is ~6 MB of API JSON, so the pull itself stays flat however long the
// history. The heap is capped in package.json's start script (V8 otherwise
// lets garbage pile up to whatever the box allows): 768 MB on the 2 GB
// instance, which leaves the ETL's pandas steps their share (README, "Memory").
const PAGE_ROWS = 5000;

// Table/dataset names are interpolated into SQL (BigQuery has no bind syntax
// for identifiers), so they are whitelisted rather than trusted.
const IDENT = /^[A-Za-z0-9_]+$/;
const PROJECT_RE = /^[A-Za-z0-9][A-Za-z0-9-]{4,29}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function configured() {
  if (process.env.BIGQUERY === "off") return null;
  const sa = serviceAccount("BIGQUERY_SERVICE_ACCOUNT_JSON", "GOOGLE_SERVICE_ACCOUNT_JSON");
  if (!sa) return null;
  if (!PROJECT_RE.test(PROJECT)) throw new Error(`BQ_PROJECT "${PROJECT}" is not a valid project id`);
  for (const [name, v] of [["BQ_DATASET", DATASET], ["BQ_FUNNEL_TABLE", FUNNEL_TABLE], ["BQ_SPEND_TABLE", SPEND_TABLE],
                           ["BQ_EVENTS_TABLE", EVENTS_TABLE], ["BQ_ORDERS_TABLE", ORDERS_TABLE], ["BQ_COLLECTORS_TABLE", COLLECTORS_TABLE],
                           ["BQ_TL_TABLE", TL_TABLE]]) {
    if (!IDENT.test(v)) throw new Error(`${name} "${v}" must be letters, digits and underscores`);
  }
  if (!DATE_RE.test(SINCE)) throw new Error(`BQ_SINCE "${SINCE}" must be YYYY-MM-DD`);
  if (!DATE_RE.test(EVENTS_SINCE)) throw new Error(`BQ_EVENTS_SINCE "${EVENTS_SINCE}" must be YYYY-MM-DD`);
  if (!DATE_RE.test(TL_SINCE)) throw new Error(`BQ_TL_SINCE "${TL_SINCE}" must be YYYY-MM-DD`);
  return sa;
}

// ---------------------------------------------------------------- personal data

/* Customer email addresses live in some BigQuery tables (the LE Funnel Report).
 * They must never leave BigQuery: not onto Render's disk, not into a Claude
 * session's terminal, not into a snapshot. Two rules enforce that here:
 *
 *  1. Every result that passes through query() is checked. A column whose name
 *     looks like an email field, or a cell whose value looks like an address,
 *     aborts the query with PiiDetected before anything is written or handed
 *     on. There is no override flag on purpose.
 *  2. Per-person analysis (repeat buyers, sends per contact) uses a keyed hash
 *     computed inside BigQuery - contactKeySql(column) - with PII_HASH_SALT held
 *     in the environment and never in the repo. The key is stable for joins
 *     and useless outside this system.
 *
 * The stronger control sits with the data team: an authorized view that
 * exposes the hashed key instead of the address, so the service account can
 * never read an email at all. Until that exists, these two rules are the
 * fence. */
const PII_COLUMN = /(^|_|\b)(e-?mail|email_?address|customer_?email|user_?email)(\b|_|$)/i;
const PII_VALUE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
class PiiDetected extends Error {}

function piiCheckHeader(header) {
  const hit = header.find((h) => PII_COLUMN.test(String(h)));
  if (hit) {
    throw new PiiDetected(`column "${hit}" looks like an email address field - select an explicit column list ` +
      "that leaves it out, or replace it with contactKeySql() in the query");
  }
}
function piiCheckRows(rows) {
  // a bounded look at each page: every string cell of the first rows, then the
  // first cell of the rest - enough to catch a column of addresses, cheap enough
  // to run on every page
  for (let i = 0; i < rows.length; i++) {
    const cells = i < 20 ? rows[i] : rows[i].slice(0, 1);
    for (const c of cells) {
      if (typeof c === "string" && c.length < 200 && c.includes("@") && PII_VALUE.test(c.trim())) {
        throw new PiiDetected("a result cell looks like an email address - nothing was written; " +
          "restrict the select list or hash the column in BigQuery with contactKeySql()");
      }
    }
  }
}

/* SQL for a stable, keyed, one-way contact key. Pass the salt as the @salt
 * query parameter (contactKeyParams()) so it never appears in the SQL text. */
function contactKeySql(column) {
  if (!process.env.PII_HASH_SALT) throw new Error("PII_HASH_SALT is not set - per-contact keys need it");
  return `TO_HEX(SHA256(CONCAT(@salt, LOWER(TRIM(${column})))))`;
}
const contactKeyParams = () => ({ salt: { type: "STRING", value: process.env.PII_HASH_SALT } });

// ---------------------------------------------------------------- what the account can see (names only)

/* Every dataset, table and view the service account can list in the project,
 * with column names and types, from the REST metadata endpoints: no query
 * runs, no row is read, nothing is billed. Column names are matched against
 * the address pattern and FLAGGED, never selected, and a view's SQL is left
 * out (free text). The first place to look when the account is granted a
 * new table: `node server/bigquery.js --schema` prints it, GET
 * /api/bigquery/schema serves it. The product, order, draft and draw flags
 * are there to answer "does anything here carry the product of a sale". */
const PRODUCT_COLUMN = /product|sku|variant|artwork|edition|item_|_item|line_item|title/i;
const ORDER_COLUMN = /order|invoice|checkout|fulfil|refund|cancel|payment|paid/i;
const DRAFT_COLUMN = /draft/i;
const DRAW_COLUMN = /draw|entry|entrant|winner|allocat/i;
const MAX_TABLES = 600;

async function schema(token) {
  const base = `https://bigquery.googleapis.com/bigquery/v2/projects/${PROJECT}`;
  const get = async (url) => {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`BigQuery ${res.status}: ${(json.error && json.error.message) || "?"}`);
    return json;
  };
  const list = async (url, key) => {
    const out = [];
    let pageToken = null;
    do {
      const page = await get(url + (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""));
      out.push(...(page[key] || []));
      pageToken = page.nextPageToken || null;
    } while (pageToken);
    return out;
  };
  const datasets = await list(`${base}/datasets?all=true&maxResults=200`, "datasets");
  const out = { project: PROJECT, at: new Date().toISOString(), datasets: [], tables: 0, truncated: false };
  for (const d of datasets) {
    const id = d.datasetReference.datasetId;
    const ds = { id, tables: [] };
    out.datasets.push(ds);
    let tables;
    try { tables = await list(`${base}/datasets/${encodeURIComponent(id)}/tables?maxResults=500`, "tables"); }
    catch (e) { ds.error = String(e.message || e).replace(/\s+/g, " ").slice(0, 160); continue; }
    for (const t of tables) {
      if (out.tables >= MAX_TABLES) { out.truncated = true; break; }
      out.tables += 1;
      const tid = t.tableReference.tableId;
      let meta;
      try { meta = await get(`${base}/datasets/${encodeURIComponent(id)}/tables/${encodeURIComponent(tid)}`); }
      catch (e) { ds.tables.push({ id: tid, type: t.type, error: String(e.message || e).replace(/\s+/g, " ").slice(0, 160) }); continue; }
      const columns = ((meta.schema && meta.schema.fields) || []).map((f) => ({ name: f.name, type: f.type + (f.mode === "REPEATED" ? "[]" : "") }));
      const names = columns.map((c) => c.name);
      ds.tables.push({
        id: tid, type: meta.type || t.type,
        rows: meta.numRows !== undefined ? Number(meta.numRows) : null,
        modified: meta.lastModifiedTime ? new Date(Number(meta.lastModifiedTime)).toISOString().slice(0, 10) : null,
        columns,
        address: names.filter((n) => PII_COLUMN.test(n)),
        product: names.filter((n) => PRODUCT_COLUMN.test(n)),
        order: names.filter((n) => ORDER_COLUMN.test(n)),
        draft: names.filter((n) => DRAFT_COLUMN.test(n)),
        draw: names.filter((n) => DRAW_COLUMN.test(n)),
      });
    }
  }
  return out;
}

async function listSchema() {
  const sa = configured();
  if (!sa) return null;
  const token = await accessToken(sa, "bigquery");
  return schema(token);
}

/* One table's columns, asked for by name. The listing above walks the
 * datasets the account can list, and an account granted tables one by one
 * (as the dashboard's is) can list none of them: it is shown only the hidden
 * datasets of its own query results. A table it has been granted answers by
 * name all the same, which is what the connector (server/mcp) reads. A name
 * without a dataset is taken to be in BQ_DATASET. Names and types only. */
const KNOWN_TABLES = [...new Set([EVENTS_TABLE, TL_TABLE, ORDERS_TABLE, COLLECTORS_TABLE, FUNNEL_TABLE, SPEND_TABLE, SPEND_TABLE_CAMPAIGN])];
async function tableInfo(token, name) {
  const parts = String(name || "").replace(/`/g, "").trim().split(".").filter(Boolean).slice(-2);
  const [dataset, id] = parts.length === 2 ? parts : [DATASET, parts[0] || ""];
  if (!IDENT.test(dataset) || !IDENT.test(id)) throw new Error(`"${String(name).slice(0, 80)}" is not a table name`);
  const res = await fetch(`https://bigquery.googleapis.com/bigquery/v2/projects/${PROJECT}/datasets/${dataset}/tables/${id}`,
    { headers: { Authorization: `Bearer ${token}` } });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 403 || res.status === 404) throw new Error(`No table ${dataset}.${id} that this service account can read`);
    throw new Error(`BigQuery ${res.status}: ${(json.error && json.error.message) || "?"}`);
  }
  const columns = ((json.schema && json.schema.fields) || []).map((f) => ({ name: f.name, type: f.type + (f.mode === "REPEATED" ? "[]" : "") }));
  return {
    project: PROJECT, dataset, id, type: json.type || "TABLE",
    rows: json.numRows !== undefined ? Number(json.numRows) : null,
    modified: json.lastModifiedTime ? new Date(Number(json.lastModifiedTime)).toISOString().slice(0, 10) : null,
    partitioned: !!(json.timePartitioning || json.rangePartitioning),
    columns,
    address: columns.map((c) => c.name).filter((n) => PII_COLUMN.test(n)),
  };
}

/* The listing as text, for the terminal and for pasting into a chat: one
 * line per table with its column names, then the tables worth a look. */
function schemaText(doc) {
  const lines = [`${doc.project} - what the service account can see (${doc.at.slice(0, 16)}, ${doc.tables} tables${doc.truncated ? ", truncated" : ""})`];
  const fmtRows = (n) => (n === null || n === undefined ? "" : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M rows` : n >= 1e3 ? `${(n / 1e3).toFixed(0)}k rows` : `${n} rows`);
  for (const ds of doc.datasets) {
    lines.push("", `${ds.id}${ds.error ? `  (${ds.error})` : ""}`);
    for (const t of ds.tables) {
      if (t.error) { lines.push(`  ${t.id}  (${t.error})`); continue; }
      const tags = [t.type, fmtRows(t.rows), t.modified].filter(Boolean).join(", ");
      lines.push(`  ${t.id}  [${tags}]`);
      lines.push(`    ${t.columns.map((c) => c.name).join(", ")}`);
      const flags = [];
      if (t.address.length) flags.push(`address column, never select: ${t.address.join(", ")}`);
      if (t.product.length) flags.push(`product: ${t.product.join(", ")}`);
      if (t.draft.length) flags.push(`draft: ${t.draft.join(", ")}`);
      if (flags.length) lines.push(`    ! ${flags.join(" | ")}`);
    }
  }
  const worth = [];
  for (const ds of doc.datasets) for (const t of ds.tables) {
    if (t.error) continue;
    if (t.product.length && (t.order.length || t.draw.length)) worth.push(`${ds.id}.${t.id} (product + ${t.order.length ? "order" : "draw"} columns)`);
    else if (t.draft.length) worth.push(`${ds.id}.${t.id} (draft columns)`);
  }
  lines.push("", worth.length ? `Worth a look for sales and drafts by product:\n  ${worth.join("\n  ")}` : "No table carries both a product column and an order or draw column.");
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------- query

/* Runs one query, streaming the result: onHeader(columnNames) once, then
 * onRows(rows) per page, where each row is an array of strings ("" for NULL -
 * values arrive as strings whatever the column type; the converters and pandas
 * both cope). Resolves to { header, rows: count, total, truncated, bytes, cached }.
 *
 * jobs.query returns the first page inline and the rest through
 * getQueryResults. Nothing accumulates: each page is handed on and dropped.
 *
 * Three limits, all off unless asked for (the feeds ask for none; the
 * connector's SQL tool, server/mcp, asks for all three): maxRows stops the
 * paging once that many rows are handed on (truncated says so, total is the
 * whole result's count), maxBytesBilled makes BigQuery refuse a query that
 * would scan more, and maxWaitMs is how long to wait for the job before
 * giving up (ten minutes otherwise). */
async function query(token, sql, params = {}, { pageRows = PAGE_ROWS, onHeader, onRows, maxRows, maxBytesBilled, maxWaitMs } = {}) {
  const rowCap = Number.isFinite(maxRows) && maxRows > 0 ? Math.floor(maxRows) : Infinity;
  const waitCap = Number.isFinite(maxWaitMs) && maxWaitMs > 0 ? maxWaitMs : 10 * 60_000;
  if (rowCap < pageRows) pageRows = rowCap;
  const queryParameters = Object.entries(params).map(([name, p]) => ({
    name, parameterType: { type: p.type }, parameterValue: { value: p.value },
  }));
  const base = `https://bigquery.googleapis.com/bigquery/v2/projects/${PROJECT}`;
  const post = async (url, body) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = (json.error && json.error.message) || `HTTP ${res.status}`;
      let hint = "";
      if (res.status === 403) {
        hint = " - the service account needs BigQuery Data Viewer on the dataset " +
          "and BigQuery Job User on the project";
      }
      if (res.status === 404) hint = ` - is BQ_PROJECT "${PROJECT}" right?`;
      throw new Error(`BigQuery ${res.status}: ${msg}${hint}`);
    }
    return json;
  };

  let body = await post(`${base}/queries`, {
    query: sql,
    useLegacySql: false,
    useQueryCache: true,     // a repeat of an unchanged query is free
    timeoutMs: Math.min(120000, waitCap),
    maxResults: pageRows,
    parameterMode: "NAMED",
    queryParameters,
    ...(Number.isFinite(maxBytesBilled) && maxBytesBilled > 0 ? { maximumBytesBilled: String(Math.floor(maxBytesBilled)) } : {}),
    ...(LOCATION ? { location: LOCATION } : {}),
  });

  const job = body.jobReference || {};
  const bytes = Number(body.totalBytesProcessed || 0);
  const cached = !!body.cacheHit;

  const results = `${base}/queries/${job.jobId}?` +
    (job.location ? `location=${encodeURIComponent(job.location)}&` : "");
  const get = async (qs) => {
    const res = await fetch(results + qs, { headers: { Authorization: `Bearer ${token}` } });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`BigQuery ${res.status}: ${(json.error && json.error.message) || "?"}`);
    return json;
  };
  // a query that outran timeoutMs comes back incomplete - poll the job
  let waited = Math.min(120000, waitCap);
  while (!body.jobComplete) {
    if (waited >= waitCap) throw new Error(`BigQuery job did not finish within ${waitCap >= 120000 ? Math.round(waitCap / 60000) + " minutes" : Math.round(waitCap / 1000) + " seconds"}`);
    const step = Math.min(60_000, waitCap - waited);
    body = await get(`maxResults=${pageRows}&timeoutMs=${step}`);
    waited += step;
  }

  const header = (body.schema && body.schema.fields ? body.schema.fields : []).map((f) => f.name);
  const total = Number(body.totalRows || 0);
  piiCheckHeader(header);
  // the names, then the fields as BigQuery types them, for a caller that reads the cells as more than strings
  if (onHeader) onHeader(header, (body.schema && body.schema.fields) || []);

  let count = 0;
  const take = (b) => {
    let rows = (b.rows || []).map((r) => (r.f || []).map((c) => (c.v === null || c.v === undefined ? "" : c.v)));
    if (count + rows.length > rowCap) rows = rows.slice(0, rowCap - count);
    piiCheckRows(rows);
    count += rows.length;
    if (onRows && rows.length) onRows(rows);
  };
  take(body);
  let pageToken = body.pageToken;
  body = null;   // the first page is done with - let it go before fetching the next
  while (pageToken && count < rowCap) {
    const page = await get(`maxResults=${Math.min(pageRows, rowCap - count)}&pageToken=${encodeURIComponent(pageToken)}`);
    take(page);
    pageToken = page.pageToken;
  }
  const truncated = count < total && count >= rowCap;
  if (count < total && !truncated) {
    throw new Error(`BigQuery paging stopped early: ${count} of ${total} rows`);
  }
  return { header, rows: count, total, truncated, bytes, cached };
}

const funnelSql = () =>
  `SELECT * FROM \`${PROJECT}.${DATASET}.${FUNNEL_TABLE}\`\n` +
  "WHERE event_date >= @since\nORDER BY event_date";
// the release names upstream in the rows older than the overlap (event_date
// before @before): what the rows an incremental pull keeps must still agree
// with (renamedOutsideOverlap)
const funnelNamesSql = () =>
  `SELECT DISTINCT simple_release_name FROM \`${PROJECT}.${DATASET}.${FUNNEL_TABLE}\`\n` +
  "WHERE event_date >= @since AND event_date < @before AND simple_release_name IS NOT NULL";
// The ad-level table summed to campaign x ad set x day: the ads under an ad
// set are not read apart, and reach summed over ads overstates the ad set's
// own (nothing on the page reads reach). The campaign-level table, if
// BQ_SPEND_TABLE names it, is read whole as before (its ad set blank).
const spendSql = () => SPEND_TABLE === SPEND_TABLE_CAMPAIGN
  ? `SELECT * FROM \`${PROJECT}.${DATASET}.${SPEND_TABLE}\`\n` +
    "WHERE spend_date >= @since\nORDER BY campaign_name, spend_date"
  : "SELECT campaign_name, spend_date, SUM(impressions) AS impressions, SUM(reachs) AS reachs,\n" +
    "  SUM(link_clicks) AS link_clicks, ROUND(SUM(spend), 2) AS spend, IFNULL(adset_name, '') AS adset_name\n" +
    `FROM \`${PROJECT}.${DATASET}.${SPEND_TABLE}\`\n` +
    "WHERE spend_date >= @since\nGROUP BY campaign_name, spend_date, adset_name\nORDER BY campaign_name, spend_date, adset_name";

// ---------------------------------------------------------------- orders and drafts by product

/* Order_Line_Concept is one row per Shopify order line and carries the
 * customer's email on every row. Nothing here reads it: both queries return
 * aggregates per release and product, and the join that names the product a
 * draw sold runs inside BigQuery on the pseudonymous account id, so the rows
 * that travel are release, product, draw and counts (docs/DATA_MODEL.md 2.4).
 *   orders_by_product.csv  per release x product (one name per Shopify
 *                          product, and one product per work: product_names
 *                          in orderLinesCtes): units paid
 *                          (orders, not cancelled, not refunded), refunded,
 *                          awaiting payment (draft orders an advisor raised
 *                          that have no order yet - the PREORDER route is the
 *                          advisor's pre-sale during a campaign - and orders
 *                          still pending), the collectors those are out to
 *                          who have not paid for anything on the release (an
 *                          advisor offers several colours to one collector;
 *                          for information), the drafts a person raised for
 *                          a collector with a live entry on the release (an
 *                          early claim, a winner's invoice: already on the
 *                          card as the entry), the app's own pre-authorisation
 *                          drafts (one per live entry, whatever the SKU -
 *                          counted apart, because the card already counts
 *                          those as entries), the paid units from drafts and
 *                          through the private room, the list price, first
 *                          and last order day (any order line: the feed's
 *                          freshness, not a sale), last draft day; and the framing
 *                          (docs/DATA_MODEL.md 6.4): the paid prints a frame
 *                          was on offer for and the frames bought with them,
 *                          each frame going to the work its SKU names, and
 *                          the same for the app's entry drafts. An order
 *                          tagged upsell_order_merged (an upsell folded
 *                          into the order it followed, its lines now there
 *                          too) is left out of everything
 *   draw_products.csv      per draw: the product it is for, by the same
 *                          names - the one its winners paid for and its
 *                          entrants hold pre-authorisation drafts on, a
 *                          release's draws paired together so each has its
 *                          own work (server/drawPairs.js) - and the people
 *                          and share that reading took
 * Both take @since (BQ_SINCE): a release launched, ordered or drafted since
 * that day is in; the draw map reads events from that day. */
const ORDERS_HEADER = ["release", "campaign_code", "product_title", "product_ids", "skus", "units_paid", "units_refunded",
  "units_draft_pending", "draft_customers", "units_entrant_drafts", "units_entry_drafts", "units_winner_drafts", "units_winner_drafts_lapsed", "units_from_drafts", "units_private_room", "list_price_eur", "first_order", "last_order", "last_draft", "frame_price_eur",
  "prints_offered_paid", "frames_paid", "prints_offered_entry_drafts", "frames_entry_drafts",
  "prints_offered_awaiting", "frames_awaiting"];
const DRAW_PRODUCTS_HEADER = ["release", "draw_id", "product_title", "orders", "share"];
const DRAW_CLAIMS_HEADER = ["release", "draw_id", "product_title", "claims", "units"];

// The order lines, typed: every rule the orders feed counts a unit by (paid
// or refunded, a draft and whose, the frames a print took) and the name each
// product goes by, as one CTE chain ending in `typed`. ordersSql and
// unitsPaidSql both read it, so the units a page counts by day and channel
// can never be counted differently from the units the sell-through reads by
// product, and drawProductsSql names a draw's product the same way.
const orderLinesCtes = () =>
  "lines AS (\n" +
  "  SELECT simple_release_name AS release, release_name, product_title, shopify_product_id, sku, quantity, customer_id, order_lineitem_id,\n" +
  "    order_source_type, cancelled_order, order_financial_status, order_originated_from_drafts, is_private_room, shopify_order_id AS order_id,\n" +
  // when the line was made and the launch it belongs to, for the hour-by-hour
  // reading of a timed launch's window (tlUnitsSql)
  "    shopify_order_created_at AS created_at, shopify_draft_order_created_at AS draft_created_at, launch_date, launch_type,\n" +
  // the work a SKU names: its first two segments (WARHO-BRIW1 for the
  // White Portrait print WARHO-BRIW1-PE-DRAW and its frame
  // WARHO-BRIW1-FR-REDRAMINW alike), null for a SKU of another shape
  "    REGEXP_EXTRACT(UPPER(COALESCE(sku, '')), r'^([^-]+-[^-]+)-') AS work_code,\n" +
  // a frame was on offer for the print: the line's framing_offered says so
  // ("Optional framing on order", "Frame included"; "No framing" and blank
  // are the prints that could not be framed, the Lifesize Brillo Box)
  "    framing_offered IN ('Optional framing on order', 'Frame included') AS offered,\n" +
  "    shopify_product_variant_price, shopify_order_created_date_CET AS order_date, DATE(shopify_draft_order_created_at) AS draft_date,\n" +
  "    TIMESTAMP_DIFF(CURRENT_TIMESTAMP(), shopify_draft_order_created_at, HOUR) AS draft_age_hours,\n" +
  "    COALESCE(shopify_order_facilitator, '') AS facilitator,\n" +
  "    REGEXP_CONTAINS(UPPER(COALESCE(sku, '')), r'-DRAW$') AS draw_sku,\n" +
  // where the order ships, else where it is billed: the country alone, for
  // the orders-by-country count (unitsByCountrySql); never a street or a city
  "    COALESCE(NULLIF(TRIM(shopify_order_shipping_address_country), ''), NULLIF(TRIM(shopify_order_billing_address_country), '')) AS country,\n" +
  // refund_id is carried on every line of an order that has a refund, so it
  // cannot say which line came back: a partly refunded order (nearly always
  // a frame or the shipping refunded, the piece kept) stays paid, and only an
  // order refunded in full is a refund
  "    order_source_type = 'Order' AND cancelled_order = 0 AND COALESCE(order_financial_status, '') NOT IN ('refunded', 'pending') AS paid,\n" +
  "    order_source_type = 'Order' AND cancelled_order = 0 AND COALESCE(order_financial_status, '') = 'refunded' AS refunded\n" +
  `  FROM \`${PROJECT}.${DATASET}.${ORDERS_TABLE}\`\n` +
  "  WHERE is_test_order = 0 AND shopify_product_type = 'Product'\n" +
  "    AND simple_release_name IS NOT NULL AND simple_release_name != '' AND product_title IS NOT NULL AND product_title != ''\n" +
  "    AND (DATE(launch_date) >= @since OR shopify_order_created_date_CET >= @since OR DATE(shopify_draft_order_created_at) >= @since)\n" +
  // an upsell bought after the order is merged into it, and the upsell's
  // own order stays in the table tagged upsell_order_merged: its lines
  // exist twice, so that order is left out, as the data team's own
  // Metabase questions leave it out
  "    AND NOT REGEXP_CONTAINS(COALESCE(shopify_order_tags, ''), r'upsell_order_merged')\n" +
  // the table holds some order lines twice (a copy of the same line id, or
  // one row per refund on the order): one row per line id, or every unit of
  // those lines is counted twice
  "  QUALIFY order_lineitem_id IS NULL OR ROW_NUMBER() OVER (PARTITION BY order_source_type, order_lineitem_id ORDER BY refund_processed_at DESC) = 1),\n" +
  // one name per product (docs/DATA_MODEL.md 2.4). A line carries the title
  // its product had when the line was made, so a work renamed in Shopify
  // part way through its sale, if only in its capitals ('Something
  // forbidden (Blue)', then 'Something Forbidden (Blue)'), read as two
  // products: each Shopify product is named by the title on its latest
  // line. Two Shopify products under one title stay one product (a
  // private-room variant at another price) unless their SKUs name different
  // works (Urs Fischer's two Problem Paintings, FISCH-PROB1 and FISCH-PROB2):
  // then each is named with its work as well, 'Problem Painting
  // (FISCH-PROB2)', so no title adds two works' sales against one edition.
  // Every query names products through `typed` or this, so the three files
  // join on one name
  "product_titles AS (\n" +
  "  SELECT release, shopify_product_id,\n" +
  "    ARRAY_AGG(product_title ORDER BY COALESCE(order_date, draft_date) DESC, product_title LIMIT 1)[OFFSET(0)] AS title,\n" +
  "    MIN(work_code) AS work_code\n" +
  "  FROM lines WHERE shopify_product_id IS NOT NULL GROUP BY 1, 2),\n" +
  "product_names AS (\n" +
  "  SELECT release, shopify_product_id,\n" +
  "    IF(work_code IS NOT NULL AND MIN(work_code) OVER (PARTITION BY release, title) != MAX(work_code) OVER (PARTITION BY release, title),\n" +
  "      CONCAT(title, ' (', work_code, ')'), title) AS product_title\n" +
  "  FROM product_titles),\n" +
  // a frame is a line of its own (shopify_product_type = 'Frame') with no
  // release on it, so it is joined to the prints through the order, on an
  // order or a draft alike; one row per line id, as for the prints, and the
  // same upsell orders left out
  "frame_lines AS (\n" +
  "  SELECT order_source_type, shopify_order_id AS order_id, quantity,\n" +
  "    REGEXP_EXTRACT(UPPER(COALESCE(sku, '')), r'^([^-]+-[^-]+)-') AS work_code,\n" +
  // the frame's price and whether it was paid for, for the work's frame price below
  "    CAST(shopify_product_variant_price AS FLOAT64) AS price,\n" +
  "    order_source_type = 'Order' AND cancelled_order = 0 AND COALESCE(order_financial_status, '') NOT IN ('refunded', 'pending') AS paid\n" +
  `  FROM \`${PROJECT}.${DATASET}.${ORDERS_TABLE}\`\n` +
  "  WHERE is_test_order = 0 AND shopify_product_type = 'Frame' AND shopify_order_id IS NOT NULL\n" +
  "    AND (shopify_order_created_date_CET >= @since OR DATE(shopify_draft_order_created_at) >= @since)\n" +
  "    AND NOT REGEXP_CONTAINS(COALESCE(shopify_order_tags, ''), r'upsell_order_merged')\n" +
  "  QUALIFY order_lineitem_id IS NULL OR ROW_NUMBER() OVER (PARTITION BY order_source_type, order_lineitem_id ORDER BY refund_processed_at DESC) = 1),\n" +
  // the frames an order holds go to its prints a frame was on offer for, a
  // frame per print at most. A frame whose SKU names a work on the order
  // (WARHO-BRIW1-FR-... on an order with a WARHO-BRIW1-PE-... print) goes to
  // that work's prints; the rest are shared pro rata across all the order's
  // prints, which is exact whenever the order held one print. The release's
  // total is exact either way; a product's is exact wherever the frame names
  // its work, which the frame SKUs do
  "order_prints AS (SELECT order_source_type, order_id, SUM(IF(offered, quantity, 0)) AS offered_units FROM lines GROUP BY 1, 2),\n" +
  "code_prints AS (SELECT order_source_type, order_id, work_code, SUM(IF(offered, quantity, 0)) AS offered_units FROM lines WHERE work_code IS NOT NULL GROUP BY 1, 2, 3),\n" +
  "frames_named AS (\n" +
  "  SELECT f.order_source_type, f.order_id, f.work_code, SUM(f.quantity) AS frame_units\n" +
  "  FROM frame_lines f JOIN code_prints c ON c.order_source_type = f.order_source_type AND c.order_id = f.order_id AND c.work_code = f.work_code AND c.offered_units > 0\n" +
  "  GROUP BY 1, 2, 3),\n" +
  "frames_pool AS (\n" +
  "  SELECT f.order_source_type, f.order_id, SUM(f.quantity) AS frame_units\n" +
  "  FROM frame_lines f LEFT JOIN code_prints c ON c.order_source_type = f.order_source_type AND c.order_id = f.order_id AND c.work_code = f.work_code AND c.offered_units > 0\n" +
  "  WHERE c.order_id IS NULL GROUP BY 1, 2),\n" +
  // a work's frame price: the median paid price of the frames whose SKU names
  // it (DATA_MODEL 6.4; the assumed take-up reads it against the print's
  // price, etl/build.py framing_default), in the shop's euros like the prints
  "frame_prices AS (\n" +
  "  SELECT work_code, APPROX_QUANTILES(price, 2)[OFFSET(1)] AS frame_price\n" +
  "  FROM frame_lines WHERE paid AND price > 0 AND work_code IS NOT NULL GROUP BY 1),\n" +
  // the app that pre-authorises a draw entry writes its drafts under one
  // facilitator account: any account whose drafts are nearly all on the DRAW
  // SKU is the app, and every draft it writes (some land on the base SKU) is
  // an entry, not an advisor's draft
  "app_facilitators AS (\n" +
  "  SELECT facilitator FROM lines WHERE order_source_type = 'Draft' AND facilitator != ''\n" +
  "  GROUP BY facilitator HAVING COUNT(*) >= 100 AND COUNTIF(draw_sku) >= 0.9 * COUNT(*)),\n" +
  // a collector still in a draw (eligible, not won, not bought) is on the
  // card as that entry, so a draft an advisor raises for them - an early
  // claim - is the same unit and is counted apart. A winner who has not paid
  // is not counted as an entry at all: the draft an advisor has out for them
  // is their claim and counts as a draft, and without one they are nowhere
  // until they pay. Both sets are joined through the collector table's two
  // id columns.
  "entries AS (\n" +
  "  SELECT e.simple_release_name AS release, c.shopify_customer_id AS customer_id, e.bought, e.eligible, e.won\n" +
  "  FROM (SELECT simple_release_name, aa_account_id, draw_id, MAX(IF(draw_with_purchase = 1, 1, 0)) AS bought,\n" +
  "               MAX(IF(draw_entry_eligible, 1, 0)) AS eligible, MAX(IF(winner, 1, 0)) AS won\n" +
  `        FROM \`${PROJECT}.${DATASET}.${EVENTS_TABLE}\`\n` +
  "        WHERE event_name = 'draw entry intent' AND aa_account_id IS NOT NULL AND draw_id IS NOT NULL AND event_date >= @since\n" +
  "        GROUP BY 1, 2, 3) e\n" +
  `  JOIN \`${PROJECT}.${DATASET}.${COLLECTORS_TABLE}\` c ON c.aa_account_id = e.aa_account_id AND c.shopify_customer_id IS NOT NULL),\n` +
  "open_entrants AS (SELECT DISTINCT release, customer_id FROM entries WHERE bought = 0 AND eligible = 1 AND won = 0),\n" +
  "unpaid_winners AS (SELECT DISTINCT release, customer_id FROM entries WHERE bought = 0 AND won = 1),\n" +
  // the app's pre-authorisation is any draft its facilitator account wrote,
  // and before that account existed (September 2025) a draft with no
  // facilitator on the DRAW SKU; everything else a person raised
  "typed AS (\n" +
  "  SELECT l.* EXCEPT (product_title), COALESCE(pn.product_title, l.product_title) AS product_title,\n" +
  "    l.order_source_type = 'Draft' AND l.cancelled_order = 0 AND (a.facilitator IS NOT NULL OR (l.facilitator = '' AND l.draw_sku)) AS entry_draft,\n" +
  // a winner's draft (the order an advisor sends after a failed payment)
  // counts as a draft for 72 hours; unpaid after that it lapses and is out
  "    l.order_source_type = 'Draft' AND l.cancelled_order = 0 AND NOT (a.facilitator IS NOT NULL OR (l.facilitator = '' AND l.draw_sku)) AND uw.customer_id IS NOT NULL\n" +
  "      AND NOT (l.draft_age_hours IS NOT NULL AND l.draft_age_hours >= 72) AS winner_draft,\n" +
  "    l.order_source_type = 'Draft' AND l.cancelled_order = 0 AND NOT (a.facilitator IS NOT NULL OR (l.facilitator = '' AND l.draw_sku)) AND uw.customer_id IS NOT NULL\n" +
  "      AND (l.draft_age_hours IS NOT NULL AND l.draft_age_hours >= 72) AS winner_draft_lapsed,\n" +
  "    l.order_source_type = 'Draft' AND l.cancelled_order = 0 AND NOT (a.facilitator IS NOT NULL OR (l.facilitator = '' AND l.draw_sku)) AND uw.customer_id IS NULL AND oe.customer_id IS NOT NULL AS entrant_draft,\n" +
  "    l.cancelled_order = 0 AND ((l.order_source_type = 'Draft' AND NOT (a.facilitator IS NOT NULL OR (l.facilitator = '' AND l.draw_sku))\n" +
  "        AND ((uw.customer_id IS NOT NULL AND NOT (l.draft_age_hours IS NOT NULL AND l.draft_age_hours >= 72)) OR (uw.customer_id IS NULL AND oe.customer_id IS NULL)))\n" +
  "      OR (l.order_source_type = 'Order' AND l.order_financial_status = 'pending')) AS awaiting,\n" +
  // the frames that name this line's work, then a share of the order's
  // unnamed frames, and never more than a frame per print
  "    LEAST(l.quantity,\n" +
  "      IF(l.offered AND cp.offered_units > 0, l.quantity / cp.offered_units * LEAST(COALESCE(fn.frame_units, 0), cp.offered_units), 0)\n" +
  "      + IF(l.offered AND op.offered_units > 0, l.quantity / op.offered_units * LEAST(COALESCE(fp.frame_units, 0), op.offered_units), 0)) AS frames_line\n" +
  "  FROM lines l LEFT JOIN app_facilitators a ON a.facilitator = l.facilitator\n" +
  "  LEFT JOIN product_names pn ON pn.release = l.release AND pn.shopify_product_id = l.shopify_product_id\n" +
  "  LEFT JOIN order_prints op ON op.order_source_type = l.order_source_type AND op.order_id = l.order_id\n" +
  "  LEFT JOIN code_prints cp ON cp.order_source_type = l.order_source_type AND cp.order_id = l.order_id AND cp.work_code = l.work_code\n" +
  "  LEFT JOIN frames_named fn ON fn.order_source_type = l.order_source_type AND fn.order_id = l.order_id AND fn.work_code = l.work_code\n" +
  "  LEFT JOIN frames_pool fp ON fp.order_source_type = l.order_source_type AND fp.order_id = l.order_id\n" +
  "  LEFT JOIN open_entrants oe ON oe.release = l.release AND oe.customer_id = l.customer_id\n" +
  "  LEFT JOIN unpaid_winners uw ON uw.release = l.release AND uw.customer_id = l.customer_id)";

const ordersSql = () =>
  "WITH " + orderLinesCtes() + ",\n" +
  "paid_customers AS (SELECT DISTINCT release, customer_id FROM typed WHERE paid AND customer_id IS NOT NULL)\n" +
  "SELECT l.release, ANY_VALUE(l.release_name) AS campaign_code, l.product_title,\n" +
  "  STRING_AGG(DISTINCT CAST(l.shopify_product_id AS STRING), '|') AS product_ids,\n" +
  "  STRING_AGG(DISTINCT l.sku, '|') AS skus,\n" +
  "  SUM(IF(l.paid, l.quantity, 0)) AS units_paid,\n" +
  "  SUM(IF(l.refunded, l.quantity, 0)) AS units_refunded,\n" +
  "  SUM(IF(l.awaiting, l.quantity, 0)) AS units_draft_pending,\n" +
  "  COUNT(DISTINCT IF(l.awaiting AND p.customer_id IS NULL, COALESCE(CAST(l.customer_id AS STRING), CONCAT('line', CAST(l.order_lineitem_id AS STRING))), NULL)) AS draft_customers,\n" +
  "  SUM(IF(l.entrant_draft, l.quantity, 0)) AS units_entrant_drafts,\n" +
  "  SUM(IF(l.entry_draft, l.quantity, 0)) AS units_entry_drafts,\n" +
  "  SUM(IF(l.winner_draft, l.quantity, 0)) AS units_winner_drafts,\n" +
  "  SUM(IF(l.winner_draft_lapsed, l.quantity, 0)) AS units_winner_drafts_lapsed,\n" +
  // the paid units that came from a draft or through the private room: a
  // part of units_paid, as units_paid.csv counts them, never a refunded or
  // pending order's lines
  "  SUM(IF(l.paid AND l.order_originated_from_drafts = 1, l.quantity, 0)) AS units_from_drafts,\n" +
  "  SUM(IF(l.paid AND l.is_private_room = 1, l.quantity, 0)) AS units_private_room,\n" +
  "  APPROX_QUANTILES(IF(l.shopify_product_variant_price > 0, CAST(l.shopify_product_variant_price AS FLOAT64), NULL), 2)[OFFSET(1)] AS list_price_eur,\n" +
  // the first and last day of any order line, cancelled and refunded too:
  // how far the feed runs (ordersAsOf), not when anything sold
  "  MIN(IF(l.order_source_type = 'Order', l.order_date, NULL)) AS first_order,\n" +
  "  MAX(IF(l.order_source_type = 'Order', l.order_date, NULL)) AS last_order,\n" +
  "  MAX(l.draft_date) AS last_draft,\n" +
  // the work's frame price (frame_prices), the same on every line of the work
  "  ANY_VALUE(fz.frame_price) AS frame_price_eur,\n" +
  // framing (docs/DATA_MODEL.md 6.4): the paid prints a frame was on offer
  // for and the frames bought with them; the same on the app's entry drafts,
  // and on the orders awaiting payment (the drafts the sell-through counts)
  "  SUM(IF(l.paid AND l.offered, l.quantity, 0)) AS prints_offered_paid,\n" +
  "  ROUND(SUM(IF(l.paid, l.frames_line, 0)), 2) AS frames_paid,\n" +
  "  SUM(IF(l.entry_draft AND l.offered, l.quantity, 0)) AS prints_offered_entry_drafts,\n" +
  "  ROUND(SUM(IF(l.entry_draft, l.frames_line, 0)), 2) AS frames_entry_drafts,\n" +
  "  SUM(IF(l.awaiting AND l.offered, l.quantity, 0)) AS prints_offered_awaiting,\n" +
  "  ROUND(SUM(IF(l.awaiting, l.frames_line, 0)), 2) AS frames_awaiting\n" +
  "FROM typed l LEFT JOIN paid_customers p ON p.release = l.release AND p.customer_id = l.customer_id\n" +
  "  LEFT JOIN frame_prices fz ON fz.work_code = l.work_code\n" +
  "GROUP BY l.release, l.product_title\nORDER BY l.release, l.product_title";

/* New or existing, per launch (docs/METHODOLOGY.md 1.3): an account is known
 * to a launch when it was made ACCOUNT_KNOWN_HOURS or more before its first
 * event on that launch (the feed's own conversion events: a signup, a draw
 * entry, a purchase), and new otherwise. The Direct spread reads it: Direct
 * and search by people who already held an account are never handed to paid,
 * and the ones by new accounts are shared on each channel's new accounts
 * (etl/build.py share_direct, etl/tl.py spread_direct). The two CTEs name
 * their columns apart from the feeds' own, so a query that joins them can go
 * on naming the feed's columns bare. Nothing here leaves BigQuery but the
 * test's answer. */
const ACCOUNT_KNOWN_HOURS = 24;
const accountCtes = (table, rowFilter) =>
  "acct AS (\n" +
  "  SELECT aa_account_id AS acct_id, MIN(aa_account_created_at) AS acct_created\n" +
  `  FROM \`${PROJECT}.${DATASET}.${COLLECTORS_TABLE}\`\n` +
  "  WHERE aa_account_id IS NOT NULL GROUP BY aa_account_id),\n" +
  "first_touch AS (\n" +
  "  SELECT simple_release_name AS ft_release, aa_account_id AS ft_account, MIN(event_timestamp) AS first_ts\n" +
  `  FROM \`${PROJECT}.${DATASET}.${table}\`\n` +
  `  WHERE ${rowFilter} AND aa_account_id IS NOT NULL AND simple_release_name IS NOT NULL\n` +
  "  GROUP BY 1, 2)";
const ACCOUNT_KNOWN_SQL = "(acct_created IS NOT NULL AND first_ts IS NOT NULL " +
  `AND TIMESTAMP_DIFF(first_ts, acct_created, HOUR) >= ${ACCOUNT_KNOWN_HOURS})`;

/* units_paid.csv: the units a page counts (docs/DATA_MODEL.md 2.4), per
 * release x product x CET order day x channel. The paid order lines are the
 * orders feed's own (orderLinesCtes, `paid`), so a product's units summed
 * over every day and channel equal its units_paid in orders_by_product.csv.
 * Each order takes the channel of its own purchase event in the funnel,
 * matched on the Shopify order id inside BigQuery (the earliest event's
 * split-touch channel); an order with no purchase event is Untracked with
 * purchase_event false, and an event with no channel is Untracked with
 * purchase_event true, so the share of paid units the funnel never saw can
 * be read apart. Aggregates only: no order id, customer or address leaves
 * BigQuery. Pulled in full with the orders pair and written beside it:
 * paid units from one pull and drafts from another would count a draft paid
 * in between twice, so the ETL reads a release whose units here do not add
 * up to its units_paid in orders_by_product.csv as out of step. */
const UNITS_PAID_HEADER = ["release", "product_title", "order_date", "channel", "purchase_event",
  "units_paid", "units_private_room", "prints_offered_paid", "frames_paid", "units_paid_new", "units_private_room_new"];
const unitsPaidSql = () => {
  const sql = "WITH " + orderLinesCtes() + ",\n" + accountCtes(EVENTS_TABLE, EVENT_ROW_FILTER) + ",\n" +
    "purchase_event AS (\n" +
    "  SELECT shopify_order_id AS order_id,\n" +
    "    ARRAY_AGG(NULLIF(AA_session_custom_channel_group_split_touch, '') IGNORE NULLS ORDER BY event_timestamp LIMIT 1)[SAFE_OFFSET(0)] AS channel,\n" +
    // whose order it was and on which launch, for the account test alone
    "    ARRAY_AGG(STRUCT(aa_account_id AS account, simple_release_name AS launch) ORDER BY event_timestamp LIMIT 1)[SAFE_OFFSET(0)] AS who\n" +
    `  FROM \`${PROJECT}.${DATASET}.${EVENTS_TABLE}\`\n` +
    "  WHERE event_name = 'purchase' AND shopify_order_id IS NOT NULL\n" +
    "  GROUP BY shopify_order_id),\n" +
    "purchase_channel AS (\n" +
    `  SELECT p.order_id, p.channel, ${ACCOUNT_KNOWN_SQL} AS known\n` +
    "  FROM purchase_event p LEFT JOIN acct ON acct_id = p.who.account\n" +
    "    LEFT JOIN first_touch ON ft_release = p.who.launch AND ft_account = p.who.account)\n" +
    "SELECT l.release, l.product_title, l.order_date,\n" +
    "  COALESCE(pc.channel, 'Untracked') AS channel, pc.order_id IS NOT NULL AS purchase_event,\n" +
    "  SUM(l.quantity) AS units_paid,\n" +
    "  SUM(IF(l.is_private_room = 1, l.quantity, 0)) AS units_private_room,\n" +
    "  SUM(IF(l.offered, l.quantity, 0)) AS prints_offered_paid,\n" +
    "  ROUND(SUM(l.frames_line), 2) AS frames_paid,\n" +
    // the part of the two unit counts on orders whose buyer's account is new
    // to the launch (accountCtes); an order with no purchase event has no
    // account to test and counts in neither
    "  SUM(IF(pc.order_id IS NOT NULL AND NOT pc.known, l.quantity, 0)) AS units_paid_new,\n" +
    "  SUM(IF(pc.order_id IS NOT NULL AND NOT pc.known AND l.is_private_room = 1, l.quantity, 0)) AS units_private_room_new\n" +
    "FROM typed l LEFT JOIN purchase_channel pc ON pc.order_id = l.order_id\n" +
    "WHERE l.paid AND l.order_date IS NOT NULL\n" +
    "GROUP BY l.release, l.product_title, l.order_date, channel, purchase_event\n" +
    "ORDER BY l.release, l.product_title, l.order_date, channel";
  for (const f of FORBIDDEN_COLUMNS) {
    if (sql.toLowerCase().includes(f)) throw new Error(`units query must not mention ${f}`);
  }
  return sql;
};

/* units_by_country.csv: the units paid per release by the country the order
 * ships to (else is billed to), with the orders they came on - the Orders by
 * country card (28 October 2026). The same paid lines as units_paid.csv, so
 * a release's units here add up to its units paid there. Counts per release
 * and country only: no order, customer or address leaves BigQuery. */
const UNITS_BY_COUNTRY_HEADER = ["release", "country", "units_paid", "orders"];
const unitsByCountrySql = () => {
  const sql = "WITH " + orderLinesCtes() + "\n" +
    "SELECT l.release, COALESCE(l.country, '') AS country,\n" +
    "  SUM(l.quantity) AS units_paid, COUNT(DISTINCT l.order_id) AS orders\n" +
    "FROM typed l\n" +
    "WHERE l.paid AND l.order_date IS NOT NULL\n" +
    "GROUP BY l.release, country\n" +
    "ORDER BY l.release, units_paid DESC, country";
  for (const f of FORBIDDEN_COLUMNS) {
    if (sql.toLowerCase().includes(f)) throw new Error(`units by country query must not mention ${f}`);
  }
  return sql;
};

// The evidence a draw's work is read from (docs/DATA_MODEL.md 2.4). Neither
// feed says which work a draw is for: an entry carries its draw's id and
// nothing of the work, an order line its work and nothing of the draw. What
// ties them is the people. Entering a draw raises the app's pre-authorisation
// draft on the entered work (entry_draft), and winning it ends in a paid
// order for that work. So, per draw and product: the draw's winners who paid
// for the product (won_paid) and its entrants who hold a pre-authorisation
// draft on it (held), beside the draw's winners and entrants, the two totals
// those are shares of. Every product a draw's people touch is a row, not the
// top one alone: the pairing is made over all of a release's draws at once
// (server/drawPairs.js pairDraws), which is what lets one entrant who is in a
// single draw settle both, and stops two draws taking one work on a tie
// (Harland Miller's two draws both read "(RED)", on 2 of 2 against 2 of 2,
// 27 November 2026, and the one that was Star's kept the name). The lines
// are the orders feed's own (orderLinesCtes: product lines, no test order,
// no upsell_order_merged copy, products by the names the feed gives them, so
// the ETL finds them); the people join runs on the collectors table's
// customer id inside BigQuery, and only counts per release, draw and product
// leave. These rows are never written as they are: the pull pairs them and
// writes data/draw_products.csv, a row per draw, as it always was.
const DRAW_EVIDENCE_HEADER = ["release", "draw_id", "product_title", "won_paid", "held", "winners", "entrants"];
const drawProductsSql = () =>
  "WITH " + orderLinesCtes() + ",\n" +
  "draw_people AS (\n" +
  "  SELECT e.simple_release_name AS release, e.draw_id, c.shopify_customer_id AS customer_id, LOGICAL_OR(COALESCE(e.winner, FALSE)) AS won\n" +
  `  FROM \`${PROJECT}.${DATASET}.${EVENTS_TABLE}\` e\n` +
  `  JOIN \`${PROJECT}.${DATASET}.${COLLECTORS_TABLE}\` c ON c.aa_account_id = e.aa_account_id AND c.shopify_customer_id IS NOT NULL\n` +
  "  WHERE e.event_name = 'draw entry intent' AND e.draw_id IS NOT NULL AND e.event_date >= @since\n" +
  "  GROUP BY 1, 2, 3),\n" +
  "paid_by AS (SELECT DISTINCT release, customer_id, product_title FROM typed WHERE paid AND customer_id IS NOT NULL),\n" +
  "held_drafts AS (SELECT DISTINCT release, customer_id, product_title FROM typed WHERE entry_draft AND customer_id IS NOT NULL),\n" +
  "draw_sizes AS (\n" +
  "  SELECT release, draw_id, COUNT(DISTINCT IF(won, customer_id, NULL)) AS winners, COUNT(DISTINCT customer_id) AS entrants\n" +
  "  FROM draw_people GROUP BY 1, 2),\n" +
  "pairs AS (\n" +
  "  SELECT release, draw_id, product_title, SUM(won_paid) AS won_paid, SUM(held) AS held FROM (\n" +
  "    SELECT p.release, p.draw_id, b.product_title, COUNT(DISTINCT p.customer_id) AS won_paid, 0 AS held\n" +
  "    FROM draw_people p JOIN paid_by b ON b.release = p.release AND b.customer_id = p.customer_id\n" +
  "    WHERE p.won GROUP BY 1, 2, 3\n" +
  "    UNION ALL\n" +
  "    SELECT p.release, p.draw_id, h.product_title, 0 AS won_paid, COUNT(DISTINCT p.customer_id) AS held\n" +
  "    FROM draw_people p JOIN held_drafts h ON h.release = p.release AND h.customer_id = p.customer_id\n" +
  "    GROUP BY 1, 2, 3)\n" +
  "  GROUP BY 1, 2, 3)\n" +
  "SELECT x.release, x.draw_id, x.product_title, x.won_paid, x.held, d.winners, d.entrants\n" +
  "FROM pairs x JOIN draw_sizes d ON d.release = x.release AND d.draw_id = x.draw_id\n" +
  "ORDER BY x.release, x.draw_id, x.product_title";

/* The claims a draw round has made that the order table has not caught up
 * with (docs/DATA_MODEL.md 6.3). Claiming a pre-order turns the winner's
 * pre-authorisation draft into the paid order, and the order table shows
 * both changes at its next sync, an hour or so after the event feed has
 * flagged the winner. In between, the winner is neither an entry in hand
 * nor a sale, and the sell-through would dip until the orders land. So,
 * per draw and product: the winners the event feed flags who still hold an
 * open pre-authorisation draft (the app's entry draft) on the product and
 * have no paid order for it. Settled winners hold no such draft, paid or
 * failed, so outside a claim round this is empty. A winner who entered two
 * draws holds a draft on each work, so the query has a row for each and the
 * pull keeps the one on the draw's own product, the pairing it has just
 * made from the same moment's lines (drawClaimsWriter, server/drawPairs.js).
 * Counts only: people and units per draw and product, joined inside
 * BigQuery. */
const drawClaimsSql = () =>
  "WITH " + orderLinesCtes() + ",\n" +
  "draw_people AS (\n" +
  "  SELECT e.simple_release_name AS release, e.draw_id, c.shopify_customer_id AS customer_id, LOGICAL_OR(COALESCE(e.winner, FALSE)) AS won\n" +
  `  FROM \`${PROJECT}.${DATASET}.${EVENTS_TABLE}\` e\n` +
  `  JOIN \`${PROJECT}.${DATASET}.${COLLECTORS_TABLE}\` c ON c.aa_account_id = e.aa_account_id AND c.shopify_customer_id IS NOT NULL\n` +
  "  WHERE e.event_name = 'draw entry intent' AND e.draw_id IS NOT NULL AND e.event_date >= @since\n" +
  "  GROUP BY 1, 2, 3),\n" +
  "held_drafts AS (\n" +
  "  SELECT release, customer_id, product_title, SUM(quantity) AS units FROM typed\n" +
  "  WHERE entry_draft AND customer_id IS NOT NULL GROUP BY 1, 2, 3),\n" +
  "paid_by AS (SELECT DISTINCT release, customer_id, product_title FROM typed WHERE paid AND customer_id IS NOT NULL)\n" +
  "SELECT p.release, p.draw_id, h.product_title, COUNT(DISTINCT p.customer_id) AS claims, SUM(h.units) AS units\n" +
  "FROM draw_people p\n" +
  "JOIN held_drafts h ON h.release = p.release AND h.customer_id = p.customer_id\n" +
  "LEFT JOIN paid_by b ON b.release = p.release AND b.customer_id = p.customer_id AND b.product_title = h.product_title\n" +
  "WHERE p.won AND b.customer_id IS NULL\n" +
  "GROUP BY 1, 2, 3\nORDER BY 1, 2, 3";

/* A timed launch's window, hour by hour, from the orders table (docs/TL_SPEC.md
 * §5): per release x product x hour (UTC, the line's creation) x channel x
 * status, the units (pieces), the orders those lines sit on, the private-room
 * units, the prints a frame was on offer for and the frames bought with them,
 * and the lines' value. The status is the orders feed's own reading of a line
 * (orderLinesCtes `typed`): paid, awaiting (a draft an advisor raised, or an
 * order still pending), refunded, cancelled, else other. Each order takes the
 * channel of its purchase event in the TL feed (TL_Funnel_Report_v2), matched
 * on the Shopify order id inside BigQuery; an order the feed never saw is
 * Untracked. Only the lines near a launch are taken: from three days before
 * its launch_date (the early access opens a day before, and the feed's
 * timestamp can sit a day off) to sixteen after (a 7-day window and its
 * settling week), for every release, since the orders table does not type
 * launches; the TL pages read their own. Aggregates only: no order id,
 * customer or address leaves BigQuery. Pulled in full with the TL feeds and
 * written to data/ beside units_paid.csv. */
const TL_UNITS_HEADER = ["release", "product_title", "hour", "channel", "status", "units", "orders", "units_private",
  "prints_offered", "frames", "value"];
const TL_BAND_DAYS_BEFORE = 3, TL_BAND_DAYS_AFTER = 16;
const tlUnitsSql = () => {
  const sql = "WITH " + orderLinesCtes() + ",\n" +
    "purchase_channel AS (\n" +
    "  SELECT shopify_order_id AS order_id,\n" +
    "    ARRAY_AGG(NULLIF(AA_session_custom_channel_group_split_touch, '') IGNORE NULLS ORDER BY event_timestamp LIMIT 1)[SAFE_OFFSET(0)] AS channel\n" +
    `  FROM \`${PROJECT}.${DATASET}.${TL_TABLE}\`\n` +
    "  WHERE event_name = 'purchase' AND shopify_order_id IS NOT NULL\n" +
    "  GROUP BY shopify_order_id),\n" +
    "band AS (\n" +
    "  SELECT l.*, COALESCE(l.created_at, l.draft_created_at) AS made_at FROM typed l\n" +
    "  WHERE l.launch_date IS NOT NULL AND COALESCE(l.created_at, l.draft_created_at) IS NOT NULL\n" +
    `    AND COALESCE(l.created_at, l.draft_created_at) >= TIMESTAMP_SUB(l.launch_date, INTERVAL ${TL_BAND_DAYS_BEFORE} DAY)\n` +
    `    AND COALESCE(l.created_at, l.draft_created_at) < TIMESTAMP_ADD(l.launch_date, INTERVAL ${TL_BAND_DAYS_AFTER} DAY))\n` +
    "SELECT l.release, l.product_title,\n" +
    "  FORMAT_TIMESTAMP('%Y-%m-%dT%H:00:00Z', l.made_at) AS hour,\n" +
    "  COALESCE(pc.channel, 'Untracked') AS channel,\n" +
    "  CASE WHEN l.paid THEN 'paid' WHEN l.awaiting THEN 'awaiting' WHEN l.refunded THEN 'refunded'\n" +
    "       WHEN l.cancelled_order = 1 THEN 'cancelled' ELSE 'other' END AS status,\n" +
    "  SUM(l.quantity) AS units,\n" +
    "  COUNT(DISTINCT l.order_id) AS orders,\n" +
    "  SUM(IF(l.is_private_room = 1, l.quantity, 0)) AS units_private,\n" +
    "  SUM(IF(l.offered, l.quantity, 0)) AS prints_offered,\n" +
    "  ROUND(SUM(l.frames_line), 2) AS frames,\n" +
    "  ROUND(SUM(l.quantity * COALESCE(CAST(l.shopify_product_variant_price AS FLOAT64), 0)), 2) AS value\n" +
    "FROM band l LEFT JOIN purchase_channel pc ON pc.order_id = l.order_id\n" +
    "GROUP BY l.release, l.product_title, hour, channel, status\n" +
    "ORDER BY l.release, hour, l.product_title, channel, status";
  for (const f of FORBIDDEN_COLUMNS) {
    if (sql.toLowerCase().includes(f)) throw new Error(`TL units query must not mention ${f}`);
  }
  return sql;
};

/* The buyers of a timed launch (docs/TL_SPEC.md §5, the Multiples card): per
 * release, the collectors with a paid order in the same band, how many took
 * more than one piece, and the pieces between them. Counted on the customer
 * id inside BigQuery; only the counts travel. */
const TL_BUYERS_HEADER = ["release", "buyers", "buyers_multiple", "pieces"];
const tlBuyersSql = () =>
  "WITH " + orderLinesCtes() + ",\n" +
  "per_buyer AS (\n" +
  "  SELECT l.release, l.customer_id, SUM(l.quantity) AS pieces FROM typed l\n" +
  "  WHERE l.paid AND l.customer_id IS NOT NULL AND l.launch_date IS NOT NULL AND l.created_at IS NOT NULL\n" +
  `    AND l.created_at >= TIMESTAMP_SUB(l.launch_date, INTERVAL ${TL_BAND_DAYS_BEFORE} DAY)\n` +
  `    AND l.created_at < TIMESTAMP_ADD(l.launch_date, INTERVAL ${TL_BAND_DAYS_AFTER} DAY)\n` +
  "  GROUP BY 1, 2)\n" +
  "SELECT release, COUNT(*) AS buyers, COUNTIF(pieces > 1) AS buyers_multiple, SUM(pieces) AS pieces\n" +
  "FROM per_buyer GROUP BY release ORDER BY release";
const TL_UNITS = path.join(ROOT, "data", "tl_units_hourly.csv");
const TL_BUYERS = path.join(ROOT, "data", "tl_buyers.csv");

/* A timed launch's signups by the work they were for (docs/TL_SPEC.md §4b):
 * per release x day (UTC, from the event's timestamp) x the feed's pre/post
 * flag x channel x subscription type x product page, the signups and how many
 * of them went on to order. A signup row carries no page, so the work is the
 * product page viewed last in the signup's own session before it: the join
 * runs on the session id and timestamp inside BigQuery, and only counts come
 * out (no id, address, session or url leaves; a product page's path and
 * title are the work's, not a person's). Release-level signups and the
 * product-level ones made outside a session (an app, an email form) have no
 * page and are counted against an empty one: the build spreads them over the
 * works pro rata. Pulled in full with the TL feeds, like the TL units.
 * A signup made in no recorded visit (the visit's own channel reads
 * 'untracked') is counted untracked whatever channel the feed credits it
 * with, as the events aggregation reads it (etl/aggregate_tl.py
 * signup_channel, docs/TL_SPEC.md 3): the feed hands such a signup the channel
 * of its account's later purchase. */
const TL_SIGNUP_PRODUCTS_HEADER = ["release", "date", "stage", "channel", "sub_type", "page_path", "page_title", "signups", "converted",
  "signups_new", "converted_new"];
const tlSignupProductsSql = () => {
  const t = `\`${PROJECT}.${DATASET}.${TL_TABLE}\``;
  const sql = `WITH ${accountCtes(TL_TABLE, TL_EVENT_ROW_FILTER)},\n` +
    "su AS (\n" +
    "  SELECT simple_release_name AS release, event_timestamp AS ts, ga_session_id AS sid, pre_post_launch_signup AS stage,\n" +
    "    aa_subscription_type AS sub_type, CAST(converted_signup AS STRING) AS conv,\n" +
    "    IF(LOWER(AA_session_custom_channel_group) = 'untracked', 'untracked', AA_session_custom_channel_group_split_touch) AS channel,\n" +
    // the signup's account new to the launch or not (accountCtes): the test's answer alone
    `    NOT ${ACCOUNT_KNOWN_SQL} AS fresh,\n` +
    "    ROW_NUMBER() OVER () AS k\n" +
    `  FROM ${t}\n` +
    "  LEFT JOIN acct ON acct_id = aa_account_id\n" +
    "  LEFT JOIN first_touch ON ft_release = simple_release_name AND ft_account = aa_account_id\n" +
    "  WHERE event_name = 'signup' AND simple_release_name IS NOT NULL),\n" +
    "pv AS (\n" +
    "  SELECT ga_session_id AS sid, event_timestamp AS ts, page_path, page_title\n" +
    `  FROM ${t} WHERE event_name = 'page_view' AND page_type = 'product page' AND ga_session_id IS NOT NULL),\n` +
    "joined AS (\n" +
    "  SELECT su.release, su.ts, su.stage, su.sub_type, su.conv, su.channel, su.fresh, pv.page_path, pv.page_title,\n" +
    "    ROW_NUMBER() OVER (PARTITION BY su.k ORDER BY pv.ts DESC) AS rn\n" +
    "  FROM su LEFT JOIN pv ON pv.sid = su.sid AND pv.ts <= su.ts)\n" +
    "SELECT release, FORMAT_TIMESTAMP('%Y-%m-%d', ts) AS date, COALESCE(stage, '') AS stage, COALESCE(channel, '') AS channel,\n" +
    "  COALESCE(sub_type, '') AS sub_type, COALESCE(page_path, '') AS page_path, COALESCE(page_title, '') AS page_title,\n" +
    "  COUNT(*) AS signups, COUNTIF(conv IN ('1', 'true', '1.0')) AS converted,\n" +
    "  COUNTIF(fresh) AS signups_new, COUNTIF(fresh AND conv IN ('1', 'true', '1.0')) AS converted_new\n" +
    "FROM joined WHERE rn = 1 GROUP BY 1, 2, 3, 4, 5, 6, 7 ORDER BY 1, 2";
  for (const f of FORBIDDEN_COLUMNS) {
    if (sql.toLowerCase().includes(f)) throw new Error(`TL signup products query must not mention ${f}`);
  }
  return sql;
};
const TL_SIGNUP_PRODUCTS = path.join(ROOT, "data", "tl_signups_by_product.csv");

/* A writer that keeps the columns as they come, once they are the expected
 * ones: these files are read by name in etl/build.py, so a column added or
 * renamed upstream is a failed pull, not a silently different file. */
function passthroughWriter(expect, label) {
  return (headerRow) => {
    const header = headerRow.map((h) => String(h ?? "").trim());
    if (header.length !== expect.length || header.some((h, i) => h !== expect[i])) {
      throw new Error(`${label} columns are not the expected ${expect.length}: ${header.join(", ")}`);
    }
    return { header: header.map(csvCell).join(","), dateIndex: -1, dropped: 0, row: (cells) => cells.map(csvCell).join(",") };
  };
}

/* The draw map's writer. The query's rows are evidence, not the file: each is
 * kept as it streams and none is written. Once they are all in, the pull
 * pairs them (server/drawPairs.js pairDraws) and writes a row per draw under
 * the file's own columns, which the header here already is. */
function drawEvidenceWriter(keep) {
  return (headerRow) => {
    const header = headerRow.map((h) => String(h ?? "").trim());
    if (header.length !== DRAW_EVIDENCE_HEADER.length || header.some((h, i) => h !== DRAW_EVIDENCE_HEADER[i])) {
      throw new Error(`draw products columns are not the expected ${DRAW_EVIDENCE_HEADER.length}: ${header.join(", ")}`);
    }
    return {
      header: DRAW_PRODUCTS_HEADER.map(csvCell).join(","), dateIndex: -1, dropped: 0,
      row: (cells) => { keep.push(Object.fromEntries(header.map((h, i) => [h, cells[i]]))); return null; },
    };
  };
}
// the share as BigQuery wrote it when the query made the file (1.0, 0.5), so a pull changes only the rows that changed
const drawProductLine = (r) => DRAW_PRODUCTS_HEADER.map((h) => csvCell(h === "share" && Number.isInteger(r[h]) ? r[h].toFixed(1) : r[h])).join(",");

/* The claims writer: of a draw's rows, the one on the draw's own product,
 * by the pairing the pull has just made (`paired`, pairDraws' rows). */
function drawClaimsWriter(paired) {
  const key = (release, draw, title) => [release, draw, title].map((v) => String(v ?? "")).join("\u0001");
  const own = new Set((paired || []).map((r) => key(r.release, r.draw_id, r.product_title)));
  const make = passthroughWriter(DRAW_CLAIMS_HEADER, "draw claims");
  return (headerRow) => {
    const w = make(headerRow);
    return { ...w, row: (cells) => (own.has(key(cells[0], cells[1], cells[2])) ? w.row(cells) : null) };
  };
}

// ---------------------------------------------------------------- events feed (personal-data rule)

/* LE_Funnel_Report is event level - page views, session starts, signups, draw
 * entries, purchases, one row per event since 2019 - and carries the customer's
 * email address on signed-in rows (1.9M of 8.1M rows, 109k distinct addresses
 * when this was written). The dashboard never needs the address: aa_account_id
 * identifies the person on 99.9% of the rows that carry one. So the rule is
 * that the address never leaves BigQuery, and this code makes it hard to get
 * wrong rather than easy to get right:
 *   - the query names every column it takes. SELECT * is refused, and so is any
 *     query text that mentions the email column at all - which also makes the
 *     data team's email-free view a drop-in (BQ_EVENTS_TABLE);
 *   - the header BigQuery returns must equal the declared list exactly;
 *   - every cell of every page is scanned for an address-shaped value before
 *     it is written. One hit aborts the pull, discards the partial file and
 *     names the column, never the value. processing_error was found to quote
 *     addresses inside error text, so it is reduced to a boolean in SQL.
 * Only the conversion events are taken - signup, draw entry intent, purchase,
 * about 200k rows all time. Page views and session starts are the daily
 * funnel export's job, and at person level they would be 8M rows of browsing
 * history for no number the dashboard shows. Identifiers kept: the account id
 * (the person key), draw and draw-entry ids, the Meta campaign id. Dropped on
 * purpose: user_email, user_pseudo_id, ga_session_id, customer_id, Shopify
 * order id and name, subscription id, page URLs and titles, utm strings -
 * all but one: the campaign utm of a paid-social draw entry (paid_campaign,
 * derived below), which is the name of the Meta campaign and ad set the
 * entrant clicked, the spend feed's own names and nothing about the person.
 * A release that runs an ad set per line of work credits each ad set with
 * the entries its own clicks made (docs/METHODOLOGY.md 7b, 10 November 2026).
 * The account id is still personal data under GDPR: the file stays under
 * sources/ (gitignored), is served by no endpoint, and is rebuilt from
 * BigQuery on every pull, so an erasure upstream propagates. */
const EVENT_ROW_FILTER = "event_name IN ('signup', 'draw entry intent', 'purchase')";
const EVENT_COLUMNS = [
  "event_timestamp", "event_date", "event_name", "aa_account_id",
  "simple_release_name", "release_name", "launch_type", "launch_date", "announcement_date",
  "campaign_stage", "days_since_announcement", "days_until_launch",
  "pct_days_since_announcement", "pct_days_until_launch",
  "aa_subscription_type", "pre_post_launch_signup", "converted_signup", "converted_signup_draw",
  "pre_post_launch_purchase", "order_type", "pr_order", "cancelled_order", "order_products", "order_pieces",
  "purchase_with_signup", "purchase_with_draw_entry", "purchase_with_preorder_app", "purchase_with_presale",
  "draw_id", "draw_entry_id", "draw_entry_eligible",
  "draw_entry_multiset_preference_max_quantity", "draw_entry_multiset_preference_max_quantity_once",
  "exclusion_reason", "removal_reason", "winner", "pre_order", "draw_with_signup", "draw_with_purchase",
  "session_default_channel_group", "AA_session_custom_channel_group", "campaign_id",
  "session_default_channel_group_split_touch", "AA_session_custom_channel_group_split_touch",
  "page_view_page_locale", "purchase_page_locale", "draw_entry_page_locale",
];
// derived in SQL so the source text never leaves BigQuery
const EVENT_DERIVED = {
  has_processing_error: "processing_error IS NOT NULL AND processing_error != ''",
  // the campaign and ad set a paid-social draw entry clicked through from, as
  // the ad's link carries them; blank on every other row
  paid_campaign: "IF(event_name = 'draw entry intent' AND AA_session_custom_channel_group_split_touch = 'Paid Social', utm_campaign_split_touch, NULL)",
};
// whether the row's account already existed when the launch first reached it
// (accountCtes): the one column that needs a join, so it is named apart
const EVENT_ACCOUNT_COLUMN = "account_known";
const EVENT_HEADER = EVENT_COLUMNS.concat(Object.keys(EVENT_DERIVED), [EVENT_ACCOUNT_COLUMN]);
const FORBIDDEN_COLUMNS = ["user_email"];
const EVENT_TIMESTAMP_COLUMNS = new Set(["event_timestamp", "launch_date"]);
// address-shaped: local part, @, domain with a dot. Loose on purpose - a false
// positive costs a pull, a false negative costs an address.
const ADDRESS_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

for (const c of EVENT_HEADER) {
  if (!IDENT.test(c)) throw new Error(`events column "${c}" is not a plain identifier`);
  if (FORBIDDEN_COLUMNS.includes(c)) throw new Error(`events column list must not include ${c}`);
}

function eventsSql() {
  const cols = EVENT_COLUMNS.map((c) => `\`${c}\``)
    .concat(Object.entries(EVENT_DERIVED).map(([k, expr]) => `(${expr}) AS \`${k}\``))
    .concat([`${ACCOUNT_KNOWN_SQL} AS \`${EVENT_ACCOUNT_COLUMN}\``]);
  const sql = `WITH ${accountCtes(EVENTS_TABLE, EVENT_ROW_FILTER)}\n` +
    `SELECT ${cols.join(", ")}\nFROM \`${PROJECT}.${DATASET}.${EVENTS_TABLE}\`\n` +
    "LEFT JOIN acct ON acct_id = aa_account_id\n" +
    "LEFT JOIN first_touch ON ft_release = simple_release_name AND ft_account = aa_account_id\n" +
    `WHERE ${EVENT_ROW_FILTER} AND event_date >= @since\nORDER BY event_date, event_timestamp`;
  for (const f of FORBIDDEN_COLUMNS) {
    if (sql.toLowerCase().includes(f)) throw new Error(`events query must not mention ${f}`);
  }
  if (/select\s+\*|\.\*/i.test(sql)) throw new Error("events query must name every column it takes");
  return sql;
}

// TIMESTAMP arrives as epoch seconds ("1.789047878E9"); anything else passes through as is
const toIso = (v) => { const n = Number(v); return v !== "" && Number.isFinite(n) ? new Date(n * 1000).toISOString() : v; };

const csvCell = (v) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/* Row converter for an event-level feed. The header must be the declared list;
 * each cell is checked for an address-shaped value; timestamps (epoch seconds
 * from the API) become ISO. Throws rather than writes on anything unexpected.
 * The LE events feed and the TL events feed are the two instances. */
function eventsWriterFor(expect, label) {
  return (headerRow) => {
    const header = headerRow.map((h) => String(h ?? "").trim());
    if (header.length !== expect.length || header.some((h, i) => h !== expect[i])) {
      throw new Error(`${label} feed returned columns that differ from the declared list ` +
        `(${header.length} vs ${expect.length}) - not writing`);
    }
    const di = header.indexOf("event_date");
    const isTs = header.map((h) => EVENT_TIMESTAMP_COLUMNS.has(h));
    const w = {
      header: header.map(csvCell).join(","),
      dateIndex: di,
      dropped: 0,
      row(cells) {
        if (!cells || !cells.length) return null;
        const out = new Array(header.length);
        for (let i = 0; i < header.length; i++) {
          const v = cells[i] === null || cells[i] === undefined ? "" : String(cells[i]);
          if (v.length > 5 && ADDRESS_RE.test(v)) {
            // the message names the column and the day, never the value
            throw new Error(`${label} pull aborted: column ${header[i]} carries an address-shaped value ` +
              `(row dated ${cells[di]}) - nothing written, previous file kept`);
          }
          out[i] = isTs[i] ? csvCell(toIso(v)) : csvCell(v);
        }
        return out.join(",");
      },
    };
    return w;
  };
}
const eventsWriter = eventsWriterFor(EVENT_HEADER, "events");

// ---------------------------------------------------------------- browsing feed (counts only)

/* Sessions and page views per channel x day x release, counted inside
 * BigQuery. These are the two export columns that have no definition in them
 * (a session is a session_start event, a page view a page_view event - proven
 * to the event, docs/DATA_MODEL.md #2.2), and the only ones whose rows would
 * be too many to bring here: 7.4M since 2023 for two numbers per channel-day.
 * No identifier is read, so nothing personal is involved. The result has the
 * daily export's grain and lets etl/aggregate_events.py rebuild the export. */
const LE_BROWSING = path.join(SOURCES, "le_browsing.csv");
const BROWSING_META = path.join(SOURCES, "le_browsing.meta.json");
const BROWSING_KEYS = ["AA_session_custom_channel_group_split_touch", "event_date", "simple_release_name",
                       "campaign_stage", "days_since_announcement", "days_until_launch",
                       "pct_days_since_announcement", "pct_days_until_launch"];
const BROWSING_HEADER = BROWSING_KEYS.concat(["Sessions_Total", "Page_Views_Total"]);

function browsingSql() {
  const keys = BROWSING_KEYS.map((c) => `\`${c}\``).join(", ");
  const sql = `SELECT ${keys},\n  COUNTIF(event_name = 'session_start') AS Sessions_Total,\n` +
    `  COUNTIF(event_name = 'page_view') AS Page_Views_Total\n` +
    `FROM \`${PROJECT}.${DATASET}.${EVENTS_TABLE}\`\n` +
    `WHERE event_name IN ('page_view', 'session_start') AND event_date >= @since\n` +
    `GROUP BY ${BROWSING_KEYS.map((_, i) => i + 1).join(", ")}\nORDER BY event_date`;
  for (const f of FORBIDDEN_COLUMNS) {
    if (sql.toLowerCase().includes(f)) throw new Error(`browsing query must not mention ${f}`);
  }
  return sql;
}

/* The release names in the browsing rows older than the overlap, for the
 * rename check an incremental pull runs (renamedOutsideOverlap). */
function browsingNamesSql() {
  return `SELECT DISTINCT simple_release_name FROM \`${PROJECT}.${DATASET}.${EVENTS_TABLE}\`\n` +
    "WHERE event_name IN ('page_view', 'session_start') AND event_date >= @since AND event_date < @before\n" +
    "  AND simple_release_name IS NOT NULL";
}

const fmtDMY = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso); return m ? `${m[3]}/${m[2]}/${m[1]}` : iso; };

/* Same shape of guard as the events writer: declared header, address scan,
 * and the date written DD/MM/YYYY like the export so the ETL's parser and the
 * incremental merge (scanLocal) treat the two files alike. The LE browsing
 * feed and the TL browsing feed are the two instances. */
function browsingWriterFor(expect, label) {
  return (headerRow) => {
    const header = headerRow.map((h) => String(h ?? "").trim());
    if (header.length !== expect.length || header.some((h, i) => h !== expect[i])) {
      throw new Error(`${label} feed returned columns that differ from the declared list ` +
        `(${header.length} vs ${expect.length}) - not writing`);
    }
    const di = header.indexOf("event_date");
    const w = {
      header: header.map(csvCell).join(","),
      dateIndex: di,
      dropped: 0,
      row(cells) {
        if (!cells || !cells.length) return null;
        const out = new Array(header.length);
        for (let i = 0; i < header.length; i++) {
          const v = cells[i] === null || cells[i] === undefined ? "" : String(cells[i]);
          if (v.length > 5 && ADDRESS_RE.test(v)) {
            throw new Error(`${label} pull aborted: column ${header[i]} carries an address-shaped value ` +
              `(row dated ${cells[di]}) - nothing written, previous file kept`);
          }
          out[i] = csvCell(i === di ? fmtDMY(v) : v);
        }
        return out.join(",");
      },
    };
    return w;
  };
}
const browsingWriter = browsingWriterFor(BROWSING_HEADER, "browsing");

const BROWSING_FEED = { label: "browsing", file: LE_BROWSING, meta: BROWSING_META, sql: browsingSql, namesSql: browsingNamesSql,
                        makeWriter: browsingWriter };

// ---------------------------------------------------------------- pages feed (counts only)

/* Sessions through the pages of a release - its release page, a product page,
 * the draw entry - per channel x day x release, counted at session grain
 * inside BigQuery (docs/DATA_MODEL.md #2.6): the feed behind the Page funnel
 * card. Of the sessions that saw the release page, how many went on to a
 * product page; of the sessions that saw a product page, how many entered the
 * draw. The page views are the event table's rows typed `release page` and
 * `product page` (page_type), the entry is the draw entry intent event, and a
 * step counts only when it comes at or after the first view of the step
 * before it, in the same session. A session is keyed by its first of these
 * events on the release: that event's day is the row's day and its channel the
 * row's channel (0.7% of sessions carry two channel values, measured 15
 * October 2026; the first stands). An entry made with no session id (2.5% of
 * entries over 2023-2026) cannot be placed in a session and is not counted -
 * the rate reads a touch under, the same way on every release and in the
 * basket. No identifier leaves: the session id is grouped on inside BigQuery
 * and only the four counts travel, under the same incremental merge, rename
 * check and guards as the browsing feed. */
const LE_PAGES = path.join(SOURCES, "le_pages.csv");
const PAGES_META = path.join(SOURCES, "le_pages.meta.json");
const PAGES_KEYS = ["AA_session_custom_channel_group_split_touch", "event_date", "simple_release_name"];
const PAGES_COUNTS = ["release_sessions", "release_product_sessions", "product_sessions", "product_entry_sessions"];
const PAGES_HEADER = PAGES_KEYS.concat(PAGES_COUNTS);
const PAGES_ROW_FILTER = "((event_name = 'page_view' AND page_type IN ('release page', 'product page')) OR event_name = 'draw entry intent')";

function pagesSql() {
  const t = `\`${PROJECT}.${DATASET}.${EVENTS_TABLE}\``;
  const sql = "WITH ev AS (\n" +
    "  SELECT simple_release_name AS release, ga_session_id AS sid, event_timestamp AS ts, event_date,\n" +
    "    AA_session_custom_channel_group_split_touch AS channel,\n" +
    "    event_name = 'page_view' AND page_type = 'release page' AS on_release,\n" +
    "    event_name = 'page_view' AND page_type = 'product page' AS on_product,\n" +
    "    event_name = 'draw entry intent' AS entered\n" +
    `  FROM ${t}\n` +
    `  WHERE ${PAGES_ROW_FILTER} AND event_date >= @since AND ga_session_id IS NOT NULL AND simple_release_name IS NOT NULL),\n` +
    "per_session AS (\n" +
    "  SELECT release, sid,\n" +
    "    MIN(IF(on_release, ts, NULL)) AS first_release,\n" +
    "    MIN(IF(on_product, ts, NULL)) AS first_product,\n" +
    "    MAX(IF(on_product, ts, NULL)) AS last_product,\n" +
    "    MAX(IF(entered, ts, NULL)) AS last_entry,\n" +
    "    ARRAY_AGG(STRUCT(event_date, channel) ORDER BY ts LIMIT 1)[OFFSET(0)] AS first\n" +
    "  FROM ev GROUP BY 1, 2)\n" +
    "SELECT first.channel AS AA_session_custom_channel_group_split_touch, first.event_date AS event_date, release AS simple_release_name,\n" +
    "  COUNTIF(first_release IS NOT NULL) AS release_sessions,\n" +
    "  COUNTIF(first_release IS NOT NULL AND last_product >= first_release) AS release_product_sessions,\n" +
    "  COUNTIF(first_product IS NOT NULL) AS product_sessions,\n" +
    "  COUNTIF(first_product IS NOT NULL AND last_entry >= first_product) AS product_entry_sessions\n" +
    "FROM per_session GROUP BY 1, 2, 3 ORDER BY event_date";
  for (const f of FORBIDDEN_COLUMNS) {
    if (sql.toLowerCase().includes(f)) throw new Error(`pages query must not mention ${f}`);
  }
  return sql;
}
function pagesNamesSql() {
  return `SELECT DISTINCT simple_release_name FROM \`${PROJECT}.${DATASET}.${EVENTS_TABLE}\`\n` +
    `WHERE ${PAGES_ROW_FILTER} AND event_date >= @since AND event_date < @before\n` +
    "  AND simple_release_name IS NOT NULL";
}
// the browsing writer's guards: the declared header, the address scan, the date DD/MM/YYYY
const pagesWriter = browsingWriterFor(PAGES_HEADER, "pages");
const PAGES_FEED = { label: "pages", file: LE_PAGES, meta: PAGES_META, sql: pagesSql, namesSql: pagesNamesSql,
                     makeWriter: pagesWriter };

// ---------------------------------------------------------------- timed-launch feeds (docs/TL_SPEC.md §3)

/* TL_Funnel_Report_v2 is the timed launches' event table: the shape of
 * LE_Funnel_Report (page views, session starts, signups and purchases, one row
 * per event since 2019, the customer's address on signed-in rows) for the 83
 * launches typed Timed. The two feeds here are the LE pair again, under the
 * same personal-data rule and through the same incremental machinery:
 *   sources/tl_events.csv    the conversion events, signup and purchase (200k
 *                            rows all time, measured 1 October 2026), with the
 *                            pseudonymous account id, the pieces and the flags.
 *                            The query names every column it takes, user_email
 *                            is never among them, every cell is scanned before
 *                            it is written. The Shopify order id stays behind
 *                            as the LE feed leaves it behind: a window's units
 *                            are joined to their purchase events inside
 *                            BigQuery (the orders feed), so no order id travels
 *   sources/tl_browsing.csv  sessions and page views per channel x day x
 *                            release, counted inside BigQuery as the LE browsing
 *                            feed is, and by the hour (event_hour, UTC) from two
 *                            days before a launch's window opens to nine days
 *                            after it: the in-window state reads the hours, the
 *                            rest of the history stays daily (82k hourly rows
 *                            beside 180k daily; every hour everywhere would be
 *                            531k rows for nothing a page shows)
 * Both run from BQ_TL_SINCE (every completed launch: the TL panel is what the
 * history is for), carry the rename check, and merge on event_date, which the
 * events feed writes ISO like le_events.csv and the browsing feed DD/MM/YYYY
 * like le_browsing.csv (scanLocal reads either). */
const TL_EVENTS = path.join(SOURCES, "tl_events.csv");
const TL_EVENTS_META = path.join(SOURCES, "tl_events.meta.json");
const TL_BROWSING = path.join(SOURCES, "tl_browsing.csv");
const TL_BROWSING_META = path.join(SOURCES, "tl_browsing.meta.json");
const TL_EVENT_ROW_FILTER = "event_name IN ('signup', 'purchase')";
// dropped on purpose, as for the LE feed: user_email, user_pseudo_id,
// ga_session_id, customer_id, subscription_id, the Shopify order id and name,
// page URLs, titles, slugs and utm strings
const TL_EVENT_COLUMNS = [
  "event_timestamp", "event_date", "event_name", "aa_account_id",
  "simple_release_name", "release_name", "launch_type", "launch_date", "announcement_date",
  "campaign_stage", "days_since_announcement", "days_until_launch",
  "pct_days_since_announcement", "pct_days_until_launch",
  "aa_subscription_type", "pre_post_launch_signup", "converted_signup",
  "pre_post_launch_purchase", "order_type", "order_source_type", "pr_order", "cancelled_order",
  "order_products", "order_pieces", "purchase_with_signup",
  "session_default_channel_group", "AA_session_custom_channel_group", "campaign_id",
  "session_default_channel_group_split_touch", "AA_session_custom_channel_group_split_touch",
  "page_view_page_locale", "purchase_page_locale",
];
const TL_EVENT_HEADER = TL_EVENT_COLUMNS.concat([EVENT_ACCOUNT_COLUMN]);
for (const c of TL_EVENT_HEADER) {
  if (!IDENT.test(c)) throw new Error(`TL events column "${c}" is not a plain identifier`);
  if (FORBIDDEN_COLUMNS.includes(c)) throw new Error(`TL events column list must not include ${c}`);
}
function tlEventsSql() {
  const cols = TL_EVENT_COLUMNS.map((c) => `\`${c}\``).concat([`${ACCOUNT_KNOWN_SQL} AS \`${EVENT_ACCOUNT_COLUMN}\``]);
  const sql = `WITH ${accountCtes(TL_TABLE, TL_EVENT_ROW_FILTER)}\n` +
    `SELECT ${cols.join(", ")}\nFROM \`${PROJECT}.${DATASET}.${TL_TABLE}\`\n` +
    "LEFT JOIN acct ON acct_id = aa_account_id\n" +
    "LEFT JOIN first_touch ON ft_release = simple_release_name AND ft_account = aa_account_id\n" +
    `WHERE ${TL_EVENT_ROW_FILTER} AND event_date >= @since\nORDER BY event_date, event_timestamp`;
  for (const f of FORBIDDEN_COLUMNS) {
    if (sql.toLowerCase().includes(f)) throw new Error(`TL events query must not mention ${f}`);
  }
  if (/select\s+\*|\.\*/i.test(sql)) throw new Error("TL events query must name every column it takes");
  return sql;
}
function tlEventsNamesSql() {
  return `SELECT DISTINCT simple_release_name FROM \`${PROJECT}.${DATASET}.${TL_TABLE}\`\n` +
    `WHERE ${TL_EVENT_ROW_FILTER} AND event_date >= @since AND event_date < @before AND simple_release_name IS NOT NULL`;
}
const tlEventsWriter = eventsWriterFor(TL_EVENT_HEADER, "TL events");
const TL_EVENTS_FEED = { label: "TL events", file: TL_EVENTS, meta: TL_EVENTS_META, sql: tlEventsSql, namesSql: tlEventsNamesSql,
                         makeWriter: tlEventsWriter, since: TL_SINCE };

// the hour is kept from this many days before the window opens (the feed's
// launch_date, a timestamp) to this many after: the early access that opens
// the day before the public window (measured 1 October 2026: Gregory
// Crewdson's sales began 25 hours before the feed's launch_date), a 7-day
// window and its settling day
const TL_HOUR_DAYS_BEFORE = 2, TL_HOUR_DAYS_AFTER = 9;
const TL_BROWSING_HEADER = BROWSING_KEYS.concat(["event_hour", "Sessions_Total", "Page_Views_Total"]);
function tlBrowsingSql() {
  const keys = BROWSING_KEYS.map((c) => `\`${c}\``).join(", ");
  const hour = `IF(launch_date IS NOT NULL AND event_timestamp >= TIMESTAMP_SUB(launch_date, INTERVAL ${TL_HOUR_DAYS_BEFORE} DAY)\n` +
    `       AND event_timestamp < TIMESTAMP_ADD(launch_date, INTERVAL ${TL_HOUR_DAYS_AFTER} DAY),\n` +
    "     FORMAT_TIMESTAMP('%Y-%m-%dT%H:00:00Z', event_timestamp), NULL)";
  const sql = `SELECT ${keys},\n  ${hour} AS event_hour,\n` +
    `  COUNTIF(event_name = 'session_start') AS Sessions_Total,\n` +
    `  COUNTIF(event_name = 'page_view') AS Page_Views_Total\n` +
    `FROM \`${PROJECT}.${DATASET}.${TL_TABLE}\`\n` +
    `WHERE event_name IN ('page_view', 'session_start') AND event_date >= @since\n` +
    `GROUP BY ${BROWSING_KEYS.map((_, i) => i + 1).concat([BROWSING_KEYS.length + 1]).join(", ")}\nORDER BY event_date`;
  for (const f of FORBIDDEN_COLUMNS) {
    if (sql.toLowerCase().includes(f)) throw new Error(`TL browsing query must not mention ${f}`);
  }
  return sql;
}
function tlBrowsingNamesSql() {
  return `SELECT DISTINCT simple_release_name FROM \`${PROJECT}.${DATASET}.${TL_TABLE}\`\n` +
    "WHERE event_name IN ('page_view', 'session_start') AND event_date >= @since AND event_date < @before\n" +
    "  AND simple_release_name IS NOT NULL";
}
const tlBrowsingWriter = browsingWriterFor(TL_BROWSING_HEADER, "TL browsing");
const TL_BROWSING_FEED = { label: "TL browsing", file: TL_BROWSING, meta: TL_BROWSING_META, sql: tlBrowsingSql, namesSql: tlBrowsingNamesSql,
                           makeWriter: tlBrowsingWriter, since: TL_SINCE };

// ---------------------------------------------------------------- local file

// the date a local row carries, as ISO: DD/MM/YYYY (the export and the
// browsing feeds) or YYYY-MM-DD (the event feeds)
const isoDate = (s) => {
  const v = String(s || "").trim();
  let m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(v);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
};
function isoMinusDays(iso, days) {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}
// FNV-1a; per-day sums of line hashes give an order-independent fingerprint
function fnv(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h;
}
class DayFingerprints {
  constructor() { this.days = new Map(); }
  add(iso, line) {
    const d = this.days.get(iso) || { n: 0, h: 0 };
    d.n++; d.h = (d.h + fnv(line)) >>> 0;
    this.days.set(iso, d);
  }
  /* days present in `this` (the local file) before `cutoff` that differ in
   * `other` (the fresh pull) - or are missing from it */
  changedBefore(other, cutoff) {
    const out = [];
    for (const [iso, d] of this.days) {
      if (iso >= cutoff) continue;
      const o = other.days.get(iso);
      if (!o || o.n !== d.n || o.h !== d.h) out.push(iso);
    }
    return out.sort();
  }
}

function readMeta(file = META) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}
function writeMeta(m, file = META) {
  fs.writeFileSync(file + ".tmp", JSON.stringify(m, null, 1));
  fs.renameSync(file + ".tmp", file);
}

/* Streams the local funnel CSV line by line: onLine(line, iso, cells) per data row.
 * Resolves to { header: string[], rows }. Lines are parsed with the same CSV
 * rules the writer used, so a quoted comma in a release name is safe. */
async function scanLocal(file, onLine) {
  const { parseCsv } = require("./sheets");
  const rl = readline.createInterface({ input: fs.createReadStream(file, "utf8"), crlfDelay: Infinity });
  let header = null, di = -1, rows = 0;
  for await (const line of rl) {
    if (header === null) {
      header = parseCsv(line)[0] || [];
      di = header.indexOf("event_date");
      continue;
    }
    if (!line) continue;
    const cells = parseCsv(line)[0] || [];
    rows++;
    onLine(line, isoDate(cells[di]), cells);
  }
  return { header, rows };
}

/* How many rows a local file holds: its non-empty lines, less the header.
 * Read a megabyte at a time, so the count costs no memory however long the
 * file. It once read the whole file into one string and split it into its
 * lines: on the ~460k-row funnel that briefly held more than the server's
 * heap had spare, and the hourly refresh died out of memory 12-15 seconds in
 * (21 times between 12 and 30 November 2026, each a moment of 502s). */
function existingRows(file) {
  let fd;
  try { fd = fs.openSync(file, "r"); } catch { return 0; }
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    let lines = 0, open = false, n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      const chunk = n === buf.length ? buf : buf.subarray(0, n);
      let at = 0;
      for (;;) {
        const nl = chunk.indexOf(10, at);
        if (nl === -1) { if (at < n) open = true; break; }
        if (nl > at || open) lines++;
        open = false;
        at = nl + 1;
      }
    }
    if (open) lines++;
    return Math.max(lines - 1, 0);   // header line does not count
  } catch { return 0; } finally { fs.closeSync(fd); }
}

/* Refuse to replace a longer history with a shorter one. The 50k sheet cap
 * caused exactly this failure silently; a mis-set BQ_SINCE would too. */
function guardShrink(label, got, file) {
  const had = existingRows(file);
  if (had > 200 && got < had * 0.5 && process.env.BQ_ALLOW_SHRINK !== "1") {
    throw new Error(`${label} came back with ${got} rows but ${path.basename(file)} already has ` +
      `${had} - refusing to shorten the history. Check BQ_SINCE (currently ${SINCE}), ` +
      "or set BQ_ALLOW_SHRINK=1 if the cut is intended.");
  }
}

// ---------------------------------------------------------------- streaming to disk

class Tmp {
  constructor(dest, write) {
    this.path = dest + ".tmp";
    this.fd = null;
    this.buf = [];
    if (write) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      this.fd = fs.openSync(this.path, "w");
    }
  }
  line(s) { if (this.fd !== null) { this.buf.push(s); if (this.buf.length >= 2000) this.flush(); } }
  flush() { if (this.fd !== null && this.buf.length) { fs.writeSync(this.fd, this.buf.join("\n") + "\n"); this.buf = []; } }
  close() { this.flush(); if (this.fd !== null) { fs.closeSync(this.fd); this.fd = null; } }
  discard() { try { this.close(); } catch {} try { fs.unlinkSync(this.path); } catch {} }
  commit(dest) { this.close(); if (fs.existsSync(this.path)) fs.renameSync(this.path, dest); }
}

class HeaderChanged extends Error {}
class NamesChanged extends Error {}

/* The rename check. An incremental pull keeps the local rows older than the
 * overlap as they are, so a release renamed or removed upstream keeps its old
 * name on them, the funnel seems to carry both names, and the build lists the
 * release twice (Roy Lichtenstein Estate's quarter, corrected upstream from
 * 2027 Q4 to 2026 Q4, sat in the sidebar as two rows on 30 September 2026).
 * Two readings, both answered with a full pull:
 *   - renamedOutsideOverlap: a name that stood in the local overlap rows and
 *     still stands in the kept rows, but that the re-pull no longer carries,
 *     went at once. Free: the names are read off the rows already streamed. A
 *     release wholly inside the overlap is re-pulled whole and never listed here;
 *   - namesMissingUpstream: the kept rows' names against upstream's names in
 *     the rows before the overlap (releaseNames), for a release renamed with
 *     no row in the overlap; once every NAMES_CHECK_HOURS (namesCheckDue),
 *     since the query scans a column of the event table. */
function renamedOutsideOverlap(keptNames, overlapNames, pulledNames) {
  return [...overlapNames].filter((n) => n && keptNames.has(n) && !pulledNames.has(n)).sort();
}
function namesMissingUpstream(keptNames, upstreamNames) {
  return [...keptNames].filter((n) => n && !upstreamNames.has(n)).sort();
}
function namesCheckDue(meta, nowIso, hours = NAMES_CHECK_HOURS) {
  const at = meta && meta.namesCheckedAt ? Date.parse(meta.namesCheckedAt) : NaN;
  return !Number.isFinite(at) || Date.parse(nowIso) - at >= hours * 3600 * 1000;
}
function describeNames(names, what) {
  const shown = names.slice(0, 3).map((n) => `"${n}"`).join(", ") + (names.length > 3 ? ` and ${names.length - 3} more` : "");
  return `${names.length} release name${names.length === 1 ? "" : "s"} ${what} ${names.length === 1 ? "it" : "them"} (${shown})` +
    ` - renamed or removed upstream outside the ${OVERLAP_DAYS}-day overlap`;
}
/* The release names upstream in the feed's rows older than `before`, and the
 * bytes the query scanned (0.03 GB on the export, 0.6 GB on the event table,
 * measured 30 September 2026). */
async function releaseNames(token, feed, before) {
  const names = new Set();
  const q = await query(token, feed.namesSql(), { since: { type: "DATE", value: feed.since || SINCE }, before: { type: "DATE", value: before } }, {
    onRows(rows) { for (const r of rows) { const n = String((r && r[0]) ?? "").trim(); if (n) names.add(n); } },
  });
  return { names, bytes: q.bytes };
}

/* Streams one table through a row converter into `tmp`. onRow(line, iso,
 * cells) is called per kept row (for fingerprints, the max date and the
 * release names). expectHeader, when
 * given, is the local file's column list: a different set from BigQuery means
 * the local rows cannot be merged with the new ones (HeaderChanged). */
async function streamTable(token, sql, since, makeWriter, tmp, { onRow, expectHeader } = {}) {
  const { normDate } = require("./sheets");
  let writer = null, kept = 0;
  const q = await query(token, sql, { since: { type: "DATE", value: since } }, {
    onHeader(header) {
      writer = makeWriter(header);   // throws if the columns are not what build.py needs
      if (expectHeader && (header.length !== expectHeader.length || header.some((h, i) => h !== expectHeader[i]))) {
        throw new HeaderChanged(`columns changed upstream (${header.length} vs ${expectHeader.length} locally)`);
      }
      tmp.line(writer.header);
    },
    onRows(rows) {
      for (const r of rows) {
        const line = writer.row(r);
        if (line === null) continue;
        kept++;
        tmp.line(line);
        if (onRow) {
          const d = writer.dateIndex >= 0 ? normDate(r[writer.dateIndex]) : null;
          onRow(line, d ? `${d[0]}-${String(d[1]).padStart(2, "0")}-${String(d[2]).padStart(2, "0")}` : null, r);
        }
      }
    },
  });
  tmp.flush();
  return { header: q.header, rows: kept, dropped: writer ? writer.dropped : 0, bytes: q.bytes, cached: q.cached };
}

// ---------------------------------------------------------------- pull

/* A feed pulled incrementally: { label, file, meta, sql, namesSql, makeWriter,
 * since? }. The funnel export and the browsing counts are the first two
 * instances, the TL pair the others; all are keyed by event_date (DD/MM/YYYY
 * or ISO, isoDate), and merged on the same overlap rules. A feed with its own
 * `since` runs from there instead of BQ_SINCE. */
const FUNNEL_FEED = {
  label: "funnel", file: ACROSS_TIME, meta: META, sql: funnelSql, namesSql: funnelNamesSql,
  makeWriter: (h) => require("./sheets").acrossTimeWriter(h),
};

/* Decides full vs incremental for a feed. Returns { mode, reason, meta }. */
function plan(full, feed = FUNNEL_FEED) {
  const since = feed.since || SINCE;
  const meta = readMeta(feed.meta);
  const usable = meta && meta.since === since && meta.maxDate && Array.isArray(meta.header) && fs.existsSync(feed.file);
  if (full) return { mode: "full", reason: "requested", meta };
  if (!meta) return { mode: "full", reason: "no record of a previous pull", meta: null };
  if (!fs.existsSync(feed.file)) return { mode: "full", reason: "local file missing", meta: null };
  if (meta.since !== since) return { mode: "full", reason: `${feed.since ? "the feed's start" : "BQ_SINCE"} changed (${meta.since} -> ${since})`, meta: null };
  if (!usable) return { mode: "full", reason: "previous pull record unreadable", meta: null };
  const ageDays = (Date.now() - Date.parse(meta.fullAt || 0)) / 86400000;
  if (!(ageDays < FULL_EVERY_DAYS)) return { mode: "full", reason: `last full pull ${Math.floor(ageDays)} days ago`, meta };
  return { mode: "incremental", reason: null, meta };
}

async function pullIncremental(token, write, full, feed) {
  let { mode, reason, meta } = plan(full, feed);
  const now = new Date().toISOString();
  const since = feed.since || SINCE;

  // ---- incremental: BigQuery rows from the overlap start, then the local
  // rows older than that. Order in the file does not matter to pandas.
  if (mode === "incremental") {
    const fromRaw = isoMinusDays(meta.maxDate, OVERLAP_DAYS);
    const from = fromRaw < since ? since : fromRaw;
    const tmp = new Tmp(feed.file, write);
    // the release names on each side of the overlap, for the rename check:
    // the rows kept from the local file, the local rows the pull replaces, and
    // the rows pulled (renamedOutsideOverlap)
    const ni = Array.isArray(meta.header) ? meta.header.indexOf("simple_release_name") : -1;
    const nameOf = (cells) => (ni >= 0 && cells ? String(cells[ni] ?? "").trim() : "");
    const keptNames = new Set(), overlapNames = new Set(), pulledNames = new Set();
    let namesCheckedAt = meta.namesCheckedAt || null, namesBytes = 0;
    try {
      let maxDate = "";
      const bq = await streamTable(token, feed.sql(), from, feed.makeWriter, tmp, {
        expectHeader: meta.header,
        onRow(_line, iso, cells) {
          if (iso && iso > maxDate) maxDate = iso;
          const n = nameOf(cells); if (n) pulledNames.add(n);
        },
      });
      let keptLocal = 0, localOverlap = 0;
      await scanLocal(feed.file, (line, iso, cells) => {
        const n = nameOf(cells);
        if (iso && iso < from) { keptLocal++; tmp.line(line); if (n) keptNames.add(n); }
        else { localOverlap++; if (iso && n) overlapNames.add(n); }
      });
      // an empty or thin overlap pull is upstream failing, not history ending -
      // writing it would delete the last OVERLAP_DAYS of good data
      if (bq.rows < Math.max(50, localOverlap * 0.5)) {
        throw new Error(`incremental ${feed.label} pull returned ${bq.rows} rows for the last ${OVERLAP_DAYS} days ` +
          `where the local file has ${localOverlap} - not overwriting`);
      }
      // a release renamed or removed upstream outside the overlap would keep
      // its old name on the kept rows and be listed twice: a full pull instead
      const vanished = renamedOutsideOverlap(keptNames, overlapNames, pulledNames);
      if (vanished.length) {
        throw new NamesChanged(describeNames(vanished, `left the last ${OVERLAP_DAYS} days upstream while older local rows still carry`));
      }
      if (ni >= 0 && keptNames.size && feed.namesSql && namesCheckDue(meta, now)) {
        const upstream = await releaseNames(token, feed, from);
        namesBytes = upstream.bytes;
        const gone = namesMissingUpstream(keptNames, upstream.names);
        if (gone.length) {
          throw new NamesChanged(describeNames(gone, "upstream no longer has before the overlap, where older local rows still carry"));
        }
        namesCheckedAt = now;
      }
      const total = bq.rows + keptLocal;
      const before = existingRows(feed.file);
      if (write) {
        tmp.commit(feed.file);
        writeMeta({ ...meta, maxDate: maxDate || meta.maxDate, rows: total, pulledAt: now, mode, namesCheckedAt }, feed.meta);
      } else tmp.discard();
      const fullAge = Math.floor((Date.now() - Date.parse(meta.fullAt)) / 86400000);
      return {
        rows: total, bytes: bq.bytes + namesBytes, cached: bq.cached, dropped: bq.dropped, mode,
        note: `${feed.label} ${total} rows (${total - before >= 0 ? "+" : ""}${total - before} since last refresh; ` +
          `${bq.rows} re-pulled over the last ${OVERLAP_DAYS} days, last full pull ${fullAge}d ago` +
          `${namesCheckedAt === now ? ", release names agree with upstream" : ""})`,
      };
    } catch (e) {
      tmp.discard();
      if (e instanceof NamesChanged) {
        mode = "full"; reason = e.message;   // fall through to a full pull; the fingerprints below say what moved
      } else if (e instanceof HeaderChanged) {
        mode = "full"; reason = e.message; meta = null;   // fall through to a full pull
      } else throw e;
    }
  }

  // ---- full: everything from SINCE. If the local file came from BigQuery,
  // fingerprint it first so the pull can say what changed outside the overlap.
  const local = meta ? new DayFingerprints() : null;
  if (local) await scanLocal(feed.file, (line, iso) => { if (iso) local.add(iso, line); });
  const fresh = new DayFingerprints();
  let maxDate = "";
  const tmp = new Tmp(feed.file, write);
  let bq;
  try {
    bq = await streamTable(token, feed.sql(), since, feed.makeWriter, tmp, {
      onRow(line, iso) { if (iso) { fresh.add(iso, line); if (iso > maxDate) maxDate = iso; } },
    });
    if (bq.rows < 100) throw new Error(`${feed.label} query returned ${bq.rows} rows - not overwriting`);
    guardShrink(`${feed.label} query`, bq.rows, feed.file);
  } catch (e) { tmp.discard(); throw e; }

  let restated = "";
  if (local && maxDate) {
    const changed = local.changedBefore(fresh, isoMinusDays(maxDate, OVERLAP_DAYS));
    restated = changed.length
      ? `; ${changed.length} day${changed.length === 1 ? "" : "s"} older than the ${OVERLAP_DAYS}-day overlap ` +
        `changed upstream (oldest ${changed[0]})`
      : `; nothing older than the ${OVERLAP_DAYS}-day overlap changed`;
  }
  if (write) {
    tmp.commit(feed.file);
    writeMeta({ since, header: bq.header, maxDate, rows: bq.rows, fullAt: now, pulledAt: now, namesCheckedAt: now, mode: "full" }, feed.meta);
  } else tmp.discard();
  return {
    rows: bq.rows, bytes: bq.bytes, cached: bq.cached, dropped: bq.dropped, mode: "full",
    note: `${feed.label} ${bq.rows} rows (full pull: ${reason}${restated})`,
  };
}

const pullFunnel = (token, write, full) => pullIncremental(token, write, full, FUNNEL_FEED);

/* Pulls the funnel table (incrementally where it can) and the spend table
 * when the account can see it, and (unless write=false) replaces the CSVs
 * atomically. Spend is small and always pulled in full.
 *
 * The funnel table is required - it is the dashboard. Spend is optional on
 * purpose: a service account can easily be granted one dataset and not the
 * other, and losing paid spend is not a reason to also lose the funnel. When
 * spend is denied the previous data/spend_daily.csv keeps serving and the
 * summary says so, rather than the whole refresh failing with a 403.
 *
 * Resolves to { funnelRows, spendRows (null when not written), mode, summary }. */
async function pull({ write = true, full = false, events = true, only = null } = {}) {
  const sa = configured();
  if (!sa) return null;
  const token = await accessToken(sa, "bigquery");
  const { spendWriter } = require("./sheets");
  if (events === "only") only = "events";   // the CLI's --events / --browsing: one feed alone
  const skip = (name) => only !== null && only !== name;

  const funnel = skip("funnel") ? null : await pullFunnel(token, write, full);

  let spend = null, spendNote;
  if (skip("spend")) {
    spendNote = `spend not pulled (--${only})`;
  } else if (process.env.BQ_SPEND === "off") {
    spendNote = "spend skipped (BQ_SPEND=off)";
  } else {
    const tmp = new Tmp(SPEND_DAILY, write);
    try {
      spend = await streamTable(token, spendSql(), SINCE, spendWriter, tmp);
      guardShrink("spend query", spend.rows, SPEND_DAILY);
      if (write) tmp.commit(SPEND_DAILY); else tmp.discard();
      spendNote = `spend ${spend.rows} rows`;
    } catch (e) {
      tmp.discard();
      spend = null;
      // keep the note short - the full 403 is long and this goes in the header tooltip
      spendNote = `spend unavailable, keeping the last file (${String(e.message || e)
        .replace(/\s+/g, " ").slice(0, 120)})`;
    }
  }

  // orders and drafts by product, and the product each draw sold: two
  // aggregate queries into two small files, optional like spend
  let orders = null, ordersNote;
  if (skip("orders")) {
    ordersNote = `orders not pulled (--${only})`;
  } else if (process.env.BQ_ORDERS === "off") {
    ordersNote = "orders skipped (BQ_ORDERS=off)";
  } else {
    const t1 = new Tmp(ORDERS_BY_PRODUCT, write), t2 = new Tmp(DRAW_PRODUCTS, write), t3 = new Tmp(UNITS_PAID, write);
    const t5 = new Tmp(UNITS_BY_COUNTRY, write);
    try {
      const a = await streamTable(token, ordersSql(), SINCE, passthroughWriter(ORDERS_HEADER, "orders"), t1);
      if (a.rows < 10) throw new Error(`orders query returned ${a.rows} rows - not overwriting`);
      guardShrink("orders query", a.rows, ORDERS_BY_PRODUCT);
      // the draws: the query gives the evidence, the pairing is made here
      // over each release's draws together and written a row per draw
      const evidence = [];
      const b = await streamTable(token, drawProductsSql(), SINCE, drawEvidenceWriter(evidence), t2);
      const paired = pairDraws(evidence);
      for (const r of paired) t2.line(drawProductLine(r));
      // the units a page counts, by day and channel: the same paid lines, so
      // the three files are written together or not at all
      const c = await streamTable(token, unitsPaidSql(), SINCE, passthroughWriter(UNITS_PAID_HEADER, "units paid"), t3);
      if (c.rows < 10) throw new Error(`units paid query returned ${c.rows} rows - not overwriting`);
      guardShrink("units paid query", c.rows, UNITS_PAID);
      // the same paid lines by the country they ship to, written with them
      const g = await streamTable(token, unitsByCountrySql(), SINCE, passthroughWriter(UNITS_BY_COUNTRY_HEADER, "units by country"), t5);
      if (g.rows < 10) throw new Error(`units by country query returned ${g.rows} rows - not overwriting`);
      // the claims still landing, from the same moment as the orders: a file
      // from another moment would count a sale twice, so when its query fails
      // the file is written empty (no claims) rather than kept
      const t4 = new Tmp(DRAW_CLAIMS, write);
      let claims = 0, claimsNote = "";
      try {
        const d = await streamTable(token, drawClaimsSql(), SINCE, drawClaimsWriter(paired), t4);
        claims = d.rows;
      } catch (e) {
        t4.discard();
        claimsNote = ` (claims in flight unavailable, none counted: ${String(e.message || e).replace(/\s+/g, " ").slice(0, 100)})`;
      }
      if (write) {
        t1.commit(ORDERS_BY_PRODUCT); t2.commit(DRAW_PRODUCTS); t3.commit(UNITS_PAID); t5.commit(UNITS_BY_COUNTRY);
        if (claimsNote) fs.writeFileSync(DRAW_CLAIMS, DRAW_CLAIMS_HEADER.join(",") + "\n"); else t4.commit(DRAW_CLAIMS);
      } else { t1.discard(); t2.discard(); t3.discard(); t4.discard(); t5.discard(); }
      orders = { rows: a.rows, draws: paired.length, units: c.rows, countries: g.rows, claims, bytes: a.bytes + b.bytes + c.bytes + g.bytes, cached: a.cached && b.cached && c.cached && g.cached };
      ordersNote = `orders ${a.rows} products, ${paired.length} draws named, ${c.rows} unit rows by day and channel, ${g.rows} by country, ${claims} draw(s) with claims in flight${claimsNote}`;
    } catch (e) {
      t1.discard(); t2.discard(); t3.discard(); t5.discard();
      ordersNote = `orders unavailable, keeping the last files (${String(e.message || e).replace(/\s+/g, " ").slice(0, 160)})`;
    }
  }

  // the event-level feed: optional like spend, and a failure of its guards is
  // reported, never worked around - the previous (clean) file keeps serving
  let ev = null, eventsNote;
  if (skip("events")) {
    eventsNote = `events not pulled (--${only})`;
  } else if (events === false || process.env.BQ_EVENTS === "off") {
    eventsNote = "events skipped (BQ_EVENTS=off)";
  } else {
    const tmp = new Tmp(LE_EVENTS, write);
    try {
      ev = await streamTable(token, eventsSql(), EVENTS_SINCE, eventsWriter, tmp);
      if (ev.rows < 100) throw new Error(`events query returned ${ev.rows} rows - not overwriting`);
      guardShrink("events query", ev.rows, LE_EVENTS);
      if (write) tmp.commit(LE_EVENTS); else tmp.discard();
      eventsNote = `events ${ev.rows} rows (conversion events since ${EVENTS_SINCE}, ${EVENT_HEADER.length} columns, no address column)`;
    } catch (e) {
      tmp.discard();
      ev = null;
      eventsNote = `events unavailable, keeping the last file (${String(e.message || e).replace(/\s+/g, " ").slice(0, 160)})`;
    }
  }

  // the browsing counts: incremental like the funnel, optional like spend
  let br = null, browsingNote;
  if (skip("browsing")) {
    browsingNote = `browsing not pulled (--${only})`;
  } else if (process.env.BQ_BROWSING === "off" || process.env.BQ_EVENTS === "off") {
    browsingNote = "browsing skipped (BQ_BROWSING=off)";
  } else {
    try {
      br = await pullIncremental(token, write, full, BROWSING_FEED);
      browsingNote = br.note;
    } catch (e) {
      browsingNote = `browsing unavailable, keeping the last file (${String(e.message || e).replace(/\s+/g, " ").slice(0, 160)})`;
    }
  }

  // the sessions through the pages (the Page funnel card): incremental like
  // the browsing feed, optional like spend
  let pg = null, pagesNote;
  if (skip("pages")) {
    pagesNote = `pages not pulled (--${only})`;
  } else if (process.env.BQ_PAGES === "off" || process.env.BQ_EVENTS === "off") {
    pagesNote = "pages skipped (BQ_PAGES=off)";
  } else {
    try {
      pg = await pullIncremental(token, write, full, PAGES_FEED);
      pagesNote = pg.note;
    } catch (e) {
      pagesNote = `pages unavailable, keeping the last file (${String(e.message || e).replace(/\s+/g, " ").slice(0, 160)})`;
    }
  }

  // the timed launches' pair: incremental like the browsing feed, optional
  // like spend, each file kept when its pull fails
  let tl = null, tlNote;
  if (skip("tl")) {
    tlNote = `TL not pulled (--${only})`;
  } else if (process.env.BQ_TL === "off" || process.env.BQ_EVENTS === "off") {
    tlNote = "TL skipped (BQ_TL=off)";
  } else {
    const notes = [];
    for (const feed of [TL_EVENTS_FEED, TL_BROWSING_FEED]) {
      try {
        const r = await pullIncremental(token, write, full, feed);
        notes.push(r.note);
        tl = { rows: (tl ? tl.rows : 0) + r.rows, bytes: (tl ? tl.bytes : 0) + r.bytes, cached: (tl ? tl.cached : true) && r.cached,
               events: feed === TL_EVENTS_FEED ? r.rows : (tl ? tl.events : null) };
      } catch (e) {
        notes.push(`${feed.label} unavailable, keeping the last file (${String(e.message || e).replace(/\s+/g, " ").slice(0, 160)})`);
      }
    }
    // the windows hour by hour from the orders table, and the buyers: two
    // small files written together, kept as they were when a query fails
    if (process.env.BQ_ORDERS !== "off") {
      const t1 = new Tmp(TL_UNITS, write), t2 = new Tmp(TL_BUYERS, write);
      try {
        const a = await streamTable(token, tlUnitsSql(), SINCE, passthroughWriter(TL_UNITS_HEADER, "TL units"), t1);
        if (a.rows < 10) throw new Error(`TL units query returned ${a.rows} rows - not overwriting`);
        guardShrink("TL units query", a.rows, TL_UNITS);
        const b = await streamTable(token, tlBuyersSql(), SINCE, passthroughWriter(TL_BUYERS_HEADER, "TL buyers"), t2);
        if (write) { t1.commit(TL_UNITS); t2.commit(TL_BUYERS); } else { t1.discard(); t2.discard(); }
        notes.push(`TL orders ${a.rows} hour rows, ${b.rows} releases' buyers`);
        tl = { rows: (tl ? tl.rows : 0), bytes: (tl ? tl.bytes : 0) + a.bytes + b.bytes, cached: (tl ? tl.cached : true) && a.cached && b.cached, events: tl ? tl.events : null };
      } catch (e) {
        t1.discard(); t2.discard();
        notes.push(`TL orders unavailable, keeping the last files (${String(e.message || e).replace(/\s+/g, " ").slice(0, 160)})`);
      }
    }
    // the signups by the work they were for (the session's product page): one
    // aggregate file, kept as it was when the query fails
    {
      const t3 = new Tmp(TL_SIGNUP_PRODUCTS, write);
      try {
        const c = await streamTable(token, tlSignupProductsSql(), SINCE, passthroughWriter(TL_SIGNUP_PRODUCTS_HEADER, "TL signup products"), t3);
        if (c.rows < 10) throw new Error(`TL signup products query returned ${c.rows} rows - not overwriting`);
        guardShrink("TL signup products query", c.rows, TL_SIGNUP_PRODUCTS);
        if (write) t3.commit(TL_SIGNUP_PRODUCTS); else t3.discard();
        notes.push(`TL signups by product ${c.rows} rows`);
        tl = { rows: (tl ? tl.rows : 0), bytes: (tl ? tl.bytes : 0) + c.bytes, cached: (tl ? tl.cached : true) && c.cached, events: tl ? tl.events : null };
      } catch (e) {
        t3.discard();
        notes.push(`TL signups by product unavailable, keeping the last file (${String(e.message || e).replace(/\s+/g, " ").slice(0, 160)})`);
      }
    }
    tlNote = notes.join(", ");
  }

  const parts = [funnel, spend, orders, ev, br, pg, tl].filter(Boolean);
  const bytes = parts.reduce((n, x) => n + x.bytes, 0);
  const gb = (bytes / 1e9).toFixed(2);
  const cached = parts.every((x) => x.cached) ? ", cache hit" : "";
  const dropped = funnel && funnel.dropped ? `, ${funnel.dropped} undated rows dropped` : "";
  const funnelNote = funnel ? `${funnel.note}${dropped}, ` : "";
  return {
    funnelRows: funnel ? funnel.rows : null, spendRows: spend ? spend.rows : null,
    ordersRows: orders ? orders.rows : null,
    eventsRows: ev ? ev.rows : null, browsingRows: br ? br.rows : null, pagesRows: pg ? pg.rows : null, tlRows: tl ? tl.rows : null,
    mode: funnel ? funnel.mode : (only || "events"),
    summary: `${funnelNote}${spendNote}, ${ordersNote}, ${eventsNote}, ${browsingNote}, ${pagesNote}, ${tlNote}, since ${SINCE} ` +
      `(${gb} GB scanned${cached}, ${sa._env})`,
  };
}

module.exports = {
  pull, configured, query, plan, PROJECT, DATASET, SINCE, OVERLAP_DAYS, FULL_EVERY_DAYS, NAMES_CHECK_HOURS,
  renamedOutsideOverlap, namesMissingUpstream, namesCheckDue, describeNames, funnelNamesSql, browsingNamesSql,
  SOURCES, ACROSS_TIME, SPEND_DAILY, META, ORDERS_BY_PRODUCT, DRAW_PRODUCTS, ORDERS_HEADER, DRAW_PRODUCTS_HEADER, ordersSql, drawProductsSql,
  DRAW_CLAIMS, DRAW_CLAIMS_HEADER, drawClaimsSql, DRAW_EVIDENCE_HEADER, drawEvidenceWriter, drawClaimsWriter, drawProductLine,
  UNITS_PAID, UNITS_PAID_HEADER, unitsPaidSql, orderLinesCtes,
  UNITS_BY_COUNTRY, UNITS_BY_COUNTRY_HEADER, unitsByCountrySql,
  LE_EVENTS, EVENTS_TABLE, EVENTS_SINCE, EVENT_COLUMNS, EVENT_HEADER, FORBIDDEN_COLUMNS, eventsSql, eventsWriter,
  LE_BROWSING, BROWSING_META, BROWSING_HEADER, browsingSql, browsingWriter, pullIncremental, FUNNEL_FEED, BROWSING_FEED,
  LE_PAGES, PAGES_META, PAGES_HEADER, PAGES_COUNTS, pagesSql, pagesNamesSql, pagesWriter, PAGES_FEED,
  TL_TABLE, TL_SINCE, TL_EVENTS, TL_EVENTS_META, TL_EVENT_COLUMNS, TL_EVENT_HEADER, tlEventsSql, tlEventsNamesSql, tlEventsWriter, TL_EVENTS_FEED,
  TL_BROWSING, TL_BROWSING_META, TL_BROWSING_HEADER, TL_HOUR_DAYS_BEFORE, TL_HOUR_DAYS_AFTER, tlBrowsingSql, tlBrowsingNamesSql, tlBrowsingWriter, TL_BROWSING_FEED,
  TL_UNITS, TL_UNITS_HEADER, TL_BUYERS, TL_BUYERS_HEADER, TL_BAND_DAYS_BEFORE, TL_BAND_DAYS_AFTER, tlUnitsSql, tlBuyersSql,
  TL_SIGNUP_PRODUCTS, TL_SIGNUP_PRODUCTS_HEADER, tlSignupProductsSql,
  isoDate, eventsWriterFor, browsingWriterFor,
  PiiDetected, contactKeySql, contactKeyParams, piiCheckHeader, piiCheckRows,
  schema, listSchema, schemaText, tableInfo, KNOWN_TABLES,
};

// ---- CLI: `node server/bigquery.js` checks the connection without writing;
// --write replaces the CSVs, --full forces a full pull, --events, --browsing
// or --pages pulls that one feed alone (--orders the orders-by-product pair and
// the units paid by day and channel, --tl the timed launches' pair), --schema
// lists what the account can see (names only, no rows). Handy from a Render shell.
if (require.main === module) {
  (async () => {
    if (!configured()) {
      console.error("BigQuery is not configured - set BIGQUERY_SERVICE_ACCOUNT_JSON " +
        "(and BQ_PROJECT/BQ_DATASET if they differ from the defaults).");
      process.exit(1);
    }
    if (process.argv.includes("--schema")) {
      process.stdout.write(schemaText(await listSchema()));
      return;
    }
    const write = process.argv.includes("--write");
    const full = process.argv.includes("--full");
    const only = process.argv.includes("--events") ? "events" : process.argv.includes("--browsing") ? "browsing"
      : process.argv.includes("--pages") ? "pages"
      : process.argv.includes("--orders") ? "orders" : process.argv.includes("--tl") ? "tl" : null;
    if (only !== "events" && only !== "orders") {
      const feeds = only === "browsing" ? [BROWSING_FEED] : only === "pages" ? [PAGES_FEED]
        : only === "tl" ? [TL_EVENTS_FEED, TL_BROWSING_FEED] : [FUNNEL_FEED];
      for (const feed of feeds) {
        const p = plan(full, feed);
        console.log(`plan (${feed.label}): ${p.mode}${p.reason ? ` (${p.reason})` : ""}`);
      }
    }
    const out = await pull({ write, full, only });
    console.log(out.summary);
    const wrote = [out.funnelRows !== null && ACROSS_TIME, out.spendRows !== null && SPEND_DAILY,
                   out.ordersRows !== null && `${ORDERS_BY_PRODUCT} + ${DRAW_PRODUCTS} + ${UNITS_PAID} + ${UNITS_BY_COUNTRY}`,
                   out.eventsRows !== null && LE_EVENTS, out.browsingRows !== null && LE_BROWSING,
                   out.pagesRows !== null && LE_PAGES,
                   out.tlRows !== null && `${TL_EVENTS} + ${TL_BROWSING} + ${TL_UNITS} + ${TL_BUYERS} + ${TL_SIGNUP_PRODUCTS}`].filter(Boolean);
    console.log(write ? `wrote ${wrote.join(", ")}` : "dry run - pass --write to replace the CSVs");
  })().catch((e) => { console.error(String(e.message || e)); process.exit(1); });
}
