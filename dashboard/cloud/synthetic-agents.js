/* Synthetic stand-in for the agents and insights backend, which hasn't started (see "Agents and
   insights" in docs/cloud/web-app.md for what it needs). Shapes are the page's proposal, not a
   contract yet. No real person's data. */
import { permissionText, permissionVersion } from '../../core/agent-permission.js';

/** @typedef {import('./source.js').AppId} AppId */
/** A weekly insight, shown only while every record it cites is still readable by the viewer
 * (GET /api/cloud/insights, docs/cloud/agents.md). `people` are the others whose shared data it uses.
 * @typedef {{id:string,created_at:string,text:string,apps:AppId[],basis:string,people:{id:string,name:string|null,initial:string|null}[]}} Insight */
/** @typedef {{insights:Insight[],note:string}} InsightList */
/** What an answer read, by app: "sleep · 7 nights". @typedef {{app:AppId,label:string}} Citation */
/** @typedef {{paragraphs:string[],items:string[],citations:Citation[],caveat:string|null}} AgentAnswer */
/** An assistant connected over MCP (OAuth client). `last_used` is when it last connected or renewed
 * its access, not each read. It names itself. @typedef {{client_id:string,name:string,last_used:string}} Assistant */
/** Questions asked of the in-app agent this UTC month. `questions_included` is a placeholder until
 * pricing is set, so pages don't show it as a limit. `provider` names who answers ("Anthropic"); null
 * means fixed words with nothing sent (staging's stand-in, and children).
 * `status` says whether it can be used (`needs_permission`, `not_in_region` for data stored in the EU).
 * @typedef {{month:string,questions_used:number,questions_included:number,status?:AgentStatus,provider?:string|null,ask_enabled?:boolean}} AgentUse */
/** @typedef {'ready'|'needs_permission'|'not_in_region'|'not_available'} AgentStatus */
/** The one-time permission to send data to the model provider (GET /api/cloud/agent/permission,
 * docs/cloud/agents.md). `text` is shown as written: its version is stored with the answer.
 * `ask_enabled` is false while Ask your data is postponed (owner, 2026-12-24); missing means false.
 * @typedef {{allowed:boolean,ask_enabled?:boolean,insights_enabled?:boolean,status:AgentStatus,provider:string|null,version:string,text:{title:string,body:string[],agree:string,decline:string},agreed_at:string|null,turned_off_at:string|null}} AgentPermission */
/** Turn it on with what was shown, or off. @typedef {{allow:true,provider:string|null,version:string}|{allow:false}} PermissionChoice */

/** @type {Omit<Insight,'created_at'>[]} */
const insights = [
  {
    id: 'ins_late_phone_sleep',
    text: 'On nights after more than an hour of phone use past 11 pm, you slept 40 minutes less.',
    apps: ['health_md', 'screentime_md'],
    basis: 'Based on 9 of the last 30 nights · 18 records cited',
    people: [],
  },
  {
    id: 'ins_away_steps',
    text: 'Days with more than 3 hours away from home averaged 4,100 more steps.',
    apps: ['whereday', 'health_md'],
    basis: 'Based on 30 days · 60 records cited',
    people: [],
  },
  {
    id: 'ins_resting_hr',
    text: 'Your resting heart rate is 4 bpm lower than in October.',
    apps: ['health_md'],
    basis: 'Based on 60 days · 60 records cited',
    people: [],
  },
  {
    id: 'ins_riley_sunday',
    text: 'You and Riley both sleep less on Sunday nights.',
    apps: ['health_md'],
    basis: 'Uses Riley’s shared sleep · hidden if Riley stops sharing',
    people: [{ id: 'p_riley', name: 'Riley', initial: 'R' }],
  },
];

