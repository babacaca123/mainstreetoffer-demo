// Exercises readCache/writeCache against a stand-in PostgREST server.
//
// The point is to prove the parts that only show up at runtime: that a write
// followed by a read is a HIT, that an entry past CACHE_TTL_DAYS is not, that
// a cached "no records" replays as null rather than as a miss, and that a
// database error degrades to a miss instead of throwing into the ARV route.
//
// Supabase env vars are set before importing the cache module, because the
// client is built on first use and then memoised.

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

const rows = new Map();
let failNextRead = false;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  const send = (status, body) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };

  if (failNextRead && req.method === "GET") {
    failNextRead = false;
    return send(500, { message: "simulated database failure" });
  }

  if (req.method === "GET") {
    // cache_key=eq.<key> and created_at=gte.<iso> — the same filters the
    // module builds, applied here the same way Postgres would.
    const key = (url.searchParams.get("cache_key") || "").replace(/^eq\./, "");
    const cutoff = (url.searchParams.get("created_at") || "").replace(/^gte\./, "");
    const row = rows.get(key);
    const fresh = row && new Date(row.created_at) >= new Date(cutoff);
    const matched = fresh ? [row] : [];

    // maybeSingle() may ask for the object representation or filter a list
    // client-side depending on the client version; satisfy either.
    if ((req.headers.accept || "").includes("pgrst.object")) {
      return matched.length
        ? send(200, matched[0])
        : send(406, { code: "PGRST116", message: "no rows" });
    }
    return send(200, matched);
  }

  if (req.method === "POST") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      // A single-row upsert is sent as an object, a multi-row one as an array.
      const parsed = JSON.parse(body);
      for (const row of Array.isArray(parsed) ? parsed : [parsed]) {
        rows.set(row.cache_key, row);
      }
      send(201, []);
    });
    return;
  }

  send(405, { message: "unsupported" });
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
// Keep-alive sockets from the Supabase client would otherwise hold the test
// process open after the last assertion.
server.unref();

process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${server.address().port}`;
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";

const { CACHE_TTL_DAYS, cacheKeyFor, readCache, writeCache } = await import(
  "../app/lib/rentcastCache.mjs"
);

test.after(() => {
  server.closeAllConnections();
  server.close();
});

test("a stored response reads back as a hit", async () => {
  const key = cacheKeyFor("/properties", new URLSearchParams({ address: "1 Main St" }));
  assert.equal((await readCache(key)).hit, false, "expected a miss before writing");

  await writeCache(key, "/properties", [{ id: "abc", lastSalePrice: 250000 }]);

  const hit = await readCache(key);
  assert.equal(hit.hit, true);
  assert.deepEqual(hit.data, [{ id: "abc", lastSalePrice: 250000 }]);
});

test("a cached 'no records' replays as null, distinct from a miss", async () => {
  const key = cacheKeyFor("/properties", new URLSearchParams({ address: "empty market" }));
  await writeCache(key, "/properties", null);

  const result = await readCache(key);
  assert.equal(result.hit, true, "a remembered 404 must not look like a miss");
  assert.equal(result.data, null);
});

test("an entry older than the TTL is not served", async () => {
  const key = cacheKeyFor("/properties", new URLSearchParams({ address: "stale" }));
  await writeCache(key, "/properties", [{ id: "old" }]);

  // Age the row past the TTL, as the passage of time would.
  const row = rows.get(key);
  row.created_at = new Date(
    Date.now() - (CACHE_TTL_DAYS + 1) * 86_400_000
  ).toISOString();

  assert.equal((await readCache(key)).hit, false);
});

test("a database error degrades to a miss rather than throwing", async () => {
  const key = cacheKeyFor("/properties", new URLSearchParams({ address: "1 Main St" }));
  failNextRead = true;
  assert.equal((await readCache(key)).hit, false);
});

test("endpoint is recorded alongside the response for inspection", async () => {
  const key = cacheKeyFor("/listings/sale", new URLSearchParams({ radius: "2" }));
  await writeCache(key, "/listings/sale", [{ id: "listing" }]);
  assert.equal(rows.get(key).endpoint, "listings/sale");
});
