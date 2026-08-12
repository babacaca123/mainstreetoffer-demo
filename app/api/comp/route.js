// Manual comp lookup: one address in, one comp out.
//
// This is the "I found a better comp on Zillow myself" path. It deliberately
// runs the exact same pipeline the subject property does — Census geocode
// first, then RentCast /properties for the normalised address — so a
// hand-added comp is held to the same standard as an auto-found one and can
// never smuggle an unvalidated address into the ARV math.

import { geocodeAddress } from "../../lib/geocode.mjs";
import {
  milesBetween,
  rcFetch,
  rcHeaders,
  saleHistoryFrom,
} from "../../lib/rentcast.mjs";

export async function GET(request) {
  const apiKey = process.env.RENTCAST_API_KEY;
  if (!apiKey) {
    return Response.json(
      { error: "RENTCAST_API_KEY is not set on the server." },
      { status: 500 }
    );
  }

  const { searchParams } = new URL(request.url);
  const address = searchParams.get("address");
  if (!address || !address.trim()) {
    return Response.json({ error: "Address is required." }, { status: 400 });
  }

  // The subject's coordinates, passed through from the lookup already on
  // screen, so the manual comp gets a distance like every other comp.
  const subjectLat = Number(searchParams.get("subjectLat"));
  const subjectLon = Number(searchParams.get("subjectLon"));

  try {
    const geo = await geocodeAddress(address);
    if (!geo.ok && geo.reason !== "unavailable") {
      return Response.json(
        {
          error:
            "That address couldn't be found. Check the street number and " +
            "spelling, and include the city and state (or ZIP).",
        },
        { status: 400 }
      );
    }

    const searchAddress = geo.ok ? geo.matchedAddress : address.trim();

    const records = await rcFetch(
      "/properties",
      new URLSearchParams({ address: searchAddress }),
      rcHeaders(apiKey),
      { softFail: true }
    );
    const record = (Array.isArray(records) ? records[0] : records) || null;

    if (!record) {
      return Response.json(
        {
          error: `RentCast has no property record for "${searchAddress}". It can't be added as a comp.`,
        },
        { status: 404 }
      );
    }

    const latitude = record.latitude ?? (geo.ok ? geo.latitude : null);
    const longitude = record.longitude ?? (geo.ok ? geo.longitude : null);

    return Response.json({
      geocode: geo.ok
        ? { matchedAddress: geo.matchedAddress, ambiguous: geo.ambiguous }
        : { unavailable: true },
      comp: {
        id: record.id ?? searchAddress,
        formattedAddress: record.formattedAddress ?? searchAddress,
        propertyType: record.propertyType ?? null,
        price: record.lastSalePrice ?? null,
        saleDate: record.lastSaleDate ?? null,
        saleHistory: saleHistoryFrom(record),
        bedrooms: record.bedrooms ?? null,
        bathrooms: record.bathrooms ?? null,
        squareFootage: record.squareFootage ?? null,
        latitude,
        longitude,
        distance: milesBetween(
          isFinite(subjectLat) ? subjectLat : null,
          isFinite(subjectLon) ? subjectLon : null,
          latitude,
          longitude
        ),
      },
    });
  } catch (err) {
    const isRentcast = err.message.startsWith("RentCast");
    return Response.json(
      { error: isRentcast ? err.message : `Lookup failed: ${err.message}` },
      { status: isRentcast ? 502 : 500 }
    );
  }
}
