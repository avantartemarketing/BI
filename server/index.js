/* Minimal web service for Render: serves the built SPA + the snapshot data +
 * an append-only paid-spend decision log (see docs/DATA_MODEL.md §9).
 * Note: Render's disk is ephemeral on the free tier - the decision log resets on
 * deploy; point DECISIONS_PATH at a persistent disk when one is attached. */
const express = require("express");
const fs = require("fs");
const path = require("path");

const app = express();
const ROOT = path.resolve(__dirname, "..");
/* The build's output: the pages, the index, the inputs document. APP_DATA_PATH
 * relocates it onto a persistent disk (README, "Render's disk resets"), so
 * the pages of the last run serve straight after a deploy instead of every
 * page not in the repo reading "not built yet" until the boot refresh has
 * pulled the feeds and built the catalogue. The repo's data/app is the seed:
 * whatever the disk does not hold yet is copied in at start. */
const REPO_DATA = path.join(ROOT, "data", "app");
const DATA = process.env.APP_DATA_PATH || REPO_DATA;
function seedAppData() {
  if (DATA === REPO_DATA) return;
  let copied = 0;
  const walk = (from, to) => {
    fs.mkdirSync(to, { recursive: true });
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      const src = path.join(from, entry.name), dst = path.join(to, entry.name);
      if (entry.isDirectory()) walk(src, dst);
      else if (!fs.existsSync(dst)) { fs.copyFileSync(src, dst); copied++; }
    }
  };
  try { walk(REPO_DATA, DATA); } catch (e) { console.error(`app data: seeding ${DATA} failed - ${e.message}`); return; }
  console.log(`app data: ${DATA}${copied ? ` (${copied} file(s) seeded from the repo)` : ""}`);
}
seedAppData();
const DIST = process.env.DIST_PATH || path.join(ROOT, "web", "dist");   // DIST_PATH: a local build elsewhere (development)
const DECISIONS_PATH = process.env.DECISIONS_PATH || path.join(ROOT, "data", "decisions.log.jsonl");

app.use(express.json());

// the connector (server/mcp/): the dashboard's read-only data for a Claude
// outside it, as an MCP server at /mcp. It is registered ahead of the session
// gate because a Claude has no browser session: its own token is what lets a
// request in (MCP_TOKEN; unset, the route answers 404).
require("./mcp").install(app, { ROOT, DATA, SOURCES: process.env.SOURCES_PATH, readSnapshot: (id) => readSnapshot(id), setWorks: (args) => setWorksTicked(args) });

// password login (avantarte.com only) - installs /login, /auth/* and the gate;
// every route registered after this line requires a signed session cookie.
const auth = require("./auth");
auth.install(app);

// methodology page (markdown-rendered; behind the session gate like the app)
require("./methodology").install(app);

// ---- permissions (the Permissions tab; admin-only user management) ----
const users = require("./users");
function adminSession(req, res) {
  const s = auth.sessionFrom(req);
  const u = s && users.get(s.email);
  if (!u || !u.admin) {
    res.status(403).json({ error: "Admins only." });
    return null;
  }
  return s;
}
app.get("/api/users", (req, res) => {
  const s = adminSession(req, res);
  if (!s) return;
  res.json({ users: users.list().map((u) => ({ ...u, self: u.email === s.email })) });
});
app.post("/api/users", (req, res) => {
  const s = adminSession(req, res);
  if (!s) return;
  const body = req.body || {};
  const email = String(body.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(email) || !email.endsWith("@" + auth.DOMAIN)) {
    return res.status(400).json({ error: `Use an @${auth.DOMAIN} email address.` });
  }
  const existing = users.get(email);
  const change = {};
  if (auth.googleConfigured()) {
    // Google is the only way in: accounts are an access list plus a role
    if (body.password !== undefined && body.password !== "") {
      return res.status(400).json({ error: "Passwords are no longer used - people sign in with Google." });
    }
  } else if (body.password !== undefined && body.password !== "") {
    if (typeof body.password !== "string" || body.password.length < 8) {
      return res.status(400).json({ error: "Password must be at least 8 characters." });
    }
    change.password = body.password;
  } else if (!existing) {
    return res.status(400).json({ error: "A password is required for a new user." });
  }
  if (body.admin !== undefined) {
    // never let the last admin demote themselves - that orphans the tab
    if (existing && existing.admin && !body.admin && users.adminCount() === 1) {
      return res.status(400).json({ error: "Cannot demote the last admin." });
    }
    change.admin = !!body.admin;
  }
  const saved = users.upsert(email, change, s.email);
  res.json({ ok: true, user: { ...saved, self: saved.email === s.email }, created: !existing });
});
app.delete("/api/users/:email", (req, res) => {
  const s = adminSession(req, res);
  if (!s) return;
  const email = String(req.params.email || "").trim().toLowerCase();
  if (email === s.email) return res.status(400).json({ error: "You cannot remove yourself." });
  const target = users.get(email);
  if (!target) return res.status(404).json({ error: "No such user." });
  if (target.admin && users.adminCount() === 1) {
    return res.status(400).json({ error: "Cannot remove the last admin." });
  }
  users.remove(email, s.email);
  res.json({ ok: true });
});

app.get("/api/index", (_req, res) => res.sendFile(path.join(DATA, "index.json")));
app.get("/api/curves", (_req, res) => res.sendFile(path.join(DATA, "curves.json")));
// the Instagram page (web/src/Social.jsx): built by etl/social.py from the weekly
// Emplifi and Meta exports and committed (docs/SOCIAL.md)
app.get("/api/social", (_req, res) => res.sendFile(path.join(ROOT, "data", "social", "social.json")));
// Targeted releases live in releases/ (committed - the boot-time fallback);
// actuals-only pages for everything else in derived/ (rebuilt every refresh,
// not committed). A release the index lists but neither dir has is one the
// first refresh after a deploy has not built yet - say so, not "unknown".
const slack = require("./slack");
/* The release's snapshot as the ETL wrote it, or null. */
function readSnapshot(id) {
  for (const dir of ["releases", "derived"]) {
    const file = path.join(DATA, dir, `${id}.json`);
    if (fs.existsSync(file)) {
      try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
    }
  }
  return null;
}
app.get("/api/releases/:id", (req, res) => {
  const id = String(req.params.id).replace(/[^a-z0-9_]/g, "");
  const snap = readSnapshot(id);
  // the Slack channel set for the release rides on the snapshot, so the
  // sell-through card knows whether its button has somewhere to post
  if (snap) return res.json({ ...snap, slack: slack.stateFor(id) });
  let listed = false;
  try {
    listed = JSON.parse(fs.readFileSync(path.join(DATA, "index.json"), "utf8")).releases.some((r) => r.id === id);
  } catch {}
  if (listed) {
    return res.status(404).json({ error: "This page has not been built yet - the data refresh builds it, and the first one after a deploy takes a few minutes (a persistent disk with APP_DATA_PATH keeps the pages across deploys, README).", pending: true });
  }
  res.status(404).json({ error: "unknown release" });
});

// ---- target-setting inputs (docs §3; the Target setting tab) ----
// the benchmark basket behind a release's targets (docs/BENCHMARK_SPEC.md §6);
// every median it serves comes from etl/baskets.py, never from JS
const baskets = require("./baskets");
// inputs.json is the ETL's output (benchmarks, defaults, the discovered
// releases). Saves from the Target setting tab go to their own file, so the
// ETL never reads its own output back as an edit, and so the file can live on
// a persistent disk (SAVED_INPUTS_PATH) and survive a deploy.
const INPUTS_PATH = path.join(DATA, "inputs.json");
const SAVED_INPUTS_PATH = process.env.SAVED_INPUTS_PATH || path.join(ROOT, "data", "inputs.saved.json");
const TARGETS_LOG = process.env.TARGETS_LOG || path.join(ROOT, "data", "targets.log.jsonl");

