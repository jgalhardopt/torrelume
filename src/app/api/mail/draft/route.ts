import { tr } from "@/i18n/mail";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { loadMailCredentials } from "@/lib/mail/accounts";
import { mailActionError } from "@/lib/mail/action-error";
import { deleteDraft, saveDraft } from "@/lib/mail/imap";
import { collectAttachments, mailStatus, outgoingBody, readOutgoing } from "@/lib/mail/outgoing";
import { guardMailRoute } from "@/lib/mail/route-guard";
import { draftRefSchema, draftRequestSchema, type DraftResponse } from "@/lib/mail/send-contract";
import { buildRawMessage } from "@/lib/mail/smtp";
import { readCappedBody } from "@/lib/security/read-body";

/**
 * ADR-0028 D3, docs/02 §9.3 — drafts live in the account's Drafts folder, not in torrelume.
 *
 * `POST` saves one: the same multipart body as a send (recipients optional), built into the same
 * MIME message (HTML, text twin, signature, quote, attachments) and APPENDed to Drafts with
 * `\Draft \Seen`; then the version it `replaces` is deleted (a failed delete keeps two copies).
 * `DELETE` (JSON `{accountId, mailbox, uid}`) discards one, and only a message flagged `\Draft`.
 * Same guard as send: admin session, OTP mark, same origin.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" } as const;

function reply(body: DraftResponse | { ok: true } | { ok: false; error: unknown }, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const denied = await guardMailRoute(request, { write: true });
  if (denied) return denied;

  const read = await readOutgoing(request, draftRequestSchema);
  if (!read.ok) {
    return reply(
      { ok: false, error: { code: "validation_failed", message: read.message } },
      read.status,
    );
  }
  const { input, files } = read;

  try {
    const account = await loadMailCredentials(input.accountId);
    const attachments = await collectAttachments(account, input, files);
    const built = await buildRawMessage(
      account,
      {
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
      },
      { draft: true },
    );
    const saved = await saveDraft(account, built.raw, built.messageId, input.replaces ?? null);
    return reply({ ok: true, ...saved });
  } catch (err) {
    const error = mailActionError(err);
    return reply({ ok: false, error }, mailStatus(error));
  }
}

const discardSchema = draftRefSchema.extend({ accountId: z.uuid() });

export async function DELETE(request: NextRequest): Promise<NextResponse> {
  const denied = await guardMailRoute(request, { write: true });
  if (denied) return denied;

  let json: unknown;
  try {
    // "too_large" and "unreadable" are not JSON either.
    json = JSON.parse(await readCappedBody(request, 4096)) as unknown;
  } catch {
    return reply(
      { ok: false, error: { code: "validation_failed", message: tr("Invalid request.") } },
      400,
    );
  }
  const parsed = discardSchema.safeParse(json);
  if (!parsed.success) {
    return reply(
      { ok: false, error: { code: "validation_failed", message: tr("Invalid draft.") } },
      422,
    );
  }
  try {
    const account = await loadMailCredentials(parsed.data.accountId);
    await deleteDraft(account, parsed.data.mailbox, parsed.data.uid);
    return reply({ ok: true });
  } catch (err) {
    const error = mailActionError(err);
    return reply({ ok: false, error }, mailStatus(error));
  }
}
