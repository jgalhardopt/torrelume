# ADR-0012: idempotent ingest, atomic approval requests

Status: accepted, September 2026. Contract: docs/02 §2.

## Context

A webhook caller that times out sends again. A repeated update wrote a second comment, and an approval request that failed
half-way left a task that asked for a decision without the row that could hold it.

## Decision

1. `idempotency_key` is accepted on all four envelopes.
2. The key and a hash of the body are stored with the event that did the work.
3. The replay check looks at tasks first, then at events. The same key with the same body answers the first result; the same
   key with another body is `409`.
4. `approval.request` runs in one transaction, in the function `ingest_approval_request`, which only the service role may call.

## Consequences

Retries are safe for every envelope. Deduplicating by body alone was rejected: two identical notes can both be meant.
