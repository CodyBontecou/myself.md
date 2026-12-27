/** The web app's look for pages that carry their own stylesheet. Pages built on dashboard/style.css
 * get the same values from its :root. */
export const brandPalette = /** @type {const} */ ({
  background: '#080808',
  card: '#111111',
  raised: '#191919',
  text: '#ededed',
  muted: '#aaaaaa',
  line: '#2b2b2b',
  primary: '#ededed',
  onPrimary: '#111111',
});

export const brandSans = "Geist, system-ui, -apple-system, 'Segoe UI', sans-serif";
export const brandMono = "'Geist Mono', ui-monospace, monospace";

export const brandFontFaces = [
  ['Geist', 400, 'geist-regular.ttf', 'truetype'],
  ['Geist', 500, 'geist-medium.ttf', 'truetype'],
  ['Geist', 600, 'geist-semibold.ttf', 'truetype'],
  ['Geist Mono', 400, 'geist-mono-regular.woff2', 'woff2'],
  ['Geist Mono', 500, 'geist-mono-medium.woff2', 'woff2'],
]
  .map(
    ([family, weight, file, format]) =>
      `@font-face{font-family:'${family}';src:url('/dashboard/${file}') format('${format}');font-weight:${weight};font-display:swap}`,
  )
  .join('');

/** The dot grid behind the web app's pages. */
export const brandGrid = `background-color:${brandPalette.background};background-image:radial-gradient(circle,#ffffff0b .6px,transparent .9px);background-size:7px 7px`;

export const brandLockupStyles =
  '.brand-mark{flex-shrink:0}.brand-name{font-size:15px;font-weight:600;letter-spacing:-.01em;line-height:1.5;color:#fafafa}';

const image = 'https://myself.md/dashboard/social-card.png';
/** Icons, browser color and social image for every public page's head. */
/** Health.md's head icons (dashboard/healthmd-icons, served per host by the Worker). */
const healthmdHead = `<meta name="theme-color" content="${brandPalette.background}"><link rel="icon" href="/favicon.ico" sizes="32x32"><link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><link rel="manifest" href="/site.webmanifest">`;
/** The head icons of a brand. @param {string} [key] */
export const brandHeadOf = (key = 'myselfmd') => (key === 'healthmd' ? healthmdHead : brandHead);
export const brandHead = `<meta name="theme-color" content="${brandPalette.background}"><link rel="icon" href="/favicon.ico" sizes="32x32"><link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><link rel="manifest" href="/site.webmanifest">`;
export const brandSocial = `<meta property="og:image" content="${image}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="myself.md"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${image}"><meta name="twitter:image:alt" content="myself.md">`;
