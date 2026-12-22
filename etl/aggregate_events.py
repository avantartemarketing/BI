#!/usr/bin/env python3
"""Rebuild the daily funnel export from the event-level feeds, add what the
export cannot carry, and reconcile the rebuild against the export on every run.

Inputs, both written by server/bigquery.js:
  sources/le_browsing.csv   sessions and page views per channel x day x release,
                            counted inside BigQuery (no identifier involved)
  sources/le_events.csv     signup, draw entry intent and purchase events with a
                            pseudonymous account id and no address

The campaign clock (docs #1.5) is filled in for releases the upstream feed
carries no dates for. Upstream dates always take priority. Otherwise the
announcement is the day the draw opens (the first run of entry days), unless
a big traffic spike came more than three days earlier, in which case the
spike; the close is the day the draw units are allocated, else the last
entry day of a settled campaign. Checked against the upstream dates on the
clocked releases at every run (the line in the log).

Outputs:
  sources/across_time.rebuilt.csv  the export's 34 columns at the export's grain,
                                   dates DD/MM/YYYY like the export; what build.py
                                   reads (FUNNEL_SOURCE=export reads the export instead)
  data/app/release_people.csv      one row per release: unique entrants and buyers,
                                   returning collectors, overlap with the artist's
                                   previous releases, winners who did not pay and
                                   entries whose payment failed - no identifier in it
  data/app/reconciliation.json     rebuilt against export, column by column
  data/app/release_windows.csv     every release's campaign window and where it came from
  data/app/release_products.json   per release, the draws (one per product) with entrant,
                                   winner and sale counts, and the entry PATTERNS the
                                   per-product sell-through is allocated from - counts only

The definitions are the ones decoded against the export in docs/DATA_MODEL.md
#2.2: people are distinct account ids; an entrant's units are their maximum
quantity counted once; Draw_Entry_Eligible is the post-allocation remainder;
a purchase's route is the first match of pre-order app, presale, private room,
draw entry, else other; the pre-order not-converted count keeps winners in,
because a pre-order winner converts by itself. This script writes next to the
export and reports the differences; the build reads the rebuilt file unless
FUNNEL_SOURCE=export.

Run from the repo root: python3 etl/aggregate_events.py  (the refresh runs it before build.py)
"""
from __future__ import annotations

import json
import os
import pathlib
import sys
import urllib.parse

import numpy as np
import pandas as pd

ROOT = pathlib.Path(__file__).resolve().parent.parent
# the pulled feeds' directory: the repo's sources/, or the persistent disk
# SOURCES_PATH names (README, "Keeping state across deploys")
SOURCES = pathlib.Path(os.environ.get("SOURCES_PATH") or (ROOT / "sources"))
BROWSING = SOURCES / "le_browsing.csv"
EVENTS = SOURCES / "le_events.csv"
EXPORT = SOURCES / "across_time.csv"
REBUILT = SOURCES / "across_time.rebuilt.csv"
# the part of the rebuilt file's account-based columns made by accounts new to
# the launch (new_account_parts), per channel x day x release
NEW_PARTS = SOURCES / "across_time.new_accounts.csv"
APP = pathlib.Path(os.environ.get("APP_DATA_PATH") or (ROOT / "data" / "app"))   # the build's output, relocatable
PEOPLE = APP / "release_people.csv"
PRODUCTS = APP / "release_products.json"
RECON = APP / "reconciliation.json"
SINCE = os.environ.get("BQ_SINCE", "2023-01-01")

CH = "AA_session_custom_channel_group_split_touch"
# the channel of the event's own visit, beside the one the feed credits the
# event with (CH): 'untracked' when no visit was recorded (entry_channel)
OWN_CH = "AA_session_custom_channel_group"
CLOCK = ["campaign_stage", "days_since_announcement", "days_until_launch",
         "pct_days_since_announcement", "pct_days_until_launch"]
KEY = [CH, "event_date", "simple_release_name"] + CLOCK
EXPORT_COLUMNS = [
    CH, "event_date", "simple_release_name", "Page_Views_Total", "Sessions_Total", "Draw_Entries", "Preorder_App",
    "Collectors_Eligible_Entries", "Draw_Entry_Eligible", "Draw_Winner", "Preorder_App_Eligable", "Preorder_Winner",
    "Unique_Customers", "Customer_Draw", "Customer_Preorder_App", "Customer_Private_Room", "Customers_Presale_Offered",
    "Customer_Other", "Draw_Entry_Eligible_No_Conv", "Preorder_App_Eligible_No_Conv", "Total_Product_Units",
    "Product_Units_Draw", "Product_Units_Preorder_App", "Product_Units_Private_Room", "Product_Units_Presale_Offered",
    "Product_Units_Other", "Draw_Entries_Total_Units", "Draw_Entries_Total_Units_No_Conv", "Draw_Entries_Eligible_Units",
] + CLOCK
METRICS = [c for c in EXPORT_COLUMNS if c not in KEY]
# What the eligible entry units turn into, for the paid ROI (docs METHODOLOGY
# #7). The export has no such columns: they ride after its 34 in the rebuilt
# file and the build falls back to entries x the rate without them. Claimed:
# the pieces bought by entrants we have tried to claim (won - a pre-order
# given through the window, or drawn on launch day - bought, or in a release
# whose launch day has passed, so an entry still open has lost). Pending: the
# entry units still waiting, by whether the open entries were pre-orders
# (charged when given, 0.95) or plain entries (drawn on launch day, 0.8).
CONV_COLUMNS = ["Conv_Units_Claimed", "Conv_Units_Pending_Preorder", "Conv_Units_Pending_Draw"]
# route of a purchase: first match wins (docs #2.2)
ROUTES = [("purchase_with_preorder_app", "Preorder_App"), ("purchase_with_presale", "Presale_Offered"),
          ("pr_order", "Private_Room"), ("purchase_with_draw_entry", "Draw")]
CUSTOMER_COL = {"Draw": "Customer_Draw", "Preorder_App": "Customer_Preorder_App", "Private_Room": "Customer_Private_Room",
                "Presale_Offered": "Customers_Presale_Offered", "Other": "Customer_Other"}
WINDOWS = APP / "release_windows.csv"
EA_LEAD_DAYS = 45        # rows earlier than this before an inferred announce are outside the campaign window
MIN_INFER_ENTRANTS = 10  # a release needs this many entrants to get an inferred clock
SETTLED_DAYS = 7         # a close inferred from the last entry needs the campaign over for this long
PAY_GRACE_DAYS = 2       # a win not paid for this long after launch day is a win that did not pay (conversion_rows)
SPIKE_FRAC, SPIKE_FLOOR, SPIKE_JUMP = 0.25, 30, 3.0   # the traffic-spike rule, see infer_windows
SPIKE_LEAD, SPIKE_MAX_LEAD = 6, 30                     # a spike counts when it is 6..30 days before the draw opens

# what the reconciliation accepts as the known residuals (docs #2.2): sessions
# and page views carry attribution noise between the two table builds (0.1% of
# page views, spread thinly over the history), counts of people the rows
# without an account id, routes the precedence
TOLERANCE = {"counts": 0.002, "people": 0.006, "units": 0.002, "route": 0.02}
KIND = {**{c: "counts" for c in ["Sessions_Total", "Page_Views_Total"]},
        **{c: "units" for c in ["Total_Product_Units", "Draw_Entries_Total_Units", "Draw_Entries_Eligible_Units",
                                "Draw_Entries_Total_Units_No_Conv"]},
        **{c: "route" for c in ["Customer_Draw", "Customer_Preorder_App", "Customer_Private_Room", "Customers_Presale_Offered",
                                "Customer_Other", "Product_Units_Draw", "Product_Units_Preorder_App", "Product_Units_Private_Room",
                                "Product_Units_Presale_Offered", "Product_Units_Other"]}}


def flag(s: pd.Series) -> pd.Series:
    """BigQuery booleans arrive as true/false strings (or NaN); 0/1 ints for the flag columns."""
    if s.dtype == bool:
        return s
    return s.map(lambda v: str(v).strip().lower() in ("true", "1", "1.0")).astype(bool)


