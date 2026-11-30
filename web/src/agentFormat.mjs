/* What the Agent's figures share that is not drawing: how a number reads,
 * the colours a series takes, what a status word means, and the table every
 * figure can be read as. Plain JavaScript, no JSX: tests/agent_figures.mjs.
 *
 * Colour. The dashboard's own cards need only its indigo and its orange. A
 * figure in the chat can carry up to eight series, so the order below starts
 * from those two and goes on through six more hues, chosen and ordered with
 * the palette validator of the chart method the figures follow (lightness
 * band, chroma floor, neighbours told apart with and without colour vision:
 * worst neighbouring pair 13.3 for red-green colour blindness and 21.4 with
 * full vision, where 8 and 15 are the bars; the first three hold in any
 * pairing, for a scatter). Orange, sky and gold sit under 3:1 on white, so a
 * figure never leans on colour alone: every one has its key, its readout and
 * its table. Green, amber and red are kept for status and never name a series. */

export const SERIES = ["#5e6ad2", "#e8915a", "#4fb0e2", "#c44f90", "#d1a01f", "#1f9e8f", "#8e52b5", "#4c9a54"];
/* one hue, light to dark, for ordered marks (the light end still clears 2:1 on white) and for a heat scale */
export const RAMP = ["#a7aeec", "#7c86dd", "#5e6ad2", "#3f4bb0"];
export const HEAT = ["#f3f4fd", "#dfe2f9", "#c3c8f2", "#a7aeec", "#7c86dd", "#5e6ad2", "#3f4bb0"];
/* the ink a label takes inside a fill: white, or near-black on the light hues */
const DARK_INK = new Set(["#e8915a", "#4fb0e2", "#d1a01f", "#7c86dd", "#a7aeec", "#c3c8f2", "#dfe2f9", "#f3f4fd", "#d9d9de", "#eceefc", "#f7f7f9"]);
export const inkOn = (fill) => (DARK_INK.has(String(fill).toLowerCase()) ? "#1b1b1c" : "#ffffff");

const loc = (v, d) => Number(v).toLocaleString("en-GB", { maximumFractionDigits: d });
const compactN = (v) => (Math.abs(v) >= 1e6 ? loc(v / 1e6, 1) + "m" : Math.abs(v) >= 1000 ? loc(v / 1000, 1) + "k" : loc(v, Math.abs(v) < 10 ? 2 : 1));

/* a formatter for a figure's values: "number" | "percent" (a fraction of one) | "euro" | "units"; compact for axes */
export function fmtValue(format, compact) {
  return (v) => {
    if (v == null || v === "" || (typeof v === "number" && !isFinite(v))) return "-";
    if (typeof v === "string") return v;
    switch (format) {
      case "percent": { const p = v * 100, a = Math.abs(p); return loc(p, a > 0 && a < 0.095 ? 2 : 1) + "%"; }
      case "euro": { const a = Math.abs(v), cents = a < 100 && !Number.isInteger(a);   // cents only on a small sum that has them, and then both
        return (v < 0 ? "\u2212" : "") + "€" + (compact ? compactN(a) : a.toLocaleString("en-GB", { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 })); }
      default: return compact ? compactN(v) : loc(v, Math.abs(v) < 10 ? 2 : Math.abs(v) < 1000 ? 1 : 0);
    }
  };
}

/* the same with its sign said: +12, -4, +3.2%, -€450; nothing for zero but the figure */
export function fmtSigned(format) {
  const f = fmtValue(format, false);
  return (v) => {
    if (v == null || (typeof v === "number" && !isFinite(v))) return "-";
    const s = f(Math.abs(v));
    return v > 0 ? "+" + s : v < 0 ? "−" + s : s;
  };
}

/* What a status word means, for the pill it is shown in: good, warn, bad, info or none. The words are the ones
 * the Agent's readings use (ahead, in line, short, well short, not started, too few to read) and their plain
 * relatives; a word nobody listed is a quiet grey pill, never a guess. */
const TONE_WORDS = [
  ["none", /^(not started|not yet|too (few|early|soon)( to (read|say|tell))?|no data|not known|unknown|n\/?a|none yet|paused|closed|upcoming|early days)$/],
  ["bad", /^(well (short|behind|below|under)|far (short|behind|below)|very (low|weak)|weak|poor|broken|failing|missing|off track|critical)$/],
  ["warn", /^(short|a little short|slightly short|behind|below|under|low|slow|late|at risk|watch|mixed|soft)$/],
  ["good", /^(ahead|well ahead|in line|on track|on plan|on target|above|over|strong|healthy|fine|good|ok|okay|done|sold out|complete|working)$/],
  ["info", /^(new|live|open|note|info)$/],
];
export function toneOf(label) {
  const s = String(label || "").trim().toLowerCase().replace(/[.!]+$/, "");
  if (!s) return "none";
  for (const [tone, re] of TONE_WORDS) if (re.test(s)) return tone;
  return "none";
}
/* a table cell that is nothing but a status word: the word, for a pill */
export function statusWord(text) {
  const s = String(text || "").trim().replace(/^\*\*(.*)\*\*$/, "$1").trim();
  if (!s || s.length > 24) return null;
  const tone = toneOf(s);
  if (tone !== "none") return { label: s, tone };
  return /^(not started|too few to read|too early to (say|read|tell))$/i.test(s) ? { label: s, tone: "none" } : null;
}