// Express 4 does not catch a rejection from an async handler, and Node exits on
// an unhandled one - which would take the SPA down with it, since the same
// process serves it. Every async route goes through here.
const route = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch((e) => {
  console.error(`${req.method} ${req.originalUrl} failed:`, e);
  if (!res.headersSent) res.status(500).json({ error: "Something went wrong saving that - nothing was changed." });
});

// ---- the Agent (server/agent/, web/src/Agent.jsx): questions about the
// data, answered through the Claude API with read-only tools over the
// snapshots, the tables, the docs and the event-level data in BigQuery
// (aggregates only, through the connector's guard). It cannot change the dashboard.
require("./agent").install(app, {
  ROOT, DATA, SOURCES: process.env.SOURCES_PATH, readSnapshot,
  sessionEmail: (req) => { const s = auth.sessionFrom(req); return s && s.email; },
});

// the display groups a release can set aside - "not running paid", "the
// artist has no channels of their own" (BENCHMARK_SPEC 4.3; etl/baskets.py GROUPS)
const CHANNEL_GROUPS = ["aa_email", "aa_social", "referral_artist", "organic_search", "direct_other", "paid"];
// Organic Search and Other were one group until 12 November 2026. A save from a
// page loaded before then may still name it: off is read as both off, and a
// stretch share as half on each (the build's reader, etl/baskets.py
// legacy_shares, splits a stored one by the benchmark; a save has none to hand).
const LEGACY_GROUP = "search_direct_other";
const LEGACY_PARTS = ["organic_search", "direct_other"];
const legacyGroupList = (raw) => raw.flatMap((g) => (g === LEGACY_GROUP ? LEGACY_PARTS : [g]));
const legacyGroupShares = (raw) => {
  if (!(LEGACY_GROUP in raw)) return raw;
  const { [LEGACY_GROUP]: legacy, ...out } = raw;
  const v = Number(legacy);
  const parts = LEGACY_PARTS.filter((g) => out[g] === undefined || out[g] === null || out[g] === "");
  if (Number.isFinite(v) && v > 0) for (const g of parts) out[g] = v / parts.length;
  return out;
};
// the inputs of the quartile-lever model, retired 2026-09-23 (docs/DATA_MODEL.md
// §3), and the artist posting tier, retired 2026-10-07 (the artist-posts
// benchmark reads every completed campaign): a save drops them from a release
// that still carries them
const RETIRED_INPUTS = ["paid_channel_size", "reference_point", "paid_conv_quality", "cpp_pick",
  "channel_quality_overrides", "paid_share_override", "stretch_mode", "budget_file", "artist_posting_tier"];
// the release-level economics a release was set up with before the model went
// per product (docs §1.6): kept under legacy_economics until cleared on the tab
const LEGACY_KEYS = ["edition_size", "edition_total", "unit_price", "artist_profit", "aa_group_profit",
  "artist_profit_share", "framing_available", "frame_conversion", "frame_profit_per_unit", "aa_budget_share"];
// a product's figures as typed over Airtable's: [field, floor, ceiling, integer?]
const PRODUCT_FIELDS = [["edition", 1, null, true], ["target_sellthrough", 0, 1, false], ["unit_price", 0.01, null, false],
  ["artist_profit_per_unit", 0, null, false], ["aa_profit_per_unit", 0, null, false], ["aa_revenue_share", 0, 1, false],
  ["aa_profit_share", 0, 1, false], ["artist_revenue_cut", 0, 1, false], ["frame_conversion", 0, 1, false], ["frame_profit_per_unit", 0, null, false],
  ["frame_price", 0.01, null, false]];
const CURRENCIES = ["GBP", "EUR", "USD"];
const economicsPromise = import("../shared/economics.mjs");
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function readSaved() {
  try { return JSON.parse(fs.readFileSync(SAVED_INPUTS_PATH, "utf8")); } catch { return { releases: {} }; }
}
function writeSaved(id, inputs) {
  const saved = readSaved();
  saved.releases = { ...(saved.releases || {}), [id]: inputs };
  fs.mkdirSync(path.dirname(SAVED_INPUTS_PATH), { recursive: true });
  const tmp = SAVED_INPUTS_PATH + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(saved, null, 1));
  fs.renameSync(tmp, SAVED_INPUTS_PATH);
}
/* The ETL's inputs document with the dashboard's saves laid over it: a saved
 * release wins over the repo default, and a release set up from the dashboard
 * moves from discovered to releases. */
function readInputsDoc() {
  const doc = JSON.parse(fs.readFileSync(INPUTS_PATH, "utf8"));
  const saved = readSaved().releases || {};
  doc.releases = { ...doc.releases, ...saved };
  if (doc.discovered) for (const id of Object.keys(saved)) delete doc.discovered[id];
  return doc;
}

/* A release nobody has set targets for starts from what the ETL could derive
 * (dates from the campaign clock, a campaign code guessed from the email and
 * content feeds) plus the model's usual defaults. Economics have no sensible
 * default and stay null until someone types them. */
function defaultsFor(id, disc) {
  if (disc.type === "TL") return tlDefaultsFor(id, disc);
  return {
    id, release_name: disc.release_name, campaign_code: disc.campaign_code || "",
    campaign_names: disc.campaign_name ? [disc.campaign_name] : [], marketing_lead: null,
    private_room_open: disc.private_room_open, announce_date: disc.announce_date, launch_end: disc.launch_end,
    products: [], legacy_economics: null,
    // an upcoming launch (docs 1.7) brings the Airtable record ids the build
    // uses to attach the funnel's actuals to these targets once it carries
    // the release; its products and dates come through `sourced` like any other
    airtable_release: disc.airtable_release || null, airtable_ids: disc.airtable_ids || null,
    preorder_conversion_rate: null,
    prefer_recent: true,
    cost_per_purchase: null, cost_per_entry: null, cannibalisation: null, channels_off: [],
    stretch_from: null,
  };
}

/* A timed launch's inputs (docs/TL_SPEC.md §7): the dates worked back from
 * Airtable (the announce, the window's open and length), the units target
 * (null: Airtable's, summed over the ticked works), the rates and the paid
 * prices (null: the basket's medians), the channels, the stretch and the
 * basket as for an LE. type marks the record so the build and this route
 * read it as a TL. */
function tlDefaultsFor(id, disc) {
  return {
    id, type: "TL", release_name: disc.release_name, campaign_code: disc.campaign_code || "",
    campaign_names: disc.campaign_name ? [disc.campaign_name] : [], marketing_lead: null,
    announce_date: disc.announce_date, launch_end: disc.launch_end, window_open: disc.window_open || null, window_hours: disc.window_hours || null,
    products: [], airtable_release: disc.airtable_release || null, airtable_ids: disc.airtable_ids || null,
    units_target: null, purchases_per_order: null, signup_order_rate: null, cost_per_signup: null, cost_per_purchase: null,
    cannibalisation: null, channels_off: [], stretch_from: null, benchmark_basket: null,
  };
}
// the TL fields a save may carry: [field, floor, ceiling, round to]
const TL_NUMBERS = [["units_target", 1, null, 0], ["purchases_per_order", 0.5, 20, 3], ["signup_order_rate", 0.0001, 1, 4],
  ["cost_per_signup", 0.01, null, 2], ["window_hours", 1, 24 * 60, 1]];
const ISO_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?Z$/;

/* Where the saves land. Render resets the service's own disk on every deploy,
 * so a save is durable only when SAVED_INPUTS_PATH points somewhere else (a
 * persistent disk, README); the tab says so when it does not. */
