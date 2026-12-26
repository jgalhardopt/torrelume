/**
 * The id of each page's `<main>`, where "Saltar para o conteúdo" lands. A plain
 * module, not the `"use client"` `SkipLink`: the `(admin)` layout is a server component and reads
 * it too (a constant exported from a client module would reach it as a client reference).
 */
export const CONTENT_ID = "conteudo";
