# ADR-0016: delegated cards work in a git worktree

Status: accepted, September 2026

**Context.** A Hermes card without a workspace runs in an empty scratch folder. It does not inherit the board's working directory,
so a worker could not branch, commit or open a pull request.

**Decision.** The bridge script always asks for the workspace kind `worktree`. `TORRELUME_WORKSPACE=scratch` turns it off. The HTTP
contract does not change; this is policy on the Hermes side.

**Consequences.** Each card leaves a worktree behind, also cards that touch no code.
