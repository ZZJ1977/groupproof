/* Lucian UX/UI Prompt #022 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#022 */
"use client";

import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { cn } from "@/shared/lib/utils";
import "./OkBurstConfirm022.css";

const BURST_SPOKES = [
  { a: "0deg", c: "#246BFA", c2: "#38BDF8" },
  { a: "51deg", c: "#8B6CFF", c2: "#60A5FA" },
  { a: "103deg", c: "#22C3A6", c2: "#FFB547" },
  { a: "154deg", c: "#3D8BFF", c2: "#8B6CFF" },
  { a: "206deg", c: "#10B981", c2: "#38BDF8" },
  { a: "257deg", c: "#60A5FA", c2: "#246BFA" },
  { a: "309deg", c: "#3D8BFF", c2: "#22C3A6" },
] as const;

export function OkBurstConfirm022({
  ariaLabel,
  disabled = false,
  onConfirmed,
}: {
  ariaLabel: string;
  disabled?: boolean;
  onConfirmed: () => void;
}) {
  const rawId = useId().replace(/:/g, "");
  const gradId = `u022-g-${rawId}`;
  const [on, setOn] = useState(false);
  const [popping, setPopping] = useState(false);
  const timersRef = useRef<number[]>([]);
  const btnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const focusTimer = window.setTimeout(() => {
      btnRef.current?.focus({ preventScroll: true });
    }, 40);
    return () => {
      window.clearTimeout(focusTimer);
      timersRef.current.forEach((id) => window.clearTimeout(id));
      timersRef.current = [];
    };
  }, []);

  const handlePress = () => {
    if (disabled || on) return;
    setOn(true);
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reduced) {
      setPopping(true);
      timersRef.current.push(
        window.setTimeout(() => {
          setPopping(false);
        }, 860),
      );
    }
    timersRef.current.push(
      window.setTimeout(
        () => {
          onConfirmed();
        },
        reduced ? 60 : 620,
      ),
    );
  };

  return (
    <div className={cn("ux u022", on && "is-on", popping && "is-pop")}>
      <button
        ref={btnRef}
        type="button"
        data-testid="student-id-ok-burst-btn"
        className="u022-btn gp-rainbow-ring"
        aria-pressed={on}
        aria-label={ariaLabel}
        disabled={disabled || on}
        onClick={handlePress}
      >
        <span className="u022-ring" aria-hidden="true" />
        {BURST_SPOKES.map((spoke) => (
          <span
            key={spoke.a}
            className="u022-dot"
            style={
              {
                "--a": spoke.a,
                "--c": spoke.c,
                "--c2": spoke.c2,
              } as CSSProperties
            }
            aria-hidden="true"
          >
            <i />
            <i />
          </span>
        ))}
        <span className="u022-emblem" aria-hidden="true">
          <svg viewBox="0 0 68 68">
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#60A5FA" />
                <stop offset="1" stopColor="#246BFA" />
              </linearGradient>
            </defs>
            <circle className="u022-f" cx="34" cy="34" r="29" style={{ fill: `url(#${gradId})` }} />
            <circle className="u022-o" cx="34" cy="34" r="29" />
            <text
              x="34"
              y="35.5"
              textAnchor="middle"
              dominantBaseline="central"
              className="u022-tx-o"
            >
              OK
            </text>
          </svg>
        </span>
      </button>
    </div>
  );
}
