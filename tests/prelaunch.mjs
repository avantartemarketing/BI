/* The pre-announcement check (server/prelaunch.js), against a stand-in
 * Slack and a stand-in model.
 *
 * Two days before a launch is announced: a launch without a channel has one
 * worked out from the workspace's channels and saved, and Airtable's deal
 * goes there with the project manager mentioned, once. A channel the model
 * was not sure of is still used, as its best guess, and the alert channel
 * is told where the figures went. Only a launch no channel has anything to
 * do with is held, and the alert channel hears why, once. A channel shared
 * with another company is never offered.
 *
 *   node tests/prelaunch.mjs
 */
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

let failed = 0;
const check = (cond, msg) => { if (!cond) { failed += 1; console.error("FAIL", msg); } };

// ---- the stand-in Slack
const seen = [];
const CHANNELS = [
  { id: "C1", name: "pejac", topic: { value: "ARM: B | Creative Producer: A" }, num_members: 14, created: 1685000000 },
  { id: "C2", name: "pejac-exhibition-project-team", num_members: 9, created: 1785000000 },
  { id: "C3", name: "insurance-pejac-exhibition-ams", num_members: 4, created: 1790000000 },
  { id: "C4", name: "pejac-studio-shared", num_members: 6, created: 1700000000, is_ext_shared: true },
  { id: "C5", name: "harland-miller", num_members: 11, created: 1720000000 },
  { id: "C6", name: "general", num_members: 200, created: 1500000000 },
  { id: "C7", name: "koons-le-27", num_members: 5, created: 1795000000 },
  { id: "C8", name: "jeff-koons", num_members: 12, created: 1600000000 },
];
const stub = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const parts = [];
  for await (const c of req) parts.push(c);
  let json = null;
  try { json = JSON.parse(Buffer.concat(parts).toString()); } catch { /* a GET */ }
  seen.push({ path: url.pathname, json });
  res.writeHead(200, { "Content-Type": "application/json" });
  if (url.pathname === "/api/conversations.list") return res.end(JSON.stringify({ ok: true, channels: CHANNELS }));
  if (url.pathname === "/api/chat.postMessage") return res.end(JSON.stringify({ ok: true, ts: "1.1", channel: "C1" }));
  res.end(JSON.stringify({ ok: false, error: "unknown_method" }));
});
await new Promise((r) => stub.listen(0, "127.0.0.1", r));

// ---- the dashboard's data: three launches announcing on Wednesday 6 January 2027, one a month on
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "prelaunch-"));
const app = path.join(tmp, "app");
fs.mkdirSync(path.join(app, "releases"), { recursive: true });
const work = (o) => ({ airtable_id: "1", name: "Work", unit_price: 2500, currency: "EUR", artist_profit_per_unit: 700, aa_profit_per_unit: 650,
  aa_profit_share: 0.5, artist_profit_share: 0.5, partner_profit_share: null, aa_revenue_share: null, artist_revenue_cut: null, ...o });
const LAUNCHES = [
  { id: "pejac_x", artist: "Pejac", title: "Multiple", announce: "2027-01-06", works: [work({ name: "Tide (Blue)" }), work({ airtable_id: "2", name: "Tide (Red)", aa_profit_per_unit: null })], pm: ["Miranda Curtis", "U023YDU3FAR"] },
  { id: "koons_x", artist: "Jeff Koons", title: "Multiple", announce: "2027-01-06", works: [work({})], pm: ["Claudia Hall", null] },
  { id: "miller_x", artist: "Harland Miller", title: "Star", announce: "2027-01-06", works: [work({ aa_profit_share: null, artist_profit_share: null, aa_revenue_share: 0.3, artist_revenue_cut: 0.7 })], pm: ["Ruth", "U0BSZHS2J3Z"] },
  { id: "later_x", artist: "Pejac", title: "Later", announce: "2027-02-10", works: [work({})], pm: ["Miranda Curtis", "U023YDU3FAR"] },
  { id: "nobody_x", artist: "Tschabalala Self", title: "Carma", announce: "2027-01-06", works: [work({})], pm: [null, null] },
];
fs.writeFileSync(path.join(app, "index.json"), JSON.stringify({ asOf: "2027-01-04", releases: LAUNCHES.map((l) => ({ id: l.id, artist: l.artist, releaseName: `${l.artist} · ${l.title} · 2027 Q1`, type: "LE", status: "upcoming" })) }));
fs.writeFileSync(path.join(app, "inputs.json"), JSON.stringify({ sourced: Object.fromEntries(LAUNCHES.map((l) => [l.id, { airtable: { products: l.works, project_manager: l.pm[0], pm_slack_id: l.pm[1] } }])) }));
for (const l of LAUNCHES) {
  fs.writeFileSync(path.join(app, "releases", `${l.id}.json`), JSON.stringify({ id: l.id, artist: l.artist, title: l.title, type: "LE",
    releaseName: `${l.artist} · ${l.title} · 2027 Q1`, windowStart: l.announce, economics: null, projectManager: null, derived: {} }));
}
Object.assign(process.env, {
  APP_DATA_PATH: app, SLACK_STATE_PATH: path.join(tmp, "slack.json"), SLACK_STATE_FALLBACK_PATH: path.join(tmp, "slack.json"),
  SLACK_BOT_TOKEN: "xoxb-test", SLACK_API: `http://127.0.0.1:${stub.address().port}/api/chat.postMessage`,
  SLACK_ALERT_CHANNEL: "bi-alerts", PUBLIC_URL: "https://bi.example.com",
});
delete process.env.ANTHROPIC_API_KEY;
delete process.env.PRELAUNCH_CHECK;
const require = createRequire(import.meta.url);
const prelaunch = require("../server/prelaunch.js");
const slack = require("../server/slack.js");

