// What a person agrees to once before their agent sends anything to a model provider
// (docs/cloud/agents.md, "The one-time permission"). Every surface shows these words, and the
// version is stored with the answer. Change the version when the meaning changes: everyone is then
// asked again. The words depend on whether Ask your data is offered (`ask`), so agreeing to insights
// alone never covers questions.

/** @param {boolean} ask whether Ask your data is offered */
export const permissionVersion = (ask) => (ask ? '2026-12-24' : '2026-12-24-insights-2');

/** @param {string|null} provider the company the data goes to; null for the stand-in on staging
 * @param {boolean} ask whether Ask your data is offered */
export function permissionText(provider, ask) {
  const company = provider ?? 'an AI company';
  return {
    title: ask ? 'Turn on insights and Ask your data?' : 'Turn on weekly insights?',
    body: [
      `To write your weekly insights${ask ? ' and answer your questions' : ''}, myself.md sends the data they need to ${company}, which runs the AI model. That can include daily values with their dates for sleep, activity, exercise, heart, places visited and screen time, and what people share with you if they have turned this on too.`,
      `We don’t send your name, email address or account number.${ask ? ' Your question is sent as you type it, except that we replace the sharing names of people who share with you.' : ''}`,
      `Nothing is sent until you turn this on, and you can turn it off at any time. Then nothing more of yours is sent. Insights already written stay, and what was already sent can’t be called back.`,
      `This also covers what you share. If someone you share data with has turned theirs on too, what you share with them can be sent to ${company} for them. While yours is off, it isn’t.`,
      `Insights${ask ? ' and answers' : ''} show patterns in your data. They are not medical advice.`,
    ],
    agree: 'Turn on',
    decline: 'Not now',
  };
}
