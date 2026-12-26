# Clinic daily connections

Status: built on the `cloud` branch (2026-12-26). Owner decision, 2026-12-26: Health.md phones that
their owner already connected to the cloud report their clinic daily connections, so the web
Clinics page (`/dashboard/clinics`) and the owner's assistants can show them. Phones never ask a
clinic patient to connect to the cloud for this; a phone that isn't connected reports nothing.

A clinic pays for a person's Health.md access, and the phone sends a fixed set of data straight to
the clinic's own server every day (Health.md clinic sponsorship v1, revision 2, "Daily
connection", in the health-md repository). That data never passes through the cloud. What the
phone reports here is only the connection: who the clinic is, where the phone sends, which data
types, when, and its state. No health values, records, files, grants, consents or clinic
credentials.

## Report: `PUT /v1/connection/clinics`

Sent by a connected Health.md phone with its upload credential (the same one as
`GET /v1/connection`, [app-api.md](app-api.md)). The body is the whole list for this connection: it
replaces what this connection reported before. An empty list removes it. Send it whenever the list
or a field changes (joining, sharing on or off, a policy change, after each daily send, the clinic
ending access) and once after connecting.

```http
PUT /v1/connection/clinics
Authorization: Bearer mup_…
Content-Type: application/json

{
  "clinics": [
    {
      "clinic_id": "clinic_example",
      "clinic_name": "Example Clinic",
      "endpoint_host": "intake.clinic.example",
      "joined_on": "2026-12-02",
      "data": ["sleep", "heart_rate", "heart_rate_variability", "steps", "workouts"],
      "send_at": "07:00",
      "sharing": "on",
      "fresh_data_on_request": true,
      "last_sent_hour": "2026-12-21T07:00:00Z",
      "grace_ends_on": null,
      "return_url": "https://app.clinic.example/"
    }
  ]
}
```

Every field is required (use `null` where allowed); no other field is accepted at either level.

