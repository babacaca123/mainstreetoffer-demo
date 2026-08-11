"use client";

import { useEffect, useRef, useState } from "react";

// Inlined at build time by Next. Absent = plain text input, no script loaded,
// nothing breaks. The tool is fully usable without a Places key.
const PLACES_KEY = process.env.NEXT_PUBLIC_GOOGLE_PLACES_KEY;

let scriptPromise = null;

function loadPlaces() {
  if (typeof window === "undefined") return Promise.reject(new Error("no window"));
  if (window.google?.maps?.importLibrary) return Promise.resolve(window.google);
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src =
      "https://maps.googleapis.com/maps/api/js?key=" +
      encodeURIComponent(PLACES_KEY) +
      "&libraries=places&loading=async&v=weekly";
    s.async = true;
    s.onload = () => resolve(window.google);
    s.onerror = () => reject(new Error("Places script failed to load"));
    document.head.appendChild(s);
  });
  return scriptPromise;
}

export default function AddressInput({ value, onChange, placeholder }) {
  const hostRef = useRef(null);
  const [autocompleteOn, setAutocompleteOn] = useState(false);

  useEffect(() => {
    if (!PLACES_KEY) return;
    let cancelled = false;
    let element = null;

    (async () => {
      try {
        const google = await loadPlaces();
        if (cancelled || !hostRef.current) return;

        const { PlaceAutocompleteElement } = await google.maps.importLibrary(
          "places"
        );
        if (cancelled || !hostRef.current) return;

        element = new PlaceAutocompleteElement({
          includedRegionCodes: ["us"],
        });
        element.id = "arv-address-autocomplete";

        element.addEventListener("gmp-select", async (event) => {
          try {
            const place = event.placePrediction.toPlace();
            await place.fetchFields({ fields: ["formattedAddress"] });
            if (place.formattedAddress) onChange(place.formattedAddress);
          } catch {
            // Selection failed — the typed text is still in state.
          }
        });

        hostRef.current.appendChild(element);
        setAutocompleteOn(true);
      } catch {
        // Bad key, blocked domain, offline — silently keep the plain input.
        if (!cancelled) setAutocompleteOn(false);
      }
    })();

    return () => {
      cancelled = true;
      if (element?.parentNode) element.parentNode.removeChild(element);
    };
  }, [onChange]);

  return (
    <>
      {/* The host stays mounted so the effect always has somewhere to attach;
          it simply holds nothing when Places is unavailable. */}
      <div ref={hostRef} hidden={!autocompleteOn} className="places-host" />
      {!autocompleteOn && (
        <input
          name="address"
          required
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {autocompleteOn && value && (
        <p className="muted picked-address">Selected: {value}</p>
      )}
    </>
  );
}
