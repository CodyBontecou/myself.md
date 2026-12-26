// Clinic daily connections (docs/cloud/clinic-connections.md). A Health.md phone that its owner
// connected to the cloud reports the clinics it sends to directly (Health.md clinic sponsorship
// v1, revision 2), so the web Clinics page and the owner's assistants can show them. Connection
// details only: no health values, no records, no credentials. The clinic's data itself never
// passes through the cloud.
import { z } from 'zod';

/** At most this many clinics per connection, and this many request bytes. */
export const clinicLimits = { clinics: 8, bytes: 16 * 1024 };

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), 'a real date');
/** A DNS host name, lowercase, no port. */
const host = z
  .string()
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
/** Text a person reads: no control characters. */
const label = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\p{Cc}]+$/u);
/** The clinic's "Back to <clinic>" page: https only, no credentials, at most 512 characters. */
const returnUrl = z
  .string()
  .max(512)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password && url.href === value;
    } catch {
      return false;
    }
  }, 'an https URL without credentials, as URL normalizes it');

const clinicDataTypes = /** @type {const} */ ([
  'sleep',
  'heart_rate',
  'heart_rate_variability',
  'steps',
  'workouts',
  'body_mass',
]);

/** One clinic as the phone reports it. */
const clinicReport = z
  .object({
    clinic_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    clinic_name: label,
    endpoint_host: host,
    joined_on: day,
    data: z
      .array(z.enum(clinicDataTypes))
      .min(1)
      .max(6)
      .refine((items) => new Set(items).size === items.length, 'no repeats'),
    send_at: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
    sharing: z.enum(['on', 'paused']),
    fresh_data_on_request: z.boolean(),
    last_sent_hour: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:00:00Z$/)
      .refine((value) => !Number.isNaN(Date.parse(value)), 'a real hour')
      .nullable(),
    grace_ends_on: day.nullable(),
    return_url: returnUrl.nullable(),
  })
  .strict();

/** `PUT /v1/connection/clinics`: the whole list for this connection; empty removes it. */
export const clinicReportBody = z
  .object({
    clinics: z
      .array(clinicReport)
      .max(clinicLimits.clinics)
      .refine(
        (items) => new Set(items.map((item) => item.clinic_id)).size === items.length,
        'each clinic_id once',
      ),
  })
  .strict();

/** @typedef {z.infer<typeof clinicReport>} ClinicReport */
/** What the owner reads: the report plus which connected phone sent it, and when.
 * @typedef {ClinicReport & {connection_id:string, device_name:string, reported_at:string}} ClinicConnection */

/** The owner's clinics (GET /api/cloud/clinics, MCP get_cloud_clinics). Changes happen in the
 * Health.md app on the phone, so the answer says where.
 * @param {{clinicConnections:()=>Promise<unknown[]>|unknown[]}|null} store */
export async function clinicsOverview(store) {
  const clinics = /** @type {ClinicConnection[]} */ (store ? await store.clinicConnections() : []);
  return {
    clinics,
    manage:
      'Clinic connections are changed or stopped in the Health.md app on the phone that sends them.',
  };
}
