# myself.md Cloud: a child's data and the law

**Reviewed: the owner's lawyer approved this document and the parental consent notice on
23 December 2026, with no changes passed on.** Written by the sharing and ingest workstreams
(draft of 22 December 2026). Owner: sharing. A change to the notice text, or to what the code
does about a child's data, needs another review.

## The question

The owner decided: no guardian-consent block on connecting an app or uploading, **unless the law
requires one**. If it does, build only what the law requires and flag it for a lawyer.

Facts about the product, from ingest:

- A family member's app (Health.md, Whereday, screentime.md) connects from the child's own device
  after an ordinary sign-in. At that moment the server knows nothing about age or family role.
- The apps upload health data (a GDPR special category), location visits and points, and screen
  time. All of it is encrypted per account and stored in the EU for EU sign-in countries,
  otherwise in the US.
- Only the account owner sees it. Sharing goes through the sharing rules. Connecting needs a paid
  app purchase, which may be the guardian's (Family Sharing).
- We learn a child's age only when a guardian invites them into the family as a child, with a
  birth month and a country.

## Findings

Labels: **[Source]** is what the cited text says. **[Inference]** is our reading of it.

### United States: COPPA (15 U.S.C. 6501–6506; 16 CFR Part 312)

- **[Source]** COPPA covers an operator "that has actual knowledge that it is collecting personal
  information from a child" (under 13). Verifiable parental consent is required **before** any
  collection, use or disclosure of personal information from children (16 CFR 312.5(a)(1)).
  Parents must be able to consent to collection without consenting to disclosure (312.5(a)(2),
  from the 2025 amendments, in force since 22 April 2026).
- **[Source]** Verification methods are listed in 312.5(b)(2):
  - a signed form;
  - a payment card or online payment system used in a monetary transaction that notifies the
    account holder;
  - a toll-free call or video call with trained staff;
  - a government ID check;
  - knowledge-based questions;
  - an ID matched to a face, then deleted;
  - email-plus or text-plus, **only** if the child's information is never disclosed.
- **[Source]** None of the exceptions to prior consent (312.5(c)) covers storing health, location
  or usage data.
- **[Source]** FTC guidance: a general-audience operator with actual knowledge of an under-13 user
  must not collect until it has verifiable parental consent. Actual knowledge can come from a
  parent. An app store account number or password alone is not verification.
- **[Inference]** A guardian entering a child's birth month is actual knowledge. The child's own
  device uploading is collection _from the child_. So **for a known child under 13, consent is
  required before upload, and separately before sharing.** COPPA likely applies to known
  under-13s worldwide, because the operator is US-based.
- **[Inference]** An App Store purchase, even on the guardian's Apple ID, is not by itself proof
  that a parent saw our notice and agreed.

### European Union / EEA: GDPR

- **[Source]** Art. 9(1) prohibits processing health data unless an Art. 9(2) exception applies.
  Contract is not one of them (EDPB Guidelines 2/2019 §2.2). For a consumer storage and sharing
  service, explicit consent (Art. 9(2)(a)) is the only realistic exception.
- **[Source]** Art. 8(1): where consent is the basis for an information society service offered
  directly to a child, a child under 16 (or the lower national age, never below 13) needs consent
  "given or authorised by the holder of parental responsibility". The controller makes reasonable,
  risk-proportionate efforts to verify this (Art. 8(2); EDPB Guidelines 05/2020 §7.1).
- **[Inference, conservative]** Art. 8 names only Art. 6(1)(a) consent. Applying its age to
  Art. 9(2)(a) explicit consent is our reading, not settled law. Under it, **a child below the
  national age needs a guardian's consent before their health data is stored or shared.**
  France (15) requires joint consent by the child and the parent.

### United Kingdom

- **[Source]** UK GDPR Art. 8 sets the age at 13. The Children's Code applies to services likely to
  be accessed by under-18s. It expects high-privacy defaults, geolocation off by default, and the
  child being told when a parent can see their data.
