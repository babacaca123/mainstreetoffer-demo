"use client";

import { Suspense, useCallback, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { INCLUDE_ACTIVE_IN_CORE_ARV } from "../lib/config";
import AddressInput from "./AddressInput";
import CompMap from "./CompMap";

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

function median(sortedValues) {
  if (!sortedValues.length) return null;
  const mid = Math.floor(sortedValues.length / 2);
  return sortedValues.length % 2
    ? sortedValues[mid]
    : (sortedValues[mid - 1] + sortedValues[mid]) / 2;
}

// RentCast gives us no photos and no listing URL, and neither Realtor.com nor
// Zillow can be linked directly: their detail pages key off an internal listing
// id that can't be derived from an address. Building their *search* URLs by
// hand was no better — the path formats are undocumented and address-shaped
// slugs land on error pages. So hand the address to Google instead and let it
// find the listing. URLSearchParams does the escaping, which matters for the
// commas RentCast embeds in street names and for unit numbers like "#4B" that
// would otherwise be parsed as a URL fragment.
function addressSearchUrl(address) {
  const trimmed = (address || "").trim();
  if (!trimmed) return null;
  const query = new URLSearchParams({ q: `${trimmed} realtor.com` });
  return `https://www.google.com/search?${query}`;
}

// Attach the display key and $/sqft each comp is used by. Keys are namespaced
// by group because the same property can legitimately appear as both a recent
// sale and an active relisting, and the raw ids would collide — "manual:"
// keeps hand-added comps clear of both.
function prepComps(list, group) {
  return (list || []).map((c, i) => ({
    ...c,
    key: `${group}:${c.id ?? c.formattedAddress ?? i}`,
    ppsf: c.price > 0 && c.squareFootage > 0 ? c.price / c.squareFootage : null,
  }));
}

function CompTable({ kind, rows, excluded, onToggle, onRemove }) {
  if (!rows.length) return <p className="muted">No results returned.</p>;
  const isSold = kind !== "active";

  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th className="col-check">Use</th>
            <th>Address</th>
            <th>{isSold ? "Sold Price" : "List Price"}</th>
            <th>{isSold ? "Sold Date" : "Status"}</th>
            <th>Sqft</th>
            <th>Beds/Baths</th>
            <th>Distance</th>
            <th>$/Sqft</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => {
            const off = excluded.has(c.key);
            const link = addressSearchUrl(c.formattedAddress);
            const address = c.formattedAddress || "—";
            // Only worth surfacing when there's more than one event — a
            // single sale is already shown in the Sold Price column.
            const history = (c.saleHistory || []).length > 1 ? c.saleHistory : null;

            return (
              <tr key={c.key} className={off ? "comp-excluded" : undefined}>
                <td className="col-check">
                  <input
                    type="checkbox"
                    checked={!off}
                    onChange={() => onToggle(c.key)}
                    aria-label={`Include ${address} in the ARV calculation`}
                  />
                </td>
                <td>
                  <div className="comp-address">{address}</div>
                  {link && (
                    <a
                      className="comp-link"
                      href={link}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Find ${address} on Realtor.com (opens a Google search in a new tab)`}
                    >
                      Find on Realtor.com →
                    </a>
                  )}
                  {onRemove && (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => onRemove(c.key)}
                    >
                      Remove
                    </button>
                  )}
                  {history && (
                    <div className="sale-history">
                      <span className="sale-history-label">Sale history</span>
                      {history.map((e, i) => (
                        <span key={`${e.date}-${i}`} className="sale-event">
                          {fmtDate(e.date)} · {fmtMoney(e.price)}
                        </span>
                      ))}
                    </div>
                  )}
                </td>
                <td>{fmtMoney(c.price)}</td>
                <td>
                  {isSold
                    ? fmtDate(c.saleDate)
                    : c.mlsStatus || c.status || "—"}
                </td>
                <td>{fmtNum(c.squareFootage)}</td>
                <td>
                  {c.bedrooms ?? "—"} / {c.bathrooms ?? "—"}
                </td>
                <td>
                  {c.distance != null ? `${c.distance.toFixed(2)} mi` : "—"}
                </td>
                <td>{c.ppsf != null ? fmtMoney(c.ppsf) : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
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
  // Snapshot of what was actually searched, so editing the form afterwards
  // doesn't silently change the numbers already on screen.
  const [query, setQuery] = useState(null);
  // Comp keys the user has switched off. Reset on every new lookup.
  const [excluded, setExcluded] = useState(() => new Set());
  // Comps the user added by address themselves, in the order they added them.
  const [manualComps, setManualComps] = useState([]);
  const [manualAddress, setManualAddress] = useState("");
  const [manualLoading, setManualLoading] = useState(false);
  const [manualError, setManualError] = useState(null);
  const [manualNotice, setManualNotice] = useState(null);

  const onChange = (e) =>
    setForm((f) => ({ ...f, [e.target.name]: e.target.value }));

  const onAddressChange = useCallback(
    (address) => setForm((f) => ({ ...f, address })),
    []
  );

  const toggleComp = useCallback((key) => {
    setExcluded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  async function onSubmit(e) {
    e.preventDefault();
    if (!form.address.trim()) {
      setError("Address is required.");
      return;
    }
    if (!(Number(form.squareFootage) > 0)) {
      setError("Square footage is required and must be greater than 0.");
      return;
    }
    setLoading(true);
    setError(null);
    setData(null);
    setExcluded(new Set());
    // A new subject property makes the previous hand-picked comps meaningless.
    setManualComps([]);
    setManualError(null);
    setManualNotice(null);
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
      setQuery({ ...form });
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

  // ---- Comps, keyed and priced ----
  const { soldComps, activeListings } = useMemo(
    () => ({
      soldComps: prepComps(data?.sold?.comps, "sold"),
      activeListings: prepComps(data?.listings?.results, "active"),
    }),
    [data]
  );

  const manualCompRows = useMemo(
    () => prepComps(manualComps, "manual"),
    [manualComps]
  );

  const includedSold = useMemo(
    () => soldComps.filter((c) => !excluded.has(c.key)),
    [soldComps, excluded]
  );
  const includedActive = useMemo(
    () => activeListings.filter((c) => !excluded.has(c.key)),
    [activeListings, excluded]
  );
  const includedManual = useMemo(
    () => manualCompRows.filter((c) => !excluded.has(c.key)),
    [manualCompRows, excluded]
  );

  // ---- Adding a comp by hand ----
  const removeManualComp = useCallback((key) => {
    // Drop the row and the exclusion together, so re-adding the same address
    // later doesn't come back pre-unchecked.
    setManualComps((prev) =>
      prev.filter((c, i) => `manual:${c.id ?? c.formattedAddress ?? i}` !== key)
    );
    setExcluded((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  }, []);

  async function onAddManualComp(e) {
    e.preventDefault();
    const addr = manualAddress.trim();
    if (!addr) {
      setManualError("Enter an address to add.");
      return;
    }

    setManualLoading(true);
    setManualError(null);
    setManualNotice(null);
    try {
      const params = new URLSearchParams({ address: addr });
      // Sent so the comp gets a real distance from the subject, like the
      // auto-found ones.
      if (data?.subject?.latitude != null) {
        params.set("subjectLat", String(data.subject.latitude));
        params.set("subjectLon", String(data.subject.longitude));
      }

      const res = await fetch(`/api/comp?${params}`, {
        signal: AbortSignal.timeout(30000),
      });
      const text = await res.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error(
          `Server returned an unexpected response (${res.status}).`
        );
      }
      if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);

      const comp = json.comp;
      const sameAddress = (a, b) =>
        (a || "").trim().toLowerCase() === (b || "").trim().toLowerCase();

      // Adding a property that's already in the pool would double-weight it
      // in the median, which is exactly the kind of silent error this tool
      // exists to avoid.
      if (manualComps.some((c) => sameAddress(c.formattedAddress, comp.formattedAddress))) {
        setManualError(`${comp.formattedAddress} has already been added.`);
        return;
      }
      if (
        [...soldComps, ...activeListings].some((c) =>
          sameAddress(c.formattedAddress, comp.formattedAddress)
        )
      ) {
        setManualError(
          `${comp.formattedAddress} is already in the comps found automatically — it's in one of the tables below.`
        );
        return;
      }

      setManualComps((prev) => [...prev, comp]);
      setManualAddress("");
      setManualNotice(
        comp.price > 0 && comp.squareFootage > 0
          ? `Added ${comp.formattedAddress}.`
          : `Added ${comp.formattedAddress}, but RentCast has no recorded sale price and square footage for it, so it can't contribute a $/sqft and won't move the ARV.`
      );
    } catch (err) {
      setManualError(
        err.name === "TimeoutError" || err.name === "AbortError"
          ? "That lookup timed out — try again."
          : err.message
      );
    } finally {
      setManualLoading(false);
    }
  }

  // ---- Live ARV math over whatever is currently toggled on ----
  const stats = useMemo(() => {
    const subjectSqft = Number(query?.squareFootage) || null;
    if (!subjectSqft) return null;

    // Manually added comps always count. They're hand-picked sale records,
    // and the INCLUDE_ACTIVE flag is a judgement about asking prices, which
    // these are not.
    const pool = INCLUDE_ACTIVE_IN_CORE_ARV
      ? [...includedSold, ...includedManual, ...includedActive]
      : [...includedSold, ...includedManual];
    const values = pool
      .map((c) => c.ppsf)
      .filter((v) => v != null)
      .sort((a, b) => a - b);
    if (!values.length) return null;

    const medianPpsf = median(values);
    const avgPpsf = values.reduce((a, b) => a + b, 0) / values.length;
    return {
      usedCount: values.length,
      subjectSqft,
      medianPpsf,
      avgPpsf,
      medianArv: medianPpsf * subjectSqft,
      averageArv: avgPpsf * subjectSqft,
      low: values[0],
      high: values[values.length - 1],
    };
  }, [includedSold, includedActive, includedManual, query]);

  const sold = data?.sold;
  const listingsMeta = data?.listings;
  const soldFilter = sold?.filter || {
    fetched: 0,
    droppedIncomplete: 0,
    droppedSqft: 0,
  };
  // null band = no size filter could be applied and still leave enough comps
  const bandLabel = sold?.band != null ? `±${Math.round(sold.band * 100)}%` : null;

  const radiusWarning =
    (sold?.radius ?? 0) > 5 || (listingsMeta?.radius ?? 0) > 5;

  const excludedCount = excluded.size;

  // Median is the headline figure, so it's what carries through to MAO.
  const maoHref =
    rehab != null && stats != null
      ? `/mao?rehab=${encodeURIComponent(rehab)}&arv=${Math.round(stats.medianArv)}`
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
          <AddressInput
            value={form.address}
            onChange={onAddressChange}
            placeholder="123 Main St, Atlanta, GA, 30301"
            required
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
          {data.geocode?.normalized && (
            <p className="muted resolved-note">
              Resolved to <strong>{data.geocode.matchedAddress}</strong>
              {data.geocode.ambiguous &&
                " — the address matched more than one record, so the closest match was used."}
            </p>
          )}

          <h2>ARV Estimate</h2>
          <div className="card">
            {stats ? (
              <>
                <div className="arv-headline">{fmtMoney(stats.medianArv)}</div>
                <p className="muted">
                  Median $/sqft · {fmtMoney(stats.medianPpsf)}/sqft ×{" "}
                  {fmtNum(stats.subjectSqft)} sqft
                </p>
                <div className="arv-secondary">
                  <div>
                    <span className="muted">Average $/sqft ARV</span>
                    <strong>{fmtMoney(stats.averageArv)}</strong>
                    <span className="muted">
                      {" "}
                      ({fmtMoney(stats.avgPpsf)}/sqft)
                    </span>
                  </div>
                  <div className="muted">
                    Based on {stats.usedCount} comp
                    {stats.usedCount === 1 ? "" : "s"} ·{" "}
                    {INCLUDE_ACTIVE_IN_CORE_ARV
                      ? "sold + active"
                      : "sold only"}{" "}
                    · $/sqft range {fmtMoney(stats.low)}–{fmtMoney(stats.high)}
                    {excludedCount > 0 &&
                      ` · ${excludedCount} comp${
                        excludedCount === 1 ? "" : "s"
                      } excluded by you`}
                  </div>
                </div>
              </>
            ) : (
              <p className="muted">
                No comps are currently included — switch at least one back on to
                calculate an ARV.
              </p>
            )}
          </div>

          {radiusWarning && (
            <div className="warning">
              ⚠️ Limited comparable data near this property — ARV may be less
              reliable.
            </div>
          )}

          <h2>Comp Map</h2>
          <CompMap
            subject={data.subject}
            sold={includedSold}
            active={includedActive}
            manual={includedManual}
          />

          <h2>Add a comp by address</h2>
          <div className="card manual-comp-card">
            <p className="muted">
              Found a better comparable yourself? Add it here. It goes through
              the same checks as everything else — the address is normalised
              against the US Census record, then looked up in RentCast — and
              then counts toward the ARV like any other comp. Manual comps are
              marked in purple on the map.
            </p>
            <form className="manual-comp-form" onSubmit={onAddManualComp}>
              <AddressInput
                value={manualAddress}
                onChange={setManualAddress}
                placeholder="456 Oak St, Atlanta, GA, 30303"
                name="manual-comp-address"
              />
              <button type="submit" disabled={manualLoading}>
                {manualLoading ? "Adding…" : "Add comp"}
              </button>
            </form>
            {manualError && <div className="error inline-error">{manualError}</div>}
            {!manualError && manualNotice && (
              <p className="muted manual-notice">{manualNotice}</p>
            )}
          </div>

          {manualCompRows.length > 0 && (
            <>
              <h2>Manually Added Comps ({manualCompRows.length})</h2>
              <p className="muted">
                Added by hand, included in the ARV by default. Uncheck to drop
                one from the calculation, or remove it entirely.
              </p>
              <CompTable
                kind="manual"
                rows={manualCompRows}
                excluded={excluded}
                onToggle={toggleComp}
                onRemove={removeManualComp}
              />
            </>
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
            {query?.propertyType}, ±1 bed/bath,{" "}
            {bandLabel
              ? `within ${bandLabel} of subject sqft`
              : "no size band (too few comps matched one)"}
            , 5 closest.{" "}
            {INCLUDE_ACTIVE_IN_CORE_ARV
              ? "These feed the ARV alongside active listings."
              : "These are the comps the ARV is calculated from."}{" "}
            Uncheck any comp to drop it from the calculation.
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
          <CompTable
            kind="sold"
            rows={soldComps}
            excluded={excluded}
            onToggle={toggleComp}
          />

          <h2>
            Active Listings ({activeListings.length})
            {listingsMeta?.radius != null && (
              <span className="muted">
                {" "}
                — found within {listingsMeta.radius} mi radius
              </span>
            )}
          </h2>
          <p className="muted">
            Asking prices, not sales.{" "}
            {INCLUDE_ACTIVE_IN_CORE_ARV
              ? "These are currently included in the ARV calculation."
              : "Market context only — these do not feed the ARV calculation. Unchecking one removes it from the map."}
          </p>
          <CompTable
            kind="active"
            rows={activeListings}
            excluded={excluded}
            onToggle={toggleComp}
          />

          {stats && (
            <>
              <h2>Show the math</h2>
              <div className="card">
                <p className="muted">
                  Using {stats.usedCount} comp
                  {stats.usedCount === 1 ? "" : "s"} —{" "}
                  {INCLUDE_ACTIVE_IN_CORE_ARV
                    ? `${includedSold.length} sold + ${includedActive.length} active`
                    : `${includedSold.length} sold (active listings excluded by configuration)`}
                  {includedManual.length > 0 &&
                    ` + ${includedManual.length} added by hand`}
                  {excludedCount > 0 &&
                    ` · ${excludedCount} comp${
                      excludedCount === 1 ? "" : "s"
                    } switched off manually`}
                  {soldFilter.droppedIncomplete + soldFilter.droppedSqft > 0 &&
                    ` · ${
                      soldFilter.droppedIncomplete + soldFilter.droppedSqft
                    } sale records were already excluded by the filters above`}
                </p>
                <p>
                  Median $/sqft: <strong>{fmtMoney(stats.medianPpsf)}</strong> ×{" "}
                  {fmtNum(stats.subjectSqft)} sqft ={" "}
                  <strong>{fmtMoney(stats.medianArv)}</strong>
                </p>
                <p>
                  Average $/sqft: <strong>{fmtMoney(stats.avgPpsf)}</strong> ×{" "}
                  {fmtNum(stats.subjectSqft)} sqft ={" "}
                  <strong>{fmtMoney(stats.averageArv)}</strong>
                </p>
                <p className="muted">
                  Median is the headline figure and the one passed to the MAO
                  step — it's less sensitive to a single unusual comp than the
                  average. Both update instantly as comps are toggled.
                </p>
                <p className="muted">
                  The sold comps are verified public sale records — each one has
                  a confirmed sale date and recorded sale price from the last 12
                  months. Where a comp has more than one recorded sale, both
                  price/date pairs are listed under its address.
                </p>
              </div>
            </>
          )}

          {maoHref && (
            <div className="rehab-banner">
              <div>
                Rehab: <strong>{fmtMoney(rehab)}</strong> · ARV (Median):{" "}
                <strong>{fmtMoney(stats.medianArv)}</strong>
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