function storageInfo() {
  return { durable: !!process.env.SAVED_INPUTS_PATH, path: SAVED_INPUTS_PATH };
}

/* What the feeds hold for a release (the ETL's sourced block of inputs.json,
 * docs §1.6): Airtable's products and dates, the Notion dates, the campaigns
 * named for the code. Empty until the build has run once on this checkout. */
function sourcedFor(doc, id) {
  return (doc.sourced && doc.sourced[id]) || { airtable: { match: "none", note: "", products: [] }, notion: {}, clock: {}, campaigns: [] };
}

app.get("/api/inputs/:id", (req, res) => {
  const id = String(req.params.id).replace(/[^a-z0-9_]/g, "");
  const doc = readInputsDoc();
  const inputs = doc.releases[id];
  const disc = !inputs && doc.discovered ? doc.discovered[id] : null;
  if (!inputs && !disc) return res.status(404).json({ error: "unknown release" });
  res.json({
    inputs: inputs || null,
    defaults: disc ? defaultsFor(id, disc) : null,
    derived: disc || null,
    sourced: sourcedFor(doc, id),
    benchmarks: doc.benchmarks,
    meta_campaigns: doc.meta_campaigns || [],
    storage: storageInfo(),
  });
});

app.post("/api/inputs/:id", route(async (req, res) => {
  const id = String(req.params.id).replace(/[^a-z0-9_]/g, "");
  const doc = readInputsDoc();
  let current = doc.releases[id];
  // first save for a release the ETL discovered: create it from the defaults
  const creating = !current;
  if (creating) {
    const disc = doc.discovered ? doc.discovered[id] : null;
    if (!disc) return res.status(404).json({ error: "unknown release" });
    current = defaultsFor(id, disc);
  }
  const body = (req.body && req.body.inputs) || {};

  const next = { ...current };
  const errors = [];
  const sourced = sourcedFor(doc, id);
  const { resolveProducts, releaseEconomics } = await economicsPromise;
  const isTL = current.type === "TL" || body.type === "TL";
  if (isTL) {
    next.type = "TL";
    for (const [f, floor, ceil, places] of TL_NUMBERS) {
      if (body[f] === undefined) continue;
      if (body[f] === null || body[f] === "") { next[f] = null; continue; }
      const v = Number(body[f]);
      if (!Number.isFinite(v) || v < floor || (ceil !== null && v > ceil)) errors.push(`${f.replace(/_/g, " ")} must be ${ceil !== null ? `between ${floor} and ${ceil}` : `a number of at least ${floor}`}, or empty`);
      else next[f] = Math.round(v * 10 ** places) / 10 ** places;
    }
    if (body.window_open !== undefined) {
      if (body.window_open === null || body.window_open === "") next.window_open = null;
      else if (!ISO_TS_RE.test(String(body.window_open))) errors.push("window_open must be an ISO timestamp in UTC (2026-10-13T16:00:00Z)");
      else next.window_open = new Date(body.window_open).toISOString().replace(/\.\d{3}Z$/, "Z");
    }
  }
  // the release-level figures a release was set up with before the model went
  // per product: inputs saved under the old shape carry them at the top level,
  // and a save moves them under legacy_economics; null clears them, and the
  // products carry the totals from then on
  const topLegacy = {};
  for (const k of LEGACY_KEYS) if (next[k] !== undefined) { if (next[k] !== null) topLegacy[k] = next[k]; delete next[k]; }
  if (next.legacy_economics === undefined && Object.keys(topLegacy).length) next.legacy_economics = topLegacy;
  if (body.legacy_economics !== undefined) {
    if (body.legacy_economics === null) next.legacy_economics = null;
    else errors.push("legacy_economics can only be cleared (null); the figures are per product now");
  }
  const dateOf = (f) => body[f] || current[f] || (sourced.notion || {})[f] || (sourced.clock || {})[f] || (sourced.airtable || {})[f];
  if (creating) {
    for (const f of ["announce_date", "launch_end"]) {
      if (!dateOf(f)) errors.push(`${f} is needed to set targets - none in the ${isTL ? "feed or Airtable" : "Notion log, the funnel's clock or Airtable"}, so type it`);
    }
  }
  // what a paid unit costs to buy, in euros: paid units x this is the paid
  // budget (the older figure); and what a paid entry costs on average, the
  // figure the tab takes now: paid entries x this is the budget. Empty means
  // the basket's own price on the curve, else the panel's (etl/build.py
  // paid_pricing, etl/paid_cost.py).
  for (const [field, word] of [["cost_per_purchase", "unit"], ["cost_per_entry", "entry"]]) {
    if (body[field] === undefined) continue;
    if (body[field] === null || body[field] === "") next[field] = null;
    else {
      const v = Number(body[field]);
      if (!Number.isFinite(v) || v <= 0) errors.push(`${field} must be a positive number (euros per paid ${word}) or empty`);
      else next[field] = Math.round(v * 100) / 100;
    }
  }
  // the share of paid entries that would have come anyway (docs 7), a
  // fraction; empty means the LE standard (etl/benchmarks.json cannibalisation)
  if (body.cannibalisation !== undefined) {
    if (body.cannibalisation === null || body.cannibalisation === "") next.cannibalisation = null;
    else {
      const v = Number(body.cannibalisation);
      if (!Number.isFinite(v) || v < 0 || v >= 1) errors.push("cannibalisation must be a fraction from 0 up to 1 (the share of paid entries that would have come anyway) or empty");
      else next.cannibalisation = Math.round(v * 10000) / 10000;
    }
  }
  /* The Meta campaigns whose spend is this release's: names as the spend feed
   * spells them, the draw campaign first. campaign_name is kept as the first
   * for readers of the older field. */
  if (body.campaign_names !== undefined || body.campaign_name !== undefined) {
    let raw = body.campaign_names !== undefined ? body.campaign_names : [body.campaign_name];
    if (raw === null) raw = [];
    if (!Array.isArray(raw) || raw.some((n) => n !== null && typeof n !== "string")) errors.push("campaign_names must be a list of campaign names");
    else {
      const names = [...new Set(raw.map((n) => String(n || "").trim().slice(0, 200)).filter(Boolean))];
      if (names.length > 12) errors.push("campaign_names: at most 12 campaigns");
      next.campaign_names = names;
      next.campaign_name = names[0] || null;
    }
  }
  for (const f of ["private_room_open", "announce_date", "launch_end"]) {
    if (body[f] !== undefined) {
      if (!DATE_RE.test(String(body[f]))) errors.push(`${f} must be YYYY-MM-DD`);
      else next[f] = body[f];
    }
  }
  for (const f of ["marketing_lead", "campaign_code", "airtable_release", "airtable_ids"]) {
    if (body[f] !== undefined) next[f] = body[f] === null ? null : String(body[f]).slice(0, 200);
  }
  if (body.prefer_recent !== undefined) {
    // the basket's recency preference: launches closed in the last 18 months
    // rank first among the comparable ones (etl/baskets.py similar_members)
    if (typeof body.prefer_recent !== "boolean") errors.push("prefer_recent must be true or false");
    else next.prefer_recent = body.prefer_recent;
  }
  /* The channels this release will not run (BENCHMARK_SPEC 4.3): group keys,
   * kept to the known ones and in their fixed order. Every group off would
   * leave nothing to benchmark or target, so that is refused. */
  if (body.channels_off !== undefined) {
    const raw0 = body.channels_off === null ? [] : body.channels_off;
    const raw = Array.isArray(raw0) && raw0.every((g) => typeof g === "string") ? legacyGroupList(raw0) : raw0;
    if (!Array.isArray(raw) || raw.some((g) => typeof g !== "string")) errors.push("channels_off must be a list of channel groups");
    else {
      const unknown = raw.filter((g) => !CHANNEL_GROUPS.includes(g));
      if (unknown.length) errors.push(`unknown channel group ${unknown.join(", ")}`);
      const off = CHANNEL_GROUPS.filter((g) => raw.includes(g));
      if (off.length === CHANNEL_GROUPS.length) errors.push("every channel is off - at least one has to be in plan");
      next.channels_off = off;
    }
  }
  /* Where the stretch comes from (BENCHMARK_SPEC 4.4): a share per channel
   * group, any non-negative numbers, read over the groups in plan and
   * renormalised by the model; null (or all blank) means the basket's own
   * shares, the even uplift. */
  /* The lines of work a release sells (docs/LINES_PLAN.md), keyed by the
   * Airtable release code: a name, a basket of the line's own (checked on the
   * line's size and price), where its stretch comes from, and the Meta ad
   * sets its paid actuals are read from. null clears everything; a line not
   * named keeps what it had. */
  if (body.line_settings !== undefined) {
    const raw = body.line_settings;
    if (raw === null) next.line_settings = null;
    else if (typeof raw !== "object" || Array.isArray(raw)) errors.push("line_settings must be an object keyed by the line's code, or null");
    else {
      const out = { ...(current.line_settings && typeof current.line_settings === "object" ? current.line_settings : {}) };
      for (const [code, cfg] of Object.entries(raw)) {
        const key = String(code).slice(0, 80);
        if (cfg === null) { delete out[key]; continue; }
        if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) { errors.push(`line_settings.${key} must be an object or null`); continue; }
        const cur = { ...(out[key] || {}) };
        if (cfg.name !== undefined) cur.name = cfg.name === null ? null : String(cfg.name).slice(0, 80).trim() || null;
        if (cfg.adsets !== undefined) {
          if (cfg.adsets === null) cur.adsets = [];
          else if (!Array.isArray(cfg.adsets) || cfg.adsets.length > 20) errors.push(`line_settings.${key}.adsets is a list of up to 20 ad set names`);
          else cur.adsets = [...new Set(cfg.adsets.map((a) => String(a).slice(0, 200).trim()).filter(Boolean))];
        }
        if (cfg.stretch_from !== undefined) {
          const sf = cfg.stretch_from && typeof cfg.stretch_from === "object" && !Array.isArray(cfg.stretch_from) ? legacyGroupShares(cfg.stretch_from) : cfg.stretch_from;
          if (sf === null) cur.stretch_from = null;
          else if (typeof sf !== "object" || Array.isArray(sf)) errors.push(`line_settings.${key}.stretch_from must be an object of channel group shares, or null`);
          else {
            const unknown = Object.keys(sf).filter((g) => !CHANNEL_GROUPS.includes(g));
            if (unknown.length) errors.push(`line_settings.${key}.stretch_from: unknown channel group ${unknown.join(", ")}`);
            const shares = {};
            for (const g of CHANNEL_GROUPS) {
              if (sf[g] === undefined || sf[g] === null || sf[g] === "") continue;
              const v = Number(sf[g]);
              if (!Number.isFinite(v) || v < 0) { errors.push(`line_settings.${key}.stretch_from.${g} must be a share of 0 or more`); continue; }
              shares[g] = Math.round(v * 10000) / 10000;
            }
            cur.stretch_from = Object.values(shares).some((v) => v > 0) ? shares : null;
          }
        }
        if (cfg.benchmark_basket !== undefined) {
          if (cfg.benchmark_basket === null) cur.benchmark_basket = null;
          else {
            const check = await baskets.validateBasketSpec(cfg.benchmark_basket, id, { release: { ...next, line_settings: { ...out, [key]: cur } }, line: key });
            if (!check.ok) errors.push(`line ${key}: ${check.error}`);
            else cur.benchmark_basket = check.normalised;
          }
        }
        out[key] = cur;
      }
      next.line_settings = Object.keys(out).length ? out : null;
    }
  }
  if (body.stretch_from !== undefined) {
    const raw = body.stretch_from && typeof body.stretch_from === "object" && !Array.isArray(body.stretch_from) ? legacyGroupShares(body.stretch_from) : body.stretch_from;
    if (raw === null) next.stretch_from = null;
    else if (typeof raw !== "object" || Array.isArray(raw)) errors.push("stretch_from must be an object of channel group shares, or null");
    else {
      const unknown = Object.keys(raw).filter((g) => !CHANNEL_GROUPS.includes(g));
      if (unknown.length) errors.push(`stretch_from: unknown channel group ${unknown.join(", ")}`);
      const out = {};
      for (const g of CHANNEL_GROUPS) {
        if (raw[g] === undefined || raw[g] === null || raw[g] === "") continue;
        const v = Number(raw[g]);
        if (!Number.isFinite(v) || v < 0) { errors.push(`stretch_from.${g} must be a share of 0 or more`); continue; }
        out[g] = Math.round(v * 10000) / 10000;
      }
      next.stretch_from = Object.values(out).some((v) => v > 0) ? out : null;
    }
  }
  // the retired inputs leave a release the first time it is saved again
  for (const f of RETIRED_INPUTS) delete next[f];
  /* The products (docs §1.6, §6.3). Two kinds share the list. An economics
   * product carries airtable_id (Airtable's record for the work) or manual:
   * true (a work Airtable has no record for), and the figures typed over
   * Airtable's: its edition, target sell-through, price and currency, the
   * artist's and Avant Arte's profit per unit, the deal's revenue or profit
   * share, the framing take-up and profit; empty means Airtable's, or the
   * default; excluded: true is the tick on the grid, a work left out of the
   * release that stays on the grid and counts nothing (docs 1.6). A draw
   * entry (key = the draw id) is the sell-through card's: the
   * name typed for the draw and its edition (docs §6.3). No page edits those
   * today; the tab sends them back as they came, and a draw with none takes
   * the Shopify title its winners bought. */
  if (body.products !== undefined) {
    if (body.products === null) next.products = null;
    else if (!Array.isArray(body.products) || body.products.length > 60) errors.push("products is a list of up to 60 entries");
    else {
      const list = [];
      for (const p of body.products) {
        if (!p || typeof p !== "object") { errors.push("every product is an object"); break; }
        const key = p.key === undefined || p.key === null || p.key === "" ? null : String(p.key).slice(0, 80);
        const airtableId = p.airtable_id === undefined || p.airtable_id === null || p.airtable_id === "" ? null : String(p.airtable_id).slice(0, 40);
        const manual = !!p.manual && !airtableId;
        const name = p.name === undefined || p.name === null ? "" : String(p.name).slice(0, 160).trim();
        const label = name || airtableId || key || "a product";
        const entry = airtableId ? { airtable_id: airtableId, name } : manual ? { manual: true, name } : { key, name };
        if (manual && !name) errors.push("a product added by hand needs a name");
        const numField = (f, floor, ceil, integer) => {
          if (p[f] === undefined || p[f] === null || p[f] === "") return null;
          const v = Number(p[f]);
          if (!Number.isFinite(v) || (floor !== null && v < floor) || (ceil !== null && v > ceil)) {
            errors.push(`the ${f.replace(/_/g, " ")} of ${label} must be ${ceil !== null ? `a fraction between ${floor} and ${ceil}` : `a number of at least ${floor}`}, or empty`);
            return null;
          }
          return integer ? Math.round(v) : v;
        };
        if (airtableId || manual) {
          for (const [f, floor, ceil, integer] of PRODUCT_FIELDS) entry[f] = numField(f, floor, ceil, integer);
          if (isTL) entry.units_target = numField("units_target", 1, null, false);
          if (p.currency !== undefined && p.currency !== null && p.currency !== "") {
            const c = String(p.currency).toUpperCase();
            if (!CURRENCIES.includes(c)) errors.push(`the currency of ${label} must be one of ${CURRENCIES.join("/")}`);
            else entry.currency = c;
          }
          if (p.framing_available !== undefined && p.framing_available !== null && p.framing_available !== "") entry.framing_available = !!p.framing_available;
          // the line of work this product sells on (docs/LINES_PLAN.md): a
          // name typed on the works sheet; two names split the release into lines
          if (p.line !== undefined && p.line !== null && String(p.line).trim() !== "") entry.line = String(p.line).slice(0, 80).trim();
          if (p.excluded === true) entry.excluded = true;
          if (entry.aa_revenue_share !== null && entry.aa_profit_share !== null) errors.push(`${label} cannot carry both a revenue share and a profit share - the deal is one or the other`);
        } else {
          entry.edition = numField("edition", 0, null, true);
        }
        // every product converts at the release's two rates (the Target
        // setting tab's); a per-product pre-order rate is no longer kept
        list.push(entry);
      }
      next.products = list;
    }
  }
  // what the targets need: a product with an edition and a price, from
  // Airtable or typed, or the release-level figures it still carries. A
  // timed launch needs a units target instead: Airtable's over the ticked
  // works, or one typed here (docs/TL_SPEC.md §7)
  if (isTL) {
    const typed = Number(next.units_target) > 0 ? Number(next.units_target) : 0;
    const excluded = new Set((next.products || []).filter((p) => p.excluded && p.airtable_id).map((p) => String(p.airtable_id)));
    const typedTargets = Object.fromEntries((next.products || []).filter((p) => p.airtable_id && Number(p.units_target) > 0).map((p) => [String(p.airtable_id), Number(p.units_target)]));
    const airtable = ((sourced.airtable || {}).products || []).filter((p) => !excluded.has(String(p.airtable_id)))
      .reduce((sum, p) => sum + (typedTargets[String(p.airtable_id)] || Number(p.units_target) || 0), 0);
    if (!(typed > 0) && !(airtable > 0)) errors.push("no units target: Airtable holds none for the ticked works, so type one");
  } else if (creating || next.legacy_economics === null) {
    const products = resolveProducts((sourced.airtable || {}).products || [], next.products || [], doc.benchmarks || {});
    const econ = releaseEconomics(products, next.legacy_economics || null, doc.benchmarks || {});
    if (products.length && products.every((p) => p.excluded)) errors.push("every product is unticked - tick at least one, or add a work by hand");
    else if (!(econ.edition_size > 0)) errors.push("no product has an edition yet - Airtable holds none for this release, so type one on the products table");
    else if (!(econ.launch_value > 0)) errors.push("no product has a unit price yet - type one on the products table");
  }
  // the entry -> order rate the sell-through prediction converts entries in
  // hand at; empty means the panel's 0.8
  // the rate a pre-order entry converts at; empty means the panel's 0.95
  if (body.preorder_conversion_rate !== undefined) {
    if (body.preorder_conversion_rate === null || body.preorder_conversion_rate === "") next.preorder_conversion_rate = null;
    else {
      const v = Number(body.preorder_conversion_rate);
      if (!Number.isFinite(v) || v <= 0 || v > 1) errors.push("preorder_conversion_rate must be a fraction between 0 and 1, or empty");
      else next.preorder_conversion_rate = v;
    }
  }
  if (body.entry_conversion_rate !== undefined) {
    if (body.entry_conversion_rate === null || body.entry_conversion_rate === "") next.entry_conversion_rate = null;
    else {
      const v = Number(body.entry_conversion_rate);
      if (!Number.isFinite(v) || v <= 0 || v > 1) errors.push("entry_conversion_rate must be a fraction between 0 and 1, or empty");
      else next.entry_conversion_rate = Math.round(v * 1000) / 1000;
    }
  }
  if (new Date(next.launch_end) <= new Date(next.announce_date)) {
    errors.push("launch_end must be after announce_date");
  }
  /* The benchmark basket (BENCHMARK_SPEC §6). An unresolvable basket is
   * reported here and the save is refused: falling back to the suggestion
   * would leave someone looking at a benchmark line they did not choose and
   * cannot tell apart from the one they did. null clears the basket, and the
   * release is benchmarked against the suggested one again. Checked last, on
   * the release as this save leaves it - its products, edition, price,
   * recency preference and dates - which is what the build will pick on. */
  if (body.benchmark_basket !== undefined && isTL) {
    const check = tlBasketCheck(body.benchmark_basket, id);
    if (!check.ok) errors.push(check.error);
    else next.benchmark_basket = check.normalised;
  } else if (body.benchmark_basket !== undefined) {
    const check = await baskets.validateBasketSpec(body.benchmark_basket, id, { release: next });
    if (!check.ok) errors.push(check.error);
    else next.benchmark_basket = check.normalised;
  }
  if (errors.length) return res.status(400).json({ error: errors.join("; ") });

  const snapPath = path.join(DATA, "releases", `${id}.json`);
  // the ETL overlays only stamped entries over the repo defaults - its own
  // output carries no stamp, so a default can still change under it
  next.saved_at = new Date().toISOString();
  if (!creating && !fs.existsSync(snapPath)) return res.status(404).json({ error: "no snapshot for release" });
  writeSaved(id, next);
  fs.appendFileSync(TARGETS_LOG, JSON.stringify({
    ts: new Date().toISOString(), releaseId: id, inputs: next, actor: "dashboard", ...(creating ? { created: true } : {}),
  }) + "\n");
  /* Every save rebuilds the release with the Python ETL: the benchmark is the
   * basket's medians and its pace curves are built from the basket's own
   * members (BENCHMARK_SPEC 4, 4.1), neither of which is in the snapshot,
   * and a changed Meta-campaign match re-attributes the paid spend, which
   * only the build can do. The answer does not wait for it: the build runs
   * behind the response and the tab polls GET /api/inputs/:id/build, so a
   * slow build neither holds the browser nor outruns Render's proxy. One
   * release, not the catalogue, a first save included: the saved inputs put
   * the release among the configured ones, the one-release build writes its
   * page and patches its row into the index, and the actuals-only or
   * upcoming page it leaves behind is removed here, since the page is read
   * from the built set first. On a failed rebuild the inputs still stand and
   * the page catches up on the next data refresh. */
  const build = startBuild(id, false, creating);
  res.json({ queued: true, created: creating, build: publicBuild(build), storage: storageInfo() });
}));