/** `insightsOn` stands for the server's weekly-insights flag. @param {{now:number,insightsOn?:boolean}} clock */
export function createSyntheticAgents({ now, insightsOn = false }) {
  // Made on the most recent Monday, 06:00 UTC.
  const day = new Date(now);
  const monday = new Date(
    Date.UTC(
      day.getUTCFullYear(),
      day.getUTCMonth(),
      day.getUTCDate() - ((day.getUTCDay() + 6) % 7),
      6,
    ),
  ).toISOString();
  const provider = 'Anthropic';
  /** @type {Assistant[]} */
  const connected = [
    {
      client_id: 'client_claude',
      name: 'Claude',
      last_used: new Date(now - 2 * 3600000).toISOString(),
    },
    { client_id: 'client_chatgpt', name: 'ChatGPT', last_used: '2026-12-18T20:10:00Z' },
  ];
  // Ask your data is postponed (owner, 2026-12-24), as on the server.
  const ask = false;
  // Off until the person turns it on, as on the server.
  const given = {
    agreed: /** @type {number|null} */ (null),
    ended: /** @type {number|null} */ (null),
  };
  const allowed = () => given.agreed !== null && given.ended === null;
  /** @returns {AgentPermission} */
  const permission = () => ({
    allowed: allowed(),
    ask_enabled: ask,
    insights_enabled: insightsOn,
    // While the flag is off the server answers not_available, and refuses {allow:true}.
    status: !insightsOn && !ask ? 'not_available' : allowed() ? 'ready' : 'needs_permission',
    provider,
    version: permissionVersion(ask),
    text: permissionText(provider, ask),
    agreed_at: given.agreed === null ? null : new Date(given.agreed).toISOString(),
    turned_off_at: given.ended === null ? null : new Date(given.ended).toISOString(),
  });
  return {
    /** @param {{limit:number}} input @returns {Promise<InsightList>} */
    insights: async ({ limit }) => ({
      insights: insights
        .slice(0, limit)
        .map((insight) => Object.assign(structuredClone(insight), { created_at: monday })),
      note: 'Patterns in your data, not medical advice.',
    }),
    /** Every question gets the canvas's answer: the preview shows the shape, not a real agent.
     * @param {{question:string}} input @returns {Promise<AgentAnswer>} */
    askAgent: async ({ question }) => {
      if (!question.trim()) throw new Error('Ask a question.');
      if (!permission().ask_enabled)
        throw Object.assign(new Error('Ask your data isn’t available yet.'), { status: 403 });
      if (!allowed())
        throw Object.assign(
          new Error('Turn on Ask your data first. Nothing is sent until you do.'),
          {
            status: 403,
          },
        );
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
    assistants: async () => structuredClone(connected),
    /** Same answer for one that isn't connected (or was already disconnected) as for an unknown id.
     * @param {string} clientId @returns {Promise<Assistant[]>} */
    disconnectAssistant: async (clientId) => {
      const index = connected.findIndex((assistant) => assistant.client_id === clientId);
      if (index < 0) throw Object.assign(new Error('Not found.'), { status: 404 });
      connected.splice(index, 1);
      return structuredClone(connected);
    },
    /** @returns {Promise<AgentUse>} */
    agentUse: async () => ({
      month: new Date(now).toISOString().slice(0, 7),
      questions_used: 12,
      questions_included: 100,
      status: permission().status,
      ask_enabled: ask,
      provider,
    }),
    /** @returns {Promise<AgentPermission>} */
    agentPermission: async () => permission(),
    /** @param {PermissionChoice} choice @returns {Promise<AgentPermission>} */
    setAgentPermission: async (choice) => {
      if (!choice.allow) {
        if (given.agreed !== null) given.ended = Date.now();
        return permission();
      }
      if (!insightsOn && !ask)
        throw Object.assign(new Error('This isn’t available yet.'), { status: 403 });
      if (choice.provider !== provider || choice.version !== permissionVersion(ask))
        throw Object.assign(
          new Error('This text has changed. Read it again before you turn it on.'),
          { status: 409 },
        );
      given.agreed = Date.now();
      given.ended = null;
      return permission();
    },
  };
}
