import { hostFor, linkOrigin, withLinkOrigin } from '../server/hosts.js';
import { createWatchService } from '../server/watch-service.js';
import { createAnalytics } from './analytics.js';
import { createExportSchedules } from '../server/export-schedules.js';
import { createRemoteSupportCleanup } from '../server/support-remote.js';
import { deleteLegacySupport } from '../server/support-cleanup.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { accountDeletionNoticeFor } from '../core/account-deletion.js';
import { deleteIdentity, identityJwks, identityLogins } from './identity.js';
import { DurableObject } from 'cloudflare:workers';
import { handleAsNodeRequest } from 'cloudflare:node';
import { createServer } from 'node:http';
import { Buffer } from 'node:buffer';
import { createApplication } from '../server/application.js';
import { registerCloudAppTools } from './cloud/storage.js';
import { deleteCloudAccount } from './cloud/accounts.js';
import { registerCloudAgentPermissionTools } from './cloud/agent-permission.js';
import { registerCloudAssistantTools } from './cloud/assistants.js';
import { registerCloudInsightTools } from './cloud/insights-routes.js';
import { registerCloudSharingTools } from './cloud/sharing-mcp.js';
import { BillingStore } from '../server/billing-store.js';
import { CloudStore } from '../server/cloud-store.js';
import { HistoryStore } from '../server/history-store.js';
import { PairingStore } from '../server/pairing-store.js';
import { createBillingService } from '../server/billing-service.js';
import { createDataService } from '../server/data-service.js';
import { createCloudService } from '../server/cloud-service.js';
import { createDashboardService } from '../server/dashboard-service.js';
import { verifyStorePurchase } from '../server/store-purchases.js';
import { createCloudSubscriptions } from '../server/cloud-subscriptions.js';
import { createEmailSender } from '../server/email.js';
import { verifyMigrationPurchase } from '../server/migration-purchases.js';
import { PairingError } from '../server/errors.js';
import { proxyAuth } from '../server/auth-proxy.js';
import { objectDatabase } from './database.js';
import { objectStorage } from './storage.js';
import { readBytes } from './request.js';
import { qrPng } from './qrcode.js';
import { DurableMap } from './queues.js';
import { importRows, exportRows, batchSchema } from './import.js';
import { registerTicket, findTicket, digest } from './tickets.js';
import { peopleDatabase } from './identity-people.js';
/** A stored time in ms as ISO text, or null. @param {unknown} value */
const iso = (value) =>
  value === null || value === undefined || value === ''
    ? null
    : new Date(Number(value)).toISOString();

/** A hosted export that no longer exists. @param {unknown} error */
const isGone = (error) => error instanceof PairingError && error.status === 404;

/** One zip path segment from a phone-supplied value. @param {unknown} value */
const segment = (value) => {
  const encoded = encodeURIComponent(String(value));
  return encoded === '' || encoded === '.' || encoded === '..' ? `_${encoded}` : encoded;
};