/* The connector's one write (server/mcp/index.js set_works): tick or untick
 * works of a limited edition release, which is the tick on the Target setting
 * tab's works grid and nothing else. A work left out stays on the grid and
 * counts nothing (docs 1.6). Asked for by the owner on 25 November 2026, when
 * six plinths Airtable files beside Ai Weiwei's works had each been read as
 * an edition of 300 to sell and nobody outside the dashboard could untick
 * them. It takes only works the release already has, refuses to leave none
 * ticked, keeps every other setting as it was, is written to the targets log
 * as the connector's, and rebuilds the one page as a save on the tab does. */
async function setWorksTicked({ id: rawId, works, ticked } = {}) {
  const refuse = (message) => { throw Object.assign(new Error(message), { kind: "works-refused" }); };
  const id = String(rawId || "").replace(/[^a-z0-9_]/g, "");
  if (!id) refuse("Give a release id (from list_releases).");
  if (typeof ticked !== "boolean") refuse("ticked must be true (count the works in) or false (leave them out).");
  const ids = [...new Set((Array.isArray(works) ? works : []).map((w) => String(w === null || w === undefined ? "" : w).trim()).filter(Boolean))];
  if (!ids.length || ids.length > 30) refuse("works is a list of 1 to 30 Airtable record ids, as get_release shows them under economics.products (airtable_id).");
  const doc = readInputsDoc();
  const current = doc.releases[id];
  if (!current) refuse(`${id} has no targets set: set it up on the Target setting tab first.`);
  if (current.type === "TL") refuse("A timed launch's works are ticked on its own Target setting tab; this is for limited editions.");
  if (!fs.existsSync(path.join(DATA, "releases", `${id}.json`))) refuse(`${id} has no page built yet.`);
  const sourced = sourcedFor(doc, id);
  const known = new Map(((sourced.airtable || {}).products || []).map((p) => [String(p.airtable_id), String(p.name || "")]));
  for (const p of current.products || []) if (p && p.airtable_id && !known.has(String(p.airtable_id))) known.set(String(p.airtable_id), String(p.name || ""));
  const unknown = ids.filter((w) => !known.has(w));
  if (unknown.length) refuse(`not works of ${id}: ${unknown.join(", ")}. Its works are ${[...known].map(([k, n]) => `${k} (${n})`).join(", ") || "none"}.`);
  const products = (current.products || []).map((p) => ({ ...p }));
  for (const w of ids) {
    let entry = products.find((p) => p && String(p.airtable_id || "") === w);
    if (!entry) {
      entry = { airtable_id: w, name: "" };
      for (const [f] of PRODUCT_FIELDS) entry[f] = null;
      products.push(entry);
    }
    if (ticked) delete entry.excluded; else entry.excluded = true;
  }
  const next = { ...current, products };
  const { resolveProducts, releaseEconomics } = await economicsPromise;
  const resolved = resolveProducts((sourced.airtable || {}).products || [], products, doc.benchmarks || {});
  if (resolved.length && resolved.every((p) => p.excluded)) refuse("that would leave every work unticked: at least one has to count.");
  const econ = releaseEconomics(resolved, next.legacy_economics || null, doc.benchmarks || {});
  if (!next.legacy_economics && !(econ.edition_size > 0)) refuse("that would leave no work with an edition.");
  next.saved_at = new Date().toISOString();
  writeSaved(id, next);
  fs.appendFileSync(TARGETS_LOG, JSON.stringify({ ts: next.saved_at, releaseId: id, inputs: next, actor: "connector", works: ids, ticked }) + "\n");
  const build = startBuild(id, false, false);
  return {
    saved: true, release: id, [ticked ? "ticked" : "leftOut"]: ids.map((w) => ({ airtable_id: w, name: known.get(w) })),
    editionOfTickedWorks: releaseEconomics(resolved, null, doc.benchmarks || {}).edition_size || null,
    note: next.legacy_economics
      ? "Saved, but this release still runs on figures typed for the release as a whole, from before works were sized one by one, so its edition and target do not follow the tick until those are cleared on the Target setting tab."
      : "Saved. The page is being rebuilt, which takes about a minute: read it again with get_release to see the new target.",
    build: publicBuild(build),
  };
}

