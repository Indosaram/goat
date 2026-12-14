# Mobile Long-Thread Open, Scroll & Streaming Hot-Path Optimization

## Goal

Deliver a measurable step-change in shared iOS + Android long-thread streaming, tool-completion, and history-paging JS/React responsiveness inside `apps/mobile/src/features/threads/**` without changing architecture, UX, selection, accessibility, actions, history anchoring, streaming cadence, or fallback behavior.

## Scope & Work Class

- **Class:** C3 (crosses pure native row batch planning/mapping, timestamp formatting, React feed hooks, and the native feed adapter boundary; zero wire/native/navigation/composer changes).
- **Owned production paths:**
  - `apps/mobile/src/features/threads/threadFeedNativeRowMapper.ts`
  - `apps/mobile/src/features/threads/ThreadFeedNativeAdapter.tsx`
  - `apps/mobile/src/features/threads/thread-feed/useThreadFeedPresentation.ts`
  - `apps/mobile/src/features/threads/thread-feed/useStableFeedRows.ts`
  - `apps/mobile/src/features/threads/turnArtifactCards.logic.ts`
  - `apps/mobile/src/features/threads/messageTimestamp.ts`
- **Excluded:** Composer, navigation, perf harness (`apps/mobile/src/perf/**`), native modules (`apps/mobile/modules/**`), `apps/mobile/src/lib/**`, `apps/mobile/vite.config.ts`.
- **Non-duplication:** Built on top of PR #6011 (`e57b5f3a47`, burst memoization of `nativeMessages` and `userReasons`) and PR #6026 (`73988aaa0f`, Rust SSOT reducer + zero-JSON JSI batching).

## Baseline & Audit Evidence

Baseline commit: `32cec457f673e4979bbc1871c3198297ca1f6c5f` (`origin/goat2` at `deb3338fc8a7ea8a227ad40689290041c0c198ba` adds two web-only commits `#6034` and `#6035`).

### Root causes identified (pinned to `32cec457f673`)

1. **`apps/mobile/src/features/threads/threadFeedNativeRowMapper.ts:395-459` (`planRowBatch`), `:360-384` (`sameFields`), `:267-358` (`mapThreadFeedRows` / `overlayLiveTexts`), `:525-559` (`createNativeFeedSender`):**
   - `planRowBatch` lacked `if (held === next) return null`, and `createNativeFeedSender.pump()` unconditionally re-invoked `pump()` after every accepted batch while `held === target`, running `planRowBatch(sent, sent, revision)` twice per delta.
   - Every `planRowBatch` call allocated `held.map(...)` tuple arrays, `new Map(...)`, `next.map(...)`, `new Set(...)`, `keptHeld` + `.join("\u0000")`, `keptNext` + `.join("\u0000")`, and `removed`, even for identical-order text-only updates, pure tail appends, pure head prepends, or pure tail removals. The `\u0000` join also missed reorders when row IDs contained `\u0000`.
   - `sameFields` cloned both rows via `withoutLanes` and ran recursive `Object.keys().sort()` + `JSON.stringify` (`stableJson`) on every non-identical object.
   - `mapThreadFeedRows` cached `message` entries via `WeakMap` (`#6011`) but recreated every `activity-group` tool row, `work-toggle`, `run-fold`, `thinking`, `sent-message`, and `checkpointSummary` diff row on every call.
   - `overlayLiveTexts` always allocated a fresh array via `rows.map(...)` even when no streaming assistant row changed.