// ---- when a launch falls due
check(prelaunch.triggerDay("2027-01-06") === "2027-01-04", "a Wednesday announcement is due on the Monday");
check(prelaunch.triggerDay("2027-01-04") === "2027-01-01", `a Monday announcement is due on the Friday (${prelaunch.triggerDay("2027-01-04")})`);
check(prelaunch.triggerDay("2027-01-05") === "2027-01-01", `and so is a Tuesday one (${prelaunch.triggerDay("2027-01-05")})`);
check(!prelaunch.isDue("2027-01-06", "2027-01-03") && prelaunch.isDue("2027-01-06", "2027-01-04") && prelaunch.isDue("2027-01-06", "2027-01-06") && !prelaunch.isDue("2027-01-06", "2027-01-07"),
  "due from two days before to the announcement day, not before or after");

// ---- the shortlist: the artist's channels, never one shared with another company
const all = await slack.listChannels();
const short = prelaunch.shortlist({ artist: "Pejac", campaignCode: null }, all).map((c) => c.name);
check(short[0] === "pejac" && short.includes("pejac-exhibition-project-team") && !short.includes("pejac-studio-shared") && !short.includes("general"),
  `shortlist for Pejac: ${short.join(", ")}`);

// ---- the model stands in: sure of #pejac, torn between the two Koons channels
const asked = [];
const ask = async (launch, candidates) => {
  asked.push({ id: launch.id, names: candidates.map((c) => c.name) });
  if (launch.artist === "Pejac") return { channel: "pejac", sure: true, reason: "The artist's own channel." };
  if (launch.artist === "Jeff Koons") return { channel: "koons-le-27", sure: false, reason: "Either the artist's channel or the launch's." };
  if (launch.artist === "Harland Miller") return { channel: "general", sure: true, reason: "Made up." };
  return { channel: null, sure: false, reason: "None fits." };
};
const monday10 = new Date("2027-01-04T10:00:00Z");

// outside working hours nothing happens
let r = await prelaunch.run({ now: new Date("2027-01-04T03:00:00Z"), deps: { ask } });
check(r.skipped === "outside working hours" && !seen.some((s) => s.path.endsWith("postMessage")), `three in the morning: ${JSON.stringify(r)}`);
// a dry run posts and saves nothing
seen.length = 0;
r = await prelaunch.run({ now: monday10, dryRun: true, deps: { ask } });
const dry = Object.fromEntries(r.results.map((x) => [x.id, x]));
check(dry.pejac_x && dry.pejac_x.outcome === "would post" && dry.pejac_x.channel === "pejac", `dry run: ${JSON.stringify(dry.pejac_x).slice(0, 200)}`);
check(!seen.some((s) => s.path.endsWith("postMessage")) && !slack.stateFor("pejac_x"), "a dry run posts nothing and saves no channel");
check(!dry.later_x, "a launch a month off is not looked at");

// ---- the real run
seen.length = 0; asked.length = 0;
r = await prelaunch.run({ now: monday10, deps: { ask } });
const got = Object.fromEntries(r.results.map((x) => [x.id, x]));
const posts = seen.filter((s) => s.path.endsWith("postMessage")).map((s) => s.json);
const to = (ch) => posts.filter((p) => p.channel === `#${ch}`);

// Pejac: channel found, saved, figures posted with the project manager mentioned
check(got.pejac_x.outcome === "posted" && got.pejac_x.channel === "pejac", `Pejac posted: ${JSON.stringify(got.pejac_x).slice(0, 200)}`);
const st = slack.stateFor("pejac_x");
check(st && st.channel === "pejac" && st.updatedBy === prelaunch.FINDER && st.lastEconomicsAt, `the channel is saved on the release, and the post recorded: ${JSON.stringify(st)}`);
check(to("pejac").length === 1, `one message to #pejac (${to("pejac").length})`);
const body = JSON.stringify(to("pejac")[0] || {});
check(/Unit economics to confirm · Pejac/.test(body) && /announcing 6 Jan/.test(body), "headed as the unit economics, with the announcement day");
check(/<@U023YDU3FAR> please check these are correct/.test(body), "the project manager is mentioned and asked to confirm");
check(/AA profit per unit/.test(body) && /Artist profit per unit/.test(body) && /Profit share/.test(body) && /Revenue share/.test(body), "the four figures have their columns");
check(/€650/.test(body) && /€700/.test(body) && /AA 50%, Artist 50%/.test(body), "Airtable's figures are in the table");
check(/not filled in/.test(body) && /Some are not filled in yet/.test(body), "a blank in Airtable is said, not hidden");
check(/Blue/.test(body) && /Red/.test(body), "a row per work");

