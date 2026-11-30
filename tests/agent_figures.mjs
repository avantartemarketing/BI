/* The figures the Agent puts in the chat, without a browser:
 *
 *   - the check every figure passes before it is drawn (server/agent/charts.js):
 *     each form's shape, what is kept, and the plain words that say what to
 *     put right;
 *   - what the drawing shares (web/src/agentFormat.mjs): how a number reads,
 *     the colour each series takes, what a status word means, an axis's round
 *     steps, labels moved apart, and the table every chart can be read as.
 *
 * The figures a diagnosis draws from its evidence are in tests/agent_skill.mjs.
 *                                                  node tests/agent_figures.mjs */
import assert from "node:assert";
import { createRequire } from "node:module";
import { SERIES, RAMP, HEAT, inkOn, fmtValue, fmtSigned, toneOf, statusWord, tableView, tableText, asTSV, niceTicks, spreadLabels, shortLabel, someTicks, looksOf } from "../web/src/agentFormat.mjs";

const require = createRequire(import.meta.url);
const { check, TYPES } = require("../server/agent/charts.js");
const { TOOL_DEFS } = require("../server/agent/tools.js");

// ---- the forms: the tool offers exactly the ones the check knows
assert.deepStrictEqual(TYPES, ["line", "area", "bar", "stacked_bar", "hbar", "diverging", "dumbbell", "split", "funnel", "waterfall", "meters", "heatmap", "scatter", "tiles", "table"]);
const tool = TOOL_DEFS.find((t) => t.name === "make_chart");
assert.deepStrictEqual(tool.input_schema.properties.type.enum, TYPES);
for (const t of TYPES) assert.ok(tool.description.includes(t), `the tool says when to use ${t}`);
assert.ok(!tool.description.includes(String.fromCharCode(0x2014)));

// ---- every figure has a known form and a title
assert.throws(() => check({ type: "radar", title: "x" }), /type must be one of line, area/);
assert.throws(() => check({ type: "line", x: ["a"], series: [{ name: "s", values: [1] }] }), /Give the figure a title/);
assert.throws(() => check(null), /type must be/);

// ---- x and series
const two = { title: "T", x: ["2026-09-03", "2026-09-04"], series: [{ name: "Units", values: [1, null], style: "actual" }, { name: "Plan", values: [2, 3], style: "nonsense" }] };
const line = check({ type: "line", ...two, subtitle: "  Units,\n 3-4 Sep ", source: "Shopify orders", note: "A caveat", marks: [{ at: "2026-09-04", label: "Today" }, { at: "no such day" }], band: { name: "Usual", low: [0, 1], high: [2, 4] }, end_labels: true, extra: "dropped" });
assert.deepStrictEqual(line, { type: "line", title: "T", subtitle: "Units, 3-4 Sep", source: "Shopify orders", note: "A caveat", format: "number", x: ["2026-09-03", "2026-09-04"],
  series: [{ name: "Units", values: [1, null], style: "actual" }, { name: "Plan", values: [2, 3], style: undefined }], x_label: undefined, y_label: undefined,
  marks: [{ i: 1, label: "Today" }], band: { name: "Usual", low: [0, 1], high: [2, 4] }, end_labels: true }, "what is kept, and nothing else");
assert.throws(() => check({ type: "line", title: "T", x: ["a"], series: [{ name: "s", values: [1, 2] }] }), /Series 1 has 2 values for 1 x labels/);
assert.throws(() => check({ type: "line", title: "T", x: ["a"], series: [{ name: "s", values: ["1"] }] }), /not a number or null/);
assert.throws(() => check({ type: "line", title: "T", x: [], series: [] }), /x needs 1 to 400 labels/);
assert.throws(() => check({ type: "line", ...two, band: { low: [0], high: [1, 2] } }), /band needs low and high, each 2 numbers/);
assert.throws(() => check({ type: "bar", title: "T", x: ["a"], series: Array.from({ length: 9 }, () => ({ name: "s", values: [1] })) }), /1 to 8 series/);
assert.throws(() => check({ type: "hbar", title: "T", x: Array.from({ length: 41 }, (_, i) => `r${i}`), series: [{ name: "s", values: Array(41).fill(1) }] }), /at most 40 rows/);
assert.throws(() => check({ type: "stacked_bar", title: "T", x: ["a"], series: [{ name: "s", values: [-1] }] }), /negative value/);
assert.strictEqual(check({ type: "column", ...two }).type, "bar", "a column chart is a bar chart");
assert.strictEqual(check({ type: "area", title: "T", x: ["a", "b"], series: [{ name: "s", values: [1, 2] }], format: "euro" }).format, "euro");
// one signed series either side of a line; two values a row; a whole in its parts
assert.deepStrictEqual(check({ type: "diverging", title: "T", x: ["Visits", "Ads"], series: [{ name: "Units", values: [-4, 1] }], baseline: "Plan" }).baseline, "Plan");
assert.throws(() => check({ type: "diverging", ...two }), /exactly 1 series/);
assert.throws(() => check({ type: "dumbbell", title: "T", x: ["a"], series: [{ name: "s", values: [1] }] }), /exactly 2 series/);
assert.throws(() => check({ type: "split", title: "T", x: ["All"], series: [{ name: "a", values: [1] }] }), /2 to 6 series/);
assert.strictEqual(check({ type: "donut", title: "T", x: ["All"], series: [{ name: "a", values: [1] }, { name: "b", values: [3] }] }).type, "split", "never a pie: a whole in its parts is a bar");

