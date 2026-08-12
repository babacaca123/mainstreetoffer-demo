// Supabase-backed response cache for RentCast.
//
// RentCast bills per call and a single ARV lookup can fire a dozen of them
// (radius step-ups × two endpoints). The same address gets looked up
// repeatedly during a work session, so caching the raw responses cuts real
// money out of testing.
//
// Census Geocoder calls are deliberately NOT cached — that API is free, and
// caching it would only add a way for a stale coordinate to go unnoticed.
//
// Every function here degrades to "no cache" on failure. A Supabase outage,
// a missing table, or unset env vars must never break an ARV lookup.

import { getSupabase } from "./supabase.mjs";

// How long a cached RentCast response stays usable. Listings and sale records
// change, so entries older than this are re-fetched live. Adjust freely.
export const CACHE_TTL_DAYS = 30;

const TABLE = "rentcast_cache";

/**
 * Deterministic cache key for one RentCast request.
 *
 * Built from the endpoint plus every query parameter, with the parameters
 * sorted and the address lower-cased, so two searches that differ only in
 * parameter order or address casing land on the same key. Kept human-readable
 * rather than hashed so a row in the table can be read at a glance.
 */
export function cacheKeyFor(path, params) {
  const entries = [...new URLSearchParams(params).entries()]
    .map(([k, v]) => [k, k === "address" ? v.trim().toLowerCase() : v.trim()])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const query = entries.map(([k, v]) => `${k}=${v}`).join("&");
  return `${endpointName(path)}?${query}`;
}

// "/listings/sale" -> "listings/sale". Stored alongside the key so the table
// can be filtered by endpoint when inspecting it.
export function endpointName(path) {
  return String(path).replace(/^\/+/, "");
}

function ageInDays(createdAt) {
  const ms = Date.now() - new Date(createdAt).getTime();
  return ms / 86_400_000;
}

/**
 * Look up a cached response.
 *
 * Resolves to { hit: false } on a miss, or { hit: true, data } on a hit —
 * where `data` may legitimately be null, which is how a RentCast "no records
 * found" (404) is remembered. That distinction is why the hit flag exists
 * instead of just returning the data.
 */
export async function readCache(cacheKey) {
  const supabase = getSupabase();
  if (!supabase) return { hit: false };

  const cutoff = new Date(
    Date.now() - CACHE_TTL_DAYS * 86_400_000
  ).toISOString();

  const { data, error } = await supabase
    .from(TABLE)
    .select("response_data, created_at")
    .eq("cache_key", cacheKey)
    .gte("created_at", cutoff)
    .maybeSingle();

  if (error) {
    console.warn(`[rentcast-cache] read failed (${error.message}) — calling RentCast live`);
    return { hit: false };
  }
  if (!data) {
    console.log(`[rentcast-cache] MISS ${cacheKey}`);
    return { hit: false };
  }

  console.log(
    `[rentcast-cache] HIT  ${cacheKey} (cached ${ageInDays(data.created_at).toFixed(1)}d ago)`
  );
  return { hit: true, data: data.response_data };
}

/**
 * Store a response. Upserts on cache_key so a stale entry is replaced by the
 * fresh one instead of colliding with the unique constraint.
 */
export async function writeCache(cacheKey, path, responseData) {
  const supabase = getSupabase();
  if (!supabase) return;

  const { error } = await supabase.from(TABLE).upsert(
    {
      cache_key: cacheKey,
      endpoint: endpointName(path),
      response_data: responseData ?? null,
      created_at: new Date().toISOString(),
    },
    { onConflict: "cache_key" }
  );

  if (error) {
    console.warn(`[rentcast-cache] write failed (${error.message})`);
  } else {
    console.log(`[rentcast-cache] STORED ${cacheKey}`);
  }
}
