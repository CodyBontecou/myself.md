/* Clinic daily connections for the Clinics page (docs/cloud/clinic-connections.md). A clinic pays
   for the person's Health.md access and their phone sends a fixed set of data straight to the
   clinic's own server every day (Health.md clinic sponsorship v1, revision 2). The data never
   passes through the cloud; a phone the person connected to the cloud reports only the
   connection details, which GET /api/cloud/clinics returns. Same JSON here, with a fictional
   clinic. */

/** The data a clinic's signed policy may name (daily-connection.md, "Data types").
 * @typedef {'sleep'|'heart_rate'|'heart_rate_variability'|'steps'|'workouts'|'body_mass'} ClinicDataType */
/**
 * One clinic, as a connected phone reports it. `joined_on`, `grace_ends_on`: dates. `send_at`: the
 * phone's local "HH:MM". `last_sent_hour`: the start of the hour of the last send (UTC).
 * `grace_ends_on` is set when the clinic ended its access and free access runs until that day.
 * `return_url` is the clinic's own page ("Back to <clinic>"), https only.
 * @typedef {{clinic_id:string,clinic_name:string,endpoint_host:string,joined_on:string,data:ClinicDataType[],send_at:string,sharing:'on'|'paused',fresh_data_on_request:boolean,last_sent_hour:string|null,grace_ends_on:string|null,return_url:string|null,connection_id:string,device_name:string,reported_at:string}} ClinicConnection
 */
/** GET /api/cloud/clinics. @typedef {{clinics:ClinicConnection[],manage:string}} ClinicConnections */
/** Which preview: one connected clinic, none, or one whose free access is ending.
 * @typedef {'connected'|'none'|'ending'} ClinicPreview */

/** Labels in the policy's order. @type {Record<ClinicDataType, string>} */
export const clinicDataLabels = {
  sleep: 'Sleep',
  heart_rate: 'Heart rate',
  heart_rate_variability: 'HRV',
  steps: 'Steps',
  workouts: 'Workouts',
  body_mass: 'Weight',
};

/** @param {{now:number,preview?:ClinicPreview}} options */
export function createSyntheticClinics({ now, preview = 'connected' }) {
  const hour = Math.floor((now - 2 * 3600000) / 3600000) * 3600000;
  /** @type {ClinicConnection} */
  const example = {
    clinic_id: 'clinic_example',
    clinic_name: 'Example Clinic',
    endpoint_host: 'intake.clinic.example',
    joined_on: '2026-12-02',
    data: ['sleep', 'heart_rate', 'heart_rate_variability', 'steps', 'workouts'],
    send_at: '07:00',
    sharing: 'on',
    fresh_data_on_request: true,
    last_sent_hour: new Date(hour).toISOString().replace('.000Z', 'Z'),
    grace_ends_on: null,
    return_url: 'https://app.clinic.example/',
    connection_id: 'c_health_md_iphone_17_pro',
    device_name: 'iPhone 17 Pro',
    reported_at: new Date(now - 20 * 60000).toISOString(),
  };
  /** @type {ClinicConnection[]} */
  let clinics =
    preview === 'none'
      ? []
      : preview === 'ending'
        ? [{ ...example, sharing: 'paused', grace_ends_on: '2027-01-15', return_url: null }]
        : [example];
  return {
    /** "Delete everything" clears the reports too (docs/cloud/clinic-connections.md). */
    clearClinics: () => {
      clinics = [];
    },
    /** @returns {Promise<ClinicConnections>} */
    clinics: async () => ({
      clinics: structuredClone(clinics),
      manage:
        'Clinic connections are changed or stopped in the Health.md app on the phone that sends them.',
    }),
  };
}
