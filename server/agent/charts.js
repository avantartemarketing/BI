/* The figures the Agent can put in the chat, checked before they are drawn.
 *
 * A figure is a chart, a row of headline tiles or a table with bars and
 * status pills. The model asks for one with its make_chart tool, and a skill
 * builds its own from the evidence it gathered (server/agent/figures.js);
 * either way the spec passes through check() here, which keeps what the
 * browser can draw (web/src/AgentChart.jsx, agentFigures.jsx) and says in
 * plain words what is wrong with the rest, so the model can put it right.
 * Nothing here reads data: every number is the caller's.
 *
 * The forms, by what the reader must see:
 *   line, area             a trend over days (several areas stack)
 *   bar, stacked_bar       amounts side by side, or stacked, in columns
 *   hbar                   a ranking down the page (several series stack)
 *   diverging              gained or lost against a plan or zero, one signed series
 *   dumbbell               two values per row, joined
 *   split                  how a whole splits into up to six parts (in place of a pie)
 *   funnel                 people or units dropping through steps
 *   waterfall              how a starting figure becomes an ending one
 *   meters                 progress against targets
 *   heatmap                a grid of values
 *   scatter                two measures against each other
 *   tiles                  one to six headline numbers
 *   table                  several things on several numbers, with bars, changes, pills and sparklines */
"use strict";

const TYPES = ["line", "area", "bar", "stacked_bar", "hbar", "diverging", "dumbbell", "split", "funnel", "waterfall", "meters", "heatmap", "scatter", "tiles", "table"];
const FORMATS = ["number", "percent", "euro", "units"];
const STYLES = ["actual", "target", "benchmark", "projection", "comparison", "muted", "positive", "negative"];
const TONES = ["good", "warn", "bad", "info", "none"];
const CELLS = ["text", "bar", "delta", "diff", "status", "spark", "heat"];
const ALIGNS = ["left", "right", "center"];

const isNum = (v) => typeof v === "number" && isFinite(v);
const numOrNull = (v) => v === null || v === undefined || isNum(v);
/* text as a label takes it: one line, trimmed and capped; a no-break space is kept, so a name can say where it must not wrap */
const str = (v, n) => String(v === null || v === undefined ? "" : v).replace(/[ \t\r\n\f\v]+/g, " ").replace(/^ +| +$/g, "").slice(0, n);
const opt = (v, n) => { const s = str(v, n); return s || undefined; };
const fmtOf = (v, fallback) => (FORMATS.includes(v) ? v : fallback);
const list = (v) => (Array.isArray(v) ? v : []);

/* x labels and the series over them */
function xSeries(spec, { maxX = 400, minSeries = 1, maxSeries = 8, exact, nonNegative } = {}) {
  const x = list(spec.x).map((v) => str(v, 60));
  if (!x.length || x.length > maxX) throw new Error(`x needs 1 to ${maxX} labels (dates or names).`);
  const series = list(spec.series);
  if (exact && series.length !== exact) throw new Error(`This form takes exactly ${exact} series: [{name, values}].`);
  if (series.length < minSeries || series.length > maxSeries) throw new Error(`Give ${minSeries} to ${maxSeries} series: [{name, values, style}].`);
  return {
    x,
    series: series.map((s, i) => {
      const values = list(s && s.values);
      if (values.length !== x.length) throw new Error(`Series ${i + 1} has ${values.length} values for ${x.length} x labels.`);
      if (!values.every(numOrNull)) throw new Error(`Series ${i + 1} has a value that is not a number or null.`);
      if (nonNegative && values.some((v) => isNum(v) && v < 0)) throw new Error(`Series ${i + 1} has a negative value: this form takes amounts of zero or more.`);
      return { name: str((s && s.name) || `Series ${i + 1}`, 60), values: values.map((v) => (isNum(v) ? v : null)), style: STYLES.includes(s && s.style) ? s.style : undefined };
    }),
  };
}

function items(spec, min, max, what) {
  const it = list(spec.items);
  if (it.length < min || it.length > max) throw new Error(`${what} takes ${min} to ${max} items.`);
  return it.map((x) => (x && typeof x === "object" ? x : {}));
}

