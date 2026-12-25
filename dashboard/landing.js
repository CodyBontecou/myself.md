import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  IconArrowUpRight,
  IconCheck,
  IconCopy,
  IconHeart,
  IconClock,
  IconMapPin,
  IconArrowRight,
  IconBrandGithub,
  IconBrandDiscord,
} from '@tabler/icons-react';
import { brandLockup, brandStrands } from '../core/brand-mark.js';
import { publicFAQs, agentSetupPrompt, homepageOverview } from '../core/public-site.js';
import { privacyPolicy } from '../core/privacy.js';
import { datasets } from './dataset-catalog.js';
import { HeroCard, HeroStrands, stories, strandColors } from './hero-strands.js';

/** Where the hero becomes one column, as in landing.css. */
const narrowScreen = '(max-width: 999px)';

const catalog = [
  {
    title: 'Health',
    icon: IconHeart,
    logo: '/dashboard/brand-icons/apple-health.png',
    logoLabel: 'Apple Health',
    tone: 'rose',
    platform: 'HealthKit · Health Connect',
    href: '/datasets/health',
    items: ['Sleep & recovery', 'Heart rate & HRV', 'Activity & workouts', 'Body measurements'],
  },
  {
    title: 'Screen time',
    icon: IconClock,
    logo: '/dashboard/brand-icons/google-chrome.png',
    logoLabel: 'Google Chrome (screen-time example)',
    tone: 'blue',
    platform: 'Platform eligibility applies',
    href: '/datasets/screen-time',
    items: ['Application usage', 'Daily aggregates', 'Android sessions', 'iOS hourly aggregates'],
  },
  {
    title: 'Location',
    icon: IconMapPin,
    logo: '/dashboard/brand-icons/google-maps.png',
    logoLabel: 'Google Maps (location example)',
    tone: 'mint',
    platform: 'Points recorded by myself.md',
    href: '/datasets/location',
    items: ['Coordinates', 'Capture timestamps', 'Accuracy', 'Recorded point timeline'],
  },
  {
    title: 'WHOOP',
    icon: IconHeart,
    logo: 'https://img.logo.dev/whoop.com?token=pk_O_ZGdx4QSLCUENuM4MHPlg&size=96&format=png&retina=true&fallback=404',
    logoLabel: 'WHOOP',
    tone: 'peach',
    platform: 'Optional provider connection',
    href: '/datasets/health',
    items: ['Recovery scores', 'Sleep records', 'Cycles & strain', 'Workout records'],
  },
];

