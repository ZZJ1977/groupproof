/* Lucian UX/UI Prompt #403 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#403 */
"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useUiText } from "@/shared/i18n/use-ui-text";
import { cn } from "@/shared/lib/utils";
import "./LoginForm403.css";

export interface LoginForm403Props {
  identifier: string;
  password: string;
  onIdentifierChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  identifierLabel: string;
  identifierPlaceholder?: string;
  passwordLabel: string;
  submitLabel: string;
  busyLabel?: string;
  successLabel?: string;
  state: "idle" | "pending" | "success";
  disabled?: boolean;
  hasError?: boolean;
  shakeNonce?: number;
  errorSlot?: ReactNode;
  className?: string;
}

export function LoginForm403({
  identifier,
  password,
  onIdentifierChange,
  onPasswordChange,
  onSubmit,
  identifierLabel,
  identifierPlaceholder,
  passwordLabel,
  submitLabel,
  busyLabel,
  successLabel,
  state,
  disabled = false,
  hasError = false,
  shakeNonce = 0,
  errorSlot,
  className,
}: LoginForm403Props) {
  const tr = useUiText();
  const baseId = useId();
  const idInputId = `${baseId}-identifier`;
  const pwInputId = `${baseId}-password`;
  const errorId = `${baseId}-error`;

  const idInputRef = useRef<HTMLInputElement>(null);
  const pwInputRef = useRef<HTMLInputElement>(null);
  const shakeRafRef = useRef<number | null>(null);

  const [focusedField, setFocusedField] = useState<"id" | "pw" | null>(null);
  const [autofilled, setAutofilled] = useState({ id: false, pw: false });
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrorVisible, setFieldErrorVisible] = useState(false);
  const [shaking, setShaking] = useState(false);

  const isBusy = state === "pending";
  const isOk = state === "success";

  // Sync :-webkit-autofill state so floating labels never collide with browser-filled text
  useEffect(() => {
    const syncAutofill = () => {
      const check = (el: HTMLInputElement | null) => {
        if (!el) return false;
        try {
          return el.matches(":-webkit-autofill") || el.value.length > 0;
        } catch {
          return el.value.length > 0;
        }
      };
      setAutofilled({
        id: check(idInputRef.current),
        pw: check(pwInputRef.current),
      });
    };

    syncAutofill();
    const t1 = window.setTimeout(syncAutofill, 120);
    const t2 = window.setTimeout(syncAutofill, 450);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [identifier, password]);

  // Trigger #403 shake + sweeping red underline whenever a submit error arrives (even consecutively)
  useEffect(() => {
    if (!hasError || shakeNonce === 0) {
      setFieldErrorVisible(hasError);
      return;
    }

    setFieldErrorVisible(true);
    setFocusedField(null);
    if (shakeRafRef.current !== null) {
      cancelAnimationFrame(shakeRafRef.current);
      shakeRafRef.current = null;
    }
    setShaking(false);
    shakeRafRef.current = requestAnimationFrame(() => {
      shakeRafRef.current = null;
      setShaking(true);
    });
  }, [hasError, shakeNonce]);

  useEffect(() => {
    return () => {
      if (shakeRafRef.current !== null) {
        cancelAnimationFrame(shakeRafRef.current);
      }
    };
  }, []);

  const idUp = focusedField === "id" || identifier.length > 0 || autofilled.id;
  const pwUp = focusedField === "pw" || password.length > 0 || autofilled.pw;
  const describedBy = fieldErrorVisible && errorSlot ? errorId : undefined;

  const liveStatus = isBusy
    ? (busyLabel ?? submitLabel)
    : isOk
      ? (successLabel ?? tr("登录成功"))
      : "";

  const handleIdentifierInput = (next: string) => {
    if (fieldErrorVisible) {
      setFieldErrorVisible(false);
      setShaking(false);
    }
    onIdentifierChange(next);
  };

  const handlePasswordInput = (next: string) => {
    if (fieldErrorVisible) {
      setFieldErrorVisible(false);
      setShaking(false);
    }
    onPasswordChange(next);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    if (isBusy || isOk || disabled) {
      event.preventDefault();
      return;
    }
    setFocusedField(null);
    onSubmit(event);
  };

  return (
    <div className={cn("ux u403", className)}>
      <form className="u403-form" onSubmit={handleSubmit} noValidate>
        <div
          className={cn(
            "u403-f",
            idUp && "is-up",
            focusedField === "id" && "is-f",
            fieldErrorVisible && "is-err",
            shaking && "is-shake",
          )}
          onAnimationEnd={() => setShaking(false)}
        >
          <input
            ref={idInputRef}
            id={idInputId}
            className="u403-in"
            type="text"
            inputMode="email"
            autoComplete="username"
            spellCheck={false}
            value={identifier}
            placeholder={identifierPlaceholder}
            onFocus={() => setFocusedField("id")}
            onBlur={() => setFocusedField((cur) => (cur === "id" ? null : cur))}
            onChange={(event) => handleIdentifierInput(event.target.value)}
            aria-invalid={fieldErrorVisible ? true : undefined}
            aria-describedby={describedBy}
          />
          <label htmlFor={idInputId}>{identifierLabel}</label>
        </div>

        <div
          className={cn(
            "u403-f u403-pw",
            pwUp && "is-up",
            focusedField === "pw" && "is-f",
            fieldErrorVisible && "is-err",
            shaking && "is-shake",
          )}
          onAnimationEnd={() => setShaking(false)}
        >
          <input
            ref={pwInputRef}
            id={pwInputId}
            className="u403-in"
            type={showPassword ? "text" : "password"}
            autoComplete="current-password"
            value={password}
            onFocus={() => setFocusedField("pw")}
            onBlur={() => setFocusedField((cur) => (cur === "pw" ? null : cur))}
            onChange={(event) => handlePasswordInput(event.target.value)}
            aria-invalid={fieldErrorVisible ? true : undefined}
            aria-describedby={describedBy}
          />
          <label htmlFor={pwInputId}>{passwordLabel}</label>
          <button
            type="button"
            className="u403-eye"
            aria-label={showPassword ? tr("隐藏密码") : tr("显示密码")}
            aria-pressed={showPassword}
            onClick={() => setShowPassword((prev) => !prev)}
          >
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <g className="lid">
                <path d="M2 10s3-5.2 8-5.2S18 10 18 10s-3 5.2-8 5.2S2 10 2 10z" />
                <circle cx="10" cy="10" r="2.4" />
              </g>
              <g className="lash">
                <path d="M3 10.4c2 2.4 4.4 3.4 7 3.4s5-1 7-3.4M6 13l-1 1.6M10 14v1.8M14 13l1 1.6" />
              </g>
            </svg>
          </button>
        </div>

        {errorSlot && (
          <div id={errorId} className="u403-error-slot">
            {errorSlot}
          </div>
        )}

        <button
          type="submit"
          className={cn(
            "u403-go gp-rainbow-ring",
            isBusy && "is-busy",
            isOk && "is-ok",
          )}
          disabled={disabled}
          aria-busy={isBusy || undefined}
          aria-label={isOk ? (successLabel ?? tr("登录成功")) : submitLabel}
        >
          <span>{submitLabel}</span>
          <i aria-hidden="true" />
          <svg viewBox="0 0 22 22" aria-hidden="true">
            <path d="M5.5 11.5l4 4L17 7.5" />
          </svg>
        </button>
      </form>
      <p className="u403-live" role="status" aria-live="polite">
        {liveStatus}
      </p>
    </div>
  );
}
