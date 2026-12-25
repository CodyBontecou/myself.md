import { PairingError } from './errors.js';
/** `GET /api/dashboard`: the signed-in account summary (the /claim page reads `account`).
 * @param {{cloud:import('./cloud-store.js').CloudStore,devices:(subject:string)=>ReturnType<import('./pairing-store.js').PairingStore['devices']>,refreshEntitlement?:(subject:string)=>Promise<void>,cloudSubscriptions?:ReturnType<typeof import('./cloud-subscriptions.js').createCloudSubscriptions>}} dependencies */
export function createDashboardService({
  cloud,
  devices,
  refreshEntitlement = async () => {},
  cloudSubscriptions,
}) {
  /** @param {string} subject @param {string} account @param {string} path @param {string} method */
  async function dashboardApi(subject, account, path, method) {
    if (path === '/api/dashboard' && method === 'GET') {
      if (!cloudSubscriptions) await refreshEntitlement(subject);
      return {
        account,
        cloudStorage: cloudSubscriptions
          ? await cloudSubscriptions.status(subject)
          : cloud.storageStatus(subject),
        exports: cloud.list(subject),
        profiles: cloud.profiles(subject),
        agents: cloud.agents(subject),
        devices: devices(subject),
      };
    }
    throw new PairingError(404, 'Dashboard action not found.');
  }

  return { dashboardApi };
}
