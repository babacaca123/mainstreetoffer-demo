"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";

// Below this the query is too vague to suggest anything useful, and asking
// would just be noise on every keystroke of "123 ".
const MIN_QUERY = 4;
// Long enough that a fast typist makes one request per word, short enough
// that the list feels like it's keeping up.
const DEBOUNCE_MS = 250;

/**
 * Address field with live suggestions from /api/address-suggest.
 *
 * Browser autofill is switched off deliberately: the useful list here is
 * "addresses that exist", not "addresses this browser has seen before". The
 * suggestions are advisory — a typed address that was never picked from the
 * list is still accepted, and is validated server-side on submit either way.
 */
export default function AddressInput({
  value,
  onChange,
  placeholder,
  required = false,
  name = "address-search",
  autoFocus = false,
}) {
  const [suggestions, setSuggestions] = useState([]);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [loading, setLoading] = useState(false);
  const wrapRef = useRef(null);
  // Picking a suggestion writes it into `value`, which would otherwise look
  // like typing and immediately re-open the list under the cursor.
  const skipNextQuery = useRef(false);
  const listId = useId();

  useEffect(() => {
    if (skipNextQuery.current) {
      skipNextQuery.current = false;
      return;
    }

    const q = (value || "").trim();
    if (q.length < MIN_QUERY) {
      setSuggestions([]);
      setOpen(false);
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(
          `/api/address-suggest?q=${encodeURIComponent(q)}`,
          { signal: controller.signal }
        );
        const json = await res.json();
        const list = json.suggestions || [];
        setSuggestions(list);
        setActiveIndex(-1);
        setOpen(list.length > 0);
      } catch {
        // Superseded by a newer keystroke, or the network is down. Either
        // way the field keeps working as a plain text input.
      } finally {
        setLoading(false);
      }
    }, DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [value]);

  // Clicking anywhere else dismisses the list.
  useEffect(() => {
    if (!open) return;
    const onDocMouseDown = (e) => {
      if (!wrapRef.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", onDocMouseDown);
    return () => document.removeEventListener("mousedown", onDocMouseDown);
  }, [open]);

  const select = useCallback(
    (s) => {
      skipNextQuery.current = true;
      onChange(s.label);
      setOpen(false);
      setSuggestions([]);
      setActiveIndex(-1);
    },
    [onChange]
  );

  const onKeyDown = (e) => {
    if (!open || !suggestions.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => (i + 1) % suggestions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => (i <= 0 ? suggestions.length - 1 : i - 1));
    } else if (e.key === "Enter") {
      // Only swallow the Enter when it's choosing something — otherwise it
      // must still submit the form.
      if (activeIndex >= 0) {
        e.preventDefault();
        select(suggestions[activeIndex]);
      }
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  };

  return (
    <div className="address-field" ref={wrapRef}>
      <input
        type="text"
        name={name}
        required={required}
        autoFocus={autoFocus}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        onFocus={() => suggestions.length > 0 && setOpen(true)}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={
          activeIndex >= 0 ? `${listId}-opt-${activeIndex}` : undefined
        }
        // Suppress the browser's own history dropdown and the password
        // managers that latch onto address fields.
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        data-lpignore="true"
        data-1p-ignore=""
      />
      {loading && <span className="suggest-spinner" aria-hidden="true" />}
      {open && suggestions.length > 0 && (
        <ul className="address-suggestions" id={listId} role="listbox">
          {suggestions.map((s, i) => (
            <li
              key={`${s.source}-${s.label}`}
              id={`${listId}-opt-${i}`}
              role="option"
              aria-selected={i === activeIndex}
              className={i === activeIndex ? "is-active" : undefined}
              // mousedown, not click: the input's blur would close the list
              // before a click ever landed.
              onMouseDown={(e) => {
                e.preventDefault();
                select(s);
              }}
              onMouseEnter={() => setActiveIndex(i)}
            >
              <span>{s.label}</span>
              {s.source === "census" && (
                <span className="suggest-badge" title="US Census address record">
                  verified
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
