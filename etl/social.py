#!/usr/bin/env python3
"""The Instagram page's data, from the weekly manual exports (docs/SOCIAL.md).

Three exports feed it, each dropped into sources/social/ (or named on the
command line) under any file name; the script tells them apart by their columns:

  1. Emplifi content feed (xlsx, sheet "Content"): every post and story, its
     labels (campaign code, NT, format, series), reach, impressions,
     engagements, saves, and the account's follower count at the time.
  2. Meta Business Suite Instagram content export (csv with "Account username"
     and "Follows"): follows per feed post, views, reach, likes, shares, saves.
     The Facebook Page export ("Page ID", no follows) is refused with a note.
  3. Emplifi Profiles summary (xlsx, sheet "Instagram profiles overview"):
     followers and follower growth for us and the competitors over one window.

Every file is merged into three slim stores under data/social/ (committed, so
a weekly export only needs to cover the last four weeks): a post already held
is overwritten only by a file whose exports run at least as late, because
recent posts keep gathering follows and engagements for about a week. Then
data/social/social.json is rebuilt from the stores: posts, account followers
by week, net growth by year, campaigns and competitors.

  python3 etl/social.py                 # every file in sources/social/
  python3 etl/social.py a.xlsx b.csv    # just these files
  python3 etl/social.py --rebuild       # no new files, rebuild social.json
"""
import csv
import collections
import datetime as dt
import json
import pathlib
import re
import sys

import openpyxl

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "sources" / "social"
OUT = ROOT / "data" / "social"
EMP_STORE, IG_STORE, COMP_STORE = OUT / "emplifi.csv", OUT / "instagram.csv", OUT / "competitors.csv"

EMP_COLS = ["Content ID", "Date", "Profile name", "Profile followers", "Platform", "Content type", "Media type",
            "Labels", "Label groups", "View on platform", "Total impressions", "Total reach", "Engagements",
            "Total likes", "Total comments", "Total shares", "Saves", "Media views", "Content"]
IG_COLS = ["Post ID", "Account username", "Publish time", "Permalink", "Post type",
           "Views", "Reach", "Likes", "Shares", "Follows", "Comments", "Saves"]
COMP_COLS = ["Profile", "Window start", "Window end", "Total followers", "Follower growth", "Relative follower growth"]

CODE_RE = re.compile(r"(_|-)\w*\d{2,4}$")   # a campaign code: Pejac_LE_26, MarinaAbr-1502
STANDARD = {"Edition", "Inspiration", "Reel", "Original Content Reel (NT Only)", "Original Content Carousel",
            "Artist Acquisition", "Q4 NT Avg Interactions OKR", "buy now", "learn more", "watch/read", "discover",
            "available now", "register interest", "default cta", "other cta", "Make-Ready"}
ACCOUNT = "Avant Arte"


# ------------------------------------------------------------------ reading the exports

def kind_of(path):
    """'emplifi', 'instagram', 'competitors', or a reason the file is refused"""
    if path.suffix.lower() == ".xlsx":
        wb = openpyxl.load_workbook(path, read_only=True)
        if "Instagram profiles overview" in wb.sheetnames:
            return "competitors"
        head = next(wb.worksheets[0].iter_rows(values_only=True), ())
        return "emplifi" if "Content ID" in head and "Label groups" in head else "not an Emplifi feed or profiles export"
    if path.suffix.lower() == ".csv":
        head = next(csv.reader(open(path, encoding="utf-8-sig")), [])
        if "Account username" in head and "Follows" in head:
            return "instagram"
        if "Page ID" in head:
            return "the Facebook Page export: export Instagram content from Business Suite instead"
        return "not a Business Suite Instagram content export"
    return "not an xlsx or csv file"


def cell(v):
    if v is None:
        return ""
    if isinstance(v, dt.datetime):
        return v.strftime("%Y-%m-%d %H:%M:%S")
    return str(v)


def read_emplifi(path):
    ws = openpyxl.load_workbook(path, read_only=True).worksheets[0]
    it = ws.iter_rows(values_only=True)
    h = next(it)
    rows = []
    for r in it:
        d = dict(zip(h, r))
        if not d.get("Content ID") or not d.get("Date"):
            continue
        row = {k: cell(d.get(k)) for k in EMP_COLS}
        row["Content"] = row["Content"][:160]
        rows.append(row)
    return rows


def read_instagram(path):
    rows = []
    for d in csv.DictReader(open(path, encoding="utf-8-sig")):
        if not d.get("Post ID"):
            continue
        t = dt.datetime.strptime(d["Publish time"], "%m/%d/%Y %H:%M")
        row = {k: (d.get(k) or "") for k in IG_COLS}
        row["Publish time"] = t.strftime("%Y-%m-%d %H:%M:%S")
        rows.append(row)
    return rows


