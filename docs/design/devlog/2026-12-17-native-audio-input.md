# 2026-12-17 — Native Audio Input Across Codex, Antigravity/ACP & Composer Surfaces

- **Branch**: `goat/7a32e75e`
- **Base**: `ef62e52a1ff` (`origin/goat2`)
- **Work Class**: C4 (wire/contracts + Codex/ACP engine prompt serialization + Web/Mobile composer input surfaces)
- **Status**: In Progress (A-Gate Round 2)

## Problem & Audit Summary

GOAT 2 already parses `inputModalities.audio` from Codex `model/list`, parses ACP `promptCapabilities.audio`, and validates audio uploads in `goat2-host-assets`, yet native audio attachments do not flow end-to-end:

1. **Contracts & Capability Discovery**:
   - `ModelCapabilities` exposes `videoInput: Option<VideoInputCapabilities>` but lacks `audioInput: Option<AudioInputCapabilities>` describing per-file byte caps, cumulative inline/audio caps, and canonical supported MIME types.
   - `goat2-host-engines` does not fold `audio_input` into `supports_audio_input` or project `audioInput` in `provider.list` MCP metadata.
   - `AntigravityAccounts` does not persist `InitializeInfo.prompt_audio` and hardcodes `input_modalities.audio = None` on all Antigravity models even when the runtime advertises `promptCapabilities.audio: true` and the model is Gemini.
   - Generic ACP discovery (`probe_models.rs` / `probe_registry.rs`) ignores `InitializeInfo.prompt_audio`, so generic ACP agents that inline audio via `shared_prompt.rs` advertise no `audioInput` metadata and would falsely show `Path only` in the composer.
2. **Codex Engine (`crates/goat2-engine-codex`)**:
   - `protocol::client::UserInput` lacks `LocalAudio { path }` and `Audio { url }` wire variants defined in the Codex app-server v2 schema.
   - `attachments::codex_input` sends only `LocalImage` for images and never attaches native audio for audio-capable models (such as `gpt-6.3-astra` and `gpt-6.2-sol`).
3. **ACP Engine (`crates/goat2-engine-acp`)**:
   - `antigravity_prompt.rs` does not gate inline audio by model capability (allowing non-Gemini models like Claude or unknown `None` models to receive `ContentBlock::Audio`), does not check `size == 0` or a deterministic 30 MiB cumulative inline media budget on audio+video, does not canonicalize MIME aliases or infer generic binary MIME from extensions, and does not validate audio container headers before emitting `ContentBlock::Audio`.
   - `shared_prompt.rs` (generic ACP agents advertising `promptCapabilities.audio: true`) checks only `mime.starts_with("audio/")` without MIME canonicalization, generic-MIME extension fallback, or header validation on known formats.
4. **Shared Client, Web & Mobile (`packages/goat2-client`, `apps/web`, `apps/mobile`)**:
   - No shared `audioInput` resolver/classifier or `providerSanitize` validator for `audioInput`.
   - Web `ComposerPromptEditor` Finder/Explorer paste `attachOnly` includes images and videos but not audio files.
   - Web and Mobile `ComposerAttachmentStrip` show `Path only` delivery hints for video but give no delivery hint for audio attachments.
   - Mobile `resolvePickedFileMimeType` normalizes video MIME/UTIs but leaves picked audio files with generic MIME or Apple UTIs unnormalized.

## Audio Input Provider Matrix

