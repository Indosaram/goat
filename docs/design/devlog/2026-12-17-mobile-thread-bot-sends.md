# Hub bot sends from mobile threads (#6208)

## Plan and audit

Base `origin/goat2` at `e75a058c83d63bc06a51027a034fbab2add833a6`, branch `goat/807f17fe`.
Inferred from `packages/client-runtime/src/goat2/shellProjection.ts:374` and
`crates/goat2-contracts/src/bot.rs:436` on that base, the bot card distinguishes chats from
workers. Only the active roster can prove a session or tab belongs to a bot.

Capture the applied owner before the mobile outbox writes, including early hydration and MCP
sends. Preserve that tuple through storage, uploads, compaction and retry. Check the thread's
own environment at the shared start-turn command, including voice, continuation and cloud retry.
Read the owner-qualified roster on the dispatch session and recheck the route before sending.
A refusal returns the queued content to the draft through existing recovery. Keep standalone
and worker sends unchanged. Exercise the mobile and client-runtime paths against a host double,
then run typecheck, lint, ratchets and diff checks.

## Decisions

The composer captures the tuple before asynchronous work. If the shell has not loaded,
the outbox saves the environment reading and lets the delivered card classify the thread.
A worker can carry a bot ID, so only bot conversations use the snapshot. A legacy queued
item without a tuple cannot acquire one on retry. A confirmed Hub refusal preserves voice
text as a draft. The one-reply override uses the same check and keeps its hold on failure.

The initial layer check rejected five state-to-feature imports. The applied readings now
live in `apps/mobile/src/state/mobilePoolReadings.ts`. The existing GoatBot home boundary
exposes route validation. No allowlist changes.

## Observed verification

Before production changes at the base, `pnpm --filter @goat/mobile test --maxWorkers=4 mobilePoolOwner.session.test.ts thread-outbox.test.ts`
failed 6 and passed 50. The main and member tab frames had no owner, orphaned and changed
or unavailable routes sent a frame, and the persisted tuple was missing. Before the override
fix, `pnpm --filter @goat2/client-runtime test --maxWorkers=4 botModelPolicyMethods.test.ts` failed 1 and passed 8.
The unavailable route was accepted.

The local change passed the following checks.

- `pnpm --filter @goat/mobile test --maxWorkers=4 mobilePoolOwner.session.test.ts thread-outbox.test.ts threadOutboxDelivery threads.prepare.test.ts thread-outbox-flush.test.ts use-thread-composer-state thread-route-fallback.test.tsx McpAppWebView.test.tsx resume-thread.test.ts GoatBotScreen.modelDock.test.tsx proactiveClient.test.ts liveConversation.test.ts useMobileBotRoster.poolHome useMobileGoatBotSession.outbox.test.tsx startupModuleGraph.test.ts LiveOrb.test.tsx` passed 433 tests across 23 files.
- `pnpm --filter @goat2/client-runtime test --maxWorkers=2 goat2/botMethods goat2/botChannelMethods goat2/botModelPolicyMethods goat2/commandMethod goat2/session.test.ts operations/commands.test.ts operations/dispatch.socketLoss.test.ts goatBot/availability.test.ts` passed 332 tests across 11 files.
- `pnpm -r typecheck` passed all 21 projects. `pnpm --filter @goat/mobile typecheck`
  also passed after the final voice recovery change.
- `pnpm lint:oxlint`, `python3 scripts/check-frontend-layers.py`, `pnpm check:ratchets` and
  `git diff --check` passed. The final report counted zero frontend layer violations.

NOT RUN: Release Hermes simulator and paired live-host UI verification. The lead owns this proof.
NOT RUN: Remote CI. Delivery is one local commit only.
