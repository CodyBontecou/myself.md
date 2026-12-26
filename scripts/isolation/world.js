// The isolation suite's people and its leak detector. Every piece of synthetic data a person
// uploads carries a canary naming its owner, kind and day. Every response anyone receives, from
// any route or MCP tool, is searched for canaries; one that `allow` hasn't permitted for that
// reader is a leak, whichever case was running. Synthetic data only.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

/** @typedef {import('./local.js').Target} Target */
/** @typedef {import('./local.js').ClientKind} ClientKind */
/** Which MCP connection an outside assistant uses. @typedef {'assistant'|'chatgpt'} Outside */
/** @typedef {'web'|'assistant'|'mcp'|'chatgpt'} Via */
/** @typedef {{status:number, text:string, value:any, headers:Headers}} Answer */
/** @typedef {{app:'health_md'|'whereday'|'screentime_md', id:string, credential:string}} Connection */

/** @param {Uint8Array|string} value */
const sha = (value) => createHash('sha256').update(value).digest('hex');
/** @param {Iterable<string>} values */
export const sortedSet = (values) =>
  // oxlint-disable-next-line no-array-sort -- a fresh copy; ES2022 types have no toSorted
  [...new Set(values)].sort();
const all = { type: 'all_available' };
/** @type {Record<Connection['app'], string>} */
const products = {
  health_md: 'com.codybontecou.obsidianhealth.unlock',
  whereday: 'com.bontecou.isome.lifetime',
  screentime_md: 'tech.isolated.screentime.lifetime',
};

/** The request was refused and returned no records. Which status it should carry is one case of its
 * own (refusals.js), so a wrong status can't hide whether access was denied.
 * @param {Answer} answer @param {string} [why] */
export function refused(answer, why = '') {
  assert.ok(
    answer.status >= 400,
    `${why || 'refused'}: ${answer.status} ${answer.text.slice(0, 200)}`,
  );
  assert.ok(!answer.value?.items?.length, `${why}: refused, yet records came back`);
}

