# Keeping an open conversation usable across a reconnect

## Plan and audit

Base `goat2` at `75f3f896917`, branch `goat2_roam1214_chats`. Scope is the mobile client.
#6017 (`973a4c68509`) retains profiles and #6018 (`f9f9aaaad90`) retains cached rows and work.
Neither changes the editor's destination check or the dispatch completion race.
GOAT 1 at `916b5ccc1b2` tied editability to send permission in
`apps/mobile/src/features/goat-bot/GoatBotScreen.tsx:907` and returned early on access
loss in `apps/mobile/src/state/threadOutboxDelivery.ts:377,418,593`.

1. At `apps/mobile/src/features/goat-bot/GoatBotComposerPane.tsx:216`, allow local edits
   during reconnect only for an unchanged confirmed draft destination or the existing cold-start case.
   Keep send gated. Scope chat selection and late tab actions by computer and bot.
2. At `apps/mobile/src/features/threads/ThreadDetailScreen.tsx:288,1874`, avoid adding and
   removing a measured composer row during short warm retries. Keep cold and settled offline states.
3. Session grants reset when the transport disappears (`packages/client-runtime/src/state/session.ts:309`).
   In `apps/mobile/src/state/threadOutboxDelivery.ts:385,437,614` park unknown start-turn
   results before deferring on lost scope. Exercise normal sends, creation and compaction.
4. No wire, storage format, retry service or default changes. Verify with mounted React
   tests, outbox delivery tests, mobile typecheck, changed-file lint and ratchets.
   Integration owns device checks, network changes and measurements.

## Red evidence on the base

Observed with `pnpm --dir apps/mobile exec vp test run --maxWorkers=2` and targeted filters.
Ten new cases failed before production edits.

- A mounted bot editor became read-only. A late tab open selected the other host's
  same-named tab. The session read the older saved thread instead of the confirmed one.
  An old submit callback still accepted input after the connection dropped.
- The mounted thread inserted a status inset immediately during a warm retry.
  `ThreadDetailScreen.tsx:1037` measures the overlay, changing feed coverage.
- Returning grants reopened dispatch for an unacknowledged existing turn, creation
  and automatic compaction. Check and Discard cleared the uncertain state before
  removal succeeded. Keep the guard until removal completes.

## Audit amendments

At `a2e6533e3c1` a combined filtered run reported **19 failed**, one existing control
passed and 186 were filtered out. The extra failures cover late tab completion after a
newer pick, a recycled question action, missing refusal states, an interrupted dispatch
and entering the offline queue after refusal. Creation also omitted
`resendAfterSocketLoss: false`, enabling a second retry layer
(`packages/client-runtime/src/operations/commands.ts:649,697` at base).

- The reviewer's suggested retention of revoked chat data conflicts with revocation.
  Keep the purge and replace indefinite loading with the refusal reason. In a thread,
  forward typed authentication and permission failures to the existing error control
  immediately, without enabling offline queuing.
- The in-flight thread slot is held through settlement
  (`apps/mobile/src/state/threadOutboxDelivery.ts:183,747`). After it releases,
  the result must already be parked. Treat an interrupted turn as unconfirmed,
  including the case where no tagged wire error has arrived yet.
- Bot persistence already marks the attempt before ingest
  (`packages/client-runtime/src/goatBot/sendQueue.ts:294-302`). The new guard belongs
  before queue submission. Normal shell-backed thread selection wins before hydration
  (`apps/mobile/src/features/threads/ThreadRouteScreen.tsx:296-317`). Do not infer
  access to a missing shell and absent detail from an old view.