/* A timed launch's basket (docs/TL_SPEC.md §8): a ready basket the launch's
 * page lists (etl/tl.py ready_baskets), or a bespoke list of launches the TL
 * panel holds. null clears it. The panel is the build's tl_panel.csv. */
function tlBasketCheck(spec, id) {
  if (spec === null) return { ok: true, normalised: null };
  if (!spec || typeof spec !== "object") return { ok: false, error: "benchmark_basket must be an object or null" };
  const kind = String(spec.kind || "ready");
  if (kind === "ready") {
    const bid = String(spec.id || "");
    const snap = readSnapshot(id);
    const listed = ((snap && snap.baskets) || []).map((b) => b.id);
    if (!listed.length) return { ok: true, normalised: { kind: "ready", id: bid } };   // no page yet: the build resolves it, falling back to the suggestion
    if (!listed.includes(bid)) return { ok: false, error: `benchmark_basket: ${bid || "(none)"} is not one of this launch's baskets (${listed.join(", ")})` };
    return { ok: true, normalised: { kind: "ready", id: bid } };
  }
  if (kind === "bespoke") {
    let known = new Set();
    try {
      const rows = fs.readFileSync(path.join(DATA, "tl_panel.csv"), "utf8").split("\n").slice(1);
      known = new Set(rows.map((r) => (r.startsWith('"') ? r.slice(1).split('",')[0].replace(/""/g, '"') : r.split(",")[0])).filter(Boolean));
    } catch { /* no panel yet */ }
    const members = [...new Set((Array.isArray(spec.members) ? spec.members : []).map((m) => String(m)).filter(Boolean))];
    const unknown = members.filter((m) => known.size && !known.has(m));
    if (!members.length) return { ok: false, error: "benchmark_basket: a bespoke basket needs at least one launch" };
    if (unknown.length) return { ok: false, error: `benchmark_basket: not in the TL panel: ${unknown.slice(0, 3).join(", ")}` };
    return { ok: true, normalised: { kind: "bespoke", members, name: String(spec.name || "Bespoke basket").slice(0, 80) } };
  }
  return { ok: false, error: `benchmark_basket: unknown kind ${kind}` };
}