/** @param {Target} target */
export function createWorld(target) {
  const run = randomBytes(4).toString('hex');
  /** What each reader may see now: reader → owner → canary tags. @type {Map<string, Map<string, ReadonlySet<string>>>} */
  const allowed = new Map();
  /** @type {Set<string>} */
  const leaks = new Set();
  const pattern = new RegExp(`iso${run}\\.([a-z]+)\\.([a-z_]+)\\.([0-9]{8})`, 'g');
  /** @type {Map<string, Person>} */
  const people = new Map();

  /** Search a response, including base64 chunks, for canaries. @param {string} text */
  function canaries(text) {
    const texts = [text];
    for (const match of text.matchAll(/"data"\s*:\s*"([A-Za-z0-9_-]+)"/g))
      texts.push(Buffer.from(String(match[1]), 'base64url').toString('utf8'));
    return texts.flatMap((part) =>
      [...part.matchAll(pattern)].map((match) => ({
        owner: String(match[1]),
        tag: String(match[2]),
        day: String(match[3]),
      })),
    );
  }
  /** @param {string} reader @param {string} where @param {string} text */
  function observe(reader, where, text) {
    for (const { owner, tag } of canaries(text))
      if (owner !== reader && !allowed.get(reader)?.get(owner)?.has(tag))
        leaks.add(`${reader} received ${owner}'s "${tag}" from ${where}`);
  }

  class Person {
    /** @param {string} name @param {string} country */
    constructor(name, country) {
      this.name = name;
      this.country = country;
      this.local = target.local;
      this.subject = `iso-${run}-${name}`;
      /** @type {Map<Outside, Promise<Client>>} */
      this.connections = new Map();
    }
    /** @param {string} tag @param {string} date */
    canary(tag, date) {
      return `iso${run}.${this.name}.${tag}.${date.replaceAll('-', '')}`;
    }
    /**
     * One request as this person, with the leak detector on the answer.
     * @param {string} path
     * `second`: on the Worker's second host (local only), signed in there.
     * @param {{method?:string, body?:unknown, as?:ClientKind, authorization?:string|null, raw?:Uint8Array<ArrayBuffer>, type?:string, second?:boolean}} [options]
     * @returns {Promise<Answer>}
     */
    async call(path, options = {}) {
      const second = options.second ? target.secondHost : null;
      assert.ok(!options.second || second, 'a second host is local only');
      const authorization =
        options.authorization === undefined
          ? `Bearer ${await target.token(this.subject, options.as ?? 'web', second ?? undefined)}`
          : options.authorization;
      const body =
        options.raw ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
      const method = options.method ?? (body === undefined ? 'GET' : 'POST');
      const response = await fetch(path.startsWith('http') ? path : `${target.origin}${path}`, {
        method,
        redirect: 'manual',
        headers: {
          ...target.headers(this.country),
          ...second?.headers,
          ...(authorization === null ? {} : { Authorization: authorization }),
          ...(body === undefined ? {} : { 'Content-Type': options.type ?? 'application/json' }),
        },
        ...(body === undefined ? {} : { body }),
      });
      const text = await response.text();
      // A sign-in the server doesn't accept would make every "gets nothing" case pass for nothing.
      if (options.authorization === undefined && response.status === 401)
        throw new Error(`${this.name}'s own sign-in was refused at ${method} ${path}: ${text}`);
      observe(this.name, `${second ? 'second host ' : ''}${method} ${path.split('?')[0]}`, text);
      let value = null;
      try {
        value = JSON.parse(text);
      } catch {
        // Not every refusal is JSON; cases assert on the status then.
      }
      return { status: response.status, text, value, headers: response.headers };
    }
    /** Call and require success. @param {string} path @param {Parameters<Person['call']>[1]} [options] */
    async ok(path, options) {
      const answer = await this.call(path, options);
      assert.ok(
        answer.status >= 200 && answer.status < 300,
        `${this.name} ${options?.method ?? ''} ${path}: ${answer.status} ${answer.text.slice(0, 300)}`,
      );
      return answer.value;
    }
    /** This person's outside assistant, connected. @param {Outside} on @returns {Promise<Client>} */
    outside(on) {
      const known = this.connections.get(on);
      if (known) return known;
      const made = this.assistant(on).catch((error) => {
        this.connections.delete(on);
        throw error;
      });
      this.connections.set(on, made);
      return made;
    }
    /** An MCP tool call through this person's outside assistant. @param {string} name @param {Record<string, unknown>} [input] @param {Outside} [on] @returns {Promise<any>} */
    async tool(name, input = {}, on = 'assistant') {
      const client = await this.outside(on);
      const result = await client.callTool({ name, arguments: input });
      observe(this.name, `MCP ${name} (${on})`, JSON.stringify(result));
      return result;
    }
    /** @param {Outside} on */
    async assistant(on) {
      // Before connecting: waiting out a sign-in limit would use up the MCP request's own timeout.
      await target.token(this.subject, on);
      const client = new Client({ name: 'isolation-suite', version: '1' });
      await client.connect(
        new StreamableHTTPClientTransport(
          new URL(`${target.origin}${on === 'chatgpt' ? '/mcp/chatgpt' : '/mcp'}`),
          {
            fetch: async (url, init) => {
              const headers = new Headers(init?.headers);
              const token = await target.token(this.subject, on);
              headers.set('Authorization', `Bearer ${token}`);
              return fetch(url, { ...init, headers });
            },
          },
        ),
      );
      return client;
    }
    /** Delete the account, its data and its sign-in. */
    async erase() {
      const open = [...this.connections.values()];
      this.connections.clear();
      for (const made of await Promise.allSettled(open))
        if (made.status === 'fulfilled') await made.value.close().catch(() => {});
      await this.ok('/api/cloud/account/delete', { body: { confirm: 'delete my account' } });
      target.forget(this.subject);
    }

    // ---------------------------------------------------------------- collecting

    /** The store's reference for this person's purchase; like a real one, it doesn't name them.
     * @param {string} app */
    purchase(app) {
      return sha(`${this.subject}-${app}`).slice(0, 24);
    }
    /** @param {Connection['app']} app @param {string} [device] @param {string} [profile] @returns {Promise<Answer>} */
    connectRaw(app, device = 'phone', profile = 'daily') {
      return this.call('/v1/connections', {
        as: app,
        body: {
          app,
          device: {
            id: `${this.subject}-${device}`,
            name: this.canary('device', '2026-01-01'),
            platform: 'apple',
          },
          profile: { id: profile, name: this.canary('profile', '2026-01-01'), schedule: 'Daily' },
          purchase: {
            store: 'test',
            product_id: products[app],
            reference: this.purchase(app),
            expires_at: null,
          },
        },
      });
    }
    /** @param {Connection['app']} app @param {string} [device] @param {string} [profile] @returns {Promise<Connection>} */
    async connect(app, device, profile) {
      const answer = await this.connectRaw(app, device, profile);
      assert.equal(answer.status, 201, `${this.name} connects ${app}: ${answer.text}`);
      return { app, id: answer.value.connection_id, credential: answer.value.upload_credential };
    }
    /** @param {{credential:string}} connection @param {{manifest:object, bytes:Uint8Array}} artifact */
    upload(connection, { manifest, bytes }) {
      const line = new TextEncoder().encode(`${JSON.stringify(manifest)}\n`);
      const raw = new Uint8Array(line.length + bytes.length);
      raw.set(line);
      raw.set(bytes, line.length);
      return this.call('/v1/ingest', {
        raw,
        type: 'application/x-healthmd-agent-data-ingest',
        authorization: `Bearer ${connection.credential}`,
      });
    }
    /** Upload and require acceptance. @param {Connection} connection @param {{manifest:object, bytes:Uint8Array}} file */
    async send(connection, file) {
      const answer = await this.upload(connection, file);
      assert.equal(answer.value?.outcome, 'accepted', `${this.name} upload: ${answer.text}`);
      return file;
    }

    // ---------------------------------------------------------------- reading

    /** The handle this person's pages use for `other`, or null if they don't know them. @param {Person} other */
    async handleOf(other) {
      const contacts = await this.ok('/api/cloud/contacts');
      return contacts.people.find((/** @type {any} */ p) => p.name === other.subject)?.id ?? null;
    }
    /** One page of one Agent Data query. @param {string|null} owner handle, null for self @param {Record<string, unknown>} operation @param {{cursor?:string|null, items?:number, bytes?:number, via?:Via}} [page] @returns {Promise<Answer>} */
    async query(owner, operation, page = {}) {
      const query = {
        schema: 'healthmd.agent_data_query',
        schema_version: 1,
        operation,
        page: {
          max_items: page.items ?? 1000,
          max_bytes: page.bytes ?? 1_048_576,
          cursor: page.cursor ?? null,
        },
      };
      if (page.via !== 'mcp' && page.via !== 'chatgpt')
        return this.call('/api/cloud/read', { as: page.via ?? 'web', body: { owner, query } });
      const result = await this.tool(
        'myselfmd_read_shared_data',
        { ...(owner === null ? {} : { person: owner }), query },
        page.via === 'chatgpt' ? 'chatgpt' : 'assistant',
      );
      const value = result.structuredContent;
      return {
        status: value?.status ?? (result.isError ? 500 : 200),
        value,
        text: JSON.stringify(value),
        headers: new Headers(),
      };
    }
    /** Every item of an operation, following cursors. @param {string|null} owner @param {Record<string, unknown>} operation @param {Via} [via] @param {number} [items] */
    async items(owner, operation, via = 'web', items = 1000) {
      /** @type {any[]} */
      const found = [];
      /** @type {string|null} */
      let cursor = null;
      do {
        // oxlint-disable-next-line no-await-in-loop -- each page needs the previous cursor
        const answer = await this.query(owner, operation, { cursor, via, items });
        assert.equal(answer.status, 200, `${this.name} reads: ${answer.text.slice(0, 300)}`);
        found.push(...answer.value.items);
        cursor = answer.value.next_cursor;
      } while (cursor !== null);
      return found;
    }
    /** What this person can see of `owner`, as `tag@date` canaries over both detail levels.
     * @param {string|null} owner @param {Via} [via] */
    async sees(owner, via = 'web') {
      const items = await Promise.all([
        this.items(owner, records('common'), via),
        this.items(owner, records('lossless'), via),
      ]);
      return sortedSet(canaries(JSON.stringify(items)).map(({ tag, day }) => `${tag}@${day}`));
    }

    /** Start an export and wait for its download links. @returns {Promise<any>} the completed job */
    async export() {
      const { job_id: id } = await this.ok('/api/cloud/export', { method: 'POST' });
      for (let tries = 0; tries < 60; tries += 1) {
        // oxlint-disable-next-line no-await-in-loop -- polling
        const job = await this.ok(`/api/cloud/jobs/${id}`);
        if (job.status === 'completed') return job;
        assert.equal(job.status, 'running', JSON.stringify(job));
        // oxlint-disable-next-line no-await-in-loop
        await new Promise((done) => setTimeout(done, 500));
      }
      throw new Error(`${this.name}'s export did not finish`);
    }
    /** Follow a download link without signing in, as anyone holding it could. @param {string} url
     * @returns {Promise<{status:number, text:string, files:Map<string, string>}>} the text of every file in the zip */
    async download(url) {
      const response = await fetch(url, { redirect: 'manual' });
      const bytes = Buffer.from(await response.arrayBuffer());
      /** @type {Map<string, string>} */
      const files = response.ok ? unzip(bytes) : new Map();
      const text = response.ok
        ? [...files].map(([name, content]) => `${name}\n${content}\n`).join('')
        : bytes.toString('utf8');
      observe(this.name, 'an export download', text);
      return { status: response.status, text, files };
    }

    // ---------------------------------------------------------------- sharing

    /** @param {Record<string, unknown>} choice @param {string} [query] */
    share(choice, query = '') {
      return this.call(`/api/cloud/shares${query}`, {
        method: 'PUT',
        body: { intent: intent(choice) },
      });
    }
    /** Share through an invite link that `other` accepts. @param {Person} other @param {Record<string, unknown>} choice */
    async invite(other, choice) {
      const made = await this.ok('/api/cloud/shares/invites', { body: { intent: intent(choice) } });
      const token = String(made.invite.link).split('#')[1];
      return {
        token,
        id: made.invite.invite_id,
        accepted: await other.call(`/api/cloud/invites/${token}/accept`, { body: {} }),
      };
    }
    /** Ask for a delete and wait until it is done; a large one goes on after its request (202).
     * @param {object} body @param {string} [path] @returns {Promise<any>} the completed job */
    async remove(body, path = '/api/cloud/delete') {
      return this.removed(await this.ok(path, { body }));
    }
    /** Wait until an accepted delete is done. @param {any} job @param {string} [jobs] where its
     * job is read @returns {Promise<any>} */
    async removed(job, jobs = '/api/cloud/jobs') {
      const begin = performance.now();
      let now = job;
      while (now.status !== 'completed') {
        assert.ok(['queued', 'running', 'retrying'].includes(now.status), JSON.stringify(now));
        assert.ok(performance.now() - begin < 180_000, `not deleted: ${JSON.stringify(now)}`);
        // oxlint-disable-next-line no-await-in-loop -- polling
        await new Promise((done) => setTimeout(done, 300));
        // oxlint-disable-next-line no-await-in-loop
        now = await this.ok(`${jobs}/${job.job_id}`);
      }
      return now;
    }
    async stopAll() {
      return this.ok('/api/cloud/shares/stop-all', { body: { confirm: 'stop' } });
    }
  }

  return {
    run,
    target,
    leaks,
    canaries,
    /** @param {string} name @param {string} [country] */
    person(name, country = 'US') {
      const person = new Person(name, country);
      people.set(name, person);
      target.enroll(person.subject, country);
      return person;
    },
    /** From now on `reader` may receive these canary tags of `owner` (none by default).
     * @param {Person} reader @param {Person} owner @param {readonly string[]} tags */
    allow(reader, owner, tags) {
      const owners = allowed.get(reader.name) ?? new Map();
      owners.set(owner.name, new Set(tags));
      allowed.set(reader.name, owners);
    },
    /** Delete every account this run made. @returns {Promise<string[]>} accounts that remain */
    async cleanUp() {
      const everyone = [...people.values()];
      const erased = await Promise.allSettled(everyone.map((person) => person.erase()));
      return erased.flatMap((result, index) =>
        result.status === 'rejected'
          ? [`${everyone[index]?.subject}: ${String(result.reason).slice(0, 300)}`]
          : [],
      );
    },
  };
}
/** @typedef {ReturnType<typeof createWorld>} World */
/** @typedef {ReturnType<World['person']>} Person */

