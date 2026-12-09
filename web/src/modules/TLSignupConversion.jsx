/* Signup to order, a timed launch's (9 December 2026): of the people who
 * signed up before the window, the share who have gone on to order, by
 * channel, as the team's sheet draws it. The columns are the release as a
 * whole, the organic channels together, each channel group, and paid. The
 * actual is signups.byGroup[].converted over .now (the release's
 * signups.converted over signups.total for the whole); the reference behind
 * it is the target's rate for the channel (targets.signup_order_rate_by_group)
 * or the basket's (benchmark.profile.signup_order_rate_by_group), whichever
 * the page's Compare to switch reads, the organic and whole columns weighted
 * by that reference's own signups by channel. Orders come in through the
 * window, so on Today the reference is scaled to the share of the window's
 * sales the pace curve expects by now (sales.expectedNow over unitsTarget,
 * bmNow over bmUnits); at the close it is the full rate. Each column's
 * actual rate is printed under its name. Teal, not the indigo of units: a
 * rate, set apart from the sales cards. A snapshot built before the
 * conversions were carried shows nothing. */
import React from "react";
import { Card, Head, vsDelta } from "../ui.jsx";
import { ColChart, COL, sw, ol } from "../charts.jsx";
import { fmt } from "../format.mjs";

const has = (v) => v !== null && v !== undefined && Number.isFinite(v);
const GROUPS = [["aa_email", "Email"], ["aa_social", "Social"], ["referral_artist", "Artist"], ["organic_search", "Search"], ["direct_other", "Other"], ["paid", "Paid"]];
const pct = (v) => (has(v) ? `${fmt(v * 100, 1)}%` : "–");

export default function TLSignupConversion({ snap, vs = "target", horizon = "today" }) {
  const su = snap.signups || {};
  const byKey = new Map((su.byGroup || []).map((g) => [g.key, g]));
  if (![...byKey.values()].some((g) => has(g.converted))) return null;
  const byBm = vs === "benchmark" && !!snap.benchmark;
  const prof = (snap.benchmark && snap.benchmark.profile) || {};
  const tg = snap.targets || {};
  const refRates = byBm ? prof.signup_order_rate_by_group : tg.signup_order_rate_by_group;
  const refMix = byBm ? prof.signups_by_group : tg.signups_by_group;
  const refTotal = byBm ? prof.signup_order_rate : tg.signup_order_rate;
  const refWord = byBm ? "benchmark" : "target";
  const RefName = byBm ? "Benchmark" : "Target";
  const sales = snap.sales || {};
  const today = horizon !== "close" && !snap.complete;
  const pace = !today ? 1 : byBm
    ? (sales.bmUnits > 0 && has(sales.bmNow) ? Math.min(1, sales.bmNow / sales.bmUnits) : 1)
    : (sales.unitsTarget > 0 && has(sales.expectedNow) ? Math.min(1, sales.expectedNow / sales.unitsTarget) : 1);
  const when = today ? "by now" : "at close";

  // a column: the signups, the orders among them, and the reference rate
  const col = (name, keys, total) => {
    const s = total ? (su.total ?? 0) : keys.reduce((a, k) => a + ((byKey.get(k) || {}).now ?? 0), 0);
    const c = total ? (su.converted ?? 0) : keys.reduce((a, k) => a + ((byKey.get(k) || {}).converted ?? 0), 0);
    let ref = null;
    if (total && has(refTotal)) ref = refTotal;
    else if (refRates) {
      const w = keys.reduce((a, k) => a + ((refMix || {})[k] ?? 0), 0);
      ref = keys.length === 1 ? refRates[keys[0]] ?? null
        : w > 0 ? keys.reduce((a, k) => a + (refRates[k] ?? 0) * ((refMix || {})[k] ?? 0), 0) / w : null;
    }
    return { name, signups: s, orders: c, rate: s > 0 ? c / s : null, ref: has(ref) ? ref * pace : null, full: has(ref) ? ref : null };
  };
  const organic = GROUPS.filter(([k]) => k !== "paid").map(([k]) => k);
  const cols = [
    col("Total", [], true),
    col("Organic", organic, false),
    ...GROUPS.map(([k, n]) => col(n, [k], false)),
  ];
  const tot = cols[0];
  const rows = cols.map((c) => [c.name, (c.rate ?? 0) * 100, (c.ref ?? 0) * 100, null]);
  const top = Math.max(1, ...rows.flatMap((r) => [r[1], r[2]]));
  const step = top > 40 ? 20 : top > 20 ? 10 : top > 8 ? 5 : 2;
  const ymax = Math.ceil(top / step) * step;
  const ticks = Array.from({ length: Math.round(ymax / step) + 1 }, (_, i) => i * step);
  const title = "Signup to order";
  return (
    <Card title={title} aria={`${title}: the share of signups who have ordered, by channel, against the ${refWord} ${when}`}>
      <Head v={pct(tot.rate)} u="of signups ordered"
        deltas={[has(tot.rate) && has(tot.ref) ? vsDelta(tot.rate, tot.ref, refWord, `${pct(tot.rate)} of signups have ordered, against the ${refWord}'s ${pct(tot.ref)} ${when}${today ? ` (${pct(tot.full)} by the close)` : ""}`) : null]}>
        <span className="hs" style={{ marginLeft: "auto" }}>{`${fmt(tot.orders)} of ${fmt(tot.signups)} signups`}</span>
      </Head>
      <ColChart H={250} L={36} gw={0.5} ymax={ymax} yticks={ticks} yfmt={(t) => `${t}%`}
        cats={cols.map((c) => c.name)} rows={rows} refName={RefName} color={COL.TEAL} sub={cols.map((c) => (has(c.rate) ? pct(c.rate) : ""))}
        title={(i) => `${cols[i].name}, ${when}`}
        tipRows={(i) => {
          const c = cols[i];
          return [
            { n: "Ordered", v: pct(c.rate), k: sw(COL.TEAL) },
            ...(has(c.ref) ? [{ n: `${RefName} ${when}`, v: pct(c.ref), k: ol() }] : []),
            ...(today && has(c.full) ? [{ n: `${RefName} by the close`, v: pct(c.full), k: { width: 8, flex: "0 0 8px" } }] : []),
            { n: "Signups", v: fmt(c.signups), k: { width: 8, flex: "0 0 8px" } },
            { n: "Ordered so far", v: fmt(c.orders), k: { width: 8, flex: "0 0 8px" } },
          ];
        }}
        aria={`${title}: ${cols.map((c) => `${c.name} ${pct(c.rate)}${has(c.ref) ? ` against ${pct(c.ref)}` : ""}`).join(", ")}`} />
    </Card>
  );
}
