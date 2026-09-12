Main Street Offer — ARV Lookup Tool

A standalone ARV (After-Repair Value) estimation tool built to slot into Main Street Offer's existing internal deal-analysis chain. Automates a manual comp-pulling process that currently takes an employee ~10 minutes per property, plus ~30 minutes of owner review.

Live demo: deployed via Vercel (see repo) Repo: github.com/babacaca123/mainstreetoffer-demo

What this fits into

Main Street Offer already runs a 2-step internal tool:

/rehab  (sqft + rehab tier + add-ons → rehab budget)
   ↓  ?rehab=X
/mao    (rehab + ARV → max offer, profit, annualized CoC, cash-in-deal)

The missing piece was ARV — currently sourced by an employee manually pulling ~5 sold + 5 active comps by eye across Zillow, Redfin, etc.

This tool adds a third step:

/rehab  →  /arv  →  /mao
        ?rehab=X  ?rehab=X&arv=Y

/arv takes an address, looks up real comps, and hands a defensible ARV number forward into the existing MAO calculator — same URL-param pattern already in use, so the handoff is a drop-in.

How it works

Input: address + square footage (required) + optional bedrooms/bathrooms/property type.

Sold comps — pulled from RentCast's /v1/properties (public records):

Filtered to matching property type, ±1 bed, ±1 bath
Square footage banded to ±12% of subject, widening to ±20% only if fewer than 3 comps survive at the tighter band (a comp-count floor, so sparse markets don't silently collapse to a 1-comp "average")
Sold in the last 365 days
Radius search starts at 2 miles and steps up (2 → 5 → 10 → 15 mi) until 5 valid comps are found
Distance from subject calculated via Haversine formula (RentCast doesn't return this for /properties results)
Shows real, verified lastSaleDate / lastSalePrice for every comp

Active listings — pulled from RentCast's /v1/listings/sale, same property type / bed / bath / radius logic, status filtered to Active. Shown as market context alongside the sold comps.

ARV calculation ("Show the math"):

Median $/sqft across all surviving comps (sold + active) × subject square footage
Median chosen over average specifically because small comp pools (5–10 properties) are easily skewed by one outlier — a single land parcel or distressed sale can drag an average noticeably, while median barely notices it's there
The full calculation is shown, not just the final number, so it can be sanity-checked by eye

What got removed, and why: RentCast's own AVM (/v1/avm/value) was tried first and then dropped entirely. It couldn't hard-filter comps by bed/bath (only used them as a ranking hint), its comparables had no verified sale date/price — only listing-lifecycle fields — and across every test address in this client's market it returned implausible estimates (in two cases, lower than every real comp on the list), traced back to vacant land parcels mislabeled as "Single Family" in the underlying county data. Its price field is no longer displayed or calculated anywhere in the tool. Comp-Based ARV is the only ARV figure shown, and it's what flows into the /mao link.

Known limitations
No comp photos. RentCast doesn't provide listing images. Falls back to a "view on Realtor.com" link per comp instead. Would need MLS/IDX access to change this.
No "was this comp previously renovated" flag. Not a trackable data point anywhere. Prior sale price/date is shown per comp instead, so a large price jump between sales is at least a visible signal.
Distance is straight-line, not driving distance (Haversine, not a routing API).
Sparse/rural markets may still return fewer than 5 comps even after the full radius ladder + band widening — the tool shows however many valid comps it found rather than padding with bad data.