| Provider / Driver | Native Audio? | Audio-Capable Models | Wire Block | Supported Canonical MIMEs | Limits |
|---|---|---|---|---|---|
| **Codex** (`goat2-engine-codex`) | Yes | Dynamic via `model/list` `inputModalities` containing `"audio"` (e.g. `gpt-6.3-astra`, `gpt-6.2-sol`) | `UserInput::LocalAudio { path }` for native extensions (`.wav`, `.mp3`, `.m4a`, `.webm`, `.ogg`); `UserInput::Audio { url: "data:<mime>;base64,..." }` capped at **8 MiB** raw for alias/extensionless files (`.weba`, `.oga`, `.bin`, etc.) | `audio/wav`, `audio/mpeg`, `audio/mp4`, `audio/webm`, `audio/ogg` | 50 MiB/file & 50 MiB cumulative audio for `localAudio`; 8 MiB raw cap for inline `audio` data URL fallback (larger alias files stay path-only) |
| **Antigravity** (`goat2-engine-acp`) | Yes | Gemini models when `promptCapabilities.audio == true` (Claude & `None` fail-closed) | ACP `ContentBlock::Audio` (`type: "audio"`, base64 + canonical `mimeType`) | `audio/wav`, `audio/mpeg`, `audio/mp4`, `audio/webm`, `audio/ogg`, `audio/flac`, `audio/aac` (`.opus` / `audio/opus` canonicalized to `audio/ogg`) | 20 MiB/file, 30 MiB cumulative inline media (images + audio + video; image-only prompts preserve existing 10 MiB/img & 50 MiB total contract) |
| **Generic ACP** (`goat2-engine-acp`, `shared_prompt.rs`) | Yes | Agent-advertised (`promptCapabilities.audio == true`) | ACP `ContentBlock::Audio` (`type: "audio"`, base64 + canonical `mimeType`) | Canonical `audio/*` (`wav`, `mpeg`, `mp4`, `webm`, `ogg`, `flac`, `aac`) + pass-through for other declared `audio/*` subtypes | 20 MiB/file, 30 MiB cumulative inline media |
| **Claude / Cursor / Grok / OpenCode** | No | None | Path-only fallback | N/A | N/A |
| **Pi / OpenCodex** | External proxy gap | Separate proxy metadata patch needed to advertise `"audio"` in `modelInputModalities` for `gpt-6.3-astra` / `gpt-6.2-sol` / `gemini-4-*` | N/A in this PR | N/A | N/A |

## 4-Layer Vertical Wiring Plan (Revised After A-Gate Round 1)

### Layer 0 — Shared Audio Sniffer (`crates/goat2-engine-api/src/audio.rs`)
- Shared by both `goat2-engine-codex` and `goat2-engine-acp`, aligned with `crates/goat2-host-assets/src/assets/mod.rs`:
  - `canonical_audio_mime(raw_mime: &str, name: &str, allow_generic_ext_fallback: bool) -> Option<&'static str>`:
    - Normalizes explicit audio MIMEs: `audio/wav|audio/x-wav|audio/wave` -> `audio/wav`, `audio/mpeg|audio/mp3` -> `audio/mpeg`, `audio/mp4|audio/m4a|audio/x-m4a` -> `audio/mp4`, `audio/webm` -> `audio/webm`, `audio/ogg|audio/opus` -> `audio/ogg`, `audio/flac|audio/x-flac` -> `audio/flac`, `audio/aac|audio/x-aac` -> `audio/aac`.
    - When `allow_generic_ext_fallback` is true and `raw_mime` is generic binary (`""`, `application/octet-stream`, `binary/octet-stream`, `application/unknown`): maps `.wav`, `.mp3`, `.m4a`, `.weba`, `.ogg`, `.oga`, `.opus`, `.flac`, `.aac` (deliberately NOT `.webm` so generic-MIME `.webm` stays video).
  - `is_valid_audio_header(canonical_mime: &str, prefix: &[u8]) -> bool` (reads a bounded 256-byte prefix only):
    - `audio/wav`: `RIFF` at `0..4` and `WAVE` at `8..12`.
    - `audio/mpeg`: `ID3` at `0..3` OR valid MPEG audio frame sync (`b0 == 0xFF`, `(b1 & 0xE0) == 0xE0`, version `(b1 >> 3) & 0x03 != 0x01`, layer `(b1 >> 1) & 0x03 != 0x00`, bitrate `(b2 >> 4) != 0x0F`, sample-rate `(b2 >> 2) & 0x03 != 0x03`).
    - `audio/mp4`: ISO BMFF box walk (`ftyp`/`moov` with allowed leading boxes `wide`/`free`/`skip`/`mdat`/`pnot`/`uuid`/`meta`).
    - `audio/webm`: EBML header `[0x1A, 0x45, 0xDF, 0xA3]` + case-insensitive `webm` doctype within prefix.
    - `audio/ogg`: `OggS` at `0..4`.
    - `audio/flac`: `fLaC` at `0..4`.
    - `audio/aac`: ADTS sync `(b0 == 0xFF && (b1 & 0xF6) == 0xF0)`, `ADIF` at `0..4`, or ISO BMFF (`ftyp`/`moov`).

