const RENTCAST_BASE = "https://api.rentcast.io/v1";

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

  const bedrooms = searchParams.get("bedrooms");
  const bathrooms = searchParams.get("bathrooms");
  const squareFootage = searchParams.get("squareFootage");

  const avmParams = new URLSearchParams({ address: address.trim(), compCount: "5" });
  if (bedrooms) avmParams.set("bedrooms", bedrooms);
  if (bathrooms) avmParams.set("bathrooms", bathrooms);
  if (squareFootage) avmParams.set("squareFootage", squareFootage);

  const headers = { "X-Api-Key": apiKey, Accept: "application/json" };

  try {
    // AVM first: the listings call needs the subject's bed/bath count, which
    // comes from this response when the user didn't enter them.
    const avmRes = await fetch(`${RENTCAST_BASE}/avm/value?${avmParams}`, {
      headers,
      cache: "no-store",
    });
    if (!avmRes.ok) {
      const body = await avmRes.text();
      return Response.json(
        { error: `RentCast AVM request failed (${avmRes.status}): ${body}` },
        { status: 502 }
      );
    }
    const avm = await avmRes.json();

    const subjectBeds = bedrooms
      ? Number(bedrooms)
      : avm?.subjectProperty?.bedrooms ?? null;
    const subjectBaths = bathrooms
      ? Number(bathrooms)
      : avm?.subjectProperty?.bathrooms ?? null;

    const listingParams = new URLSearchParams({
      address: address.trim(),
      radius: "2",
      status: "Active",
      limit: "5",
      propertyType: "Single Family",
    });
    if (subjectBeds != null && !isNaN(subjectBeds)) {
      listingParams.set("bedrooms", `${subjectBeds - 1}:${subjectBeds + 1}`);
    }
    if (subjectBaths != null && !isNaN(subjectBaths)) {
      listingParams.set("bathrooms", `${subjectBaths - 1}:${subjectBaths + 1}`);
    }

    const listingsRes = await fetch(
      `${RENTCAST_BASE}/listings/sale?${listingParams}`,
      { headers, cache: "no-store" }
    );
    if (!listingsRes.ok) {
      const body = await listingsRes.text();
      return Response.json(
        { error: `RentCast listings request failed (${listingsRes.status}): ${body}` },
        { status: 502 }
      );
    }
    const listings = await listingsRes.json();

    return Response.json({ avm, listings: Array.isArray(listings) ? listings : [] });
  } catch (err) {
    return Response.json(
      { error: `Lookup failed: ${err.message}` },
      { status: 500 }
    );
  }
}
