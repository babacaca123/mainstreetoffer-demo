// US Census Geocoder — free, no API key, no rate limit worth worrying about.
//
// We run every address through this BEFORE touching RentCast. Two reasons:
//   1. RentCast resolves ambiguous input fuzzily and can silently return a
//      *different* street ("967 Ridley Rd" -> "967 Bradley Rd"). Normalising
//      first means we send it an address it can only resolve one way.
//   2. It gives us coordinates, so the radius searches can be done by
//      lat/lon instead of by address string — no second geocoding pass, no
//      second chance to drift.
//
// A bad address is caught here and reported to the user in plain language
// instead of surfacing as a raw RentCast 400.

const CENSUS_URL =
  "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress";
const GEOCODE_TIMEOUT_MS = 10000;

// Tokens that should stay upper-case when title-casing a matched address.
const KEEP_UPPER = new Set([
  "N", "S", "E", "W", "NE", "NW", "SE", "SW", "US", "SR", "PO",
]);

// The Census returns addresses in all caps ("967 RIDLEY RD, PALMETTO, GA,
// 30268"). Title-case the street and city, leave the state and ZIP alone.
export function titleCaseAddress(matched) {
  if (!matched) return matched;
  const parts = matched.split(",").map((p) => p.trim());
  return parts
    .map((part, i) => {
      // Last part is the ZIP, second-to-last the state abbreviation.
      if (parts.length >= 3 && i >= parts.length - 2) return part.toUpperCase();
      return part
        .split(/\s+/)
        .map((w) =>
          KEEP_UPPER.has(w.toUpperCase())
            ? w.toUpperCase()
            : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()
        )
        .join(" ");
    })
    .join(", ");
}

// One Census request, shared by the single-address resolver and the
// typeahead. Returns the raw addressMatches array, or null if the service
// couldn't be reached or didn't answer with JSON.
async function censusMatches(address) {
  const params = new URLSearchParams({
    address: address.trim(),
    benchmark: "Public_AR_Current",
    format: "json",
  });

  let res;
  try {
    res = await fetch(`${CENSUS_URL}?${params}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(GEOCODE_TIMEOUT_MS),
    });
  } catch (err) {
    return { error: err.message };
  }
  if (!res.ok) return { error: `HTTP ${res.status}` };

  // The Census occasionally answers with an HTML error page.
  let data;
  try {
    data = await res.json();
  } catch {
    return { error: "non-JSON response" };
  }

  const matches = data?.result?.addressMatches;
  return { matches: Array.isArray(matches) ? matches : [] };
}

/**
 * Address suggestions for the typeahead, straight from the Census.
 *
 * These are the highest-value suggestions we can offer because they are the
 * same source the submitted address is validated against — picking one
 * guarantees the lookup won't then be rejected as unresolvable.
 *
 * Never throws: an unreachable Census yields an empty list and the caller
 * falls back to whatever other source it has.
 */
export async function suggestAddresses(query, limit = 5) {
  if (!query || query.trim().length < 4) return [];

  const { matches } = await censusMatches(query);
  if (!matches) return [];

  const seen = new Set();
  const out = [];
  for (const m of matches) {
    const label = titleCaseAddress(m?.matchedAddress);
    if (!label || seen.has(label)) continue;
    seen.add(label);
    out.push({
      label,
      source: "census",
      latitude: Number(m?.coordinates?.y),
      longitude: Number(m?.coordinates?.x),
    });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Geocode a one-line US address.
 *
 * Resolves to one of:
 *   { ok: true,  matchedAddress, latitude, longitude }
 *   { ok: false, reason: "empty" | "no_match" }        -> user's fault, block
 *   { ok: false, reason: "unavailable", detail }       -> our/Census fault,
 *                                                         caller should carry
 *                                                         on with raw input
 */
export async function geocodeAddress(address) {
  if (!address || !address.trim()) return { ok: false, reason: "empty" };

  const { matches, error } = await censusMatches(address);
  if (error) return { ok: false, reason: "unavailable", detail: error };
  if (matches.length === 0) return { ok: false, reason: "no_match" };

  const top = matches[0];
  const lat = Number(top?.coordinates?.y);
  const lon = Number(top?.coordinates?.x);
  if (!isFinite(lat) || !isFinite(lon)) {
    return { ok: false, reason: "no_match" };
  }

  return {
    ok: true,
    matchedAddress: titleCaseAddress(top.matchedAddress),
    latitude: lat,
    longitude: lon,
    // More than one match means the input was ambiguous; we take the top hit
    // but the UI can tell the user what we picked.
    ambiguous: matches.length > 1,
  };
}