/** @augments {DurableObject<Env>} */
export class Account extends DurableObject {
  /** @param {DurableObjectState} ctx @param {Env} env */
  constructor(ctx, env) {
    super(ctx, env);
    /** @type {Promise<import('../core/account-deletion.js').DeletionStatus>|null} */
    this.deleting = null;
    /** @type {Set<object>} */
    this.activeRequests = new Set();
    /** @type {AsyncLocalStorage<object>} */
    this.requestContext = new AsyncLocalStorage();
    /** @type {Set<()=>void>} */
    this.drainers = new Set();
    this.db = objectDatabase(this.ctx.storage);
    this.exportSchedules = createExportSchedules(
      this.db,
      (subject, device) => {
        if (!this.pairing.devices(subject).some((d) => d.id === device))
          throw new PairingError(404, 'Connected phone not found.');
      },
      async () => {
        const alarm = await this.ctx.storage.getAlarm();
        if (!alarm || alarm > Date.now() + 60000)
          await this.ctx.storage.setAlarm(Date.now() + 60000);
      },
    );
    this.billing = new BillingStore(this.db);
    this.pairing = new PairingStore(this.db);
    this.cloud = new CloudStore(
      this.db,
      Buffer.from(this.env.CLOUD_ENCRYPTION_KEY, 'hex'),
      objectStorage(this.env.EXPORTS),
      (subject) => this.billing.cloudEntitlement(subject),
    );
    this.remoteSupport = createRemoteSupportCleanup(
      {
        SUPPORT_ISOBOT_ORIGIN: this.env.SUPPORT_ISOBOT_ORIGIN,
        SUPPORT_ISOBOT_TOKEN: this.env.SUPPORT_ISOBOT_TOKEN,
        PUBLIC_URL: this.env.PUBLIC_URL,
      },
      fetch,
      async (subject) => {
        const id = subject.slice(subject.indexOf('|') + 1);
        const owner = await peopleDatabase(this.env)
          .prepare('SELECT id FROM "account" WHERE "userId"=? AND "providerId"=? AND "accountId"=?')
          .bind(id, 'github', '20440899')
          .first();
        if (owner) return 'owner';
        return 'guest';
      },
    );
    this.history = new HistoryStore(this.db, this.cloud);
    // Native responses remain memory-only. Restarted requests release their allowance and report interruption.
    this.db.prepare("DELETE FROM billing_uses WHERE state='reserved' AND scope='agent'").run();
    const billingService = createBillingService({
      billing: this.billing,
      verifyStorePurchase,
      unlock: async (subject, purchase) => {
        const result = await this.env.PURCHASES.getByName(
          digest(`${purchase.store}|${purchase.id}`),
        ).unlock(subject, purchase);
        if (!result.ok) throw new PairingError(result.status, result.error);
        this.billing.unlock(subject, purchase);
      },
    });
    this.cloudSubscriptions = createCloudSubscriptions({
      billing: this.billing,
      cloud: this.cloud,
      history: this.history,
      refreshEntitlement: billingService.refreshEntitlement,
      owners: {
        bind: async (key, subject) => {
          const result = await this.env.PURCHASES.getByName(digest(key)).bindOwner(key, subject);
          if (!result.ok) throw new PairingError(result.status, result.error);
          this.billing.bindOwner(key, subject);
        },
        owner: (key) => this.env.PURCHASES.getByName(digest(key)).owner(key),
      },
      pushTokens: this.exportSchedules.pushTokens,
      accountEmail: async (subject) => {
        const id = subject.slice(subject.indexOf('|') + 1);
        const row = await peopleDatabase(this.env)
          .prepare('SELECT email FROM "user" WHERE id=?')
          .bind(id)
          .first();
        return typeof row?.email === 'string' ? row.email : null;
      },
      mailer: createEmailSender(this.env),
      arm: (at) => this.arm(at),
    });
    billingService.configureCloud({
      run: this.cloudSubscriptions.run,
      revoked: this.cloudSubscriptions.lifetimeRevoked,
      changed: this.cloudSubscriptions.reconcile,
    });
    const jobs = new DurableMap(
      this.db,
      this.cloud,
      'jobs',
      (/** @type {import('../server/data-service.js').Job} */ job) => ({
        ...job,
        state: /** @type {const} */ ('failed'),
        error:
          'The service restarted. Native response records are no longer available. Submit a new request.',
      }),
      (/** @type {import('../server/data-service.js').Job} */ job) => {
        const metadata = { ...job };
        delete metadata.result;
        return metadata;
      },
    );
    const proposals = new DurableMap(
      this.db,
      this.cloud,
      'proposals',
      (/** @type {import('../server/data-service.js').Proposal} */ proposal) => proposal,
      (/** @type {import('../server/data-service.js').Proposal} */ proposal) => proposal,
    );
    const captures = new DurableMap(
      this.db,
      this.cloud,
      'location-captures',
      (/** @type {import('../server/location-capture.js').LocationCapture} */ request) =>
        request.status === 'running'
          ? {
              ...request,
              status: /** @type {const} */ ('failed'),
              error: /** @type {const} */ ('interrupted'),
            }
          : request,
      (/** @type {import('../server/location-capture.js').LocationCapture} */ request) => request,
    );
    const whoopRequests = new DurableMap(
      this.db,
      this.cloud,
      'whoop-requests',
      (/** @type {import('../server/whoop-requests.js').WhoopRequest} */ request) =>
        request.status === 'running'
          ? { ...request, status: /** @type {const} */ ('failed') }
          : request,
      (/** @type {import('../server/whoop-requests.js').WhoopRequest} */ request) => request,
    );
    const phoneExports = new DurableMap(
      this.db,
      this.cloud,
      'phone-exports',
      (/** @type {import('../server/phone-export.js').PhoneExport} */ request) =>
        request.status === 'running'
          ? {
              ...request,
              status: /** @type {const} */ ('failed'),
              error: /** @type {const} */ ('interrupted'),
            }
          : request,
      (/** @type {import('../server/phone-export.js').PhoneExport} */ request) => request,
    );
    this.data = createDataService({
      phoneExports,
      whoopRequests,
      cloud: this.cloud,
      jobs,
      proposals,
      captures,
      billing: this.billing,
      history: this.history,
      refreshEntitlement: billingService.refreshEntitlement,
      devices: this.pairing.devices.bind(this.pairing),
    });
    const cloudService = createCloudService({
      cloud: this.cloud,
      billing: this.billing,
      history: this.history,
      refreshEntitlement: billingService.refreshEntitlement,
      cloudSubscriptions: this.cloudSubscriptions,
    });
    const dashboard = createDashboardService({
      cloud: this.cloud,
      history: this.history,
      devices: this.pairing.devices.bind(this.pairing),
      cancelAgent: this.data.cancelAgent,
      revokeQueries: this.data.revokeQueries,
      refreshEntitlement: billingService.refreshEntitlement,
      cloudSubscriptions: this.cloudSubscriptions,
    });
    const watchService = createWatchService({
      source: this.db,
      cloud: this.cloud,
      billing: this.billing,
      history: this.history,
      devices: this.pairing.devices.bind(this.pairing),
      refreshEntitlement: billingService.refreshEntitlement,
      registerTicket: (token, subject, expires) =>
        registerTicket(this.env, token, subject, null, expires),
    });
    this.listener = createApplication(
      {
        WHOOP_CLIENT_ID: this.env.WHOOP_CLIENT_ID,
        WHOOP_CLIENT_SECRET: this.env.WHOOP_CLIENT_SECRET,
        PUBLIC_URL: this.env.PUBLIC_URL,
        REVIEWER_LOGIN_ENABLED: this.env.REVIEWER_LOGIN_ENABLED,
        PUBLIC_URL_ALIASES: this.env.PUBLIC_URL_ALIASES,
        HOSTS: this.env.HOSTS,
        OAUTH_ISSUER: this.env.OAUTH_ISSUER,
        ACCOUNT_NAMESPACE: this.env.ACCOUNT_NAMESPACE,
        IOS_APP_ID: this.env.IOS_APP_ID,
        ALLOW_HTTP_DEV: this.env.ALLOW_HTTP_DEV,
      },
      {
        analytics: createAnalytics(this.env),
        analyticsMilestone: createAnalytics(this.env).milestone,
        accountApi: (subject, action) =>
          action === 'status'
            ? Promise.resolve(this.deletionStatus(subject))
            : this.deleteAccount(subject),
        accountLoginsApi: (subject) => identityLogins(this.linkEnv(), subject),
        exportSchedules: this.exportSchedules,
        cloudSubscriptions: this.cloudSubscriptions,
        qrPng,
        ...watchService,
        ...billingService,
        ...this.data,
        ...cloudService,
        ...dashboard,
        billing: this.billing,
        cloud: this.cloud,
        history: this.history,
        createPairing: this.pairing.createPairing.bind(this.pairing),
        claim: this.pairing.claim.bind(this.pairing),
        devices: this.pairing.devices.bind(this.pairing),
        disconnect: this.pairing.disconnect.bind(this.pairing),
        pending: this.pairing.pending.bind(this.pairing),
        ticketStatus: this.pairing.ticketStatus.bind(this.pairing),
        status: this.pairing.status.bind(this.pairing),
        ownCloudDevice: (subject, id) => {
          if (!this.pairing.devices(subject).some((d) => d.id === id))
            throw new PairingError(404, 'Connected phone not found.');
        },
        registerTicket: (ticket, subject, expires) =>
          registerTicket(this.env, ticket, subject, null, expires),
        claimMigration: async (subject, ticket) => {
          const route = await findTicket(this.env, ticket);
          if (typeof route?.purchase !== 'string')
            throw new PairingError(410, 'This claim expired. Start again in your original app.');
          const grant = await this.env.PURCHASES.getByName(route.purchase).claim(subject, ticket);
          if (!grant.ok) throw new PairingError(grant.status, grant.error);
          this.billing.grant(subject, grant.source, grant.reference);
          return this.billing.snapshot(subject);
        },
        createMigrationClaim: async () => {
          throw new PairingError(404, 'Not found.');
        },
        verifyMigrationPurchase,
        proxyAuth,
        dashboardAsset: () => false,
        registerCloudAppTools: (mcp, subject, client) => {
          const linked = this.linkEnv();
          registerCloudAppTools(linked, mcp, subject, client);
          registerCloudSharingTools(linked, mcp, subject, client);
          registerCloudInsightTools(linked, mcp, subject, client);
          registerCloudAssistantTools(linked, mcp, subject, client);
          registerCloudAgentPermissionTools(linked, mcp, subject, client);
        },
      },
      this.env.IDENTITY_ENABLED === '1' ? { jwksFetch: () => identityJwks(this.env) } : {},
    );
  }
  /** Keep the earliest scheduled subscription, cleanup or export-schedule work.
   * @param {number} at */
  async arm(at) {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > at) await this.ctx.storage.setAlarm(at);
  }
  /** Store callbacks use the same admission/drain boundary as HTTP account requests.
   * @param {string} subject @param {Exclude<import('../server/store-subscriptions.js').StoreEvent,{kind:'ignored'}>} event */
  async storeNotification(subject, event) {
    if (this.ctx.storage.kv.get('deletion')) return;
    const active = {};
    this.activeRequests.add(active);
    try {
      await this.ensureAccount(subject);
      await this.cloudSubscriptions.notification(subject, event);
    } finally {
      this.releaseRequest(active);
    }
  }
  /** @param {string} subject */
  async ensureAccount(subject) {
    const previous = this.ctx.storage.kv.get('subject');
    if (previous && previous !== subject) throw new Error('Account partition mismatch.');
    if (!previous && !this.ctx.storage.kv.get('deletion')) {
      await this.env.DIRECTORY.prepare('INSERT OR IGNORE INTO accounts VALUES(?,?)')
        .bind(subject, Date.now())
        .run();
      this.ctx.storage.kv.put('subject', subject);
    }
  }
  /** @param {string} subject @returns {import('../core/account-deletion.js').DeletionStatus} */
  deletionStatus(subject) {
    const state = /** @type {import('../core/account-deletion.js').DeletionState|undefined} */ (
      this.ctx.storage.kv.get('deletion')
    );
    return {
      state: state ?? (this.env.IDENTITY_ENABLED === '1' ? 'active' : 'unavailable'),
      subject,
      ...(typeof this.ctx.storage.kv.get('deletionReceipt') === 'string'
        ? {
            statusUrl: `${linkOrigin(this.linkEnv())}/delete-account?receipt=${this.ctx.storage.kv.get('deletionReceipt')}`,
          }
        : {}),
      notice: accountDeletionNoticeFor(hostFor(this.env, linkOrigin(this.linkEnv())).brand),
      error:
        state === 'failed'
          ? String(
              this.ctx.storage.kv.get('deletionError') ??
                'Deletion is incomplete. Access is revoked; retry deletion or wait for automatic retry.',
            )
          : null,
    };
  }
  /** @param {string} subject */
  async deleteAccount(subject) {
    const initiatingRequest = this.requestContext.getStore();
    if (initiatingRequest) this.releaseRequest(initiatingRequest);
    if (this.deleting) return this.deleting;
    if (this.deletionStatus(subject).state === 'completed') return this.deletionStatus(subject);
    if (this.env.IDENTITY_ENABLED !== '1')
      throw new PairingError(503, 'Account deletion requires the hosted identity service.');
    this.ctx.storage.kv.put('deletion', 'running');
    this.deleting = this.ctx.storage
      .setAlarm(Date.now() + 60000)
      .then(async () => {
        // Previously admitted uploads/purchase verification must settle before their records are erased.
        if (this.activeRequests.size)
          await new Promise((resolve) => this.drainers.add(() => resolve(undefined)));
        return this.purgeAccount(subject);
      })
      .finally(() => {
        this.deleting = null;
      });
    return this.deleting;
  }
  /** @param {string} subject */
  async purgeAccount(subject) {
    try {
      this.exportSchedules.remove(subject);
      this.data.cancelAccount(subject);
      // Revoke every phone and upload grant before any asynchronous deletion work.
      for (const device of this.pairing.devices(subject)) {
        this.data.cancelPhone(String(device.id), subject);
        this.pairing.disconnect(String(device.id), subject);
      }
      this.db.prepare('DELETE FROM watches WHERE subject=?').run(subject);
      this.db.prepare('DELETE FROM upload_keys WHERE subject=?').run(subject);
      this.db.prepare('DELETE FROM pairings WHERE subject=?').run(subject);
      await this.env.DIRECTORY.prepare('DELETE FROM tickets WHERE subject=?').bind(subject).run();
      // Its emails' brand (sign-in-hosts.js). A database without the table yet has no row to delete.
      await this.env.DIRECTORY.prepare('DELETE FROM sign_in_hosts WHERE subject=?')
        .bind(subject)
        .run()
        .catch((/** @type {unknown} */ error) => {
          if (!/no such table/.test(String(error))) throw error;
        });
      let receipt = this.ctx.storage.kv.get('deletionReceipt');
      if (typeof receipt !== 'string') {
        receipt = randomBytes(32).toString('base64url');
        this.ctx.storage.kv.put('deletionReceipt', receipt);
      }
      const receiptExpires = Date.now() + 7 * 86400000;
      this.ctx.storage.kv.put('deletionReceiptExpires', receiptExpires);
      await registerTicket(this.env, String(receipt), subject, null, receiptExpires);
      await createAnalytics(this.env).erase(subject);
      // Cloud data (keys, store, R2) before the login that could reach it.
      await deleteCloudAccount(this.env, subject, Date.now());
      await deleteIdentity(this.env, subject);
      const purchases = this.db
        .prepare('SELECT store,id FROM billing_purchases WHERE subject=?')
        .all(subject);
      const grants = this.db
        .prepare('SELECT source,reference FROM billing_grants WHERE subject=?')
        .all(subject);
      await [
        ...purchases.map((row) => `${row.store}|${row.id}`),
        ...grants.map((row) => `${row.source}|${row.reference}`),
        ...this.db
          .prepare('SELECT key FROM cloud_owners WHERE subject=?')
          .all(subject)
          .map((row) => String(row.key)),
      ].reduce(async (previous, key) => {
        await previous;
        await this.env.PURCHASES.getByName(digest(key)).forgetAccount(subject);
      }, Promise.resolve());
      await deleteLegacySupport(this.db, subject, {
        SUPPORT_DISCORD_BOT_TOKEN: this.env.SUPPORT_DISCORD_BOT_TOKEN,
        SUPPORT_DISCORD_CHANNEL_ID: this.env.SUPPORT_DISCORD_CHANNEL_ID,
      });
      await this.remoteSupport.deleteRemoteSupport(subject);
      this.db.prepare('DELETE FROM exports WHERE subject=?').run(subject);
      // Pending PUT candidates keep their one-hour uncertainty window. Completion waits for them.
      await this.cloud.sweepObjects();
      if (this.db.prepare('SELECT 1 FROM object_garbage LIMIT 1').get()) {
        await this.ctx.storage.setAlarm(Date.now() + 60000);
        return this.deletionStatus(subject);
      }
      for (const table of [
        'cloud_access',
        'cloud_writes',
        'profile_sync',
        'screen_time_experiments',
        'screen_time_reflections',
        'strands_experiments',
        'agents',
        'activity',
        'billing_uses',
        'billing_purchases',
        'billing_grants',
        'billing_claims',
        'cloud_owners',
        'cloud_subscriptions',
        'cloud_lapses',
        'cloud_notices',
        'cloud_revocations',
        'phone_queue',
      ])
        this.db.prepare(`DELETE FROM ${table} WHERE subject=?`).run(subject);
      await this.env.DIRECTORY.prepare('DELETE FROM accounts WHERE subject=?').bind(subject).run();
      this.ctx.storage.kv.put('deletion', 'completed');
      this.ctx.storage.kv.delete('deletionError');
      this.ctx.storage.kv.delete('subject');
      await this.ctx.storage.setAlarm(Number(this.ctx.storage.kv.get('deletionReceiptExpires')));
      return this.deletionStatus(subject);
    } catch (error) {
      this.ctx.storage.kv.put(
        'deletionError',
        error instanceof PairingError
          ? error.message
          : 'Deletion could not complete. Access is revoked; cleanup will retry automatically.',
      );
      this.ctx.storage.kv.put('deletion', 'failed');
      await this.ctx.storage.setAlarm(Date.now() + 60000);
      return this.deletionStatus(subject);
    }
  }
  /** A receipt exposes only cleanup state, never account identifiers or data.
   * @param {string} receipt */
  deletionReceipt(receipt) {
    if (receipt !== this.ctx.storage.kv.get('deletionReceipt')) return null;
    const current = this.deletionStatus('');
    return { state: current.state, error: current.error };
  }
  /** The environment with links on the host of the request being served (the first host when
   * there is none, such as an alarm). */
  linkEnv() {
    const store = /** @type {{origin?:unknown}|undefined} */ (this.requestContext.getStore());
    return withLinkOrigin(
      this.env,
      typeof store?.origin === 'string' ? store.origin : this.env.PUBLIC_URL,
    );
  }
  /** @param {Request} request */
  async fetch(request) {
    const ownerDelete =
      new URL(request.url).pathname === '/api/account' && request.method === 'DELETE';
    // The host this request came to, for the links it answers with (server/hosts.js).
    const active = { origin: hostFor(this.env, request).origin };
    if (!ownerDelete) this.activeRequests.add(active);
    try {
      return await this.requestContext.run(active, () => this.serve(request));
    } finally {
      this.releaseRequest(active);
    }
  }
  /** @param {object} active */
  releaseRequest(active) {
    this.activeRequests.delete(active);
    if (!this.activeRequests.size) {
      for (const done of this.drainers) done();
      this.drainers.clear();
    }
  }

  /** @param {Request} request */
  async serve(request) {
    const path = new URL(request.url).pathname;
    if (this.ctx.storage.kv.get('deletion') && !['/api/account', '/mcp'].includes(path))
      return Response.json(
        { error: 'This account is being deleted or has been deleted.' },
        { status: 410 },
      );
    this.data.cleanup();
    if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + 300000);
    const bytes = await readBytes(request, 16 * 1024 * 1024);
    const buffered = new Request(request.url, {
      method: request.method,
      headers: request.headers,
      ...(bytes.length ? { body: bytes } : {}),
    });
    const server = createServer(this.listener);
    try {
      server.listen(0);
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('Worker HTTP adapter unavailable.');
      return await handleAsNodeRequest(address.port, buffered);
    } finally {
      server.close();
    }
  }
  /** @param {import('./import.js').ImportBatch} value */
  importBatch(value) {
    const batch = batchSchema.parse(value);
    importRows(this.db, batch, [
      'pairings',
      'devices',
      'exports',
      'cloud_access',
      'cloud_writes',
      'profile_sync',
      'screen_time_experiments',
      'screen_time_reflections',
      'strands_experiments',
      'agents',
      'upload_keys',
      'activity',
      'billing_uses',
      'billing_purchases',
      'billing_grants',
      'cloud_owners',
      'cloud_subscriptions',
      'cloud_lapses',
      'cloud_notices',
      'cloud_revocations',
    ]);
    this.billing.db
      .prepare("DELETE FROM billing_uses WHERE state='reserved' AND scope='agent'")
      .run();
    for (const row of this.db
      .prepare('SELECT id FROM activity WHERE subject=?')
      .all(batch.subject)) {
      const event = this.history.get(batch.subject, String(row.id))?.event;
      if (event?.kind === 'access' && ['running', 'ready'].includes(event.status))
        this.history.update(batch.subject, String(row.id), {
          status: 'interrupted',
          error: 'The service migrated before this access finished.',
        });
    }
    for (const row of this.cloud.list(batch.subject))
      this.cloud.metadata(this.cloud.row(batch.subject, row.id));
  }
  /** Operator-only legacy grant; the edge requires a private secret in migration mode.
   * @param {string} subject @param {string} source @param {string} reference */
  grantLifetime(subject, source, reference) {
    this.billing.grant(subject, source, reference);
  }
  /** Verify live R2 bindings and encryption without returning record contents.
   * @param {string} subject */
  async verifyStorage(subject) {
    const files = this.cloud.list(subject);
    let bytes = 0;
    await files.reduce(async (previous, file) => {
      await previous;
      const row = this.cloud.row(subject, file.id);
      const plain = await this.cloud.bytes(row);
      if (row.content_hash && this.cloud.digest(plain) !== row.content_hash)
        throw new Error('Encrypted export integrity check failed.');
      this.cloud.metadata(row);
      bytes += plain.length;
    }, Promise.resolve());
    return { exports: files.length, bytes };
  }
  /**
   * "Download all my data" (docs/cloud/data-inventory.md, the person's account before Cloud):
   * account files of this subject, and the list of hosted exports the zip copies under legacy/.
   * No secrets: no pairing or upload key hashes, watch token hashes, store receipts, claim
   * tickets or purchase-owner keys.
   * @param {string} subject
   */
  personalExport(subject) {
    if (this.ctx.storage.kv.get('deletion')) return null;
    /** @param {string} query */
    const rows = (query) => this.db.prepare(query).all(subject);
    const phones = this.pairing.devices(subject);
    const watches = rows('SELECT id, value FROM watches WHERE subject=?').map((row) => {
      /** @type {import('../core/watch.js').WatchDevice} */
      const watch = JSON.parse(
        this.cloud
          .open(/** @type {Uint8Array} */ (row.value), `${subject}|${row.id}|watch`)
          .toString(),
      );
      return {
        id: watch.id,
        name: watch.name,
        parent_device_id: watch.parentDeviceId,
        expires_at: iso(watch.expiresAt),
        last_seen_at: iso(watch.lastSeenAt),
        revoked: watch.revoked,
        profile: watch.profile,
      };
    });
    /** @type {unknown[]} */
    const events = [];
    for (let offset = 0; ; offset += 50) {
      const page = this.history.list(subject, null, offset);
      events.push(...page.events);
      if (!page.hasMore) break;
    }
    const exports = this.cloud.list(subject).map((file) => ({
      id: file.id,
      device_id: file.deviceId,
      profile_id: file.profileId,
      profile_name: file.profileName,
      day: file.day,
      format: file.format,
      schema: file.schema,
      bytes: file.bytes,
      created_at: iso(file.created),
      // Every segment comes from the phone: encoded, never "." or "..", and the export id keeps
      // several exports of one day (writeMode new_file) apart.
      path: `legacy/exports/${segment(file.deviceId)}/${segment(file.profileId)}/${segment(
        `${file.day}-${file.id}.${file.format}`,
      )}`,
    }));
    return {
      files: {
        'devices.json': {
          phones: phones.map((phone) => ({
            id: phone.id,
            name: phone.name,
            created_at: iso(phone.created),
            export_profiles: this.cloud.profileSync.get(subject, String(phone.id)),
          })),
          watches,
          export_schedules: this.exportSchedules.list(subject),
          export_schedule_requests: this.exportSchedules.requests(subject),
        },
        'history.json': {
          events,
          kept_days: 90,
          phone_requests: rows(
            'SELECT device, profile, request, id, result FROM cloud_writes WHERE subject=?',
          ).map((row) => ({
            device_id: row.device,
            profile_id: row.profile,
            request_id: row.request,
            export_id: row.id,
            result: row.result === null ? null : JSON.parse(String(row.result)),
          })),
        },
        'authorized-apps-before-cloud.json': {
          assistants: this.cloud.agents(subject).map((agent) => ({
            client: agent.client,
            blocked: agent.blocked,
            last_seen_at: iso(agent.lastSeen),
          })),
          data_grants: rows(
            'SELECT device, profile, shared, selection, agent_permissions FROM cloud_access WHERE subject=?',
          ).map((row) => ({
            device_id: row.device,
            profile_id: row.profile,
            shared: Boolean(row.shared),
            selection: JSON.parse(String(row.selection ?? 'null')),
            agent_permissions:
              row.agent_permissions === null ? null : JSON.parse(String(row.agent_permissions)),
          })),
        },
        'experiments.json': {
          screen_time_experiments: this.cloud.experiments.list(subject),
          screen_time_reflections: this.cloud.reflections.list(subject),
          strands_experiments: this.cloud.strandsExperiments.list(subject),
        },
        'purchases-before-cloud.json': {
          purchases: rows('SELECT store, id, verified FROM billing_purchases WHERE subject=?').map(
            (row) => ({ store: row.store, id: row.id, verified_at: iso(row.verified) }),
          ),
          grants: rows('SELECT source, reference, created FROM billing_grants WHERE subject=?').map(
            (row) => ({
              source: row.source,
              reference: row.reference,
              created_at: iso(row.created),
            }),
          ),
          uses: rows('SELECT id, state, scope FROM billing_uses WHERE subject=?'),
          storage_subscriptions: rows(
            `SELECT store, id, product, plan, period, status, expires, auto_renew, verified
             FROM cloud_subscriptions WHERE subject=?`,
          ).map((row) => ({
            store: row.store,
            id: row.id,
            product: row.product,
            plan: row.plan,
            period: row.period,
            status: row.status,
            expires_at: iso(row.expires),
            auto_renew: Boolean(row.auto_renew),
            verified_at: iso(row.verified),
          })),
          storage_lapses: rows('SELECT started, delete_at FROM cloud_lapses WHERE subject=?').map(
            (row) => ({ started_at: iso(row.started), delete_at: iso(row.delete_at) }),
          ),
          notices: rows(
            'SELECT kind, channel, push, email, failed, created FROM cloud_notices WHERE subject=?',
          ).map((row) => ({
            kind: row.kind,
            channel: row.channel,
            push: Boolean(row.push),
            email: Boolean(row.email),
            failed: Boolean(row.failed),
            created_at: iso(row.created),
          })),
          refunds: rows('SELECT created, bytes, plan FROM cloud_revocations WHERE subject=?').map(
            (row) => ({ created_at: iso(row.created), bytes: row.bytes, plan: row.plan }),
          ),
        },
      },
      exports,
    };
  }
  /** One hosted export file's bytes, decrypted and checked, for the zip's legacy/ folder.
   * @param {string} subject @param {string} id */
  async personalExportFile(subject, id) {
    if (this.ctx.storage.kv.get('deletion')) return { status: 'gone' };
    /** @type {import('../server/cloud-store.js').Row} */
    let row;
    try {
      row = this.cloud.row(subject, id);
    } catch (error) {
      // Deleted or replaced since the export started (a replace-mode upload of the same day).
      if (isGone(error)) return { status: 'gone' };
      throw error;
    }
    // A missing object is told apart from a storage error (objectStorage reports both as 503).
    // CloudStore.delete removes the object before the row, so look at the row again.
    if (row.object_key && !(await this.env.EXPORTS.head(row.object_key)))
      return this.db.prepare('SELECT 1 FROM exports WHERE subject=? AND id=?').get(subject, id)
        ? { status: 'missing' }
        : { status: 'gone' };
    /** @type {Uint8Array} */
    let plain;
    try {
      plain = await this.cloud.bytes(row);
    } catch (error) {
      if (isGone(error)) return { status: 'gone' };
      // A storage error is thrown for the export to retry; anything else is a decryption
      // (AES-GCM authentication) failure: damaged bytes.
      if (error instanceof PairingError) throw error;
      return { status: 'damaged' };
    }
    if (row.content_hash && this.cloud.digest(plain) !== row.content_hash)
      return { status: 'damaged' };
    return { status: 'ok', bytes: new Uint8Array(plain) };
  }
  /** @param {string} table @param {number} offset */
  exportBatch(table, offset) {
    return exportRows(
      this.db,
      [
        'pairings',
        'devices',
        'exports',
        'cloud_access',
        'cloud_writes',
        'profile_sync',
        'screen_time_experiments',
        'screen_time_reflections',
        'strands_experiments',
        'agents',
        'upload_keys',
        'activity',
        'billing_uses',
        'billing_purchases',
        'billing_grants',
        'cloud_owners',
        'cloud_subscriptions',
        'cloud_lapses',
        'cloud_notices',
        'cloud_revocations',
      ],
      table,
      offset,
    );
  }
  async alarm() {
    const deletion = this.ctx.storage.kv.get('deletion');
    const subject = this.ctx.storage.kv.get('subject');
    if (deletion === 'completed') {
      this.ctx.storage.kv.delete('deletionReceipt');
      this.ctx.storage.kv.delete('deletionReceiptExpires');
      return;
    }
    if (deletion && deletion !== 'completed' && typeof subject === 'string') {
      await this.deleteAccount(subject);
      return;
    }
    this.data.cleanup();
    this.cloud.cleanup();
    const active = {};
    this.activeRequests.add(active);
    try {
      if (typeof subject === 'string') await this.cloudSubscriptions.maintain(subject);
      await this.exportSchedules.dispatch();
      await this.cloud.sweepObjects();
    } finally {
      this.releaseRequest(active);
      if (
        this.exportSchedules.active() ||
        this.db.prepare('SELECT 1 FROM exports LIMIT 1').get() ||
        this.db.prepare('SELECT 1 FROM object_garbage LIMIT 1').get() ||
        this.billing.cloudSubjects().length
      )
        await this.arm(Date.now() + (this.exportSchedules.active() ? 60000 : 3600000));
    }
  }
}
