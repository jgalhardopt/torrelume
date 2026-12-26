"use client";

/**
 * ADR-0024 D2 — "Adicionar conta" / "Editar conta". A preset (`MAIL_PRESETS`) fills the
 * servers and says what the provider asks for; none is chosen to begin with. "Outro servidor" leaves
 * them to fill in. "Testar ligação" logs in to IMAP and
 * SMTP with what is on the form, before anything is saved. The password goes one way: the form
 * sends it, the server writes it to Vault, and the panel only ever learns "guardada / não guardada".
 * Editing: an empty password keeps the stored one, unless the server or the username changed
 * (the database forgets the password then, so the form asks for it again).
 */
import { tr } from "@/i18n/mail";
import { useId, useState, useTransition } from "react";

import { createMailAccount, testMailConnection, updateMailAccount } from "@/actions/mail";
import { BUTTON, BUTTON_PRIMARY, Chip, FIELD, FIELD_LABEL } from "@/components/ui";
import { MAIL_PRESETS, presetForHost, type MailPresetId } from "@/lib/mail/presets";
import { IMAP_PORT_VALUES, SMTP_PORT_VALUES, type MailAccountFormValues } from "@/lib/mail/schema";
import type { ConnectionCheck, MailAccount } from "@/lib/mail/types";
import { safeAction } from "@/lib/safe-action";

import { RichEditor } from "./RichEditor";

export interface AccountFormProps {
  /** The account being edited; absent for a new one. */
  readonly account?: MailAccount;
  readonly onSaved: (account: MailAccount) => void;
  readonly onCancel: () => void;
}

type PresetChoice = MailPresetId | "other";

type Values = MailAccountFormValues;

const EMPTY: Values = {
  label: "",
  email: "",
  username: "",
  imapHost: "",
  imapPort: 993,
  imapTls: true,
  smtpHost: "",
  smtpPort: 465,
  smtpTls: true,
  appendSent: true,
  sortOrder: 0,
  signatureHtml: "",
  fromName: "",
};

function fromAccount(a: MailAccount): Values {
  return {
    label: a.label,
    email: a.email,
    username: a.username,
    imapHost: a.imapHost,
    imapPort: a.imapPort,
    imapTls: a.imapTls,
    smtpHost: a.smtpHost,
    smtpPort: a.smtpPort,
    smtpTls: a.smtpTls,
    appendSent: a.appendSent,
    sortOrder: a.sortOrder,
    signatureHtml: a.signatureHtml ?? "",
    fromName: a.fromName ?? "",
  };
}

function pick(p: (typeof MAIL_PRESETS)[MailPresetId]) {
  return {
    imapHost: p.imapHost,
    imapPort: p.imapPort,
    imapTls: p.imapTls,
    smtpHost: p.smtpHost,
    smtpPort: p.smtpPort,
    smtpTls: p.smtpTls,
    appendSent: p.appendSent,
  };
}

const CONNECTION_KEYS = [
  "imapHost",
  "imapPort",
  "imapTls",
  "smtpHost",
  "smtpPort",
  "smtpTls",
  "username",
] as const;

function CheckLine({ name, result }: { name: string; result: ConnectionCheck["imap"] }) {
  return (
    <li className={result.ok ? "text-teal" : "text-terracotta"}>
      {name}: {result.ok ? tr("connection and sign-in accepted") : result.message}
    </li>
  );
}

