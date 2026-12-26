/**
 * Words the shared tables in `./labels.ts` do not carry yet; fold them into `labels.ts` when
 * convenient.
 */
import { tr } from "@/i18n/format";

/** `atlas_decisions.channel` — how a verdict reached the owner. */
export const ATLAS_CHANNEL_LABEL: Readonly<Record<string, string>> = {
  hermes: "Hermes",
  "telegram-direct": tr("Telegram, direct"),
  briefing: "Briefing",
};

/** An Atlas channel as a word; an unknown one is returned as it is rather than hidden. */
export function atlasChannelLabel(channel: string | null | undefined): string {
  if (channel === null || channel === undefined || channel.length === 0) return "—";
  return ATLAS_CHANNEL_LABEL[channel] ?? channel;
}
