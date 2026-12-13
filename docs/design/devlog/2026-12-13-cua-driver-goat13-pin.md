# cua-driver pin: goat.13, source repo goat-cu-src, public repo goat-cu (2026-12-13)

This bumps the bundled computer-use driver from `cua-driver-rs-v0.73.1-goat.12` to `cua-driver-rs-v0.73.1-goat.13` (goat-cu-src
`d81cd27af48156c33b9e59cfe9f1ba86ffe60cda`, annotated tag object `6ee5646e639aa81ac038c3ace1a70df2cf2ca702`, goat-ci tag run
`49075480146`). Branch `chore/cua-driver-goat13-pin`, based on `origin/goat2`.

## What the bump brings

goat-cu-src `db24d9be..d81cd27a` is 17 commits:

- #402 Tier 2 isolated background sessions (Linux, macOS, Windows). These are opt-in through
  `CUA_DRIVER_RS_ENABLE_ISOLATED_SESSIONS`, so default Tier 1 behavior is unchanged.
- #403 D3-D4 desktop work: semantic honesty, role pushdown (`get_window_state.query_role`), 32-UTF-16 typing, mixed
  DPI, 4K OCR and cross-OS parity.
- #404 macOS `verified_capture` tests: the live Virtualization probe is isolated and display scales are injected.
- #406 CI fixes: deterministic IPC, locked-screen and hook tests, native Windows and uinput jobs on hosted runners, and
  the version bump to `0.73.1-goat.13`.
