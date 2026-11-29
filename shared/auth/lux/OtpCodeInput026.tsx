/* Lucian UX/UI Prompt #026 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#026 */
"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type CSSProperties } from "react";
import { cn } from "@/shared/lib/utils";
import "./OtpCodeInput026.css";

export const OtpCodeInput026 = forwardRef<
  HTMLInputElement,
  {
    value: string;
    onChange: (next: string) => void;
    onComplete?: (code: string) => void;
    ariaLabel: string;
    readOnly?: boolean;
    status?: "idle" | "checking" | "ok" | "bad";
    badNonce?: number;
  }
>(function OtpCodeInput026(
  { value, onChange, onComplete, ariaLabel, readOnly = false, status = "idle", badNonce = 0 },
  forwardedRef,
) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [focused, setFocused] = useState(false);
  const [shakeActive, setShakeActive] = useState(false);
  const [cellKeys, setCellKeys] = useState<[number, number, number, number, number, number]>([
    0, 0, 0, 0, 0, 0,
  ]);
  const prevValueRef = useRef(value);
  const shakeTimerRef = useRef<number | null>(null);

  useImperativeHandle(forwardedRef, () => inputRef.current as HTMLInputElement);

  useEffect(() => {
    const prev = prevValueRef.current;
    if (prev !== value) {
      setCellKeys((keys) => {
        const next = [...keys] as [number, number, number, number, number, number];
        for (let i = 0; i < 6; i += 1) {
          if ((value[i] || "") && value[i] !== prev[i]) {
            next[i] += 1;
          }
        }
        return next;
      });
      prevValueRef.current = value;
    }
  }, [value]);

  useEffect(() => {
    if (!badNonce) return;
    setShakeActive(true);
    if (shakeTimerRef.current !== null) window.clearTimeout(shakeTimerRef.current);
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    shakeTimerRef.current = window.setTimeout(
      () => {
        setShakeActive(false);
        onChange("");
        inputRef.current?.focus({ preventScroll: true });
      },
      reduced ? 400 : 760,
    );
    return () => {
      if (shakeTimerRef.current !== null) window.clearTimeout(shakeTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [badNonce]);

  const activeCellIdx = Math.min(value.length, 5);

  const renderCell = (idx: number) => {
    const ch = value[idx] || "";
    const isCur = focused && !readOnly && status !== "ok" && idx === activeCellIdx;
    return (
      <span
        key={idx}
        style={{ "--i": idx } as CSSProperties}
        className={cn("u026-c", Boolean(ch) && "has", isCur && "cur")}
        aria-hidden="true"
      >
        {ch ? <span key={`${idx}-${cellKeys[idx]}`}>{ch}</span> : null}
      </span>
    );
  };

  return (
    <div
      className={cn(
        "ux u026-box",
        status === "checking" && "is-check",
        status === "ok" && "is-ok",
        (status === "bad" || shakeActive) && "is-bad",
      )}
    >
      <div
        className="u026-row"
        onClick={() => {
          inputRef.current?.focus({ preventScroll: true });
        }}
      >
        {renderCell(0)}
        {renderCell(1)}
        {renderCell(2)}
        <i className="sep" aria-hidden="true" />
        {renderCell(3)}
        {renderCell(4)}
        {renderCell(5)}
        <input
          ref={inputRef}
          className="u026-real"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          readOnly={readOnly}
          aria-label={ariaLabel}
          value={value}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(event) => {
            if (readOnly) return;
            const cleaned = event.target.value.replace(/\D/g, "").slice(0, 6);
            onChange(cleaned);
            if (cleaned.length === 6 && onComplete) {
              onComplete(cleaned);
            }
          }}
        />
      </div>
    </div>
  );
});
