// Sharing entry points, owned by the sharing workstream (docs/cloud/read-api.md). These stubs
// keep the agreed signatures so ingest and the store can call them before sharing lands.

/** Health-free count of who can see any of this app's data, for the app's status line.
 * @param {Env} _env @param {string} _ownerAccountId @param {string} _app
 * @returns {Promise<{people:number,family:boolean}|null>} */
export async function sharingSummary(_env, _ownerAccountId, _app) {
  return null;
}

/** Per-viewer read through the owner's store. Implemented by sharing.
 * @param {unknown} _store @param {unknown} _viewer @param {unknown} _operation @returns {Promise<never>} */
export async function readAs(_store, _viewer, _operation) {
  throw new Error('Sharing reads are not available yet.');
}

/** Share management by a signed-in person. Implemented by sharing.
 * @param {unknown} _store @param {unknown} _actor @param {unknown} _action @returns {Promise<never>} */
export async function manageShares(_store, _actor, _action) {
  throw new Error('Share management is not available yet.');
}