- Earlier in the range: macOS AX selection, save panel, menu and popup work (#391, #392, #393, #394, #395), echo-paced
  typing and cross-OS input guards (#389), Windows/Linux Tier 1 background parity (#390), Wave 2 Linux and Windows audit
  fixes (#396, #397), CI runner changes (#398, #399, #401), and the release job move (#388, next section).

## Repository identities

After goat.12, the private source repository goat-si/goat-cu was renamed **goat-si/goat-cu-src**. The public binary
repository goat-si/goat-cu-releases was renamed **goat-si/goat-cu**; the old name only redirects. Since goat-cu-src #388,
the release job in `.github/workflows/goat-ci.yml` publishes every asset straight to goat-si/goat-cu. It signs SLSA
provenance keylessly with public-good Sigstore under the goat-cu-src workflow identity. GOAT follows both renames:

- `RELEASES_REPO` (every download) is `goat-si/goat-cu`, and `SOURCE_REPO` (the identity the provenance must name;
  never contacted) is `goat-si/goat-cu-src`. This applies to `crates/goat2-host-cua/src/cua/pin.rs` and
  `scripts/fetch-cua-driver.sh`.
- `provision::RELEASE_DOWNLOAD_BASE_URL` is `https://github.com/goat-si/goat-cu/releases/download`.
- `scripts/test-fetch-cua-driver.sh` expects `-R goat-si/goat-cu-src` and the goat-cu-src signer workflow in the
  attestation call. Its "nothing fetched from the private source repo" check now refuses `github.com/goat-si/goat-cu-src/`.
- `packages/v1` and `third-party-licenses.config.json` still name the v1 0.62 driver and its old `goat-cu-releases`
  source URL, which redirects. They are left as they were.

## Pin locations

- `crates/goat2-host-cua/src/cua/pin.rs`: repos, commit, tag, run id, version, five archives and SHA-256s.
- `scripts/fetch-cua-driver.sh`: repos, tag, version, commit, five SHA-256s. `scripts/test-fetch-cua-driver.sh`:
  release URL and attestation line.
- `crates/goat2-host-cua/src/cua/provision.rs` download base and `provision/tests.rs` URL.
- `Cargo.toml` comment; `vendor/cua-driver-contract` (re-vendored, see below); `Cargo.lock` contract version line only.
- Sample driver versions in `crates/goat2-contracts/tests/cua_install_driver.rs`, the web fake host
  (`apps/web/src/host/fake-host/commands-threads.ts`) and three TS tests (`packages/goat2-client`
  `computerUsePermissions`, web `ComputerUseSettingsPage.installDriver`, desktop `helperReadiness`).
- Release and repo names in `docs/structure/00_map.md`, `docs/structure/40_deps.md`,
  `docs/parity/computer-use-engine.md`, `docs/PROVENANCE.md` and a `scripts/build-dev-app.sh` comment.

## Contract and host compatibility

- `vendor/cua-driver-contract` comes from goat-cu-src `d81cd27a`. `src/` is byte-identical to upstream except the
  documented `witness.rs` discipline-allow comment (`diff -r`). `tests/`, `uniffi.toml` and `LICENSE.md` did not
  change upstream. The crate diff is `src/isolated_session.rs` (new, 697 lines), its `lib.rs` module and re-exports,
  and the optional `GetWindowStateInput.query_role`. No dependency changed.
- `cargo update -p cua-driver-contract` also re-resolved `getrandom` and `windows-sys` in unrelated crates. That was
  reverted, and only the contract's version line changed (`cargo metadata --locked` resolves). The vendor README's
  refresh steps now say so.
- No GOAT code matches exhaustively on the new types, builds `GetWindowStateInput` as a struct literal (only a live
  test deserializes it from JSON), or lists them. `ACTION_RESULT_TOOLS` and the other tool lists are unchanged.
- Isolated sessions stay off under GOAT. The driver starts with `env_clear()` (`cua/driver/stdio_start.rs`,
  `cua/driver/embedded_start.rs`), and `cua/driver/launch.rs` never sets `CUA_DRIVER_RS_ENABLE_ISOLATED_SESSIONS`.
- `cua-driver list-tools` of the goat.13 darwin binary lists the same 68 tools as goat.12. Regenerating
  `crates/goat2-host-cua/tests/fixtures/cua/pinned-tool-names.json` from it gives a byte-identical file, so the
  manifest partition (`ALLOWED_TOOLS`, `HOST_ONLY_TOOLS`, `EXCLUDED_TOOLS`) needs no change. No host behavior changed,
  so there is no new test. GOAT does not send `query_role` yet; using it is a separate change.

## Verification

- Release `cua-driver-rs-v0.73.1-goat.13` on goat-si/goat-cu (immutable, published 2026-12-13T06:40:53Z, 8 assets).
  Checked by the coordinating thread: every file passes `shasum -a 256 -c SHA256SUMS` and matches GitHub's asset
  digest. All five archives pass `gh attestation verify <archive> --bundle cua-driver-rs-0.73.1-goat.13.intoto.jsonl
  -R goat-si/goat-cu-src --source-digest d81cd27a... --source-ref refs/tags/cua-driver-rs-v0.73.1-goat.13
  --signer-workflow goat-si/goat-cu-src/.github/workflows/goat-ci.yml` with every token unset and an empty
  `GH_CONFIG_DIR`; a wrong `--source-digest` is refused.

  | Asset | SHA-256 |
  |---|---|
  | darwin-universal | `d7d8c14d17d0eabf897778085ded3f74ccb356e36f9f7cecf5663f485a302eca` |
  | linux-arm64 | `6bd0bdaade731e26e410cc6f99818d101eed8f45d6de9d91bc04f444113224b4` |
  | linux-x86_64 | `f93dd015ca15dc370513e92725bffb7d81bed34392004028a0093a3bfbecd4b6` |
  | windows-arm64 | `c2410c76cf03364d23fafdf1b7ff3dda1eff113b905098c5213f805332a7cac6` |
  | windows-x86_64 | `03a2d263be238e4589ddcbc011e995c66d27d0169179091b428c5331dfabf8cd` |

- `scripts/fetch-cua-driver.sh --platform <p>` exits 0 with `GH_TOKEN`, `GITHUB_TOKEN` and the enterprise tokens
  unset, into scratch folders, for all five platforms (SHA256SUMS, pinned hash and offline attestation). The darwin
  binary prints `cua-driver 0.73.1-goat.13`.
- `cua::status::tests::the_real_driver_answers_the_probe` (ignored by default) passes against the fetched goat.13
  darwin binary.
- `cargo test -p goat2-host-cua`, `cargo clippy -p goat2-host-cua --all-targets -- -D warnings`,
  `cargo check -p goat2-host -p goat2-host-core --all-targets`, `cargo test -p goat2-contracts --test
  cua_install_driver`, `bash scripts/test-fetch-cua-driver.sh`, the three touched TS tests, `pnpm check:ratchets` and
  `node scripts/check-discipline.ts origin/goat2 HEAD` pass; counts are in the PR description.
- NOT RUN: live desktop runs of goat.13 (the ignored TextEdit, Calculator and secure-field engine tests, helper app
  tests); `query_role` and isolated sessions end to end (GOAT uses neither); Windows and Linux host runs of the new
  binaries; full CI (`lane=full`) and opt-in CI labels (merge freeze 20261213.3).