FLAGS = ["draw_entry_eligible", "winner", "pre_order", "draw_with_purchase",
         "purchase_with_preorder_app", "purchase_with_presale", "pr_order", "purchase_with_draw_entry"]
EVENT_COLS = [CH, "event_date", "event_name", "aa_account_id", "simple_release_name", "announcement_date", "launch_date",
              "draw_entry_multiset_preference_max_quantity_once", "order_pieces",
              # the multiset cap and the draw id, the two product-count signals
              "draw_entry_multiset_preference_max_quantity", "draw_id",
              # why an entry was excluded: "Payment Failed" is the one the
              # benchmark's demand counts (people_file)
              "exclusion_reason",
              # the campaign and ad set a paid-social entry clicked through
              # from (server/bigquery.js EVENT_DERIVED); absent on an older file
              "paid_campaign", OWN_CH,
              # whether the account already existed when the launch first
              # reached it (server/bigquery.js accountCtes); absent on an older file
              "account_known"] + CLOCK + FLAGS
LABELS = [CH, "simple_release_name", "campaign_stage", "event_name", "exclusion_reason"]


def entry_channel(ev: pd.DataFrame) -> pd.DataFrame:
    """The frame with a draw entry made in no recorded visit read as
    untracked, whatever channel the feed credits it with, and the visit's own
    channel dropped: the timed launches' rule for a signup
    (etl/aggregate_tl.py signup_channel, docs/METHODOLOGY.md 1.3, 18 December
    2026) on the draws, whose feed credits an event the same way. Such an
    entry then goes where every untracked row goes, shared out over the
    tracked channels by the build. Few entries are touched (295 of the 2,064
    made in no recorded visit carried another channel on 18 December 2026, all
    time). A purchase keeps the channel the feed gives it: a win is charged
    with nobody on the site, so its channel is the entry's by design. A frame
    without the visit's own channel (an older file) comes back as it is."""
    if OWN_CH not in ev.columns:
        return ev
    own = ev[OWN_CH].astype(object).where(ev[OWN_CH].notna(), "").astype(str).str.strip().str.lower()
    no_visit = ev["event_name"].astype(str).eq("draw entry intent") & own.eq("untracked")
    out = ev.drop(columns=[OWN_CH])
    if no_visit.any():
        ch = out[CH].astype(object)
        ch[no_visit] = "untracked"      # the feed's own spelling; the build reads it as Untracked
        out[CH] = ch
    return out


def load_events() -> pd.DataFrame:
    # The file has 48 columns and 200k rows; the aggregation reads the 21
    # columns it uses and keeps only the draw-entry and purchase rows (signups
    # are two thirds of the file and feed nothing here), in chunks so the peak
    # is one chunk plus what is kept. The whole frame as strings peaked over
    # 1 GB, which the 512 MB Render instance does not have.
    chunks = []
    for chunk in pd.read_csv(EVENTS, usecols=lambda c: c in EVENT_COLS, dtype={**{c: "category" for c in LABELS + [OWN_CH]}, "draw_id": str},
                             chunksize=50_000, low_memory=False):
        chunks.append(entry_channel(chunk[chunk["event_name"].isin(["draw entry intent", "purchase"])]))
    ev = pd.concat(chunks, ignore_index=True)
    del chunks
    for c in LABELS:
        ev[c] = ev[c].astype(str).where(ev[c].notna(), None).astype("category")
    ev["event_date"] = pd.to_datetime(ev["event_date"])
    for c in FLAGS + [c for c in ["account_known"] if c in ev.columns]:
        ev[c] = flag(ev[c])
    # the launch day, the draw's day (conversion_parts): a timestamp in the
    # feed (17:00 UTC on the day), read as the day
    ev["launch_date"] = pd.to_datetime(ev["launch_date"], errors="coerce", utc=True).dt.tz_convert(None).dt.normalize()
    ev["units_once"] = ev["draw_entry_multiset_preference_max_quantity_once"].fillna(0).astype("float32")
    ev["order_pieces"] = ev["order_pieces"].fillna(0).astype("float32")
    ev.drop(columns=["draw_entry_multiset_preference_max_quantity_once"], inplace=True)
    return ev


def people(sub: pd.DataFrame, name: str) -> pd.DataFrame:
    return sub.groupby(KEY, dropna=False, observed=True)["aa_account_id"].nunique().rename(name).reset_index()


def units(sub: pd.DataFrame, col: str, name: str) -> pd.DataFrame:
    return sub.groupby(KEY, dropna=False, observed=True)[col].sum().rename(name).reset_index()


def conversion_parts(de: pd.DataFrame, pu: pd.DataFrame, as_of: pd.Timestamp | None = None) -> list[pd.DataFrame]:
    """The CONV_COLUMNS by KEY (channel, day, release and clock), what the
    rebuilt export carries after its own columns: conversion_rows summed."""
    rows = conversion_rows(de, pu, as_of)
    return [] if rows is None else [units(rows, c, c) for c in CONV_COLUMNS]


def draw_conversions(de: pd.DataFrame, pu: pd.DataFrame, as_of: pd.Timestamp | None = None) -> pd.DataFrame:
    """The CONV_COLUMNS by release, draw, day and channel: the same figures as
    the rebuilt export's, read per draw, so a release selling two lines of
    work on one page prices each line's paid spend on what its own draws'
    entrants bought and still wait for (etl/build.py line_actuals). Rows
    with no draw id are left out (they are on no line). Empty when there is
    nothing to read."""
    cols = ["simple_release_name", "draw_id", "event_date", CH] + CONV_COLUMNS
    # a frame without the channel, the clock or the once units (a synthetic
    # feed): no channel, no clock, one unit a row
    fill = {CH: "Untracked", "units_once": 1.0, **{c: np.nan for c in CLOCK}}
    de = de.assign(**{c: v for c, v in fill.items() if c not in de.columns})
    rows = conversion_rows(de, pu, as_of)
    if rows is None:
        return pd.DataFrame(columns=cols)
    did = rows["draw_id"].astype(str).str.strip()
    rows = rows[did.notna() & (did != "") & (did.str.lower() != "nan")].assign(draw_id=did)
    return (rows.groupby(["simple_release_name", "draw_id", "event_date", CH], observed=True)[CONV_COLUMNS]
                .sum().reset_index())[cols]


PAID_CHANNEL = "Paid Social"


def campaign_label(v) -> str:
    """A paid entry's campaign utm as one spelling: the ad's link carries the
    campaign and ad set names, and the feed holds them as typed, with the
    spaces as plus signs or percent-encoded, depending on the browser. Blank
    for none."""
    if v is None or (isinstance(v, float) and np.isnan(v)):
        return ""
    s = str(v).strip()
    if not s or s.lower() in ("nan", "none", "null"):
        return ""
    if " " not in s and ("+" in s or "%" in s):
        s = urllib.parse.unquote_plus(s)
    return " ".join(s.split())


def draw_paid_campaigns(de: pd.DataFrame, pu: pd.DataFrame, as_of: pd.Timestamp | None = None) -> pd.DataFrame | None:
    """The paid-social rows of draw_conversions split by the campaign utm the
    entry came with (campaign_label): per release, draw, day and label, the
    eligible entry rows and their CONV_COLUMNS. A release that runs an ad set
    per line of work credits each ad set with what its own clicks entered,
    whichever line's draw that was (etl/build.py line_actuals, docs
    METHODOLOGY 7b). The labels of a draw sum to its paid-social `conv`.
    None when the feed carries no campaign utm (a file from before 10
    November 2026, a synthetic feed), so the build keeps to the draws."""
    cols = ["simple_release_name", "draw_id", "event_date", "label", "rows"] + CONV_COLUMNS
    if "paid_campaign" not in de.columns or CH not in de.columns:
        return None
    fill = {"units_once": 1.0, **{c: np.nan for c in CLOCK}}
    de = de.assign(**{c: v for c, v in fill.items() if c not in de.columns})
    rows = conversion_rows(de, pu, as_of)
    if rows is None:
        return pd.DataFrame(columns=cols)
    rows = rows[rows[CH].astype(str) == PAID_CHANNEL]
    did = rows["draw_id"].astype(str).str.strip()
    rows = rows[did.notna() & (did != "") & (did.str.lower() != "nan")].assign(draw_id=did)
    if rows.empty:
        return pd.DataFrame(columns=cols)
    rows = rows.assign(label=de.loc[rows.index, "paid_campaign"].map(campaign_label), rows=1)
    return (rows.groupby(["simple_release_name", "draw_id", "event_date", "label"], observed=True)[["rows"] + CONV_COLUMNS]
                .sum().reset_index())[cols]


