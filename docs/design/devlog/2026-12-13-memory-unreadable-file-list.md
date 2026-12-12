# Keep valid memory files visible beside unreadable files

Issue #5736 was reported on nightly `41e5670357fa`. The fix starts at
`868bcae59b7c`. The memory store's regular file listing now computes
entry metadata from raw bytes and derives display labels only after UTF-8
validation. An invalid UTF-8 file gets an unreadable subtitle, while valid
files remain browsable. Opening the corrupt file still reports invalid data.
The web detail pane clears the previous file while reading a different
selection so that a read error cannot be shown beside stale content
(`93c89378cf`).

## Verification

- The new taxonomy regression failed on the base implementation with
  `stream did not contain valid UTF-8`. All 170 memory tests passed with
  the fix, including the taxonomy regression.
- The focused Memory Settings tests passed all 34 tests. The new tree test
  asserts that the valid file stays visible and the empty state is absent.
- Web typecheck, Rust formatting, discipline, and file-size ratchets passed.
- The two affected web suites passed 17 tests after the detail-pane fix.
  Linux Chromium against the rebuilt host verified the valid file, the
  isolated UTF-8 error, and reopening the valid file.
- NOT RUN: packaged macOS confirmation on this Linux VM.