### Layer 1 — Contracts & Host Manifest (`crates/goat2-contracts`, `packages/contracts-rs`, `packages/contracts`, `crates/goat2-host-engines`, `crates/goat2-engine-sdk`)
- `crates/goat2-contracts/src/probe.rs`:
  - Add `AudioInputCapabilities { max_bytes, max_total_bytes, mime_types }` using `#[serde(with = "crate::serde_util::safe_u64")]`, `#[ts(type = "number")]`, and `#[schemars(with = "u64")]` on both byte fields. (No unenforced `max_duration_seconds` field.)
  - Add `#[serde(default, skip_serializing_if = "Option::is_none")] #[ts(optional)] pub audio_input: Option<AudioInputCapabilities>` to `ModelCapabilities`.
  - Update all exhaustive `ModelCapabilities` literals across workspace (`crates/goat2-engine-codex/src/probe/models.rs`, `crates/goat2-engine-sdk/src/pi/probe.rs`, and any others).
  - Regenerate `packages/contracts-rs/` with `GOAT2_CONTRACTS_BLESS=1 cargo test -p goat2-contracts`.
- `packages/contracts/src/model.ts`: mirror `AudioInputCapabilities` and `ModelCapabilities.audioInput`.
- `crates/goat2-host-engines/src/providers/{capability_manifest.rs, mcp_list.rs}`:
  - Set `supports_audio_input = true` when `mc.audio_input.is_some()` or `inputs.audio == Some(true)`.
  - Project `audioInput` in `project_model_capabilities`.

### Layer 2 — Codex Engine (`crates/goat2-engine-codex`)
- `probe/models.rs` & `probe.rs`:
  - Populate `capabilities.audio_input = Some(codex_audio_input_capabilities())` (`max_bytes: 50 MiB`, `max_total_bytes: 50 MiB`, `mime_types: ["audio/wav", "audio/mpeg", "audio/mp4", "audio/webm", "audio/ogg"]`) when `inputModalities` contains `"audio"`.
  - Add `pub(crate) async fn supports_audio_input(conn, redact, slug, deadline) -> Option<bool>`: queries live `model/list`, returns `Some(true)`/`Some(false)` ONLY on a unique slug match, and `None` on timeout/RPC error/missing/ambiguous match (never cached).
- `protocol/client.rs`:
  - Add `UserInput::LocalAudio { path: PathBuf }` and `UserInput::Audio { url: String }`.
- `attachments.rs` (plus `attachments_audio.rs` / tests to keep files well under 1000 lines):
  - `codex_input` builds path-only text (preserving goal rewrite) + `LocalImage` items as today.
  - `has_audio_candidate(inputs: &[EngineInput]) -> bool`: fast check so non-audio turns never run `model/list`.
  - `append_codex_audio_inputs(thread, inputs, resolver, items: &mut Vec<UserInput>) -> Result<(), String>`:
    - Called ONLY when the active turn's model is confirmed audio-capable.
    - For each `ChatAttachmentType::File` matching Codex's 5 canonical audio MIMEs (with generic-binary extension fallback):
      - Resolve path; missing/unreadable file returns `Err("Failed to read attachment '<id>'.")`.
      - Check `0 < size <= 50 MiB`, cumulative audio `<= 50 MiB`, and `is_valid_audio_header(canonical_mime, prefix)`. Empty, oversized, or invalid-header files fail closed to path-only without charging the audio budget.
      - If file extension is directly accepted by Codex `LocalAudio` (`.wav`, `.mp3`, `.m4a`, `.webm`, `.ogg`), push `UserInput::LocalAudio { path }`.
      - Otherwise (valid alias/extensionless file such as `.weba`, `.oga`, `.bin`), if `size <= 8 MiB` (`CODEX_MAX_INLINE_AUDIO_URL_BYTES`), read bounded bytes and push `UserInput::Audio { url: format!("data:{canonical_mime};base64,{}", base64(&bytes)) }`; if `> 8 MiB`, stay path-only.
