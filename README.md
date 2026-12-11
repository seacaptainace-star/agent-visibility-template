# AI Agent Visibility

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/cloudflare/templates/tree/main/agent-visibility-template)

<!-- dash-content-start -->

Search is shifting from links to answers. To show up in those answers, your content has to be readable by AI agents and crawlers — in whatever convention each one looks for. This template makes your site visible across **every** agent-discovery surface from a single content store, powered by [Workers AI](https://developers.cloudflare.com/workers-ai/).

**How it works:** the Worker enriches your content once with Workers AI — deriving a clean title, an agent-friendly summary, key points, and topic tags — caches it in [KV](https://developers.cloudflare.com/kv/), then projects that one store onto every surface an agent might request:

- **`/llms.txt`** and **`/llms-full.txt`** — the [llms.txt](https://llmstxt.org) index conventions
- **`/index.json`** — a typed JSON index for structured agents
- **`/<slug>.md`** — clean per-page Markdown, ideal for grounding and citation
- **`/robots.txt`** — explicit directives that welcome named AI crawlers
- **`Content-Signal` headers** — declare how agents may use your content
- **JSON-LD** (`/jsonld`, `/<slug>.jsonld`) — schema.org structured data for classic and AI crawlers
- **Web Bot Auth** _(optional)_ — verify the identity of signed agents (RFC 9421, Ed25519)

The same data, in whichever shape an agent prefers. A bundled UI lets you preview and copy each surface live.

This template ships with sample content so it works the moment you deploy it. Point it at your own pages by editing `src/lib/content.ts`, or POST content to `/api/resources` to enrich it on the fly.

<!-- dash-content-end -->

## Who is this for

- **Anyone who wants to show up in AI answers.** If readers increasingly ask ChatGPT, Claude, or Perplexity instead of clicking a search result, this gives those agents a clean, structured copy of your content to cite.
- **Developers exploring AEO (Answer Engine Optimization).** A working reference for the emerging set of agent-discovery conventions, all in one Worker.
- **Teams who keep getting agent 4xxs.** If bot analytics show AI agents hitting paths they can't read, this is the fix: serve them content they can.

> Looking for a commerce-specific version? See the [`commerce-llms-txt-template`](../commerce-llms-txt-template) for a product-catalog–focused `/llms.txt`. This template is the general, multi-surface counterpart.

## Getting Started

Outside of this repo, you can start a new project with this template using [C3](https://developers.cloudflare.com/learning-paths/workers/get-started/first-worker/) (the `create-cloudflare` CLI):

```bash
npm create cloudflare@latest -- --template=cloudflare/templates/agent-visibility-template
```

A live preview is generated for every pull request via the Deploy to Cloudflare button above.

## Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Create a KV namespace and add its ID to `wrangler.jsonc` (replace the example namespace ID):

   ```bash
   npx wrangler kv namespace create VISIBILITY_CACHE
   ```

3. Set your site identity in `wrangler.jsonc` under `vars` (`SITE_NAME`, `SITE_DESCRIPTION`).

4. (Optional) To use the runtime write API, set an admin secret — the
   `POST` routes are disabled until you do:

   ```bash
   npx wrangler secret put ADMIN_TOKEN
   ```

5. Run locally:

   ```bash
   npm run dev
   ```

6. Deploy:

   ```bash
   npm run deploy
   ```

## After it deploys

The Worker is live immediately with the bundled sample content — no data source
required. Visit the root URL for the surface explorer UI, then check the live
agent surfaces:

- `https://<your-worker>/llms.txt` and `/llms-full.txt`
- `https://<your-worker>/index.json`
- `https://<your-worker>/getting-started.md` (any sample slug)
- `https://<your-worker>/robots.txt`

The first request to a surface enriches the content with Workers AI and caches
it; subsequent requests are served from KV. Replace the sample content (see
[Adding your own content](#adding-your-own-content)) to make it yours.

## Configuration

All configuration lives in `wrangler.jsonc` under `vars`:

| Variable               | Description                                                   | Default                                    |
| ---------------------- | ------------------------------------------------------------- | ------------------------------------------ |
| `SITE_NAME`            | Your site's name, shown across every surface                  | `Acme Docs`                                |
| `SITE_DESCRIPTION`     | One-line description for agents                               | _(sample)_                                 |
| `AI_MODEL`             | Workers AI model used for enrichment                          | `@cf/meta/llama-3.3-70b-instruct-fp8-fast` |
| `ENRICHMENT_CACHE_TTL` | Seconds to cache enriched records in KV                       | `3600`                                     |
| `CONTENT_SIGNAL`       | Content-Signal policy (emitted in robots.txt and as a header) | `ai-input=yes, search=yes, ai-train=no`    |
| `ENABLE_WEB_BOT_AUTH`  | Expose the optional agent-identity surface                    | `false`                                    |

Secrets (set with `npx wrangler secret put <NAME>`, never committed):

| Secret        | Description                                                                                                                            |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `ADMIN_TOKEN` | Bearer token required by the mutating API routes (`POST /api/resources`, `POST /api/refresh`). While unset, those routes return `401`. |

## Adding your own content

**Option A — edit the source:** replace the entries in `src/lib/content.ts` with your own pages (`slug`, `url`, optional `title`, and `body` as HTML or Markdown), then redeploy.

**Option B — POST at runtime:** with `ADMIN_TOKEN` set, send content to the API and it's enriched and added immediately:

```bash
curl -X POST https://your-worker.workers.dev/api/resources \
  -H "authorization: Bearer $ADMIN_TOKEN" \
  -H "content-type: application/json" \
  -d '{"slug":"about","url":"https://example.com/about","title":"About","body":"<h1>About us</h1>..."}'
```

Slugs must match `^[a-z0-9-]{1,63}$`, `url` must be `http(s)`, bodies are capped
at 100 KB, and the store holds up to 100 resources. Call `POST /api/refresh`
(also authenticated) to clear the cache and re-enrich from source.

## Endpoints

| Method | Path                                  | Description                                                  |
| ------ | ------------------------------------- | ------------------------------------------------------------ |
| GET    | `/llms.txt`                           | llms.txt index (Markdown)                                    |
| GET    | `/llms-full.txt`                      | Full content inlined (Markdown)                              |
| GET    | `/index.json`                         | Typed JSON index                                             |
| GET    | `/:slug.md`                           | Per-page Markdown                                            |
| GET    | `/:slug.jsonld`                       | Per-page schema.org JSON-LD                                  |
| GET    | `/jsonld`                             | Site-level schema.org JSON-LD                                |
| GET    | `/robots.txt`                         | AI-bot directives                                            |
| GET    | `/api/site`                           | Site config + surface list (used by the UI)                  |
| GET    | `/api/resources`                      | Enriched resources as JSON                                   |
| GET    | `/api/resources/:slug`                | A single enriched resource                                   |
| POST   | `/api/resources`                      | Enrich and add/replace a resource _(requires `ADMIN_TOKEN`)_ |
| POST   | `/api/refresh`                        | Clear the enrichment cache _(requires `ADMIN_TOKEN`)_        |
| GET    | `/.well-known/web-bot-auth/directory` | Trusted agent keys _(if enabled)_                            |
| POST   | `/api/identity`                       | Verify a signed agent request _(if enabled)_                 |

## Voting API (Netlify)

When deployed on Netlify, a Netlify Function at `netlify/functions/votes.mts`
serves a small voting API backed by Netlify Database. The tables are defined in
`prisma/schema.prisma`:

- `clients`: the PR firm's paying customers, created in the
  [admin portal](#admin-portal).
- `client_members`: which Identity users can see a client's campaigns, and at
  what access level (`viewer` or `analyst`).
- `campaigns`: one poll. Each belongs to a client (`client_id`) and has a
  `name` (the question), a `status` (`draft`, `live` or `closed`) and
  `metadata` JSON for custom branding. The older `manager_id` column is kept
  but no longer used for access.
- `options`: the choices in a campaign. Every option belongs to exactly one
  campaign and has a `title`, a `position` (display order) and `metadata`
  JSON (see below).
- `votes`: one row per user per option. The `(user_id, option_id)` primary
  key rejects duplicate votes. `created_at` records when the vote was cast
  (it is empty for votes cast before timestamps were added).

Every request names a campaign, so votes never cross between clients. This API
is public, so **it never returns vote counts, shares or totals**: showing
running results to voters would sway the votes still to come. Results are only
available to signed-in clients through the [client dashboard](#client-dashboard).

| Method | Path                                    | Description                                                                 |
| ------ | --------------------------------------- | --------------------------------------------------------------------------- |
| GET    | `/api/votes?campaignId=<id>`            | The campaign (name, status, branding) and its options in their set order, no counts |
| GET    | `/api/votes?campaignId=<id>&userId=<id>` | Same, plus `votedOptionIds`: the options in it that user has voted for     |
| POST   | `/api/votes`                            | Register a vote: `{ "campaignId": 1, "userId": "abc", "optionId": 1 }`      |

Responses:

- `201`: vote saved. Returns the vote only.
- `400`: `campaignId` or `optionId` is not a positive integer, or `userId` is missing, empty or over 200 characters.
- `403`: the campaign is closed (`POST`, error `campaign_closed`).
- `404`: the campaign doesn't exist or is a draft, or the option isn't part of that campaign. Signed-in admins can `GET` a draft to preview it.
- `409`: that user already voted for that option.

### Option and campaign metadata

Each option's `metadata` column (`JSONB`, defaulting to `{}`, never null) holds
whatever a client needs on its choices without a schema change, such as
candidate parameters, policy tags or branding attributes. The voting page reads
it on every load and renders these keys:

```json
{
	"description": "Leans into slow travel and multi-day routes.",
	"candidate": { "party": "Independent", "district": "4", "incumbent": true },
	"policyTags": ["housing", "transit"],
	"branding": {
		"color": "#c2552d",
		"imageUrl": "https://example.com/a.png",
		"imageAlt": "Portrait of the candidate"
	}
}
```

- `candidate` can hold any keys. Each one is shown as a labelled value (`bestFor`
  and `best_for` both display as "Best for"). Text, numbers, booleans and lists
  of these are shown; nested objects are skipped. Up to 8 are shown.
- `policyTags` is a list of strings (a comma-separated string also works). Up
  to 8 are shown as tags, with duplicates removed.
- `branding.color` adds a small colour swatch next to the option.
  `branding.imageUrl` shows a thumbnail next to the option.

A campaign's `metadata` carries the client's gray-label branding:

```json
{
	"client": "Larkspur Outdoor Co.",
	"tagline": "Four slogans are on the shortlist.",
	"accentColor": "#c2552d",
	"branding": { "logoUrl": "https://example.com/logo.svg", "fontFamily": "Georgia" },
	"disclosure": "Commissioned by the Riverside Herald."
}
```

`client`, `tagline` and `accentColor` can also be set inside `branding` (with
`branding.name` for the client), which takes precedence. `fontFamily` must name
a font the page already loads or the visitor has installed. `disclosure` is
added to the note at the bottom of the poll.

Some rules keep branded polls credible and keep each client's poll separate
from the others:

- Branding changes the look, never how options are presented. Option colours
  only show as a swatch; selection and vote marks always use the campaign
  accent, so every option is presented the same way. The footer always states
  that results aren't shown and every vote counts the same, and branding can
  add to that note but can't replace it. The dashboard's charts use one fixed
  colour, never a client's branding.
- Metadata is untrusted input. Colours must be hex (`#abc` or `#aabbcc`),
  images must be `https://` URLs or same-site paths, and font names are limited
  to plain characters. Anything else is ignored. Text is never rendered as
  HTML, and images that fail to load are hidden. Images are requested without
  a referrer.
- Branding is applied as CSS variables on that campaign's board only, so it
  can't leak into another board or the rest of the page.
- Anonymous voter ids are kept per campaign, so a visitor's votes in different
  clients' campaigns can't be linked through a shared id. (A browser that used
  the earlier shared id keeps it for the first campaign it opens after the
  change.) If you pass your own `userId`, choose whether to scope it per
  campaign yourself.
- Other keys are ignored by the page but are still returned by `GET
  /api/votes`, which is public. Don't put private data in either metadata
  column.

### Voting page

Each campaign's poll has its own page at `/vote/<campaignId>`. That URL is
the link to share: opening it goes straight to the campaign's poll. The page
shows only the options and the vote button (plus a "Your vote" mark on the
visitor's own picks), never counts, percentages or which option is ahead.

| URL | What it shows |
| --- | --- |
| `/vote/<id>` | The poll for campaign `<id>` (the canonical, shareable URL) |
| `/vote` | Redirects to `/vote/1`, the demo campaign |
| `/vote?campaignId=<id>` | Older link format, redirects to `/vote/<id>` |
| `/vote/abc`, `/vote/0` | An "isn't a campaign id" message |
| `/vote/<unknown id>` | A "campaign doesn't exist" message |

Routing happens in the browser (`src/react-app/router.tsx`), so moving between
the home page and a poll doesn't reload the page, and back/forward work. Deep
links work on Netlify because `_redirects` serves `index.html` for any path
that isn't a file. The page title is set to the campaign's name and client. The poll page has no
share button on purpose: participants reach a ballot only through a direct
link, and distributing those links stays with the paying client or
administrators.

The page is a thin wrapper around a reusable component:

```tsx
import VotingBoard from "./voting/VotingBoard";

<VotingBoard campaignId={42} />;
// Optional: userId="..." when your app knows who the user is,
// pollIntervalMs={30000} to change how often the poll refreshes.
// onCampaignChange={(campaign) => …} to react when the campaign loads.
```

The component loads the campaign from `GET /api/votes` and refreshes it every
30 seconds while the tab is visible, so new options and votes cast in another
tab show up. Without a
`userId` prop, each browser gets an anonymous id kept in `localStorage`, and the
options that id has already voted for are highlighted and locked. Submitting
sends `{ campaignId, userId, optionId }` to `POST /api/votes`. A `(userId,
optionId)` pair that is already stored is never sent again, double-clicks send
a single request, and a `409` from the API (for example a vote cast in another
tab) just marks the option as voted. Branding and option details come from
metadata, as described above.

A migration seeds a demo campaign (id 1, "Larkspur Outdoor Co.") with four
options so the page works on a fresh database, and a later one adds example
candidate parameters, tags and colours to its options. Delete that campaign when you
no longer need it; its options and votes are removed with it.

## Client dashboard

The results of each campaign are on a login-protected dashboard for the
clients who pay for the polls and for the firm's administrators:

| URL | What it shows |
| --- | --- |
| `/dashboard` | The campaigns the signed-in user can see, with headline numbers. A client with a single campaign goes straight to it |
| `/dashboard/<id>` | Full results for campaign `<id>` |
| `/dashboard/admin` | The [admin portal](#admin-portal) (admins only) |

For each campaign it shows total votes, unique voters, votes per voter, votes
in the last 24 hours and 7 days, the time of the last vote, every option
ranked by votes with its share of votes and share of voters, how many options
each voter backed, and votes per day for the last 14 days (UTC). The numbers
refresh every 30 seconds. The results table can be downloaded as CSV, and
analysts and admins can also download a vote-level export: one row per vote
with its time, the option and a pseudonymous voter id. The pseudonym is
derived per campaign, so rows from one voter can be grouped but the id stored
in their browser isn't revealed and the same voter can't be matched across
campaigns.

The data comes from `netlify/functions/dashboard.mts`:

| Method | Path | Description |
| ------ | ---- | ----------- |
| GET | `/api/dashboard/campaigns` | The campaigns the signed-in user can see, with totals |
| GET | `/api/dashboard/campaigns/<id>` | Full metrics for one of those campaigns |
| GET | `/api/dashboard/campaigns/<id>/export` | Every vote as CSV (analysts and admins; others get `403`) |

**Access.** Users log in with Netlify Identity (email and password, invite
only). Every request is checked on the server from the Identity session
cookie (`netlify/lib/access.mts`):

| Who | Sees |
| --- | --- |
| Not logged in | Nothing: `401`, and the dashboard shows the login form |
| Identity role `admin` | Every client and campaign, plus the admin portal |
| `analyst` member of a client | That client's campaigns: results, charts, results CSV and the vote-level export |
| `viewer` member of a client | That client's campaigns: results, charts and the results CSV |

Any campaign id the user can't see returns the same `404` as a missing one,
so the API doesn't reveal which campaigns exist. The admin role is
re-confirmed with the Identity admin API on every request, so removing it (or
deleting the account) takes effect immediately rather than when the session
token expires.

Password resets work from the "Forgot your password?" link on the login form.
Login runs only on Netlify deploys (Netlify Identity doesn't run under `netlify
dev` or plain `vite`).

## Admin portal

Admins manage everything from `/dashboard/admin`, served by
`netlify/functions/admin.mts`. Every admin API request re-checks the admin
role, and requests that change data must come from a page on this site and
send JSON.

- **Clients**: onboard a client (optionally inviting its main contact with
  viewer or analyst access in the same step), edit its details and admin-only
  notes, and delete it once it has no campaigns.
- **People & access**: invite people by email (Identity sends the invite),
  re-send pending invites, grant or change a person's access to each client,
  make someone an admin or remove the role, and delete accounts. You can't
  remove your own admin role or delete your own account.
- **Campaigns**: create a campaign for a client with its options, then
  configure it:
  - publishing status: `draft` (hidden from the public; admins can preview the
    poll), `live` (open for votes) or `closed` (visible, no new votes);
  - the question and which client it belongs to;
  - branding (client name, intro, accent colour, logo, heading font,
    disclosure) with a preview, or the raw metadata JSON;
  - options: add, edit (description, tags, details, swatch colour, image),
    reorder and delete;
  - duplicate as a new draft, reset all votes, or delete the campaign.

**First admin.** The first admin has to be set up by hand: invite yourself
from Netlify Identity, accept the invite, then add the `admin` role to your
user in Identity. Everyone after that can be onboarded from the portal.

**Existing data.** The migration that added clients filed every existing
campaign under a client named after its branding (`metadata.client`), so the
demo campaign belongs to "Larkspur Outdoor Co.". Anyone who was linked to a
campaign through `manager_id` became an `analyst` member of its client.

## Caching

Enrichment is the expensive step (one Workers AI call per page), so results are
cached in KV under a single key and reused until `ENRICHMENT_CACHE_TTL` expires
(default 1 hour). A `POST /api/resources` enriches only the new/changed page and
updates the cache in place; `POST /api/refresh` clears the cache so the next
read re-enriches from source. If Workers AI is briefly unavailable, the Worker
falls back to deterministic enrichment and caches that degraded result for only
60 seconds so a transient outage can't poison your surfaces for the full TTL.

## Known limitations

- **Enrichment runs on the request path.** The first request after a cold cache
  enriches all pages inline, so it's slower than cached reads. For large sites,
  move enrichment to a [Queue](https://developers.cloudflare.com/queues/) or a
  scheduled [Cron Trigger](https://developers.cloudflare.com/workers/configuration/cron-triggers/).
- **The store lives in two KV keys** and is capped at 100 resources / 100 KB per
  body to stay well within KV limits. For larger catalogs, switch to one KV key
  per resource (or D1) and add pagination.
- **KV is eventually consistent.** After a `POST`, a surface read in another
  region may briefly serve the previous version.
- **Runtime writes use KV read-modify-write.** The mutating API is intended for
  lightweight admin updates. Avoid concurrent writes; for high-volume or
  multi-writer workflows, serialize writes through a Durable Object or move the
  store to D1.
- **Web Bot Auth is a minimal reference** (see below), not a hardened
  implementation — review the current drafts before relying on it.

## Optional: Web Bot Auth (agent identity)

Everything above is about making content **readable**. Web Bot Auth is a
different axis — letting a well-behaved agent prove **who it is** with signed
requests ([RFC 9421](https://www.rfc-editor.org/rfc/rfc9421), Ed25519). It's
off by default. Set `ENABLE_WEB_BOT_AUTH=true` to expose a key directory at
`/.well-known/web-bot-auth/directory` and a verification endpoint at
`/api/identity`. Replace the sample keys in `src/lib/web-bot-auth.ts` with the
keys of agents you actually trust, and review the latest Web Bot Auth drafts
before relying on it in production.

## Testing

```bash
npm test
```

The test suite seeds the KV cache before hitting the public surfaces, so it can
run locally without making Workers AI requests.

## License

See the repository [LICENSE](../LICENSE).
