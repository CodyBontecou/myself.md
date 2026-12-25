/** @typedef {import('./history.js').HistoryEvent} Event */
/** @param {Event} event */
export function historyOutcome(event) {
  if (event.status === 'complete')
    return event.kind === 'access'
      ? 'Returned to agent'
      : event.target === 'local'
        ? 'Saved'
        : event.target === 'share'
          ? 'Share sheet opened'
          : 'Delivered';
  return {
    running: 'In progress',
    ready: 'Ready for agent',
    partial: 'Partial export',
    failed: 'Failed',
    cancelled: 'Cancelled',
    expired: 'Expired',
    interrupted: 'Interrupted',
  }[event.status];
}

/** @param {Event[]} events @param {Event} event */
export function relatedHistoryEvents(events, event) {
  const ids = event.relatedId
    ? [event.relatedId]
    : event.artifacts.map((a) => a.cloudId).filter((id) => id !== null);
  return events
    .filter(
      (item) =>
        item.id !== event.id &&
        (item.relatedId
          ? ids.includes(item.relatedId)
          : item.artifacts.some((a) => a.cloudId && ids.includes(a.cloudId))),
    )
    .slice(0, 10);
}
