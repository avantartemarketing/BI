/* The Agent's answers, read: the Markdown an answer is written in, turned
 * into a tree of blocks the chat draws (agentText.jsx). Plain JavaScript, no
 * JSX and no HTML: tests/agent_markdown.mjs. Nothing an answer says is ever
 * run or injected; a link is kept only if it goes to the web or to an email
 * address.
 *
 * Blocks: { t: "p", inl } a paragraph · { t: "h", level, inl } a heading ·
 * { t: "ul" | "ol", start, items: [{ inl, checked, blocks }] } a list, lists
 * inside it under their item · { t: "table", head, align, rows } ·
 * { t: "quote", blocks } · { t: "callout", tone, title, blocks } (a quote
 * that opens [!NOTE], [!TIP], [!IMPORTANT], [!WARNING] or [!CAUTION]) ·
 * { t: "code", lang, text } · { t: "hr" } · { t: "chart", id } a figure's
 * marker on a line of its own.
 * Inline (`inl`): [{ t: "text", s } | { t: "b" | "i" | "s", inl } |
 * { t: "code", s } | { t: "link", href, inl }].
 *
 * An answer is drawn while it is still arriving, so a half-written piece
 * must not flash as raw marks: an unclosed code block is a code block, the
 * first row of a table waits for its rule, and a marker cut off mid-way is
 * held back until the rest of it lands. */

