// Shared RentCast access. Every call in the app goes through rcFetch, which
// is also the single place the Supabase cache is consulted — so a new caller
// (the manual comp lookup, say) gets caching without having to remember to
// ask for it.

import { cacheKeyFor, readCache, writeCache } from "./rentcastCache.mjs";

export const RENTCAST_BASE = "https://api.rentcast.io/v1";

// No upstream call may hang the route indefinitely — without this a stalled
// RentCast connection leaves the client spinning forever.
const RC_TIMEOUT_MS = 15000;

export function rcHeaders(apiKey) {
  return { "X-Api-Key": apiKey, Accept: "application/json" };
}

// Distance in miles between two lat/lon points (haversine). /properties and
// /listings/sale results don't carry a distance field, so we compute it from
// the subject's coordinates.
export function milesBetween(lat1, lon1, lat2, lon2) {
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

// Raw recorded sale events for a property, newest first. RentCast returns a
// `history` map keyed by date; we keep only actual sales (not listing events)
// so the UI can show a price/date trail without interpreting it.
export function saleHistoryFrom(record) {
  const events = Object.values(record.history || {})
    .filter((h) => h && h.event === "Sale" && h.price > 0 && h.date)
    .map((h) => ({ date: h.date, price: h.price }));

  // Some records carry lastSalePrice without a matching history entry.
  if (record.lastSalePrice > 0 && record.lastSaleDate) {
    events.push({ date: record.lastSaleDate, price: record.lastSalePrice });
  }

  const seen = new Set();
  return events
    .filter((e) => {
      const key = String(e.date).slice(0, 10);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => new Date(b.date) - new Date(a.date))
    .slice(0, 4);
}

/**
 * Call a RentCast endpoint, reading from and writing to the Supabase cache.
 *
 * softFail turns RentCast's 404 ("no records found" — a normal outcome in a
 * sparse market) into a null result. That null is cached too: an empty radius
 * stays empty, and re-asking would burn a call to learn the same thing.
 */
export async function rcFetch(path, params, headers, { softFail = false } = {}) {
  const cacheKey = cacheKeyFor(path, params);
  const cached = await readCache(cacheKey);
  if (cached.hit) {
    // A cached null came from a 404. Replay it as the caller's soft failure
    // rather than handing back a null the caller didn't ask to tolerate.
    if (cached.data == null && !softFail) {
      throw new Error(`RentCast ${path} returned no records.`);
    }
    return cached.data;
  }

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

  if (res.status === 404 && softFail) {
    await writeCache(cacheKey, path, null);
    return null;
  }
  // Only successful responses are cached. A 429 or a 500 is a transient
  // upstream condition, and remembering it for 30 days would be a bug.
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`RentCast ${path} request failed (${res.status}): ${body}`);
  }

  const json = await res.json();
  await writeCache(cacheKey, path, json);
  return json;
}
