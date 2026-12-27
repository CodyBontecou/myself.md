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
        <p key={text} className="m-0 text-[14px] text-pretty">
          {text}
        </p>
      ))}
      {answer.items.length > 0 && (
        <ol className="m-0 flex list-decimal flex-col gap-1.5 pl-5 text-[14px]">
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
              className="rounded-full border border-border px-2 py-0.5 font-mono text-[13px]"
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
 * person's answer (docs/cloud/agents.md, "The one-time permission").
 * @param {{permission:AgentPermission,busy:boolean,notice:string,onAgree:()=>void,onDecline:()=>void}} props */
function Permission({ permission, busy, notice, onAgree, onDecline }) {
  const { text } = permission;
  return (
    <div
      role="group"
      aria-labelledby="permission-title"
      className="flex flex-col gap-2.5 rounded-2xl border border-border bg-muted p-4"
    >
      <h3 id="permission-title" className="m-0 text-[15px] font-semibold">
        {text.title}
      </h3>
      {notice && (
        <p role="alert" className="m-0 text-cl-warning">
          {notice}
        </p>
      )}
      {text.body.map((paragraph) => (
        <p key={paragraph} className="m-0 text-pretty text-secondary-foreground">
          {paragraph}
        </p>
      ))}
      <p className="m-0 text-[13px] text-muted-foreground">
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
  // Who answers: "Anthropic", or null when fixed words answer and nothing is sent.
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
        <p className="m-0 text-secondary-foreground">
          {feature} aren’t available yet for accounts whose data is stored in the EU.
        </p>
      )}
      {status === 'not_available' && (
        <p className="m-0 text-secondary-foreground">
          {feature} aren’t available for your account.
        </p>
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
          <p className="m-0 text-secondary-foreground">{feature} are off. Nothing is sent.</p>
          <button type="button" className={buttonClass} onClick={() => setDeclined(false)}>
            Turn on…
          </button>
        </div>
      )}
      {permission?.allowed && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-muted-foreground">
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
      action={<span className="text-[13px] text-muted-foreground">Every Monday</span>}
    >
      {withControl && control}
      {insights === null ? (
        <p role="status" className="m-0 text-muted-foreground">
          Loading…
        </p>
      ) : insights.insights.length === 0 ? (
        <p className="m-0 text-secondary-foreground">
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
              <span className="text-[13px] text-muted-foreground">
                {insight.apps
                  .filter(appShown)
                  .map((app) => apps[app].name)
                  .join(' · ')}{' '}
                · {insight.basis}
              </span>
            </article>
          ))}
          {insights.note ? (
            <p className="m-0 text-[13px] text-muted-foreground">{insights.note}</p>
          ) : null}
          {provider === 'Anthropic' ? (
            <p className="m-0 text-[13px] text-muted-foreground">
              Written with Claude by Anthropic, from your data and what others share with you, if
              they’ve turned on insights too.
            </p>
          ) : null}
        </>
      )}
    </Panel>
  );
  const assistantsPanel = (
    <Panel id="assistants" title={claude ? 'Your own assistants' : 'Connect an assistant'}>
      <p className="m-0 text-secondary-foreground">
        Connect ChatGPT, Claude or Cursor with this address.{' '}
        {claude
          ? 'They read the same things your agent can, including what others share with you.'
          : 'They read your own data, plus what others share with you.'}{' '}
        They can stop or reduce what you share, but never share more, and never change a child’s
        sharing. ChatGPT added from its app directory can’t change your sharing.
      </p>
      {brand.key !== 'myselfmd' && (
        // server/host-tools.js: what assistants on this host can't do (owner, 2026-12-27).
        <p id="assistant-limits" className="m-0 text-secondary-foreground">
          On {brand.cloud}, assistants can read your health data but can’t change it. They can
          suggest export settings, but can’t change where your exports go, delete your account or
          data, connect or disconnect a phone or watch, or download everything you’ve stored.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <code className="rounded-xl border border-border bg-muted px-3 py-2 font-mono break-all">
          {mcpUrl}
        </code>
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
      {assistants === null ? (
        <p className="m-0 text-[13px] text-muted-foreground">
          The assistants you’ve connected couldn’t be listed. Reload the page to try again.
        </p>
      ) : assistants?.length ? (
        <>
          <ul aria-label="Connected assistants" className="m-0 flex list-none flex-col p-0">
            {assistants.map((assistant) => (
              <li
                key={assistant.client_id}
                className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 border-t border-border py-1 first:border-0"
              >
                <span className="font-medium">{assistant.name}</span>
                <span className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
                  Last connected {ago(assistant.last_used, source.now)}
                  <button
                    type="button"
                    className="cl-link-danger cursor-pointer border-0 bg-transparent p-0 text-sm"
                    onClick={() => {
                      setDisconnected('');
                      setLeaving(assistant);
                    }}
                  >
                    Disconnect<span className="sr-only"> {assistant.name}</span>
                  </button>
                </span>
              </li>
            ))}
          </ul>
          <p className="m-0 text-[13px] text-muted-foreground">
            Each assistant chooses the name shown here. Their reads of someone else’s data show in
            that person’s “Who looked at my data”.
          </p>
        </>
      ) : (
        assistants && <p className="m-0 text-muted-foreground">No assistants connected yet.</p>
      )}
      {disconnected && (
        <p role="status" className="m-0 text-[13px] text-secondary-foreground">
          {disconnected}
        </p>
      )}
    </Panel>
  );
  return (
    <>
      {claude ? (
        <PageHeader
          title="Agents and insights"
          description="Your agents read your own data from all three apps, plus what people have shared with you. Nothing else."
        />
      ) : (
        <PageHeader
          title="Assistants"
          description="Connect your own AI assistant to read your data from all three apps, plus what people have shared with you. Nothing else."
        />
      )}
      {!claude ? (
        <div className="flex max-w-[720px] flex-col gap-4">{assistantsPanel}</div>
      ) : (
        <div className="flex flex-wrap items-start gap-4">
          {askEnabled ? (
            <section
              aria-labelledby="chat"
              className="flex min-w-0 flex-[999_1_520px] flex-col cl-card"
            >
              <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
                <h2 id="chat" className="m-0 text-[15px] font-semibold">
                  Ask your data
                </h2>
                <span className="text-[13px] text-muted-foreground">
                  Reads as {viewer?.name ?? 'you'}
                </span>
              </div>
              <div className="flex flex-col gap-4 p-5">
                {control}
                {permission !== undefined && status === 'ready' && messages.length === 0 && (
                  <div className="flex flex-col gap-2.5">
                    <p className="m-0 text-secondary-foreground">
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
                        className="max-w-[80%] self-end rounded-xl bg-secondary px-3.5 py-2.5"
                      >
                        {message.text}
                      </div>
                    ) : message.role === 'agent' ? (
                      <Answer key={message.id} answer={message.answer} />
                    ) : (
                      <p key={message.id} role="alert" className="m-0 text-destructive">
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
                  <p className="m-0 text-[13px] text-muted-foreground">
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
                        className="cl-field min-w-0 flex-1 rounded-full px-4"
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
                  <p className="m-0 text-[13px] text-muted-foreground">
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
              <div className="flex min-w-0 flex-[999_1_520px] flex-col gap-4">
                {weeklyPanel(true)}
              </div>
            )
          )}
          <div className="flex min-w-0 flex-[1_1_340px] flex-col gap-4">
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