/** @param {{source:(typeof catalog)[number]}} props */
function SourceLogo({ source }) {
  const [failed, setFailed] = useState(false);
  const Icon = source.icon;
  return failed ? (
    <Icon size={24} stroke={1.6} aria-hidden="true" />
  ) : (
    <img
      className="source-brand-logo"
      src={source.logo}
      alt={source.logoLabel}
      width="28"
      height="28"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

const agents = [
  { name: 'Claude Code', file: 'claude-code' },
  { name: 'Codex', file: 'codex' },
  { name: 'OpenCode', file: 'opencode' },
  { name: 'OpenClaw', file: 'openclaw' },
  { name: 'Grok Bot', file: 'grokbot' },
  { name: 'ChatGPT', file: 'chatgpt' },
  { name: 'Dots', file: 'dots' },
  { name: 'Muse', file: 'muse' },
  { name: 'Pi', file: 'pi' },
];
function AgentLogos() {
  return (
    <span className="agent-identities">
      {agents.map(({ name, file }) => (
        <img
          key={file}
          src={`/dashboard/agent-logos/${file}.svg`}
          alt={name}
          title={name}
          width="20"
          height="20"
        />
      ))}
    </span>
  );
}
/** Types each story's word in turn, starting from the chosen one. `narrow` sets it on two fixed lines,
 * so the changing word never moves the page.
 * @param {{start:number,narrow:boolean}} props */
function HeroContext({ start, narrow }) {
  const [reducedMotion, setReducedMotion] = useState(
    () =>
      typeof window === 'undefined' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  const [typing, setTyping] = useState({
    index: start,
    length: stories[start]?.word.length ?? 0,
    deleting: false,
  });
  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReducedMotion(preference.matches);
    preference.addEventListener('change', update);
    return () => preference.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (reducedMotion) return;
    const phrase = stories[typing.index]?.word ?? '';
    const complete = typing.length === phrase.length && !typing.deleting;
    const timer = window.setTimeout(
      () => {
        setTyping((current) => {
          if (complete) return { ...current, deleting: true };
          if (current.deleting && current.length === 0)
            return {
              index: (current.index + 1) % stories.length,
              length: 0,
              deleting: false,
            };
          return { ...current, length: current.length + (current.deleting ? -1 : 1) };
        });
      },
      complete ? 2200 : typing.deleting ? 40 : 75,
    );
    return () => window.clearTimeout(timer);
  }, [reducedMotion, typing]);
  const shown = stories[reducedMotion ? start : typing.index];
  const example = (
    <span className="hero-context-example">
      <span style={{ color: shown?.color }}>
        {reducedMotion ? shown?.word : shown?.word.slice(0, typing.length)}
      </span>
      <span className="hero-context-caret">|</span>
    </span>
  );
  return (
    <div className="hero-context">
      <p className="sr-only">
        Give your AI agent context from your health records, screen time and recorded locations. You
        choose what to share.
      </p>
      {narrow ? (
        <div className="hero-context-lines" aria-hidden="true">
          Give your agent context
          <br />
          from your {example}
        </div>
      ) : (
        <div className="hero-context-line" aria-hidden="true">
          <span>Give</span>
          <span className="hero-context-agents">
            {['claude-code', 'grokbot', 'openclaw'].map((file) => (
              <img
                key={file}
                src={`/dashboard/agent-logos/${file}.svg`}
                alt=""
                width="24"
                height="24"
              />
            ))}
          </span>
          <span>context from your</span>
          {example}
        </div>
      )}
    </div>
  );
}
/** @param {{clip:string,title:string,description:string}} props */
function ShowcaseVideo({ clip, title, description }) {
  const videoRef = useRef(/** @type {HTMLVideoElement | null} */ (null));
  const [reducedMotion, setReducedMotion] = useState(
    () =>
      typeof window === 'undefined' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReducedMotion(preference.matches);
    preference.addEventListener('change', update);
    return () => preference.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    const video = videoRef.current;
    if (reducedMotion) video?.pause();
    else void video?.play().catch(() => {});
  }, [reducedMotion]);
  return (
    <figure className="showcase-video" aria-label={description}>
      <div className="showcase-stage">
        <video
          ref={videoRef}
          autoPlay={!reducedMotion}
          muted
          loop
          playsInline
          preload="metadata"
          poster={`/dashboard/showcase/${clip}.jpg`}
          aria-label={title}
        >
          <source src={`/dashboard/showcase/${clip}.mp4`} type="video/mp4" />
          <a href={`/dashboard/showcase/${clip}.mp4`}>Watch {title}</a>
        </video>
      </div>
    </figure>
  );
}
/** `narrow` makes the whole command one button.
 * @param {{narrow:boolean}} props */
function AgentPrompt({ narrow }) {
  const [status, setStatus] = useState('');
  const [manual, setManual] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(agentSetupPrompt);
      setStatus('Copied. Paste into your agent.');
      setManual(false);
    } catch {
      setManual(true);
      setStatus('Select and copy the prompt below.');
    }
  }
  const copied = status.startsWith('Copied');
  return (
    <div className="agent-prompt">
      <div className="agent-prompt-caption">
        Give this to your agent <AgentLogos />
      </div>
      {narrow ? (
        <button
          type="button"
          className="agent-prompt-command"
          onClick={() => void copy()}
          aria-label={`Copy: ${agentSetupPrompt}`}
        >
          <code>
            <span aria-hidden="true">$ </span>
            {agentSetupPrompt}
          </code>
          <span className="agent-prompt-icon" aria-hidden="true">
            {copied ? <IconCheck size={18} /> : <IconCopy size={18} />}
          </span>
        </button>
      ) : (
        <div className="agent-prompt-command">
          <span aria-hidden="true">$</span>
          <code>{agentSetupPrompt}</code>
          <button type="button" onClick={() => void copy()} aria-label="Copy agent setup prompt">
            {copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      )}
      <p className="agent-prompt-status" role="status">
        {status}
      </p>
      {manual && (
        <textarea
          readOnly
          aria-label="Agent setup prompt"
          value={agentSetupPrompt}
          onFocus={(event) => event.currentTarget.select()}
        />
      )}
    </div>
  );
}

/** @param {()=>void} listener */
function subscribeNarrow(listener) {
  const narrow = window.matchMedia(narrowScreen);
  narrow.addEventListener('change', listener);
  return () => narrow.removeEventListener('change', listener);
}

/** @param {()=>void} listener */
function subscribeScroll(listener) {
  window.addEventListener('scroll', listener, { passive: true });
  return () => window.removeEventListener('scroll', listener);
}

