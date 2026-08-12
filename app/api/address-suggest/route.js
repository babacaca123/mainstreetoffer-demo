// Typeahead endpoint for the address inputs.
//
// It exists as a server route rather than a direct browser call so the
// upstream providers can be swapped without touching the client, and so no
// provider ever sees the user's browser directly.

import { suggestAddressesMerged } from "../../lib/suggest.mjs";

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const q = searchParams.get("q") || "";

  try {
    const suggestions = await suggestAddressesMerged(q);
    return Response.json({ suggestions });
  } catch (err) {
    // A dead typeahead must never look like a broken form — the user can
    // still type the address in full and submit it.
    console.warn(`[address-suggest] failed: ${err.message}`);
    return Response.json({ suggestions: [] });
  }
}
