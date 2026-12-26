/* Synthetic stand-in for the family routes in docs/cloud/sharing-api.md ("## Family"): the canvas
   family with Jordan as organizer and Ava's guardian. Same JSON as the routes, with the routes'
   error messages, so the Family page and the invite page behave as they will against the server.
   No real person's data. */

import { consentAgeReached, isBirthMonth, isCountry } from '../../core/consent-age.js';

/** @typedef {import('./synthetic-sharing.js').Person} Person */
/** @typedef {'collection'|'disclosure'} ConsentPurpose */
/** One guardian consent request; it counts only once `status` is `verified`. @typedef {{purpose:ConsentPurpose,status:'pending'|'verified'|string,notice_version:string,method:string|null,requested:string,verified:string|null}} ConsentRecord */
/** Visible to the child and their guardian only (records and verification: guardian only).
 * `verification` is how a pending consent gets verified: a refunded card check, or nothing yet.
 * @typedef {{required:boolean,collection:boolean,disclosure:boolean,records?:ConsentRecord[],verification?:'card_check'|'unavailable'}} GuardianConsent */
/** POST /api/cloud/family/consents/card-check. @typedef {{card_check:{id:string,url:string,amount:number,currency:'usd'|'eur',expires:string}}} CardCheckStart */
/** POST …/card-check/complete. @typedef {{card_check:{status:'verified',refunded:boolean,purposes:ConsentPurpose[]}}} CardCheckDone */
/** @typedef {Person & {you:boolean,role:'organizer'|'member',guardian:Person|null,under_consent_age:boolean,storage_bytes:number|null,guardian_consent:GuardianConsent|null}} Member */
/** @typedef {{invite_id:string,role:'member'|'child',created:string,expires:string}} FamilyInvite */
/** GET /api/cloud/family. @typedef {{family:null|{id:string,name:string,members:Member[],invites:FamilyInvite[]},you:{role:'organizer'|'member'|null,under_consent_age:boolean,guardian:Person|null}}} FamilyState */
/** GET /api/cloud/invites/:token for a family invite. @typedef {{kind:'family',family:{name:string},from:Person,role:'member'|'child',guardian:Person|null}} FamilyInvitePreview */
/** @typedef {{role:'member'}|{role:'child',birth_month:string,country:string}} FamilyInviteInput */

/** A route error with the server's status and message. */
class CloudError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** @param {string} id @param {string|null} name @returns {Person} */
const person = (id, name) => ({ id, name, initial: name?.slice(0, 1) ?? null });
const jordan = person('h_jordan', 'Jordan');
const alex = person('h_alex', 'Alex');