/** Out of sight at the top of the page, but still in the tab order: focus shows it, like scrolling. */
function LandingHeader() {
  const scrolled = useSyncExternalStore(subscribeScroll, () => window.scrollY > 8);
  return (
    <header className={`personal-header ${scrolled ? 'is-shown' : ''}`}>
      <a
        className="personal-brand"
        href="/"
        aria-label="myself.md home"
        dangerouslySetInnerHTML={{ __html: brandLockup }}
      />
      <nav className="personal-nav" aria-label="Main navigation">
        <a href="/datasets">Datasets</a>
        <a href="/docs">Docs</a>
        <a href="/pricing">Pricing</a>
        <a
          className="personal-social"
          href="https://github.com/CodyBontecou/myself.md"
          aria-label="GitHub repository"
        >
          <IconBrandGithub size={17} aria-hidden="true" />
        </a>
        <a
          className="personal-social"
          href={privacyPolicy.discordUrl}
          aria-label="Discord community"
        >
          <IconBrandDiscord size={17} aria-hidden="true" />
        </a>
        <a className="personal-signin" href="/dashboard">
          Sign in
        </a>
      </nav>
    </header>
  );
}

export function Landing() {
  const [active, setActive] = useState(0);
  const narrow = useSyncExternalStore(
    subscribeNarrow,
    () => window.matchMedia(narrowScreen).matches,
  );
  const story = stories[active] ?? stories[0];
  if (!story) throw new Error('A homepage workflow is required.');
  const typeCount = Object.values(datasets).reduce(
    (count, dataset) => count + new Set(dataset.groups.flatMap((group) => group.keys)).size,
    0,
  );
  const prompt = <AgentPrompt key="prompt" narrow={narrow} />;
  return (
    <div className="personal-site">
      <LandingHeader />
      <main>
        <div className="first-screen">
          <section className="personal-hero" aria-labelledby="personal-title">
            <div className="personal-hero-heading">
              <a className="personal-eyebrow" href="/datasets">
                <span className="strand-dots" aria-hidden="true">
                  {brandStrands.map(({ color }) => (
                    <span key={color} style={{ background: color }} />
                  ))}
                </span>
                Your phone. Your files. Your context.
                <IconArrowUpRight size={12} />
              </a>
              <h1 id="personal-title">
                Your agent.
                <br className="mobile-break" /> Now with your context.
              </h1>
              <HeroContext key={active} start={active} narrow={narrow} />
            </div>
            {narrow && prompt}
            {narrow && <span className="flow-overline">SEE IT WORK</span>}
            <div className="story-picker" role="group" aria-label="Explore example workflows">
              {stories.map((item, index) => (
                <button
                  type="button"
                  key={item.label}
                  aria-pressed={active === index}
                  aria-label={narrow ? item.label : undefined}
                  onClick={() => setActive(index)}
                >
                  {narrow ? (
                    <>
                      <span className="strand-dots" aria-hidden="true">
                        {strandColors(item).map((color) => (
                          <span key={color} style={{ background: color }} />
                        ))}
                      </span>
                      {item.tab}
                    </>
                  ) : (
                    item.label
                  )}
                </button>
              ))}
            </div>
            {narrow ? <HeroCard story={story} /> : <HeroStrands story={story} />}
            {!narrow && prompt}
            <div className="hero-bottom">
              <span>MCP · REST · JavaScript SDK · CLI</span>
              <a href="/docs">
                See how it works <IconArrowRight size={13} />
              </a>
            </div>
          </section>
        </div>
        <section className="personal-use-cases personal-section" aria-labelledby="use-cases-title">
          <div className="section-intro">
            <h2 id="use-cases-title">{homepageOverview.question}</h2>
            <p>{homepageOverview.answer}</p>
            <p>{homepageOverview.limitations}</p>
          </div>
        </section>
        <section
          className="personal-catalog personal-section"
          aria-labelledby="context-catalog-title"
        >
          <div className="section-intro">
            <span className="flow-overline">THE DATA CATALOG</span>
            <h2 id="context-catalog-title">A fuller picture of you.</h2>
            <p>
              Real context from your phone and wearables.
              <br />
              Explore {typeCount} supported data types before connecting anything.
            </p>
          </div>
          <div className="catalog-columns">
            {catalog.map((source) => {
              const { title, tone, href, platform, items } = source;
              return (
                <div key={title} className={`catalog-column source-${tone}`}>
                  <a className="catalog-heading" href={href}>
                    <SourceLogo source={source} />
                    <h3>{title}</h3>
                    <IconArrowUpRight size={15} />
                  </a>
                  <p>{platform}</p>
                  <ul>
                    {items.map((item) => (
                      <li key={item}>
                        <a href={href}>
                          <span>{item}</span>
                          <IconArrowUpRight size={12} />
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
          <div className="catalog-foot">
            <p>
              Availability depends on your device, OS permissions, and provider consent. Chrome and
              Maps illustrate data categories.
            </p>
            <a href="/datasets">
              Explore datasets & example JSON <IconArrowRight size={14} />
            </a>
          </div>
        </section>
        <section className="personal-section story-section" aria-labelledby="files-title">
          <div className="explanation">
            <span className="flow-overline">01 / MAKE IT YOURS</span>
            <h2 id="files-title">
              A file you can keep.
              <br />
              Context you can use.
            </h2>
            <p>
              Choose the data types, dates, and destination. Save readable exports locally, send
              them to your own HTTPS endpoint, or use the paired cloud service.
            </p>
            <div className="inline-notes">
              <span>JSON & JSONL</span>
              <span>Local or cloud</span>
              <span>Your selected data</span>
            </div>
            <a className="text-link" href="/datasets">
              Build an example export <IconArrowRight size={14} />
            </a>
          </div>
          <ShowcaseVideo
            clip="context-loop"
            title="Choose your context"
            description="Illustration: personal data categories available as context for your agent."
          />
        </section>
        <section
          className="personal-section story-section reverse-story"
          aria-labelledby="permission-title"
        >
          <ShowcaseVideo
            clip="permissions-loop"
            title="Approve agent access"
            description="Illustrative sharing profile: selected data types, a bounded date range, and owner approval."
          />
          <div className="explanation">
            <span className="flow-overline">02 / STAY IN CONTROL</span>
            <h2 id="permission-title">
              Personal by nature.
              <br />
              Permissioned by design.
            </h2>
            <p>
              You decide which profiles and data types your agent can read. Review access and
              activity from the app or dashboard, and revoke future reads whenever you choose.
            </p>
            <p className="fine-print">
              Cloud export content is encrypted at rest. Authorized reads are decrypted by the
              service. Revoking access cannot recall copies already delivered.
            </p>
            <a className="text-link" href="/privacy">
              Read the privacy details <IconArrowRight size={14} />
            </a>
          </div>
        </section>
        <section className="personal-section story-section" aria-labelledby="agent-path-title">
          <div className="explanation">
            <span className="flow-overline">03 / BUILT FOR THE WHOLE WORKFLOW</span>
            <h2 id="agent-path-title">
              From “can you?”
              <br />
              to a completed result.
            </h2>
            <p>
              Start with public discovery. Connect through MCP, discover approved data, request a
              bounded query, and wait for the actual result. The SDK, CLI, and REST API follow the
              same permissions.
            </p>
            <a className="text-link" href="/docs/reference">
              Explore the agent reference <IconArrowRight size={14} />
            </a>
          </div>
          <ShowcaseVideo
            clip="discovery-loop"
            title="From phone to agent"
            description="Illustration: discover approved data, select Sleep and Activity, and prepare a comparison."
          />
        </section>
        <section className="personal-section personal-faq" aria-labelledby="questions-title">
          <span className="flow-overline">BEFORE YOU CONNECT</span>
          <h2 id="questions-title">A few good questions.</h2>
          {publicFAQs.map(({ question, answer }) => (
            <details key={question}>
              <summary>
                {question}
                <span aria-hidden="true">+</span>
              </summary>
              <p>{answer}</p>
            </details>
          ))}
        </section>
        <section className="personal-closing">
          <span className="flow-overline">A LITTLE MORE CONTEXT. A LOT MORE POSSIBILITY.</span>
          <h2>
            Make your agent
            <br />a little more yours.
          </h2>
          <p>Choose your data. Connect your agent.</p>
          <div>
            <a className="closing-secondary" href="/docs">
              Connect your agent <IconArrowRight size={15} />
            </a>
          </div>
          <a href="/pricing" className="closing-pricing">
            See free usage, Lifetime access & optional cloud storage ↗
          </a>
        </section>
      </main>
      <footer className="personal-footer">
        <div>
          <a
            className="personal-brand"
            href="/"
            dangerouslySetInnerHTML={{ __html: brandLockup }}
          />
          <p>Your data. In your context.</p>
          <a href="https://github.com/CodyBontecou/myself.md">
            <IconBrandGithub size={15} /> Open source
          </a>
        </div>
        <nav aria-label="Explore">
          <span>EXPLORE</span>
          <a href="/datasets">Datasets</a>
          <a href="/pricing">Pricing</a>
        </nav>
        <nav aria-label="Build">
          <span>BUILD</span>
          <a href="/docs">Documentation</a>
          <a href="/docs/reference">API reference</a>
          <a href="/llms.txt">llms.txt</a>
        </nav>
        <nav aria-label="Company">
          <span>MYSELF.MD</span>
          <a href="/blog">Blog</a>
          <a href="/contact">Contact</a>
          <a href="/privacy">Privacy</a>
          <a href="/zh-hans/" lang="zh-Hans" hrefLang="zh-Hans">
            简体中文
          </a>
          <a href="/terms">Terms</a>
          <a href="https://logo.dev" rel="noreferrer">
            Logos provided by Logo.dev
          </a>
        </nav>
        <div className="footer-wordmark" aria-hidden="true">
          myself.md
        </div>
      </footer>
    </div>
  );
}