def conversion_rows(de: pd.DataFrame, pu: pd.DataFrame, as_of: pd.Timestamp | None = None) -> pd.DataFrame | None:
    """The eligible entry rows with their CONV_COLUMNS, each on its own day,
    channel and draw (None when there are no eligible rows).

    Pre-orders are given through the window as they come in (the entry wins
    and is charged); the draw is held on launch day, when the entries stop.
    Per entrant of a release (people are account ids, as everywhere here):
    claimed once we have tried to claim one of their entries - it won, they
    bought, or the release's launch day has passed (`as_of`, the feed's last
    day, is after it), which settles a losing entry too - so what they paid
    for is the answer: the pieces they bought in the release, 0 for a loser
    or a winner who did not pay (a win still inside its grace waits, below).
    The launch day is the feed's launch_date,
    its latest value per release (a postponed launch keeps its final day); a
    release the feed carries no launch day for settles a draw once it has a
    winner and has taken no entries (eligible or not) for SETTLED_DAYS. Until
    22 October 2026 a winner alone settled a draw, so from the first
    pre-order given the window's undrawn entries read as losers. Pending is
    the demand still waiting: their open entries (eligible, not won, not
    bought, launch day not passed), one unit each on the draw, capped at the eligible units the export credits them (their
    maximum quantity, counted once) less what they bought, and split by the
    share of those open entries made as pre-orders. Each entrant's figures
    land on their eligible rows in proportion to the units the export puts
    there (the row carrying the "once" units, else evenly), so the columns
    sum by day and channel exactly as Draw_Entries_Eligible_Units does."""
    k = ["simple_release_name", "aa_account_id"]
    el = de[de["draw_entry_eligible"] & de["aa_account_id"].notna()]
    if el.empty:
        return None
    draws = el.assign(draw=el["draw_id"].astype(str))
    per_draw = (draws.groupby(k + ["draw"], observed=True)
                     .agg(w=("winner", "any"), b=("draw_with_purchase", "any"), p=("pre_order", "any")).reset_index())
    # a settled draw has tried every claim in it, the losers' included (they
    # will not convert): it has a winner and the release's launch day, the
    # draw's day, has passed; with no launch day on the feed, it has taken
    # no entry on any of its rows for SETTLED_DAYS. Before that an open
    # entry waits: the pre-orders to be given, the rest for launch day
    if as_of is None:
        as_of = de["event_date"].max()
    last = (de.assign(draw=de["draw_id"].astype(str))
              .groupby(["simple_release_name", "draw"], observed=True)["event_date"].max()
              .rename("last_entry").reset_index())
    last["quiet"] = (as_of - last["last_entry"]).dt.days >= SETTLED_DAYS
    if "launch_date" in de.columns:
        launch = de.groupby("simple_release_name", observed=True)["launch_date"].max().rename("launch").reset_index()
        last = last.merge(launch, on="simple_release_name", how="left")
    else:
        last["launch"] = pd.NaT
    last["done"] = np.where(last["launch"].notna(), as_of.normalize() > last["launch"], last["quiet"])
    # a win still to be paid for (12 November 2026): a pre-order given, or a
    # draw won, whose order has not landed yet is still waiting, not lost.
    # The card is authorised on a pre-order and a winner pays within days,
    # so it counts at its rate until it is paid, or until PAY_GRACE_DAYS
    # after launch day have gone by without an order (with no launch day on
    # the feed, until the draw has been quiet for SETTLED_DAYS). Until then
    # a pre-order read 0 from the hour it was given to the hour its order
    # landed, and a day's ROI fell to nothing on entries that were sold.
    last["late"] = np.where(last["launch"].notna(),
                            as_of.normalize() > last["launch"] + pd.Timedelta(days=PAY_GRACE_DAYS), last["quiet"])
    per_draw = per_draw.merge(last[["simple_release_name", "draw", "done", "late"]], on=["simple_release_name", "draw"], how="left")
    won = per_draw.groupby(["simple_release_name", "draw"], observed=True)["w"].transform("any")
    per_draw["ran"] = won & per_draw["done"].fillna(False).astype(bool)
    ran = per_draw["ran"]
    unpaid_win = per_draw["w"] & ~per_draw["b"] & ~per_draw["late"].fillna(False).astype(bool)
    per_draw["open"] = (~per_draw["w"] & ~per_draw["b"] & ~ran) | unpaid_win
    per_draw["open_pre"] = per_draw["open"] & per_draw["p"]
    per_draw["tried"] = per_draw["w"] | per_draw["b"] | ran
    ent = per_draw.groupby(k, observed=True).agg(claimed=("tried", "any"),
                                                 n_open=("open", "sum"), n_pre=("open_pre", "sum"))
    ent["u"] = el.groupby(k, observed=True)["units_once"].sum().reindex(ent.index).fillna(0.0)
    ent["rows"] = el.groupby(k, observed=True).size().reindex(ent.index).fillna(1)
    pieces = pu[pu["aa_account_id"].notna()].groupby(k, observed=True)["order_pieces"].sum()
    ent["claimed_units"] = np.where(ent["claimed"], pieces.reindex(ent.index).fillna(0.0), 0.0)
    pending = np.minimum(np.maximum(ent["u"] - ent["claimed_units"], 0.0), ent["n_open"])
    pre_share = np.where(ent["n_open"] > 0, ent["n_pre"] / ent["n_open"].where(ent["n_open"] > 0, 1), 0.0)
    ent["pend_pre"], ent["pend_draw"] = pending * pre_share, pending * (1 - pre_share)
    ent = ent[["u", "rows", "claimed_units", "pend_pre", "pend_draw"]]
    rows = el[KEY + ["aa_account_id", "draw_id", "units_once"]].join(ent, on=k)
    w = np.where(rows["u"] > 0, rows["units_once"] / rows["u"].where(rows["u"] > 0, 1), 1.0 / rows["rows"])
    return rows.assign(Conv_Units_Claimed=rows["claimed_units"] * w, Conv_Units_Pending_Preorder=rows["pend_pre"] * w,
                       Conv_Units_Pending_Draw=rows["pend_draw"] * w)


GROUP3 = [CH, "event_date", "simple_release_name"]
# the columns the build shares out by account (etl/build.py share_direct):
# every one it reads that counts people, their entries or what they bought
NEW_MEASURES = ["Draw_Entries", "Preorder_App", "Collectors_Eligible_Entries", "Draw_Entries_Eligible_Units",
                "Draw_Entries_Total_Units_No_Conv", "Total_Product_Units", "Product_Units_Private_Room"] + CONV_COLUMNS


