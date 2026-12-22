# Agent Data record vectors

`corpus/` holds synthetic Health.md artifacts (fictional values) covering the reference reader's
rules: escaped and non-ASCII keys, nulls, every time format, HealthKit attribution, provider
sidecars, legacy dailies, API exports, raw snapshots and changes (JSON and NDJSON with CRLF and
issue lines), and a file that isn't an artifact. The bytes are exact (Prettier ignores them),
because record ids hash the artifact id.

`expected.json` is the record list the Health.md reference directory reader returns for each file
(`healthmd mcp serve-data`, built from health-md `cloud` at d1d5599d7). Regenerate with
`node scripts/generate-agent-data-records-vectors.js /path/to/healthmd`, then run
`npm run verify:agent-data-records`.