/** Every file in a plain zip, by name. @param {Buffer} zip */
function unzip(zip) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  assert.ok(end >= 0, 'not a zip');
  let at = zip.readUInt32LE(end + 16);
  /** @type {Map<string, string>} */
  const files = new Map();
  for (let left = zip.readUInt16LE(end + 10); left > 0; left -= 1) {
    const size = zip.readUInt32LE(at + 20);
    const name = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + size);
    files.set(
      zip.toString('utf8', at + 46, at + 46 + name),
      (zip.readUInt16LE(at + 10) === 8 ? inflateRawSync(data) : data).toString('utf8'),
    );
    at += 46 + name + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return files;
}

/** @param {'common'|'lossless'} detail @param {Record<string, unknown>} [filter] */
export function records(detail, filter = {}) {
  return {
    type: 'records',
    metrics: all,
    sources: all,
    dates: all,
    times: all,
    detail_level: detail,
    ...filter,
  };
}
/** @param {Record<string, unknown>} choice */
function intent(choice) {
  return {
    audience: { type: 'invite' },
    what: { type: 'all' },
    sensitive: [],
    from: null,
    until: null,
    detail: 'summary',
    bulk_download: false,
    ...choice,
  };
}

// ---------------------------------------------------------------- synthetic artifacts