def new_account_parts(de: pd.DataFrame, pu: pd.DataFrame, conv: pd.DataFrame | None) -> pd.DataFrame | None:
    """The part of NEW_MEASURES made by accounts new to the launch, per channel
    x day x release: the same counts the rebuilt file carries, over the rows
    whose account did not exist a day before the launch first reached it
    (the feed's account_known, server/bigquery.js accountCtes). The build's
    Direct spread reads it beside the rebuilt file: what Direct and search
    brought from new accounts is shared on each channel's new accounts, and
    what they brought from accounts that already existed never goes to paid
    (docs/METHODOLOGY.md 1.3, 21 December 2026). `conv` is conversion_rows'
    frame, each row on its entry's index; `pu` carries its route. Rows with
    nothing new are left out. None when the feed does not carry the test (an
    older file): the build then shares Direct as it did before."""
    if "account_known" not in de.columns or "account_known" not in pu.columns:
        return None
    nd, npu = de[~de["account_known"]], pu[~pu["account_known"]]
    E, W, P, C = nd["draw_entry_eligible"], nd["winner"], nd["pre_order"], nd["draw_with_purchase"]
    parts = [
        people(nd, "Draw_Entries"), people(nd[P], "Preorder_App"), people(nd[E], "Collectors_Eligible_Entries"),
        units(nd[E], "units_once", "Draw_Entries_Eligible_Units"), units(nd[E & ~W & ~C], "units_once", "Draw_Entries_Total_Units_No_Conv"),
        units(npu, "order_pieces", "Total_Product_Units"),
        units(npu[npu["route"] == "Private_Room"], "order_pieces", "Product_Units_Private_Room"),
    ]
    if conv is not None and len(conv):
        fresh = conv[~de.loc[conv.index, "account_known"].to_numpy(dtype=bool)]
        parts += [units(fresh, c, c) for c in CONV_COLUMNS]
    frames = []
    for f in parts:
        f = f.drop(columns=[c for c in CLOCK if c in f.columns])
        for c in [CH, "simple_release_name"]:
            f[c] = f[c].astype(str).where(f[c].notna(), None)
        frames.append(f)
    stack = pd.concat(frames, ignore_index=True, sort=False)
    for c in NEW_MEASURES:
        stack[c] = (stack[c] if c in stack.columns else pd.Series(0.0, index=stack.index)).fillna(0).astype("float64")
    out = stack.groupby(GROUP3, dropna=False, observed=True, sort=False)[NEW_MEASURES].sum().reset_index()
    out = out[out[NEW_MEASURES].abs().sum(axis=1) > 0]
    return out.sort_values(["event_date", CH, "simple_release_name"], kind="stable").reset_index(drop=True)


def rebuild(browsing: pd.DataFrame, ev: pd.DataFrame) -> pd.DataFrame:
    """The export rebuilt from the event-level feeds (rebuild_with_new's first)."""
    return rebuild_with_new(browsing, ev)[0]


def rebuild_with_new(browsing: pd.DataFrame, ev: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame | None]:
    """The rebuilt export, and beside it the part of its account-based columns
    made by accounts new to the launch (new_account_parts; None when the feed
    does not say which accounts those are)."""
    ev = ev[ev["event_date"] >= pd.Timestamp(SINCE)]
    de = ev[ev["event_name"] == "draw entry intent"]
    pu = ev[ev["event_name"] == "purchase"].copy()
    E, W, P, C = de["draw_entry_eligible"], de["winner"], de["pre_order"], de["draw_with_purchase"]
    parts = [
        people(de, "Draw_Entries"), people(de[P], "Preorder_App"), people(de[E], "Collectors_Eligible_Entries"),
        people(de[E & ~W], "Draw_Entry_Eligible"), people(de[W], "Draw_Winner"), people(de[P & E], "Preorder_App_Eligable"),
        people(de[P & W], "Preorder_Winner"), people(de[E & ~W & ~C], "Draw_Entry_Eligible_No_Conv"),
        people(de[P & E & ~C], "Preorder_App_Eligible_No_Conv"),      # winners stay in: a pre-order winner converts by itself
        units(de, "units_once", "Draw_Entries_Total_Units"), units(de[E], "units_once", "Draw_Entries_Eligible_Units"),
        units(de[E & ~W & ~C], "units_once", "Draw_Entries_Total_Units_No_Conv"),
        units(pu, "order_pieces", "Total_Product_Units"), people(pu, "Unique_Customers"),
    ]
    # the CONV_COLUMNS by KEY: conversion_parts, with the rows kept for the new accounts' part
    conv = conversion_rows(de, pu, as_of=ev["event_date"].max())
    parts += [] if conv is None else [units(conv, c, c) for c in CONV_COLUMNS]
    pu["route"] = "Other"
    for col, route in reversed(ROUTES):          # earlier in ROUTES wins, so assign last
        pu.loc[pu[col], "route"] = route
    for route, ccol in CUSTOMER_COL.items():
        sub = pu[pu["route"] == route]
        parts += [units(sub, "order_pieces", f"Product_Units_{route}"), people(sub, ccol)]
    new = new_account_parts(de, pu, conv)
    del conv
    # One frame of partial rows - the browsing counts and each conversion
    # aggregate carry their own metric column and zeros elsewhere - summed in a
    # single grouped pass on categorical keys. No merge on string keys, no
    # second copy: the rebuild peaked over 600 MB the merge way.
    del de, pu
    frames = [browsing] + parts
    for f in frames:
        for c in [CH, "simple_release_name", "campaign_stage"]:
            f[c] = f[c].astype(str).where(f[c].notna(), None)
    stack = pd.concat(frames, ignore_index=True, sort=False)
    del frames, parts
    for c in [CH, "simple_release_name", "campaign_stage"]:
        stack[c] = stack[c].astype("category")
    sums = METRICS + CONV_COLUMNS
    for c in sums:
        stack[c] = (stack[c] if c in stack.columns else pd.Series(0.0, index=stack.index)).fillna(0).astype("float32")
    out = stack.groupby(KEY, dropna=False, observed=True, sort=False)[sums].sum().reset_index()
    del stack
    ints = [c for c in METRICS if c not in ["Draw_Entries_Total_Units", "Draw_Entries_Eligible_Units",
                                             "Draw_Entries_Total_Units_No_Conv", "Total_Product_Units"]
            + [f"Product_Units_{r}" for r in CUSTOMER_COL]]
    out[ints] = out[ints].round().astype("int32")
    for c in [CH, "simple_release_name", "campaign_stage"]:
        out[c] = out[c].astype(object)
    return out[EXPORT_COLUMNS + CONV_COLUMNS].sort_values(["event_date", CH, "simple_release_name"], kind="stable"), new


def grouped(frame: pd.DataFrame) -> pd.DataFrame:
    """Metrics summed to channel x day x release (the fan-out folded), float32."""
    f = frame[GROUP3 + METRICS].copy()
    for c in [CH, "simple_release_name"]:
        f[c] = f[c].astype(str).astype("category")
    for c in METRICS:
        f[c] = f[c].astype("float32")
    return f.groupby(GROUP3, observed=True)[METRICS].sum()


def load_export_grouped() -> pd.DataFrame:
    """The export folded to channel x day x release, read in chunks so the whole
    424k-row file is never in memory at once (it cost 200 MB on its own)."""
    parts = []
    for chunk in pd.read_csv(EXPORT, usecols=lambda c: c in GROUP3 + METRICS, chunksize=100_000, low_memory=False):
        chunk["event_date"] = pd.to_datetime(chunk["event_date"], format="%d/%m/%Y")
        parts.append(grouped(chunk).reset_index())
    stack = pd.concat(parts, ignore_index=True)
    del parts
    for c in [CH, "simple_release_name"]:
        stack[c] = stack[c].astype(str).astype("category")
    return stack.groupby(GROUP3, observed=True)[METRICS].sum()


def reconcile(b: pd.DataFrame, a: pd.DataFrame) -> dict:
    """b: the rebuilt side, a: the export side, both from grouped()."""
    lo = max(b.index.get_level_values("event_date").min(), a.index.get_level_values("event_date").min())
    hi = min(b.index.get_level_values("event_date").max(), a.index.get_level_values("event_date").max()) - pd.Timedelta(days=1)   # the last day is still filling
    a = a[(a.index.get_level_values("event_date") >= lo) & (a.index.get_level_values("event_date") <= hi)]
    b = b[(b.index.get_level_values("event_date") >= lo) & (b.index.get_level_values("event_date") <= hi)]
    idx = a.index.union(b.index)
    cols, beyond = {}, []
    for c in METRICS:
        x, r = a[c].reindex(idx, fill_value=0), b[c].reindex(idx, fill_value=0)
        tot = float(x.sum()); diff = float(r.sum() - tot)
        pct = diff / tot if tot else 0.0
        kind = KIND.get(c, "people")
        ok = abs(pct) <= TOLERANCE[kind]
        cols[c] = {"export": tot, "rebuilt": float(r.sum()), "pct": pct, "kind": kind, "within_tolerance": ok,
                   "channel_days_differing": int((x != r).sum()), "max_abs_diff": float((x - r).abs().max())}
        if not ok:
            beyond.append(c)
    return {"window": [lo.date().isoformat(), hi.date().isoformat()], "channel_days": int(len(idx)),
            "columns": cols, "beyond_tolerance": beyond, "verdict": "within known residuals" if not beyond else "differences beyond the known residuals"}


