// Like cloud-web-preview-start.mjs, as a Health.md host shows the web app (data-brand="healthmd",
// its icons): scripts/preview-dashboard.js with BRAND=healthmd. Stop it with
// cloud-web-preview-stop.mjs.
process.env.CLOUD_WEB_BRAND = 'healthmd';
await import('./cloud-web-preview-start.mjs');
