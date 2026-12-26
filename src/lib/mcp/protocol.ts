/**
 * MCP over Streamable HTTP, stateless (ADR-0021 D6, docs/02 §7).
 *
 * The JSON-RPC 2.0 framing and the version negotiation, nothing torrelume-specific. Written by hand
 * rather than taken from `@modelcontextprotocol/sdk`: the server side needs five methods and plain
 * JSON responses, and the SDK (MIT, 1.32.2) brings 17 runtime dependencies (express, hono, cors,
 * jose, ajv, cross-spawn, …) into an app that has eight. docs/02 §7 records the choice.
 *
 * Spec: modelcontextprotocol.io/specification/2025-11-25 (basic/transports, basic/lifecycle,
 * server/tools). Stateless means no `Mcp-Session-Id`, no server-initiated stream (GET → 405) and no
 * session to delete (DELETE → 405).
 */
import { z } from "zod";

/** Newest first. Streamable HTTP exists from 2025-03-26 on; older clients used HTTP+SSE. */
export const MCP_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
export type McpProtocolVersion = (typeof MCP_PROTOCOL_VERSIONS)[number];
export const MCP_LATEST_PROTOCOL_VERSION: McpProtocolVersion = MCP_PROTOCOL_VERSIONS[0];

export function isSupportedProtocolVersion(value: string): value is McpProtocolVersion {
  return (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(value);
}

/**
 * Lifecycle §version negotiation: if the server supports the version the client asked for it
 * answers with the same one, otherwise with the latest it supports (the client then decides).
 */
export function negotiateProtocolVersion(requested: string): McpProtocolVersion {
  return isSupportedProtocolVersion(requested) ? requested : MCP_LATEST_PROTOCOL_VERSION;
}

/** JSON-RPC 2.0 codes, plus server-defined ones in the reserved −32000…−32099 range. */
export const RPC_ERROR = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  /** Transport problems: method, content type, Accept, protocol version header, body size. */
  transport: -32000,
  /** Missing, malformed, unknown or revoked key (HTTP 401). */
  unauthorized: -32001,
  /** A known key that may not use this endpoint: global key, mandate not active; bad Origin (HTTP 403). */
  forbidden: -32003,
  /** Over the per-key or per-IP rate limit (HTTP 429). */
  rateLimited: -32029,
} as const;

export type JsonRpcId = string | number;

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId | null;
  result?: unknown;
  error?: JsonRpcErrorObject;
}

export function rpcResult(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

export function rpcError(
  id: JsonRpcId | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}

/* -------------------------------------------------------------------------- */
/* Incoming messages                                                          */
/* -------------------------------------------------------------------------- */

/** MCP ids are strings or integers, never null (basic §requests). */
const idSchema = z.union([z.string().min(1).max(200), z.number().int().safe()]);
const methodSchema = z.string().min(1).max(128);
const paramsSchema = z.record(z.string(), z.unknown());

const requestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: idSchema,
  method: methodSchema,
  params: paramsSchema.optional(),
});

const notificationSchema = z.object({
  jsonrpc: z.literal("2.0"),
  method: methodSchema,
  params: paramsSchema.optional(),
});

const responseSchema = z
  .object({
    jsonrpc: z.literal("2.0"),
    id: idSchema.nullable(),
    result: z.unknown().optional(),
    error: z.unknown().optional(),
  })
  .refine((value) => "result" in value || "error" in value);

export type IncomingMessage =
  | {
      kind: "request";
      id: JsonRpcId;
      method: string;
      params: Record<string, unknown>;
    }
  | { kind: "notification"; method: string }
  | { kind: "response" };

export type ParseOutcome =
  { ok: true; message: IncomingMessage } | { ok: false; id: JsonRpcId | null; message: string };

/**
 * Classifies one JSON value. A JSON array is a batch, which 2025-06-18 removed from the protocol;
 * this server refuses it (docs/02 §7). The id of a malformed request is echoed when it is usable.
 */
export function parseIncoming(value: unknown): ParseOutcome {
  if (Array.isArray(value)) {
    return { ok: false, id: null, message: "Batch requests are not supported" };
  }
  if (typeof value !== "object" || value === null) {
    return { ok: false, id: null, message: "A JSON-RPC message must be an object" };
  }

  const record = value as Record<string, unknown>;
  const usableId = idSchema.safeParse(record.id);
  const echoId = usableId.success ? usableId.data : null;

  if ("method" in record) {
    if ("id" in record) {
      const parsed = requestSchema.safeParse(record);
      if (!parsed.success) {
        return { ok: false, id: echoId, message: "Invalid JSON-RPC request" };
      }
      return {
        ok: true,
        message: {
          kind: "request",
          id: parsed.data.id,
          method: parsed.data.method,
          params: parsed.data.params ?? {},
        },
      };
    }
    const parsed = notificationSchema.safeParse(record);
    if (!parsed.success) {
      return { ok: false, id: null, message: "Invalid JSON-RPC notification" };
    }
    return { ok: true, message: { kind: "notification", method: parsed.data.method } };
  }

  if (responseSchema.safeParse(record).success) {
    return { ok: true, message: { kind: "response" } };
  }
  return { ok: false, id: echoId, message: "Invalid JSON-RPC message" };
}

/**
 * Accept negotiation. The spec asks clients to list both `application/json` and
 * `text/event-stream`; this server only ever answers JSON, so it refuses only an Accept header
 * that rules JSON out. A missing header is fine.
 */
export function acceptsJson(accept: string | null): boolean {
  if (accept === null || accept.trim() === "") return true;
  return accept
    .split(",")
    .map((part) => part.split(";")[0]?.trim().toLowerCase() ?? "")
    .some((type) => type === "application/json" || type === "application/*" || type === "*/*");
}

/** `application/json`, optionally with parameters (`; charset=utf-8`). */
export function isJsonContentType(contentType: string | null): boolean {
  if (contentType === null) return false;
  return contentType.split(";")[0]?.trim().toLowerCase() === "application/json";
}
