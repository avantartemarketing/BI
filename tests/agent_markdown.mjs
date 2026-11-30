/* How the chat reads an answer (web/src/agentMarkdown.mjs): the Markdown an
 * answer is written in becomes blocks the chat draws, and nothing in it is
 * ever run. Headings, lists inside lists, tables with their alignment,
 * quotes and callouts, code, rules, links that go only to the web, the
 * figures' markers, and an answer read while it is still arriving.
 *                                                 node tests/agent_markdown.mjs */
import assert from "node:assert";
import { parse, inline, plain, placed, MARK } from "../web/src/agentMarkdown.mjs";

const kinds = (blocks) => blocks.map((b) => b.t);
const text = (b) => plain(b.inl);

// ---- paragraphs and what is in a line
let b = parse("Well behind: **5 units** against *about* 33.\nIt carries on here.\n\nA second one with `a code term` and ~~a slip~~.");
assert.deepStrictEqual(kinds(b), ["p", "p"]);
assert.strictEqual(text(b[0]), "Well behind: 5 units against about 33. It carries on here.", "a paragraph runs to the blank line");
assert.deepStrictEqual(b[0].inl.map((x) => x.t), ["text", "b", "text", "i", "text"]);
assert.deepStrictEqual(b[1].inl.filter((x) => x.t !== "text").map((x) => [x.t, x.s || plain(x.inl)]), [["code", "a code term"], ["s", "a slip"]]);
assert.deepStrictEqual(inline("a **b *c* d** e"), [{ t: "text", s: "a " }, { t: "b", inl: [{ t: "text", s: "b " }, { t: "i", inl: [{ t: "text", s: "c" }] }, { t: "text", s: " d" }] }, { t: "text", s: " e" }]);
assert.strictEqual(plain(inline("units_paid and snake_case_name stay as they are")), "units_paid and snake_case_name stay as they are", "an underscore inside a word is not emphasis");
assert.strictEqual(plain(inline("2 * 3 * 4 and a lone ** too")), "2 * 3 * 4 and a lone ** too");
assert.strictEqual(plain(inline("\\*not emphasis\\*")), "*not emphasis*");
// a link goes to the web or to an email address, and nowhere else
assert.deepStrictEqual(inline("[the docs](https://example.com/a_b)")[0], { t: "link", href: "https://example.com/a_b", inl: [{ t: "text", s: "the docs" }] });
assert.deepStrictEqual(inline("see https://avantarte.com/x.")[1], { t: "link", href: "https://avantarte.com/x", inl: [{ t: "text", s: "avantarte.com/x" }] });
for (const bad of ["[x](javascript:alert(1))", "[x](data:text/html,hi)", "[x](/api/agent)", "[x](vbscript:x)"]) assert.ok(!inline(bad).some((x) => x.t === "link"), `${bad} is not a link`);
assert.ok(!JSON.stringify(parse("<script>alert(1)</script> and <img src=x onerror=y>")).includes('"t":"html"'), "markup is text, never HTML");
assert.strictEqual(text(parse("<b>bold?</b>")[0]), "<b>bold?</b>");

// ---- headings
b = parse("## What is going on\n### Stage by stage\nText under it.\n#### Small\n#hashtag is text");
assert.deepStrictEqual(b.map((x) => [x.t, x.level, text(x)]), [["h", 2, "What is going on"], ["h", 3, "Stage by stage"], ["p", undefined, "Text under it."], ["h", 4, "Small"], ["p", undefined, "#hashtag is text"]]);

// ---- lists: numbered and bulleted, one inside another, wrapped lines, ticks
b = parse("1. First thing\n   - nested a\n   - nested b\n     carried on\n2. Second thing\n\n- [ ] to do\n- [x] done\n\nAfter.");
assert.deepStrictEqual(kinds(b), ["ol", "ul", "p"]);
assert.deepStrictEqual(b[0].items.map((it) => plain(it.inl)), ["First thing", "Second thing"]);
assert.deepStrictEqual(b[0].items[0].blocks[0].items.map((it) => plain(it.inl)), ["nested a", "nested b carried on"]);
assert.deepStrictEqual(b[1].items.map((it) => [plain(it.inl), it.checked]), [["to do", false], ["done", true]]);
assert.strictEqual(parse("3. Third\n4. Fourth")[0].start, 3);
assert.deepStrictEqual(parse("- a\n\n- b\n\n- c")[0].items.length, 3, "a list with air between its items is one list");
assert.deepStrictEqual(kinds(parse("Lead in:\n- one\n- two\nand then text")), ["p", "ul"], "a line after an item belongs to it");
assert.strictEqual(plain(parse("- one\n- two\nand then text")[0].items[1].inl), "two and then text");