/* The builds saves have started, one record per release, for the tab to poll. */
const builds = new Map();
function publicBuild(rec) {
  if (!rec) return { status: "idle" };
  return { status: rec.status, startedAt: rec.startedAt, finishedAt: rec.finishedAt || null, seconds: rec.seconds || null,
    full: !!rec.full, error: rec.error || null, message: rec.message || null };
}
function startBuild(id, full, promote) {
  const started = Date.now();
  const rec = { status: "running", startedAt: new Date(started).toISOString(), full: !!full };
  builds.set(id, rec);
  (full ? sheets.runEtl() : sheets.runEtl(id))
    .then((message) => {
      rec.status = "done"; rec.message = String(message || "").slice(0, 300);
      // a first save: the built page now stands, so the derived page goes
      if (promote && fs.existsSync(path.join(DATA, "releases", `${id}.json`))) {
        fs.rmSync(path.join(DATA, "derived", `${id}.json`), { force: true });
      }
    })
    .catch((e) => { rec.status = "failed"; rec.error = String((e && e.message) || e).slice(0, 300); console.error(`build ${id}: ${rec.error}`); })
    .finally(() => {
      rec.finishedAt = new Date().toISOString();
      rec.seconds = Math.round((Date.now() - started) / 100) / 10;
      baskets.invalidate();   // a full ETL run is the one thing that moves the panel
    });
  return rec;
}
app.get("/api/inputs/:id/build", (req, res) => {
  const id = String(req.params.id).replace(/[^a-z0-9_]/g, "");
  res.json({ ...publicBuild(builds.get(id)), snapshot: fs.existsSync(path.join(DATA, "releases", `${id}.json`)) });
});

/* ---- benchmark baskets (BENCHMARK_SPEC §6; the basket picker) ----
 * Read-only for anyone with a session, like the inputs routes above: the
 * baskets are the panel's own history, and the only write here saves a basket
 * for everyone, which is the same posture as saving a release's targets. */
app.get("/api/baskets", route(async (req, res) => {
  // ?recent=0|1 previews the suggestion with the recency preference off or on;
  // absent, the release's saved prefer_recent (on by default) applies
  const opts = {};
  if (req.query.recent === "0" || req.query.recent === "1") opts.preferRecent = req.query.recent === "1";
  // ?units=&price= preview the basket for a target and price not yet saved
  const units = Number(req.query.units), price = Number(req.query.price);
  if (Number.isFinite(units) && units > 0 && units < 1e7) opts.units = Math.round(units);
  if (Number.isFinite(price) && price > 0 && price < 1e7) opts.price = Math.round(price);
  // ?line=<code>: the baskets for one line of a release selling two (docs/LINES_PLAN.md)
  if (req.query.line) opts.line = String(req.query.line).slice(0, 80);
  res.json(await baskets.readyBaskets(req.query.release, opts));
}));