- `engine.rs`, `engine/actor_dispatch.rs`, `engine/actor_internal.rs`, `engine/actor_turns.rs`, `engine/actor_notifications.rs`:
  - Add `audio_input_support: HashMap<String, bool>` to `Actor`; clear it on `Notification::AccountLoginCompleted`.
  - Add `model: Option<String>` to `Owned`: `Some(selection.model.clone())` when GOAT starts the turn; `None` for adopted foreign turns.
  - **Adopting (`send_adopting_steer`)**: always sends `dispatch.input` path-only (the adopted turn keeps its own unknown model).
  - **Normal `start_turn` (`Configuring` -> `Internal::ConfigRead`)**:
    - `start_turn` builds `dispatch.input` path-only (preserving goal rewrite).
    - In `send_turn_start`, if `has_audio_candidate(&dispatch.inputs)`:
      - If `self.audio_input_support.get(&selection.model)` hits, pass cached `Some(bool)` directly; else query `crate::probe::supports_audio_input(&conn, &redact, &model, deadline)` inside the existing `ConfigRead` task.
    - In `Internal::ConfigRead`: cache `Some(b)` in `self.audio_input_support` (never cache `None`). If `Some(true)`, call `append_codex_audio_inputs(..., &mut dispatch.input)` (declining the turn only on unreadable attachment error; lookup `None` falls back to path-only, never declines).
  - **Active `steer_turn`**:
    - If `owned.model` is `None` (adopted turn) -> path-only.
    - If `owned.model` is `Some(model)` and `has_audio_candidate(&inputs)`:
      - Cache hit `Some(&true)` -> call `append_codex_audio_inputs` synchronously before queuing `WaitingSteer`.
      - Cache hit `Some(&false)` -> path-only.
      - Cache miss -> send path-only immediately (preserving `WaitingSteer` state machine, ordering, and `TurnFinished` guarantees) and spawn a non-blocking background warm (`Internal::AudioSupportCached { model, supported }`) so future steers/turns hit cache!

### Layer 3 — ACP Engine (`crates/goat2-engine-acp`)
- `agents/antigravity_prompt.rs` (+ sibling helper/test module to stay well under 1000 lines):
  - Shared Gemini predicate `model_accepts_audio(model)` (fail-closed on `None`, matching `model_accepts_video`).
  - `audio_input_capabilities(prompt_audio: bool, model: Option<(&str, Option<&str>)>) -> Option<AudioInputCapabilities>` (`max_bytes: 20 MiB`, `max_total_bytes: 30 MiB`, `mime_types: ["audio/wav", "audio/mpeg", "audio/mp4", "audio/webm", "audio/ogg", "audio/flac", "audio/aac"]`).
  - Replace two-pass `reserved_non_video_inline_media_bytes` with a **deterministic single admission plan** (emitting blocks in original attachment order):
    - Classify video BEFORE generic-extension audio so generic-MIME `.webm` stays `video/webm` while explicit `audio/webm` and `.weba` route to `audio/webm`.
    - Pass 1 (Images): validate & admit images using existing 10 MiB/image & 50 MiB total `Err` rules (image-only prompts > 30 MiB remain 100% intact); accumulate admitted image bytes into `inline_media_bytes` and `total`.
    - Pass 2 (Audio): in attachment order, gate on `init.prompt_audio && model_accepts_audio(current_model)`, check `0 < size <= 20 MiB`, `inline_media_bytes + size <= 30 MiB`, `total + size <= 50 MiB`, and `is_valid_audio_header(canonical_mime, prefix)`. Rejected audio falls closed to path-only WITHOUT charging either budget. Admitted audio emits `{"type": "audio", "data": base64, "mimeType": canonical_mime}`.
    - Pass 3 (Video): in attachment order, gate on `!legacy_release && init.prompt_embedded_context && model_accepts_video(current_model)`, check `0 < size <= 20 MiB`, `inline_media_bytes + size <= 30 MiB`, `total + size <= 50 MiB`, and container header. Rejected video falls closed to path-only WITHOUT charging either budget.
    - Non-inline files (PDF `resource_link`, legacy 1.4.5 linked video, inline text resources) retain existing order and 50 MiB `total` budget.