// ---- tables
b = parse("| Stage | This launch | Reading |\n|:--|--:|:-:|\n| Visits | 1,940 | Short |\n| Entries | 2 | **Well short** |\n\nAfter.");
assert.deepStrictEqual(kinds(b), ["table", "p"]);
assert.deepStrictEqual([b[0].head.map(plain), b[0].align, b[0].rows.map((r) => r.map(plain))], [["Stage", "This launch", "Reading"], ["left", "right", "center"], [["Visits", "1,940", "Short"], ["Entries", "2", "Well short"]]]);
assert.deepStrictEqual(parse("Stage | Now\n--- | ---\nVisits | 12")[0].rows.map((r) => r.map(plain)), [["Visits", "12"]], "a table without its outer bars");
assert.deepStrictEqual(parse("| a | b |\n|---|---|\n| x \\| y | |")[0].rows[0].map(plain), ["x | y", ""], "an escaped bar is a bar; a missing cell is empty");
assert.deepStrictEqual(kinds(parse("a | b is not a table without its rule")), ["p"]);

// ---- quotes, callouts, rules, code
b = parse("> a plain quote\n> on two lines\n\n> [!WARNING]\n> Test the entry step.\n> - one\n> - two\n\n> [!tip] Short and on one line\n\n---\n\n```js\nconst a = `x`;\n**not bold**\n```\nTail.");
assert.deepStrictEqual(kinds(b), ["quote", "callout", "callout", "hr", "code", "p"]);
assert.strictEqual(text(b[0].blocks[0]), "a plain quote on two lines");
assert.deepStrictEqual([b[1].tone, b[1].title, kinds(b[1].blocks)], ["warn", "Warning", ["p", "ul"]]);
assert.deepStrictEqual([b[2].tone, text(b[2].blocks[0])], ["good", "Short and on one line"]);
assert.deepStrictEqual([b[4].lang, b[4].text], ["js", "const a = `x`;\n**not bold**"], "nothing inside a code block is read as marks");
assert.deepStrictEqual(parse("> [!NOTE]\n> x")[0].tone, "info");
assert.deepStrictEqual(parse("> [!CAUTION]\n> x")[0].tone, "bad");

// ---- the figures' markers
b = parse("Before.\n\n[[chart-1]]\n\n### Next\n[[chart-2]]\nRight after it.\n\nA marker [[chart-3]] inside a sentence.\n\n> quoted\n> [[chart-4]]");
assert.deepStrictEqual(kinds(b), ["p", "chart", "h", "chart", "p", "p", "chart", "quote"]);
assert.strictEqual(text(b[5]), "A marker inside a sentence.", "the figure goes after the paragraph that names it");
assert.deepStrictEqual(placed(b), ["chart-1", "chart-2", "chart-3", "chart-4"]);
assert.strictEqual("x [[chart-12]] y".replace(MARK, "<$1>"), "x <chart-12> y");

// ---- an answer still arriving: nothing half-written flashes as raw marks
assert.deepStrictEqual(parse("Some text\n\n[[char", { live: true }).map(text), ["Some text"], "a marker cut off mid-way waits");
assert.deepStrictEqual(parse("Some text\n\n[[chart-1", { live: true }).map(text), ["Some text"]);
assert.deepStrictEqual(kinds(parse("Some text\n\n[[chart-1]]", { live: true })), ["p", "chart"]);
assert.deepStrictEqual(parse("Text\n| Stage | Now |", { live: true }).map(text), ["Text"], "a table's first row waits for its rule");
assert.deepStrictEqual(kinds(parse("Text\n| Stage | Now |\n|---|---|\n| Visits |", { live: true })), ["p", "table"]);
assert.deepStrictEqual(parse("```\nabc", { live: true }), [{ t: "code", lang: "", text: "abc" }], "an unclosed code block is a code block");
assert.strictEqual(text(parse("An **unclosed bold", { live: true })[0]), "An **unclosed bold");
assert.deepStrictEqual(parse(""), []);
assert.deepStrictEqual(parse(null), []);

console.log("agent markdown: ok");
