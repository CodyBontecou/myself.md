/* Clinic daily connections for the Clinics page. A clinic pays for the person's Health.md access
   and their phone sends a fixed set of data straight to the clinic's own server every day
   (Health.md clinic sponsorship v1, revision 2: "Daily connection"). Nothing passes through the
   cloud, and today the phones don't report their clinic connections to it either: there is no
   server route, so the live source answers an empty list (live-source.js). This shape is the
   page's proposal for that report, not a contract yet. The preview's clinic is fictional. */

/** The data a clinic's signed policy may name (daily-connection.md, "Data types").
 * @typedef {'sleep'|'heart_rate'|'heart_rate_variability'|'steps'|'workouts'|'body_mass'} ClinicDataType */
/**
 * One clinic the person's phone sends to. `endpoint_host` is the clinic's server, as the phone shows
 * it. `send_at` is the policy's local "HH:MM". `sharing` is `paused` while the person has turned
 * sharing off on the phone. `fresh_data_on_request` is the person's own doorbell setting, offered
 * only when the clinic's policy allows refresh requests.
 * @typedef {{clinic_id:string,clinic_name:string,endpoint_host:string,connected_at:string,paid_by_clinic:boolean,data:ClinicDataType[],send_at:string,sharing:'on'|'paused',fresh_data_on_request:boolean,last_sent_at:string|null}} ClinicConnection
 */
/** @typedef {{connections:ClinicConnection[]}} ClinicConnections */

/** Labels in the policy's order. @type {Record<ClinicDataType, string>} */
export const clinicDataLabels = {
  sleep: 'Sleep',
  heart_rate: 'Heart rate',
  heart_rate_variability: 'HRV',
  steps: 'Steps',
  workouts: 'Workouts',
  body_mass: 'Weight',
};

/** `none` is the empty state (`?preview=synthetic&clinics=none`).
 * @param {{now:number,none?:boolean}} options */
export function createSyntheticClinics({ now, none = false }) {
  /** @type {ClinicConnection[]} */
  const connections = none
    ? []
    : [
        {
          clinic_id: 'clinic_example',
          clinic_name: 'Example Clinic',
          endpoint_host: 'intake.clinic.example',
          connected_at: '2026-12-02T15:20:00.000Z',
          paid_by_clinic: true,
          data: ['sleep', 'heart_rate', 'heart_rate_variability', 'steps', 'workouts'],
          send_at: '07:00',
          sharing: 'on',
          fresh_data_on_request: true,
          last_sent_at: new Date(now - (2 * 60 + 25) * 60000).toISOString(),
        },
      ];
  return {
    /** @returns {Promise<ClinicConnections>} */
    clinics: async () => ({ connections: structuredClone(connections) }),
  };
}
