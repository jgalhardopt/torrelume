# ADR-0014: an approval decision is one transaction

Status: accepted, September 2026

**Context.** A decision writes three things: the approval, the unblocked task and the event. As separate requests, a failure in
between left a decided approval on a task that stayed blocked, and nobody could unblock it.

**Decision.** The function `decide_approval` does all three in one transaction. The condition `decision = 'pending'` is the
compare-and-set: the second of two answers gets `decided: false`, which the callers turn into `409`. Only the service role may
execute it; the web action and the Agent API both call it after their own checks.