def read_competitors(path):
    ws = openpyxl.load_workbook(path, read_only=True)["Instagram profiles overview"]
    rows = list(ws.iter_rows(values_only=True))
    win = next(r[1] for r in rows if r[0] == "Date range")
    a, b = [dt.datetime.strptime(s.strip(), "%b %d, %Y").date().isoformat() for s in re.split(r"\s[-–]\s", win)]
    hi = next(n for n, r in enumerate(rows) if r[0] == "Profile")
    out = []
    for r in rows[hi + 1:]:
        if not r[0] or str(r[0]).startswith("Summary"):
            continue
        out.append({"Profile": r[0], "Window start": a, "Window end": b, "Total followers": cell(r[1]),
                    "Follower growth": cell(r[2]), "Relative follower growth": cell(r[3])})
    return out


# ------------------------------------------------------------------ the stores

def load(path, cols):
    if not path.exists():
        return []
    return list(csv.DictReader(open(path, encoding="utf-8")))


def save(path, cols, rows):
    OUT.mkdir(parents=True, exist_ok=True)
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=cols + ["Export through"])
        w.writeheader()
        w.writerows(rows)


def merge(store, cols, key, date_col, fresh):
    """fresh rows (one file) into the store: a row is replaced only by a file
    that runs at least as late as the one it came from"""
    held = {r[key]: r for r in load(store, cols)}
    through = max(r[date_col] for r in fresh)[:10]
    added = replaced = kept = 0
    for r in fresh:
        old = held.get(r[key])
        if old and old.get("Export through", "") > through:
            kept += 1
            continue
        added += old is None
        replaced += old is not None
        held[r[key]] = {**r, "Export through": through}
    rows = sorted(held.values(), key=lambda r: r[date_col])
    save(store, cols, rows)
    return f"{added} new, {replaced} updated" + (f", {kept} kept from a later export" if kept else "") + f" (through {through})"


def merge_competitors(fresh):
    held = {(r["Profile"], r["Window end"], r["Window start"]): r for r in load(COMP_STORE, COMP_COLS)}
    for r in fresh:
        held[(r["Profile"], r["Window end"], r["Window start"])] = {**r, "Export through": r["Window end"]}
    rows = sorted(held.values(), key=lambda r: (r["Window end"], r["Profile"]))
    save(COMP_STORE, COMP_COLS, rows)
    return f"{len(fresh)} profiles, {fresh[0]['Window start']} to {fresh[0]['Window end']}"


# ------------------------------------------------------------------ the page's data

def num(x):
    try:
        return int(float(x))
    except (TypeError, ValueError):
        return None


def monday(d):
    return (d - dt.timedelta(days=d.weekday())).isoformat()


def category(groups):
    if "Non-Transactional" in groups:
        return "NT"
    if "Artist Acquisition" in groups:
        return "Artist acquisition"
    if "Campaign" in groups:
        return "Campaign"
    return "Unlabelled"