2. **`apps/mobile/src/features/threads/ThreadFeedNativeAdapter.tsx:248-255,296-337,456`, `thread-feed/useThreadFeedPresentation.ts:14-41`, `thread-feed/useStableFeedRows.ts:32-47`, `turnArtifactCards.logic.ts:72-86`:**
   - `useStableFeedRows` always returned a new array via `next.map(...)` even when every row kept identity, and `useThreadFeedPresentation` passed the fresh rest `props` object and built `new Set(Object.entries(...))` on every render.
   - `onAccepted` unconditionally allocated `new Set(held.map((row) => row.id))` and called `setHeldIds(...)` on every accepted batch (including pure `appendText` deltas), triggering a second full React re-render per streaming delta.
   - `createTurnArtifactsCache()` lacked `if (feed === lastFeed) return previous;` (unlike `createTurnThreadTargetsCache`).
   - `hasTurnCards` and `nativeThreadFeedBlocker` ran unmemoized on every render.
3. **`apps/mobile/src/features/threads/messageTimestamp.ts:22-65`:**
   - Re-parsed ISO strings and called `Intl.DateTimeFormat.format()` 3–6 times per message (including re-formatting `nowMs` on every message).

### Phase A Independent Design Audit (Neon + Neon)

- **Task ID:** `thr_04da507a99d2fcfc2ace14066387a3e5` (`antigravity` / Gemini 4 Neon, `thought_level: high`, `role: review`).
- **Verdict:** `BLOCK` with 4 P1 design constraints and 3 P2 recommendations, all resolved before implementation:
  1. **P1-1 (`messageTimestamp.ts`):** Decoupled `nowMs` day formatting from `ZONE_RECHECK_MS` via `nowDayParts(f, nowMs)` keyed by `(timeZone, Math.floor(nowMs / 1_000))` using `Intl` only (preserving Hermes `react/react-native#59131` safety and exact midnight/DST/explicit-`nowMs` rollovers); per-formatter `Map` bypassed without clearing when explicit `nowMs` is passed, and cap raised to `16_384` (P2-6).
  2. **P1-2 (`planRowBatch` fast paths):** Enforced ID-match and slice-disjointness checks **before** `if (old === row) continue;` in Fast paths 2, 3, and 4; capped Fast path 4 at `MAX_FAST_SLICE = 128` with duplicate-free tail validation; kept `next.length === 0` on generic fallback; replaced `\u0000` join with an allocation-free two-pointer kept-ID equality scan.
  3. **P1-3 (`useThreadFeedPresentation.ts` & React Compiler):** Destructured all 7 `props` fields before `useMemo` with full dependency lists (including `feedCache`), verified with `src/reactCompilerCoverage.test.ts` (2,026/2,026 passing, 0 bailouts, `deriveThreadFeedPresentation` cached = `[true]`).
  4. **P1-4 (`mapThreadFeedRows` WeakMaps):** Keyed `nativeCheckpointDiffs` by `checkpoint` validating `id`, `path`, and `turnId`; keyed `nativeActivities` by `activity` validating `collapsed` and expanded `getFullDetail()` output without calling `getFullDetail()` when collapsed; keyed `nativeThinkingRows` by `entry` validating `label`.
  5. **P2-5 (`sameFields`):** Direct JSON-equivalent comparator skipping `"text"` and `"output"` **only** at top level (preserving nested `PlanRow.items[i].text`), ignoring `undefined` object keys, matching `-0 === 0` and JSON-null normalization for non-finite numbers, keeping `withoutLanes(row)` on emitted `updateItem`.
  6. **P2-7 (`ThreadFeedNativeAdapter.tsx` & `createNativeFeedSender`):** Gated memoized `nativeThreadFeedBlocker` on `earlyBlocker === null`; added `if (!mustReset && sent === held) return;` at the top of `pump()`.

## Red-First Regressions (observed failing on `32cec457f673` before edits)

1. `threadFeedNativeRowMapper.test.ts` (3 red failures):
   - Non-message rows (`activity-group`, `work-toggle`, `run-fold`, `thinking`, `sent-message`, `diff`) failed identity reuse (`toBe`).
   - `overlayLiveTexts` returned a fresh array reference instead of `rows` when no streaming assistant text changed.
   - `planRowBatch` returned `null` instead of `resetWindow` for swapped rows with NUL-containing IDs (`"a\u0000a"` vs `"a"`).