// ---- items: tiles, a funnel, a waterfall, meters
const tiles = check({ type: "tiles", title: "Where it stands", items: [{ label: "Sold", value: 5, delta: -28, delta_note: "against the plan", good: "up", spark: [1, 2, "x", 5] }, { label: "Open rate", value: 0.16, format: "percent", tone: "loud" }, { label: "State", value: "Not started" }] });
assert.deepStrictEqual(tiles.items[0], { label: "Sold", value: 5, format: "number", note: undefined, delta: -28, delta_format: undefined, delta_note: "against the plan", good: "up", tone: undefined, spark: [1, 2, 5] });
assert.deepStrictEqual([tiles.items[1].format, tiles.items[1].tone, tiles.items[2].value], ["percent", undefined, "Not started"]);
assert.throws(() => check({ type: "tiles", title: "T", items: [] }), /1 to 6 items/);
assert.throws(() => check({ type: "tiles", title: "T", items: [{ label: "x" }] }), /Tile 1 needs a value/);
assert.throws(() => check({ type: "funnel", title: "T", items: [{ label: "a", value: 10 }] }), /2 to 10 items/);
assert.strictEqual(check({ type: "funnel", title: "T", items: [{ label: "Visits", value: 100, compare: 120 }, { label: "Entries", value: 3 }] }).compare_name, "Compared with");
const fall = [{ label: "Plan", value: 33, total: true }, { label: "Visits", value: -4 }, { label: "Turning into less", value: -23 }, { label: "Ads", value: -1 }, { label: "Now", value: 5, total: true }];
assert.strictEqual(check({ type: "waterfall", title: "T", items: fall }).items.length, 5);
assert.throws(() => check({ type: "waterfall", title: "T", items: fall.map((t) => (t.label === "Now" ? { ...t, value: 9 } : t)) }), /The steps do not add up: they reach 5 where "Now" says 9/, "a bridge that does not add up is not drawn");
assert.throws(() => check({ type: "waterfall", title: "T", items: fall.slice(1) }), /starts from a total/);
assert.throws(() => check({ type: "meters", title: "T", items: [{ label: "a", value: 5, target: 0 }] }), /target above zero/);
assert.strictEqual(check({ type: "meters", title: "T", target_name: "Edition", items: [{ label: "a", value: 5, target: 10 }] }).target_name, "Edition");

// ---- a heat grid, a scatter
assert.deepStrictEqual(check({ type: "heatmap", title: "T", x: ["Mon", "Tue"], y: ["Email"], values: [[1, null]] }).values, [[1, null]]);
assert.throws(() => check({ type: "heatmap", title: "T", x: ["Mon", "Tue"], y: ["Email", "Ads"], values: [[1, 2]] }), /one row per y label: 2 rows of 2/);
assert.throws(() => check({ type: "scatter", title: "T", points: [{ x: 1 }] }), /scatter needs 2 to 500 points/);
assert.strictEqual(check({ type: "scatter", title: "T", points: [{ x: 1, y: 2, label: "a" }, { x: 2, y: 3, group: "g" }], x_format: "euro" }).x_format, "euro");