// Koons: the model was not sure, so its best guess is used and the alert channel is told
check(got.koons_x.outcome === "posted" && got.koons_x.channel === "koons-le-27" && got.koons_x.channelFound.sure === false, `Koons posted on a best guess: ${JSON.stringify(got.koons_x).slice(0, 240)}`);
check(to("koons-le-27").length === 1 && /Claudia Hall, please check/.test(JSON.stringify(to("koons-le-27")[0])), "the figures go to the guessed channel, a PM without a Slack ID named");
check(to("bi-alerts").some((p) => /Jeff Koons/.test(p.text) && /#koons-le-27 on a best guess/.test(p.text)), "the alert says where the figures went and that it was a guess");
check(to("bi-alerts").some((p) => /Jeff Koons/.test(p.text) && /nobody was mentioned/.test(p.text)), "and that nobody was mentioned");
check(!to("bi-alerts").some((p) => /Pejac/.test(p.text)), "a channel the model was sure of raises no alert");
// Harland Miller: a channel that was never on the shortlist is not taken, whatever the model says; the artist's own stands in
check(got.miller_x.outcome === "posted" && got.miller_x.channel === "harland-miller" && to("general").length === 0, `an answer off the shortlist is not used: ${JSON.stringify(got.miller_x).slice(0, 200)}`);
check(/AA 30%, Artist 70%/.test(JSON.stringify(to("harland-miller"))), "the revenue share is shown for a revenue deal");
// no channel carries the artist's name: the model is not asked at all
check(got.nobody_x.outcome === "held" && /no public channel/.test(got.nobody_x.reason) && !asked.some((a) => a.id === "nobody_x"), `no candidates, no question: ${JSON.stringify(got.nobody_x).slice(0, 200)}`);

// ---- once only: the next half hour posts nothing and alerts nothing new
seen.length = 0;
r = await prelaunch.run({ now: new Date("2027-01-04T10:30:00Z"), deps: { ask } });
check(r.results.find((x) => x.id === "pejac_x").outcome === "already sent", "Pejac is not sent twice");
check(!seen.some((s) => s.path.endsWith("postMessage")), `and a held launch is not reported twice (${seen.filter((s) => s.path.endsWith("postMessage")).length} posts)`);

// ---- a person sets the channel for the held launch: the figures follow on the next run
slack.setSlack("nobody_x", { channel: "general" }, "someone@example.com");
seen.length = 0;
r = await prelaunch.run({ now: new Date("2027-01-04T11:00:00Z"), deps: { ask } });
check(r.results.find((x) => x.id === "nobody_x").outcome === "posted" && seen.some((x) => x.path.endsWith("postMessage") && x.json.channel === "#general"), "a channel set by hand is used as it is");

// ---- without the model: only a channel named for the artist and nothing else
const none = { ask: async () => null };
let f = await prelaunch.findChannel({ artist: "Harland Miller", works: [], campaignCode: null }, none);
check(f.channel === "harland-miller" && f.by === "name" && f.sure === true, `no model, the one channel carrying the artist's name: ${JSON.stringify(f)}`);
f = await prelaunch.findChannel({ artist: "Pejac", works: [], campaignCode: null }, none);
check(f.channel === "pejac" && f.sure === false, `no model, several that could be: the shortest, as a guess: ${JSON.stringify(f)}`);
f = await prelaunch.findChannel({ artist: "Mark Koons", works: [], campaignCode: null }, none);
check(f.channel === null, `no model, and only a word of the name matches: no guess: ${JSON.stringify(f)}`);

// ---- what is coming
const status = prelaunch.status(monday10);
const later = status.launches.find((l) => l.id === "later_x");
check(later && later.due === "2027-02-08" && later.dueNow === false && later.sent === null, `status lists the launch to come: ${JSON.stringify(later)}`);
check(status.launches.find((l) => l.id === "pejac_x").sent, "and the one already sent");

// ---- switched off
process.env.PRELAUNCH_CHECK = "off";
r = await prelaunch.run({ now: monday10, deps: { ask } });
check(/switched off/.test(r.skipped || ""), "PRELAUNCH_CHECK=off switches it off");

stub.close();
console.log(failed ? `${failed} check(s) failed` : "prelaunch: all checks passed");
process.exit(failed ? 1 : 0);