/* The table a figure can be read as: { head: [..], rows: [[..]], numeric: [bool] }. Every figure has one, so no
 * value is reachable by hover alone. Tiles and tables are their own, so they have none. */
export function tableView(spec) {
  if (!spec) return null;
  const f = fmtValue(spec.format, false);
  const head = [], rows = [];
  const done = (numeric) => ({ head, rows, numeric: numeric || head.map((_, i) => i > 0) });
  switch (spec.type) {
    case "tiles": case "table": return null;
    case "scatter": {
      const fx = fmtValue(spec.x_format, false);
      head.push("Point", spec.x_label || "x", spec.y_label || "y");
      const grouped = spec.points.some((p) => p.group);
      if (grouped) head.push("Group");
      for (const p of spec.points) rows.push([p.label || "", fx(p.x), f(p.y), ...(grouped ? [p.group || ""] : [])]);
      return done([false, true, true, false]);
    }
    case "funnel": {
      const cmp = spec.items.some((t) => t.compare !== undefined);
      head.push("Step", "Count", "Of the step before", ...(cmp ? [spec.compare_name || "Compared with"] : []));
      spec.items.forEach((t, i) => { const prev = i ? spec.items[i - 1].value : null; rows.push([t.label, f(t.value), prev > 0 ? fmtValue("percent")(t.value / prev) : "", ...(cmp ? [t.compare !== undefined ? f(t.compare) : ""] : [])]); });
      return done();
    }
    case "waterfall": {
      head.push("", "Change", "Level");
      let run = 0;
      const s = fmtSigned(spec.format);
      for (const t of spec.items) { if (t.total) { run = t.value; rows.push([t.label, "", f(run)]); } else { run += t.value; rows.push([t.label, s(t.value), f(run)]); } }
      return done();
    }
    case "meters": {
      head.push("", "So far", spec.target_name || "Target", "Share");
      for (const t of spec.items) rows.push([t.label, f(t.value), f(t.target), fmtValue("percent")(t.value / t.target)]);
      return done();
    }
    case "heatmap": {
      head.push("", ...spec.x);
      spec.y.forEach((y, i) => rows.push([y, ...spec.values[i].map((v) => (v == null ? "" : f(v)))]));
      return done();
    }
    case "split": {
      head.push("", ...spec.series.map((s) => s.name), "Total");
      spec.x.forEach((x, i) => {
        const vals = spec.series.map((s) => s.values[i] || 0), tot = vals.reduce((a, b) => a + b, 0);
        rows.push([x, ...vals.map((v) => `${f(v)}${tot > 0 ? ` (${fmtValue("percent")(v / tot)})` : ""}`), f(tot)]);
      });
      return done();
    }
    default: {
      // x and series: line, area, bar, stacked_bar, hbar, diverging, dumbbell
      const val = spec.type === "diverging" ? fmtSigned(spec.format) : f;
      head.push(spec.x_label || "", ...spec.series.map((s) => s.name));
      if (spec.band) head.push(`${spec.band.name}, low`, `${spec.band.name}, high`);
      spec.x.forEach((x, i) => rows.push([x, ...spec.series.map((s) => (s.values[i] == null ? "" : val(s.values[i]))), ...(spec.band ? [spec.band.low[i] == null ? "" : f(spec.band.low[i]), spec.band.high[i] == null ? "" : f(spec.band.high[i])] : [])]));
      return done();
    }
  }
}

/* a table figure as plain cells, for copying out: a pill by its word, a small line by its numbers */
export function tableText(spec) {
  const cols = spec.columns;
  const text = (c, v) => {
    if (v === null || v === undefined) return "";
    if (c.as === "status") return v.label || "";
    if (c.as === "spark") return (v || []).join(", ");
    if (typeof v !== "number") return String(v);
    return c.as === "delta" || c.as === "diff" ? fmtSigned(c.format || (c.as === "diff" ? "percent" : undefined))(v) : fmtValue(c.format, false)(v);
  };
  return { head: cols.map((c) => c.name), rows: spec.rows.map((r) => (Array.isArray(r) ? r.map((v, i) => text(cols[i], v)) : [r.section, ...cols.slice(1).map(() => "")])) };
}

