"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";

function fmtMoney(n) {
  if (n == null || isNaN(n)) return "—";
  return n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  });
}

function fmtNum(n) {
  if (n == null || isNaN(n)) return "—";
  return n.toLocaleString("en-US");
}

// Distance in miles between two lat/lon points (haversine). The AVM
// comparables include a distance field, but active listings don't, so we
// compute it from the subject property's coordinates.
function milesBetween(lat1, lon1, lat2, lon2) {
  if ([lat1, lon1, lat2, lon2].some((v) => v == null || isNaN(v))) return null;
  const toRad = (d) => (d * Math.PI) / 180;
  const R = 3958.8;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function CompTable({ rows }) {
  if (!rows.length) return <p className="muted">No results returned.</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>Address</th>
          <th>Price</th>
          <th>Sqft</th>
          <th>Beds/Baths</th>
          <th>Distance</th>
          <th>$/Sqft</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((c, i) => (
          <tr key={c.id || i}>
            <td>{c.formattedAddress || c.addressLine1 || "—"}</td>
            <td>{fmtMoney(c.price)}</td>
            <td>{fmtNum(c.squareFootage)}</td>
            <td>
              {c.bedrooms ?? "—"} / {c.bathrooms ?? "—"}
            </td>
            <td>{c.distance != null ? `${c.distance.toFixed(2)} mi` : "—"}</td>
            <td>{c.ppsf != null ? fmtMoney(c.ppsf) : "—"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ArvTool() {
  const searchParams = useSearchParams();
  const rehabParam = searchParams.get("rehab");
  const rehab = rehabParam != null && rehabParam !== "" ? Number(rehabParam) : null;

  const [form, setForm] = useState({
    address: "",
    bedrooms: "",
    bathrooms: "",
    squareFootage: "",
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [data, setData] = useState(null);

  const onChange = (e) =>
    setForm((f) => ({ ...f, [e.target.name]: e.target.value }));

  async function onSubmit(e) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setData(null);
    try {
      const params = new URLSearchParams({ address: form.address });
      if (form.bedrooms) params.set("bedrooms", form.bedrooms);
      if (form.bathrooms) params.set("bathrooms", form.bathrooms);
      if (form.squareFootage) params.set("squareFootage", form.squareFootage);

      const res = await fetch(`/api/arv?${params}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
      setData(json);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  // ---- Derived results ----
  let soldComps = [];
  let activeListings = [];
  let math = null;
  let rentcastArv = null;
  let soldFilter = { total: 0, droppedMissing: 0, droppedBedBath: 0 };

  if (data) {
    const { avm, listings } = data;
    rentcastArv = avm?.price ?? null;
    const subject = avm?.subjectProperty || {};

    const subjectBeds = form.bedrooms
      ? Number(form.bedrooms)
      : subject.bedrooms ?? null;
    const subjectBaths = form.bathrooms
      ? Number(form.bathrooms)
      : subject.bathrooms ?? null;

    const withPpsf = (c) => ({
      ...c,
      ppsf:
        c.price > 0 && c.squareFootage > 0 ? c.price / c.squareFootage : null,
    });

    // Filter sold comps: drop any with missing beds/baths/sqft, and any
    // outside ±1 of the subject's bed/bath count.
    const rawComps = avm?.comparables || [];
    soldFilter.total = rawComps.length;
    soldComps = rawComps
      .filter((c) => {
        if (c.bedrooms == null || c.bathrooms == null || c.squareFootage == null) {
          soldFilter.droppedMissing++;
          return false;
        }
        if (
          (subjectBeds != null && Math.abs(c.bedrooms - subjectBeds) > 1) ||
          (subjectBaths != null && Math.abs(c.bathrooms - subjectBaths) > 1)
        ) {
          soldFilter.droppedBedBath++;
          return false;
        }
        return true;
      })
      .map(withPpsf);
    activeListings = (listings || []).map((l) =>
      withPpsf({
        ...l,
        distance:
          l.distance ??
          milesBetween(
            subject.latitude ?? avm?.latitude,
            subject.longitude ?? avm?.longitude,
            l.latitude,
            l.longitude
          ),
      })
    );

    // Comp-based ARV: average $/sqft across the comps that survived
    // filtering (sold + active), times the subject's square footage. Comps
    // without a valid price and sqft never contribute to the average.
    const allComps = [...soldComps, ...activeListings];
    const ppsfValues = allComps.map((c) => c.ppsf).filter((v) => v != null);
    const subjectSqft = form.squareFootage
      ? Number(form.squareFootage)
      : subject.squareFootage ?? null;

    if (ppsfValues.length && subjectSqft) {
      const avgPpsf = ppsfValues.reduce((a, b) => a + b, 0) / ppsfValues.length;
      math = {
        compCount: allComps.length,
        usedCount: ppsfValues.length,
        avgPpsf,
        subjectSqft,
        compBasedArv: avgPpsf * subjectSqft,
      };
    }
  }

  const maoHref =
    rehab != null && rentcastArv != null
      ? `/mao?rehab=${encodeURIComponent(rehab)}&arv=${Math.round(rentcastArv)}`
      : null;

  return (
    <main>
      <h1>ARV Lookup</h1>
      <p className="muted">
        Step 2 of 3 · Enter a property address to pull sold comps and active
        listings from RentCast.
      </p>

      {rehab != null && (
        <div className="card">
          <strong>Rehab estimate received:</strong> {fmtMoney(rehab)}
        </div>
      )}

      <form className="arv-form" onSubmit={onSubmit}>
        <label>
          Address
          <input
            name="address"
            required
            placeholder="123 Main St, Atlanta, GA, 30301"
            value={form.address}
            onChange={onChange}
          />
        </label>
        <div className="form-row">
          <label>
            Bedrooms (optional)
            <input
              name="bedrooms"
              type="number"
              min="0"
              step="1"
              value={form.bedrooms}
              onChange={onChange}
            />
          </label>
          <label>
            Bathrooms (optional)
            <input
              name="bathrooms"
              type="number"
              min="0"
              step="0.5"
              value={form.bathrooms}
              onChange={onChange}
            />
          </label>
          <label>
            Square footage (optional)
            <input
              name="squareFootage"
              type="number"
              min="0"
              step="1"
              value={form.squareFootage}
              onChange={onChange}
            />
          </label>
        </div>
        <div>
          <button type="submit" disabled={loading}>
            {loading ? "Looking up…" : "Get ARV"}
          </button>
        </div>
      </form>

      {error && <div className="error">{error}</div>}

      {data && (
        <>
          <h2>RentCast ARV Estimate</h2>
          <div className="card">
            <div className="big" style={{ fontSize: "1.5rem", fontWeight: 700 }}>
              {fmtMoney(rentcastArv)}
            </div>
            <p className="muted">
              Range: {fmtMoney(data.avm?.priceRangeLow)} –{" "}
              {fmtMoney(data.avm?.priceRangeHigh)}
              {data.avm?.subjectProperty?.squareFootage
                ? ` · Subject sqft: ${fmtNum(
                    data.avm.subjectProperty.squareFootage
                  )}`
                : ""}
            </p>
          </div>

          <h2>
            Sold Comps ({soldComps.length})
            {soldComps.length < 5 && (
              <span className="muted"> (fewer than 5 valid comps found)</span>
            )}
          </h2>
          {(soldFilter.droppedMissing > 0 || soldFilter.droppedBedBath > 0) && (
            <p className="muted">
              Filtered out {soldFilter.droppedMissing + soldFilter.droppedBedBath}{" "}
              of {soldFilter.total} comps returned by RentCast
              {soldFilter.droppedMissing > 0 &&
                ` · ${soldFilter.droppedMissing} missing beds/baths/sqft`}
              {soldFilter.droppedBedBath > 0 &&
                ` · ${soldFilter.droppedBedBath} outside ±1 bed/bath of subject`}
            </p>
          )}
          <CompTable rows={soldComps} />

          <h2>Active Listings ({activeListings.length})</h2>
          <CompTable rows={activeListings} />

          {math && (
            <>
              <h2>Show the math</h2>
              <div className="card">
                <p className="muted">
                  Using {math.usedCount} of {math.compCount} comps shown above (
                  {soldComps.length} sold + {activeListings.length} active)
                  {math.compCount - math.usedCount > 0 &&
                    ` · ${math.compCount - math.usedCount} skipped for missing price or sqft`}
                  {soldFilter.droppedMissing + soldFilter.droppedBedBath > 0 &&
                    ` · ${
                      soldFilter.droppedMissing + soldFilter.droppedBedBath
                    } sold comps were already excluded by the filter above`}
                </p>
                <p>
                  Average $/sqft across {math.usedCount} comps:{" "}
                  <strong>{fmtMoney(math.avgPpsf)}</strong>
                </p>
                <p>
                  {fmtMoney(math.avgPpsf)} × {fmtNum(math.subjectSqft)} sqft
                  (subject) ={" "}
                  <strong>{fmtMoney(math.compBasedArv)}</strong>
                </p>
                <div className="arv-compare">
                  <div className="card">
                    <div className="muted">Comp-Based ARV</div>
                    <div className="big">{fmtMoney(math.compBasedArv)}</div>
                  </div>
                  <div className="card">
                    <div className="muted">RentCast Estimate</div>
                    <div className="big">{fmtMoney(rentcastArv)}</div>
                  </div>
                </div>
              </div>
            </>
          )}

          {maoHref && (
            <div className="rehab-banner">
              <div>
                Rehab: <strong>{fmtMoney(rehab)}</strong> · ARV (RentCast):{" "}
                <strong>{fmtMoney(rentcastArv)}</strong>
              </div>
              <a className="button" href={maoHref}>
                Continue to MAO →
              </a>
            </div>
          )}
        </>
      )}
    </main>
  );
}

export default function ArvPage() {
  return (
    <Suspense>
      <ArvTool />
    </Suspense>
  );
}
