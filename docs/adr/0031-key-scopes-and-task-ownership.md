# ADR-0031: key scopes, task ownership and what may interrupt the owner

Status: accepted, December 2026. Contract: docs/02 §1.2, §1.5 and §3. Amends ADR-0009.

## Context

A security review before the first public release found that the owner's approval was advice, not a control. A key that could file a request could also
approve it. Any `ingest` key could write any task, and could put another worker's card on a task of its own, so that an answer to a harmless question woke
somebody else's blocked worker. Text from any key could start an agent, and could page the owner without limit.

## Decision

1. **Deciding is its own scope**, `approvals:decide`. The key that filed a request, every key of the same agent and every key of the same name are refused
   (`own_request`).
2. **A key writes its own tasks**: those it created or that its agent is assigned to. `tasks:any` lifts that. A key cannot assign another key's task to its own
   agent.
3. **A worker's card has one owner.** The database refuses an `external_ref` that a live task from another source holds. It is a trigger and not a unique index,
   because one integration may reuse its own id, and an index cannot be created over duplicates that exist.
4. **A card is acted on only with proof.** The app unblocks or cancels a card only if a delegation, or a key with `tasks:any`, put it on the task. An agent's own key proves nothing: it could name any card.
5. **Limits.** Per key, 240 requests a minute and 30 interruptions an hour. For the owner, at most 10 alerts an hour and 2 in a quiet period. For the model, a number of
   calls a day. What is held back waits in the briefing.
6. **Alerts are plain messages** unless you choose otherwise. Other people's words do not start an agent by default (`ATLAS_ALERT_CHANNEL`).

## Consequences

- Keys that existed before kept what the old rules implied, so nothing broke. Take `tasks:any` away from keys that do not need it.
- An assistant cannot pass on the answer to a question it asked itself. You answer in the app.
- The database's webhook still proves itself with a shared secret and not with a signature, so whoever captures one delivery can forge another. Keep that path on
  a private network or behind TLS.

## Amendments

### A1. The edges of points 1 and 2 (December 2026)

- `own_request` and `not_task_owner` are values of `details.reason`. The error code is `forbidden`. For `own_request`, key names are compared without case or outer spaces.
- Through the webhook, `agent:act` is enough to update or comment on any task, because that scope can already do both through the Agent API. It is not enough to ask
  for an approval: a blocked task that the request names must be the key's own, or the key holds `tasks:any`.
- A question never carries a worker's card. `external_ref` in an approval request only finds the blocked task.
- The rule about assigning holds for editing a task. Delegating does not check it: `agent:act` may hand any task without a card to any agent that has a Hermes worker, its own included.
