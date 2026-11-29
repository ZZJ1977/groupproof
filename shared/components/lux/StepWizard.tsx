/* Lucian UX/UI Prompt #042 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#042 */
"use client";

import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { cn } from "@/shared/lib/utils";
import "./StepWizard.css";

export type StepStatus = "done" | "current" | "todo" | "optional";

export interface StepItem {
  id: string;
  label: string;
  /** Explicit visual state; defaults to comparing index with activeIndex. */
  status?: StepStatus;
  /** Whether this step is the active/current page or step (applies .cur + aria-current="step"). */
  isCurrent?: boolean;
  /** Optional href to render the step as a Next.js Link. */
  href?: string;
  /** Override clickability when onStepSelect is supplied. */
  clickable?: boolean;
  /** Optional custom aria-label for assistive technology. */
  ariaLabel?: string;
}

export interface StepWizardProps {
  steps: StepItem[];
  activeIndex?: number;
  ariaLabel: string;
  /** Explicit progress bar ratio in [0, 1]; defaults to activeIndex / (steps.length - 1). */
  progressRatio?: number;
  onStepSelect?: (index: number, step: StepItem) => void;
  compact?: boolean;
  className?: string;
  /** Hide step list from AT when paired with a separate semantic stage list. */
  decorative?: boolean;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function StepCheckSvg() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.5 8.4l3 3 6-6.4" />
    </svg>
  );
}

export function StepWizard({
  steps,
  activeIndex = 0,
  ariaLabel,
  progressRatio,
  onStepSelect,
  compact = false,
  className,
  decorative = false,
}: StepWizardProps) {
  const count = Math.max(steps.length, 1);
  const ratio = clamp01(
    progressRatio !== undefined
      ? progressRatio
      : count > 1
        ? activeIndex / (count - 1)
        : 0,
  );

  const lineStyle = {
    "--p": ratio.toFixed(3),
  } as CSSProperties;

  const listStyle = {
    "--n": count,
  } as CSSProperties;

  return (
    <div
      className={cn("ux u042", compact && "u042-compact", className)}
      aria-hidden={decorative || undefined}
    >
      <ol
        className="u042-steps"
        style={listStyle}
        aria-label={decorative ? undefined : ariaLabel}
      >
        <li className="u042-line" aria-hidden="true" style={lineStyle}>
          <i />
        </li>
        {steps.map((step, index) => {
          const derivedStatus: StepStatus =
            step.status ??
            (index < activeIndex
              ? "done"
              : index === activeIndex
                ? "current"
                : "todo");
          const isDone = derivedStatus === "done";
          const isCurrent = step.isCurrent ?? (derivedStatus === "current" || index === activeIndex);
          const canSelect = Boolean(onStepSelect) && (step.clickable ?? isDone);

          const dotClass = cn("u042-dot", isDone && "done", isCurrent && "cur");
          const dotInner = (
            <>
              <span>{index + 1}</span>
              <StepCheckSvg />
            </>
          );

          const defaultAriaLabel =
            step.ariaLabel ??
            `${index + 1}. ${step.label}`;

          if (step.href) {
            return (
              <li
                key={step.id}
                className={cn("u042-st", isDone && "done", isCurrent && "cur")}
              >
                <Link
                  href={step.href}
                  className="u042-link-step"
                  aria-current={isCurrent ? "step" : undefined}
                  aria-label={defaultAriaLabel}
                  tabIndex={decorative ? -1 : undefined}
                >
                  <span className={dotClass} aria-hidden="true">
                    {dotInner}
                  </span>
                  <small className="u042-label">{step.label}</small>
                </Link>
              </li>
            );
          }

          return (
            <li
              key={step.id}
              className={cn("u042-st", isDone && "done", isCurrent && "cur")}
            >
              {canSelect ? (
                <button
                  type="button"
                  className={dotClass}
                  aria-current={isCurrent ? "step" : undefined}
                  aria-label={defaultAriaLabel}
                  onClick={() => onStepSelect?.(index, step)}
                >
                  {dotInner}
                </button>
              ) : (
                <span
                  className={dotClass}
                  aria-current={isCurrent ? "step" : undefined}
                  aria-label={decorative ? undefined : defaultAriaLabel}
                >
                  {dotInner}
                </span>
              )}
              <small className="u042-label">{step.label}</small>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export interface StepPaneProps {
  step: number;
  children: ReactNode;
  className?: string;
  viewClassName?: string;
}

/** Directional slide wrapper matching Lucian #042 (±40% -> 0) with auto height. */
export function StepPane({ step, children, className, viewClassName }: StepPaneProps) {
  const prevStepRef = useRef<number>(step);
  const dir: "init" | "next" | "prev" =
    step > prevStepRef.current
      ? "next"
      : step < prevStepRef.current
        ? "prev"
        : "init";

  useEffect(() => {
    prevStepRef.current = step;
  }, [step]);

  return (
    <div className={cn("u042-view", viewClassName)}>
      <div key={step} className={cn("u042-pane on", className)} data-dir={dir}>
        {children}
      </div>
    </div>
  );
}

export function StepSuccessBadge({ className }: { className?: string }) {
  return (
    <span className={cn("u042-big", className)} aria-hidden="true">
      <svg viewBox="0 0 34 34">
        <path d="M9 17.5l5.5 5.5L25.5 12" />
      </svg>
    </span>
  );
}
