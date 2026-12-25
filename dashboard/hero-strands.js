import { IconCheck, IconShieldCheck } from '@tabler/icons-react';
import { brandStrands } from '../core/brand-mark.js';

const [orange, lime, blue] = brandStrands;

/** Top to bottom. `from`, `center` and `to` are heights in the 1140 × 390 stage, where the strand
 * leaves the agent box, crosses the card and meets its tile. `icon` is the app's own App Store icon. */
const strands = /** @type {const} */ ([
  {
    source: 'screen-time',
    name: 'Screen time',
    via: 'screentime.md · iPhone and Mac',
    icon: 'screentime-md',
    color: blue.color,
    from: 137,
    center: 145,
    to: 94,
  },
  {
    source: 'location',
    name: 'Location',
    via: 'Whereday · places you visit',
    icon: 'whereday',
    color: lime.color,
    from: 142,
    center: 161,
    to: 194,
  },
  {
    source: 'health',
    name: 'Health',
    via: 'Health.md · HealthKit, Health Connect',
    icon: 'health-md',
    color: orange.color,
    from: 147,
    center: 177,
    to: 294,
  },
]);

/** Example workflows. `word` completes the hero's sentence in `color`; `sources` are the strands lit.
 * Phones use `tab` and `summary` in place of `label` and `steps`. */
export const stories = [
  {
    label: 'Understand my sleep',
    tab: 'Sleep',
    word: 'health',
    color: orange.color,
    sources: ['health'],
    question: 'What changed on the nights I slept well?',
    steps: [
      'Discover approved health types',
      'Read the selected date range',
      'Compare nights and daily activity',
    ],
    summary: 'reads approved health types for the dates you pick',
    file: 'sleep-and-activity.jsonl',
  },
  {
    label: 'Find my focus',
    tab: 'Focus',
    word: 'screen time',
    color: blue.color,
    sources: ['screen-time'],
    question: 'When do I actually get deep work done?',
    steps: [
      'Read screen time by app category',
      'Find long stretches without pickups',
      'Compare weekdays and weekends',
    ],
    summary: 'reads screen time by app category, hour by hour',
    file: 'focus-by-hour.jsonl',
  },
  {
    label: 'Connect the dots',
    tab: 'Whole day',
    word: 'whole day',
    color: lime.color,
    sources: ['screen-time', 'location', 'health'],
    question: 'What is different on the days I travel?',
    steps: [
      'Join visits, sleep and screen time by day',
      'Read only the approved sources',
      'Flag the days that stand out',
    ],
    summary: 'joins visits, sleep and screen time by day',
    file: 'days-joined.jsonl',
  },
];

/** The part of a strand over the card, whose corner is 466 across and 29 down the stage.
 * @param {number} x @param {number} y */
function wave(x, y) {
  return `C${x + 35} ${y - 14} ${x + 69} ${y - 14} ${x + 104} ${y} S${x + 173} ${y + 14} ${x + 207} ${y}`;
}

/** The agent, the card and the sources, joined by the three brand strands.
 * @param {{story:(typeof stories)[number]}} props */