def mode_or_none(s: pd.Series):
    s = s.dropna()
    return s.mode().iloc[0] if len(s) else None


def upstream_windows(out: pd.DataFrame) -> pd.DataFrame:
    """Announce and close from the clock columns the feed carries, the way
    discover_releases reads them: announce from the non-negative dsa rows, the
    length from the pct column (exact), close = announce + length."""
    c = out[out["days_since_announcement"].notna()]
    ann = (c[c["days_since_announcement"] >= 0]
           .assign(d=lambda x: x["event_date"] - pd.to_timedelta(x["days_since_announcement"], unit="D"))
           .groupby("simple_release_name", observed=True)["d"].agg(mode_or_none))
    r = c[c["pct_days_since_announcement"].notna() & (c["pct_days_since_announcement"] != 0)]
    L = ((r["days_since_announcement"] / r["pct_days_since_announcement"]).round()
         .groupby(r["simple_release_name"], observed=True).agg(mode_or_none))
    w = pd.DataFrame({"announce": ann, "L": L})
    w["close"] = w["announce"] + pd.to_timedelta(w["L"], unit="D")
    w["clocked"] = True
    return w


def first_spike(d: pd.DataFrame):
    """The first big spike in traffic: sessions at least SPIKE_FRAC of the
    release's busiest day, at least SPIKE_FLOOR, and at least SPIKE_JUMP times
    the median of the previous week."""
    peak = d["sessions"].max()
    base = d["sessions"].rolling(7, min_periods=1).median().shift(1).fillna(0)
    ok = (d["sessions"] >= SPIKE_FRAC * peak) & (d["sessions"] >= SPIKE_FLOOR) & (d["sessions"] >= SPIKE_JUMP * base)
    return d.loc[ok, "event_date"].min() if ok.any() else pd.NaT


def entries_start(d: pd.DataFrame):
    """The day the draw opens: the first of two consecutive days with entrants,
    or a day with three - a stray single entrant days earlier is not it."""
    e = d[d["entrants"] > 0]
    dates, counts = e["event_date"].tolist(), e["entrants"].tolist()
    for i, (dt, c) in enumerate(zip(dates, counts)):
        if c >= 3 or (i + 1 < len(dates) and (dates[i + 1] - dt).days == 1):
            return dt
    return pd.NaT


def placeholder_announce(announce, close, last_entry, as_of=None) -> bool:
    """An upstream announce on or after the release's own close cannot be its
    campaign's, nor can one that came more than SETTLED_DAYS after its last
    entry day: Airtable's Announce Date was bulk-filled with 2025-04-17 on 41
    launches of 2023-24, and it reaches the funnel's clock. It is treated as
    absent, the rule etl/build.py upcoming_releases already puts an Airtable
    announce to against its close. The entries only judge an announce that
    has passed (`as_of`, the data's last day): a launch in its early access
    has entries before an announce still to come, and a draw can open a few
    days after its announce."""
    if announce is None or pd.isna(announce):
        return False
    if close is not None and pd.notna(close) and announce >= close:
        return True
    return bool(last_entry is not None and pd.notna(last_entry) and as_of is not None and pd.notna(as_of)
                and announce <= as_of and (announce - last_entry).days > SETTLED_DAYS)


def infer_windows(out: pd.DataFrame, as_of: pd.Timestamp) -> pd.DataFrame:
    """One row per release: announce, close, and where each came from.

    Upstream dates take priority, but an upstream announce on or after the
    release's own close, or long after its last entry day, is a placeholder
    and is inferred (placeholder_announce). Otherwise the announcement is the first big
    traffic spike when it comes SPIKE_LEAD..SPIKE_MAX_LEAD days before the
    draw opens (an announcement with the draw opening later - the traffic
    between the two is real campaign traffic), else the day the draw opens:
    within a week of each other they are the same announcement, and on the
    clocked releases the draw opening pins the day exactly where the spike
    alone lands on the early-access send a day or two early. A spike further
    back than a month belongs to an earlier life of the page. Note that for a
    private-room-led launch the first spike is the private room opening,
    which the upstream convention labels early access rather than announce. The close
    is the day the draw units are allocated, else the last entry day of a
    campaign that has been over for SETTLED_DAYS. A release without enough
    entrants, or with a window outside 3..90 days, keeps no clock."""
    day = (out.groupby(["simple_release_name", "event_date"], observed=True)
              .agg(sessions=("Sessions_Total", "sum"), entrants_draw=("Draw_Entries", "sum"),
                   entrants_pre=("Preorder_App", "sum"), draw_units=("Product_Units_Draw", "sum"))
              .reset_index())
    day["entrants"] = day["entrants_draw"] + day["entrants_pre"]
    up = upstream_windows(out)
    rows = []
    for name, d in day.groupby("simple_release_name", observed=True, sort=False):
        d = d.sort_values("event_date").reset_index(drop=True)
        row = {"release_name": name, "sessions": float(d["sessions"].sum()), "entrants": float(d["entrants"].sum()),
               "announce": None, "close": None, "source": "none", "announce_rule": None, "close_rule": None}
        # upstream, field by field: an announce is kept whatever the close; a
        # close before its announce or a window over 90 days (one upstream
        # record does that) is treated as absent and inferred instead. An
        # announce on or after the release's own close, or long after its last
        # entry day, is a placeholder (placeholder_announce) and is inferred;
        # the close it came with stays when it sits by the draw's own end
        a = c = None; arule = crule = None
        if name in up.index and pd.notna(up.loc[name, "announce"]):
            a, arule = up.loc[name, "announce"], "upstream"
            uc = up.loc[name, "close"]
            last = d.loc[d["entrants"] > 0, "event_date"].max()
            if placeholder_announce(a, uc, last, as_of):
                a = arule = None
                if pd.notna(uc) and pd.notna(last) and abs((uc - last).days) <= SETTLED_DAYS:
                    c, crule = uc, "upstream"
            elif pd.notna(uc) and 3 <= (uc - a).days <= 90:
                c, crule = uc, "upstream"
        if a is None and row["entrants"] < MIN_INFER_ENTRANTS:
            rows.append(row); continue
        # the close first (it does not depend on the announce): the allocation
        # day, else the last entry day of a settled campaign
        if c is None:
            if d["draw_units"].max() >= 1:
                c, crule = d.loc[d["draw_units"].idxmax(), "event_date"], "allocation day"
            else:
                last = d.loc[d["entrants"] > 0, "event_date"].max()
                if pd.isna(last) or (as_of - last).days < SETTLED_DAYS:
                    row.update(announce=a, announce_rule=arule, source="upstream" if a is not None else "none")
                    rows.append(row); continue          # still in flight: no close yet
                c, crule = last, "last entry day"
        if a is None:
            pre = d[d["event_date"] <= c]
            a, arule = entries_start(pre), "draw opens"
            # the first big spike, looked for in the month before the draw opens
            # (a spike further back belongs to an earlier life of the page)
            sp = first_spike(pre[pre["event_date"] >= (a - pd.Timedelta(days=SPIKE_MAX_LEAD))] if pd.notna(a) else pre)
            if pd.notna(sp) and (pd.isna(a) or (a - sp).days > SPIKE_LEAD):
                a, arule = sp, "traffic spike"
            if pd.isna(a):
                rows.append(row); continue
        L = (c - a).days
        if not (3 <= L <= 90):
            row.update(announce=a, announce_rule=arule, source="upstream" if arule == "upstream" else "none")
            rows.append(row); continue
        src = ("upstream" if (arule == "upstream" and crule == "upstream")
               else ("mixed" if "upstream" in (arule, crule) else "inferred"))
        row.update(announce=a, close=c, source=src, announce_rule=arule, close_rule=crule)
        rows.append(row)
    w = pd.DataFrame(rows)
    w["campaign_days"] = (pd.to_datetime(w["close"]) - pd.to_datetime(w["announce"])).dt.days
    return w


