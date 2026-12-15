# Mobile Account entry

## Goal and plan

Investigate the reported intermittent error on entering the account profile. Reproduce it
before changing production code. This C2 slice covers the shared iOS and Android screen
lifecycle only. Preserve the controls, host API, sign-in and deletion flows.

## Baseline and audit

- Observed at `ad8c76bf4a9e` on `goat2_botopen1215_settings`. Under
  `apps/mobile/src/features/`, `settings/SettingsRouteScreen.tsx:155` and
  `workspace/AccountMenuPopover.tsx:265` open `SettingsAccount`.
  `settings/goat-settings-screens.ts:58` links it to `settings/account`.
  In `apps/mobile/src/i18n/translations/{en,ko}.json:4341`, key
  `edaebeea1915f9c1` maps Account to 계정. No literal 내 정보 was found.
- Observed in GOAT 1 at `916b5ccc1b2`, `apps/mobile/src/features/settings/SettingsRouteScreen.tsx:137`
  opened SettingsAuth. It has no corresponding paired-host account status effect to lift.
- Inferred from `apps/mobile/src/state/environments.ts:39` and
  `apps/mobile/src/features/settings/SettingsAccountRouteScreen.tsx:134` on the baseline.
  A presentation refresh can retrigger a focused request. Older requests can still
  write shared status or local loading and error state after focus or target changes.

## Verification plan

Register a mounted SettingsAccountRouteScreen test in the mobile React project. Use synthetic
Pen responses, Korean catalog text, changing presentations and targets, delayed account
switches, blur, back and reopen. Assert current errors and retry remain actionable.
Limit any fix to demonstrated failures. Run focused tests with both compiler platform
settings, mobile typecheck, changed-line checks and a separate Grok review before push.

NOT RUN: Native builds and paired device checks belong to the coordinating lane.

## Audit and reproduction

- Grok flagged the missing protection for requests already underway, including updates after
  account actions, and the duplicate sessions request on warm mount. Added tests for these
  cases, equivalent Korean translators, a disconnected machine reconnecting and session
  replies after an identity switch. The coordinator approved the one test registration.
- Observed before production changes with `pnpm --filter @goat/mobile test SettingsAccountRouteScreen.mounted`.
  Nine failures and one passing reconnect control. A second projected environment object
  caused two reads. An older error replaced a new machine's loading state or appeared after
  refocus. Old success replaced the reopened identity and restored the profile after
  successful sign-out or unbind. A fresh Korean translator retriggered a read.
  Warm reopen listed sessions twice and late session errors outlived the account or focus.
  The first four failures also reproduced with the Android Babel caller platform.
- Plan amendment. Invalidate status reads on focus cleanup and confirmed actions, check
  ownership before writing cache, error or loading state, and preserve genuine reconnection.
  Bound session loads on warm reopen and isolate prior session results from subsequent loads.
