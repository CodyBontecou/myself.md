/** Set by scripts/build-dashboard.js (esbuild `define`): true in the Health.md host's bundle
 * (dashboard/dist/healthmd), false in the shared one, undefined where a script loads a dashboard
 * module without it. Test it inline, `if (globalThis.HEALTHMD_WEB …)`, never through a variable:
 * only then does the shared build drop the branch whole, so myself.md's bundle keeps its bytes. */
// oxlint-disable-next-line no-var -- only `var` puts a declared global on `globalThis`
declare var HEALTHMD_WEB: boolean | undefined;
