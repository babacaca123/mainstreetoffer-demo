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
    return { ok: false, reason: "unavailable", detail: err.message };
  }
  if (!res.ok) {
    return { ok: false, reason: "unavailable", detail: `HTTP ${res.status}` };
  }

  // The Census occasionally answers with an HTML error page.
  let data;
  try {
    data = await res.json();
  } catch {
    return { ok: false, reason: "unavailable", detail: "non-JSON response" };
  }

  const matches = data?.result?.addressMatches;
  if (!Array.isArray(matches) || matches.length === 0) {
    return { ok: false, reason: "no_match" };
  }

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