function tableOf(spec) {
  const columns = list(spec.columns);
  if (columns.length < 2 || columns.length > 8) throw new Error("A table takes 2 to 8 columns: [{name, format, as}].");
  const cols = columns.map((c) => {
    const o = c && typeof c === "object" ? c : { name: c };
    const as = CELLS.includes(o.as) ? o.as : "text";
    return {
      name: str(o.name, 60), as,
      format: fmtOf(o.format, as === "diff" ? "percent" : undefined),
      align: ALIGNS.includes(o.align) ? o.align : undefined,
      good: o.good === "down" ? "down" : o.good === "up" ? "up" : undefined,
      max: isNum(o.max) && o.max > 0 ? o.max : undefined,
    };
  });
  const rows = list(spec.rows);
  if (!rows.length || rows.length > 40) throw new Error("A table takes 1 to 40 rows.");
  const out = rows.map((r, ri) => {
    if (r && !Array.isArray(r) && typeof r === "object" && r.section !== undefined) return { section: str(r.section, 80) };
    if (!Array.isArray(r) || r.length !== cols.length) throw new Error(`Row ${ri + 1} needs ${cols.length} cells, one per column (or {section: "a label"} for a heading row).`);
    return r.map((cell, ci) => {
      const c = cols[ci];
      if (cell === null || cell === undefined || cell === "") return null;
      switch (c.as) {
        case "status": {
          const o = cell && typeof cell === "object" ? cell : { label: cell };
          const label = str(o.label, 40);
          return label ? { label, ...(TONES.includes(o.tone) ? { tone: o.tone } : {}) } : null;
        }
        case "spark": {
          const v = list(cell).filter(numOrNull).map((n) => (isNum(n) ? n : null));
          if (v.length < 2 || v.length > 90) throw new Error(`Row ${ri + 1}, ${c.name || `column ${ci + 1}`}: a sparkline takes 2 to 90 numbers.`);
          return v;
        }
        case "bar": case "delta": case "diff": case "heat":
          if (!isNum(cell)) throw new Error(`Row ${ri + 1}, ${c.name || `column ${ci + 1}`}: this column draws its value, so it needs a number or null.`);
          return cell;
        default:
          if (isNum(cell)) return cell;
          if (typeof cell === "string") return str(cell, 160);
          throw new Error(`Row ${ri + 1}, ${c.name || `column ${ci + 1}`}: a cell is text, a number or null.`);
      }
    });
  });
  const hi = Number.isInteger(spec.highlight_column) && spec.highlight_column >= 0 && spec.highlight_column < cols.length ? spec.highlight_column : undefined;
  return { columns: cols, rows: out, total_row: spec.total_row === true || undefined, highlight_column: hi };
}