- **[Inference]** Parental consent applies under 13 (the same as COPPA's age). The product already
  meets the Code's defaults:
  - nothing is shared by default;
  - location needs its own switch;
  - the child sees their guardian on the Family page.

### US states (short)

- Washington's My Health My Data Act allows collection that is "necessary to provide a product or
  service that the consumer has requested", and needs consent for other sharing.
- Comprehensive state laws (e.g. Virginia) defer to COPPA for known children. CCPA's minor rules
  concern selling data, which we don't do.
- **[Inference]** None of these adds a gate beyond COPPA. A consumer health data privacy policy is
  needed regardless.

## What is built (`core/consent-age.js`, `worker/cloud/guardian-consent.js`, `worker/cloud/guardian-card-check.js`)

**Who needs consent.** `guardianConsentRequired(birthMonth, country, now)` is true while the child
is under:

- the national Art. 8 age in the EU/EEA (`consentAge`);
- otherwise 13 (COPPA; also the UK age).

Only members with a recorded child age are covered. This rule is narrower than `consentAge`, which
decides who _manages_ a child's sharing. For example, a 14-year-old in Japan is managed by their
guardian (product rule: 16 for countries without a listed age), but no law requires a guardian's
verified consent for them.

**What is gated.**

- **Collection:** ingest refuses `POST /v1/connections` and uploads with `guardian_consent_required`
  until a verified `collection` consent exists. Ingest workstream; it calls
  `guardianConsentState(db, account, now)`.
- **Disclosure:** no share of the child's data can be created or widened until a verified
  `disclosure` consent exists, not even by the guardian. Narrowing and stopping always work.

**The consent record** (`guardian_consents`).

- The guardian starts a consent per purpose after being shown the notice:
  `POST /api/cloud/family/consents {child, purpose, notice_version}`. The answer is 202 `pending`.
- A consent counts only once the server records a **completed verification**
  (`recordVerifiedConsent`). It records the method (the 312.5(b)(2) list above), evidence (a
  reference, never the ID or card itself) and the time.
- No route can mark a consent verified, and a guardian's own claim of a method is refused.
- Email-plus and text-plus can't verify consent to sharing.

**Verification: a card check** (owner decision, 22 December 2026; `worker/cloud/guardian-card-check.js`).
The guardian pays a small charge on their card (0.50 USD, or 0.50 EUR for a child in the EU/EEA)
on Stripe's hosted Checkout page, and it is refunded at once. One check verifies all of the
guardian's pending consents for that child (collection, disclosure or both).

- The card never reaches us. We keep only the result: method `payment_transaction` and evidence
  `stripe_test:<payment intent id>`. No card number, brand, last four or billing details.
- The server re-reads the session from Stripe; it never trusts the browser or the webhook body.
  It requires a paid session for exactly the check amount, made for this guardian.
- The refund happens before anything is recorded. If the refund fails, nothing is recorded and
  the step can be retried.
- Stripe's webhook (`checkout.session.completed`, signed) also finishes the check. So a guardian
  who closes the tab after paying is still refunded and verified.
- **Test mode only** until launch. A key other than `sk_test_…`, or a session Stripe reports as
  live, is refused, so no real card can be charged. Without a key the routes answer
  `"verification": "unavailable"` and a child who needs consent stays blocked.
- **The family beta has no children who need consent** (owner, 2026-12-23). So it runs without
  live Stripe keys: a child who needs consent stays blocked, as above. Live keys and the
  production `consent_gates` table (eu-directory-plan.md) are launch steps.
- **For the lawyer:** 312.5(b)(2)(ii) accepts a payment card "in connection with a monetary
  transaction" that "provides notification of each discrete transaction to the primary account
  holder". We charge and then refund. Two things need confirming: that a refunded charge still
  counts, and that card issuers notify the holder of it (question 11).
- **The notice** is below (reviewed, 23 December 2026).

**Withdrawing consent and deleting the child's data** (COPPA 312.6; GDPR Art. 7(3) and 17).

- The guardian withdraws either consent on the Family page:
  `POST /api/cloud/family/consents/withdraw {child, purpose}`. The consent stops counting at once.
  - Withdrawing `disclosure` also stops every share of the child's data.
  - Withdrawing `collection` stops uploads through ingest's gate.
- The guardian deletes the child's data (all, by dates, by metrics or by app) while the child is
  under the age of digital consent: `POST /api/cloud/family/children/:handle/delete`. It uses the
  same deletion as the owner's own.
- Review (312.6(a)(3)): the guardian asks support@myself.md for a copy. That is a manual process
  for now; see question 12.

**Notice: reviewed and approved by the owner's lawyer on 23 December 2026.** Source: `core/parental-notice.js`. The server records the
notice version with each consent, refuses any other version, and serves the text at
`GET /api/cloud/family/consent-notice`; `myselfmd_get_family` returns it too. Operator details
(312.4(d)(1)) are in, from the owner on 23 December 2026: Isotech LLC, 76-6182 Lehua Rd,
Kailua-Kona, HI 96740, (808) 384-1335. Version `2026-12-23`, the approved text. It is the same
text as `2026-12-23-draft`, and `GET /api/cloud/family/consent-notice` reports its status as
`reviewed`. Consents recorded under the draft versions (staging tests only) keep their version.

**Health.md wording (27 December 2026).** On a Health.md host (cloud.healthmd.app) the same notice
names Health.md Cloud, support@healthmd.app and https://healthmd.app/privacy-policy.html instead of
myself.md (`noticeFor('healthmd')`; docs/cloud/hosts.md, "Parental notice per host"). It is version
`2026-12-27-healthmd`, served as `draft_pending_legal_review` until the lawyer has reviewed this
wording too; a consent on that host must name that version. The same day the owner decided that
the Health.md wording names only Health.md: "Two separate choices" and "What we collect" leave out
Whereday and screentime.md. That text is version `2026-12-27b-healthmd`. No consent in production
named `2026-12-27-healthmd` when it was replaced (the table had no consents at all), and the server
accepts only the current version, so no record names the earlier Health.md text.

#### Your consent for your child’s data (version `2026-12-23`)

**Why we’re asking.** The law asks us to get a parent or guardian’s consent before we store or share data from a child under the age of digital consent where they live (13 in the US and UK, 13 to 16 in the EU). Until you consent, we don’t store anything [child]’s apps send, and nothing of theirs is shared.

**Two separate choices.** Storing: [child]’s apps (Health.md, Whereday, screentime.md) can upload to myself.md Cloud. Sharing: [child]’s data can be shared with people you choose. You can agree to storing without sharing. Without storing, their apps can’t upload. Without sharing, nothing is shared, not even by you.

**What we collect.** Only what [child]’s connected apps upload: health records from their phone or watch (for example steps, sleep, heart rate and workouts, and any other health category their device holds, including sensitive ones), places and visits if they use Whereday, and screen time if they use screentime.md. We also keep the name they choose, and the birth month and country you gave us, to know when they reach the age of digital consent. We delete the birth month and country at that age.

**Why we collect it.** To keep [child]’s data safe in one place so they can see it, and so it can be shared only as you choose. We don’t use it for advertising, we don’t sell it, and we don’t use it to build profiles for anyone else.

**Who can see it.** [child] can see their own data. Other people see only what is shared with them: you choose who, which categories and which dates, and you can stop any share at any time. A child can only receive shares from their own family. AI assistants that someone connects to their own myself.md account can read what is shared with that person. [child]’s own AI assistants can’t read anything until [child] reaches the age of digital consent. Our providers process the data only to run the service: Cloudflare hosts and stores it (data of children in the EU is stored in the EU), and Stripe handles the card check below.

**How we check it’s you: a refunded card check.** To confirm that an adult is consenting, we charge 0.50 (US dollars, or euros in the EU) to your card on Stripe’s secure page and refund it right away. Your bank may show both the charge and the refund. We never see your card number: we keep only that the check succeeded, when, and a Stripe reference.

**Changing your mind.** On the Family page you can withdraw either consent at any time. Withdrawing storing stops all further uploads. Withdrawing sharing stops every share of [child]’s data at once. Withdrawing doesn’t delete what is already stored: you can do that separately.

**Seeing and deleting [child]’s data.** On the Family page you can delete [child]’s data: all of it, by dates, or by app. A deletion is permanent and also removes it from every share. To get a copy of what we hold about [child], email support@myself.md from your account’s email address.

**How long we keep it.** Until you or [child] delete it, or the account is deleted. When [child] reaches the age of digital consent, they take over their own data and sharing, and your consent is no longer needed.

**Contact.** myself.md is run by Isotech LLC, 76-6182 Lehua Rd, Kailua-Kona, HI 96740, USA. Phone (808) 384-1335, email support@myself.md. Our full privacy policy is at myself.md/privacy.

**Not built.** These were recommended by the research but go beyond what we found to be required:

- an age question at every sign-up (open question 3);
- notifying a teen at the consent age that they may withdraw the guardian's consent (EDPB 05/2020
  §7.1 says so, but only where consent is the basis: open question 4);
