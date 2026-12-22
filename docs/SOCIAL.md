# The Instagram page

A page of the dashboard (`?view=social`, "Instagram" in the sidebar) for @avant.arte's organic
performance: the 2027 Q1 OKRs (objective 06, "adopt a performance mindset to reignite IG audience
growth"), the strategy deck's quarter-by-quarter charts, an explorer to set metrics side by side,
content categories compared, campaigns, competitors, and the posts still waiting for a label.
Brought over from a stand-alone mockup on 22 December 2026; the numbers reproduce the team's.

There is no API access yet, so it runs on manual exports. APIs can later write the same three
stores and nothing downstream changes.

## The weekly routine

Every Monday, download three files and give them to Claude (or drop them in `sources/social/`
and run `python3 etl/social.py`, then commit `data/social/`):

| Export | Where | Range |
|---|---|---|
| Emplifi content feed (xlsx) | Emplifi content feed, @avant.arte | Last 4 weeks |
| Meta Business Suite **Instagram** content export (csv) | Business Suite > Insights > Content > Instagram (not Facebook) | Last 4 weeks |
| Emplifi Profiles summary (xlsx) | Emplifi > Social profiles > Instagram > Profiles summary, the 17 accounts | Last 7 days |

File names do not matter: the script tells the exports apart by their columns, and refuses the
Facebook Page export (it has no follows). Re-exporting four weeks matters because recent posts keep
gathering follows and engagements for about a week: a post already held is replaced by any export
that runs at least as late.

## Files

- `etl/social.py`: reads the exports, merges them into the stores, writes `social.json`.
- `data/social/emplifi.csv`, `instagram.csv`, `competitors.csv`: the stores, one row per post
  (or per profile and window), committed so a weekly export only needs four weeks.
  Backfilled from Emplifi 2021-2026 and Instagram 2024-2026.
- `data/social/social.json`: what the page reads, served at `/api/social`.
- `web/src/Social.jsx`: the page. The quarter's targets are one line at its top (`TARGETS`).

## How the data joins and counts

- Emplifi's `Content ID` is Instagram's `Post ID`.
- Category from Emplifi's label groups: `Non-Transactional` is NT, else `Artist Acquisition`,
  else `Campaign`, else unlabelled (counted in no category, listed on the page).
- Campaign code: a label ending like `_26` or `-1502` (the same codes the launch pages use).
- Series: any other NT label that is not a standard one; each new acquisition-led carousel
  series needs its own Emplifi label.
- Engagements and reach are Emplifi's; follows are Instagram's; views are Instagram's, or
  Emplifi's impressions where a post is not in Instagram's export. Instagram's export has follows
  from about Q1 2025.
- Account follower growth is Emplifi's follower count at each post, the last reading per week;
  by year it is reported raw (2026 does not add back the May bot clean-up).

## OKRs

| OKR | Measure | Target |
|---|---|---|
| Organic follows from NT content +20% | Follows on NT feed posts published in the quarter | 41.4k a quarter |
| Median NT engagements +20% | Median engagements per NT feed post in the quarter | 20.2k |
| NT publishing volume +25% | NT feed posts per week | 9 a week |
| Test 3+ acquisition-led carousel series | Series with 3+ posts at a median of 1,000+ follows | 3+ tested, 1+ hitting |

## Decisions so far (22 December 2026)

- Every post counts as soon as it is out, with no 7-day wait: posts still gathering engagement are
  caught up by the next weekly upload.
- The charts over time (follows, follows per 1,000 reached, median engagements and reach, net
  follower growth) share one switch: monthly, quarterly or yearly.
- Mockup for review: https://claude.ai/artifact/V6tJgX4JLeSsFpbeJcmvUV (private until shared).
  Not live yet; picked up in the new year.

## Open questions

- Posts-per-week baseline: the aim today is 1 NT post a day (7 a week), but the exports show about
  6.0-6.4 a week (0.87 a day) every quarter. Check in January whether NT posts go out unlabelled or
  under another label. The posts-per-week card shows posts a day beside the target.
- Add @avantarteinsiders and X to the Emplifi export for campaign totals.
- Set the Q1 2027 targets (`TARGETS` at the top of `web/src/Social.jsx`).

## Next builds

- An upload box on the page for the weekly files (needs the persistent disk).
- Campaigns joined to sales (the launch pages already have revenue by channel on the same codes)
  and Instagram-attributed revenue by year.
- Competitor trend once weekly profile exports accumulate.
- A fortnightly NT report posted to Slack.
