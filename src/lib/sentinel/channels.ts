/**
 * Where an immediate alert goes (ADR-0021 D5): Telegram when a bot token and a chat id
 * are configured, otherwise (or when Telegram fails) e-mail through the stack's SMTP account
 * (noreply@example.com → ADMIN_EMAIL). Never throws: the result says which channel carried it,
 * and every error string is redacted before it is returned (a fetch error could carry the bot URL).
 *
 * Telegram gets plain text (no parse mode), so nothing in a summary can be read as markup.
 */
import { tr } from "@/i18n/sentinel";
import { sendTelegramMessage, type FetchLike } from "@/lib/telegram/client";

import { describeError, redactSecrets } from "./redact";
import { sendSmtpMail, type SmtpConfig, type SmtpMessage } from "./smtp";

export interface TelegramChannel {
  readonly botToken: string;
  readonly chatId: string;
}

export interface AlertChannels {
  readonly telegram: TelegramChannel | null;
  readonly email: SmtpConfig | null;
}

export interface ChannelDeps {
  readonly fetch?: FetchLike;
  readonly sendMail?: (config: SmtpConfig, message: SmtpMessage) => Promise<void>;
}

export interface DeliveryResult {
  readonly ok: boolean;
  readonly channel: "telegram" | "email" | null;
  readonly errors: readonly string[];
}

/**
 * Reads a secret: `NAME_FILE` (a root-owned file mounted read-only, so the value never shows in
 * `docker inspect`) wins over `NAME`. Trailing newlines are dropped. Blank = absent.
 */
export function secretFromEnv(
  env: Record<string, string | undefined>,
  name: string,
  readFile: (path: string) => string,
): string | null {
  const file = env[`${name}_FILE`]?.trim();
  if (file) {
    const value = readFile(file).replace(/[\r\n]+$/, "");
    return value.trim() ? value : null;
  }
  const value = env[name]?.trim();
  return value ? value : null;
}

/**
 * Which channels a set of environment variables configures (blank = absent). The sentinel has its
 * own bot (`SENTINEL_TELEGRAM_BOT_TOKEN`) and its own mailbox (`SMTP_PASS[_FILE]`, never
 * GoTrue's): no shared
 * credential, so the app's Atlas bot token (`TELEGRAM_BOT_TOKEN`) is never used. Only
 * the chat id may come from the app's `TELEGRAM_ADMIN_CHAT_ID` (the owner's chat id, not a credential).
 */
export function channelsFromEnv(
  env: Record<string, string | undefined>,
  readFile: (path: string) => string = () => {
    throw new Error("no file reader");
  },
): AlertChannels {
  const v = (name: string): string | null => {
    const value = env[name]?.trim();
    return value ? value : null;
  };
  const secret = (name: string) => secretFromEnv(env, name, readFile);
  const botToken = secret("SENTINEL_TELEGRAM_BOT_TOKEN");
  const chatId = v("SENTINEL_TELEGRAM_CHAT_ID") ?? v("TELEGRAM_ADMIN_CHAT_ID");
  const host = v("SMTP_HOST");
  const user = v("SMTP_USER");
  const pass = secret("SMTP_PASS");
  const from = v("SMTP_ADMIN_EMAIL");
  const to = v("ADMIN_EMAIL");
  const port = Number(v("SMTP_PORT") ?? "465");
  return {
    telegram: botToken && chatId ? { botToken, chatId } : null,
    email:
      host && user && pass && from && to && Number.isInteger(port) && port > 0 && port < 65536
        ? {
            host,
            port,
            user,
            pass,
            from,
            to,
            fromName: v("SMTP_SENDER_NAME") ?? tr("{app} Sentinel"),
          }
        : null,
  };
}

export async function deliverAlert(
  message: SmtpMessage,
  channels: AlertChannels,
  deps: ChannelDeps = {},
): Promise<DeliveryResult> {
  const errors: string[] = [];

  if (channels.telegram) {
    const result = await sendTelegramMessage(
      { chatId: channels.telegram.chatId, text: message.text },
      { botToken: channels.telegram.botToken, ...(deps.fetch ? { fetch: deps.fetch } : {}) },
    );
    if (result.ok) return { ok: true, channel: "telegram", errors };
    errors.push(redactSecrets(result.error ?? "telegram: failed").slice(0, 200));
  }

  if (channels.email) {
    try {
      await (deps.sendMail ?? sendSmtpMail)(channels.email, message);
      return { ok: true, channel: "email", errors };
    } catch (error) {
      errors.push(describeError(error));
    }
  }

  if (!channels.telegram && !channels.email) errors.push("no alert channel configured");
  return { ok: false, channel: null, errors };
}
