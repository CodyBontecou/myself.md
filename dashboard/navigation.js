export function subscribeRoute(/** @type {()=>void} */ listener) {
  window.addEventListener('popstate', listener);
  return () => window.removeEventListener('popstate', listener);
}
