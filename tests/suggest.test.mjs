import test from "node:test";
import assert from "node:assert/strict";
import { photonLabel, suggestAddressesMerged } from "../app/lib/suggest.mjs";
import { suggestAddresses } from "../app/lib/geocode.mjs";

test("a Photon house feature becomes a one-line US address", () => {
  assert.equal(
    photonLabel({
      countrycode: "US",
      housenumber: "1600",
      street: "Pennsylvania Avenue Northwest",
      city: "Washington",
      state: "District of Columbia",
      postcode: "20500",
    }),
    "1600 Pennsylvania Avenue Northwest, Washington, DC, 20500"
  );
});

test("features that can't identify a building are rejected", () => {
  // No house number: a comp lookup needs a specific property, and a street
  // name alone would send RentCast somewhere arbitrary on that street.
  assert.equal(
    photonLabel({ countrycode: "US", street: "Main Street", city: "Austin" }),
    null
  );
  assert.equal(
    photonLabel({ countrycode: "DE", housenumber: "5", street: "Hauptstrasse" }),
    null
  );
  assert.equal(photonLabel(null), null);
});

test("a query too short to be an address asks nothing of either provider", async () => {
  assert.deepEqual(await suggestAddressesMerged("12"), []);
  assert.deepEqual(await suggestAddresses("12"), []);
});

test("suggestions come back for a real partial address", async (t) => {
  const results = await suggestAddressesMerged("1600 Pennsylvania Ave");
  if (!results.length) {
    return t.skip("both suggestion providers unreachable");
  }
  for (const r of results) {
    assert.ok(r.label, "every suggestion needs a label to display");
    assert.ok(["census", "osm"].includes(r.source));
  }
  // Duplicates across the two providers are the expected failure mode here.
  const labels = results.map((r) => r.label.toLowerCase());
  assert.equal(new Set(labels).size, labels.length, "duplicate suggestions");
});
