import { useEffect, useState } from 'react';
import { buttonClass, primaryClass } from './dialog.js';
import { PageHeader, Panel, ago, apps } from './ui.js';

/** @typedef {import('./source.js').CloudSource} CloudSource */
/** @typedef {import('./source.js').Viewer} Viewer */
/** @typedef {import('./synthetic-agents.js').AgentAnswer} AgentAnswer */
/** @typedef {import('./synthetic-agents.js').Assistant} Assistant */
/** @typedef {import('./source.js').InsightList} InsightList */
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

/** @param {{source:CloudSource,viewer:Viewer|null}} props */
export function AgentsPage({ source, viewer }) {
  const [messages, setMessages] = useState(/** @type {Message[]} */ ([]));
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [insights, setInsights] = useState(/** @type {InsightList|null} */ (null));
  const [assistants, setAssistants] = useState(
    /** @type {Assistant[]|null|undefined} */ (undefined),
  );
  const [copied, setCopied] = useState(false);
  // Who answers: "Anthropic", or null when fixed words answer and nothing is sent.
  const [provider, setProvider] = useState(/** @type {string|null} */ (null));
  const mcpUrl = `${location.origin}/mcp`;
  useEffect(() => {
    let active = true;
    source
      .insights({ limit: 20 })
      .then((result) => {
        if (active) setInsights(result);
        return undefined;
      })
      .catch(() => {
        if (active) setInsights({ insights: [], note: '' });
      });
    source
      .agentUse()
      .then((use) => {
        if (active) setProvider(use.provider ?? null);
        return undefined;
      })
      .catch(() => undefined);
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
  }, [source]);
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
  return (
    <>
      <PageHeader
        title="Agents and insights"
        description="Your agents read your own data from all three apps, plus what people have shared with you. Nothing else."
      />
      <div className="flex flex-wrap items-start gap-4">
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
            {messages.length === 0 && (
              <div className="flex flex-col gap-2.5">
                <p className="m-0 text-[#bcbcbc]">
                  Ask about your sleep, places or screen time. Answers say what they read, and point
                  out patterns, never diagnoses. Each question is answered on its own, so say which
                  days you mean.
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
              <button type="submit" className={primaryClass} disabled={!question.trim() || asking}>
                Send
              </button>
            </form>
            {provider && (
              <p className="m-0 text-xs text-[#9a9a9a]">
                To answer, myself.md sends your question and the data it needs, including daily
                values, dates and what others share with you, to {provider}
                {provider === 'Anthropic' ? ', which makes the Claude AI models' : ''}.{' '}
                <a className="underline" href="/privacy">
                  Privacy policy
                </a>
              </p>
            )}
          </div>
        </section>
        <div className="flex min-w-0 flex-[1_1_340px] flex-col gap-4">
          <Panel
            id="weekly"
            title="Weekly insights"
            action={<span className="text-xs text-[#9a9a9a]">Every Monday</span>}
          >
            {insights === null ? (
              <p role="status" className="m-0 text-[#aaaaaa]">
                Loading…
              </p>
            ) : insights.insights.length === 0 ? (
              <p className="m-0 text-[#bcbcbc]">
                No insights yet. They arrive every Monday, from your own data and what people share
                with you.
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
                {insights.note ? (
                  <p className="m-0 text-xs text-[#9a9a9a]">{insights.note}</p>
                ) : null}
                {provider === 'Anthropic' ? (
                  <p className="m-0 text-xs text-[#9a9a9a]">
                    Written with Claude by Anthropic, from your data and what others share with you.
                  </p>
                ) : null}
              </>
            )}
          </Panel>
          <Panel id="assistants" title="Your own assistants">
            <p className="m-0 text-[#bcbcbc]">
              Connect ChatGPT, Claude or Cursor with this address. They read the same things your
              agent can, including what others share with you, and can’t change your sharing.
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
                      <span className="text-xs text-[#9a9a9a]">
                        Last connected {ago(assistant.last_used, source.now)}
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="m-0 text-xs text-[#9a9a9a]">
                  Each assistant chooses the name shown here. Their reads of someone else’s data
                  show in that person’s “Who looked at my data”.
                </p>
              </>
            ) : (
              assistants && <p className="m-0 text-[#9a9a9a]">No assistants connected yet.</p>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