/** @param {{now:number}} clock */
export function createSyntheticFamily({ now }) {
  const day = 86400000;
  /** @type {{id:string,name:string,members:Member[],invites:FamilyInvite[]}|null} */
  let family = {
    id: 'fam_lee',
    name: 'Lee family',
    members: [
      Object.assign(person('h_jordan', 'Jordan'), {
        you: true,
        role: /** @type {const} */ ('organizer'),
        guardian: null,
        under_consent_age: false,
        // Your own, the same figure as Apps and storage.
        storage_bytes: 1.2e9,
        guardian_consent: null,
      }),
      ...[
        ['h_riley', 'Riley'],
        ['h_casey', 'Casey'],
        ['h_sam', 'Sam'],
      ].map(([id = '', name = '']) =>
        Object.assign(person(id, name), {
          you: false,
          role: /** @type {const} */ ('member'),
          guardian: null,
          under_consent_age: false,
          storage_bytes: null,
          guardian_consent: null,
        }),
      ),
      Object.assign(person('h_ava', 'Ava'), {
        you: false,
        role: /** @type {const} */ ('member'),
        guardian: jordan,
        under_consent_age: true,
        // Shown to Jordan as Ava's guardian while she is under the age of digital consent.
        storage_bytes: 86e6,
        // Collection was verified with a signed form; sharing Ava's data has no consent yet.
        guardian_consent: {
          required: true,
          collection: true,
          disclosure: false,
          verification: /** @type {const} */ ('card_check'),
          records: [
            {
              purpose: /** @type {const} */ ('collection'),
              status: 'verified',
              notice_version: '2026-12-22-draft',
              method: 'signed_form',
              requested: '2026-12-01T18:00:00Z',
              verified: '2026-12-02T09:12:00Z',
            },
          ],
        },
      }),
    ],
    invites: [],
  };
  const state = () =>
    /** @type {FamilyState} */ (
      structuredClone({
        family,
        you: { role: family ? 'organizer' : null, under_consent_age: false, guardian: null },
      })
    );
  /** Card check sessions, by id, to the child they cover. @type {Map<string,string>} */
  const cardChecks = new Map();
  const mine = () => {
    if (!family) throw new CloudError(404, 'Not in a family yet.');
    return family;
  };
  return {
    family: async () => state(),
    /** @param {string} name */
    createFamily: async (name) => {
      const trimmed = name.trim();
      if (!trimmed || trimmed.length > 60)
        throw new CloudError(400, 'A family name is 1 to 60 characters.');
      if (family) throw new CloudError(409, 'You’re already in a family.');
      family = {
        id: 'fam_new',
        name: trimmed,
        members: [
          Object.assign(person('h_jordan', 'Jordan'), {
            you: true,
            role: /** @type {const} */ ('organizer'),
            guardian: null,
            under_consent_age: false,
            storage_bytes: 1.2e9,
            guardian_consent: null,
          }),
        ],
        invites: [],
      };
      return state();
    },
    /** @param {FamilyInviteInput} input */
    createFamilyInvite: async (input) => {
      const current = mine();
      if (input.role === 'child') {
        if (!isBirthMonth(input.birth_month) || !isCountry(input.country))
          throw new CloudError(400, 'Give the child’s birth month (YYYY-MM) and country.');
        if (consentAgeReached(input.birth_month, input.country, now))
          throw new CloudError(
            400,
            'They’ve reached the age of digital consent: invite them as a member.',
          );
      }
      const invite = {
        invite_id: `finv_${current.invites.length + 1}`,
        role: input.role,
        created: new Date(now).toISOString(),
        expires: new Date(now + 7 * day).toISOString(),
      };
      current.invites.push(invite);
      return Object.assign(state(), {
        invite: {
          invite_id: invite.invite_id,
          link: `${/** @type {{location?:{origin:string}}} */ (globalThis).location?.origin ?? ''}/dashboard/invite#[INVITE CODE ${invite.invite_id}]`,
          expires: invite.expires,
        },
      });
    },
    /** @param {string} inviteId */
    withdrawFamilyInvite: async (inviteId) => {
      const current = mine();
      current.invites = current.invites.filter((invite) => invite.invite_id !== inviteId);
      return state();
    },
    leaveFamily: async () => {
      const current = mine();
      if (current.members.some((member) => member.guardian?.id === jordan.id))
        throw new CloudError(409, 'A guardian stays while their children are in the family.');
      if (current.members.length > 1)
        throw new CloudError(
          409,
          'Remove the other members first, or ask one of them to organize.',
        );
      family = null;
      return state();
    },
    /** @param {string} handle */
    removeMember: async (handle) => {
      const current = mine();
      const target = current.members.find((member) => member.id === handle && !member.you);
      if (!target) throw new CloudError(404, 'Not found.');
      if (current.members.some((member) => member.guardian?.id === handle))
        throw new CloudError(409, 'A guardian stays while their children are in the family.');
      current.members = current.members.filter((member) => member.id !== handle);
      return state();
    },
    /** Starts a guardian consent; it stays pending until a verification completes, and no
     * verification provider is connected yet.
     * @param {{child:string,purpose:ConsentPurpose,notice_version:string}} input */
    requestConsent: async (input) => {
      const child = mine().members.find((member) => member.id === input.child);
      if (!child) throw new CloudError(404, 'Not found.');
      if (child.guardian?.id !== jordan.id || !child.under_consent_age)
        throw new CloudError(
          403,
          'Only the guardian of a child under the age of digital consent records consent.',
        );
      const consent = child.guardian_consent;
      if (!consent?.required || consent[input.purpose])
        throw new CloudError(409, 'No consent is needed for this.');
      const record = {
        purpose: input.purpose,
        status: 'pending',
        notice_version: input.notice_version,
        method: null,
        requested: new Date(now).toISOString(),
        verified: null,
      };
      consent.records = [record, ...(consent.records ?? [])];
      return Object.assign(state(), {
        consent: {
          consent_id: `consent_${consent.records.length}`,
          status: /** @type {const} */ ('pending'),
          verification: consent.verification ?? 'unavailable',
        },
      });
    },
    /** Starts a card check for the child's pending consents. Stripe's hosted page is stood in for
     * by its return URL, as if the guardian had paid. @param {string} child @returns {Promise<CardCheckStart>} */
    startCardCheck: async (child) => {
      const member = mine().members.find((item) => item.id === child);
      if (!member || member.guardian?.id !== jordan.id) throw new CloudError(404, 'Not found.');
      if (!member.guardian_consent?.records?.some((record) => record.status === 'pending'))
        throw new CloudError(409, 'Nothing is waiting for a card check.');
      cardChecks.set(`cs_test_synthetic_${cardChecks.size + 1}`, child);
      const id = [...cardChecks.keys()].at(-1) ?? '';
      return {
        card_check: {
          id,
          url: `/dashboard/family?card_check=${id}&child=${encodeURIComponent(child)}`,
          amount: 50,
          currency: 'usd',
          expires: new Date(now + 30 * 60000).toISOString(),
        },
      };
    },
    /** Verifies the pending consents a paid card check covers; repeating it is safe.
     * @param {string} sessionId @returns {Promise<FamilyState & CardCheckDone>} */
    completeCardCheck: async (sessionId) => {
      const child = cardChecks.get(sessionId);
      const consent = mine().members.find((item) => item.id === child)?.guardian_consent;
      if (!consent?.records)
        throw new CloudError(409, 'This card check wasn’t paid, so nothing was verified.');
      /** @type {ConsentPurpose[]} */
      const verified = [];
      for (const record of consent.records)
        if (
          record.status === 'pending' &&
          (record.purpose === 'collection' || record.purpose === 'disclosure')
        ) {
          Object.assign(record, {
            status: 'verified',
            method: 'card_check',
            verified: new Date(now).toISOString(),
          });
          consent[record.purpose] = true;
          verified.push(record.purpose);
        }
      return Object.assign(state(), {
        card_check: {
          status: /** @type {const} */ ('verified'),
          refunded: true,
          purposes: verified,
        },
      });
    },
    /** Withdraws a consent: its pending and verified records become `withdrawn`. Nothing is deleted.
     * @param {{child:string,purpose:ConsentPurpose}} input */
    withdrawConsent: async (input) => {
      const child = mine().members.find((member) => member.id === input.child);
      if (!child || child.guardian?.id !== jordan.id || !child.under_consent_age)
        throw new CloudError(403, 'Only the child’s guardian can withdraw consent.');
      const consent = child.guardian_consent;
      const open = (consent?.records ?? []).filter(
        (record) =>
          record.purpose === input.purpose &&
          (record.status === 'pending' || record.status === 'verified'),
      );
      if (!consent || !open.length) throw new CloudError(409, 'There’s no consent to withdraw.');
      for (const record of open) record.status = 'withdrawn';
      consent[input.purpose] = false;
      return Object.assign(state(), {
        withdrawn: { purpose: input.purpose, consents: open.length },
      });
    },
    /** A guardian's delete of their child's data, under the age of digital consent only.
     * @param {string} handle */
    mayDeleteChild: (handle) => {
      const child = mine().members.find((member) => member.id === handle);
      if (!child) throw new CloudError(404, 'Not found.');
      if (child.guardian?.id !== jordan.id || !child.under_consent_age)
        throw new CloudError(
          403,
          'Only the guardian of a child under the age of digital consent can delete their data.',
        );
    },
    /** Whether a ward's guardian consent to sharing is verified, for the synthetic sharing routes.
     * @param {string} handle */
    disclosureVerified: (handle) =>
      family?.members.find((member) => member.id === handle)?.guardian_consent?.disclosure === true,
    /** Family invite previews, for the invite page. @param {string} token @returns {FamilyInvitePreview|null} */
    familyInvitePreview: (token) =>
      token === 'synthetic-family-invite'
        ? {
            kind: 'family',
            family: { name: 'Park family' },
            from: alex,
            role: 'member',
            guardian: null,
          }
        : token === 'synthetic-child-invite'
          ? {
              kind: 'family',
              family: { name: 'Park family' },
              from: alex,
              role: 'child',
              guardian: alex,
            }
          : null,
    /** @param {string} token @param {{confirm_role?:'child'}} body */
    acceptFamilyInvite: (token, body) => {
      if (token === 'synthetic-child-invite' && body.confirm_role !== 'child')
        throw new CloudError(400, 'Confirm that you’re joining as a child.');
      if (family) throw new CloudError(409, 'You’re already in a family. Leave it first.');
      return { status: /** @type {const} */ ('accepted') };
    },
  };
}
