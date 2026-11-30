/* The Agent's answers as the chat shows them. An answer is written in
 * Markdown; agentMarkdown.mjs reads it into blocks and this draws them:
 * headings, paragraphs, lists (nested, numbered, ticked), tables, quotes,
 * callouts, rules and code, with the figures (AgentChart.jsx) where the
 * answer puts their markers ([[chart-1]] on a line of its own). Built as
 * React elements, never as HTML, so nothing in an answer can run in the
 * page; a link opens in a new tab and carries nothing back.
 *
 * A table the answer writes itself is drawn as the figures' tables are:
 * figures to the right, a cell that is only a status word (Ahead, In line,
 * Short, Well short, Not started) as a coloured pill, a row named Total
 * stressed, and a press to copy it out. */
import React, { useMemo } from "react";
import AgentChart, { CopyPress } from "./AgentChart.jsx";
import { StatusPill } from "./agentRows.jsx";
import { Alert, Check, Info } from "./icons.jsx";
import { MARK, parse, placed, plain } from "./agentMarkdown.mjs";
import { asTSV, statusWord } from "./agentFormat.mjs";

function Inl({ inl }) {
  return (inl || []).map((x, i) => {
    switch (x.t) {
      case "text": return x.s;
      case "b": return <strong key={i}><Inl inl={x.inl} /></strong>;
      case "i": return <em key={i}><Inl inl={x.inl} /></em>;
      case "s": return <s key={i}><Inl inl={x.inl} /></s>;
      case "code": return <code key={i}>{x.s}</code>;
      case "link": return <a key={i} href={x.href} target="_blank" rel="noopener noreferrer"><Inl inl={x.inl} /></a>;
      default: return null;
    }
  });
}

const NUMERIC = /^[-+−€£$]?[\d.,]+%?[a-z]*$/i;
function MdTable({ b }) {
  const texts = b.rows.map((r) => r.map(plain));
  const numeric = b.head.map((_, ci) => texts.length > 0 && texts.some((r) => r[ci]) && texts.every((r) => !r[ci] || r[ci] === "-" || NUMERIC.test(r[ci].replace(/\s/g, ""))));
  const cls = (ci) => (b.align[ci] === "right" || (!b.align[ci] && numeric[ci]) ? "num" : b.align[ci] === "center" ? "mid" : "");
  const head = b.head.map(plain);
  return (
    <div className="atable md">
      <CopyPress text={() => asTSV(head, texts)} />
      <table>
        <thead><tr>{b.head.map((h, ci) => <th key={ci} className={cls(ci)} scope="col"><Inl inl={h} /></th>)}</tr></thead>
        <tbody>
          {b.rows.map((r, ri) => (
            <tr key={ri} className={/^(total|totals|all|overall|sum)$/i.test(texts[ri][0] || "") ? "total" : undefined}>
              {r.map((c, ci) => {
                const pill = ci > 0 ? statusWord(texts[ri][ci]) : null;
                const inner = pill ? <StatusPill label={pill.label} tone={pill.tone} /> : <Inl inl={c} />;
                return ci === 0 ? <th key={ci} scope="row" className={cls(ci)}>{inner}</th> : <td key={ci} className={cls(ci)}>{inner}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function List({ b }) {
  const L = b.t === "ol" ? "ol" : "ul";
  const ticked = b.items.some((it) => it.checked !== undefined);
  return (
    <L start={b.t === "ol" && b.start !== 1 ? b.start : undefined} className={ticked ? "aticks" : undefined}>
      {b.items.map((it, i) => (
        <li key={i} className={it.checked !== undefined ? (it.checked ? "done" : "todo") : undefined}>
          {it.checked !== undefined && <span className="atick" aria-hidden="true">{it.checked ? <Check w={11} /> : null}</span>}
          <Inl inl={it.inl} />
          {it.blocks && it.blocks.length > 0 && <Blocks blocks={it.blocks} />}
        </li>
      ))}
    </L>
  );
}

const CALL_ICON = { info: <Info w={14} />, good: <Check w={14} />, warn: <Alert w={14} />, bad: <Alert w={14} /> };

function Blocks({ blocks, byId }) {
  return blocks.map((b, i) => {
    switch (b.t) {
      case "p": return <p key={i}><Inl inl={b.inl} /></p>;
      case "h": { const H = b.level <= 2 ? "h3" : b.level === 3 ? "h4" : "h5"; return <H key={i} className={`ah l${Math.min(b.level, 4)}`}><Inl inl={b.inl} /></H>; }
      case "ul": case "ol": return <List key={i} b={b} />;
      case "table": return <MdTable key={i} b={b} />;
      case "quote": return <blockquote key={i} className="aquote"><Blocks blocks={b.blocks} byId={byId} /></blockquote>;
      case "callout": return (
        <aside key={i} className={`acall ${b.tone}`}>
          <div className="acall-t">{CALL_ICON[b.tone]}{b.title}</div>
          <Blocks blocks={b.blocks} byId={byId} />
        </aside>
      );
      case "code": return <div key={i} className="acode"><CopyPress text={b.text} label="Copy" /><pre><code>{b.text}</code></pre></div>;
      case "hr": return <hr key={i} className="arule" />;
      case "chart": return byId && byId.has(b.id) ? <AgentChart key={i} spec={byId.get(b.id).spec} /> : null;
      default: return null;
    }
  });
}

/* `live` is an answer still arriving: half-written pieces wait, and a figure a skill offered shows only once
 * the answer has placed it (one the Agent drew itself shows at the foot until its marker lands) */
export function AnswerText({ text, charts, live = false }) {
  const blocks = useMemo(() => parse(text, { live }), [text, live]);
  const byId = useMemo(() => new Map((charts || []).map((c) => [c.id, c])), [charts]);
  const seen = new Set(placed(blocks));
  const loose = (charts || []).filter((c) => !seen.has(c.id) && !c.offered);
  return (
    <div className="aans">
      <Blocks blocks={blocks} byId={byId} />
      {loose.map((c) => <AgentChart key={c.id} spec={c.spec} />)}
    </div>
  );
}

/* the answer as plain text for the next question's history: figures by title */
export function historyText(text, charts) {
  const byId = new Map((charts || []).map((c) => [c.id, c.spec]));
  return String(text || "").replace(MARK, (_, id) => (byId.has(id) ? `[figure shown: ${byId.get(id).title}]` : ""));
}
