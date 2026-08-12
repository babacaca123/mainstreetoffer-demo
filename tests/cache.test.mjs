import test from "node:test";
import assert from "node:assert/strict";
import {
  CACHE_TTL_DAYS,
  cacheKeyFor,
  endpointName,
} from "../app/lib/rentcastCache.mjs";

// The whole point of the cache is that two identical searches produce one
// key. Anything that makes the key vary when the search didn't silently
// turns the cache off and puts the RentCast bill back up.

test("parameter order does not change the key", () => {
  const a = cacheKeyFor("/properties", new URLSearchParams({ radius: "2", address: "1 Main St" }));
  const b = cacheKeyFor("/properties", new URLSearchParams({ address: "1 Main St", radius: "2" }));
  assert.equal(a, b);
});

test("address casing and surrounding space do not change the key", () => {
  const a = cacheKeyFor("/properties", new URLSearchParams({ address: "967 Ridley Rd, Palmetto, GA" }));
  const b = cacheKeyFor("/properties", new URLSearchParams({ address: "  967 RIDLEY RD, palmetto, ga  " }));
  assert.equal(a, b);
});

test("a different radius is a different key", () => {
  const a = cacheKeyFor("/properties", new URLSearchParams({ address: "1 Main St", radius: "2" }));
  const b = cacheKeyFor("/properties", new URLSearchParams({ address: "1 Main St", radius: "5" }));
  assert.notEqual(a, b);
});

test("the same query against different endpoints does not collide", () => {
  const params = { address: "1 Main St", radius: "2" };
  assert.notEqual(
    cacheKeyFor("/properties", new URLSearchParams(params)),
    cacheKeyFor("/listings/sale", new URLSearchParams(params))
  );
});

test("keys are readable, and name the endpoint they came from", () => {
  assert.equal(
    cacheKeyFor("/listings/sale", new URLSearchParams({ radius: "2", status: "Active" })),
    "listings/sale?radius=2&status=Active"
  );
  assert.equal(endpointName("/properties"), "properties");
});

test("the TTL is a sane number of days", () => {
  assert.ok(CACHE_TTL_DAYS > 0 && CACHE_TTL_DAYS <= 365);
});
