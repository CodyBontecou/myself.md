import { IconCheck, IconShieldCheck } from '@tabler/icons-react';
import { brandStrands } from '../core/brand-mark.js';

const [orange, lime, blue] = brandStrands;

/** Top to bottom. `from`, `center` and `to` are heights in the 1140 × 390 stage, where the strand
 * leaves the agent box, crosses the card and meets its tile. */
const strands = /** @type {const} */ ([
  {
    source: 'screen-time',
    name: 'Screen time',
    via: 'screentime.md · iPhone and Mac',
    icon: 'M7 3h10a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM12 8v4l2.5 1.5',
    color: blue.color,
    from: 137,
    center: 145,
    to: 94,
  },
  {
    source: 'location',
    name: 'Location',
    via: 'Whereday · places you visit',
    icon: 'M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
    color: lime.color,
    from: 142,
    center: 161,
    to: 194,
  },
  {
    source: 'health',
    name: 'Health',
    via: 'Health.md · HealthKit, Health Connect',
    icon: 'M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 7.5 2.8C19.5 15.4 12 20 12 20z',
    color: orange.color,
    from: 147,
    center: 177,
    to: 294,
  },
]);

/** Example workflows. `word` completes the hero's sentence in `color`; `sources` are the strands lit. */
export const stories = [
  {
    label: 'Understand my sleep',
    word: 'health',
    color: orange.color,
    sources: ['health'],
    question: 'What changed on the nights I slept well?',
    steps: [
      'Discover approved health types',
      'Read the selected date range',
      'Compare nights and daily activity',
    ],
    file: 'sleep-and-activity.jsonl',
  },
  {
    label: 'Find my focus',
    word: 'screen time',
    color: blue.color,
    sources: ['screen-time'],
    question: 'When do I actually get deep work done?',
    steps: [
      'Read screen time by app category',
      'Find long stretches without pickups',
      'Compare weekdays and weekends',
    ],
    file: 'focus-by-hour.jsonl',
  },
  {
    label: 'Connect the dots',
    word: 'whole day',
    color: lime.color,
    sources: ['screen-time', 'location', 'health'],
    question: 'What is different on the days I travel?',
    steps: [
      'Join visits, sleep and screen time by day',
      'Read only the approved sources',
      'Flag the days that stand out',
    ],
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
        {strands.map(({ source, name, via, icon, color }) => (
          <a key={source} className={`source-tile ${lit(source)}`} href={`/datasets/${source}`}>
            <span className="source-icon" aria-hidden="true">
              <svg width="17" height="17" viewBox="0 0 24 24" stroke={color}>
                <path d={icon} />
              </svg>
            </span>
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