/** @param {string} kind @param {string} schema @param {number} version @param {string} date @param {object} content */
function artifact(kind, schema, version, date, content) {
  const bytes = new TextEncoder().encode(JSON.stringify(content));
  return {
    bytes,
    manifest: {
      schema: kind.startsWith('health') ? 'healthmd.agent_data_ingest' : 'myselfmd.app_data_ingest',
      schema_version: 1,
      artifact_kind: kind,
      platform: 'apple',
      artifact_schema: schema,
      artifact_schema_version: version,
      owner_date: date,
      physical_format: 'json',
      media_type: 'application/json',
      byte_count: bytes.length,
      sha256: sha(bytes),
      completeness: { type: 'complete' },
    },
  };
}
/** A Health.md day: plain, sensitive, unclassified and lossless records, each with its canary.
 * @param {Person} person @param {string} date @param {number} [steps] */
export function healthDay(person, date, steps = 4321) {
  /** @param {string} tag */
  const mark = (tag) => person.canary(tag, date);
  return artifact('health_data_daily', 'healthmd.health_data', 8, date, {
    schema: 'healthmd.health_data',
    schema_version: 8,
    date,
    raw_capture_status: 'complete',
    activity: { steps, note: mark('activity') },
    sleep: { total_hours: 7, note: mark('sleep') },
    heart: { note: mark('heart') },
    mindfulness: { minutes: 5, mood_note: mark('mental') },
    reproductiveHealth: { note: mark('cycle') },
    symptoms: { note: mark('symptoms') },
    medications: { note: mark('medications') },
    futureSection: { note: mark('unclassified') },
    healthkit_record_archive: {
      schema: 'healthmd.healthkit_records',
      schema_version: 2,
      capture_status: 'complete',
      records: [
        {
          selected_metric_ids: ['heart_rate_avg'],
          startDate: `${date}T09:00:00Z`,
          endDate: `${date}T09:01:00Z`,
          note: mark('heart_samples'),
        },
      ],
    },
  });
}
/** A night's sleep and a symptom, without canaries: insights read numbers, not notes.
 * @param {Person} person @param {string} date @param {number} seconds */
