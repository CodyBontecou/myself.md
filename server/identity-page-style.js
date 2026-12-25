import {
  brandFontFaces,
  brandGrid,
  brandLockupStyles,
  brandMono,
  brandPalette,
  brandSans,
} from '../core/brand-theme.js';

/** Fonts and icons these pages load from this origin, on top of their `default-src 'none'`. */
export const identityPageSources = "font-src 'self'; img-src 'self'";

export const identityPageStyles = `${brandFontFaces}${brandLockupStyles}
  :root {
    color-scheme: dark;
    --background: ${brandPalette.background};
    --surface: ${brandPalette.card};
    --foreground: ${brandPalette.text};
    --muted: ${brandPalette.muted};
    --border: ${brandPalette.line};
    --inset: ${brandPalette.raised};
    --primary: ${brandPalette.primary};
    --on-primary: ${brandPalette.onPrimary};
    --hover: #ffffff;
    font-family: ${brandSans};
    font-size: 16px;
    line-height: 1.5;
    ${brandGrid};
    color: var(--foreground);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    min-height: 100svh;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 48px 24px;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 24px;
  }
  main {
    width: 100%;
    max-width: 480px;
    padding: 32px;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--surface);
    overflow-wrap: anywhere;
  }
  h1 {
    margin: 0;
    font-size: 26px;
    font-weight: 600;
    line-height: 1.25;
    letter-spacing: -0.02em;
    text-wrap: balance;
  }
  .intro { margin: 12px 0 24px; color: var(--muted); }
  .intro strong { color: var(--foreground); font-weight: 600; }
  .permissions {
    padding: 20px;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--inset);
  }
  h2 { margin: 0 0 8px; font-size: 13px; font-weight: 600; color: var(--muted); }
  .scope {
    margin: 0 0 20px;
    font-family: ${brandMono};
    font-size: 13px;
    line-height: 1.6;
  }
  .permission-detail + .permission-detail { margin-top: 16px; }
  h3 { margin: 0 0 4px; font-size: 14px; font-weight: 600; }
  .permission-detail p { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.6; }
  .decision-note { margin: 20px 0; color: var(--muted); font-size: 13px; }
  form { display: flex; flex-direction: column; gap: 10px; }
  button, .action-link {
    width: 100%;
    min-height: 46px;
    padding: 12px 16px;
    border: 1px solid transparent;
    border-radius: 8px;
    font: inherit;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
    transition: transform 120ms cubic-bezier(0.23, 1, 0.32, 1);
  }
  .action-link { display: flex; align-items: center; justify-content: center; margin-top: 24px; text-decoration: none; }
  .primary { background: var(--primary); color: var(--on-primary); }
  .secondary { background: var(--surface); color: var(--foreground); border-color: var(--border); }
  button:focus-visible, .action-link:focus-visible { outline: 2px solid var(--foreground); outline-offset: 3px; }
  .sign-in-form button { display: grid; grid-template-columns: 20px 1fr 20px; align-items: center; gap: 12px; min-height: 48px; padding: 12px 18px; }
  .sign-in-form svg { flex-shrink: 0; }
  .sign-in-footer { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 16px; margin-top: 20px; }
  .sign-in-footer a { display: inline-flex; align-items: center; min-height: 44px; color: var(--muted); font-size: 13px; font-weight: 500; text-decoration: none; }
  .sign-in-footer a:focus-visible { outline: 2px solid var(--foreground); outline-offset: 3px; border-radius: 3px; }
  @media (hover: hover) and (pointer: fine) {
    .primary:hover { background: var(--hover); }
    .secondary:hover { background: var(--inset); }
    .sign-in-footer a:hover { color: var(--foreground); text-decoration: underline; text-underline-offset: 4px; }
  }
  @media (prefers-reduced-motion: no-preference) {
    button:active { transform: scale(0.98); }
  }
  @media (max-width: 520px) {
    body { padding: 28px 16px; }
    main { padding: 24px; }
    h1 { font-size: 24px; }
    .permissions { padding: 16px; }
  }
`;