// ---- a table whose cells can draw
const table = check({ type: "table", title: "T", columns: [{ name: "Launch" }, { name: "Units", format: "number", as: "bar" }, { name: "Against plan", as: "diff" }, { name: "Change", format: "percent", as: "delta", good: "up" }, { name: "Trend", as: "spark" }, { name: "Reading", as: "status" }],
  rows: [["Warhol", 895, -0.46, -0.1, [1, 2, 3], "Well short"], { section: "Earlier" }, ["Dali", 620, 0.08, null, [3, 2], { label: "Ahead", tone: "good" }], ["Total", 1515, null, null, null, { label: "Fine", tone: "shiny" }]], total_row: true, highlight_column: 1 });
assert.deepStrictEqual(table.columns.map((c) => [c.as, c.format]), [["text", undefined], ["bar", "number"], ["diff", "percent"], ["delta", "percent"], ["spark", undefined], ["status", undefined]]);
assert.deepStrictEqual(table.rows[0][5], { label: "Well short" }, "a status word; the browser reads its tone");
assert.deepStrictEqual(table.rows[1], { section: "Earlier" });
assert.deepStrictEqual([table.rows[2][5], table.rows[3][5]], [{ label: "Ahead", tone: "good" }, { label: "Fine" }], "a tone nobody listed is dropped");
assert.deepStrictEqual([table.total_row, table.highlight_column], [true, 1]);
assert.throws(() => check({ type: "table", title: "T", columns: [{ name: "a" }], rows: [["x"]] }), /2 to 8 columns/);
assert.throws(() => check({ type: "table", title: "T", columns: [{ name: "a" }, { name: "b" }], rows: [["x"]] }), /Row 1 needs 2 cells/);
assert.throws(() => check({ type: "table", title: "T", columns: [{ name: "a" }, { name: "b", as: "bar" }], rows: [["x", "12"]] }), /draws its value, so it needs a number/);
assert.throws(() => check({ type: "table", title: "T", columns: [{ name: "a" }, { name: "b", as: "spark" }], rows: [["x", [1]]] }), /sparkline takes 2 to 90/);
assert.strictEqual(check({ type: "table", title: "T", columns: [{ name: "By this point" }, { name: "This launch" }], rows: [["Visits", "1,940"]] }).columns[1].name, "This launch", "a no-break space in a name is kept");

// ---- how a number reads
assert.strictEqual(fmtValue("number")(1940), "1,940");
assert.strictEqual(fmtValue("number")(12.34), "12.3");
assert.strictEqual(fmtValue("number", true)(18250), "18.3k");
assert.strictEqual(fmtValue("percent")(0.163), "16.3%");
assert.strictEqual(fmtValue("percent")(0.0032), "0.3%");
assert.strictEqual(fmtValue("percent")(0.0004), "0.04%");
assert.strictEqual(fmtValue("euro")(18250), "€18,250");
assert.strictEqual(fmtValue("euro")(12.5), "€12.50");
assert.strictEqual(fmtValue("euro", true)(72708), "€72.7k");
assert.strictEqual(fmtValue("number")(null), "-");
assert.strictEqual(fmtValue("number")("Not started"), "Not started", "a few words are shown as written");
assert.deepStrictEqual([fmtSigned("number")(-28), fmtSigned("number")(12), fmtSigned("number")(0), fmtSigned("percent")(3.006), fmtSigned("euro")(-450)], ["−28", "+12", "0", "+300.6%", "−€450"]);

// ---- colour: the order starts from the dashboard's indigo and orange, and status colours never name a series
assert.deepStrictEqual(SERIES.slice(0, 2), ["#5e6ad2", "#e8915a"]);
assert.strictEqual(new Set(SERIES).size, 8);
for (const status of ["#0f7052", "#8a5f00", "#b8461d"]) assert.ok(!SERIES.includes(status));
assert.deepStrictEqual([RAMP.length, HEAT.length], [4, 7]);
assert.deepStrictEqual([inkOn("#5e6ad2"), inkOn("#e8915a"), inkOn("#d1a01f"), inkOn("#3f4bb0")], ["#ffffff", "#1b1b1c", "#1b1b1c", "#ffffff"], "a label inside a fill is white, or near-black on the light hues");
// a styled series keeps the dashboard's meaning; the rest take the order in turn and skip what is taken
assert.deepStrictEqual(looksOf([{ style: "actual" }, { style: "comparison" }, { style: "comparison" }, { style: "target" }, { style: "benchmark" }, { style: "muted" }]).map((l) => l.color), ["#5e6ad2", "#e8915a", "#4fb0e2", "#a1a1aa", "#1b1b1c", "#c4c4c8"]);
assert.deepStrictEqual(looksOf([{}, {}, {}]).map((l) => l.color), SERIES.slice(0, 3));
assert.deepStrictEqual(looksOf([{ style: "negative" }, {}, { style: "positive" }, {}]).map((l) => l.color), ["#e8915a", "#4fb0e2", "#5e6ad2", "#c44f90"], "indigo and orange are not handed out twice");
assert.deepStrictEqual(looksOf([{ style: "target" }, { style: "benchmark" }]).map((l) => [l.ref, l.da]), [[true, "4 4"], [true, "1 4"]]);

