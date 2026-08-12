// Address typeahead, keyless.
//
// Two sources, merged:
//   * The US Census Geocoder — the same service the submitted address is
//     validated against, so its suggestions are guaranteed to survive that
//     check. It needs a house number plus a street name before it will match
//     anything, so it stays quiet early in a query.
//   * Photon (OpenStreetMap) — built for typeahead, so it starts returning
//     candidates while the user is still mid-street-name.
//
// Census results are listed first for that guaranteed-valid reason. Neither
// call is cached in Supabase: both are free, and the cache exists to cut the
// RentCast bill, not to add a way for a stale address to persist.

import { suggestAddresses } from "./geocode.mjs";

const PHOTON_URL = "https://photon.komoot.io/api";
const SUGGEST_TIMEOUT_MS = 5000;
// Roughly the continental US plus a margin. Photon has no country filter, so
// this is what keeps a query like "1600 Main" from suggesting Germany.
const US_BBOX = "-125,24,-66,50";

// Photon reports states by full name; the rest of the app uses the postal
// abbreviation, and so does every address a user would recognise.
const STATE_ABBR = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR",
  california: "CA", colorado: "CO", connecticut: "CT", delaware: "DE",
  "district of columbia": "DC", florida: "FL", georgia: "GA", hawaii: "HI",
  idaho: "ID", illinois: "IL", indiana: "IN", iowa: "IA", kansas: "KS",
  kentucky: "KY", louisiana: "LA", maine: "ME", maryland: "MD",
  massachusetts: "MA", michigan: "MI", minnesota: "MN", mississippi: "MS",
  missouri: "MO", montana: "MT", nebraska: "NE", nevada: "NV",
  "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM",
  "new york": "NY", "north carolina": "NC", "north dakota": "ND", ohio: "OH",
  oklahoma: "OK", oregon: "OR", pennsylvania: "PA", "rhode island": "RI",
  "south carolina": "SC", "south dakota": "SD", tennessee: "TN", texas: "TX",
  utah: "UT", vermont: "VT", virginia: "VA", washington: "WA",
  "west virginia": "WV", wisconsin: "WI", wyoming: "WY",
};

/**
 * Turn one Photon feature into a one-line US address, or null if it isn't
 * one. A comp lookup needs a specific building, so a feature without a house
 * number is no use to us however well it matches the text.
 */
export function photonLabel(props) {
  if (!props || props.countrycode !== "US") return null;
  const street = props.street || props.name;
  if (!props.housenumber || !street) return null;

  const state = STATE_ABBR[String(props.state || "").toLowerCase()] || null;
  const cityState = [props.city, state].filter(Boolean).join(", ");
  const tail = [cityState, props.postcode].filter(Boolean).join(", ");
  return [`${props.housenumber} ${street}`, tail].filter(Boolean).join(", ");
}

async function photonSuggest(query, limit) {
  const params = new URLSearchParams({
    q: query,
    limit: String(limit * 2), // room to lose duplicates and non-US hits
    lang: "en",
    layer: "house",
    bbox: US_BBOX,
  });

  const res = await fetch(`${PHOTON_URL}?${params}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(SUGGEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Photon HTTP ${res.status}`);

  const data = await res.json();
  return (data?.features || [])
    .map((f) => {
      const label = photonLabel(f?.properties);
      if (!label) return null;
      const [lon, lat] = f.geometry?.coordinates || [];
      return { label, source: "osm", latitude: lat, longitude: lon };
    })
    .filter(Boolean);
}

// Two spellings of the same address ("350 5th Avenue" vs "350 5Th Avenue")
// should collapse to one row in the dropdown.
function dedupeKey(label) {
  return label.toLowerCase().replace(/[.,]/g, "").replace(/\s+/g, " ").trim();
}

/**
 * Merged suggestions for a partially-typed address, best first.
 *
 * Never throws. Either source failing just means fewer suggestions — the user
 * can always type the address out in full, which is validated on submit
 * regardless of whether it came from this list.
 */
export async function suggestAddressesMerged(query, limit = 6) {
  const q = (query || "").trim();
  if (q.length < 4) return [];

  const [census, photon] = await Promise.allSettled([
    suggestAddresses(q, limit),
    photonSuggest(q, limit),
  ]);

  if (photon.status === "rejected") {
    console.warn(`[address-suggest] Photon unavailable: ${photon.reason?.message}`);
  }

  const merged = [
    ...(census.status === "fulfilled" ? census.value : []),
    ...(photon.status === "fulfilled" ? photon.value : []),
  ];

  const seen = new Set();
  const out = [];
  for (const s of merged) {
    const key = dedupeKey(s.label);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= limit) break;
  }
  return out;
}
