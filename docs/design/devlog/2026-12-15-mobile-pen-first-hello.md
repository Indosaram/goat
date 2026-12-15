# First mobile Pen hello on cold launch

## Baseline and decision

On `goat2_botopen1215_dial`, `4f6ac622f7ff` matched `f228f8aa9b7` under
`apps/mobile/src/connection`, `apps/mobile/modules/goat-pen` and the runtime connection and wire directories.
The restore path in `apps/mobile/src/connection/catalog-store.ts:390-400` can construct an existing
machine target without reading the compiled relay list. From that target, `platform.ts:98-128`
opens a socket. At `penSocket.ts:525-544`, even a cold build-list read waits for the secure-store
result. The native allowlist is shared by all sockets through `penRelays.ts:25-27`.
At `packages/client-runtime/src/goat2/session.ts:1000-1016`, readiness waits on the validated
wire hello and matching environment. Keep client core attachment before queued frames are delivered.

The first candidate was submitting the allowlist request alongside the key read. Pairing, racing
and direct upgrades stay on their existing paths. Preserve the late-open guard
also present in GOAT 1 at `bd37d35b333b`, `apps/mobile/src/lib/webSocketConstructor.ios.ts:147-151`.
That socket had no Pen build-list lookup to reuse.

The iOS default Expo queue is serial. See `apps/mobile/modules/goat-pen/ios/GoatPenModule.swift:231-235,261-263`.
The Android queue is also shared, as documented in `apps/mobile/modules/goat-pen/native-queue.test.ts:5-15`.
Parallel JS promises alone would overstate potential native overlap.

## Baseline checks

At `4f6ac622f7ff`, `pnpm --filter @goat/mobile typecheck` exited 0.
The 18-file connection selection passed 200 tests including the roaming integration suite.
The initial `pnpm check:ratchets` could not load the web compiler from a mobile-only install.
Installed the locked web workspace dependencies for that gate.

Grok audit identified the shared queue ordering risk. The production key loader imports its store
before submitting the read. An early relay lookup could precede that submission. Even if ordered,
a rejected list is memoized for the launch, including an otherwise cancelled or keyless open.
Leave that dependency unchanged. The baseline ratchets passed with web dependencies restored.

## Revised target

At the same base, `apps/mobile/src/connection/penSocket.ts:565-591` waits for native dial
completion before calling `attachMobileClientCore`. At `apps/mobile/src/connection/client-core.ts:81-85,215-233`
module resolution uses only the Expo loader. The socket ID first becomes necessary for attachment.
The native implementations create the core socket table at attachment, as documented in
`apps/mobile/modules/goat-pen-rs/ios/GoatPenRsModule.swift:26-30` and
`apps/mobile/modules/goat-pen-rs/android/src/main/java/expo/modules/goatpenrs/GoatPenRsModule.kt:21-26`.
The second candidate starts lookup during an ordinary foreground dial. Preserve attachment,
scope and close ordering. Compare identical simulated delays through the first accepted wire hello.

`GOAT2_FLEET_PERF=1 pnpm --filter @goat/mobile test src/connection/ src/hermesRuntimeSafety.test.ts src/startupModuleGraph.test.ts modules/goat-pen/native-queue.test.ts --maxWorkers=4`
passed 549 tests in 49 files on the baseline, including the opt-in fleet measurement.
