// What this host shows (owner, 2026-12-26: "make the cloud.healthmd.app site Health.md-only").
// On myself.md every app; on another brand's host (core/brands.js) only that brand's app. Hiding
// never deletes: other apps' data stays stored, counts in storage, and stays in "Export all my
// data" and every delete; a share that already includes it keeps working (shown as other data).
import { brand } from './brand.js';

/** @typedef {import('./source.js').AppId} AppId */

/** The one app this host shows, or null for all of them (myself.md). @type {AppId|null} */
export const onlyApp = brand.key === 'healthmd' ? 'health_md' : null;

/** @param {AppId} app */
export const appShown = (app) => !onlyApp || app === onlyApp;

/** Sharing categories only another app fills (core/metric-registry.js): screen time is
 * screentime.md's. Places stays: Health.md's workout routes are places too. */
const otherAppCategories = new Set(onlyApp ? ['screen_time'] : []);
/** @param {string} category */
export const categoryShown = (category) => !otherAppCategories.has(category);

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./synthetic-sharing.js').Shares} Shares */

/** Whether a share's grid has a category this host doesn't show turned on: it keeps flowing
 * ("Keep shares working"), and the pages say "other data" for it.
 * @param {Record<string, string>} grid */
export const otherDataOn = (grid) =>
  Object.entries(grid).some(([id, level]) => level !== 'off' && !categoryShown(id));

/** @param {Shares} shares @returns {Shares} */
function scopedShares(shares) {
  return Object.assign({}, shares, {
    categories: shares.categories.filter((category) => categoryShown(category.id)),
  });
}

/** The source as this host's pages see it: sharing offers and lists only the categories shown
 * here. Saving a share sends its whole intent, so a category hidden here stays in it.
 * @param {CloudSource} source @returns {CloudSource} */
export function scopedSource(source) {
  if (!onlyApp) return source;
  return Object.assign({}, source, {
    /** @param {string} [owner] */
    shares: async (owner) => scopedShares(await source.shares(owner)),
    /** @type {CloudSource['saveShare']} */
    saveShare: async (audience, intent, owner) =>
      scopedShares(await source.saveShare(audience, intent, owner)),
    /** @type {CloudSource['createShareInvite']} */
    createShareInvite: async (intent, owner) => {
      const created = await source.createShareInvite(intent, owner);
      return Object.assign(scopedShares(created), { invite: created.invite });
    },
    /** @type {CloudSource['withdrawInvite']} */
    withdrawInvite: async (id, owner) => scopedShares(await source.withdrawInvite(id, owner)),
    /** @type {CloudSource['revokeShare']} */
    revokeShare: async (id, owner) => scopedShares(await source.revokeShare(id, owner)),
    /** @type {CloudSource['stopAllSharing']} */
    stopAllSharing: async (owner) => scopedShares(await source.stopAllSharing(owner)),
    /** @type {CloudSource['invitePreview']} */
    invitePreview: async (token) => {
      const preview = await source.invitePreview(token);
      return 'labels' in preview
        ? Object.assign({}, preview, {
            labels: preview.labels.filter((category) => categoryShown(category.id)),
          })
        : preview;
    },
  });
}
