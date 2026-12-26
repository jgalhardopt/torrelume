# ADR-0001: Next.js App Router and React Flow

Status: accepted, September 2026

**Context.** The product is a fluid canvas of nodes over a relational database, with secrets (database, mail, models) that
must never reach the browser.

**Decision.** Next.js (App Router, TypeScript) with `@xyflow/react`. Server Actions and route handlers keep every key on the
server. React Flow is the most mature node canvas, with custom nodes, a minimap and viewport control.

**Consequences.** React only. Canvas performance is CSS and memoized nodes, not a WebGL layer; that is worth another look
only if 30 projects and 300 tasks stop being smooth.
