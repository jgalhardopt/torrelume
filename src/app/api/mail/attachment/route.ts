import { tr } from "@/i18n/mail";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { loadMailCredentials } from "@/lib/mail/accounts";
import { mailActionError } from "@/lib/mail/action-error";
import { contentDisposition } from "@/lib/mail/download";
import { fetchAttachment } from "@/lib/mail/imap";
import { guardMailRoute } from "@/lib/mail/route-guard";

/**
 * ADR-0024 D4, docs/02 §9.2 — `GET /api/mail/attachment?account=&mailbox=&uid=&index=`:
 * one attachment's bytes, always as a download. Admin session (cookie + OTP mark). The browser
 * never renders it in the app's origin: `application/octet-stream`, `Content-Disposition:
 * attachment`, `nosniff`, a sandbox CSP and `no-store`, whatever type the sender declared.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({
  account: z.uuid(),
  mailbox: z.string().min(1).max(1000),
  uid: z.coerce.number().int().min(1).max(4_294_967_295),
  index: z.coerce.number().int().min(0).max(499),
});

export async function GET(request: NextRequest): Promise<NextResponse> {
  const denied = await guardMailRoute(request);
  if (denied) return denied;

  const parsed = querySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: { code: "validation_failed", message: tr("Invalid request.") } },
      { status: 422, headers: { "cache-control": "no-store" } },
    );
  }
  const { account: accountId, mailbox, uid, index } = parsed.data;

  try {
    const account = await loadMailCredentials(accountId);
    const part = await fetchAttachment(account, mailbox, uid, index);
    return new NextResponse(new Uint8Array(part.content), {
      status: 200,
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": contentDisposition(part.filename),
        "content-length": String(part.content.byteLength),
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox; default-src 'none'",
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    const error = mailActionError(err);
    return NextResponse.json(
      { ok: false, error },
      {
        status: error.code === "not_found" ? 404 : 502,
        headers: { "cache-control": "no-store" },
      },
    );
  }
}