- a DPIA and written retention and security policies, which are documents for the owner and a
  lawyer, not code.

**Leaving the family.** A child's recorded age stays when they leave or are removed, so
`required` stays true and, with no guardian, nothing is consented. The age is dropped only at the
age of digital consent.

**Actual knowledge after the fact.** A child may be invited as a child after they already uploaded
data. The gate then stops further uploads at once. What to do with the existing data (delete it,
or keep it until consent is verified) is open question 9.

## Questions for the lawyer

Reviewed 23 December 2026: the approval came with no answers passed on. Where the code assumes an
answer, the assumption is noted after the question, so the owner can confirm it with the lawyer.

1. Does a purchase on the guardian's App Store or Play account count as COPPA's
   payment-transaction method, or do we need our own confirmation charge or an ID check?
2. Is sharing within the family, or to people the owner chooses, a COPPA "disclosure"? Is it
   "integral to the service" (312.5(a)(2))?
3. Does the family feature make the service "directed to children" (mixed audience)? If so, an
   age screen at every sign-up would be required.
4. Does the national Art. 8 age govern Art. 9(2)(a) explicit consent by a child? Does any member
   state set its own rule under Art. 9(4)?
5. Who is the controller for a child's data in a family: us alone, or the guardian too?
6. Is a DPIA mandatory? Do we need an EU/UK representative (Art. 27)?
7. Do the state app-store laws (Texas, Utah, Louisiana, Alabama) and Apple's age-range signals
   create actual knowledge or new duties for our apps?
