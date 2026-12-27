// The notice a guardian reads before consenting for a child (COPPA 16 CFR 312.4(c); GDPR Art. 8
// and 12–13). Written by the sharing workstream at the owner's request (22 December 2026);
// reviewed and approved by the owner's lawyer on 23 December 2026 (docs/cloud/child-data-law.md).
// Another change to the text needs another review. The server records `noticeVersion`
// with each consent and refuses any other version, so a record always names the text shown.
// Change the text only together with the version.

export const noticeVersion = '2026-12-23';
/** 'reviewed', or 'draft_pending_legal_review' for a text no lawyer has approved yet. */
const noticeStatus = 'reviewed';
/** Health.md's wording of the same notice (`noticeFor`): its own name, contact and privacy policy
 * (owner, 2026-12-27: the notice is branded by host). A text of its own, so a version of its own:
 * a consent given on cloud.healthmd.app names the text shown there. The lawyer reviewed the
 * myself.md wording only, so this one is a draft until that review covers it too.
 * 2026-12-27b (owner, 2026-12-27): it names only Health.md, not Whereday or screentime.md.
 * The first Health.md text was `2026-12-27-healthmd`. */
const healthmdNoticeVersion = '2026-12-27b-healthmd';
const healthmdNoticeStatus = 'draft_pending_legal_review';
const noticeTitle = 'Your consent for your child’s data';

/** Plain-language sections, in order. `{child}` is replaced by the child's name. */
const noticeSections = /** @type {const} */ ([
  {
    heading: 'Why we’re asking',
    body: 'The law asks us to get a parent or guardian’s consent before we store or share data from a child under the age of digital consent where they live (13 in the US and UK, 13 to 16 in the EU). Until you consent, we don’t store anything {child}’s apps send, and nothing of theirs is shared.',
  },
  {
    heading: 'Two separate choices',
    body: 'Storing: {child}’s apps (Health.md, Whereday, screentime.md) can upload to myself.md Cloud. Sharing: {child}’s data can be shared with people you choose. You can agree to storing without sharing. Without storing, their apps can’t upload. Without sharing, nothing is shared, not even by you.',
  },
  {
    heading: 'What we collect',
    body: 'Only what {child}’s connected apps upload: health records from their phone or watch (for example steps, sleep, heart rate and workouts, and any other health category their device holds, including sensitive ones), places and visits if they use Whereday, and screen time if they use screentime.md. We also keep the name they choose, and the birth month and country you gave us, to know when they reach the age of digital consent. We delete the birth month and country at that age.',
  },
  {
    heading: 'Why we collect it',
    body: 'To keep {child}’s data safe in one place so they can see it, and so it can be shared only as you choose. We don’t use it for advertising, we don’t sell it, and we don’t use it to build profiles for anyone else.',
  },
  {
    heading: 'Who can see it',
    body: '{child} can see their own data. Other people see only what is shared with them: you choose who, which categories and which dates, and you can stop any share at any time. A child can only receive shares from their own family. AI assistants that someone connects to their own myself.md account can read what is shared with that person. {child}’s own AI assistants can’t read anything until {child} reaches the age of digital consent. Our providers process the data only to run the service: Cloudflare hosts and stores it (data of children in the EU is stored in the EU), and Stripe handles the card check below.',
  },
  {
    heading: 'How we check it’s you: a refunded card check',
    body: 'To confirm that an adult is consenting, we charge 0.50 (US dollars, or euros in the EU) to your card on Stripe’s secure page and refund it right away. Your bank may show both the charge and the refund. We never see your card number: we keep only that the check succeeded, when, and a Stripe reference.',
  },
  {
    heading: 'Changing your mind',
    body: 'On the Family page you can withdraw either consent at any time. Withdrawing storing stops all further uploads. Withdrawing sharing stops every share of {child}’s data at once. Withdrawing doesn’t delete what is already stored: you can do that separately.',
  },
  {
    heading: 'Seeing and deleting {child}’s data',
    body: 'On the Family page you can delete {child}’s data: all of it, by dates, or by app. A deletion is permanent and also removes it from every share. To get a copy of what we hold about {child}, email support@myself.md from your account’s email address.',
  },
  {
    heading: 'How long we keep it',
    body: 'Until you or {child} delete it, or the account is deleted. When {child} reaches the age of digital consent, they take over their own data and sharing, and your consent is no longer needed.',
  },
  {
    heading: 'Contact',
    body: 'myself.md is run by Isotech LLC, 76-6182 Lehua Rd, Kailua-Kona, HI 96740, USA. Phone (808) 384-1335, email support@myself.md. Our full privacy policy is at myself.md/privacy.',
  },
]);

/** Health.md's wording: the operator's name, its contact and its privacy policy, and only
 * Health.md among the apps (owner, 2026-12-27). Each `from` must occur in the text. */
const healthmdWords = /** @type {const} */ ([
  [
    'Storing: {child}’s apps (Health.md, Whereday, screentime.md) can upload to myself.md Cloud.',
    'Storing: {child}’s Health.md app can upload to Health.md Cloud.',
  ],
  [
    'Without storing, their apps can’t upload.',
    'Without storing, their Health.md app can’t upload.',
  ],
  [
    'Only what {child}’s connected apps upload: health records',
    'Only what {child}’s Health.md app uploads: health records',
  ],
  [
    'including sensitive ones), places and visits if they use Whereday, and screen time if they use screentime.md.',
    'including sensitive ones).',
  ],
  ['connects to their own myself.md account', 'connects to their own Health.md Cloud account'],
  ['email support@myself.md from', 'email support@healthmd.app from'],
  [
    'myself.md is run by Isotech LLC, 76-6182 Lehua Rd, Kailua-Kona, HI 96740, USA. Phone (808) 384-1335, email support@myself.md. Our full privacy policy is at myself.md/privacy.',
    'Health.md Cloud is run by Isotech LLC, 76-6182 Lehua Rd, Kailua-Kona, HI 96740, USA. Phone (808) 384-1335, email support@healthmd.app. Our full privacy policy is at https://healthmd.app/privacy-policy.html.',
  ],
]);

/** The notice a host shows (core/brands.js keys): myself.md's reviewed text, or Health.md's.
 * @param {string|null|undefined} brand
 * @returns {{version:string, status:string, title:string, sections:{heading:string, body:string}[]}} */
export function noticeFor(brand) {
  if (brand !== 'healthmd')
    return {
      version: noticeVersion,
      status: noticeStatus,
      title: noticeTitle,
      sections: noticeSections.map((section) => ({ ...section })),
    };
  return {
    version: healthmdNoticeVersion,
    status: healthmdNoticeStatus,
    title: noticeTitle,
    sections: noticeSections.map((section) => ({
      heading: section.heading,
      body: healthmdWords.reduce(
        (/** @type {string} */ text, [from, to]) => text.replace(from, to),
        String(section.body),
      ),
    })),
  };
}
