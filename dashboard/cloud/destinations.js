/** Which apps can send to myself.md yet. The family beta started with Health.md; Whereday and
 * screentime.md joined with the sign-in fixes (owner, 2026-12-25). An app set to false says it's
 * coming in its empty states instead of telling people to set up something they can't find. */
const destinationReady = /** @type {const} */ ({
  health_md: true,
  whereday: true,
  screentime_md: true,
});

/** @param {import('./source.js').AppId} app */
export const comingSoon = (app) => !destinationReady[app];
