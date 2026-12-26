/**
 * `server-only` is not a workspace dependency: Next aliases the bare specifier
 * to `next/dist/compiled/server-only` at build time (and errors when a Client
 * Component imports it). TypeScript still needs a module declaration.
 */
declare module "server-only";