8. Washington MHMDA: who consents for a minor?
9. A child who uploaded before we knew their age: may we keep the data while consent is sought, or
   must we delete it?
10. Verify every national Art. 8 age in `core/consent-age.js` against primary text.
11. Does a confirmation charge that we refund at once satisfy 312.5(b)(2)(ii)? Is it also an
    acceptable verification of parental responsibility under GDPR Art. 8(2) for an EU guardian?
    (Question 1 still covers App Store and Play purchases.)
12. Is the draft notice complete for 312.4(c)(1) and (d), and for GDPR Art. 12–13? Is answering a
    guardian's request for a copy by email enough for review (312.6(a)(3)), or do we need it in
    the product?

### What the code assumes until the lawyer answers

| #   | The code today                                                                                               | If the answer differs                     |
| --- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| 1   | A store purchase is not consent: only the refunded card check verifies.                                      | Stricter than needed: nothing breaks.     |
| 2   | Sharing needs its own `disclosure` consent.                                                                  | Stricter than needed: nothing breaks.     |
| 3   | **Not directed to children:** no age question at sign-up. We learn an age only from a guardian's invite.     | An age screen at every sign-up is needed. |
| 4   | **The national Art. 8 age also governs Art. 9(2)(a) explicit consent** (health data).                        | The ages in `core/consent-age.js` change. |
| 5   | We act as the only controller.                                                                               | Documents only (privacy policy, DPIA).    |
| 6   | No DPIA and no Art. 27 representative yet: owner documents, not code.                                        | Owner step before launch.                 |
| 7   | **Apple's age-range signals and state app-store laws aren't read.** They create no knowledge in the code.    | Reading the signal at connect.            |
| 8   | **Washington MHMDA: nothing specific.** The COPPA/GDPR consent covers under-13s only (16 in some EU states). | A consent rule for 13–17 in Washington.   |
| 9   | **Data a child uploaded before we knew their age is kept.** The gate stops further uploads only.             | Deleting it when the child joins.         |
| 10  | The Art. 8 ages in `core/consent-age.js` come from secondary sources.                                        | Corrected ages.                           |
| 11  | **The refunded card check verifies consent in the US and the EU.**                                           | Another method, at least in the EU.       |
| 12  | **A guardian's copy request is answered by email**, not in the product. The notice is the reviewed text.     | A guardian export in the product.         |

## Sources

- 15 U.S.C. 6502: https://www.law.cornell.edu/uscode/text/15/6502
- 16 CFR 312.2 and 312.5: https://www.law.cornell.edu/cfr/text/16/312.2,
  https://www.law.cornell.edu/cfr/text/16/312.5
- Amended COPPA Rule, 90 FR 16918 (22 April 2025):
  https://www.federalregister.gov/documents/2025/04/22/2025-05904/childrens-online-privacy-protection-rule
- FTC, COPPA FAQ: https://www.ftc.gov/business-guidance/resources/complying-coppa-frequently-asked-questions
- FTC, six-step compliance plan:
  https://www.ftc.gov/business-guidance/resources/childrens-online-privacy-protection-rule-six-step-compliance-plan-your-business
- GDPR Art. 8 and 9: https://gdpr-info.eu/art-8-gdpr/, https://gdpr-info.eu/art-9-gdpr/
- EDPB Guidelines 05/2020 on consent:
  https://www.edpb.europa.eu/system/files/documents/files/file1/edpb_guidelines_202005_consent_en.pdf
- EDPB Guidelines 2/2019 on Art. 6(1)(b):
  https://www.edpb.europa.eu/sites/default/files/files/file1/edpb_guidelines-art_6-1-b-adopted_after_public_consultation_en.pdf
- CNIL, consent under 15:
  https://cnil.fr/fr/recommandation-4-rechercher-le-consentement-dun-parent-pour-les-mineurs-de-moins-de-15-ans
- ICO, children and the UK GDPR:
  https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/childrens-information/children-and-the-uk-gdpr/how-do-the-lawful-bases-apply-to-children-s-personal-information/
- ICO, special category data:
  https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/lawful-basis/special-category-data/what-are-the-rules-on-special-category-data/
- Washington RCW 19.373.030: https://app.leg.wa.gov/RCW/default.aspx?cite=19.373.030
- Virginia Code 59.1-578: https://law.lis.virginia.gov/vacode/title59.1/chapter53/section59.1-578/

Some primary pages (ICO, California, parts of the 2025 rule's wording) couldn't be fetched
automatically and were read from summaries. The lawyer should check them.