def fill_clock(out: pd.DataFrame, windows: pd.DataFrame) -> pd.DataFrame:
    """Rows of releases with an inferred window get the five clock columns,
    labelled with the documented stage rules (docs #1.5); everything else keeps
    what the feed carried. clock_source says which."""
    out["clock_source"] = np.where(out["days_since_announcement"].notna(), "upstream", "")
    inf = windows[windows["source"].isin(["inferred", "mixed"])].set_index("release_name")
    m = out["simple_release_name"].isin(inf.index)
    if not m.any():
        return out
    a = out.loc[m, "simple_release_name"].map(inf["announce"]); c = out.loc[m, "simple_release_name"].map(inf["close"])
    dsa = (out.loc[m, "event_date"] - pd.to_datetime(a)).dt.days
    dul = (pd.to_datetime(c) - out.loc[m, "event_date"]).dt.days
    L = (dsa + dul).astype(float)
    pdsa, pdul = dsa / L, dul / L
    stage = pd.Series("Sustain 3", index=dsa.index)
    stage[pdsa < 2 / 3] = "Sustain 2"; stage[pdsa < 1 / 3] = "Sustain 1"
    stage[dsa == 0] = "Announcement"; stage[dsa < 0] = "Early access"; stage[dsa < -EA_LEAD_DAYS] = "Outside campaign window"
    stage[dul == 0] = "Last chance"; stage[dul < 0] = "Outside campaign window"
    out.loc[m, "campaign_stage"] = stage
    out.loc[m, "days_since_announcement"] = dsa.astype(float); out.loc[m, "days_until_launch"] = dul.astype(float)
    out.loc[m, "pct_days_since_announcement"] = pdsa; out.loc[m, "pct_days_until_launch"] = pdul
    out.loc[m, "clock_source"] = "inferred"
    return out


def check_rules(windows: pd.DataFrame, out: pd.DataFrame, as_of: pd.Timestamp) -> str:
    """Run the inference on the clocked releases as if they had no clock and
    compare with the upstream dates: the one line that says the rules still
    hold as the panel grows."""
    up = windows[(windows["source"] == "upstream") & windows["close"].notna()]
    if up.empty:
        return "no upstream dates to check the rules against"
    blind = out[out["simple_release_name"].isin(up["release_name"])].copy()
    for c in CLOCK:
        blind[c] = np.nan
    blind["campaign_stage"] = "Missing campaign dates"
    inf = infer_windows(blind, as_of).set_index("release_name")
    j = up.set_index("release_name").join(inf[["announce", "close"]], rsuffix="_inf", how="inner")
    j = j[j["announce_inf"].notna()]
    da = (pd.to_datetime(j["announce_inf"]) - pd.to_datetime(j["announce"])).dt.days.abs()
    dc = (pd.to_datetime(j["close_inf"]) - pd.to_datetime(j["close"])).dt.days.abs()
    return (f"clock rules against {len(j)} upstream-dated releases: announce exact {int((da == 0).sum())}, within 2 days "
            f"{int((da <= 2).sum())}; close exact {int((dc == 0).sum())}, within 2 days {int((dc <= 2).sum())}")


# The first draw entry that recorded a multiset preference above one. Before
# this the field is present but always 1, so a product count taken from it is
# only meaningful for launches that ran after it: of 62 launches closing
# earlier, 16 are named "Multiple" and every one of them reads as a single
# product.
PRODUCTS_FROM = pd.Timestamp("2025-08-28")


def _products(sub_e: pd.DataFrame) -> int:
    col = "draw_entry_multiset_preference_max_quantity"
    if col not in sub_e.columns or sub_e.empty:
        return 1
    v = pd.to_numeric(sub_e[col], errors="coerce").max()
    return int(v) if pd.notna(v) and v >= 1 else 1


def countdown_close(ev: pd.DataFrame) -> pd.Series:
    """Each release's close by the upstream clock its events carry: the event
    day plus the days until launch, on the rows where that is not negative
    (the clock's exact side), the commonest. Empty without the clock."""
    if "days_until_launch" not in ev.columns or ev.empty:
        return pd.Series(dtype="datetime64[ns]")
    try:
        dul = pd.to_numeric(ev["days_until_launch"], errors="coerce")
        m = dul.notna() & (dul >= 0)
        if not m.any():
            return pd.Series(dtype="datetime64[ns]")
        day = ev.loc[m, "event_date"] + pd.to_timedelta(dul[m], unit="D")
        return day.groupby(ev.loc[m, "simple_release_name"].astype(str)).agg(mode_or_none)
    except (TypeError, ValueError, OverflowError) as e:
        print(f"aggregate_events: no countdown close for the placeholder check ({e})")
        return pd.Series(dtype="datetime64[ns]")


def people_file(ev: pd.DataFrame) -> pd.DataFrame:
    de = ev[ev["event_name"] == "draw entry intent"]
    pu = ev[ev["event_name"] == "purchase"]
    ann = ev.groupby("simple_release_name")["announcement_date"].agg(lambda s: pd.to_datetime(s.dropna()).min() if s.notna().any() else pd.NaT)
    first = ev[ev["event_name"] != "signup"].groupby("simple_release_name")["event_date"].min()
    releases = sorted(set(de["simple_release_name"].dropna()) | set(pu["simple_release_name"].dropna()))
    # an announcement on or after the release's own close or its last entry
    # day is a placeholder (placeholder_announce: 2025-04-17 on 41 launches
    # of 2023-24), which made each release's own buyers "returning": the
    # campaign starts at its first event instead
    close = countdown_close(ev)
    last_entry = de.groupby("simple_release_name", observed=True)["event_date"].max()
    as_of = ev["event_date"].max() if len(ev) else None
    start = {r: (ann.get(r) if pd.notna(ann.get(r)) and not placeholder_announce(ann.get(r), close.get(str(r)), last_entry.get(r), as_of)
                 else first.get(r)) for r in releases}
    artist_of = {r: str(r).split(" · ")[0] for r in releases}
    ent_sets = {r: set(de.loc[de["simple_release_name"] == r, "aa_account_id"].dropna()) for r in releases}
    buy_sets = {r: set(pu.loc[pu["simple_release_name"] == r, "aa_account_id"].dropna()) for r in releases}
    rows = []
    for r in releases:
        s0 = pd.Timestamp(start[r])
        entr, buyers = ent_sets[r], buy_sets[r]
        sub_e = de[de["simple_release_name"] == r]
        # entries excluded because the payment failed, that did not buy: never
        # offered a unit, so the benchmark's demand counts them at the entry
        # rate like the eligible entrants left without one (docs 4a.2). A
        # frame without the flags (a test's) counts none
        bought = sub_e["draw_with_purchase"] if "draw_with_purchase" in sub_e.columns else pd.Series(False, index=sub_e.index)
        failed = (sub_e[(sub_e["exclusion_reason"].astype(str) == "Payment Failed") & ~bought]
                  if "exclusion_reason" in sub_e.columns else sub_e.iloc[0:0])
        prior_buyers = set(pu.loc[pu["event_date"] < s0, "aa_account_id"].dropna())
        prior_entrants = set(de.loc[de["event_date"] < s0, "aa_account_id"].dropna())
        prev = [q for q in releases if artist_of[q] == artist_of[r] and q != r and pd.Timestamp(start[q]) < s0]
        prev_people = set().union(*[ent_sets[q] | buy_sets[q] for q in prev]) if prev else set()
        rows.append({
            "release_name": r, "artist": artist_of[r], "campaign_start": s0.date().isoformat(),
            "entrants": len(entr), "eligible_entrants": int(sub_e.loc[sub_e["draw_entry_eligible"], "aa_account_id"].nunique()),
            "winners": int(sub_e.loc[sub_e["winner"], "aa_account_id"].nunique()),
            # eligible winners who did not buy: offered a unit, and inside the
            # entry rate's own shortfall, so demand counts nothing for them
            "won_unpaid": int(sub_e.loc[sub_e["draw_entry_eligible"] & sub_e["winner"] & ~bought, "aa_account_id"].nunique()),
            "payment_failed": int(failed["aa_account_id"].nunique()),
            "payment_failed_units": float(failed["units_once"].sum()) if "units_once" in failed.columns else float(len(failed)),
            "buyers": len(buyers), "units": float(pu.loc[pu["simple_release_name"] == r, "order_pieces"].sum()),
            # How many products the draw offered, read off the multiset preference
            # cap. It is only recorded from 2025-08-28: every launch that closed
            # before that reads as 1 whatever it actually offered, so the column
            # carries `products_known` beside it and a model must not average
            # across the two eras (docs/BENCHMARK_SPEC.md §4.2).
            "products": int(_products(sub_e)),
            "products_known": bool(s0 >= PRODUCTS_FROM),
            # a release runs one draw per product, so distinct draw ids count
            # them too - and unlike the multiset cap this reaches back to
            # September 2023. It over-counts above two (re-runs and waves: one
            # release ran 24 draws for 3 products), so only 1 and 2 are taken
            # as counts; above that it still says reliably that the release was
            # multi-product (§4.2).
            "draws": int(sub_e["draw_id"].nunique()) if "draw_id" in sub_e.columns else 0,
            "entrants_bought_before": len(entr & prior_buyers), "entrants_entered_before": len(entr & prior_entrants),
            "buyers_bought_before": len(buyers & prior_buyers), "buyers_first_time": len(buyers - prior_buyers),
            "artist_previous_releases": len(prev),
            "entrants_from_artist_previous": len(entr & prev_people), "buyers_from_artist_previous": len(buyers & prev_people),
        })
    out = pd.DataFrame(rows)
    for num, den, name in [("entrants_bought_before", "entrants", "share_entrants_returning"),
                           ("buyers_bought_before", "buyers", "share_buyers_returning"),
                           ("entrants_from_artist_previous", "entrants", "share_entrants_from_artist_previous")]:
        out[name] = (out[num] / out[den].replace(0, np.nan)).round(4)
    return out.sort_values("campaign_start", ascending=False)


