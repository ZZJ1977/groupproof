/* Lucian UX/UI Prompt #064 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#064 */
"use client";

import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/shared/lib/utils";
import "./EnvelopeSignup064.css";

export type EnvelopeAnimPhase = "idle" | "sealed" | "fly" | "sent";

export function EnvelopeStage064({
  phase,
  children,
}: {
  phase: EnvelopeAnimPhase;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "ux u064-stage",
        (phase === "sealed" || phase === "fly" || phase === "sent") && "sealed",
        phase === "fly" && "fly",
        phase === "sent" && "sent",
      )}
    >
      <div className="u064-art-wrap" aria-hidden="true">
        <div className="u064-art">
          <div className="u064-env">
            <span className="u064-clip">
              <span className="u064-back" />
              <span className="u064-letter">
                <i />
                <i />
                <i />
              </span>
            </span>
            <span className="u064-front" />
            <span className="u064-flap" />
            <span className="u064-badge">
              <svg viewBox="0 0 20 20">
                <path d="M5 10.5l3.5 3.5L15 7" />
              </svg>
            </span>
          </div>
        </div>
      </div>
      {children}
    </div>
  );
}

export function ResendRingButton064({
  secondsLeft,
  totalSeconds = 30,
  disabled = false,
  label,
  onClick,
}: {
  secondsLeft: number;
  totalSeconds?: number;
  disabled?: boolean;
  label: string;
  onClick: () => void;
}) {
  const locked = disabled || secondsLeft > 0;
  const progress =
    secondsLeft <= 0 || totalSeconds <= 0
      ? 1
      : Math.min(1, Math.max(0, (totalSeconds - secondsLeft) / totalSeconds));

  return (
    <button
      type="button"
      className="u064-b ghost u064-re"
      aria-disabled={locked ? "true" : "false"}
      disabled={locked}
      style={{ "--p": progress.toFixed(3) } as CSSProperties}
      onClick={() => {
        if (!locked) onClick();
      }}
    >
      {secondsLeft > 0 && (
        <svg className="u064-ring" viewBox="0 0 20 20" aria-hidden="true">
          <circle className="t" cx="10" cy="10" r="8" />
          <circle className="p" cx="10" cy="10" r="8" pathLength={100} />
        </svg>
      )}
      <span>{label}</span>
    </button>
  );
}