/* a table as text a spreadsheet or a message takes: tabs between cells, a line a row */
export const asTSV = (head, rows) => [head, ...rows].map((r) => r.map((c) => String(c == null ? "" : c).replace(/[\t\n]+/g, " ")).join("\t")).join("\n");

/* an axis over [lo, hi] that includes 0: round steps (1, 2, 2.5 or 5 times a power of ten) */
export function niceTicks(lo, hi, want = 3) {
  const top = (v) => {
    if (!(v > 0)) return { max: 1, ticks: [0, 1] };
    const raw = v / want, p = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw);
    const ticks = [0];
    for (let t = step; t < v + step - 1e-9; t += step) ticks.push(Math.round(t * 1e6) / 1e6);
    return { max: ticks[ticks.length - 1], ticks };
  };
  if (lo >= 0) { const a = top(hi || 1); return { min: 0, max: a.max, ticks: a.ticks }; }
  if (hi <= 0) { const a = top(-lo || 1); return { min: -a.max, max: 0, ticks: a.ticks.map((t) => (t ? -t : 0)).reverse() }; }
  const a = top(Math.max(hi, -lo));
  const step = a.ticks[1];
  const ticks = [...a.ticks.slice(1).map((t) => -t).reverse().filter((t) => t >= lo - step + 1e-9), ...a.ticks.filter((t) => t <= hi + step - 1e-9)];
  return { min: ticks[0], max: ticks[ticks.length - 1], ticks };
}

/* Labels down a line chart's right edge, each beside its line's end: [{ y }] in pixels, moved apart to at least
 * `gap` between neighbours and kept inside [top, bottom], in their order down the chart. Returns the new ys. */
export function spreadLabels(ys, gap, top, bottom) {
  const order = ys.map((y, i) => [y, i]).sort((a, b) => a[0] - b[0]);
  const out = order.map(([y]) => y);
  for (let i = 1; i < out.length; i++) if (out[i] - out[i - 1] < gap) out[i] = out[i - 1] + gap;
  const over = out.length ? out[out.length - 1] - bottom : 0;
  if (over > 0) { for (let i = 0; i < out.length; i++) out[i] -= over; for (let i = out.length - 2; i >= 0; i--) if (out[i + 1] - out[i] < gap) out[i] = out[i + 1] - gap; }
  if (out.length && out[0] < top) { const d = top - out[0]; for (let i = 0; i < out.length; i++) out[i] += d; }
  const res = [];
  order.forEach(([, i], k) => { res[i] = out[k]; });
  return res;
}

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/* "2026-09-03" -> "3 Sep", "2026-09" -> "Sep 26", anything else as it is */
export function shortLabel(s) {
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${Number(m[3])} ${MON[Number(m[2]) - 1]}`;
  m = /^(\d{4})-(\d{2})$/.exec(s);
  if (m) return `${MON[Number(m[2]) - 1]} ${m[1].slice(2)}`;
  return s;
}
/* the labels an axis of n places has room for: [[index, label]], all of them up to `all`, else about `want` */
export function someTicks(labels, want = 6, all = 8) {
  const n = labels.length;
  if (n <= all) return labels.map((l, i) => [i, shortLabel(l)]);
  const step = Math.ceil(n / want);
  const out = [];
  for (let i = 0; i < n; i += step) out.push([i, shortLabel(labels[i])]);
  return out;
}

/* The colour and the stroke each series takes. A series with a style keeps the dashboard's meaning (the actual
 * in indigo, a target grey and dashed, a benchmark dotted, a projection dashed, context a quiet grey); the rest
 * take the series order in turn, skipping the indigo and the orange a styled series already wears. */
const INDIGO_STYLES = new Set(["actual", "positive", "projection"]);
export function looksOf(series) {
  const used = new Set();
  for (const s of series) { if (INDIGO_STYLES.has(s.style)) used.add(0); if (s.style === "negative") used.add(1); }
  let k = 0;
  const next = () => { while (used.has(k) && k < SERIES.length - 1) k++; used.add(k); return SERIES[k]; };
  return series.map((s) => {
    switch (s.style) {
      case "actual": return { color: SERIES[0], da: "none", w: 2.25 };
      case "positive": return { color: SERIES[0], da: "none", w: 2 };
      case "negative": return { color: SERIES[1], da: "none", w: 2 };
      case "projection": return { color: SERIES[0], da: "5 4", w: 2 };
      case "target": return { color: "#a1a1aa", da: "4 4", w: 1.5, ref: true };
      case "benchmark": return { color: "#1b1b1c", da: "1 4", w: 2, ref: true };
      case "muted": return { color: "#c4c4c8", da: "none", w: 1.5, quiet: true };
      default: return { color: next(), da: "none", w: s.style === "comparison" ? 1.75 : 2 };
    }
  });
}
