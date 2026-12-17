# Hub bot sends from thread views, web and mobile (#6208)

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

## 2026-12-17 review follow-up

The lead reported three P1 findings and one P2 against `129114cd02c7debf37c83d03662a8e98462e0739`.
The local baseline was `goat/75e0528c` at `e0b1474c507250c43d0525f517ae71bb1c4a608a`.
GOAT 1 at `bd37d35b333b06b79ef3de8c69716730300e1510` passes the message straight through
`apps/mobile/src/state/use-thread-composer-state.ts:747` and
`apps/mobile/src/state/thread-outbox.ts:18`. It has no Hub owner to preserve.

### Plan and decisions

- Capture the applied reading at every composer tap before the first await. An explicit
  `undefined` prevents the enqueue helper from acquiring a new owner. Hydration calls the
  helper synchronously. MCP captures its own destination and reading before confirmation
  and refuses if the conversation changes. Both paths lack an authoritative card.
- Persist `classificationUnknown` through the existing optional outbox schema. Recover such
  a message once through draft restoration when the live shell settles without its card.
  Preserve ordinary removal for known non-bot messages. Carry the reading through uploads
  and compaction to the final card check in `apps/mobile/src/state/threads.ts`.
- Share the first override reading between the mobile hook and client runtime by environment
  and request ID. `packages/client-runtime/src/goatBot/availability.ts` retains this
  small entry for the app process lifetime. It survives replacement wires and dock remounts.
  No held text or connection is stored. Revalidate the current roster on each send.
- Keep a secondary-scoped remote conversation on its authorized connection when a paired
  Hub agrees. Recheck both readings after the roster read, including the secondary grant.

### Observed checks

With tests added before the corresponding production edits on the local baseline:

- `pnpm --filter @goat/mobile test --maxWorkers=4 use-thread-composer-state.redirect.test.ts threadOutboxDelivery.permissions.test.ts thread-outbox.test.ts proactiveClient.test.ts`
  failed 5 and passed 106. Both detail-only sends omitted the tap reading (generation 1 and
  no reading), storage lost the unknown flag, the missing card lost text, and an agreeing
  direct connection blocked the remote chat. The first fix passed all 111.
- `pnpm --filter @goat2/client-runtime test --maxWorkers=2 goat2/botModelPolicyMethods.test.ts`
  failed 1 and passed 10. A replacement wire sent generation 2 under the first request
  ID. The fix passed all 11, including a retry under generation 1 after rejecting 2.
- An additional test during implementation found that a card appearing during uploads
  could lose the reading at dispatch. `pnpm --filter @goat/mobile test --maxWorkers=4 threadOutboxDelivery.permissions.test.ts`
  failed 1 and passed 49. After carrying the reading to startTurn, the same command
  with `thread-outbox-flush.test.ts` added passed 55.

On the final local code, both suite commands in **Observed verification** above were rerun
with the new cases included. Mobile passed 440 tests across 23 files and client-runtime
passed 334 across 11 files. Neither suite skipped tests.

The first `pnpm check:ratchets` run rejected a separate helper file at 354/353
client-runtime production files. Moving the helper to the existing availability module
restored 353/353 without changing a limit. An intermediate `pnpm -r typecheck` then reported
five TS7006 errors from the web project at `packages/client-runtime/src/rpc/session.ts:309,331`.
The helper now refers directly to the owner type in `ChannelListBotsInput` from contracts,
avoiding a dependency on the operations module. No web or RPC edits.

`pnpm lint:oxlint` and `python3 scripts/check-frontend-layers.py` passed with zero new
layer violations. `node scripts/check-discipline.ts HEAD "$(git write-tree)"` reported zero
findings on the staged changes. `git diff --check` and `git diff --cached --check` passed.

The final `pnpm -r typecheck` passed all 21 projects. The final `pnpm check:ratchets`
passed across 12,323 source files with zero frontend layer violations and 353/353
client-runtime production files.

NOT RUN: Release Hermes simulator or paired live-host UI verification, excluded by the lead.
NOT RUN: Remote CI, push and PR, excluded from this local-only follow-up.

## Web: thread views send under the Hub fence (lead, 2026-12-17)

Observed on base `e75a058c83`: `apps/web/src/threads/thread-mode/ThreadColumn.tsx` sent
`send_input` with only `threadId` and `machine`, so a Hub-managed host refused every send from a
bot conversation opened in Threads (`crates/goat2-host-core/src/core/commands/send_owner.rs`
`check_send_owner`). Bot Home already sent `botId` and `expectedPoolOwner`
(`apps/web/src/bot-home/poolMainBot.ts` `botSendTarget`).

Commits `4031026c4b`, `5bfb80ebd7`, `5a332fbb72`, `e0b1474c50`:

- `threadSendTarget` (`apps/web/src/bot-home/poolMainBot.ts`) attaches the fence only when the
  current verified roster holds the conversation on that machine (session or any chat tab, as
  `BotProfile::owns_chat` counts them). It returns null for another machine's copy, a bot outside
  the roster, or a known Hub whose roster is still unverified. Standalone and ordinary threads keep
  their old target.
- `apps/web/src/threads/thread-mode/useHubThreadSend.ts` watches the roster for bot cards (also in
  a desktop popout), shows `composer.hubBotUnavailable` and keeps the text. `ThreadColumn.tsx` uses
  it for composer sends (every `send_input` mode), visual follow-up and `/compact`. The target is
  pinned before an approval is declined and refused if the Hub tuple moved meanwhile.
- The Changes panel (`ReviewCommentBatchBar.tsx`) and live voice (`LiveVoiceWorkspaceHost.tsx`)
  use the same target.

Reviews (Codex `gpt-6.3-astra`, high): round 1 found 0 P0 / 1 P1 (fence not pinned across the
approval decline) / 3 P2; round 2 found 0 P0 / 0 P1 on web. All were fixed.

Observed verification on `e0b1474c50`:

- `npx vitest run src/threads/hubBotThreadSend.component.test.tsx` (apps/web): 7 of 8 failed on the
  base source (`send_input` without `expectedPoolOwner`); all pass now. The pinned-approval test
  failed with the pin removed.
- `npx vitest run --project unit src/bot-home src/threads src/changes src/sideChat src/popout src/voice`
  (apps/web): 123 files, 966 passed, 1 skipped (pre-existing).
- `npx playwright test e2e/hub-bot-thread-send.spec.ts e2e/fleet-auto-hub.spec.ts` (apps/web): 4
  passed. The new spec failed on the base source on the missing `expectedPoolOwner`.
- `pnpm --filter @goat2/web typecheck`, `pnpm -r typecheck`, `pnpm lint:oxlint`,
  `pnpm check:ratchets`, `python3 scripts/check-frontend-layers.py`, `node scripts/check-discipline.ts`,
  `git diff --check`: all passed.
- `cargo test -p goat2-host-core --lib send_owner`: 1 passed (host fencing unchanged).

NOT RUN: a Hub with a real secondary machine end to end; covered by the fake-host e2e and component tests.
NOT RUN: iOS Release Hermes simulator check of the mobile commits on this build machine (no Xcode); the coordinator runs it on another Mac.
