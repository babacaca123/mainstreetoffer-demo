const RENTCAST_BASE = "https://api.rentcast.io/v1";
const RADIUS_STEPS = [2, 5, 10, 15];

// Distance in miles between two lat/lon points (haversine). AVM comparables
// include a distance field, but /properties records and /listings/sale
// results don't, so we compute it from the subject's coordinates.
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

async function rcFetch(path, params, headers) {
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

  const headers = { "X-Api-Key": apiKey, Accept: "application/json" };

  try {
    // AVM first: everything downstream needs the subject's bed/bath/coords.
    // squareFootage is always sent so the user's value overrides RentCast's
    // public-record lookup for the subject property.
    const avmParams = new URLSearchParams({
      address: address.trim(),
      compCount: "5",
      squareFootage,
    });
    if (bedrooms) avmParams.set("bedrooms", bedrooms);
    if (bathrooms) avmParams.set("bathrooms", bathrooms);
    const avm = await rcFetch("/avm/value", avmParams, headers);

    const subject = avm?.subjectProperty || {};
    const subjectBeds = bedrooms ? Number(bedrooms) : subject.bedrooms ?? null;
    const subjectBaths = bathrooms ? Number(bathrooms) : subject.bathrooms ?? null;
    const subjectLat = subject.latitude ?? avm?.latitude ?? null;
    const subjectLon = subject.longitude ?? avm?.longitude ?? null;

    const setBedBathRange = (params) => {
      if (subjectBeds != null && !isNaN(subjectBeds)) {
        params.set("bedrooms", `${subjectBeds - 1}:${subjectBeds + 1}`);
      }
      if (subjectBaths != null && !isNaN(subjectBaths)) {
        params.set("bathrooms", `${subjectBaths - 1}:${subjectBaths + 1}`);
      }
    };

    // --- Sold comps, attempt 1: AVM comparables + bed/bath/sqft filter ---
    const filter = { total: 0, droppedMissing: 0, droppedBedBath: 0 };
    const rawComps = avm?.comparables || [];
    filter.total = rawComps.length;
    const avmComps = rawComps.filter((c) => {
      if (c.bedrooms == null || c.bathrooms == null || c.squareFootage == null) {
        filter.droppedMissing++;
        return false;
      }
      if (
        (subjectBeds != null && Math.abs(c.bedrooms - subjectBeds) > 1) ||
        (subjectBaths != null && Math.abs(c.bathrooms - subjectBaths) > 1)
      ) {
        filter.droppedBedBath++;
        return false;
      }
      return true;
    });

    const sold = {
      comps: avmComps,
      source: "avm",
      radius: null,
      filter,
      avmValidCount: avmComps.length,
    };

    // /properties has no "subject" — squareFootage there filters the returned
    // comps, and an exact value matches almost nothing (and takes ~10s per
    // call). Size-match comps with a ±25% band instead; the subject's own
    // sqft in the math always comes from the user's entry, not public records.
    const sqftNum = Number(squareFootage);
    const sqftBand = `${Math.round(sqftNum * 0.75)}:${Math.round(sqftNum * 1.25)}`;

    // --- Sold comps, attempt 2: /properties fallback with radius step-up ---
    const findSoldFallback = async () => {
      let best = [];
      let bestRadius = null;
      for (const radius of RADIUS_STEPS) {
        const p = new URLSearchParams({
          address: address.trim(),
          propertyType,
          saleDateRange: "365",
          limit: "25",
          radius: String(radius),
          squareFootage: sqftBand,
        });
        setBedBathRange(p);
        const records = await rcFetch("/properties", p, headers);
        const valid = (Array.isArray(records) ? records : [])
          .filter(
            (r) =>
              r.bedrooms != null &&
              r.bathrooms != null &&
              r.squareFootage != null &&
              r.lastSalePrice > 0 &&
              r.formattedAddress !== subject.formattedAddress
          )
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
          .sort(byDistance)
          .slice(0, 5);
        if (valid.length > best.length) {
          best = valid;
          bestRadius = radius;
        }
        if (best.length >= 5) break;
      }
      return { best, bestRadius };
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
        const results = await rcFetch("/listings/sale", p, headers);
        const valid = (Array.isArray(results) ? results : [])
          .filter((l) => l.price > 0 && l.squareFootage > 0)
          .map((l) => ({
            ...l,
            distance:
              l.distance ??
              milesBetween(subjectLat, subjectLon, l.latitude, l.longitude),
          }))
          .sort(byDistance)
          .slice(0, 5);
        if (valid.length > best.length) {
          best = valid;
          bestRadius = radius;
        }
        if (best.length >= 5) break;
      }
      return { best, bestRadius };
    };

    // The two searches are independent — run them concurrently so a slow
    // radius step-up in one doesn't stack onto the other.
    const [soldFallback, listings] = await Promise.all([
      avmComps.length < 5 ? findSoldFallback() : Promise.resolve(null),
      findActiveListings(),
    ]);

    // Only replace the AVM comps if the fallback actually did better.
    if (soldFallback && soldFallback.best.length > avmComps.length) {
      sold.comps = soldFallback.best;
      sold.source = "properties";
      sold.radius = soldFallback.bestRadius;
    }

    const listingsBest = listings.best;
    const listingsRadius = listings.bestRadius;

    return Response.json({
      avm,
      sold,
      listings: { results: listingsBest, radius: listingsRadius },
    });
  } catch (err) {
    const isRentcast = err.message.startsWith("RentCast");
    return Response.json(
      { error: isRentcast ? err.message : `Lookup failed: ${err.message}` },
      { status: isRentcast ? 502 : 500 }
    );
  }
}
