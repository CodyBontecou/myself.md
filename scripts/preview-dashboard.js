/* Serves the built dashboard (dashboard/dist) locally for looking at the web app's synthetic
   preview without the cloud service: http://127.0.0.1:4317/dashboard?preview=synthetic.
   Same asset table and Content-Security-Policy as the server. There is no API behind it, so
   signing in fails and only the preview works. Run `npm run dashboard:build` first.
   PORT and HOST change the address (HOST=0.0.0.0 to open it from another device). BRAND=healthmd
   shows the web app as a Health.md host does (data-brand, its icons). */
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { assets, brandAssets, dashboardPolicy } from '../server/dashboard-assets.js';

const port = Number(process.env.PORT ?? 4317);
const host = process.env.HOST ?? '127.0.0.1';
const origin = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`;
const brand = process.env.BRAND === 'healthmd' ? 'healthmd' : '';

createServer((req, res) => {
  const path = new URL(req.url ?? '/', origin).pathname;
  const asset = brandAssets.get(brand)?.get(path) ?? assets.get(path);
  if (!asset) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found', message: 'Not served by the local preview.' }));
    return;
  }
  const [file, type] = asset;
  const body = readFileSync(`dashboard/dist/${file}`);
  if (type !== 'text/html') {
    res.writeHead(200, { 'Content-Type': type });
    res.end(body);
    return;
  }
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Security-Policy': dashboardPolicy('preview', origin),
  });
  res.end(
    body
      .toString('utf8')
      .replace('__STYLE_NONCE__', 'preview')
      .replace('__PUBLIC_CONTENT__', '')
      .replace(
        '<html lang="en">',
        brand ? `<html lang="en" data-brand="${brand}">` : '<html lang="en">',
      ),
  );
}).listen(port, host, () =>
  console.log(`Dashboard preview: ${origin}/dashboard?preview=synthetic`),
);
