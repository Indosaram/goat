# Deleting failed bot tasks and retrying their work

## Goal

A failed setup can leave a task visible and prevent a fresh start under the same title. Issue #5893 asks for confirmed deletion, explicit permission for a bot to delete its own work, and an early error for worktree requests outside Git.

## Baseline and decisions

Observed at `084ca60dfaeeaec8f7abd00b3354839dee533326` on 2026-12-13.

- In the web test host, the task row disappeared on archive but the title remained as Running. The issue reported Failed. The extra row appeared when a working ledger entry still named the archived card. `apps/web/src/host/cardSelectors.ts:140` filters cards and `apps/web/src/slot-features/bot-inspector/BotOverviewTasks.tsx:147` adds unmatched work. Preserve genuine queued work.
- `crates/goat2-host-core/src/core/actor/preparation.rs:68` reports the preparation error without ending a run. The watchdog at `crates/goat2-host-bot/src/bot/watchdog.rs:384` expects a previous run. Use the structured retry flag to distinguish a final refusal from a recoverable one.
- GOAT 1 at `bd37d35b333b06b79ef3de8c69716730300e1510`, `apps/server/src/orchestration-v2/ThreadDeletion.ts:70-88`, cancels active runs. GOAT 2 at `crates/goat2-host-core/src/core/actor/handle.rs:69` has the same behavior. Keep that facility for internal cleanup. People and bots must stop active work before deleting a thread.
- The host already has a recovery policy and a person-only purge operation. A bot needs explicit per-call approval even with full access. The reference is `crates/goat2-host-mcp-dispatch/src/mcp/part5_ops.rs:1259`.

## Baseline verification

- The existing forced deletion regression in `crates/goat2-host/tests/thread_actions.rs:2807` passed. The web BotOverviewTasks and botActivity tests passed 21 cases. The browser assertion that archiving removes the title failed with a remaining ledger row.
- The existing single-call project approval integration test passed. Web typecheck, ratchets, frontend layers, i18n, the task component React Compiler check and catalog code generation check passed on the base.
- The design review accepted the public command boundary. A separate plan review found no blocking issues. It clarified that the internal force-delete path must remain available. The admission review identified a specific replay hazard in `crates/goat2-host-mcp/src/mcp/mod.rs:275`. An approval handoff must leave the exact key available for the approved call.
- The existing task admission test `a_bots_task_create_goes_through_its_work_ledger_only_with_the_switch` passed at the base. It covers live duplicates, the lane limit, and person stops.
