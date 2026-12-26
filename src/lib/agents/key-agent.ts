/**
 * Which agent a global API key speaks for.
 *
 * `api_keys.agent_id` says it when it is set, but a key made in Settings has none: there the name is
 * the convention (docs/02 §1.2): `hermes:<profile>` for a worker, the agent's slug for the rest
 * (`atlas`). Only the owner names keys, so the name is as good as the column.
 */
export interface KeyAgentCandidate {
  readonly id: string;
  readonly slug: string;
  readonly kind: string;
  readonly hermes_profile: string | null;
}

export interface KeyIdentity {
  readonly source: string;
  readonly agentId: string | null;
}

/** The slug of the assistant that relays the owner's words. */
export const ATLAS_SLUG = "atlas";

/** Names are free text: compare them without case and outer spaces. */
export const normaliseKeyName = (name: string): string => name.trim().toLowerCase();

export function keyAgent<T extends KeyAgentCandidate>(
  key: KeyIdentity,
  agents: readonly T[],
): T | null {
  if (key.agentId !== null) return agents.find((agent) => agent.id === key.agentId) ?? null;
  const name = normaliseKeyName(key.source);
  const profile = /^hermes:(.+)$/.exec(name)?.[1]?.trim();
  return (
    agents.find(
      (agent) =>
        agent.kind === "ai" &&
        (agent.slug.toLowerCase() === (profile ?? name) ||
          (profile !== undefined && agent.hermes_profile?.toLowerCase() === profile)),
    ) ?? null
  );
}

/** Atlas's own key, by its agent or, without one, by its name. */
export const isAtlasKey = (key: KeyIdentity, agents: readonly KeyAgentCandidate[]): boolean =>
  key.agentId === null
    ? normaliseKeyName(key.source) === ATLAS_SLUG
    : keyAgent(key, agents)?.slug === ATLAS_SLUG;
