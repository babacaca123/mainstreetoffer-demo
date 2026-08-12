// Server-only Supabase client.
//
// This uses SUPABASE_SERVICE_ROLE_KEY, which bypasses row-level security. It
// must never reach the browser bundle, so:
//   * the key is read from a non-NEXT_PUBLIC_ env var (Next only inlines the
//     prefixed ones), and
//   * the guard below turns an accidental client import into a loud crash
//     during development rather than a silent key leak in production.
// Import this from API routes and other server code only.

import { createClient } from "@supabase/supabase-js";

if (typeof window !== "undefined") {
  throw new Error(
    "app/lib/supabase.mjs was imported from client code. It holds the " +
      "service-role key and is server-only."
  );
}

let client = null;

/**
 * The shared service-role client, or null when Supabase isn't configured.
 *
 * Returning null rather than throwing is deliberate: Supabase backs a cache,
 * and a cache being unavailable should never take the lookup down with it.
 */
export function getSupabase() {
  if (client) return client;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;

  client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return client;
}
