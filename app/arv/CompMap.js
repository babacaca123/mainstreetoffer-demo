"use client";

import { useEffect, useRef } from "react";
import "leaflet/dist/leaflet.css";

// Leaflet's default marker icons rely on bundler-relative image paths that
// break under Next's asset pipeline. circleMarker needs no image assets and
// gives us per-group colours for free.
const STYLES = {
  subject: { color: "#1d4ed8", fillColor: "#1d4ed8", radius: 10 },
  sold: { color: "#047857", fillColor: "#10b981", radius: 7 },
  active: { color: "#b45309", fillColor: "#f59e0b", radius: 7 },
};

// Manually added comps get a star rather than a dot. Adding a comp by hand is
// a deliberate act that changes the ARV, so it should be obvious at a glance
// which pins on the map a person chose — colour alone reads as just another
// category.
const MANUAL_ICON_HTML = `
  <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">
    <path d="M12 1.6l3.1 6.9 7.4.8-5.5 5 1.5 7.3L12 17.9 5.5 21.6 7 14.3l-5.5-5 7.4-.8z"
          fill="#a855f7" stroke="#6b21a8" stroke-width="1.4" stroke-linejoin="round"/>
  </svg>`;

function money(n) {
  if (n == null || isNaN(n)) return "—";
  return n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  });
}

export default function CompMap({
  subject,
  sold = [],
  active = [],
  manual = [],
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const layerRef = useRef(null);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      // Leaflet touches `window` at import time, so it can only load in the
      // browser — hence the dynamic import rather than a top-level one.
      const L = (await import("leaflet")).default;
      if (cancelled || !containerRef.current) return;

      if (!mapRef.current) {
        mapRef.current = L.map(containerRef.current, {
          scrollWheelZoom: false,
        });
        L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          attribution: "&copy; OpenStreetMap contributors",
          maxZoom: 19,
        }).addTo(mapRef.current);
      }

      const map = mapRef.current;
      if (layerRef.current) layerRef.current.remove();
      layerRef.current = L.layerGroup().addTo(map);

      const points = [];
      const plot = (item, kind, label) => {
        if (item?.latitude == null || item?.longitude == null) return;
        const latlng = [item.latitude, item.longitude];
        points.push(latlng);

        const marker =
          kind === "manual"
            ? L.marker(latlng, {
                icon: L.divIcon({
                  html: MANUAL_ICON_HTML,
                  className: "manual-marker",
                  iconSize: [26, 26],
                  iconAnchor: [13, 13],
                }),
                // Above the circle markers, so a hand-picked comp is never
                // hidden under an auto-found one at the same address.
                zIndexOffset: 1000,
              })
            : L.circleMarker(latlng, {
                ...STYLES[kind],
                weight: 2,
                fillOpacity: 0.85,
              });

        marker
          .bindPopup(
            `<strong>${label}</strong><br/>` +
              `${item.formattedAddress || ""}<br/>` +
              (kind === "subject"
                ? "Subject property"
                : `${money(item.price)} · ${
                    item.squareFootage
                      ? item.squareFootage.toLocaleString("en-US") + " sqft"
                      : "— sqft"
                  }`)
          )
          .addTo(layerRef.current);
      };

      plot(subject, "subject", "Subject");
      sold.forEach((c, i) => plot(c, "sold", `Sold comp ${i + 1}`));
      active.forEach((c, i) => plot(c, "active", `Active listing ${i + 1}`));
      manual.forEach((c, i) => plot(c, "manual", `Added by hand ${i + 1}`));

      if (points.length === 1) {
        map.setView(points[0], 14);
      } else if (points.length > 1) {
        map.fitBounds(points, { padding: [30, 30], maxZoom: 15 });
      } else {
        map.setView([39.5, -98.35], 3);
      }
      // The container is sized by CSS after mount; without this Leaflet can
      // cache a stale size and render a partially grey tile grid.
      map.invalidateSize();
    })();

    return () => {
      cancelled = true;
    };
  }, [subject, sold, active, manual]);

  // Tear the map down only when the component actually unmounts.
  useEffect(() => {
    return () => {
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
        layerRef.current = null;
      }
    };
  }, []);

  return (
    <div>
      <div ref={containerRef} className="comp-map" />
      <p className="muted map-legend">
        <span className="dot dot-subject" /> Subject
        <span className="dot dot-sold" /> Sold comp
        <span className="dot dot-active" /> Active listing
        <span className="legend-star" aria-hidden="true">
          ★
        </span>{" "}
        Added by hand
        <span className="legend-note">
          Only comps currently included are plotted.
        </span>
      </p>
    </div>
  );
}
