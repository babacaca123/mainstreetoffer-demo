const RENTCAST_BASE = "https://api.rentcast.io/v1";
const RADIUS_STEPS = [2, 5, 10, 15];
// Size bands, tightest first. Each widening only kicks in when the tighter
// band can't produce MIN_COMPS; null means no size filter at all, the last
// resort before giving up on a market.
const SQFT_BANDS = [0.12, 0.2, null];
const MIN_COMPS = 3;
const TARGET_COMPS = 5;

// Distance in miles between two lat/lon points (haversine). /properties and
// /listings/sale results don't carry a distance field, so we compute it from
// the subject's coordinates.
function milesBetween(lat1, lon1, lat2, lon2) {
  if ([lat1, lon1, lat2, lon2].some((v) => v == null || isNaN(v))) return null;
  const toRad = (d) => (d * Math.PI) / 180;
  const R = 3958.8;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function byDistance(a, b) {
  if (a.distance == null) return 1;
  if (b.distance == null) return -1;
  return a.distance - b.distance;
}

// No upstream call may hang the route indefinitely — without this a stalled
// RentCast connection leaves the client spinning forever.
const RC_TIMEOUT_MS = 15000;

async function rcFetch(path, params, headers, { softFail = false } = {}) {
  let res;
  try {
    res = await fetch(`${RENTCAST_BASE}${path}?${params}`, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(RC_TIMEOUT_MS),
    });
  } catch (err) {
    if (err.name === "TimeoutError" || err.name === "AbortError") {
      throw new Error(
        `RentCast ${path} request timed out after ${RC_TIMEOUT_MS / 1000}s.`
      );
    }
    throw err;
  }
  // "No records found" is a normal outcome for a sparse market, not an error.
  if (res.status === 404 && softFail) return null;
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`RentCast ${path} request failed (${res.status}): ${body}`);
  }
  return res.json();
}