2. `threadFeedNativeSender.test.ts` (1 red failure): `onAccepted` did not pass `idsChanged` (`undefined` instead of `true/false/false/true/true`).
3. `ThreadFeedNativeAdapter.test.tsx` (1 red failure): 10 `onAccepted(rows, false)` callbacks triggered 10 extra adapter React commits instead of 0.
4. `threadFeedNativePerf.test.ts` (2 red failures):
   - `useStableFeedRows` returned a fresh array reference on identical inputs (`toBe` failed).
   - `createTurnArtifactsCache` rescanned `activities` twice on the same `feed` reference (`reads = 2` instead of `1`).
5. `messageTimestamp.clock.test.ts` (1 red failure): repeated same-day formatting re-ran `Date.parse` + `Intl.DateTimeFormat` on every call.

## Before vs After Benchmarks (Observed, Node/V8, Same Fixture)

Command: `GOAT2_NATIVE_FEED_PERF=1 pnpm --filter @goat/mobile test --maxWorkers=1 src/features/threads/threadFeedNativePerf.test.ts`
Methodology: 2 warmup iterations + 9 measured iterations per fixture size; timings (ms p50 / p95 / max) reported separately from deterministic work counts. Note: Node/V8 desktop measurements prove algorithmic and JS/React work reduction, not mobile device FPS.

### Timings (ms, p50 / p95 / max)

| Workload | Rows (mapped) | Before p50 / p95 / max (ms) | After p50 / p95 / max (ms) | p50 Speedup |
| --- | ---: | ---: | ---: | ---: |
| `createNativeFeedSender` 60 streaming text deltas | 220 (239) | 4.401 / 5.041 / 5.041 | 0.196 / 0.237 / 0.237 | **22.5×** |
| `createNativeFeedSender` 60 streaming text deltas | 1,000 (1,084) | 16.606 / 17.141 / 17.141 | 0.473 / 0.503 / 0.503 | **35.1×** |
| `createNativeFeedSender` 60 streaming text deltas | 10,000 (10,834) | 233.173 / 233.961 / 233.961 | 3.645 / 4.958 / 4.958 | **64.0×** |
| `overlayLiveTexts` + `planRowBatch` 60 text deltas | 220 (239) | 2.947 / 3.315 / 3.315 | 0.648 / 0.757 / 0.757 | **4.5×** |
| `overlayLiveTexts` + `planRowBatch` 60 text deltas | 1,000 (1,084) | 9.390 / 9.691 / 9.691 | 0.957 / 1.652 / 1.652 | **9.8×** |
| `overlayLiveTexts` + `planRowBatch` 60 text deltas | 10,000 (10,834) | 123.806 / 127.436 / 127.436 | 4.142 / 4.618 / 4.618 | **29.9×** |
| `mapThreadFeedRows` (real `Intl`) + `planRowBatch` (20 updates) | 220 (239) | 10.342 / 10.620 / 10.620 | 0.596 / 1.558 / 1.558 | **17.4×** |
| `mapThreadFeedRows` (real `Intl`) + `planRowBatch` (20 updates) | 1,000 (1,084) | 48.005 / 48.536 / 48.536 | 2.235 / 2.734 / 2.734 | **21.5×** |
| `mapThreadFeedRows` (real `Intl`) + `planRowBatch` (20 updates) | 10,000 (10,834) | 525.521 / 533.376 / 533.376 | 23.154 / 23.717 / 23.717 | **22.7×** |
| `planRowBatch` 15 pure tail tool appends | 220 (239) | 0.488 / 0.869 / 0.869 | 0.167 / 0.221 / 0.221 | **2.9×** |
| `planRowBatch` 15 pure tail tool appends | 1,000 (1,084) | 2.190 / 2.411 / 2.411 | 0.320 / 0.341 / 0.341 | **6.8×** |
| `planRowBatch` 15 pure tail tool appends | 10,000 (10,834) | 29.192 / 30.208 / 30.208 | 1.933 / 4.649 / 4.649 | **15.1×** |
| `planRowBatch` 50-row history head prepend | 220 (239) | 0.027 / 0.028 / 0.028 | 0.006 / 0.010 / 0.010 | **4.5×** |
| `planRowBatch` 50-row history head prepend | 1,000 (1,084) | 0.116 / 0.123 / 0.123 | 0.018 / 0.026 / 0.026 | **6.4×** |
| `planRowBatch` 50-row history head prepend | 10,000 (10,834) | 1.839 / 2.295 / 2.295 | 0.242 / 0.310 / 0.310 | **7.6×** |

