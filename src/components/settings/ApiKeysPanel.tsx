import { tr } from "@/i18n/pages";
import type { ApiKeyRow } from "@/app/(app)/(admin)/settings/data";
import { MetaText, StatusPill } from "@/components/ui";
import {
  API_KEY_KIND_LABEL,
  API_SCOPE_LABEL,
  apiKeyState,
  formatDateTimeShort,
} from "@/lib/format";
import { apiScopeValues, type ApiScope } from "@/lib/contracts/common";

import { Cell } from "./Cell";
import { CreateApiKeyForm } from "./CreateApiKeyForm";
import { RevokeKeyButton } from "./RevokeKeyButton";

function scopeLabel(scope: string): string {
  return (apiScopeValues as readonly string[]).includes(scope)
    ? API_SCOPE_LABEL[scope as ApiScope]
    : scope;
}

function KeyRow({ apiKey, now }: { readonly apiKey: ApiKeyRow; readonly now: Date }) {
  const state = apiKeyState(apiKey);
  // "Parar tudo" suspends the global keys; "Reativar chaves globais" undoes it.
  const global = apiKey.mandate_id === null;
  // The state is a pill; the date it changed on its own line under it, never wrapped into it.
  const since =
    state === "revoked" ? apiKey.revoked_at : state === "suspended" ? apiKey.suspended_at : null;

  return (
    <tr
      // Where focus lands once this key is revoked and its button is gone.
      id={`api-key-${apiKey.id}`}
      tabIndex={-1}
      className="border-border border-t outline-none focus-visible:ring-2 focus-visible:ring-teal focus-visible:ring-inset max-sm:flex max-sm:flex-col max-sm:py-3"
      data-testid="api-key-row"
    >
      <Cell label={tr("Name")}>
        <span className="text-text">{apiKey.name}</span>{" "}
        <MetaText
          size="xs"
          title={
            global
              ? tr("Global key: authorizes by scope, no mandate")
              : tr("Key of a mandate (Sentinel)")
          }
        >
          {API_KEY_KIND_LABEL[global ? "global" : "mandate"]}
        </MetaText>
      </Cell>
      <Cell label={tr("Scopes")} className="text-text-muted">
        {apiKey.scopes.length === 0 ? "—" : apiKey.scopes.map(scopeLabel).join(", ")}
      </Cell>
      <Cell label={tr("Prefix")} className="text-text-muted font-mono text-xs">
        {apiKey.key_prefix}…
      </Cell>
      <Cell label={tr("Created")} className="text-text-muted whitespace-nowrap">
        {formatDateTimeShort(apiKey.created_at, now)}
      </Cell>
      <Cell label={tr("Last used")} className="text-text-muted whitespace-nowrap">
        {formatDateTimeShort(apiKey.last_used_at, now)}
      </Cell>
      <Cell label={tr("Status")}>
        <span className="flex flex-col items-start gap-0.5">
          <StatusPill
            kind="key"
            status={state}
            title={
              state === "suspended"
                ? tr(
                    'Suspended by "Stop everything": reactivate it in Sentinel ("Reactivate global keys")',
                  )
                : undefined
            }
          />
          {since === null ? null : (
            <span className="text-text-muted text-xs whitespace-nowrap">
              {formatDateTimeShort(since, now)}
            </span>
          )}
        </span>
      </Cell>
      <td className="py-2.5 text-right align-top max-sm:py-0.5 max-sm:text-left">
        {state === "revoked" ? null : (
          <RevokeKeyButton
            id={apiKey.id}
            name={apiKey.name}
            returnFocusTo={`api-key-${apiKey.id}`}
          />
        )}
      </td>
    </tr>
  );
}

export function ApiKeysPanel({ apiKeys }: { readonly apiKeys: readonly ApiKeyRow[] }) {
  const now = new Date();
  return (
    <section id="api-keys" className="panel rounded-panel p-4 sm:p-6">
      <h2 className="text-text text-base font-semibold">{tr("API keys")}</h2>
      <p className="text-text-muted mt-1 max-w-prose text-sm">
        {tr(
          'Credentials for agents, automations and Atlas. A revoked key stops authenticating on the next request. "Stop everything" in Sentinel suspends global keys until you reactivate them there.',
        )}
      </p>

      {apiKeys.length === 0 ? (
        <p className="text-text-muted mt-4 text-sm">
          {tr("No keys yet. Create the first one below.")}
        </p>
      ) : (
        <table className="text-data mt-4 w-full border-collapse text-left">
          <thead className="max-sm:sr-only">
            <tr>
              <th className="label py-2 pr-4 font-medium">{tr("Name")}</th>
              <th className="label py-2 pr-4 font-medium">{tr("Scopes")}</th>
              <th className="label py-2 pr-4 font-medium">{tr("Prefix")}</th>
              <th className="label py-2 pr-4 font-medium">{tr("Created")}</th>
              <th className="label py-2 pr-4 font-medium">{tr("Last used")}</th>
              <th className="label py-2 pr-4 font-medium">{tr("Status")}</th>
              <th className="py-2">
                <span className="sr-only">{tr("Actions")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {apiKeys.map((apiKey) => (
              <KeyRow key={apiKey.id} apiKey={apiKey} now={now} />
            ))}
          </tbody>
        </table>
      )}

      <div className="border-border mt-6 border-t pt-6">
        <CreateApiKeyForm
          revokedPrefixes={apiKeys
            .filter((apiKey) => apiKey.revoked_at !== null)
            .map((apiKey) => apiKey.key_prefix)}
        />
      </div>
    </section>
  );
}