app.get("/api/baskets/candidates", route(async (_req, res) => {
  res.json(await baskets.candidates());
}));
// the TL panel as the picker's candidate rows (etl/tl.py candidate_rows),
// written by the build; empty until it has run on this checkout
app.get("/api/tl/baskets/candidates", (_req, res) => {
  try { res.json(JSON.parse(fs.readFileSync(path.join(DATA, "tl_basket_candidates.json"), "utf8"))); }
  catch { res.json({ asOf: null, rows: [] }); }
});

app.post("/api/baskets", route(async (req, res) => {
  const body = req.body || {};
  const name = String(body.name || "").trim();
  if (!name) return res.status(400).json({ error: "a saved basket needs a name" });
  const check = await baskets.validateBasketSpec({ kind: "bespoke", members: body.members });
  if (!check.ok) return res.status(400).json({ error: check.error });
  res.json(await baskets.saveBasket({ name, members: check.normalised.members }));
}));

// ---- live data refresh (BigQuery / Google Sheet -> sources -> ETL; server/sheets.js) ----
const sheets = require("./sheets");
// What the last refresh did, feed by feed - open in the browser to debug.
// ?run=1 (or POST /api/refresh) STARTS a fresh attempt and returns at once
// with running:true; poll without ?run=1 for the outcome. A full refresh is a
// multi-year BigQuery pull plus the ETL and takes minutes - holding the request
// open for it outran Render's proxy, which reports that as a 502.
// &full=1 (or POST {full:true}) forces a full BigQuery pull instead of the
// incremental one - e.g. after an upstream backfill, or to measure what moved.
function startRefresh(full) {
  sheets.refresh({ full }).catch((e) => console.error("refresh crashed:", e));   // outcome lands in status()
  return { started: true, full: !!full, ...sheets.status() };
}
app.get("/api/refresh/status", (req, res) => {
  if (req.query.run) return res.json(startRefresh(!!req.query.full));
  const st = sheets.status();
  res.json(st.at || st.running ? st : { ...st, note: "no refresh attempted since boot yet" });
});
app.post("/api/refresh", (req, res) => res.json(startRefresh(!!(req.body && req.body.full))));

// What the BigQuery service account can see: every dataset, table and view
// with its column names (never a row), from the metadata endpoints. Cached a
// day in data/app/bigquery_schema.json; ?refresh=1 lists again; ?format=text
// gives the readable form for pasting. The first place to look when the
// account is granted a new table.
const SCHEMA_PATH = path.join(DATA, "bigquery_schema.json");
app.get("/api/bigquery/schema", route(async (req, res) => {
  const bq = require("./bigquery");
  if (!bq.configured()) return res.status(503).json({ error: "BigQuery is not configured on this server (BIGQUERY_SERVICE_ACCOUNT_JSON)." });
  let doc = null;
  const fresh = fs.existsSync(SCHEMA_PATH) && Date.now() - fs.statSync(SCHEMA_PATH).mtimeMs < 24 * 3600 * 1000;
  if (!req.query.refresh && fresh) {
    try { doc = JSON.parse(fs.readFileSync(SCHEMA_PATH, "utf8")); } catch { doc = null; }
  }
  if (!doc) {
    doc = await bq.listSchema();
    fs.writeFileSync(SCHEMA_PATH, JSON.stringify(doc, null, 1));
  }
  if (req.query.format === "text") return res.type("text/plain").send(bq.schemaText(doc));
  res.json(doc);
}));

// HubSpot email text export (server/emailContent.js): ?run=1 starts the job,
// the same URL without it reports progress, and the CSV downloads once done.
const emailContent = require("./emailContent");
app.get("/api/emails/content/status", (req, res) => {
  if (req.query.run) return res.json(emailContent.start({ years: Math.min(Math.max(Number(req.query.years) || 2, 0.1), 10) }));
  res.json(emailContent.status());
});
// Release-level features across the whole funnel history (etl/release_features.py),
// rebuilt on demand when the funnel file is newer than the last build.
const FEATURES = path.join(DATA, "release_features.csv");
let featuresBuild = null;
app.get("/api/funnel/releases.csv", async (_req, res) => {
  const src = require("./bigquery").ACROSS_TIME;
  const stale = !fs.existsSync(FEATURES) || (fs.existsSync(src) && fs.statSync(src).mtimeMs > fs.statSync(FEATURES).mtimeMs);
  if (stale) {
    featuresBuild = featuresBuild || new Promise((resolve, reject) => {
      const venvPy = path.join(ROOT, ".venv", "bin", "python3");
      require("child_process").execFile(fs.existsSync(venvPy) ? venvPy : "python3", [path.join(ROOT, "etl", "release_features.py")],
        { cwd: ROOT, timeout: 150 * 1000, maxBuffer: 4 * 1024 * 1024 },
        (err, _stdout, stderr) => (err ? reject(new Error((stderr || err.message).slice(-600))) : resolve()));
    }).finally(() => { featuresBuild = null; });
    try { await featuresBuild; } catch (e) { return res.status(500).json({ error: "release features failed: " + e.message }); }
  }
  res.setHeader("Content-Disposition", 'attachment; filename="release-features.csv"');
  res.type("text/csv").sendFile(FEATURES);
});

app.get("/api/emails/content.csv", (_req, res) => {
  const f = emailContent.file();
  if (!f) return res.status(404).json({ error: "no export yet - open /api/emails/content/status?run=1 first, then poll it without run=1" });
  res.setHeader("Content-Disposition", 'attachment; filename="hubspot-email-content.csv"');
  res.type("text/csv").sendFile(f);
});