export function sleepDay(person, date, seconds) {
  return artifact('health_data_daily', 'healthmd.health_data', 8, date, {
    schema: 'healthmd.health_data',
    schema_version: 8,
    date,
    source: person.subject,
    sleep: { totalDuration: seconds },
    symptoms: { headache: new Date(`${date}T00:00:00Z`).getUTCDay() === 0 ? 5 : 0 },
  });
}
/** A day's sleep and steps, without canaries. Version 11 files a night under its morning.
 * @param {Person} person @param {string} date
 * @param {{sleep:Record<string, number>, steps:number}} numbers @param {number} [version] */
export function nightDay(person, date, { sleep, steps }, version = 8) {
  return artifact('health_data_daily', 'healthmd.health_data', version, date, {
    schema: 'healthmd.health_data',
    schema_version: version,
    date,
    source: person.subject,
    sleep,
    activity: { steps },
  });
}
/** A day with nothing sensitive or unclassified, so a bulk share may include the whole artifact.
 * @param {Person} person @param {string} date */
export function plainDay(person, date) {
  return artifact('health_data_daily', 'healthmd.health_data', 8, date, {
    schema: 'healthmd.health_data',
    schema_version: 8,
    date,
    raw_capture_status: 'complete',
    activity: { steps: 100, note: person.canary('plain', date) },
  });
}
/** @param {Person} person @param {string} date */
export function visitsDay(person, date) {
  return artifact('whereday_visits_daily', 'whereday.visits', 1, date, {
    schema: 'whereday.visits',
    schema_version: 1,
    date,
    timezone: 'Etc/UTC',
    places: [
      {
        id: 'p1',
        name: person.canary('place', date),
        kind: 'cafe',
        latitude: 0,
        longitude: 0,
        radius_meters: 150,
      },
    ],
    visits: [
      {
        id: 'v1',
        place_id: 'p1',
        note: person.canary('visit', date),
        arrivedAt: `${date}T09:00:00Z`,
        departedAt: `${date}T10:00:00Z`,
      },
    ],
  });
}
/** @param {Person} person @param {string} date */
export function pointsDay(person, date) {
  return artifact('whereday_points_daily', 'whereday.points', 1, date, {
    schema: 'whereday.points',
    schema_version: 1,
    date,
    timezone: 'Etc/UTC',
    points: [
      {
        timestamp: `${date}T09:00:00Z`,
        latitude: 0,
        longitude: 0,
        note: person.canary('gps', date),
      },
    ],
  });
}
/** @param {Person} person @param {string} date */
export function screenDay(person, date) {
  return artifact('screentime_device_day', 'screentime.md.device-day', 1, date, {
    format: 'screentime.md.device-day.v1',
    device: { id: 'fixture', name: 'Fixture phone', platform: 'ios', kind: 'phone' },
    date,
    timezone: 'Etc/UTC',
    updatedAt: `${date}T23:59:00Z`,
    partial: false,
    records: [
      {
        type: 'applications',
        source: 'fixture',
        start: `${date}T09:00:00Z`,
        end: `${date}T09:30:00Z`,
        native: { identifier: person.canary('screen', date) },
      },
    ],
  });
}
/** A phone's day with 20 minutes at 01:00 and 30 at 23:00, for late phone use.
 * @param {Person} person @param {string} date */
export function lateDay(person, date) {
  return artifact('screentime_device_day', 'screentime.md.device-day', 1, date, {
    format: 'screentime.md.device-day.v1',
    device: { id: 'fixture', name: 'Fixture phone', platform: 'ios', kind: 'phone' },
    date,
    timezone: 'Etc/UTC',
    updatedAt: `${date}T23:59:00Z`,
    partial: false,
    records: [
      { hour: '01', minutes: 20 },
      { hour: '23', minutes: 30 },
    ].map(({ hour, minutes }) => ({
      type: 'applications',
      source: 'fixture',
      start: `${date}T${hour}:00:00Z`,
      end: `${date}T${hour}:59:00Z`,
      native: { identifier: person.canary('late', date), durationMs: minutes * 60_000 },
    })),
  });
}
