// What a person agrees to once before their agent sends anything to a model provider
// (docs/cloud/agents.md, "The one-time permission"). Every surface shows these words, and the
// version is stored with the answer. Change the version when the meaning changes: everyone is then
// asked again. The words depend on whether Ask your data is offered (`ask`), so agreeing to insights
// alone never covers questions.

/** @param {boolean} ask whether Ask your data is offered */
export const permissionVersion = (ask) => (ask ? '2026-12-23' : '2026-12-24-insights');

/** @param {string|null} provider the company the data goes to; null for the stand-in on staging
 * @param {boolean} ask whether Ask your data is offered */
export function permissionText(provider, ask) {
  const company = provider ?? 'an AI company';
  return {
    title: ask ? 'Turn on insights and Ask your data?' : 'Turn on weekly insights?',
    body: [
      `To write your weekly insights${ask ? ' and answer your questions' : ''}, myself.md sends the data they need to ${company}, which runs the AI model. That can include daily values with their dates for sleep, activity, exercise, heart, places visited and screen time, and what other people share with you.`,
      `We don’t send your name, email address or account number.${ask ? ' Your question is sent as you type it, except that we replace the sharing names of people who share with you.' : ''}`,
      `Nothing is sent until you turn this on, and you can turn it off at any time. Then nothing more is sent for you. Insights you already have stay, and what was already sent can’t be called back.`,
      'This is about your own agent. If you share data with someone who has turned theirs on, it can send what you share with them.',
      `Insights${ask ? ' and answers' : ''} show patterns in your data. They are not medical advice.`,
    ],
    agree: 'Turn on',
    decline: 'Not now',
  };
}