export function AccountForm({ account, onSaved, onCancel }: AccountFormProps) {
  const id = useId();
  const [values, setValues] = useState<Values>(account ? fromAccount(account) : EMPTY);
  const [preset, setPreset] = useState<PresetChoice | null>(
    account ? (presetForHost(account.imapHost)?.id ?? "other") : null,
  );
  const [usernameTouched, setUsernameTouched] = useState(Boolean(account));
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [check, setCheck] = useState<ConnectionCheck | null>(null);
  const [testing, startTest] = useTransition();
  const [saving, startSave] = useTransition();

  const effective = values;

  const connectionChanged =
    account !== undefined &&
    CONNECTION_KEYS.some((k) => effective[k] !== (account as MailAccount)[k]);
  const passwordRequired = !account || connectionChanged || !account.hasPassword;
  const provider = preset === null || preset === "other" ? null : MAIL_PRESETS[preset];

  const set = <K extends keyof Values>(key: K, value: Values[K]) => {
    setValues((v) => {
      const next = { ...v, [key]: value };
      if (key === "email" && !usernameTouched) next.username = String(value);
      return next;
    });
    setCheck(null);
  };

  const choosePreset = (choice: PresetChoice) => {
    setPreset(choice);
    setCheck(null);
    if (choice !== "other") setValues((v) => ({ ...v, ...pick(MAIL_PRESETS[choice]) }));
  };

  const fieldError = (key: string) => fieldErrors[key]?.[0];

  const test = () => {
    setError(null);
    startTest(async () => {
      const usingStored = account !== undefined && password === "" && !connectionChanged;
      const result = await safeAction(() =>
        testMailConnection(usingStored ? { accountId: account.id } : { ...effective, password }),
      );
      if (!result.ok) {
        setCheck(null);
        setError(result.error.message);
        const details = result.error.details as { fieldErrors?: Record<string, string[]> };
        setFieldErrors(details?.fieldErrors ?? {});
        return;
      }
      setCheck(result.check);
    });
  };

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (passwordRequired && password === "") {
      setFieldErrors({ password: [tr("Enter the password.")] });
      return;
    }
    startSave(async () => {
      const result = await safeAction(() =>
        account
          ? updateMailAccount(account.id, { ...effective, password })
          : createMailAccount({ ...effective, password }),
      );
      if (!result.ok) {
        setError(result.error.message);
        const details = result.error.details as { fieldErrors?: Record<string, string[]> };
        setFieldErrors(details?.fieldErrors ?? {});
        return;
      }
      setPassword("");
      setFieldErrors({});
      onSaved(result.account);
    });
  };

  const field = (
    key: keyof Values,
    label: string,
    props: React.InputHTMLAttributes<HTMLInputElement> = {},
  ) => (
    <div>
      <label htmlFor={`${id}-${key}`} className={FIELD_LABEL}>
        {label}
      </label>
      <input
        id={`${id}-${key}`}
        className={FIELD}
        value={String(effective[key] ?? "")}
        aria-invalid={fieldError(key) ? true : undefined}
        aria-describedby={fieldError(key) ? `${id}-${key}-error` : undefined}
        onChange={(e) => {
          if (key === "username") setUsernameTouched(true);
          set(key, (props.type === "number" ? Number(e.target.value) : e.target.value) as never);
        }}
        {...props}
      />
      {fieldError(key) ? (
        <p id={`${id}-${key}-error`} className="text-terracotta mt-1 text-xs">
          {fieldError(key)}
        </p>
      ) : null}
    </div>
  );

  const portSelect = (key: "imapPort" | "smtpPort", label: string, ports: readonly number[]) => (
    <div>
      <label htmlFor={`${id}-${key}`} className={FIELD_LABEL}>
        {label}
      </label>
      <select
        id={`${id}-${key}`}
        className={FIELD}
        value={effective[key]}
        onChange={(e) => set(key, Number(e.target.value))}
      >
        {ports.map((p) => (
          <option key={p} value={p}>
            {p}
          </option>
        ))}
      </select>
    </div>
  );

  const tlsSelect = (key: "imapTls" | "smtpTls", label: string) => (
    <div>
      <label htmlFor={`${id}-${key}`} className={FIELD_LABEL}>
        {label}
      </label>
      <select
        id={`${id}-${key}`}
        className={FIELD}
        value={effective[key] ? "tls" : "starttls"}
        onChange={(e) => set(key, e.target.value === "tls")}
      >
        <option value="tls">TLS</option>
        <option value="starttls">{tr("STARTTLS (required)")}</option>
      </select>
    </div>
  );

  return (
    <form
      onSubmit={save}
      aria-label={
        account ? tr("Edit account {label}", { label: account.label }) : tr("Add account")
      }
      className="flex flex-col gap-4"
      noValidate
    >
      <fieldset className="flex flex-col gap-2">
        <legend className={FIELD_LABEL}>{tr("Provider")}</legend>
        <div className="flex flex-wrap gap-2">
          {Object.values(MAIL_PRESETS).map((p) => (
            <Chip key={p.id} selected={preset === p.id} onClick={() => choosePreset(p.id)}>
              {p.name}
            </Chip>
          ))}
          <Chip selected={preset === "other"} onClick={() => choosePreset("other")}>
            {tr("Other server")}
          </Chip>
        </div>
        {provider?.note ? (
          <p className="text-text-muted text-xs" data-testid={`${provider.id}-note`}>
            {provider.note}
          </p>
        ) : null}
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-2">
        {field("label", tr("Account name"), { placeholder: tr("Work"), maxLength: 60 })}
        {field("email", tr("Email address"), { type: "email", autoComplete: "off" })}
        {field("fromName", tr("Sender name"), { placeholder: tr("Your name"), maxLength: 100 })}
        {field("username", tr("Username"), { autoComplete: "off" })}
        <div>
          <label htmlFor={`${id}-password`} className={FIELD_LABEL}>
            {tr("Password")}
          </label>
          <input
            id={`${id}-password`}
            type="password"
            className={FIELD}
            autoComplete="new-password"
            value={password}
            placeholder={passwordRequired ? undefined : tr("Saved; leave empty to keep")}
            aria-invalid={fieldError("password") ? true : undefined}
            aria-describedby={`${id}-password-hint`}
            onChange={(e) => {
              setPassword(e.target.value);
              setCheck(null);
            }}
          />
          <p id={`${id}-password-hint`} className="text-text-muted mt-1 text-xs">
            {fieldError("password") ? (
              <span className="text-terracotta">{fieldError("password")} </span>
            ) : null}
            {connectionChanged ? tr("The server or username changed: enter it again. ") : null}
            {provider?.passwordHint}
          </p>
        </div>
      </div>

      <details className="rounded-control border-border border px-3 py-2" open={provider === null}>
        <summary className="text-text-muted cursor-pointer text-sm">{tr("Servers")}</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          {field("imapHost", tr("IMAP server"), { autoComplete: "off" })}
          {portSelect("imapPort", tr("IMAP port"), IMAP_PORT_VALUES)}
          {tlsSelect("imapTls", tr("IMAP security"))}
          {field("smtpHost", tr("SMTP server"), { autoComplete: "off" })}
          {portSelect("smtpPort", tr("SMTP port"), SMTP_PORT_VALUES)}
          {tlsSelect("smtpTls", tr("SMTP security"))}
        </div>
        <label className="text-text mt-3 flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={effective.appendSent}
            onChange={(e) => set("appendSent", e.target.checked)}
          />
          {tr("Save a copy of sent messages in the Sent folder")}
        </label>
      </details>

      {/* ADR-0028 D2 — sanitised by the server before it is stored. */}
      <div className="flex flex-col gap-1">
        <p className={FIELD_LABEL}>{tr("Signature")}</p>
        <RichEditor
          label={tr("Signature")}
          initialHtml={values.signatureHtml}
          minHeightClass="min-h-[5rem]"
          onChange={(html) => set("signatureHtml", html)}
        />
        <p className="text-text-muted text-xs">
          {tr(
            "Added to the end of each message sent from this account, above the quoted message. Empty = no signature.",
          )}
        </p>
      </div>

      {check ? (
        <ul
          aria-live="polite"
          className="flex flex-col gap-1 text-sm"
          data-testid="connection-check"
        >
          <CheckLine name={tr("IMAP (receiving)")} result={check.imap} />
          <CheckLine name={tr("SMTP (sending)")} result={check.smtp} />
        </ul>
      ) : null}
      {error ? (
        <p role="alert" className="text-terracotta text-sm">
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <button type="submit" className={BUTTON_PRIMARY} disabled={saving}>
          {saving ? tr("Saving…") : tr("Save")}
        </button>
        <button type="button" className={BUTTON} onClick={test} disabled={testing}>
          {testing ? tr("Testing…") : tr("Test connection")}
        </button>
        <button type="button" className={BUTTON} onClick={onCancel}>
          {tr("Cancel")}
        </button>
      </div>
    </form>
  );
}
