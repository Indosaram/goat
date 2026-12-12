# E2E-5781 evidence

Release `goat2-v0.1.0-nightly.20261212.3` / commit `41e5670357fad55acd4e924e289dfd165220ade7`.

- `stale-mcp-after-removal.png`: same live Claude thread returning `pid 5403` for removed `fake` and `tool failure marker` for removed `edgefake`; the OAuth gateway contrast error is visible above.
- `claude-stale-mcp-transcript-excerpt.jsonl`: sanitized transcript entries around both calls. `_source_line` is the line in the original local transcript.
- `fake-fixture-stale-call-excerpt.jsonl`: disposable stdio fixture rows around the actual `tools/call` containing `STALE-STDIO-001` after `fake` was removed.

No real credentials or token values are included. All MCP endpoints and fixtures are local/disposable.
