import { brand } from './brand.js';
import { useEffect, useState } from 'react';
import { Confirm, buttonClass, primaryClass } from './dialog.js';
import { PageHeader, Panel, ago, apps } from './ui.js';
import { appShown, onlyApp } from './scope.js';

/** What to ask about on this host. */
const askAbout = onlyApp ? 'sleep, activity or workouts' : 'sleep, places or screen time';

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./source.js').Viewer} Viewer */
/** @typedef {import('./synthetic-agents.js').AgentAnswer} AgentAnswer */
/** @typedef {import('./synthetic-agents.js').Assistant} Assistant */
/** @typedef {import('./source.js').InsightList} InsightList */
/** @typedef {import('./synthetic-agents.js').AgentPermission} AgentPermission */
/** @typedef {{id:number,role:'you',text:string}|{id:number,role:'agent',answer:AgentAnswer}|{id:number,role:'error',text:string}} Message */

const examples = ['Why was I so tired last week?', 'Do I sleep better on days I walk more?'];

/** @param {{answer:AgentAnswer}} props */
function Answer({ answer }) {
  return (
    <div className="flex max-w-[92%] flex-col gap-2.5">
      {answer.paragraphs.map((text) => (
        <p key={text} className="m-0 text-pretty">
          {text}
        </p>
      ))}
      {answer.items.length > 0 && (
        <ol className="m-0 flex list-decimal flex-col gap-1.5 pl-5">
          {answer.items.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ol>
      )}
      {answer.citations.length > 0 && (
        <ul aria-label="What it read" className="m-0 flex list-none flex-wrap gap-1.5 p-0">
          {answer.citations.map((citation) => (
            <li
              key={`${citation.app}:${citation.label}`}
              className="rounded-full border border-border px-2 py-0.5"
              style={{ color: apps[citation.app].pillText }}
            >
              {citation.label}
            </li>
          ))}
        </ul>
      )}
      {answer.caveat && <p className="m-0 text-muted-foreground">{answer.caveat}</p>}
    </div>
  );
}

/** The one-time permission, word for word as the server sends it: its version is stored with the
 * person's answer (docs/cloud/agents.md,"The one-time permission").
 * @param {{permission:AgentPermission,busy:boolean,notice:string,onAgree:()=>void,onDecline:()=>void}} props */
function Permission({ permission, busy, notice, onAgree, onDecline }) {
  const { text } = permission;
  return (
    <div
      role="group"
      aria-labelledby="permission-title"
      className="flex flex-col gap-2.5 rounded-md border border-border bg-muted p-4"
    >
      <h3 id="permission-title" className="cl-h2">
        {text.title}
      </h3>
      {notice && (
        <p role="alert" className="m-0 text-cl-warning">
          {notice}
        </p>
      )}
      {text.body.map((paragraph) => (
        <p key={paragraph} className="m-0 text-pretty">
          {paragraph}
        </p>
      ))}
      <p className="cl-small m-0">
        <a className="cl-link" href="/privacy">
          Privacy policy
        </a>
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primaryClass} disabled={busy} onClick={onAgree}>
          {text.agree}
        </button>
        <button type="button" className={buttonClass} disabled={busy} onClick={onDecline}>
          {text.decline}
        </button>
      </div>
    </div>
  );
}

/** In-app Claude (weekly insights, Ask your data) is deferred (owner, 2026-12-24): with `features`
 * off, this page is only the assistants people connect over MCP, and nothing mentions a model.
 * @param {{source:CloudSource,viewer:Viewer|null,features:import('./features.js').ClaudeFeatures}} props */
