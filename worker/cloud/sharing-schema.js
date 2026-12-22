// Sharing tables inside CloudStore, owned by the sharing workstream. CloudStore calls
// sharingSchema on start and uses the two lists for owner export and account deletion.

/** @param {SqlStorage} _sql */
export function sharingSchema(_sql) {}

/** Tables included in the owner's "export everything". @type {readonly string[]} */
export const sharingTablesForExport = [];

/** Tables emptied when the owner's data is deleted. @type {readonly string[]} */
export const sharingTablesForDelete = [];