app.get("/api/decisions", (_req, res) => {
  if (!fs.existsSync(DECISIONS_PATH)) return res.json([]);
  const rows = fs.readFileSync(DECISIONS_PATH, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
  res.json(rows);
});
app.post("/api/decisions", (req, res) => {
  const { releaseId, action, from, to, cap } = req.body || {};
  if (!releaseId || !["implement", "ignore"].includes(action)) {
    return res.status(400).json({ error: "releaseId and action (implement|ignore) required" });
  }
  const entry = { ts: new Date().toISOString(), releaseId, action, from, to, cap, actor: "dashboard" };
  fs.appendFileSync(DECISIONS_PATH, JSON.stringify(entry) + "\n");
  res.json(entry);
});

// ---- the Suggested actions card's ticks and dismissals, and who sees the card (server/planChanges.js) ----
require("./planChanges").install(app, { sessionFrom: auth.sessionFrom, userOf: (email) => users.get(email) });

// ---- sell-through updates to Slack (server/slack.js) ----
/* The release's channel, and the project manager who confirms its unit
 * economics ({channel, pm}: a Slack member ID, @handle or email; pm left
 * out keeps the one saved). */
app.post("/api/releases/:id/slack-channel", route(async (req, res) => {
  const id = String(req.params.id).replace(/[^a-z0-9_]/g, "");
  if (!req.body || req.body.channel === undefined) return res.status(400).json({ error: "channel required (empty clears it)" });
  const s = auth.sessionFrom(req);
  try {
    const state = slack.setSlack(id, { channel: req.body.channel, pm: req.body.pm }, s && s.email);
    res.json({ slack: state, warning: slack.stateWarning() });
  } catch (e) {
    res.status(400).json({ error: String(e.message || e) });
  }
}));
/* The unit economics to the release's channel, with the project manager
 * mentioned, for them to confirm (server/slack.js composeEconomicsBlocks):
 * the Target setting tab's "Send unit economics to PM" button. The message is
 * composed from the snapshot on disk, the figures as last saved and built.
 * {dryRun: true} returns the message and looks nobody up. */
// who is asked to confirm the unit economics on every release, besides the
// project manager: Slack member IDs, @handles or emails, comma-separated
const ECONOMICS_MENTIONS = String(process.env.ECONOMICS_MENTIONS ?? "orla@avantarte.com")
  .split(",").map((s) => s.trim().replace(/^@/, "")).filter(Boolean);
app.post("/api/releases/:id/slack-economics", route(async (req, res) => {
  const id = String(req.params.id).replace(/[^a-z0-9_]/g, "");
  const snap = readSnapshot(id);
  if (!snap) return res.status(404).json({ error: "unknown release" });
  const st = slack.stateFor(id);
  if (!st || !st.channel) return res.status(400).json({ error: "Set a Slack channel for this release on the Target setting tab first." });
  const dryRun = !!(req.body && req.body.dryRun);
  const s = auth.sessionFrom(req);
  const link = `${(process.env.PUBLIC_URL || `${req.protocol}://${req.get("host")}`).replace(/\/+$/, "")}/?release=${encodeURIComponent(id)}`;
  // who to mention: the project manager typed on the tab, else Airtable's
  // (the Pipeline table's Project Manager and PM Slack ID, on the snapshot
  // as projectManager); a member ID is used as it is
  const airtable = snap.projectManager || {};
  let who;
  if (st.pm) {
    who = { mention: `@${st.pm}`, label: st.pm };
    if (!dryRun) {
      try { who = await slack.resolveMention(st.pm); } catch (e) { return res.status(400).json({ error: String(e.message || e) }); }
    }
  } else if (airtable.slackId) {
    who = { mention: `<@${airtable.slackId}>`, id: airtable.slackId, label: airtable.name || airtable.slackId };
  } else {
    return res.status(400).json({ error: airtable.name
      ? `Airtable names ${airtable.name} as the project manager but has no PM Slack ID for them: type their Slack member ID, @handle or email on the Target setting tab.`
      : "No project manager for this release: fill Airtable's Project Manager field (its PM Slack ID follows), or type one on the Target setting tab." });
  }
  // the people asked on every release besides the project manager
  // (ECONOMICS_MENTIONS: member IDs, @handles or emails, comma-separated;
  // the finance side's reviewer by default): looked up when the button is
  // pressed, and one who cannot be found is left out with a note rather
  // than holding the post back
  const people = [who];
  const warnings = [];
  for (const extra of ECONOMICS_MENTIONS) {
    if (!extra || (who.id && who.id === extra) || (who.label || "").toLowerCase() === extra.toLowerCase()) continue;
    if (dryRun) { people.push({ mention: `@${extra}`, label: extra }); continue; }
    try {
      const found = await slack.resolveMention(extra);
      if (!found.id || found.id !== who.id) people.push(found);
    } catch (e) {
      warnings.push(`${extra} not tagged: ${String(e.message || e)}`);
    }
  }
  const to = people.map((p) => p.label).join(", ");
  const { text, blocks } = slack.composeEconomicsBlocks(snap, { mentions: people, by: s && s.email, link });
  if (dryRun) return res.json({ channel: st.channel, to, text, blocks });
  try {
    await slack.postMessage(st.channel, text, blocks);
    res.json({ ok: true, channel: st.channel, to, warning: warnings.length ? warnings.join("; ") : undefined,
               slack: slack.recordEconomicsPost(id, s && s.email) });
  } catch (e) {
    res.status(502).json({ error: String(e.message || e) });
  }
}));
/* The pre-announcement check (server/prelaunch.js): two days before a
 * launch is announced its Slack channel is worked out if nobody set one and
 * Airtable's deal is posted there for the project manager to confirm. GET
 * lists the launches to come and what has been done; POST runs it now, for
 * an admin: {dryRun: true} posts and saves nothing and returns what it
 * would do, {id} takes one launch whether or not it is due yet. */
const prelaunch = require("./prelaunch");
app.get("/api/prelaunch", route(async (_req, res) => res.json(prelaunch.status())));
app.post("/api/prelaunch/run", route(async (req, res) => {
  if (!adminSession(req, res)) return;
  const body = req.body || {};
  const id = body.id ? String(body.id).replace(/[^a-z0-9_]/g, "") : null;
  res.json(await prelaunch.run({ dryRun: !!body.dryRun, force: true, id }));
}));

/* The card to Slack, as a Block Kit message composed from the snapshot on
 * disk by the card's own rules (server/slack.js). The body says which
 * horizon the page is on ({horizon: "today" | "close"}) and whether its
 * Direct switch is on Spread ({directSpread: true}), in which case the
 * message is composed from the snapshot with variants.direct_spread laid
 * over it, as the page's cards are (web/src/ReleasePage.jsx), and says so;
 * on a line's page ({line: <key>}) the line's variant is laid over instead;
 * {dryRun: true} returns the message instead of posting it. */
app.post("/api/releases/:id/slack", route(async (req, res) => {
  const id = String(req.params.id).replace(/[^a-z0-9_]/g, "");
  const base = readSnapshot(id);
  if (!base) return res.status(404).json({ error: "unknown release" });
  const st = slack.stateFor(id);
  if (!st || !st.channel) return res.status(400).json({ error: "Set a Slack channel for this release on the Target setting tab first." });
  const horizon = req.body && req.body.horizon === "close" ? "close" : "today";
  const variant = base.variants && base.variants.direct_spread;
  const spread = !!(req.body && req.body.directSpread === true && variant && typeof variant === "object");
  // a line's page posts that line: its variant laid over the snapshot as the page lays it (ReleasePage.jsx)
  const lineKey = req.body && typeof req.body.line === "string" ? req.body.line.replace(/[^a-z0-9_]/gi, "") : "";
  const lines = base.variants && base.variants.lines;
  const lineVariant = lineKey && lines && typeof lines === "object"
    ? ((spread && base.variants.lines_direct && base.variants.lines_direct[lineKey]) || lines[lineKey] || null) : null;
  if (lineKey && !lineVariant) return res.status(400).json({ error: "unknown line" });
  const snap = lineVariant ? { ...base, ...lineVariant } : spread ? { ...base, ...variant } : base;
  const { text, blocks } = slack.composeSellThroughBlocks(snap, { horizon, direct: spread && !lineVariant });
  if (req.body && req.body.dryRun) return res.json({ channel: st.channel, text, blocks });
  try {
    await slack.postMessage(st.channel, text, blocks);
    const s = auth.sessionFrom(req);
    res.json({ ok: true, channel: st.channel, slack: slack.recordPost(id, s && s.email) });
  } catch (e) {
    res.status(502).json({ error: String(e.message || e) });
  }
}));

app.use(express.static(DIST));
app.get(/.*/, (_req, res) => res.sendFile(path.join(DIST, "index.html")));

const port = process.env.PORT || 10000;
/* A deploy without a persistent disk loses every page not in the repo. The
 * upcoming pages need only Airtable, so they are rebuilt at once when the
 * index lists one whose page is missing, seconds instead of the minutes the
 * boot refresh takes to pull the feeds and build the catalogue. */
function upcomingPagesMissing() {
  try {
    const rows = JSON.parse(fs.readFileSync(path.join(DATA, "index.json"), "utf8")).releases || [];
    return rows.some((r) => r.status === "upcoming" && !readSnapshot(r.id));
  } catch { return false; }
}
app.listen(port, () => {
  console.log(`launch-bi listening on :${port}`);
  if (upcomingPagesMissing()) {
    sheets.buildUpcoming().then((out) => console.log(`upcoming pages: ${out}`))
      .catch((e) => console.error(`upcoming pages: ${String((e && e.message) || e).slice(0, 300)}`));
  }
  sheets.startScheduler();
  prelaunch.start();
});
