"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";

const PROPERTY_TYPES = [
  "Single Family",
  "Condo",
  "Townhouse",
  "Multi-Family",
  "Manufactured",
];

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

function fmtDate(s) {
  if (!s) return "—";
  const d = new Date(s);
  if (isNaN(d)) return "—";
  return d.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function CompTable({ rows, showSoldDate = false }) {
  if (!rows.length) return <p className="muted">No results returned.</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>Address</th>
          <th>Price</th>
          {showSoldDate && <th>Sold Date</th>}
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
            {showSoldDate && <td>{fmtDate(c.saleDate)}</td>}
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
    propertyType: "Single Family",
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [data, setData] = useState(null);

  const onChange = (e) =>
    setForm((f) => ({ ...f, [e.target.name]: e.target.value }));

  async function onSubmit(e) {
    e.preventDefault();
    if (!(Number(form.squareFootage) > 0)) {
      setError("Square footage is required and must be greater than 0.");
      return;
    }
    setLoading(true);
    setError(null);
    setData(null);
    try {
      const params = new URLSearchParams({
        address: form.address,
        propertyType: form.propertyType,
        squareFootage: form.squareFootage,
      });
      if (form.bedrooms) params.set("bedrooms", form.bedrooms);
      if (form.bathrooms) params.set("bathrooms", form.bathrooms);

      const res = await fetch(`/api/arv?${params}`, {
        signal: AbortSignal.timeout(60000),
      });
      // A gateway timeout or crash returns HTML, not JSON — parse defensively
      // so the user sees a real message instead of a silent failure.
      const text = await res.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error(
          `Server returned an unexpected response (${res.status}). ${text.slice(0, 120)}`
        );
      }
      if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
      setData(json);
    } catch (err) {
      setError(
        err.name === "TimeoutError" || err.name === "AbortError"
          ? "Lookup timed out after 60s. RentCast may be slow or unreachable — try again."
          : err.message
      );
    } finally {
      setLoading(false);
    }
  }

  // ---- Derived results (filtering happens server-side in /api/arv) ----
  let soldComps = [];
  let activeListings = [];
  let math = null;
  const sold = data?.sold;
  const listingsMeta = data?.listings;
  const soldFilter = sold?.filter || {
    fetched: 0,
    droppedIncomplete: 0,
    droppedSqft: 0,
  };
  // null band = no size filter could be applied and still leave enough comps
  const bandLabel = sold?.band != null ? `±${Math.round(sold.band * 100)}%` : null;

  if (data) {
    const withPpsf = (c) => ({
      ...c,
      ppsf:
        c.price > 0 && c.squareFootage > 0 ? c.price / c.squareFootage : null,
    });

    soldComps = (sold?.comps || []).map(withPpsf);
    activeListings = (listingsMeta?.results || []).map(withPpsf);

    // Comp-based ARV: average $/sqft across the comps that survived
    // filtering (sold + active), times the subject's square footage. Comps
    // without a valid price and sqft never contribute to the average.
    const allComps = [...soldComps, ...activeListings];
    const ppsfValues = allComps.map((c) => c.ppsf).filter((v) => v != null);
    const subjectSqft = Number(form.squareFootage) || null;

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

  const radiusWarning =
    (sold?.radius ?? 0) > 5 || (listingsMeta?.radius ?? 0) > 5;

  const maoHref =
    rehab != null && math != null
      ? `/mao?rehab=${encodeURIComponent(rehab)}&arv=${Math.round(math.compBasedArv)}`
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
            Square footage
            <input
              name="squareFootage"
              type="number"
              required
              min="1"
              step="1"
              value={form.squareFootage}
              onChange={onChange}
            />
          </label>
        </div>
        <label>
          Property type
          <select name="propertyType" value={form.propertyType} onChange={onChange}>
            {PROPERTY_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <div>
          <button type="submit" disabled={loading}>
            {loading ? "Looking up…" : "Get ARV"}
          </button>
        </div>
      </form>

      {error && <div className="error">{error}</div>}

      {data && (
        <>
          <h2>ARV Estimate</h2>
          <div className="card">
            {math ? (
              <>
                <div
                  className="big"
                  style={{ fontSize: "1.75rem", fontWeight: 700 }}
                >
                  {fmtMoney(math.compBasedArv)}
                </div>
                <p className="muted">
                  Comp-Based ARV · {fmtMoney(math.avgPpsf)}/sqft ×{" "}
                  {fmtNum(math.subjectSqft)} sqft
                </p>
              </>
            ) : (
              <p className="muted">
                Not enough valid comp data to compute a Comp-Based ARV for
                this address.
              </p>
            )}
          </div>

          {radiusWarning && (
            <div className="warning">
              ⚠️ Limited comparable data near this property — ARV may be less
              reliable.
            </div>
          )}

          <h2>
            Sold Comps ({soldComps.length})
            {sold?.radius != null && (
              <span className="muted"> — found within {sold.radius} mi radius</span>
            )}
            {soldComps.length < 5 && (
              <span className="muted"> (fewer than 5 valid comps found)</span>
            )}
          </h2>
          <p className="muted">
            Verified public sale records — sold in the last 365 days,{" "}
            {form.propertyType}, ±1 bed/bath,{" "}
            {bandLabel
              ? `within ${bandLabel} of subject sqft`
              : "no size band (too few comps matched one)"}
            , 5 closest.
          </p>
          {soldFilter.fetched > 0 &&
            (soldFilter.droppedIncomplete > 0 || soldFilter.droppedSqft > 0) && (
              <p className="muted">
                Searched {soldFilter.fetched} sale records at that radius
                {soldFilter.droppedIncomplete > 0 &&
                  ` · ${soldFilter.droppedIncomplete} skipped for missing beds/baths/sqft/sale price`}
                {soldFilter.droppedSqft > 0 &&
                  ` · ${soldFilter.droppedSqft} outside the ${bandLabel} size band`}
              </p>
            )}
          <CompTable rows={soldComps} showSoldDate />

          <h2>
            Active Listings ({activeListings.length})
            {listingsMeta?.radius != null && (
              <span className="muted">
                {" "}
                — found within {listingsMeta.radius} mi radius
              </span>
            )}
          </h2>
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
                  {soldFilter.droppedIncomplete + soldFilter.droppedSqft > 0 &&
                    ` · ${
                      soldFilter.droppedIncomplete + soldFilter.droppedSqft
                    } sale records were already excluded by the filters above`}
                </p>
                <p className="muted">
                  The sold comps are verified public sale records — each one has
                  a confirmed sale date and recorded sale price from the last 12
                  months. Active listings are asking prices, not sales.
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
              </div>
            </>
          )}

          {maoHref && (
            <div className="rehab-banner">
              <div>
                Rehab: <strong>{fmtMoney(rehab)}</strong> · ARV (Comp-Based):{" "}
                <strong>{fmtMoney(math.compBasedArv)}</strong>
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
