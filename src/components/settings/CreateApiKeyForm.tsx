"use client";

import { tr } from "@/i18n/pages";
import { useActionState } from "react";

import { createApiKey } from "@/actions/settings";
import { BUTTON_PRIMARY, FIELD, FIELD_LABEL } from "@/components/ui";
import { API_SCOPE_LABEL } from "@/lib/format";
import { apiScopeValues, type ApiScope } from "@/lib/contracts/common";
import { safeAction } from "@/lib/safe-action";

import { CopyBox } from "./CopyBox";

/** docs/01 §3 comment on `api_keys.name` — suggestions only, the column is free text. */
const NAME_SUGGESTIONS = ["make", "n8n", "hermes:dev", "atlas"] as const;

type CreateState =
  | { readonly status: "idle"; readonly message: "" }
  | { readonly status: "error"; readonly message: string }
  | {
      readonly status: "success";
      readonly message: string;
      readonly key: string;
      readonly prefix: string;
    };

const initialState: CreateState = { status: "idle", message: "" };

/** The warning a global key is created under. */
export const GLOBAL_KEY_WARNING = tr(
  "A global key does not go through mandates: its scopes apply to every project, with no project, capability or budget limit. For an agent that should have limits, create a mandate in Sentinel.",
);

const ACK_MISSING = tr("Confirm you understand that this key does not go through mandates.");

async function createApiKeyAction(
  _previous: CreateState,
  formData: FormData,
): Promise<CreateState> {
  if (formData.get("acknowledge_global") !== "on") return { status: "error", message: ACK_MISSING };
  const name = String(formData.get("name") ?? "").trim();
  const scopes = formData.getAll("scopes").map(String);

  const result = await safeAction(() => createApiKey(name, scopes));
  if (!result.ok) return { status: "error", message: result.error.message };

  return {
    status: "success",
    message: tr("Key created."),
    key: result.key,
    prefix: result.prefix,
  };
}

const SCOPE_HINT: Readonly<Record<ApiScope, string>> = {
  ingest: tr("create or update tasks by webhook"),
  "agent:read": tr("read tasks and the briefing"),
  "agent:act": tr("act on behalf of an agent"),
  "approvals:decide": tr("answer approval requests for you, never its own"),
  "tasks:any": tr("change tasks of other keys by webhook, for a status sync"),
};

export function CreateApiKeyForm({
  revokedPrefixes = [],
}: {
  /**
   * Prefixes of the keys that are revoked now (from the table). The plaintext box of a key that
   * was revoked is dropped: a dead secret stays on screen as a trap.
   */
  readonly revokedPrefixes?: readonly string[];
}) {
  const [state, formAction, pending] = useActionState(createApiKeyAction, initialState);
  // Uncontrolled inputs reset on success by remounting the form under a fresh key.
  const formKey = state.status === "success" ? state.prefix : "create-api-key";

  return (
    <div>
      <form key={formKey} action={formAction} className="flex flex-col gap-4" noValidate>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="api-key-name" className={FIELD_LABEL}>
            {tr("Key name (the source)")}
          </label>
          <input
            id="api-key-name"
            name="name"
            type="text"
            required
            maxLength={100}
            list="api-key-name-suggestions"
            placeholder="hermes:dev"
            className={FIELD}
          />
          <datalist id="api-key-name-suggestions">
            {NAME_SUGGESTIONS.map((suggestion) => (
              <option key={suggestion} value={suggestion} />
            ))}
          </datalist>
        </div>

        <fieldset className="flex flex-col gap-2">
          <legend className="label">{tr("Scopes")}</legend>
          {apiScopeValues.map((scope) => (
            <label
              key={scope}
              className="text-text flex min-h-8 items-center gap-2 text-sm pointer-coarse:min-h-11"
            >
              <input
                type="checkbox"
                name="scopes"
                value={scope}
                className="accent-teal size-5 shrink-0"
              />
              <span>
                {API_SCOPE_LABEL[scope]}{" "}
                <span className="text-text-muted font-mono text-xs">{scope}</span>
                <span className="text-text-muted">: {SCOPE_HINT[scope]}</span>
              </span>
            </label>
          ))}
        </fieldset>

        <div
          role="note"
          className="rounded-control border-orange/40 bg-orange/10 flex flex-col gap-2 border p-3"
          data-testid="global-key-warning"
        >
          <p className="text-text text-sm leading-relaxed">
            <strong className="text-orange">{tr("Warning:")}</strong> {GLOBAL_KEY_WARNING}
          </p>
          <label className="text-text flex min-h-8 items-center gap-2 text-sm pointer-coarse:min-h-11">
            <input
              type="checkbox"
              name="acknowledge_global"
              className="accent-orange size-5 shrink-0"
            />
            <span>
              {tr(
                "I understand: this is a global key, with no mandate. Its creation is recorded in the audit log.",
              )}
            </span>
          </label>
        </div>

        <button type="submit" disabled={pending} className={`${BUTTON_PRIMARY} self-start`}>
          {pending ? tr("Creating…") : tr("Create key")}
        </button>

        {state.status === "error" ? (
          <p role="alert" className="text-terracotta text-sm leading-relaxed">
            {state.message}
          </p>
        ) : null}
      </form>

      {state.status === "success" && !revokedPrefixes.includes(state.prefix) ? (
        <CopyBox value={state.key} />
      ) : null}
    </div>
  );
}