export function HeroStrands({ story }) {
  /** @param {string} source */
  const lit = (source) => (story.sources.includes(source) ? 'is-lit' : '');
  return (
    <div className="personal-flow">
      <svg
        className="flow-strands"
        viewBox="0 0 1140 390"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {strands.map(({ source, color, from, center, to }) => (
          <path
            key={source}
            className={lit(source)}
            stroke={color}
            d={`M337 ${from} C400 ${from} 410 ${center} 466 ${center} ${wave(466, center)} C740 ${center} 740 ${to} 803 ${to}`}
          />
        ))}
      </svg>
      <div className="flow-agent">
        <span className="flow-overline">YOUR AGENT</span>
        <div className="agent-question">
          <img
            src="/dashboard/agent-logos/claude-code.svg"
            alt="Claude Code"
            width="34"
            height="34"
          />
          <div>
            <strong>One better question.</strong>
            <p>{story.question}</p>
          </div>
        </div>
        <ol>
          {story.steps.map((step) => (
            <li key={step}>
              <IconCheck size={12} aria-hidden="true" />
              <span>{step}</span>
            </li>
          ))}
        </ol>
        <span className="example-note">Illustrative workflow · requires your approval</span>
      </div>
      <div className="flow-context">
        <div className="context-card" aria-hidden="true">
          <svg className="card-strands" viewBox="0 0 207 264" preserveAspectRatio="none">
            {strands.map(({ source, color, center }) => (
              <path
                key={source}
                className={lit(source)}
                stroke={color}
                d={`M0 ${center - 29} ${wave(0, center - 29)}`}
              />
            ))}
          </svg>
          <span className="card-topline">
            myself.md
            <svg width="9" height="9" viewBox="0 0 14 14">
              <path d="M4 10 10 4M5 4h5v5" />
            </svg>
          </span>
          <span className="card-bottomline">
            a little more you.<strong>.md</strong>
          </span>
        </div>
        <code className="flow-receipt">
          <span aria-hidden="true">↳</span> {story.file} <IconCheck size={12} aria-hidden="true" />
        </code>
      </div>
      <div className="flow-sources">
        {strands.map(({ source, name, via, icon }) => (
          <a key={source} className={`source-tile ${lit(source)}`} href={`/datasets/${source}`}>
            <img
              className="source-icon"
              src={`/dashboard/app-icons/${icon}.png`}
              alt=""
              width="40"
              height="40"
            />
            <span>
              <strong>{name}</strong>
              <span className="source-via">{via}</span>
            </span>
          </a>
        ))}
        <p className="source-permission">
          <IconShieldCheck size={12} aria-hidden="true" />
          Only what you approve. WHOOP connects optionally.
        </p>
      </div>
    </div>
  );
}

/** The colors of a story's strands, top to bottom.
 * @param {(typeof stories)[number]} story */
export function strandColors(story) {
  return strands.filter(({ source }) => story.sources.includes(source)).map(({ color }) => color);
}

/** The same story as `HeroStrands`, in one card for narrow screens.
 * @param {{story:(typeof stories)[number]}} props */
export function HeroCard({ story }) {
  /** @param {string} source */
  const lit = (source) => (story.sources.includes(source) ? 'is-lit' : '');
  return (
    <div className="hero-card">
      <div className="hero-card-question">
        <img
          src="/dashboard/agent-logos/claude-code.svg"
          alt="Claude Code"
          width="30"
          height="30"
        />
        <div>
          <span>Your agent asks</span>
          <p>{story.question}</p>
        </div>
      </div>
      <div className="hero-card-file">
        <svg
          className="card-strands"
          viewBox="0 0 316 150"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {strands.map(({ source, color }, index) => {
            const y = 62 + index * 14;
            return (
              <path
                key={source}
                className={lit(source)}
                stroke={color}
                d={`M0 ${y} C40 ${y - 18} 80 ${y - 18} 118 ${y} S198 ${y + 18} 238 ${y} S290 ${y - 14} 316 ${y - 6}`}
              />
            );
          })}
        </svg>
        <div className="hero-card-name" aria-hidden="true">
          myself.md <strong>.md</strong>
        </div>
        <code>
          <span aria-hidden="true">↳</span> {story.file} <IconCheck size={12} aria-hidden="true" />
        </code>
      </div>
      <div className="hero-card-sources">
        {strands.map(({ source, name, icon }) => (
          <a key={source} className={`source-chip ${lit(source)}`} href={`/datasets/${source}`}>
            <img
              className="source-icon"
              src={`/dashboard/app-icons/${icon}.png`}
              alt=""
              width="22"
              height="22"
            />
            <span>{name}</span>
          </a>
        ))}
      </div>
      <p className="hero-card-note">Only what you approve · {story.summary}</p>
    </div>
  );
}
