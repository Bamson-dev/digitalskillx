# Grow Sales Pages (Part 2) and Listing Fixes (Part 3)

Branch `feat/grow-sales-pages`, built on main `f9fb506`.
No production database was edited. Everything below is code fallbacks
plus a live admin audit page.

## Part 2: automatic /p/[slug] sales pages

Before: `/p/[slug]` only served imported landing pages. Published
paid products had no sales page of their own. Store, lesson and
completion offers linked straight to checkout. Funnel emails linked
only to checkout.

After:

- Every published paid course and active paid digital product in the
  funnel catalog gets `/p/[slug]` automatically, no setup per
  product. Slug is the title slug plus an 8 character id suffix, for
  example `/p/ai-ads-automation-masterclass-11111111`. The suffix
  keeps the link resolving after a title edit, and a bare product id
  also resolves.
- An imported landing page with the exact slug still wins, unchanged,
  so existing imported pages keep their URLs.
- Page sections, all from real product data: headline, sub headline,
  problem (the product description), what is inside (learning
  outcomes plus module and lesson titles, with real module and lesson
  counts), who it is for (from outcomes, category and tags), FAQs,
  and price with buy button at the top and bottom.
- Guarantee appears only when it already exists word for word in the
  data: published sales page offer guarantee, a guarantee section, or
  a guarantee sentence in the description. It prints verbatim, once.
  No guarantee in the data means no guarantee block and no guarantee
  FAQ.
- Price uses `lib/funnel` pricing (`quotePrice`): student price only
  for a signed in student with a paid purchase (40% off, 50% in the
  72 hour launch window), public price for everyone else. Owners see
  a dashboard button instead of a buy button.
- Buy button goes to the DigitalSkillX funnel checkout
  (`/funnel/checkout?product=type:id&surface=...`), so the existing
  order bump and post purchase upsell run exactly as before.
- Copy rules: true facts only, plain Nigerian English, no pidgin, no
  em dash, no emoji, no "not this, but that" framing in generated
  copy. Description text is cleaned of dashes and emoji only.
- Layout: single column, left aligned, left bullets, mobile first.
  Body text is neutral-800 or darker on white and the buy button is
  white on #C00000, both above 4.5:1 contrast. Server rendered, one
  small client component for the pixel and the launch countdown.
- Meta Pixel: same pixel the checkout Purchase event resolves to
  (env `META_PIXEL_ID` through `resolveMetaPixelId`). The page fires
  PageView and ViewContent with the real price in NGN. Purchase still
  fires only after verified payment through the existing checkout
  path. If no pixel id is configured, no script loads. No pixel id is
  hardcoded or changed.
- Links now point to /p where feasible, additive: store card image,
  title and "See what is inside" go to /p (Buy still goes to
  checkout); lesson and completion offers go to /p with their surface
  carried through to checkout; funnel emails keep the checkout button
  and add a "full details" /p link in the footer and text part;
  checkout adds a "See the full details first" /p link. Paid course
  /p URLs are in the sitemap.

## Part 3: listing audit and fallbacks

Before: a listing with no cover showed initials on a pale panel. A
listing with no short description showed a blank blurb. The public
curriculum showed raw lesson titles (including pasted links and
generic import names), raw lesson types, and no lesson lengths.
Lesson lengths with fractional seconds could render like `1:30.5`.
There was no single place to see which listings were incomplete.

After:

- Fallback cover component: product name plus its real subtitle on a
  plain dark panel, colour picked deterministically from the title.
  No stock photos, no invented badges or claims. White text on every
  panel colour passes 4.5:1. Wired through `CourseMediaImage`, so
  cards, store, dashboard, recommendations and /p all use it, with
  subtitle passed from card and store data.
- Description and summary fallbacks from real contents
  (`fallbackSummary`): short description, then first description
  sentences, then "Covers X, Y and Z" from outcomes and contents,
  then category. Nothing true to say means no blurb, never an
  invented one. Used on course cards, store, checkout, completion
  offer and /p metadata.
- Lesson title and length display: raw URL titles and generic import
  titles show as "Lesson N" everywhere the shared helper is used,
  including the public curriculum accordion, which now also shows
  real lesson lengths and readable module headings. Lengths round to
  whole seconds. Missing length hides the length instead of showing
  zero. The funnel catalog no longer puts generic or raw link titles
  into contents lists.
- Admin audit page: `/admin/listings-audit`. Reads live data for
  every published course and active digital product and lists, per
  listing, missing cover, missing description or summary, empty
  contents, generic lesson titles, missing lesson lengths, and which
  fallback now covers it. It writes nothing to the database.
- Prices: never invented. A zero naira price means free by design in
  this catalog, so the audit flags it as "confirm free". A price is
  NEEDS YOU only when the data is inconsistent: a USD price with no
  naira price, or an active digital product priced at zero. Those
  sit in a NEEDS YOU box at the top of the audit page for the owner
  to set in the editor. The live list can only be read from
  production data, so check the audit page after deploy for the
  current names.

## Tests

- `npm run test:grow-sales-pages` (9 tests): slug stability and
  resolution, public vs student price, copy rules, guarantee
  verbatim only, fallback summary, audit NEEDS YOU prices, lesson
  title and length display, wiring contracts.
- `npm run test:student-funnel` and `npm run test:sales-pages` still
  pass. Typecheck clean.