| Field                   | Type                           | Rule                                                                                                                                                                        |
| ----------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `clinics`               | array                          | 0 to 8 items, each `clinic_id` once.                                                                                                                                        |
| `clinic_id`             | string                         | `^[A-Za-z0-9_-]{1,64}$`. The verified grant's `clinicID`.                                                                                                                   |
| `clinic_name`           | string                         | 1 to 80 characters after trimming, no control characters. As the grant or preview names the clinic.                                                                         |
| `endpoint_host`         | string                         | The host of the grant's endpoint: lowercase DNS name, no scheme, port or path, at most 253 characters.                                                                      |
| `joined_on`             | `YYYY-MM-DD`                   | The day the person agreed (phone's local date).                                                                                                                             |
| `data`                  | array of strings               | 1 to 6 unique items of `sleep`, `heart_rate`, `heart_rate_variability`, `steps`, `workouts`, `body_mass`: what the phone sends now (after any types the person turned off). |
| `send_at`               | `HH:MM`                        | 24-hour, the phone's local time (`00:00`–`23:59`).                                                                                                                          |
| `sharing`               | `"on"` or `"paused"`           | `paused` while the person turned sharing off, or sending stopped because the clinic ended access.                                                                           |
| `fresh_data_on_request` | boolean                        | The person's own "fresh data on request" setting (false when the clinic's policy doesn't offer it).                                                                         |
| `last_sent_hour`        | `YYYY-MM-DDTHH:00:00Z` or null | The start of the UTC hour of the last successful send to the clinic. Hour precision only; null before the first send.                                                       |
| `grace_ends_on`         | `YYYY-MM-DD` or null           | Set when the clinic ended its access and free access continues until that day; otherwise null.                                                                              |
| `return_url`            | string or null                 | The clinic policy's optional "Back to <clinic>" page: `https` only, no user name or password, at most 512 characters, written as `new URL(value).href` gives it.            |

The request body is at most 16 KiB.

### Answers

| Status | Body                                                                              | Meaning                                                                                 |
| ------ | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 200    | `{"connection_id": "…", "clinics": 1, "reported_at": "2026-12-26T09:30:00.000Z"}` | Stored; `clinics` is how many this connection now reports.                              |
| 400    | `{"error": "invalid_request", "message": "…"}`                                    | Not JSON, a missing or extra field, or a value outside the rules. Nothing changed.      |
| 401    | `myselfmd.transport_error` with `error: "unauthorized"`, `reason: "signed_out"`   | Unknown, revoked, idle-expired or disconnected credential, as for uploads (app-api.md). |
| 403    | `{"error": "wrong_app", "message": "…"}`                                          | The credential belongs to another app (only Health.md reports clinics).                 |
| 405    | `{"error": "method_not_allowed", "message": "…"}`                                 | Use `PUT`.                                                                              |
| 413    | `{"error": "too_large", "message": "…"}`                                          | More than 16 KiB. Nothing changed.                                                      |

The report is idempotent: sending the same body again leaves the same list (only `reported_at`
moves). A refused report changes nothing. Retry a network failure with the same body.

## Read: `GET /api/cloud/clinics` and MCP `get_cloud_clinics`

The web page (signed in as the person) and the person's assistants read the same answer. An
assistant of a child below the age of digital consent gets `403 child_assistant`, as for
`/api/cloud/apps`.

```json
{
  "clinics": [
    {
      "clinic_id": "clinic_example",
      "clinic_name": "Example Clinic",
      "endpoint_host": "intake.clinic.example",
      "joined_on": "2026-12-02",
      "data": ["sleep", "heart_rate", "steps"],
      "send_at": "07:00",
      "sharing": "on",
      "fresh_data_on_request": true,
      "last_sent_hour": "2026-12-21T07:00:00Z",
      "grace_ends_on": null,
      "return_url": "https://app.clinic.example/",
      "connection_id": "…",
      "device_name": "iPhone 17 Pro",
      "reported_at": "2026-12-26T09:30:00.000Z"
    }
  ],
  "manage": "Clinic connections are changed or stopped in the Health.md app on the phone that sends them."
}
```

Each item is the phone's report as sent, plus the reporting connection, its device name and when
it reported. Only connected (not disconnected) connections are listed; two phones reporting the
same clinic appear twice. An empty list means no connected phone reports a clinic, not that the
person has none.

Changing or stopping a clinic connection happens in the Health.md app on the phone; neither the web
page nor an agent can change it (the phone holds the clinic's signed policy, the consent and the
endpoint).

## Storage, privacy and deletion

- Stored in the person's account store (the same Durable Object and region as their uploads), in
  `clinic_connections`, one row per connection and clinic, as reported.
- Removed when the phone reports an empty list, when that connection disconnects (from the phone,
  `DELETE /v1/connection`, or from the web, Apps and storage, including "disconnect and delete"),
  with "delete everything" (Apps and storage, all apps and all dates; cleared when the delete is
  accepted, in the same transaction), and with the account. A phone that is still connected
  reports them again on its next change. Narrower deletes (one app, dates or metrics) leave them.
- In "download all my data" as `account/clinics.json`, the same list `GET /api/cloud/clinics`
  shows.
- Not in the access log: the owner's own reads aren't logged, and clinic connections aren't shared
  with other people.
- Only hour precision for the last send. The endpoint host, not the full endpoint URL, so no
  path or token in a URL is ever reported.

## Phones

Implement on the health-md `cloud` branch model (the myself.md connection, `MyselfMdAPI`), only
when the person already has a connection. Never prompt to connect for this. Report after any
change to the managed clinic profile and after a send; on `401` stop reporting until the person
connects again; on `400` don't retry the same body (log the field locally). On disconnecting the
phone from the cloud nothing more is needed: the server removes the report.

Verified by `npm run verify:cloud-app-api` (local workerd, synthetic data): strict schema and size
refusals, idempotent replace, empty list, wrong app, another person's isolation, web and MCP read
the same list, removal on disconnect.
