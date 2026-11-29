"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { ArrowRight, BadgeCheck, GraduationCap, LockKeyhole, Mail, ShieldCheck, UserRound } from "lucide-react";
import { Feedback } from "@/shared/components/common";
import { LanguageSwitcher } from "@/shared/components/language-switcher";
import { Button } from "@/shared/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/shared/components/ui/dialog";
import { Input } from "@/shared/components/ui/input";
import { ApiError, authClient, type RegistrationProfileDTO } from "@/shared/auth/auth-client";
import { OkBurstConfirm022 } from "@/shared/auth/lux/OkBurstConfirm022";
import { StepWizard } from "@/shared/components/lux/StepWizard";
import { useUiText } from "@/shared/i18n/use-ui-text";

function expired(error: unknown) {
  return error instanceof ApiError && [400, 401, 403, 404, 409, 410].includes(error.status);
}

function resolveIdentityFromEmail(profile: RegistrationProfileDTO): "student" | "teacher" {
  const normalized = profile.email.trim().toLowerCase();
  const atIdx = normalized.lastIndexOf("@");
  const domain = atIdx >= 0 ? normalized.slice(atIdx + 1) : "";
  if (domain === "student.must.edu.mo") return "student";
  if (profile.allowedIdentities.includes("teacher") && !profile.allowedIdentities.includes("student")) {
    return "teacher";
  }
  if (profile.allowedIdentities.includes("student")) return "student";
  return "teacher";
}

function extractEmailLocalPart(email: string): string {
  const trimmed = email.trim();
  const atIdx = trimmed.indexOf("@");
  return atIdx > 0 ? trimmed.slice(0, atIdx).trim() : "";
}

const pageWidth = "mx-auto w-full max-w-[1160px] px-4 sm:px-8";
const sectionPadding = "px-5 py-6 sm:px-8 sm:py-8 lg:px-9 lg:py-9";
const field = "flex min-w-0 flex-col gap-2 text-sm font-medium text-[var(--gp-ink-soft)]";
const control = "h-12 w-full rounded-lg px-3.5 text-sm";

export function RegistrationProfilePage({ txId, returnTo }: { txId: string | null; returnTo: string | null }) {
  const t = useTranslations("registrationProfile");
  const tr = useUiText();
  const loginHref = returnTo ? `/login?returnTo=${encodeURIComponent(returnTo)}` : "/login";
  const profile = useQuery({
    queryKey: ["verified-registration", txId],
    queryFn: ({ signal }) => authClient.registrationProfile(txId!, signal),
    enabled: txId !== null,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });

  return (
    <div className="min-h-screen bg-[var(--gp-canvas)]">
      <header className="border-b border-border bg-white">
        <div className={`${pageWidth} flex min-h-16 items-center justify-between gap-3`}>
          <Link href={loginHref} className="text-xl font-bold tracking-tight">GroupProof</Link>
          <LanguageSwitcher compact />
        </div>
      </header>
      <main className={`${pageWidth} pb-12 pt-8 sm:pt-12`}>
        <StepWizard
          className="mb-6 max-w-xl"
          ariaLabel={t("title")}
          activeIndex={1}
          steps={[
            { id: "verified", label: t("verified"), status: "done" },
            { id: "profile", label: t("title"), status: "current" },
            { id: "workspace", label: tr("进入工作台"), status: "todo" },
          ]}
        />
        <div className="mb-7 sm:mb-9">
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{t("title")}</h1>
          <p className="mt-3 max-w-prose text-sm leading-6 text-[var(--gp-ink-soft)] sm:text-base">{t("description")}</p>
        </div>
        {txId && profile.data && !profile.isError ? (
          <RegistrationProfileForm key={txId} txId={txId} profile={profile.data} loginHref={loginHref} returnTo={returnTo} />
        ) : (
          <div className="rounded-xl border border-border bg-white p-5 sm:p-7">
            {txId && profile.isPending ? (
              <p role="status" className="text-[var(--gp-ink-soft)]">{t("loading")}</p>
            ) : !txId || expired(profile.error) ? (
              <><Feedback tone="warning">{t("expired")}</Feedback><Link className="gp-link mt-4 inline-block" href={loginHref}>{t("backToLogin")}</Link></>
            ) : (
              <><Feedback tone="error">{t("unavailable")}</Feedback><Button className="mt-4" variant="outline" onClick={() => void profile.refetch()}>{t("retry")}</Button></>
            )}
          </div>
        )}
      </main>
    </div>
  );
}