/* a spec as the browser draws it, or an Error that says what to change */
function check(spec = {}) {
  spec = spec && typeof spec === "object" ? spec : {};
  let type = spec.type;
  if (type === "pie" || type === "donut") type = "split";          // one whole in parts reads better as a bar
  if (type === "column") type = "bar";
  if (!TYPES.includes(type)) throw new Error(`type must be one of ${TYPES.join(", ")}`);
  const title = str(spec.title, 120);
  if (!title) throw new Error("Give the figure a title.");
  const out = {
    type, title, subtitle: opt(spec.subtitle, 240), source: opt(spec.source, 200), note: opt(spec.note, 300),
    format: fmtOf(spec.format, "number"),
  };

  switch (type) {
    case "scatter": {
      const pts = list(spec.points);
      if (pts.length < 2 || pts.length > 500) throw new Error("A scatter needs 2 to 500 points: [{x, y, label}].");
      for (const p of pts) if (!p || !isNum(p.x) || !isNum(p.y)) throw new Error("Every point needs numeric x and y.");
      out.points = pts.map((p) => ({ x: p.x, y: p.y, label: opt(p.label, 80), group: opt(p.group, 40) }));
      out.x_format = fmtOf(spec.x_format, "number");
      out.x_label = opt(spec.x_label, 60); out.y_label = opt(spec.y_label, 60);
      return out;
    }
    case "tiles": {
      out.items = items(spec, 1, 6, "A row of tiles").map((t, i) => {
        const label = str(t.label, 60);
        if (!label) throw new Error(`Tile ${i + 1} needs a label.`);
        if (!isNum(t.value) && !(typeof t.value === "string" && t.value.trim())) throw new Error(`Tile ${i + 1} needs a value: a number, or a few words.`);
        const spark = list(t.spark).filter(isNum);
        return {
          label, value: isNum(t.value) ? t.value : str(t.value, 40), format: fmtOf(t.format, out.format), note: opt(t.note, 120),
          delta: isNum(t.delta) ? t.delta : undefined, delta_format: fmtOf(t.delta_format, undefined), delta_note: opt(t.delta_note, 80),
          good: t.good === "down" ? "down" : t.good === "up" ? "up" : undefined, tone: TONES.includes(t.tone) ? t.tone : undefined,
          spark: spark.length >= 2 ? spark.slice(-60) : undefined,
        };
      });
      return out;
    }
    case "funnel": {
      out.items = items(spec, 2, 10, "A funnel").map((t, i) => {
        if (!isNum(t.value) || t.value < 0) throw new Error(`Funnel step ${i + 1} needs a value of zero or more.`);
        return { label: str(t.label || `Step ${i + 1}`, 60), value: t.value, compare: isNum(t.compare) && t.compare >= 0 ? t.compare : undefined, note: opt(t.note, 100) };
      });
      out.compare_name = out.items.some((t) => t.compare !== undefined) ? str(spec.compare_name || "Compared with", 60) : undefined;
      return out;
    }
    case "waterfall": {
      const its = items(spec, 3, 14, "A waterfall");
      if (!its[0].total) throw new Error("A waterfall starts from a total: give the first item total: true.");
      let run = 0;
      const scale = Math.max(...its.map((t) => Math.abs(isNum(t.value) ? t.value : 0)), 1);
      out.items = its.map((t, i) => {
        if (!isNum(t.value)) throw new Error(`Waterfall item ${i + 1} needs a number.`);
        const label = str(t.label || `Item ${i + 1}`, 60);
        if (t.total) {
          if (i > 0 && Math.abs(t.value - run) > Math.max(1, scale * 0.011)) throw new Error(`The steps do not add up: they reach ${Math.round(run * 100) / 100} where "${label}" says ${t.value}. Check the steps, or add the one that is missing.`);
          run = t.value;
          return { label, value: t.value, total: true };
        }
        run += t.value;
        return { label, value: t.value };
      });
      return out;
    }
    case "meters": {
      out.items = items(spec, 1, 12, "A list of meters").map((t, i) => {
        if (!isNum(t.value) || t.value < 0) throw new Error(`Meter ${i + 1} needs a value of zero or more.`);
        if (!isNum(t.target) || !(t.target > 0)) throw new Error(`Meter ${i + 1} needs a target above zero.`);
        return { label: str(t.label || `Row ${i + 1}`, 60), value: t.value, target: t.target, note: opt(t.note, 100) };
      });
      out.target_name = opt(spec.target_name, 40);
      return out;
    }
    case "heatmap": {
      const x = list(spec.x).map((v) => str(v, 40)), y = list(spec.y).map((v) => str(v, 60));
      if (!x.length || x.length > 31) throw new Error("A heatmap takes 1 to 31 columns in x.");
      if (!y.length || y.length > 24) throw new Error("A heatmap takes 1 to 24 rows in y.");
      const values = list(spec.values);
      if (values.length !== y.length) throw new Error(`values needs one row per y label: ${y.length} rows of ${x.length} numbers.`);
      out.x = x; out.y = y;
      out.values = values.map((r, i) => {
        if (!Array.isArray(r) || r.length !== x.length) throw new Error(`Row ${i + 1} of values needs ${x.length} numbers, one per x label.`);
        if (!r.every(numOrNull)) throw new Error(`Row ${i + 1} of values has a cell that is not a number or null.`);
        return r.map((v) => (isNum(v) ? v : null));
      });
      return out;
    }
    case "table":
      return { ...out, ...tableOf(spec) };
    case "diverging": {
      Object.assign(out, xSeries(spec, { maxX: 40, exact: 1 }));
      out.baseline = opt(spec.baseline, 30);
      return out;
    }
    case "dumbbell": {
      Object.assign(out, xSeries(spec, { maxX: 30, exact: 2 }));
      return out;
    }
    case "split": {
      Object.assign(out, xSeries(spec, { maxX: 12, minSeries: 2, maxSeries: 6, nonNegative: true }));
      return out;
    }
    default: {
      // line, area, bar, stacked_bar, hbar
      Object.assign(out, xSeries(spec, { nonNegative: type === "area" || type === "stacked_bar" }));
      if (type === "hbar" && out.x.length > 40) throw new Error("A horizontal bar chart takes at most 40 rows; show the top ones.");
      if ((type === "bar" || type === "stacked_bar") && out.x.length > 120) throw new Error("A column chart takes at most 120 columns; group the days into weeks, or draw a line.");
      out.x_label = opt(spec.x_label, 60); out.y_label = opt(spec.y_label, 60);
      if (type === "line") {
        // a day to mark with a dotted upright (today, the announcement), by its x label or its place
        const marks = list(spec.marks).slice(0, 3).map((m) => {
          const o = m && typeof m === "object" ? m : { at: m };
          const i = Number.isInteger(o.at) ? o.at : out.x.indexOf(str(o.at, 60));
          return i >= 0 && i < out.x.length ? { i, label: opt(o.label, 30) } : null;
        }).filter(Boolean);
        if (marks.length) out.marks = marks;
        // the usual range, shaded behind the lines
        const b = spec.band;
        if (b && typeof b === "object") {
          const low = list(b.low), high = list(b.high);
          if (low.length !== out.x.length || high.length !== out.x.length || !low.every(numOrNull) || !high.every(numOrNull)) throw new Error(`band needs low and high, each ${out.x.length} numbers (or null) long.`);
          out.band = { name: str(b.name || "Usual range", 60), low: low.map((v) => (isNum(v) ? v : null)), high: high.map((v) => (isNum(v) ? v : null)) };
        }
        if (spec.end_labels === true && out.series.length <= 5) out.end_labels = true;
      }
      return out;
    }
  }
}

module.exports = { check, TYPES, FORMATS, STYLES, TONES, CELLS };