export function AgentsPage({ source, viewer, features }) {
  const [messages, setMessages] = useState(/** @type {Message[]} */ ([]));
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [insights, setInsights] = useState(/** @type {InsightList|null} */ (null));
  const [assistants, setAssistants] = useState(
    /** @type {Assistant[]|null|undefined} */ (undefined),
  );
  const [copied, setCopied] = useState(false);
  const [leaving, setLeaving] = useState(/** @type {Assistant|null} */ (null));
  const [disconnected, setDisconnected] = useState('');
  // undefined while loading; null when it couldn't be read: the question box shows, and asking
  // gives the server's reason.
  const [permission, setPermission] = useState(
    /** @type {AgentPermission|null|undefined} */ (undefined),
  );
  const [declined, setDeclined] = useState(false);
  const [changing, setChanging] = useState(false);
  const [notice, setNotice] = useState('');
  // Who answers:"Anthropic", or null when fixed words answer and nothing is sent.
  const provider = permission?.provider ?? null;
  const status = permission?.status ?? 'ready';
  const mcpUrl = `${location.origin}/mcp`;
  const claude = features.ask || features.insights;
  useEffect(() => {
    let active = true;
    if (features.insights)
      source
        .insights({ limit: 20 })
        .then((result) => {
          if (active) setInsights(result);
          return undefined;
        })
        .catch(() => {
          if (active) setInsights({ insights: [], note: '' });
        });
    if (claude)
      source
        .agentPermission()
        .then((result) => {
          if (active) setPermission(result);
          return undefined;
        })
        .catch(() => {
          if (active) setPermission(null);
        });
    source
      .assistants()
      .then((result) => {
        if (active) setAssistants(result);
        return undefined;
      })
      .catch(() => {
        if (active) setAssistants(null);
      });
    return () => {
      active = false;
    };
  }, [source, claude, features.insights]);
  /** @param {import('./synthetic-agents.js').PermissionChoice} choice */
  const choose = async (choice) => {
    setChanging(true);
    setNotice('');
    try {
      setPermission(await source.setAgentPermission(choice));
      // Turned off: a short line with a way back, not the whole text again.
      setDeclined(!choice.allow);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : 'That didn’t work. Try again.';
      // 409: the company or the words changed since they were read. Show the new ones.
      if (/** @type {{status?:number}} */ (reason).status === 409)
        await source
          .agentPermission()
          .then(setPermission)
          .catch(() => undefined);
      setNotice(message);
    } finally {
      setChanging(false);
    }
  };
  const ask = async (/** @type {string} */ text) => {
    const trimmed = text.trim();
    if (!trimmed || asking) return;
    const id = messages.length;
    setMessages((current) => [...current, { id, role: 'you', text: trimmed }]);
    setQuestion('');
    setAsking(true);
    try {
      const answer = await source.askAgent({ question: trimmed });
      setMessages((current) => [...current, { id: id + 1, role: 'agent', answer }]);
    } catch (reason) {
      setMessages((current) => [
        ...current,
        {
          id: id + 1,
          role: 'error',
          text: reason instanceof Error ? reason.message : 'Your agent couldn’t answer.',
        },
      ]);
    } finally {
      setAsking(false);
    }
  };
  // Ask your data is postponed (owner, 2026-12-24): shown only when the server says it is on.
  const askEnabled = features.ask;
  const feature = askEnabled ? 'Insights and Ask your data' : 'Weekly insights';
  const control = (
    <>
      {permission === undefined && (
        <p role="status" className="m-0 text-muted-foreground">
          Loading…
        </p>
      )}
      {status === 'not_in_region' && (
        <p className="m-0">
          {feature} aren’t available yet for accounts whose data is stored in the EU.
        </p>
      )}
      {status === 'not_available' && (
        <p className="m-0">{feature} aren’t available for your account.</p>
      )}
      {permission && status === 'needs_permission' && !declined && (
        <Permission
          permission={permission}
          busy={changing}
          notice={notice}
          onAgree={() =>
            void choose({
              allow: true,
              provider: permission.provider,
              version: permission.version,
            })
          }
          onDecline={() => {
            setDeclined(true);
            setNotice('');
          }}
        />
      )}
      {permission && status === 'needs_permission' && declined && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="m-0">{feature} are off. Nothing is sent.</p>
          <button type="button" className={buttonClass} onClick={() => setDeclined(false)}>
            Turn on…
          </button>
        </div>
      )}
      {permission?.allowed && (
        <div className="flex flex-wrap items-center justify-between gap-2 cl-small">
          <span>{feature} are on.</span>
          <button
            type="button"
            className={buttonClass}
            disabled={changing}
            onClick={() => void choose({ allow: false })}
          >
            Turn off
          </button>
        </div>
      )}
    </>
  );
  /** @param {boolean} withControl the on/off block, when there is no chat to hold it */
  const weeklyPanel = (withControl) => (
    <Panel
      id="weekly"
      title="Weekly insights"
      action={<span className="cl-small">Every Monday</span>}
    >
      {withControl && control}
      {insights === null ? (
        <p role="status" className="m-0 text-muted-foreground">
          Loading…
        </p>
      ) : insights.insights.length === 0 ? (
        <p className="m-0">
          No insights yet. They arrive every Monday, from your own data and what people share with
          you, if they’ve turned on insights too.
        </p>
      ) : (
        <>
          {insights.insights.map((insight) => (
            <article
              key={insight.id}
              className="flex flex-col gap-1 border-t border-border pt-2.5 first:border-0 first:pt-0"
            >
              <p className="m-0 text-pretty">{insight.text}</p>
              <span className="cl-small">
                {insight.apps
                  .filter(appShown)
                  .map((app) => apps[app].name)
                  .join(' · ')}{' '}
                · {insight.basis}
              </span>
            </article>
          ))}
          {insights.note ? <p className="cl-small m-0">{insights.note}</p> : null}
          {provider === 'Anthropic' ? (
            <p className="cl-small m-0">
              Written with Claude by Anthropic, from your data and what others share with you, if
              they’ve turned on insights too.
            </p>
          ) : null}
        </>
      )}
    </Panel>
  );
  const assistantsPanel = (
    <>
      <Panel id="assistants" title={claude ? 'Your own assistants' : 'Connect an assistant'}>
        {claude && (
          <p className="m-0">
            Connect ChatGPT, Claude or Cursor with this address. They read the same things your
            agent can, including what others share with you.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <code className="rounded-md bg-muted px-4 py-3 break-all">{mcpUrl}</code>
          <button
            type="button"
            className={buttonClass}
            onClick={() => {
              void navigator.clipboard?.writeText(mcpUrl);
              setCopied(true);
            }}
          >
            {copied ? 'Copied' : 'Copy address'}
          </button>
        </div>
      </Panel>
      <Panel id="connected" title="Connected">
        {assistants === null ? (
          <p className="m-0">
            The assistants you’ve connected couldn’t be listed. Reload the page to try again.
          </p>
        ) : assistants?.length ? (
          <>
            <ul aria-label="Connected assistants" className="cl-notes">
              {assistants.map((assistant) => (
                <li key={assistant.client_id}>
                  <span>
                    <b>{assistant.name}</b> last connected {ago(assistant.last_used, source.now)}.
                  </span>
                  <button
                    type="button"
                    className="cl-link"
                    onClick={() => {
                      setDisconnected('');
                      setLeaving(assistant);
                    }}
                  >
                    Disconnect<span className="sr-only"> {assistant.name}</span>
                  </button>
                </li>
              ))}
            </ul>
            <p className="cl-small m-0">Each assistant chooses the name shown here.</p>
          </>
        ) : (
          assistants && <p className="m-0">No assistants connected yet.</p>
        )}
        {disconnected && (
          <p role="status" className="cl-notice">
            {disconnected}
          </p>
        )}
      </Panel>
      <Panel id="can-change" title="What they can change">
        <ul className="cl-notes">
          <li>
            <span>
              <b>They can</b> stop or reduce what you share.
            </span>
          </li>
          <li>
            <span>
              <b>They can’t</b> share more, or change a child’s sharing.
            </span>
          </li>
          <li>
            <span>
              <b>ChatGPT from its app directory</b> can’t change your sharing at all.
            </span>
          </li>
        </ul>
        {brand.key !== 'myselfmd' && (
          // server/host-tools.js: what assistants on this host can't do (owner, 2026-12-27).
          <p id="assistant-limits" className="m-0">
            On {brand.cloud}, assistants can read your health data but can’t change it. They can
            suggest export settings, but can’t change where your exports go, delete your account or
            data, connect or disconnect a phone or watch, or download everything you’ve stored.
          </p>
        )}
      </Panel>
      <Panel id="their-reads" title="Who sees that they read">
        <p className="m-0">
          When your assistant reads someone else’s data, it shows in that person’s “Who looked at my
          data”.
        </p>
      </Panel>
    </>
  );
  return (
    <>
      {claude ? (
        <PageHeader
          title="Agents and insights"
          description="Your agents read your own data, plus what people have shared with you. Nothing else."
        />
      ) : (
        <PageHeader
          title="Assistants"
          description={
            <>
              Connect ChatGPT, Claude or Cursor with this address. They read{' '}
              <mark>your data and what people share with you</mark>. Nothing else.
            </>
          }
        />
      )}
      {!claude ? (
        assistantsPanel
      ) : (
        <div className="flex flex-col gap-12">
          {askEnabled ? (
            <section aria-labelledby="chat" className="flex min-w-0 flex-col">
              <div className="flex items-center justify-between gap-3 ">
                <h2 id="chat" className="cl-h2">
                  Ask your data
                </h2>
                <span className="cl-small">Reads as {viewer?.name ?? 'you'}</span>
              </div>
              <div className="flex flex-col gap-4 pt-4">
                {control}
                {permission !== undefined && status === 'ready' && messages.length === 0 && (
                  <div className="flex flex-col gap-2.5">
                    <p className="m-0">
                      Ask about your {askAbout}. Answers say what they read, and point out patterns,
                      never diagnoses. Each question is answered on its own, so say which days you
                      mean.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {examples.map((text) => (
                        <button
                          key={text}
                          type="button"
                          className={buttonClass}
                          onClick={() => void ask(text)}
                        >
                          {text}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <div role="log" aria-label="Conversation" className="flex flex-col gap-4">
                  {messages.map((message) =>
                    message.role === 'you' ? (
                      <div
                        key={message.id}
                        className="max-w-[80%] self-end rounded-md bg-secondary px-3.5 py-2.5"
                      >
                        {message.text}
                      </div>
                    ) : message.role === 'agent' ? (
                      <Answer key={message.id} answer={message.answer} />
                    ) : (
                      <p key={message.id} role="alert" className="cl-problem">
                        {message.text}
                      </p>
                    ),
                  )}
                  {asking && (
                    <p role="status" className="m-0 text-muted-foreground">
                      Reading your data…
                    </p>
                  )}
                </div>
                {source.synthetic && messages.length > 0 && (
                  <p className="cl-small m-0">
                    Preview: every question gets the same sample answer.
                  </p>
                )}
                {permission !== undefined && status === 'ready' && (
                  <form
                    className="flex gap-2 border-t border-border pt-3"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void ask(question);
                    }}
                  >
                    <label className="flex min-w-0 flex-1">
                      <span className="sr-only">Message</span>
                      <input
                        className="cl-field min-w-0 flex-1 "
                        placeholder={`Ask about your ${askAbout}`}
                        maxLength={500}
                        value={question}
                        onChange={(event) => setQuestion(event.target.value)}
                      />
                    </label>
                    <button
                      type="submit"
                      className={primaryClass}
                      disabled={!question.trim() || asking}
                    >
                      Send
                    </button>
                  </form>
                )}
                {status === 'ready' && provider && (
                  <p className="cl-small m-0">
                    To answer, {brand.service} sends your question and the data it needs, including
                    daily values, dates and what others share with you, to {provider}
                    {provider === 'Anthropic' ? ', which makes the Claude AI models' : ''}.{' '}
                    <a className="cl-link" href="/privacy">
                      Privacy policy
                    </a>
                  </p>
                )}
              </div>
            </section>
          ) : (
            features.insights && (
              <div className="flex min-w-0 flex-col gap-4">{weeklyPanel(true)}</div>
            )
          )}
          <div className="flex min-w-0 flex-col gap-12">
            {askEnabled && features.insights && weeklyPanel(false)}
            {assistantsPanel}
          </div>
        </div>
      )}
      {leaving && (
        <Confirm
          title={`Disconnect ${leaving.name}?`}
          description={`${leaving.name} loses access within 5 minutes. What it already read stays with it. To use it again, connect it with the address above.`}
          confirmLabel="Disconnect"
          onClose={() => setLeaving(null)}
          onConfirm={async () => {
            try {
              setAssistants(await source.disconnectAssistant(leaving.client_id));
            } catch (reason) {
              // Already disconnected (another tab): show the list as it is now.
              if (/** @type {{status?:number}} */ (reason).status !== 404) throw reason;
              setAssistants(await source.assistants());
            }
            setDisconnected(`${leaving.name} is disconnected.`);
          }}
        />
      )}
    </>
  );
}