def products_file(ev: pd.DataFrame) -> dict:
    """Per release: the draws (one per product) and the entry patterns behind
    the per-product sell-through (docs/DATA_MODEL.md #6.3). Counts only.

    A draw entry intent is one row per entrant per draw. Per (entrant, draw)
    the flags are folded with `any`, as the export folds them; per entrant the
    maximum quantity is the largest recorded, and an empty one is no cap.
    An entry is OPEN while eligible, not won and not bought; WON when won and
    not yet bought; SOLD when won and bought (the draw feed's own sale of that
    product). An entry bought without a win (a re-offer, or a private-room
    buyer's entry) leaves the in-hand pool, as the export's No_Conv does, but
    is not claimed as a sale of that product: the release's sold units come
    from the funnel, and what no product can be named for is carried at
    release level. Purchase rows that carry a draw id are summed per draw too
    (`purchaseUnits`), for the day the feed tags purchases with products.

    The patterns are the multiset of (open draws, unpaid wins, paid wins,
    pieces bought, max quantity, pre-order entries) with how many entrants
    share each: enough to run the allocation anywhere, and nothing that names
    anyone. `pre` is the open entries the person made as a pre-order, which
    convert at their own rate.

    Each draw also carries `conv`, its share of the rebuilt export's
    CONV_COLUMNS by day and channel (`draw_conversions`): the units its
    entrants bought once their claim was tried, and the entry units still
    waiting as pre-orders and as plain entries, so a line of work's paid ROI
    is priced on its own draws' conversions (docs/LINES_PLAN.md). `paidBy`
    is the paid-social part of `conv` by the campaign and ad set the entry
    clicked through from (draw_paid_campaigns), so each line's ad sets are
    credited with what their own clicks entered; a feed without the campaign
    utm leaves the key out.
    """
    conv = draw_conversions(ev[ev["event_name"] == "draw entry intent"], ev[ev["event_name"] == "purchase"],
                            as_of=ev["event_date"].max())
    conv = conv.assign(simple_release_name=conv["simple_release_name"].astype(str), channel=conv[CH].astype(str),
                       day=conv["event_date"].dt.date.astype(str)) if len(conv) else None
    # the paid-social share of `conv` by the campaign and ad set clicked
    # (draw_paid_campaigns); None on a feed without the campaign utm
    paid_by = draw_paid_campaigns(ev[ev["event_name"] == "draw entry intent"], ev[ev["event_name"] == "purchase"],
                                  as_of=ev["event_date"].max())
    if paid_by is not None:
        paid_by = paid_by.assign(simple_release_name=paid_by["simple_release_name"].astype(str),
                                 day=pd.to_datetime(paid_by["event_date"]).dt.date.astype(str))
    cols = ["simple_release_name", "aa_account_id", "draw_id", "event_date", "draw_entry_eligible", "winner",
            "draw_with_purchase", "pre_order", "draw_entry_multiset_preference_max_quantity", CH]
    de = ev[(ev["event_name"] == "draw entry intent") & ev["draw_id"].notna() & ev["aa_account_id"].notna()]
    de = de[[c for c in cols if c in de.columns]].copy()
    if CH not in de.columns:   # a feed without the channel: the daily series below carries none
        de[CH] = "Untracked"
    if "pre_order" not in de.columns:   # a feed from before the flag was carried
        de["pre_order"] = False
    de["draw_id"] = de["draw_id"].astype(str).str.strip()
    de = de[(de["draw_id"] != "") & (de["draw_id"].str.lower() != "nan")]
    if "draw_entry_multiset_preference_max_quantity" not in de.columns:
        de["draw_entry_multiset_preference_max_quantity"] = np.nan
    if "pre_order" not in de.columns:   # a feed from before the flag was carried
        de["pre_order"] = False
    de["mq"] = pd.to_numeric(de["draw_entry_multiset_preference_max_quantity"], errors="coerce")
    de["simple_release_name"] = de["simple_release_name"].astype(str)
    # the channel of the entry's first row: where the entrant came from the day
    # they entered, the way the export dates and attributes an entry
    de = de.sort_values(["simple_release_name", "aa_account_id", "draw_id", "event_date"], kind="stable")
    de["channel"] = de[CH].astype(str)
    per_entry = (de.groupby(["simple_release_name", "aa_account_id", "draw_id"], observed=True)
                   .agg(eligible=("draw_entry_eligible", "any"), winner=("winner", "any"),
                        bought=("draw_with_purchase", "any"), pre=("pre_order", "any"),
                        first=("event_date", "min"), last=("event_date", "max"),
                        channel=("channel", "first"))
                   .reset_index())
    per_entrant_mq = de.groupby(["simple_release_name", "aa_account_id"], observed=True)["mq"].max()
    pu = ev[(ev["event_name"] == "purchase") & ev["draw_id"].notna()]
    tagged = pd.DataFrame(columns=["simple_release_name", "draw_id", "units"])
    if len(pu):
        pu = pu[["simple_release_name", "draw_id", "order_pieces"]].copy()
        pu["draw_id"] = pu["draw_id"].astype(str).str.strip()
        pu = pu[(pu["draw_id"] != "") & (pu["draw_id"].str.lower() != "nan")]
        pu["simple_release_name"] = pu["simple_release_name"].astype(str)
        tagged = pu.groupby(["simple_release_name", "draw_id"], observed=True)["order_pieces"].sum().rename("units").reset_index()
    out = {}
    for rel, sub in per_entry.groupby("simple_release_name", observed=True):
        E, W, B = sub["eligible"], sub["winner"], sub["bought"]
        sub = sub.assign(open=E & ~W & ~B, won_unpaid=W & ~B, sold=W & B)
        draws = []
        t = tagged[tagged["simple_release_name"] == rel].set_index("draw_id")["units"] if len(tagged) else pd.Series(dtype=float)
        cv = conv[conv["simple_release_name"] == rel] if conv is not None else None
        pb = paid_by[paid_by["simple_release_name"] == rel] if paid_by is not None else None
        for did, d in sub.groupby("draw_id", observed=True):
            # the draw's eligible entries by the day they were made and the
            # channel they came from, with the ones still open among them: a
            # release that sells two lines of work on one page reads each
            # line's entries off its own draws (docs/LINES_PLAN.md), one unit
            # per entry on the draw, dated and attributed as the export does
            el = d[d["eligible"]]
            daily = (el.assign(day=el["first"].dt.date.astype(str))
                       .groupby(["day", "channel"], observed=True)
                       .agg(eligible=("eligible", "size"), open=("open", "sum")).reset_index()
                       .sort_values(["day", "channel"]))
            # the draw's conversions by the day and channel of each eligible
            # row, as the rebuilt export lands them, so the lines sum to the release
            dc = cv[cv["draw_id"] == str(did)].sort_values(["day", "channel"]) if cv is not None else None
            draws.append({
                "id": str(did), "first": d["first"].min().date().isoformat(), "last": d["last"].max().date().isoformat(),
                "entrants": int(len(d)), "eligible": int(d["eligible"].sum()), "winners": int(d["winner"].sum()),
                "sold": int(d["sold"].sum()), "open": int(d["open"].sum()), "wonUnpaid": int(d["won_unpaid"].sum()),
                "purchaseUnits": float(t.get(str(did), 0.0)) if len(t) else 0.0,
                "daily": [[r.day, str(r.channel), int(r.eligible), int(r.open)] for r in daily.itertuples(index=False)],
                "conv": ([[r.day, r.channel, round(float(r.Conv_Units_Claimed), 4), round(float(r.Conv_Units_Pending_Preorder), 4),
                           round(float(r.Conv_Units_Pending_Draw), 4)] for r in dc.itertuples(index=False)]
                         if dc is not None else []),
                # the paid-social rows of `conv` by the campaign and ad set
                # clicked: [day, label, entry rows, claimed, pending
                # pre-order, pending draw]; left out on a feed without the utm
                **({"paidBy": [[r.day, r.label, int(r.rows), round(float(r.Conv_Units_Claimed), 4),
                                round(float(r.Conv_Units_Pending_Preorder), 4), round(float(r.Conv_Units_Pending_Draw), 4)]
                               for r in pb[pb["draw_id"] == str(did)].sort_values(["day", "label"]).itertuples(index=False)]}
                   if pb is not None else {}),
            })
        draws.sort(key=lambda d: (d["first"], d["id"]))
        patterns: dict[tuple, int] = {}
        for acct, e in sub.groupby("aa_account_id", observed=True):
            open_ = tuple(sorted(e.loc[e["open"], "draw_id"]))
            won = tuple(sorted(e.loc[e["won_unpaid"], "draw_id"]))
            sold = tuple(sorted(e.loc[e["sold"], "draw_id"]))
            if not (open_ or won or sold):
                continue
            # the open entries this person made as a pre-order: their card is
            # already authorised, so they convert at their own rate (docs #6.3)
            pre = tuple(sorted(e.loc[e["open"] & e["pre"], "draw_id"]))
            bought = int(e["bought"].sum())
            mq = per_entrant_mq.get((rel, acct), np.nan)
            key = (open_, won, sold, bought, None if pd.isna(mq) else int(mq), pre)
            patterns[key] = patterns.get(key, 0) + 1
        out[rel] = {
            "draws": draws,
            "entrants": int(sub["aa_account_id"].nunique()),
            "eligible": int(sub.loc[sub["eligible"], "aa_account_id"].nunique()),
            "allocated": bool(sub["winner"].any()),
            "patterns": [{"open": list(k[0]), "won": list(k[1]), "sold": list(k[2]), "bought": k[3], "max": k[4],
                          "pre": list(k[5]), "n": n}
                         for k, n in sorted(patterns.items(), key=lambda kv: (-kv[1], str(kv[0])))],
        }
    return out