type PendingRegistrationPayload = {
  name: string;
  requestedIdentity: "student" | "teacher";
  studentId?: string;
  college: string;
  password: string;
  confirmPassword: string;
};

function RegistrationProfileForm({ txId, profile, loginHref, returnTo }: {
  txId: string;
  profile: RegistrationProfileDTO;
  loginHref: string;
  returnTo: string | null;
}) {
  const t = useTranslations("registrationProfile");
  const profileText = useTranslations("account.profile");
  const tr = useUiText();
  const identity = resolveIdentityFromEmail(profile);
  const identityMatchesEmail = profile.allowedIdentities.includes(identity);
  const [studentId, setStudentId] = useState(() =>
    identity === "student" ? extractEmailLocalPart(profile.email) : "",
  );
  const [showPassword, setShowPassword] = useState(false);
  const [pending, setPending] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmPayload, setConfirmPayload] = useState<PendingRegistrationPayload | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const studentIdInputRef = useRef<HTMLInputElement>(null);
  const focusField = useRef<string | null>(null);

  useEffect(() => {
    if (pending || !focusField.current) return;
    const input = formRef.current?.elements.namedItem(focusField.current);
    focusField.current = null;
    if (input instanceof HTMLElement) input.focus();
  }, [pending, errors]);

  const clearField = (fieldName: string) => {
    setErrors((current) => ({ ...current, [fieldName]: "", ...(fieldName === "password" ? { confirmPassword: "" } : {}) }));
    setNotice(null);
  };

  const errorFor = (fieldName: string) => {
    const code = errors[fieldName];
    if (!code) return null;
    const message = t.has(code) ? t(code) : profileText.has(`errors.${code}`) ? profileText(`errors.${code}`) : t("invalidField");
    return <span id={`${fieldName}-error`} className="text-sm font-normal text-[var(--gp-danger)]">{message}</span>;
  };

  const invalidProps = (fieldName: string, hint?: string) => ({
    "aria-invalid": errors[fieldName] ? true : undefined,
    "aria-describedby": [hint, errors[fieldName] ? `${fieldName}-error` : null].filter(Boolean).join(" ") || undefined,
  });

  const executeRegistration = async (payload: PendingRegistrationPayload) => {
    if (pending || blocked) return;
    setConfirmPayload(null);
    setPending(true);
    try {
      const session = await authClient.completeEmailRegistration(txId, payload);
      if ("status" in session) {
        setNotice(t("alreadyCompleted"));
        setBlocked(true);
        return;
      }
      const next = session.accountState === "active" && session.sessionScope === "full"
        ? returnTo ?? "/home" : "/account/status";
      window.location.replace(next);
    } catch (error) {
      if (error instanceof ApiError && error.code === "EMAIL_CONFLICT") {
        setNotice(t("emailTaken"));
        setBlocked(true);
      } else if (error instanceof ApiError && Object.keys(error.fieldErrors).length) {
        setErrors(error.fieldErrors);
        setNotice(t("checkFields"));
        focusField.current = Object.keys(error.fieldErrors)[0];
      } else if (expired(error)) {
        setNotice(t("expired"));
        setBlocked(true);
      } else {
        setNotice(t("unavailable"));
      }
    } finally {
      setPending(false);
    }
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || blocked || !identityMatchesEmail) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const value = (name: string) => String(fields.get(name) ?? "");
    const nameVal = value("name").trim();
    const password = value("password");
    const confirmPassword = value("confirmPassword");
    const trimmedStudentId = studentId.trim();

    setNotice(null);
    setErrors({});
    if (!nameVal) {
      setErrors({ name: "invalid_name" });
      form.querySelector<HTMLInputElement>('input[name="name"]')?.focus();
      return;
    }
    if (identity === "student" && !trimmedStudentId) {
      setErrors({ studentId: "student_id_required" });
      studentIdInputRef.current?.focus();
      return;
    }
    if (password.length < 8) {
      setErrors({ password: "password_policy" });
      form.querySelector<HTMLInputElement>('input[name="password"]')?.focus();
      return;
    }
    if (password !== confirmPassword) {
      setErrors({ confirmPassword: "password_mismatch" });
      form.querySelector<HTMLInputElement>("#signup-confirm-password")?.focus();
      return;
    }

    const payload: PendingRegistrationPayload = {
      name: nameVal,
      requestedIdentity: identity,
      studentId: identity === "student" ? trimmedStudentId : undefined,
      college: value("college"),
      password,
      confirmPassword,
    };

    if (identity === "student") {
      setConfirmPayload(payload);
      return;
    }
    await executeRegistration(payload);
  };

  return (
    <>
      <form ref={formRef} onSubmit={submit} className="gp-rainbow-ring overflow-hidden rounded-2xl border border-border bg-white shadow-sm">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-slate-50 px-5 py-4 sm:px-8 sm:py-5 lg:px-9">
          <span className="hidden size-10 shrink-0 place-items-center rounded-lg bg-[var(--gp-action-soft)] text-primary sm:grid"><Mail size={20} aria-hidden="true" /></span>
          <div className="min-w-0 flex-1 basis-52">
            <label htmlFor="signup-school-email" className="mb-1 block text-sm font-medium text-[var(--gp-ink-soft)]">{t("schoolEmail")}</label>
            <input id="signup-school-email" type="email" readOnly autoComplete="username" value={profile.email}
              className="w-full rounded-sm bg-transparent text-sm font-semibold focus-visible:outline-2 focus-visible:outline-primary" />
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-md bg-teal-50 px-2.5 py-1 text-xs font-medium text-[var(--gp-success)]"><BadgeCheck size={15} aria-hidden="true" />{t("verified")}</span>
        </div>

        <div className="grid lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <div className={`${sectionPadding} min-w-0 border-b border-border lg:border-r lg:border-b-0`}>
            <fieldset className="min-w-0" disabled={pending || blocked}>
              <legend className="mb-5 flex items-center gap-2.5 text-lg font-semibold sm:mb-6"><UserRound size={20} className="text-primary" aria-hidden="true" />{t("identitySection")}</legend>
              <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2 sm:gap-y-6">
                <label className={field}>
                  <span id="signup-name-label">{t("name")}</span>
                  <Input name="name" aria-labelledby="signup-name-label" autoComplete="name" maxLength={80} required className={control} onChange={() => clearField("name")} {...invalidProps("name")} />
                  {errorFor("name")}
                </label>

                <div className={field}>
                  <span id="signup-identity-label">{t("identity")}</span>
                  <input type="hidden" name="requestedIdentity" value={identity} />
                  <div
                    role="status"
                    aria-labelledby="signup-identity-label"
                    data-testid="signup-identity-readonly"
                    data-identity={identity}
                    className={`${control} flex items-center justify-between gap-2 border border-[#cfe0fc] bg-[#f5f9ff] font-semibold text-[#14213b]`}
                  >
                    <span className="inline-flex items-center gap-2 truncate">
                      {identity === "student" ? (
                        <GraduationCap size={17} className="shrink-0 text-[#246bfa]" aria-hidden="true" />
                      ) : (
                        <ShieldCheck size={17} className="shrink-0 text-[#246bfa]" aria-hidden="true" />
                      )}
                      <span>{t(identity)}</span>
                    </span>
                    <span className="shrink-0 rounded-full bg-[#e3edff] px-2.5 py-0.5 text-[11px] font-medium text-[#1d4ed8]">
                      {tr("按邮箱自动识别")}
                    </span>
                  </div>
                  {!identityMatchesEmail && (
                    <span id="signup-identity-email-note" role="alert" className="text-sm font-normal leading-6 text-[var(--gp-danger)]">
                      {t("identityEmailMismatch", { identity: t(identity) })}{" "}
                      <Link href={loginHref} className="gp-link underline">{t("changeSchoolEmail")}</Link>
                    </span>
                  )}
                  {errorFor("requestedIdentity")}
                </div>

                {identity === "student" && (
                  <label className={field}>
                    <span id="signup-student-id-label">{t("studentId")}</span>
                    <Input
                      ref={studentIdInputRef}
                      name="studentId"
                      aria-labelledby="signup-student-id-label"
                      required
                      value={studentId}
                      className={control}
                      onChange={(event) => {
                        setStudentId(event.target.value);
                        clearField("studentId");
                      }}
                      {...invalidProps("studentId")}
                    />
                    {errorFor("studentId")}
                  </label>
                )}

                <label className={field}>
                  <span id="signup-college-label">{t("college")}</span>
                  <Input name="college" aria-labelledby="signup-college-label" maxLength={160} className={control} onChange={() => clearField("college")} {...invalidProps("college")} />
                  {errorFor("college")}
                </label>
              </div>
              {identity === "teacher" && <p id="signup-teacher-note" className="mt-3 text-sm leading-6 text-[var(--gp-ink-soft)]">{t("teacherNotice")}</p>}
              {errorFor("schoolEmail")}
            </fieldset>
          </div>

          <div className={`${sectionPadding} min-w-0`}>
            <fieldset className="min-w-0" disabled={pending || blocked}>
              <legend className="mb-5 flex items-center gap-2.5 text-lg font-semibold sm:mb-6"><LockKeyhole size={20} className="text-primary" aria-hidden="true" />{t("passwordSection")}</legend>
              <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2 sm:gap-y-6 lg:grid-cols-1">
                <label className={field}>
                  <span id="signup-password-label">{t("password")}</span>
                  <Input name="password" aria-labelledby="signup-password-label" type={showPassword ? "text" : "password"} autoComplete="new-password" required className={control} onChange={() => clearField("password")} {...invalidProps("password", "signup-password-hint")} />
                  {errorFor("password")}
                </label>
                <label className={field}>
                  <span id="signup-confirm-password-label">{t("confirmPassword")}</span>
                  <Input id="signup-confirm-password" name="confirmPassword" aria-labelledby="signup-confirm-password-label" type={showPassword ? "text" : "password"} autoComplete="new-password" required className={control} onChange={() => clearField("confirmPassword")} {...invalidProps("confirmPassword")} />
                  {errorFor("confirmPassword")}
                </label>
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm text-[var(--gp-ink-soft)]">
                <p id="signup-password-hint">{t("password_policy")}</p>
                <label className="inline-flex min-h-8 items-center gap-2"><input type="checkbox" checked={showPassword} onChange={(event) => setShowPassword(event.target.checked)} className="size-4 accent-[var(--gp-action)]" />{t("showPassword")}</label>
              </div>
            </fieldset>
          </div>
        </div>
        {notice && <div className="px-5 pb-5 sm:px-8 lg:px-9"><Feedback tone="error">{notice}</Feedback></div>}

        <div className="flex flex-col-reverse items-stretch justify-between gap-3 border-t border-border bg-slate-50/60 px-5 py-4 sm:flex-row sm:items-center sm:px-8 sm:py-5 lg:px-9">
          <Link href={loginHref} className="gp-link py-2 text-center text-sm">{t("backToLogin")}</Link>
          <Button size="lg" className="gp-rainbow-ring min-h-12 px-6 text-sm" type="submit" disabled={blocked || pending || !identityMatchesEmail} aria-busy={pending || undefined}>
            {pending ? t("submitting") : t("submit")}<ArrowRight size={16} aria-hidden="true" />
          </Button>
        </div>
      </form>

      <Dialog
        open={confirmPayload !== null}
        onOpenChange={(next) => {
          if (!next && !pending) setConfirmPayload(null);
        }}
      >
        <DialogContent
          data-testid="student-id-confirm-dialog"
          className="gp-rainbow-ring flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden rounded-[24px] border-[#dce6f7] bg-white p-0 text-center sm:max-w-[400px]"
        >
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 sm:p-6">
            <DialogHeader className="items-center text-center">
              <DialogTitle className="text-[20px] font-extrabold tracking-tight text-[#14213b]">
                {tr("请确认你的学号")}
              </DialogTitle>
              <DialogDescription className="text-[13px] text-[#64748b]">
                {tr("学号将用于班级花名册匹配与小组协作归属，请核对无误后点击下方 OK 完成注册。")}
              </DialogDescription>
            </DialogHeader>

            <div className="mx-auto w-full rounded-[16px] border border-[#cfe0fc] bg-[#f5f9ff] px-4 py-3.5">
              <div className="text-[11.5px] font-semibold text-[#64748b]">{t("studentId")}</div>
              <div
                data-testid="student-id-confirm-value"
                className="gp-tabular mt-1 break-all text-[22px] font-extrabold tracking-tight text-[#1d4ed8]"
              >
                {confirmPayload?.studentId}
              </div>
              <div className="mt-1 truncate text-[12px] text-[#64748b]">{profile.email}</div>
            </div>

            {confirmPayload && (
              <OkBurstConfirm022
                key={`${confirmPayload.studentId}`}
                ariaLabel={tr("确认学号并完成注册")}
                disabled={pending}
                onConfirmed={() => {
                  void executeRegistration(confirmPayload);
                }}
              />
            )}

            <div className="flex justify-center">
              <button
                type="button"
                className="gp-link text-[13px] font-medium"
                disabled={pending}
                onClick={() => {
                  setConfirmPayload(null);
                  window.setTimeout(() => {
                    studentIdInputRef.current?.focus();
                    studentIdInputRef.current?.select();
                  }, 40);
                }}
              >
                {tr("返回修改学号")}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