// ---- what a status word means
assert.deepStrictEqual(["Ahead", "In line", "Short", "Well short", "Not started", "Too few to read", "Purple"].map(toneOf), ["good", "good", "warn", "bad", "none", "none", "none"]);
assert.deepStrictEqual(statusWord("**Well short**"), { label: "Well short", tone: "bad" });
assert.deepStrictEqual(statusWord("Not started"), { label: "Not started", tone: "none" });
assert.strictEqual(statusWord("1,940"), null, "a figure is not a status");
assert.strictEqual(statusWord("Low, but 98,000 only went today"), null, "nor is a sentence");

// ---- an axis in round steps, through zero
assert.deepStrictEqual(niceTicks(0, 134), { min: 0, max: 150, ticks: [0, 50, 100, 150] });
assert.deepStrictEqual(niceTicks(0, 0), { min: 0, max: 1, ticks: [0, 0.5, 1] });
assert.deepStrictEqual(niceTicks(-23, 4).ticks.includes(0), true);
assert.ok(niceTicks(-23, 4).min <= -23 && niceTicks(-23, 4).max >= 4);
assert.deepStrictEqual(niceTicks(-50, 0).ticks, [-60, -40, -20, 0]);
// labels down a line chart's edge are moved apart and kept on the plot, in their order
assert.deepStrictEqual(spreadLabels([100, 102, 50], 14, 0, 200), [100, 114, 50]);
assert.deepStrictEqual(spreadLabels([195, 198], 14, 0, 200), [186, 200]);
assert.deepStrictEqual(spreadLabels([2, 4], 14, 10, 200), [10, 24]);
assert.deepStrictEqual([shortLabel("2026-09-03"), shortLabel("2026-09"), shortLabel("Day 2")], ["3 Sep", "Sep 26", "Day 2"]);
assert.deepStrictEqual(someTicks(["a", "b", "c"]), [[0, "a"], [1, "b"], [2, "c"]]);
assert.strictEqual(someTicks(Array.from({ length: 30 }, (_, i) => `d${i}`)).length, 6);

// ---- every chart can be read as a table
assert.deepStrictEqual(tableView(line), { head: ["", "Units", "Plan", "Usual, low", "Usual, high"], rows: [["2026-09-03", "1", "2", "0", "2"], ["2026-09-04", "", "3", "1", "4"]], numeric: [false, true, true, true, true] });
assert.deepStrictEqual(tableView(check({ type: "diverging", title: "T", x: ["Visits"], series: [{ name: "Units", values: [-4] }] })).rows, [["Visits", "−4"]]);
assert.deepStrictEqual(tableView(check({ type: "waterfall", title: "T", items: fall })).rows.map((r) => r.slice(1)), [["", "33"], ["−4", "29"], ["−23", "6"], ["−1", "5"], ["", "5"]]);
assert.deepStrictEqual(tableView(check({ type: "funnel", title: "T", items: [{ label: "Visits", value: 200 }, { label: "Entries", value: 3 }] })).rows, [["Visits", "200", ""], ["Entries", "3", "1.5%"]]);
assert.deepStrictEqual(tableView(check({ type: "split", title: "T", x: ["All"], series: [{ name: "Email", values: [3] }, { name: "Ads", values: [1] }] })).rows, [["All", "3 (75%)", "1 (25%)", "4"]]);
assert.deepStrictEqual(tableView(check({ type: "meters", title: "T", items: [{ label: "Red", value: 412, target: 500 }] })).rows, [["Red", "412", "500", "82.4%"]]);
assert.strictEqual(tableView(tiles), null, "tiles are their own table");
assert.strictEqual(tableView(table), null);
// and a table figure copies out as plain cells
assert.deepStrictEqual(tableText(table).rows[0], ["Warhol", "895", "−46%", "−10%", "1, 2, 3", "Well short"]);
assert.strictEqual(asTSV(["a", "b"], [["1", "x\ty"], [null, "z"]]), "a\tb\n1\tx y\n\tz");

console.log("agent figures: ok");