### Deterministic Counts

| Count | Before | After |
| --- | ---: | ---: |
| `onAccepted(..., idsChanged=false)` out of 60 streaming text deltas | 0 / 60 | **60 / 60** |
| Extra `ThreadFeedNativeAdapter` commits on 10 `idsChanged=false` accepts | 10 | **0** |
| Unchanged non-message rows rebuilt in `mapThreadFeedRows` (8-row mixed fixture) | 7 | **0** |
| `Date.parse` / `Intl` calls on 200 same-day cached `createMessageTimeFormatter` calls | 200 | **0** |
| `createTurnArtifactsCache` rescans on unchanged `feed` reference | 2 | **1** |
| `planRowBatch` parity vs `referencePlanRowBatch` (26 edge cases + 500 randomized steps) | NUL reorder bug | **526 / 526 exact match** |

### Existing `long-thread-perf.test.tsx` Parity (28,281 lines, 3 runs)

- Before (`32cec457f673`): `coldOpenMs: 4.83`, `pageBackMs: 242.09`, `liveStreamMs: 891.24`, `snapshotsDuringLive: 5`, `directEventsDuringLive: 248`, `childStatusRoundSnapshots: [1,1]`, `childExcerptRoundSnapshots: 0`, `turnThreadTargetsMapChanges: 0`.
- After: `coldOpenMs: 5.32`, `pageBackMs: 240.06`, `liveStreamMs: 927.32`, `snapshotsDuringLive: 5`, `directEventsDuringLive: 248`, `childStatusRoundSnapshots: [1,1]`, `childExcerptRoundSnapshots: 0`, `turnThreadTargetsMapChanges: 0` (all invariants preserved; `long-thread-perf.test.tsx` exercises wire/projection/markdown layers outside `ThreadFeedNativeAdapter`).

## Verification Proofs

- `pnpm --filter @goat/mobile test --maxWorkers=4` (20 threads suites, 109/109 tests): **PASS**.
- `pnpm --filter @goat/mobile test --maxWorkers=4 src/reactCompilerCoverage.test.ts` (2,026/2,026 tests, 0 bailouts, `deriveThreadFeedPresentation` cached = `[true]`): **PASS**.
- `pnpm --filter @goat/mobile typecheck`: **PASS (0 errors)**.
- `pnpm check:ratchets`: **PASS** (`frontend-layer-violations: 0 / 0`, `non-null-assertions: 0 / 0`, `casts-to-any: 0 / 0`, `mobile-file-lines-over-1000: 26 / 26`).
- `pnpm lint:oxlint`: **PASS (0 warnings, 0 errors across 12,513 files)**.
- `python3 scripts/check-layers.py --manifests`: **PASS (65 crates, 0 violations)**.
- `NOT RUN:` Native iOS/Android builds, device/simulator/emulator tests, and Release Hermes paired E2E screenshots (explicitly deferred to integration head per lane brief).

## Active Branches/SHAs

| Branch | Owner | Scope | Tip SHA (date) |
| --- | --- | --- | --- |
| `goat2_speed1214_stream` | stream perf lane | `apps/mobile/src/features/threads/**` | Pending Phase C code review & final commit |

## Open Gaps

- Phase C independent Neon code review pending.
- Release Hermes iOS Simulator / Android emulator paired E2E and frame-time verification handled on the integration head.
