/* Synthetic stand-in for the family routes in docs/cloud/sharing-api.md ("## Family"): the canvas
   family with Jordan as organizer and Ava's guardian. Same JSON as the routes, with the routes'
   error messages, so the Family page and the invite page behave as they will against the server.
   No real person's data. */

import { consentAgeReached, isBirthMonth, isCountry } from '../../core/consent-age.js';

/** @typedef {import('./synthetic-sharing.js').Person} Person */
/** @typedef {'collection'|'disclosure'} ConsentPurpose */
/** One guardian consent request; it counts only once `status` is `verified`. @typedef {{purpose:ConsentPurpose,status:'pending'|'verified'|string,notice_version:string,method:string|null,requested:string,verified:string|null}} ConsentRecord */
/** Visible to the child and their guardian only (records: guardian only). @typedef {{required:boolean,collection:boolean,disclosure:boolean,records?:ConsentRecord[]}} GuardianConsent */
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
        storage_bytes: null,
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
        storage_bytes: null,
        // Collection was verified with a signed form; sharing Ava's data has no consent yet.
        guardian_consent: {
          required: true,
          collection: true,
          disclosure: false,
          records: [
            {
              purpose: /** @type {const} */ ('collection'),
              status: 'verified',
              notice_version: '1',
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
            storage_bytes: null,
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
          link: `https://myself.md/cloud/invite#[INVITE CODE ${invite.invite_id}]`,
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
          verification: /** @type {const} */ ('unavailable'),
        },
      });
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
