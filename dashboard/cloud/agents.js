import { brand } from './brand.js';
import { useEffect, useState } from 'react';
import { Confirm, buttonClass, primaryClass } from './dialog.js';
import { PageHeader, Panel, ago, apps } from './ui.js';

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
              className="rounded-full border border-border px-2 py-0.5 font-mono text-xs"
              style={{ color: apps[citation.app].pillText }}
            >
              {citation.label}
            </li>
          ))}
        </ul>
      )}
      {answer.caveat && <p className="m-0 text-[#9a9a9a]">{answer.caveat}</p>}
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
      className="flex flex-col gap-2.5 rounded-lg border border-border bg-[#0d0d0d] p-4"
    >
      <h3 id="permission-title" className="m-0 text-[15px] font-semibold">
        {text.title}
      </h3>
      {notice && (
        <p role="alert" className="m-0 text-[#f0b884]">
          {notice}
        </p>
      )}
      {text.body.map((paragraph) => (
        <p key={paragraph} className="m-0 text-pretty text-[#bcbcbc]">
          {paragraph}
        </p>
      ))}
      <p className="m-0 text-xs text-[#9a9a9a]">
        <a className="underline" href="/privacy">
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
        <p role="status" className="m-0 text-[#aaaaaa]">
          Loading…
        </p>
      )}
      {status === 'not_in_region' && (
        <p className="m-0 text-[#bcbcbc]">
          {feature} aren’t available yet for accounts whose data is stored in the EU.
        </p>
      )}
      {status === 'not_available' && (
        <p className="m-0 text-[#bcbcbc]">{feature} aren’t available for your account.</p>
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
          <p className="m-0 text-[#bcbcbc]">{feature} are off. Nothing is sent.</p>
          <button type="button" className={buttonClass} onClick={() => setDeclined(false)}>
            Turn on…
          </button>
        </div>
      )}
      {permission?.allowed && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#9a9a9a]">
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
      action={<span className="text-xs text-[#9a9a9a]">Every Monday</span>}
    >
      {withControl && control}
      {insights === null ? (
        <p role="status" className="m-0 text-[#aaaaaa]">
          Loading…
        </p>
      ) : insights.insights.length === 0 ? (
        <p className="m-0 text-[#bcbcbc]">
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
              <span className="text-xs text-[#9a9a9a]">
                {insight.apps.map((app) => apps[app].name).join(' · ')} · {insight.basis}
              </span>
            </article>
          ))}
          {insights.note ? <p className="m-0 text-xs text-[#9a9a9a]">{insights.note}</p> : null}
          {provider === 'Anthropic' ? (
            <p className="m-0 text-xs text-[#9a9a9a]">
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
      <p className="m-0 text-[#bcbcbc]">
        Connect ChatGPT, Claude or Cursor with this address.{' '}
        {claude
          ? 'They read the same things your agent can, including what others share with you.'
          : 'They read your own data, plus what others share with you.'}{' '}
        They can stop or reduce what you share, but never share more, and never change a child’s
        sharing. ChatGPT added from its app directory can’t change your sharing.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <code className="rounded-md border border-border bg-[#080808] px-2.5 py-1.5 font-mono break-all">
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
        <p className="m-0 text-xs text-[#9a9a9a]">
          The assistants you’ve connected couldn’t be listed. Reload the page to try again.
        </p>
      ) : assistants?.length ? (
        <>
          <ul aria-label="Connected assistants" className="m-0 flex list-none flex-col p-0">
            {assistants.map((assistant) => (
              <li
                key={assistant.client_id}
                className="flex min-h-9 items-center justify-between border-t border-border first:border-0"
              >
                <span>{assistant.name}</span>
                <span className="flex items-center gap-3 text-xs text-[#9a9a9a]">
                  Last connected {ago(assistant.last_used, source.now)}
                  <button
                    type="button"
                    className="min-h-9 cursor-pointer border-0 bg-transparent p-0 text-xs text-[#ededed] underline"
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
          <p className="m-0 text-xs text-[#9a9a9a]">
            Each assistant chooses the name shown here. Their reads of someone else’s data show in
            that person’s “Who looked at my data”.
          </p>
        </>
      ) : (
        assistants && <p className="m-0 text-[#9a9a9a]">No assistants connected yet.</p>
      )}
      {disconnected && (
        <p role="status" className="m-0 text-xs text-[#bcbcbc]">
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
              className="flex min-w-0 flex-[999_1_520px] flex-col rounded-xl border border-border bg-card"
            >
              <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
                <h2 id="chat" className="m-0 text-[15px] font-semibold">
                  Ask your data
                </h2>
                <span className="text-xs text-[#9a9a9a]">Reads as {viewer?.name ?? 'you'}</span>
              </div>
              <div className="flex flex-col gap-4 p-5">
                {control}
                {permission !== undefined && status === 'ready' && messages.length === 0 && (
                  <div className="flex flex-col gap-2.5">
                    <p className="m-0 text-[#bcbcbc]">
                      Ask about your sleep, places or screen time. Answers say what they read, and
                      point out patterns, never diagnoses. Each question is answered on its own, so
                      say which days you mean.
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
                        className="max-w-[80%] self-end rounded-xl bg-[#242424] px-3.5 py-2.5"
                      >
                        {message.text}
                      </div>
                    ) : message.role === 'agent' ? (
                      <Answer key={message.id} answer={message.answer} />
                    ) : (
                      <p key={message.id} role="alert" className="m-0 text-[#f08484]">
                        {message.text}
                      </p>
                    ),
                  )}
                  {asking && (
                    <p role="status" className="m-0 text-[#9a9a9a]">
                      Reading your data…
                    </p>
                  )}
                </div>
                {source.synthetic && messages.length > 0 && (
                  <p className="m-0 text-xs text-[#9a9a9a]">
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
                        className="min-h-11 min-w-0 flex-1 rounded-lg border border-[#454545] bg-[#080808] px-3.5 text-[#ededed]"
                        placeholder="Ask about your sleep, places or screen time"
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
                  <p className="m-0 text-xs text-[#9a9a9a]">
                    To answer, {brand.service} sends your question and the data it needs, including
                    daily values, dates and what others share with you, to {provider}
                    {provider === 'Anthropic' ? ', which makes the Claude AI models' : ''}.{' '}
                    <a className="underline" href="/privacy">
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
