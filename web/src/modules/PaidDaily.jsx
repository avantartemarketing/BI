/* Paid by day (4 December 2026): the numbers behind the Paid ROI chart as a
 * table, as the team's paid sheet laid them out, under the chart in the Paid
 * section. A row per day, newest first: AA's and the artist's ROI for that
 * day alone (paid.daily roi1, roiArtist1), the paid entries (signups or sales
 * on a timed launch), the spend and the cost per entry (spend over those
 * entries, as the sheet worked it). Above the days, the paid totals so far:
 * the summed spend and entries, their cost per entry, and the campaign's ROI
 * (paid.cumRoi, paid.artist.cumRoi). AA's ROI is green at or over the target
 * ROI, red under it. A day with spend and no entries reads 0, a day with no
 * spend a dash; the days run from the first spend to the last; today so far is pale, with no ROI until the day is full. The
 * last seven days show; the rest open from the card's foot. Inside a timed
 * launch's window it is the launch campaign by day: the Purchases campaign's
 * spend and the paid sales from the hour it starts (9 December 2026). */
import React, { useState } from "react";
import { Card } from "../ui.jsx";
import { fmt, fmtMoney } from "../format.mjs";
import "../cards.css";

const has = (v) => v !== null && v !== undefined;
const SHOWN = 7;
const dayName = (iso) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
};

export default function PaidDaily({ snap }) {
  const [all, setAll] = useState(false);
  const paid = snap.paid || {};
  const daily = (paid.daily || []).filter((d) => d && d.date);
  const tl = snap.type === "TL";
  const entryWord = tl ? (paid.unit === "sale" ? "Sales" : "Signups") : "Draw entries";
  const perWord = tl ? (paid.unit === "sale" ? "Cost per sale" : "Cost per signup") : "Cost per entry";
  const roiOk = tl ? !!paid.roiReadable : snap.targeted !== false;
  // the artist's ROI always has its column; it reads a dash where the artist carries none of the spend
  const artistOn = roiOk;
  const art = paid.artist || {};
  const artistWhy = !paid.artist ? "No artist reading in this snapshot yet" : !((art.budgetShare ?? 0) > 0) ? "The artist carries none of the paid spend, so there is no artist ROI" : !((art.profitPerUnit ?? 0) > 0) ? "No artist profit per unit on the Targets tab yet" : null;
  const target = roiOk ? paid.roiTarget ?? null : null;
  // from the first day with spend: the quiet days before paid began say nothing
  const first = daily.findIndex((d) => (d.spend ?? 0) > 0);
  // inside a timed launch's window the rows are the launch campaign's (Purchases) alone
  const inWindowTL = tl && !!snap.tlState && !["upcoming", "signups"].includes(snap.tlState);
  const title = inWindowTL ? "Launch campaign by day" : "Paid by day";
  if (first < 0) return inWindowTL ? <Card title={title}><div className="empty-state">The launch campaign (Purchases) has not spent yet</div></Card> : null;
  // to the last day with spend (or today so far): the quiet days after paid stopped say nothing either
  let last = daily.length - 1;
  while (last > first && !((daily[last].spend ?? 0) > 0) && !daily[last].partial) last--;
  const days = daily.slice(first, last + 1).reverse();
  const spend = days.reduce((a, d) => a + (d.spend ?? 0), 0);
  const entries = days.reduce((a, d) => a + (d.entries ?? 0), 0);
  const shown = all ? days : days.slice(0, SHOWN);
  const rag = (v) => (!has(v) || !has(target) ? "" : v >= target ? "good" : "bad");
  const roiCell = (v, colour) => <td className={has(v) ? (colour ? rag(v) : "") : "dim"}>{has(v) ? fmt(v, 1) : "–"}</td>;

  const row = (d) => {
    const s = d.spend ?? 0, e = d.entries ?? 0, part = !!d.partial;
    const none = !(s > 0);
    return (
      <tr key={d.date} className={part ? "part" : ""} title={part ? "So far today: the day's ROI reads once it is full" : undefined}>
        <td>{dayName(d.date)}{part ? <span className="code"> so far</span> : null}</td>
        {roiOk && (none || part ? <td className="dim">–</td> : roiCell(d.roi1, true))}
        {artistOn && (none || part ? <td className="dim">–</td> : roiCell(artistWhy ? null : d.roiArtist1, false))}
        <td className={none && !e ? "dim" : ""}>{fmt(e)}</td>
        <td className={none ? "dim" : ""}>{none ? "–" : fmtMoney(s, 0)}</td>
        <td className={none ? "dim" : ""}>{none ? "–" : e > 0 ? fmtMoney(s / e, 2) : "N/A"}</td>
      </tr>
    );
  };

  return (
    <Card title={title} aria={`Paid by day: ${fmt(entries)} ${entryWord.toLowerCase()} from ${fmtMoney(spend, 0)} of paid spend`}>
      <div className="stt-wrap">
        <table className="stt pd">
          <colgroup><col style={{ width: "22%" }} />{Array.from({ length: 3 + (roiOk ? 1 : 0) + (artistOn ? 1 : 0) }, (_, i) => <col key={i} />)}</colgroup>
          <thead><tr>
            <th>Day</th>
            {roiOk && <th title={has(target) ? `Green at or over the target ROI of ${fmt(target, 1)}, red under it` : undefined}>AA ROI</th>}
            {artistOn && <th title={artistWhy || "The artist's return on their share of the spend"}>Artist ROI</th>}
            <th>{entryWord}</th><th>Ad spend</th><th>{perWord}</th>
          </tr></thead>
          <tbody>
            <tr className="tot" title="Paid only: the entries that came from paid ads and the paid spend, since paid began">
              <td>Paid total</td>
              {roiOk && roiCell(paid.cumRoi, true)}
              {artistOn && roiCell(artistWhy ? null : art.cumRoi, false)}
              <td>{fmt(entries)}</td>
              <td>{fmtMoney(spend, 0)}</td>
              <td>{entries > 0 ? fmtMoney(spend / entries, 2) : "–"}</td>
            </tr>
            {shown.map(row)}
          </tbody>
        </table>
      </div>
      {days.length > SHOWN && (
        <button className="pd-more" onClick={() => setAll(!all)}>{all ? "Show the last 7 days" : `Show all ${days.length} days`}</button>
      )}
    </Card>
  );
}
