# myself.md Cloud: a child's data and the law

**Not legal advice. A lawyer must confirm this before launch or before anyone relies on it.**
Draft of 22 December 2026, written by the sharing and ingest workstreams. Owner: sharing.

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
- **For the lawyer:** 312.5(b)(2)(ii) accepts a payment card "in connection with a monetary
  transaction" that "provides notification of each discrete transaction to the primary account
  holder". We charge and then refund. Two things need confirming: that a refunded charge still
  counts, and that card issuers notify the holder of it (question 11).
- **Placeholder:** the parental consent notice text. The page sends a `notice_version`; the final
  notice (what we collect, why, who sees it, the guardian's rights, contact) needs the lawyer.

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

## Open questions for a lawyer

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
