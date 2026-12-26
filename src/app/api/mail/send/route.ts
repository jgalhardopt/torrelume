import { NextResponse, type NextRequest } from "next/server";

import { loadMailCredentials } from "@/lib/mail/accounts";
import { mailActionError } from "@/lib/mail/action-error";
import { deleteDraft } from "@/lib/mail/imap";
import { collectAttachments, mailStatus, outgoingBody, readOutgoing } from "@/lib/mail/outgoing";
import { checkSendAt, scheduleMessage, scheduleWarning } from "@/lib/mail/outbox";
import { guardMailRoute } from "@/lib/mail/route-guard";
import { sendRequestSchema, type SendResponse } from "@/lib/mail/send-contract";
import { sendMail } from "@/lib/mail/smtp";
import type { SendInput } from "@/lib/mail/types";
import { createServiceClient } from "@/lib/supabase/service";

/**
 * ADR-0024 D4, docs/02 §9.1 — `POST /api/mail/send`: Enviar, Responder, Responder a
 * todos and Reencaminhar, with attachments. Admin session (cookie + OTP mark) and same origin
 * (`guardMailRoute`); the body is refused on its declared length before it is read, then the
 * attachments (uploaded and forwarded) are capped at 20 MB together. The From address is always the
 * account's own; recipients and headers are validated again by `buildRawMessage`.
 *
 * The body is assembled by `outgoingBody` (HTML, signature, quote); a
 * message sent from a saved draft deletes that draft afterwards (best effort: the mail went out).
 *
 * ADR-0028 D4 — with `sendAt` the same message is built and stored in the outbox instead
 * (`scheduleMessage`), to go out then (refused first when nothing runs the outbox, unless
 * `withoutRunner`); the answer carries `scheduledAt`. Its draft is deleted too.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;

function reply(body: SendResponse, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const denied = await guardMailRoute(request, { write: true });
  if (denied) return denied;

  const read = await readOutgoing(request, sendRequestSchema);
  if (!read.ok) {
    return reply(
      { ok: false, error: { code: "validation_failed", message: read.message } },
      read.status,
    );
  }
  const { input, files } = read;

  const sendAt = input.sendAt === undefined ? null : new Date(input.sendAt);
  if (sendAt !== null) {
    const wrong = checkSendAt(sendAt, new Date());
    if (wrong)
      return reply({ ok: false, error: { code: "validation_failed", message: wrong } }, 422);
    // Nothing calls the outbox route: say so before taking the message, not after it did not go.
    const warning = input.withoutRunner
      ? null
      : await scheduleWarning(createServiceClient(), new Date());
    if (warning) {
      return reply(
        {
          ok: false,
          error: { code: "validation_failed", message: warning, details: { reason: "no_runner" } },
        },
        422,
      );
    }
  }

  try {
    const account = await loadMailCredentials(input.accountId);
    const attachments = await collectAttachments(account, input, files);
    const message: SendInput = {
      accountId: account.id,
      ...(account.fromName ? { fromName: account.fromName } : {}),
      to: input.to,
      cc: input.cc,
      bcc: input.bcc,
      subject: input.subject,
      ...outgoingBody(input, account.signatureHtml),
      ...(input.inReplyTo ? { inReplyTo: input.inReplyTo } : {}),
      ...(input.references ? { references: input.references } : {}),
      attachments,
    };
    if (sendAt !== null) {
      const scheduled = await scheduleMessage(createServiceClient(), account, message, sendAt);
      if (input.draft) {
        await deleteDraft(account, input.draft.mailbox, input.draft.uid).catch(() => undefined);
      }
      return reply({
        ok: true,
        messageId: scheduled.messageId,
        appended: false,
        rejected: [],
        scheduledAt: scheduled.sendAt,
      });
    }
    const result = await sendMail(account, message);
    if (input.draft) {
      await deleteDraft(account, input.draft.mailbox, input.draft.uid).catch(() => undefined);
    }
    return reply({
      ok: true,
      messageId: result.messageId,
      appended: result.appended,
      rejected: result.rejected,
    });
  } catch (err) {
    const error = mailActionError(err);
    return reply({ ok: false, error }, mailStatus(error));
  }
}
