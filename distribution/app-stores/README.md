# Store artwork

Run `npm run app-stores:build` to produce the complete en-US asset package in `.local/store-redesign/final/` and `.local/store-redesign/myself-md-store-assets.zip`. Open the generated `index.html` gallery to inspect every file. See [UPLOAD.md](UPLOAD.md) for sizes, upload order, optional slots and source provenance.

The package includes iPhone, iPad, Watch, Android phone and Android tablet screenshots; matching Apple and Google icons of the myself.md mark; Google feature artwork and a product video; Apple creative images, motion loops, a genuine app preview and purchase promotional images; event artwork templates; draft listing copy, accessible image descriptions and a dimension/hash manifest. Event templates require a real qualifying event before submission. The Google product video requires a separately authorized YouTube upload.

Apple iPhone and iPad screenshot sets now use four full-screen native captures each, without editorial portraits, device frames or marketing copy. The large iPhone set fits the original captures proportionally to its required dimensions. This replaces the rejected Apple artwork described in the historical submission below.

Since 25 December 2026 the remaining marketing compositions use the web app's look: the three-strand mark from `core/brand-mark.js`, its near-black background and dot grid, Geist, and one accent per source (orange Health, blue Screen time, lime Location). The stippled portrait is retired. Pulse, dial and trail are decorative illustrations without measurements, personal records or actual geography. Android tablet images contain actual responsive app UI without marketing overlays.

Rendering validates PNG dimensions/channels and file limits, plus MP4 resolution, codec, pixel format and duration. `-- --stills` skips the rendered motion assets. `-- --reuse` retains existing rendered files and revalidates them while rebuilding metadata and the ZIP; use it only when visual source has not changed. The smaller earlier editorial draft remains available through `npm run app-stores:render` in `.local/store-redesign/editorial/`.

Building does not upload or submit anything. The owner subsequently authorized submission; see [SUBMISSION.md](SUBMISSION.md) for current review receipts and pending steps.

## Where the mark goes

`npm run brand:render` redraws every icon from `core/brand-mark.js`; `npm run app-stores:build` and `npm run product-hunt:render` redraw the listing artwork.

| Place                                  | Item                                                       | Needs                                                              |
| -------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------ |
| App Store                              | App icon (iPhone, iPad, Watch)                             | New app build                                                      |
| App Store                              | Header, search and universal artwork; purchase images      | Metadata; Apple reviews it with the version                        |
| App Store                              | iPhone, iPad and Watch screenshots, app preview            | Nothing: full-screen app captures with no logo (guideline 2.3.3)   |
| Google Play                            | Launcher and themed icon                                   | New app build                                                      |
| Google Play                            | Store icon, feature graphic, phone screenshots 1–8         | Metadata; Google reviews it. Recheck the AI labels in Play Console |
| Google Play                            | Tablet screenshots                                         | Nothing: app captures with no logo                                 |
| Google Play / YouTube                  | Product video                                              | New YouTube upload, then a new listing URL                         |
| ChatGPT, Claude, Cursor, Gemini, Cline | Icon in the submitted package or public package repository | Metadata: new package or portal upload                             |
| MCP Registry, Grok, Vercel, mcpservers | Icon address `https://myself.md/dashboard/favicon.png`     | Nothing here: changes with the production website deploy           |
| Product Hunt (draft)                   | Thumbnail and gallery                                      | Metadata                                                           |

Android's launch screen still shows Expo's placeholder grid: the app has no `expo-splash-screen` package, and the `splash` setting in `app.json` has no effect without it.

## Earlier 22 October 2026 submission

Apple replacement submission `45fe2414-48f0-4ba7-974d-bd7ec684fb5b` was Waiting for Review with all five original review items reattached. Its four iPhone images, iPad image and retained Watch capture reported COMPLETE delivery. These are the earlier graphics, not this package.

The Google listing editor contained an earlier portrait icon, feature graphic and four screenshots, with its AI asset declaration awaiting the owner's explicit choice. Those revised Google assets had not been submitted; the existing production review remained in progress. Upload and submission receipts are retained in `.local/store-redesign/`.
