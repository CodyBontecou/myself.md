import { brandMark } from '../core/brand-mark.js';

/** One accent per source, the app colours used in the web app (dashboard/cloud/ui.js). */
export const accents = /** @type {const} */ (['#FF7A45', '#7B93FF', '#C8E36A']);

/** The web app's background and dot grid, scaled with the artwork. @param {number} scale */
export function canvas(scale) {
  const step = 18 * scale;
  return {
    backgroundColor: '#080808',
    backgroundImage: `radial-gradient(circle, #ffffff14 ${1.3 * scale}px, transparent ${1.7 * scale}px)`,
    backgroundSize: `${step}px ${step}px`,
    color: '#ededed',
    fontFamily: 'Store Geist',
    overflow: 'hidden',
  };
}

/** @param {{size: number, style?: import('react').CSSProperties}} props */
export function Mark({ size, style }) {
  return (
    <div
      style={{ width: size, height: size, ...style }}
      dangerouslySetInnerHTML={{ __html: brandMark(size) }}
    />
  );
}

/** Mark and name, proportioned as in the web app's side menu. @param {{fontSize: number}} props */
export function Lockup({ fontSize }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: fontSize * 0.55,
        fontSize,
        letterSpacing: '-0.03em',
        color: '#fafafa',
      }}
    >
      <Mark size={fontSize * 1.5} />
      myself.md
    </div>
  );
}
