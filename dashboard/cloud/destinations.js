/** Which apps can send to myself.md yet. The family beta starts with Health.md; Whereday and
 * screentime.md join about a week later (owner, 2026-12-24). Flip an app to true when its
 * myself.md destination ships. Until then its empty states say it's coming instead of telling
 * people to set up something they can't find. */
const destinationReady = /** @type {const} */ ({
  health_md: true,
  whereday: false,
  screentime_md: false,
});

/** @param {import('./source.js').AppId} app */
export const comingSoon = (app) => !destinationReady[app];
