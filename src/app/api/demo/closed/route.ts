/**
 * Where a demo build sends every API route it does not offer (`src/lib/demo/routes.ts`), and in any
 * other build an address that does not exist. Every method, the same answer.
 */
export const dynamic = "force-dynamic";

const closed = (): Response =>
  Response.json(
    { error: { code: "not_found", message: "Not found" } },
    { status: 404, headers: { "cache-control": "no-store" } },
  );

export {
  closed as DELETE,
  closed as GET,
  closed as HEAD,
  closed as OPTIONS,
  closed as PATCH,
  closed as POST,
  closed as PUT,
};
