/**
 * An event's invitation, as the page shows it next to the event: a status pill
 * ("Convite enviado" in Teal; "A enviar" or "Falhou" in Terracotta) and, while the mail is not
 * known to have gone, a "Reenviar" button. Pills are status only (ADR-0022 D4), so the resend is a
 * button of its own beside the pill, not a clickable pill.
 */
import { tr } from "@/i18n/calendar";
import type { InviteStatus as InviteStatusValue } from "@/lib/format";
import { BUTTON_QUIET, StatusPill, cx } from "@/components/ui";

const KNOWN: ReadonlySet<string> = new Set(["pending", "sent", "failed"]);

export interface InviteStatusProps {
  readonly status: string;
  /** The last send error (shown as the pill's tooltip). */
  readonly error?: string | null;
  readonly onResend?: () => void;
  readonly busy?: boolean;
  readonly className?: string;
}

export function InviteStatus({
  status,
  error,
  onResend,
  busy = false,
  className,
}: InviteStatusProps) {
  const value = (KNOWN.has(status) ? status : "pending") as InviteStatusValue;
  const needsResend = value !== "sent";
  return (
    <span
      data-testid="invite-status"
      data-invite={value}
      className={cx("inline-flex flex-wrap items-center gap-2", className)}
    >
      <StatusPill
        kind="invite"
        status={value}
        title={value === "failed" && error ? error : undefined}
      />
      {needsResend && onResend !== undefined ? (
        <button
          type="button"
          className={cx(BUTTON_QUIET, "control-sm text-terracotta")}
          disabled={busy}
          onClick={onResend}
        >
          {busy ? tr("Resending…") : tr("Resend")}
        </button>
      ) : null}
    </span>
  );
}
