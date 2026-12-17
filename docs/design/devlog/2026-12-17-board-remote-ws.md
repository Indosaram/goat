# Remote thread boards over Pen 2

## Plan and trust audit

Start at contract commit `c11c09cf49` on `e75a058c83`. Exercise the existing two-host
harness first, including an agent post, person reads and writes, live updates,
a cut wire, old and offline targets, untrusted roles and second-hop refusals.
The harness calls the viewer A and the owner B.

* Keep the committed wire shape. Advertise viewer support in host status and
  negotiate the owner's board capability on the bound panel stream itself.
  A missing capability must fail before sending a board request.
* Route explicit self locally. For another machine, keep one bounded link per
  device per UI connection. Share the watch and action budgets with local boards.
  Keep command IDs intact, label updates and discard stale subscription traffic.
  On loss, answer pending requests, release slots and prompt a fresh subscription.
* Require the owner's bound device and ControlThreads for every board request
  (`crates/goat2-host-ws/src/ws/peer/mod.rs:346-352`). Reject all further
  routing. Use the owner's local person service, including write fencing. End
  board streams on revocation, even when settings access survives.
* `crates/goat2-host-ws/src/ws/peer/thread.rs:154-172` calls the ordinary
  transcript feed. Its local flag gates prompt suggestions and screen relay
  (`crates/goat2-host-ws/src/ws/thread_feed.rs:97-103,245-249,321-323`).
  There is no peer transcript text filter to apply to board data. Neither local
  extra is part of a board response.
* Follow remote SubscribeThread and SendInput in
  `crates/goat2-host-ws/src/ws/phone_policy.rs:209-210,289-290`. Read scope
  covers watches and queries, operate scope covers mutations, and unsubscribe
  is session control. Propagate phone authority and recheck it at peer writes.
* Use cursor_expired for link-loss resync. Web recognizes it in
  `apps/web/src/features/board/boardModel.ts:130`. Mobile restarts on every
  resync in `apps/mobile/src/features/board/useMobileBoard.ts:162`.
* Verify the two-host and local suites, related host integrations, contracts,
  peer, WS and FFI suites, all-target Clippy, formatting and whitespace. The
  parent lane owns independent review and integration before merge.

## Regression evidence

* `90c8f2af26` contains the test alone. `cargo test -q -p goat2-host --test remote_board`
  exited 101 on the contract baseline. `crates/goat2-host-ws/src/ws/feeds_status.rs:309`
  lacked remote_board and `crates/goat2-host-ws/src/ws/board.rs:280,291,474`
  lacked machine. Cargo reported `could not compile goat2-host-ws (lib) due to 4 previous errors`.
* After only the constructor and pattern fixes (local board frames only,
  remote_board false) and the bound test host's board delegation, the same
  command exited 101 with `test result: FAILED. 1 passed; 7 failed; 0 ignored`.
  Status returned null for remoteBoard, the second hop returned an uncorrelated
  bad_frame, and five requests timed out waiting for a command_result. Phone
  policy passed already.
* `fb578cf8ba` includes the harness delegation, constructor fixtures and the
  additional four-action test. A held dial makes the fifth remote and local
  actions compete against exactly four pending requests. The test releases
  the dial and checks all four answers and one open.

## Implementation

* `crates/goat2-host-peer/src/peer.rs:91,425` advertises ui_thread_board/1.
  The viewer reads the stream's own hello in
  `crates/goat2-host-ws/src/ws/peer_open.rs:53-87,113-132`. This stream needs
  no RPC handshake flag or separate capability probe on a successful dial.
  FFI consumes the inner BoardUpdate in `crates/goat2-client-ffi/src/board_ffi.rs:762,885`,
  so machine routing stays outside that projection.
* `crates/goat2-host-ws/src/ws/peer/panel_stream.rs:100-117,155-172,871-872`
  creates a hub only for authorized board traffic. It drops the stream's
  subscriptions and hub before closing the socket. The guard also runs during
  a blocked panel write in `crates/goat2-host-ws/src/ws/peer/panel.rs:30-38,273-283`.
  Revocation ends the stream even if the peer can still manage settings.
* `crates/goat2-host-ws/src/ws/connection.rs:103,276,593-599,762-763` serializes
  routing and peer events in one UI loop. Only the worker waits for UI queue
  drainage. Each watch tags its queued updates so replacing it or unsubscribing
  retires them immediately. The last reply with no watches closes the link.
  A worker ID keeps late frames from an old link out of a new one.
* `crates/goat2-host-ws/src/ws/remote_board.rs:65-173,204-347,350-443`
  correlates answers, tracks confirmed watches, bounds replacement requests,
  checks authority and handles silence and unanswered commands separately.
  A lost action is never replayed by the proxy. Unsubscribe stays idempotent
  even when the peer cannot be reached.

## Corrections during verification

Clippy and contracts caught duplicate remote_board defaults in two contract
test fixtures. `db1f47d6a9` removed the added duplicates. Both fixtures match
`c11c09cf49` byte-for-byte. The first combined host test run stopped in
`disk_read_is_rechecked_after_waiting_for_a_start_slot` at
`crates/goat2-host/tests/admission.rs:768` (23 passed, 1 failed). The full
admission file passed unchanged with four test threads. The cause of that
first failure was not isolated.

With transport commit `2b711ead98`, eight remote board tests passed and the
post returned busy with "board write admission unavailable". The harness had
inherited the default denial in `crates/goat2-host-ports/src/api.rs:779-784`.
`c201dfec13` delegates both write admission and partition lookup to the actual
owner in `crates/goat2-host/tests/remote_settings_support/mod.rs:89-103`.
The production guard and the person-author assertion are unchanged.

## Final verification on c201dfec13

The same admission assertion failed again in a concurrent four-thread run.
The final combined invocation used one test thread, with all five files and
no test edits or exclusions. The earlier failures remain unexplained.

| Command | Result |
| --- | --- |
| `cargo test -p goat2-contracts -q` | 901 passed across 152 results, 0 failed, 0 ignored |
| `cargo test -p goat2-host-peer -q` | 79 passed, 0 failed, 0 ignored |
| `cargo test -p goat2-host-ws -q` | 504 unit and 15 integration passed, 0 failed, 1 ignored benchmark |
| `cargo test -p goat2-client-ffi -q` | 82 passed, 0 failed, 0 ignored |
| `RUST_TEST_THREADS=1 cargo test -p goat2-host --test remote_board` | test result: ok. 9 passed; 0 failed; 0 ignored |
| `RUST_TEST_THREADS=1 cargo test -p goat2-host --test remote_board --test board_ws --test remote_memory --test admission --test phone_ws --no-fail-fast` | remote_board 9, board_ws 6, remote_memory 6, admission 24, phone_ws 24 passed, 0 failed, 0 ignored |
| `cargo clippy -p goat2-contracts -p goat2-host-peer -p goat2-host-ws -p goat2-host -p goat2-client-ffi --all-targets -- -D warnings` | Finished dev profile in 2m 48s, exit 0 |
| `cargo fmt --check`, `git diff --check`, `git diff c11c09cf49..HEAD --check -- crates` | exit 0 |

Disk preflight passed. The worktree target measured 22G by du after the
checks, above the 15G lane budget. No target cleanup by this task. Zero
debug bundles in target/debug/deps.

NOT RUN: `fanout_bench`, the explicitly ignored release benchmark
(`crates/goat2-host-ws/src/ws/fanout_tests.rs:352-353`).

NOT RUN: independent pre-merge review, live two-device UI, CI and cross-OS
validation. This local Rust lane used the two-host in-process harness.