def rss(label: str) -> None:
    """AGG_PROFILE=1 prints the peak resident set after each stage (MB)."""
    if os.environ.get("AGG_PROFILE"):
        import resource
        print(f"  [memory] {label}: peak {resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024:.0f} MB", file=sys.stderr)


def main() -> int:
    missing = [p.name for p in (BROWSING, EVENTS) if not p.exists()]
    if missing:
        print(f"aggregate_events: nothing to do - missing {', '.join(missing)} (run node server/bigquery.js --write)")
        return 0
    browsing = pd.read_csv(BROWSING, dtype={c: "category" for c in [CH, "simple_release_name", "campaign_stage"]}, low_memory=False)
    browsing["event_date"] = pd.to_datetime(browsing["event_date"], format="%d/%m/%Y")
    rss("browsing loaded")
    ev = load_events()
    rss("events loaded")
    rebuilt, new = rebuild_with_new(browsing, ev)
    del browsing
    rss("rebuilt")
    as_of = rebuilt["event_date"].max()
    windows = infer_windows(rebuilt, as_of)
    rebuilt = fill_clock(rebuilt, windows)
    n_up, n_inf = int((windows["source"] == "upstream").sum()), int(windows["source"].isin(["inferred", "mixed"]).sum())
    print(check_rules(windows, rebuilt, as_of))
    WINDOWS.parent.mkdir(parents=True, exist_ok=True)
    tmp = WINDOWS.with_suffix(".tmp"); windows.to_csv(tmp, index=False); tmp.replace(WINDOWS)
    rss("clock filled")
    tmp = REBUILT.with_suffix(".tmp"); rebuilt.to_csv(tmp, index=False, date_format="%d/%m/%Y"); tmp.replace(REBUILT)
    note = f"rebuilt {len(rebuilt)} channel-day rows -> {REBUILT.name} (campaign clock: {n_up} releases upstream, {n_inf} inferred)"
    # the new accounts' part rides beside it, from the same run; a feed that
    # does not say which accounts are new leaves none, so the build never
    # pairs this run's rows with an earlier run's accounts
    if new is not None:
        tmp = NEW_PARTS.with_suffix(".tmp"); new.to_csv(tmp, index=False, date_format="%d/%m/%Y"); tmp.replace(NEW_PARTS)
        note += f"; new accounts' part on {len(new)} channel-days -> {NEW_PARTS.name}"
    elif NEW_PARTS.exists():
        NEW_PARTS.unlink()
    del new
    rss("written")
    b = grouped(rebuilt)
    del rebuilt
    rss("grouped")

    if EXPORT.exists():
        a = load_export_grouped()
        rss("export grouped")
        rec = reconcile(b, a)
        del a, b
        rss("reconciled")
        RECON.parent.mkdir(parents=True, exist_ok=True)
        RECON.write_text(json.dumps(rec, indent=1))
        print(f"reconciliation {rec['window'][0]}..{rec['window'][1]} ({rec['channel_days']} channel-days): {rec['verdict']}")
        for c, v in rec["columns"].items():
            mark = "  " if v["within_tolerance"] else "!!"
            print(f" {mark} {c:34s} export {v['export']:12,.0f}  rebuilt {v['rebuilt']:12,.0f}  {v['pct']*100:+7.2f}%  "
                  f"({v['channel_days_differing']} channel-days differ, max {v['max_abs_diff']:.0f})")
        note += f"; reconciliation: {rec['verdict']}"
    else:
        note += "; no export to reconcile against"

    ppl = people_file(ev)
    PEOPLE.parent.mkdir(parents=True, exist_ok=True)
    tmp = PEOPLE.with_suffix(".tmp"); ppl.to_csv(tmp, index=False); tmp.replace(PEOPLE)
    prods = products_file(ev)
    tmp = PRODUCTS.with_suffix(".tmp"); tmp.write_text(json.dumps(prods, separators=(",", ":"))); tmp.replace(PRODUCTS)
    note += f"; products {len(prods)} releases -> {PRODUCTS.name}"
    src = os.environ.get("FUNNEL_SOURCE", "events")
    print(f"aggregate_events: {note}; people {len(ppl)} releases -> {PEOPLE.name}; build reads {'the export' if src == 'export' else 'the rebuilt file'} (FUNNEL_SOURCE={src})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