export const MARK = /\[\[(chart-\d+)\]\]/g;
const ONLY_MARK = /^\s*\[\[(chart-\d+)\]\]\s*$/;
const ITEM = /^(\s*)([-*+•]|\d{1,3}[.)])\s+(.*)$/;
const RULE = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
const HR = /^\s*([-*_])(\s*\1){2,}\s*$/;
const FENCE = /^\s*(```+|~~~+)\s*([A-Za-z0-9_+-]*)\s*$/;
const HEAD = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const CALLOUT = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i;
const TONES = { note: "info", important: "info", tip: "good", warning: "warn", caution: "bad" };
const TITLES = { note: "Note", important: "Important", tip: "Tip", warning: "Warning", caution: "Caution" };

const safeHref = (u) => (/^(https?:\/\/|mailto:)[^\s<>"']+$/i.test(u) ? u : null);

/* ------------------------------------------------------------------ inline */
export function inline(text) {
  const out = [];
  const s = String(text || "");
  let buf = "";
  const flush = () => { if (buf) { out.push({ t: "text", s: buf }); buf = ""; } };
  const wrap = (t, inner) => { flush(); out.push({ t, inl: inline(inner) }); };
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (c === "\\" && i + 1 < s.length && /[\\`*_~[\]()#>|!-]/.test(s[i + 1])) { buf += s[i + 1]; i += 2; continue; }
    if (c === "`") {
      const end = s.indexOf("`", i + 1);
      if (end > i + 1) { flush(); out.push({ t: "code", s: s.slice(i + 1, end) }); i = end + 1; continue; }
    }
    if (c === "*" && s[i + 1] === "*") {
      const end = s.indexOf("**", i + 2);
      if (end > i + 2 && !/\s/.test(s[i + 2])) { wrap("b", s.slice(i + 2, end)); i = end + 2; continue; }
    }
    if (c === "_" && s[i + 1] === "_") {
      const end = s.indexOf("__", i + 2);
      if (end > i + 2 && !/\s/.test(s[i + 2])) { wrap("b", s.slice(i + 2, end)); i = end + 2; continue; }
    }
    if (c === "~" && s[i + 1] === "~") {
      const end = s.indexOf("~~", i + 2);
      if (end > i + 2) { wrap("s", s.slice(i + 2, end)); i = end + 2; continue; }
    }
    // one star or underscore: emphasis when it hugs a word, and an underscore only at a word's edge (snake_case is not)
    if ((c === "*" || c === "_") && i + 1 < s.length && !/\s/.test(s[i + 1]) && (c === "*" || i === 0 || /[\s(["']/.test(s[i - 1]))) {
      let end = -1;
      for (let j = i + 1; j < s.length; j++) {
        if (s[j] === c && s[j + 1] !== c && s[j - 1] !== c && !/\s/.test(s[j - 1]) && (c === "*" || j + 1 >= s.length || /[\s.,;:!?)\]"']/.test(s[j + 1]))) { end = j; break; }
      }
      if (end > i + 1) { wrap("i", s.slice(i + 1, end)); i = end + 1; continue; }
    }
    if (c === "[") {
      const m = /^\[([^\]\n]+)\]\(([^)\s]+)\)/.exec(s.slice(i));
      if (m) {
        const href = safeHref(m[2]);
        flush();
        if (href) out.push({ t: "link", href, inl: inline(m[1]) }); else out.push(...inline(m[1]));
        i += m[0].length; continue;
      }
    }
    if (c === "h" && (i === 0 || /[\s(]/.test(s[i - 1]))) {
      const m = /^https?:\/\/[^\s<>)\]]+/.exec(s.slice(i));
      if (m) {
        const url = m[0].replace(/[.,;:!?]+$/, "");
        flush(); out.push({ t: "link", href: url, inl: [{ t: "text", s: url.replace(/^https?:\/\//, "") }] });
        i += url.length; continue;
      }
    }
    buf += c; i += 1;
  }
  flush();
  return out;
}

/* an inline run as plain text, for a status pill, a heading's anchor or a copy */
export const plain = (inl) => (inl || []).map((x) => (x.t === "text" || x.t === "code" ? x.s : plain(x.inl))).join("");

/* ------------------------------------------------------------------ blocks */
const cells = (line) => {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
};
const isRow = (line) => line.trim().startsWith("|") || /\S\s*\|\s*\S/.test(line);
const indentOf = (ws) => ws.replace(/\t/g, "    ").length;

function parseList(lines, start) {
  // every line of the list: items, their wrapped and indented lines, and blank lines between items
  let i = start;
  const base = indentOf(ITEM.exec(lines[start])[1]);
  const top = { items: [] };
  const stack = [{ indent: base, list: top, ordered: /\d/.test(ITEM.exec(lines[start])[2]) }];
  top.ordered = stack[0].ordered;
  const first = /^(\d+)/.exec(ITEM.exec(lines[start])[2]);
  top.start = first ? Number(first[1]) : 1;
  let last = null;
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) {
      // a blank line ends the list unless an item (or an indented line) follows it
      const next = lines[i + 1];
      const nm = next !== undefined ? ITEM.exec(next) : null;
      if (nm && indentOf(nm[1]) >= base && (indentOf(nm[1]) >= base + 2 || /\d/.test(nm[2]) === top.ordered)) continue;
      if (!nm && next !== undefined && /^\s{2,}\S/.test(next) && last) continue;
      break;
    }
    const m = ITEM.exec(line);
    if (m && !HR.test(line)) {
      const ind = indentOf(m[1]);
      if (ind < base) break;
      // bullets after numbers (or numbers after bullets) at the list's own level are another list
      if (ind < base + 2 && /\d/.test(m[2]) !== top.ordered) break;
      while (stack.length > 1 && ind < stack[stack.length - 1].indent) stack.pop();
      let cur = stack[stack.length - 1];
      if (ind >= cur.indent + 2 && last) {
        const sub = { items: [], ordered: /\d/.test(m[2]), start: Number((/^(\d+)/.exec(m[2]) || [0, 1])[1]) };
        last.lists.push(sub);
        cur = { indent: ind, list: sub, ordered: sub.ordered };
        stack.push(cur);
      }
      let text = m[3], checked;
      const box = /^\[( |x|X)\]\s+(.*)$/.exec(text);
      if (box) { checked = box[1] !== " "; text = box[2]; }
      last = { text, checked, lists: [] };
      cur.list.items.push(last);
      continue;
    }
    if (last && (/^\s+\S/.test(line) || !blockStart(lines, i))) { last.text += " " + line.trim(); continue; }
    break;
  }
  const shape = (l) => ({ t: l.ordered ? "ol" : "ul", start: l.start || 1, items: l.items.map((it) => ({ inl: inline(it.text), checked: it.checked, blocks: it.lists.map(shape) })) });
  return { block: shape(top), next: i };
}

/* does a block other than a paragraph start at line i */
function blockStart(lines, i) {
  const line = lines[i];
  return ONLY_MARK.test(line) || HEAD.test(line) || FENCE.test(line) || HR.test(line) || QUOTE.test(line) || ITEM.test(line)
    || (isRow(line) && i + 1 < lines.length && RULE.test(lines[i + 1]) && lines[i + 1].includes("-"));
}

export function parse(text, { live = false } = {}) {
  let src = String(text || "").replace(/\r/g, "");
  // an answer still arriving: a marker cut off mid-way waits for the rest of it
  if (live) src = src.replace(/\[\[?(c(h(a(r(t(-\d*\]?)?)?)?)?)?)?$/, "");
  return parseLines(src.split("\n"), live);
}

function parseLines(lines, live) {
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const only = ONLY_MARK.exec(line);
    if (only) { blocks.push({ t: "chart", id: only[1] }); i++; continue; }
    const fence = FENCE.exec(line);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !(FENCE.test(lines[i]) && lines[i].trim().startsWith(fence[1][0]))) { body.push(lines[i]); i++; }
      i++;   // the closing fence, or the end of an answer still arriving
      blocks.push({ t: "code", lang: fence[2] || "", text: body.join("\n") });
      continue;
    }
    const head = HEAD.exec(line);
    if (head) { blocks.push({ t: "h", level: head[1].length, inl: inline(head[2]) }); i++; continue; }
    if (HR.test(line)) { blocks.push({ t: "hr" }); i++; continue; }
    if (QUOTE.test(line)) {
      const inner = [];
      while (i < lines.length && QUOTE.test(lines[i])) { inner.push(QUOTE.exec(lines[i])[1]); i++; }
      const call = CALLOUT.exec((inner[0] || "").trim());
      if (call) {
        const kind = call[1].toLowerCase();
        const rest = [call[2], ...inner.slice(1)].filter((l, k) => k > 0 || l.trim());
        blocks.push({ t: "callout", tone: TONES[kind], title: TITLES[kind], blocks: parseLines(rest, live) });
      } else blocks.push({ t: "quote", blocks: parseLines(inner, live) });
      continue;
    }
    if (isRow(line) && i + 1 < lines.length && RULE.test(lines[i + 1]) && lines[i + 1].includes("-") && lines[i + 1].includes("|")) {
      const head2 = cells(line);
      const align = cells(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? "center" : /-:$/.test(c) ? "right" : /^:-/.test(c) ? "left" : null));
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && isRow(lines[i]) && !ONLY_MARK.test(lines[i])) { rows.push(cells(lines[i])); i++; }
      blocks.push({ t: "table", head: head2.map(inline), align: head2.map((_, k) => align[k] || null), rows: rows.map((r) => head2.map((_, k) => inline(r[k] || ""))) });
      continue;
    }
    // the first row of a table still arriving: wait for its rule
    if (live && i === lines.length - 1 && line.trim().startsWith("|")) { i++; continue; }
    if (ITEM.test(line)) { const { block, next } = parseList(lines, i); blocks.push(block); i = next; continue; }
    // a paragraph runs to the next blank line or the next block
    const para = [line.trim()];
    i++;
    while (i < lines.length && lines[i].trim() && !blockStart(lines, i) && !(live && i === lines.length - 1 && lines[i].trim().startsWith("|"))) { para.push(lines[i].trim()); i++; }
    // a marker inside a paragraph: the figure goes after it
    const joined = para.join(" ");
    const inner = [...joined.matchAll(MARK)].map((m) => m[1]);
    const clean = joined.replace(MARK, "").replace(/\s{2,}/g, " ").trim();
    if (clean) blocks.push({ t: "p", inl: inline(clean) });
    for (const id of inner) blocks.push({ t: "chart", id });
  }
  return blocks;
}

/* the figures an answer places, in order */
export function placed(blocks, out = []) {
  for (const b of blocks || []) {
    if (b.t === "chart") out.push(b.id);
    else if (b.blocks) placed(b.blocks, out);
    else if (b.items) for (const it of b.items) placed(it.blocks, out);
  }
  return out;
}
