import test from "node:test";
import assert from "node:assert/strict";
import { geocodeAddress, titleCaseAddress } from "../app/lib/geocode.mjs";

// Saved fixtures. Each entry is an address that has caused, or could cause,
// a resolution problem — add to this list rather than writing one-off checks.
const FIXTURES = [
  {
    name: "967 Ridley Rd, Palmetto, GA",
    input: "967 Ridley Rd, Palmetto, GA",
    // REGRESSION: RentCast resolved this to "967 Bradley Rd" — a different
    // street entirely — and returned a 400 referencing the wrong address.
    // Geocoding through the Census first pins it to the real street before
    // RentCast ever sees it.
    mustMatch: /Ridley/i,
    mustNotMatch: /Bradley/i,
    near: { latitude: 33.52, longitude: -84.66, toleranceDeg: 0.5 },
  },
  {
    name: "5500 Grand Lake Dr, San Antonio, TX",
    input: "5500 Grand Lake Dr, San Antonio, TX, 78244",
    mustMatch: /Grand Lake/i,
    near: { latitude: 29.48, longitude: -98.36, toleranceDeg: 0.5 },
  },
];

for (const fx of FIXTURES) {
  test(`geocode fixture: ${fx.name}`, async (t) => {
    const result = await geocodeAddress(fx.input);

    if (!result.ok && result.reason === "unavailable") {
      // The Census service being down is not a regression in our code.
      return t.skip(`Census geocoder unavailable: ${result.detail}`);
    }

    assert.equal(result.ok, true, `expected a match for "${fx.input}"`);
    assert.match(result.matchedAddress, fx.mustMatch);
    if (fx.mustNotMatch) {
      assert.doesNotMatch(
        result.matchedAddress,
        fx.mustNotMatch,
        `address was corrupted into a different street: ${result.matchedAddress}`
      );
    }
    assert.ok(
      Math.abs(result.latitude - fx.near.latitude) < fx.near.toleranceDeg &&
        Math.abs(result.longitude - fx.near.longitude) < fx.near.toleranceDeg,
      `coordinates ${result.latitude},${result.longitude} are not near the expected location`
    );
  });
}

test("an address that does not exist is reported as no_match, not an error", async (t) => {
  const result = await geocodeAddress(
    "99999 Nonexistent Fictional Parkway, Nowhere, ZZ"
  );
  if (!result.ok && result.reason === "unavailable") {
    return t.skip("Census geocoder unavailable");
  }
  assert.equal(result.ok, false);
  assert.equal(result.reason, "no_match");
});

test("empty input short-circuits without a network call", async () => {
  const result = await geocodeAddress("   ");
  assert.deepEqual(result, { ok: false, reason: "empty" });
});

test("matched addresses are title-cased, state and ZIP left alone", () => {
  assert.equal(
    titleCaseAddress("967 RIDLEY RD, PALMETTO, GA, 30268"),
    "967 Ridley Rd, Palmetto, GA, 30268"
  );
  assert.equal(
    titleCaseAddress("1234 NW MARTIN LUTHER KING JR BLVD, PORTLAND, OR, 97209"),
    "1234 NW Martin Luther King Jr Blvd, Portland, OR, 97209"
  );
});
