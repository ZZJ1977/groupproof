/* Lucian UX/UI Prompt #264 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#264 */
"use client";

import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { cn } from "@/shared/lib/utils";
import { tr } from "@/shared/i18n/tr";
import "./EmailHelper264.css";

const SCHOOL_DOMAINS = ["student.must.edu.mo", "must.edu.mo"] as const;

function damerauLevenshtein(a: string, b: string): number {
  const d: number[][] = [];
  for (let i = 0; i <= a.length; i += 1) d[i] = [i];
  for (let j = 0; j <= b.length; j += 1) d[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      d[i][j] = Math.min(
        d[i - 1][j] + 1,
        d[i][j - 1] + 1,
        d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

function detectSchoolDomainTypo(domain: string): string | null {
  if (!domain || SCHOOL_DOMAINS.includes(domain as (typeof SCHOOL_DOMAINS)[number])) {
    return null;
  }
  if (!/\.[a-z]{2,}$/.test(domain)) return null;
  if (domain === "student.must.edu" || domain.startsWith("student.must.edu.")) {
    return "student.must.edu.mo";
  }
  if (domain === "must.edu" || (domain.startsWith("must.edu.") && domain !== "must.edu.mo")) {
    return "must.edu.mo";
  }
  let bestDomain: string | null = null;
  let bestDist = Infinity;
  for (const candidate of SCHOOL_DOMAINS) {
    const maxDist = candidate.length > 14 ? 3 : 2;
    const distance = damerauLevenshtein(domain, candidate);
    if (distance <= maxDist && distance < bestDist) {
      bestDist = distance;
      bestDomain = candidate;
    }
  }
  return bestDomain;
}

export const EmailHelper264 = forwardRef<
  HTMLInputElement,
  {
    id?: string;
    label: string;
    placeholder: string;
    value: string;
    onChange: (next: string) => void;
    readOnly?: boolean;
    hasError?: boolean;
    shakeNonce?: number;
  }
>(function EmailHelper264(
  { id, label, placeholder, value, onChange, readOnly = false, hasError = false, shakeNonce = 0 },
  forwardedRef,
) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [fixFlash, setFixFlash] = useState(false);
  const flashTimerRef = useRef<number | null>(null);

  useImperativeHandle(forwardedRef, () => inputRef.current as HTMLInputElement);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!shakeNonce || !inputRef.current) return;
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || typeof inputRef.current.animate !== "function") return;
    inputRef.current.animate(
      [
        { transform: "translateX(-6px)" },
        { transform: "translateX(5px)" },
        { transform: "none" },
      ],
      { duration: 300 },
    );
  }, [shakeNonce]);

  const analysis = useMemo(() => {
    const trimmed = value.trim();
    const atIdx = trimmed.indexOf("@");
    const localPart = atIdx >= 0 ? trimmed.slice(0, atIdx) : trimmed;
    const rawDomain = atIdx >= 0 ? trimmed.slice(atIdx + 1).toLowerCase() : "";
    const exactValid =
      atIdx > 0 &&
      /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(trimmed) &&
      SCHOOL_DOMAINS.includes(rawDomain as (typeof SCHOOL_DOMAINS)[number]);

    const typoTarget = atIdx > 0 ? detectSchoolDomainTypo(rawDomain) : null;
    const suggestedDomains =
      localPart.length > 0 && !exactValid && !typoTarget
        ? SCHOOL_DOMAINS.filter((d) => !rawDomain || d.startsWith(rawDomain))
        : [];

    let diffParts: { prefix: string; marked: string; suffix: string } | null = null;
    if (typoTarget) {
      let k = 0;
      while (k < typoTarget.length && typoTarget[k] === rawDomain[k]) k += 1;
      let e = 0;
      while (
        e < typoTarget.length - k &&
        typoTarget[typoTarget.length - 1 - e] === rawDomain[rawDomain.length - 1 - e]
      ) {
        e += 1;
      }
      diffParts = {
        prefix: `${trimmed.slice(0, atIdx + 1)}${typoTarget.slice(0, k)}`,
        marked: typoTarget.slice(k, typoTarget.length - e),
        suffix: typoTarget.slice(typoTarget.length - e),
      };
    }

    return {
      localPart,
      exactValid,
      typoTarget,
      fixTo: typoTarget ? `${trimmed.slice(0, atIdx + 1)}${typoTarget}` : "",
      diffParts,
      suggestedDomains,
      showChips: suggestedDomains.length > 0,
    };
  }, [value]);

  const triggerFixFlash = () => {
    setFixFlash(false);
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    window.requestAnimationFrame(() => {
      setFixFlash(true);
      flashTimerRef.current = window.setTimeout(() => setFixFlash(false), 520);
    });
  };

  const applyDomainChip = (domain: string) => {
    if (readOnly || !analysis.localPart) return;
    onChange(`${analysis.localPart}@${domain}`);
    triggerFixFlash();
    inputRef.current?.focus({ preventScroll: true });
  };

  const applyTypoFix = () => {
    if (readOnly || !analysis.fixTo) return;
    onChange(analysis.fixTo);
    triggerFixFlash();
    inputRef.current?.focus({ preventScroll: true });
  };

  return (
    <div
      className={cn(
        "ux u264-wrap",
        analysis.exactValid && !hasError && "is-ok",
        analysis.showChips && "is-at",
        Boolean(analysis.typoTarget) && "is-typo",
        hasError && "is-bad",
      )}
    >
      <label htmlFor={id} className="u264-lb">
        {label}
      </label>
      <div className="u264-fd">
        <input
          ref={inputRef}
          id={id}
          className={cn("u264-in", fixFlash && "is-fix")}
          type="email"
          inputMode="email"
          autoComplete="email"
          spellCheck={false}
          readOnly={readOnly}
          aria-invalid={hasError || undefined}
          placeholder={placeholder}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        <svg className="u264-ck" viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="10" cy="10" r="10" />
          <path d="M6 10.3l2.6 2.6L14 7.5" />
        </svg>
      </div>

      <div className="u264-dms" role="group" aria-label={tr("学校邮箱后缀快捷补全")}>
        <div>
          {SCHOOL_DOMAINS.map((domain, idx) => {
            const visible = analysis.suggestedDomains.includes(domain);
            if (!visible) return null;
            return (
              <button
                key={domain}
                type="button"
                className="u264-dm"
                style={{ transitionDelay: `${idx * 0.04}s` }}
                disabled={readOnly}
                onClick={() => applyDomainChip(domain)}
              >
                @{domain}
              </button>
            );
          })}
        </div>
      </div>

      <div className="u264-fx-shell">
        <div>
          <button
            type="button"
            className="u264-fx"
            tabIndex={analysis.typoTarget ? 0 : -1}
            onClick={applyTypoFix}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M8 1.5L15 14H1z" fill="currentColor" />
              <path d="M8 6v3.5M8 11.6v.4" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
            <span>
              {tr("你是不是想输入")}{" "}
              <b className="u264-sg">
                {analysis.diffParts ? (
                  <>
                    {analysis.diffParts.prefix}
                    <mark>{analysis.diffParts.marked}</mark>
                    {analysis.diffParts.suffix}
                  </>
                ) : null}
              </b>
              ?
            </span>
          </button>
        </div>
      </div>
    </div>
  );
});