def build():
    E = [r for r in load(EMP_STORE, EMP_COLS) if r["Profile name"] == ACCOUNT and r["Platform"] == "instagram"]
    I = {r["Post ID"]: r for r in load(IG_STORE, IG_COLS)}
    when = lambda r: dt.datetime.strptime(r["Date"], "%Y-%m-%d %H:%M:%S")
    emp_end = max(when(r) for r in E).date()
    ig_end = max(r["Publish time"] for r in I.values())[:10] if I else None
    as_of = max(emp_end.isoformat(), ig_end or "")

    posts = []
    for e in E:
        if e["Content type"] == "story":
            continue
        d = when(e).date()
        if d.year < 2024:
            continue
        i = I.get(e["Content ID"])
        labels = [l for l in e["Labels"].split(";") if l]
        cat = category(e["Label groups"])
        series = [l for l in labels if l not in STANDARD and not CODE_RE.search(l) and cat == "NT"]
        g = lambda col, ecol: num(i[col]) if i and i.get(col) not in (None, "") else num(e.get(ecol))
        posts.append(dict(
            id=e["Content ID"], date=d.isoformat(), week=monday(d), month=d.strftime("%Y-%m"),
            qkey=f"{d.year}-{(d.month - 1) // 3 + 1}", category=cat,
            format={"carousel": "Carousel", "reel": "Reel", "photo": "Image"}.get(e["Media type"], e["Media type"].title()),
            collab=e["Content type"] == "collaboration",
            campaign=";".join(l for l in labels if CODE_RE.search(l)) or None,
            series=";".join(series) or None,
            views=g("Views", "Total impressions"), reach=num(e["Total reach"]) or g("Reach", "Total reach"),
            engagements=num(e["Engagements"]), shares=g("Shares", "Total shares"), saves=g("Saves", "Saves"),
            follows=num(i["Follows"]) if i and i.get("Follows") != "" else None,
            mature=(dt.date.fromisoformat(ig_end or emp_end.isoformat()) - d).days >= 7,
            url=e["View on platform"] or (i or {}).get("Permalink"), caption=e["Content"][:90]))
    posts.sort(key=lambda p: p["date"])

    # the account's followers: Emplifi's count at each post, the last reading per day and per week
    daily = {}
    for e in sorted(E, key=when):
        if num(e["Profile followers"]):
            daily[when(e).date()] = num(e["Profile followers"])
    weeks = {}
    for d, v in sorted(daily.items()):
        weeks[monday(d)] = v
    wk = sorted(weeks.items())
    followers = [dict(week=w, followers=v, growth=(v - wk[n - 1][1]) if n else None) for n, (w, v) in enumerate(wk)]
    years = collections.defaultdict(list)
    for d, v in sorted(daily.items()):
        years[d.year].append(v)
    yearly = [dict(year=y, growth=years[y][-1] - years[y - 1][-1], partial=y == emp_end.year,
                   through=max(d for d in daily if d.year == y).isoformat())
              for y in sorted(years) if y - 1 in years]

    # campaigns: every feed post and story carrying a campaign code
    camp = collections.defaultdict(lambda: dict(posts=0, stories=0, views=0, engagements=0, first=None, last=None))
    for e in E:
        for code in [l for l in e["Labels"].split(";") if CODE_RE.search(l)]:
            c, d = camp[code], when(e).date().isoformat()
            c["stories" if e["Content type"] == "story" else "posts"] += 1
            c["views"] += num(e["Total impressions"]) or num(e["Media views"]) or 0
            c["engagements"] += num(e["Engagements"]) or 0
            c["first"] = min(c["first"] or d, d)
            c["last"] = max(c["last"] or d, d)
    campaigns = sorted(({"campaign": k, **v} for k, v in camp.items()), key=lambda r: r["first"], reverse=True)

    # competitors: every window exported so far (one a week makes a trend)
    competitors = [dict(profile=r["Profile"], start=r["Window start"], end=r["Window end"], followers=num(r["Total followers"]),
                        growth=num(r["Follower growth"]),
                        growthPct=round(float(r["Relative follower growth"]) * 100, 3) if r["Relative follower growth"] else None)
                   for r in load(COMP_STORE, COMP_COLS)]

    unlabelled = [dict(date=p["date"], format=p["format"], url=p["url"], caption=p["caption"])
                  for p in posts if p["category"] == "Unlabelled" and p["date"] >= f"{emp_end.year - 1}-01-01"]
    out = dict(asOf=as_of, emplifiThrough=emp_end.isoformat(), instagramThrough=ig_end,
               competitorsThrough=max((c["end"] for c in competitors), default=None),
               posts=posts, followers=followers, yearly=yearly, campaigns=campaigns, competitors=competitors,
               unlabelled=unlabelled[-40:])
    (OUT / "social.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")))
    return out


def main(argv):
    files = [pathlib.Path(a) for a in argv if not a.startswith("--")]
    if not files and "--rebuild" not in argv:
        files = sorted(p for p in SRC.glob("*") if p.suffix.lower() in (".xlsx", ".csv")) if SRC.exists() else []
    readers = {"emplifi": (read_emplifi, EMP_STORE, EMP_COLS, "Content ID", "Date"),
               "instagram": (read_instagram, IG_STORE, IG_COLS, "Post ID", "Publish time")}
    # oldest exports first, so the latest reading of a post is the one kept
    for f in files:
        k = kind_of(f)
        if k == "competitors":
            print(f"{f.name}: competitors, {merge_competitors(read_competitors(f))}")
        elif k in readers:
            read, store, cols, key, date_col = readers[k]
            rows = read(f)
            print(f"{f.name}: {k}, " + (merge(store, cols, key, date_col, rows) if rows else "no rows"))
        else:
            print(f"{f.name}: skipped, {k}")
    out = build()
    by = collections.Counter(p["category"] for p in out["posts"])
    print(f"social.json: {len(out['posts'])} feed posts since 2024 ({dict(by)}), {len(out['campaigns'])} campaigns, "
          f"Emplifi to {out['emplifiThrough']}, Instagram to {out['instagramThrough']}, competitors to {out['competitorsThrough']}")


if __name__ == "__main__":
    main(sys.argv[1:])
