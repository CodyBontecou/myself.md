# Contract vectors (vendored)

`cloud-sharing-v1.json` is a byte-for-byte copy of health-md
`packages/contracts/proposals/cloud-sharing-v1/vectors/cloud-sharing-v1.json` from PR #915
(branch `cloud-sharing-contract`, commit `e7ac4e03d`). Synthetic accounts and records only.

`npm run verify:data-share` runs every vector against `core/data-share.js` and checks the
file's SHA-256, so a local edit fails loudly. To update: copy the new file from health-md,
update `vectorsSha256` in `scripts/verify-data-share.js`, and fix the code until it passes.
Never edit the vectors here; change them in the contract.

Prettier ignores this folder so the copy stays identical to the contract.
