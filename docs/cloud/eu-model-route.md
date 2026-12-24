# A model for EU accounts: proposal

> **Paused** (owner, 24 December 2026) with Ask your data. Weekly insights still need one of these
> routes before they can be offered to accounts whose data is stored in the EU; until then the EU
> block stays and those accounts get none.

From the agents workstream, 23 December 2026. **For the owner to decide.** Nothing here is built, no
cloud account exists, and nothing has been tried. Until the owner picks a route, data stored in the
EU goes to no model ([agents.md](agents.md), "The model").

## Recommendation

**Amazon Bedrock, EU inference profile called from Frankfurt, with Claude Opus 5.5.** AWS says it
shares prompts and answers with the model provider in no mode, and it has the simpler sign-in for a
Worker. Google Cloud's `eu` endpoint is a sound second choice, and the better one if having no AWS
account matters more.

Claude's own API can't do this: it offers only `us` and `global`.

## Comparison

|                         | Amazon Bedrock, EU                                                                                               | Google Cloud (Google managed), `eu`                                                                           |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Where it runs           | Called from Frankfurt: Frankfurt, Stockholm, Milan, Spain, Ireland or Paris                                      | Any region in the EU                                                                                          |
| Opus 5.6, Sonnet 5.6    | Not in the EU yet                                                                                                | Offered. Opus 5.6 requires sharing prompts and answers with Anthropic, so it doesn't fit                      |
| Opus, Sonnet, Haiku 5.5 | Yes                                                                                                              | Yes                                                                                                           |
| Sign-in from a Worker   | A Bedrock API key as a Worker secret, sent as a bearer token. Or signed requests with an AWS access key          | A service account key signs a token request, and the token lasts about an hour. More code, plus a token cache |
| Who sees the content    | "Amazon Bedrock doesn't share your content with model providers under any mode." AWS may keep it to detect abuse | 5.5 models are outside the 30-day abuse log. The page doesn't say whether Anthropic gets anything             |
| Price                   | 10% above the global price                                                                                       | 10% above the global price                                                                                    |

At the direct API's prices plus 10%, Opus 5.5 would cost about $4.40 per million input tokens and $22
per million output tokens, against $4 and $20. I found no EU price list for the 5.5 models at either
company, so confirm it in the console.

## What to know first

- **Don't start requests in London or Zurich.** The EU profile adds those cities, which are outside
  the EU, only for requests that start there. The code should fix Frankfurt.
- **Bedrock API keys:** AWS recommends long-lived ones only for trying things out. For launch, use
  signed requests from a user that may call only this one model.
- **EU accounts would get Opus 5.5 while others get 5.6.** Quality needs its own measurement.
- **The Worker itself:** a Worker runs near whoever calls it, and the weekly queue can run anywhere.
  To keep the whole path in the EU, the call should be made from a Durable Object in the EU
  jurisdiction, like the store.
- **For the lawyer:** whether EU inference at a US company is enough, the data processing terms, and
  AWS's abuse detection.

## What the EU route needs in the code

The interface (`provider`, `ask`) stays as it is. About one small PR:

1. `worker/cloud/bedrock.js` beside `claude.js`: same request, model `eu.anthropic.claude-opus-5-5`.
   Neither cloud supports `fallbacks`, so a refused question fails or is retried by our code.
2. In `model.js`: `eu: { takes: ['eu', 'us'] }`, and the EU provider in `modelFor`. An EU account
   could then use what US relatives share. A US account still couldn't use an EU relative's data,
   unless those questions are sent to the EU model too.
3. `provider` becomes "Amazon Web Services" for these accounts, so the one-time permission, the page
   and the privacy policy name the right company.
4. Its own staging and production secrets, and synthetic EU accounts in the isolation tests.

## Needed from the owner

Pick a route. Then: an account at that cloud, access to the model there, and a key for staging.

## Sources, read 23 December 2026

- Anthropic: [data residency](https://platform.claude.com/docs/en/manage-claude/data-residency),
  [Bedrock](https://platform.claude.com/docs/en/build-with-claude/claude-on-amazon-bedrock-legacy),
  [Google Cloud](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed)
- AWS: [Opus 5.5 model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-opus-5-5.html),
  [data retention](https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html)
- Google: [data governance](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/data-governance)

Anthropic's page also lists Ireland and Stockholm as single-region endpoints on Bedrock's newer
`bedrock-mantle`. AWS's model cards show none in the EU for the 5.5 models, so this relies on AWS.