export async function GET(request) {
  const apiKey = process.env.RENTCAST_API_KEY;
  if (!apiKey) {
    return Response.json(
      { error: "RENTCAST_API_KEY is not set on the server." },
      { status: 500 }
    );
  }

  const { searchParams } = new URL(request.url);
  const address = searchParams.get("address");
  if (!address || !address.trim()) {
    return Response.json({ error: "Address is required." }, { status: 400 });
  }

  const bedrooms = searchParams.get("bedrooms");
  const bathrooms = searchParams.get("bathrooms");
  const squareFootage = searchParams.get("squareFootage");
  const propertyType = searchParams.get("propertyType") || "Single Family";

  if (!squareFootage || !(Number(squareFootage) > 0)) {
    return Response.json(
      { error: "Square footage is required and must be greater than 0." },
      { status: 400 }
    );
  }

  const sqftNum = Number(squareFootage);
  const headers = { "X-Api-Key": apiKey, Accept: "application/json" };

  try {
    // Resolve the subject from public records first. We need its coordinates
    // to compute comp distances, and its bed/bath when the user left those
    // blank. Square footage is never taken from here — the user's entry wins.
    const subjRecords = await rcFetch(
      "/properties",
      new URLSearchParams({ address: address.trim() }),
      headers,
      { softFail: true }
    );
    const subject =
      (Array.isArray(subjRecords) ? subjRecords[0] : subjRecords) || null;

    const subjectBeds = bedrooms ? Number(bedrooms) : subject?.bedrooms ?? null;
    const subjectBaths = bathrooms
      ? Number(bathrooms)
      : subject?.bathrooms ?? null;
    const subjectLat = subject?.latitude ?? null;
    const subjectLon = subject?.longitude ?? null;

    const setBedBathRange = (params) => {
      if (subjectBeds != null && !isNaN(subjectBeds)) {
        params.set("bedrooms", `${subjectBeds - 1}:${subjectBeds + 1}`);
      }
      if (subjectBaths != null && !isNaN(subjectBaths)) {
        params.set("bathrooms", `${subjectBaths - 1}:${subjectBaths + 1}`);
      }
    };

    const isSubject = (r) =>
      (subject?.id != null && r.id === subject.id) ||
      (subject?.formattedAddress != null &&
        r.formattedAddress === subject.formattedAddress);

    // Apply the size band after fetching rather than as a query parameter:
    // the records come back whole, so trying a tighter band and then a wider
    // one costs no extra API calls. (Sending squareFootage to /properties
    // also filters comps rather than describing the subject, and an exact
    // value matches almost nothing.)
    const pickBand = (pool) => {
      for (const pct of SQFT_BANDS) {
        const tier =
          pct == null
            ? pool
            : pool.filter(
                (c) => Math.abs(c.squareFootage - sqftNum) <= sqftNum * pct
              );
        if (pct == null || tier.length >= MIN_COMPS) {
          return { comps: tier, band: pct, droppedSqft: pool.length - tier.length };
        }
      }
    };

    // --- Sold comps: /properties, verified sales in the last 365 days ---
    const findSoldComps = async () => {
      let best = null;
      for (const radius of RADIUS_STEPS) {
        const p = new URLSearchParams({
          address: address.trim(),
          propertyType,
          saleDateRange: "365",
          limit: "50",
          radius: String(radius),
        });
        setBedBathRange(p);
        const records =
          (await rcFetch("/properties", p, headers, { softFail: true })) || [];
        const list = Array.isArray(records) ? records : [records];

        let droppedIncomplete = 0;
        const pool = list
          .filter((r) => {
            if (isSubject(r)) return false;
            const complete =
              r.bedrooms != null &&
              r.bathrooms != null &&
              r.squareFootage > 0 &&
              r.lastSalePrice > 0;
            if (!complete) droppedIncomplete++;
            return complete;
          })
          .map((r) => ({
            id: r.id,
            formattedAddress: r.formattedAddress,
            price: r.lastSalePrice,
            saleDate: r.lastSaleDate,
            bedrooms: r.bedrooms,
            bathrooms: r.bathrooms,
            squareFootage: r.squareFootage,
            distance:
              r.distance ??
              milesBetween(subjectLat, subjectLon, r.latitude, r.longitude),
          }))
          .sort(byDistance);

        const picked = pickBand(pool);
        const comps = picked.comps.slice(0, TARGET_COMPS);

        if (!best || comps.length > best.comps.length) {
          best = {
            comps,
            radius,
            band: picked.band,
            filter: {
              fetched: list.length,
              droppedIncomplete,
              droppedSqft: picked.droppedSqft,
            },
          };
        }
        if (best.comps.length >= TARGET_COMPS) break;
      }
      return (
        best || {
          comps: [],
          radius: null,
          band: SQFT_BANDS[0],
          filter: { fetched: 0, droppedIncomplete: 0, droppedSqft: 0 },
        }
      );
    };

    // --- Active listings with the same radius step-up ---
    const findActiveListings = async () => {
      let best = [];
      let bestRadius = RADIUS_STEPS[0];
      for (const radius of RADIUS_STEPS) {
        const p = new URLSearchParams({
          address: address.trim(),
          radius: String(radius),
          status: "Active",
          limit: "5",
          propertyType,
        });
        setBedBathRange(p);
        const results =
          (await rcFetch("/listings/sale", p, headers, { softFail: true })) || [];
        const valid = (Array.isArray(results) ? results : [])
          .filter((l) => l.price > 0 && l.squareFootage > 0)
          .map((l) => ({
            ...l,
            distance:
              l.distance ??
              milesBetween(subjectLat, subjectLon, l.latitude, l.longitude),
          }))
          .sort(byDistance)
          .slice(0, TARGET_COMPS);
        if (valid.length > best.length) {
          best = valid;
          bestRadius = radius;
        }
        if (best.length >= TARGET_COMPS) break;
      }
      return { best, bestRadius };
    };

    // The two searches are independent — run them concurrently so a slow
    // radius step-up in one doesn't stack onto the other.
    const [sold, listings] = await Promise.all([
      findSoldComps(),
      findActiveListings(),
    ]);

    return Response.json({
      subject: subject
        ? {
            formattedAddress: subject.formattedAddress,
            propertyType: subject.propertyType,
            bedrooms: subject.bedrooms,
            bathrooms: subject.bathrooms,
          }
        : null,
      sold,
      listings: { results: listings.best, radius: listings.bestRadius },
    });
  } catch (err) {
    const isRentcast = err.message.startsWith("RentCast");
    return Response.json(
      { error: isRentcast ? err.message : `Lookup failed: ${err.message}` },
      { status: isRentcast ? 502 : 500 }
    );
  }
}