- `agents/antigravity_account.rs` & `agents/antigravity.rs`:
  - Thread `init.prompt_audio` alongside `init.prompt_embedded_context` into `Profile.prompt_audio`.
  - Populate `capabilities.audio_input` and `capabilities.input_modalities.audio = capabilities.audio_input.is_some().then_some(true)` across initial sign-in, catalog thinking probes, and live `config_option_update` refreshes.
- `probe_models.rs` & `probe_registry.rs`:
  - Add `pub prompt_audio: bool` to `LiveConfiguration` (populated from `init.prompt_audio` in `read_probe_session` and preserved in `apply_live_configuration`).
  - In `models_from_discovery`, when `discovery.is_some_and(|d| d.prompt_audio)`, attach `audio_input: Some(generic_acp_audio_input_capabilities())` (`20 MiB` / `30 MiB`) and `input_modalities.audio = Some(true)` so generic ACP providers advertising `promptCapabilities.audio` accurately report native audio support to UI and manifests.
- `engine/shared_prompt.rs`:
  - Keep exact failure order: empty (`Err`) -> size (`Err`) -> read (`Err`) -> header check!
  - For declared `audio/*` attachments: canonicalize recognized MIME subtypes (`audio/mp3` -> `audio/mpeg`, `audio/x-wav`/`audio/wave` -> `audio/wav`, `audio/m4a`/`audio/x-m4a` -> `audio/mp4`, `audio/opus` -> `audio/ogg`, `audio/x-flac` -> `audio/flac`, `audio/x-aac` -> `audio/aac`), validate header via `goat2_engine_api::audio::is_valid_audio_header` (returning `Err("Attachment '...' is not a valid audio file.")` on invalid bytes, matching `%PDF-`), and pass through unrecognized `audio/*` subtypes unvalidated.
  - For generic binary MIME with an audio extension (`.wav`, `.mp3`, `.m4a`, `.weba`, `.ogg`, `.oga`, `.opus`, `.flac`, `.aac`): if empty, oversized, or invalid header, stay path-only (preserving backward compatibility for files that previously stayed path-only).

### Layer 4 — Shared Client, Web & Mobile (`packages/goat2-client`, `apps/web`, `apps/mobile`)
- `packages/goat2-client`:
  - Add `src/audioMime.ts` (`audioMimeType`) and `src/audioInput.ts` (`AudioInputCapabilitiesLike`, `resolveModelAudioInput`, `classifyAudioDelivery`).
  - Update `src/providerSanitize.ts`: add `sanitizeAudioInputCapabilities` validating `Number.isSafeInteger(n) && n > 0` for `maxBytes`/`maxTotalBytes` and non-empty `mimeTypes` (dropping only malformed `audioInput`, never the model).
  - Update `src/providerManifest.ts`: `hasAudio: caps?.inputModalities?.audio === true || caps?.audioInput !== undefined`.
- Web (`apps/web`):
  - Keep `ComposerPromptEditor.tsx` line count `<= 997` (ratchet cap 1000) by adding `isPastedAudioFile` / `isPastedMediaFile` in `composerEditorPerf.ts` and reusing the single predicate in `ComposerPromptEditor.tsx`.
  - Wire `activeAudioInput = resolveModelAudioInput(activeProviderEntry?.probe.models, activeModelId)` in `V1ThreadComposer.tsx` -> `ComposerAttachmentStrip.tsx`.
  - In `ComposerAttachmentStrip.tsx`: for audio file rows (`audioMimeType(file) !== null`), show a subtle monochrome `Path only` pill with tooltip (`composer.audioPathOnly`, `composer.audioPathOnlyModel`, `composer.audioPathOnlyFormat`, `composer.audioPathOnlyTooLarge`) across all 9 locales in `apps/web/src/i18n/translations/*/composer.json`.
