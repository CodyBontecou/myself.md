/* Synthetic stand-in for the agents and insights backend, which hasn't started (see "Agents and
   insights" in docs/cloud/web-app.md for what it needs). Shapes are the page's proposal, not a
   contract yet. No real person's data. */

/** @typedef {import('./source.js').AppId} AppId */
/** A weekly insight, shown only while every record it cites is still readable by the viewer.
 * @typedef {{id:string,text:string,apps:AppId[],basis:string}} Insight */
/** What an answer read, by app: "sleep · 7 nights". @typedef {{app:AppId,label:string}} Citation */
/** @typedef {{paragraphs:string[],items:string[],citations:Citation[],caveat:string|null}} AgentAnswer */
/** An assistant connected over MCP (OAuth client). @typedef {{client_id:string,name:string,last_used:string|null}} Assistant */

/** @type {Insight[]} */
const insights = [
  {
    id: 'ins_late_phone_sleep',
    text: 'On nights after more than an hour of phone use past 11 pm, you slept 40 minutes less.',
    apps: ['health_md', 'screentime_md'],
    basis: 'Based on 9 of the last 30 nights · 18 records cited',
  },
  {
    id: 'ins_away_steps',
    text: 'Days with more than 3 hours away from home averaged 4,100 more steps.',
    apps: ['whereday', 'health_md'],
    basis: 'Based on 30 days · 60 records cited',
  },
  {
    id: 'ins_resting_hr',
    text: 'Your resting heart rate is 4 bpm lower than in October.',
    apps: ['health_md'],
    basis: 'Based on 60 days · 60 records cited',
  },
  {
    id: 'ins_riley_sunday',
    text: 'You and Riley both sleep less on Sunday nights.',
    apps: ['health_md'],
    basis: 'Uses Riley’s shared sleep · hidden if Riley stops sharing',
  },
];

/** @param {{now:number}} clock */
export function createSyntheticAgents({ now }) {
  return {
    /** @param {{limit:number}} input */
    insights: async ({ limit }) => structuredClone(insights.slice(0, limit)),
    /** Every question gets the canvas's answer: the preview shows the shape, not a real agent.
     * @param {{question:string}} input @returns {Promise<AgentAnswer>} */
    askAgent: async ({ question }) => {
      if (!question.trim()) throw new Error('Ask a question.');
      return {
        paragraphs: ['Three things stand out in Dec 8–14, compared with your previous four weeks:'],
        items: [
          'You slept 6 h 14 min a night on average, 51 minutes less than usual.',
          'Phone use after 11 pm was up to 1 h 25 min a night, mostly video apps.',
          'You were away from home 5 h 40 min a day, with two late trips past 10 pm.',
        ],
        citations: [
          { app: 'health_md', label: 'sleep · 7 nights' },
          { app: 'screentime_md', label: 'screen time · 7 days' },
          { app: 'whereday', label: 'visits · 23' },
        ],
        caveat:
          'I can point out patterns; I can’t tell you why medically. If tiredness lasts, talk to a doctor.',
      };
    },
    /** @returns {Promise<Assistant[]|null>} */
    assistants: async () => [
      {
        client_id: 'client_claude',
        name: 'Claude',
        last_used: new Date(now - 2 * 3600000).toISOString(),
      },
      { client_id: 'client_chatgpt', name: 'ChatGPT', last_used: '2026-12-18T20:10:00Z' },
    ],
  };
}