- Mobile (`apps/mobile`):
  - In `src/lib/composerImages.ts` (`resolvePickedFileMimeType`): normalize audio MIME/extensions and Apple UTIs (`public.mp3`, `com.apple.m4a-audio`, `com.microsoft.waveform-audio`, `public.audio`, etc.) to canonical `audio/*` after video normalization.
  - Wire `activeAudioInput = resolveModelAudioInput(selectedProviderStatus?.models, currentModelSelection.model)` in `ThreadComposer.tsx` -> `ComposerAttachmentStrip.tsx`.
  - In `ComposerAttachmentStrip.tsx`: display matching monochrome `Path only` pill on audio attachments (and apply `pb-4` bottom padding when shown so the filename never collides with the pill).

## Gate Log

- **A-Gate Round 1** (Fable 5.2): `REVISE` — 0 P0, 4 P1, 7 P2. All resolved in revised plan above.
- **A-Gate Round 2** (Fable 5.2): `APPROVE` with two binding amendments (0 P0, 0 remaining P1):
  - **B-1**: Keep `dispatch.input` path-only for its entire lifetime; carry the resolved audio verdict on dispatch and clone + append audio ONLY inside `send_configured_turn_start` (so foreign turns appearing during `ConfigRead` adopt path-only and a refused adoption followed by `turn/start` appends audio exactly once).
  - **B-2**: Apply generic ACP `audio_input` + `input_modalities.audio` in one final pass over the finished model list in `probe_registry.rs` (and `apply_live_configuration` in `probe_models.rs`), AFTER `with_learned_model_options` and custom-model capability rebuilds.
  - **P2/P3 incorporated**:
    - Codex cache invalidation keyed/invalidated via `self.rejected.ticket()` (credential-change epoch); tag `ConfigRead` and `AudioSupportCached` with lookup-start ticket so pre-clear results cannot repopulate; share one `read_catalog` call when both persistence & audio checks run; dedupe concurrent background warms.
    - Keep full-buffer `is_valid_isobmff` for video in `antigravity_prompt.rs` (bounded prefix for audio only).
    - Preserve existing Antigravity missing-path / unreadable-file `Err` across all 3 admission passes; fail closed if audio file size changes between admission and read.
    - Accept `ID3` prefix on `audio/aac` and `audio/flac` in header validator.
    - Keep `audioMimeType` strictly allowlist-based (avoiding `audio/x-mod` false positives on `go.mod`).
    - Known limits recorded: upstream Codex duration/size rejection semantics and generic ACP unprobed fallback (`models_from_discovery(None, ...)`), plus >8 MiB `.weba`/`.oga` alias-extension files on Codex staying path-only.
- **B-Phase**: In progress (Rust layers delegated to Astra 6.3 `high`/`default`; TS/Web/Mobile layers in parallel on disjoint files).
- **Verification Checklist**:
  - `GOAT2_CONTRACTS_BLESS=1 cargo test -p goat2-contracts`
  - `cargo test -p goat2-engine-api -p goat2-contracts -p goat2-engine-codex -p goat2-engine-acp -p goat2-host-engines -p goat2-engine-sdk`
  - `cargo clippy -p goat2-engine-api -p goat2-contracts -p goat2-engine-codex -p goat2-engine-acp -p goat2-host-engines -p goat2-engine-sdk --all-targets -- -D warnings`
  - `cargo fmt --check`
  - `pnpm -r --workspace-concurrency 4 typecheck`
  - Unit tests: `@goat2/client`, `@goat/client-runtime`, `@goat2/web`, `@goat/mobile`
  - `pnpm lint:oxlint` / `pnpm check:i18n` / `pnpm check:ratchets` / `pnpm check:frontend` / `pnpm check:parity` / `node scripts/check-discipline.ts origin/goat2 HEAD` / `git diff --check`
  - Release Hermes iOS Simulator verification + screenshot upload via `scripts/pr-evidence-upload.sh` (if `apps/mobile/src/**` modified) and Web before/after visual verification.
- **C-Gate**: Pending fresh Astra 6.3 (`high`/`default`) + Fable 5.2 (`high`) dual independent review.
