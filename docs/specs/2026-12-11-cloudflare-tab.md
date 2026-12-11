# A Cloudflare tab: the project's domain, DNS, R2 and deployments

Asked: "a Cloudflare page to manage the domain name linked to a project, manage the DNS, R2 buckets, well, whatever we
can and whatever would be cool to have in AVA Code".

## What

A project view, **Cloudflare**, beside Railway, with the brand's mark (Simple Icons). It is listed only when the
project resolves a Cloudflare integration (its own or the global one) or already has a zone saved. Five sections,
switched by a segmented control under the zone's header (which also changes the zone), each on plates:

1. **Overview**: the zone's status, plan, name servers, SSL/TLS mode, the registrar's expiry when the token can read
   it, requests, bandwidth, cached share and threats over 24 hours or 7 days (a sparkline each), purge the cache
   (everything, or a list of URLs) behind a confirmation, and three switches: Always use HTTPS, Development mode,
   the SSL/TLS mode. Page rules are counted. A link opens the zone in Cloudflare's dashboard.
2. **DNS**: the records (type, name, content, proxied, TTL), a search, add and edit in a dialog, delete behind a
   confirmation, the proxied cloud as a toggle on the row.
3. **R2**: the account's buckets (location, created, objects and size from the analytics when the token reads them),
   create a bucket, browse a bucket (folders by `/`, size, date, 100 per page with "Load more"), upload by dropping
   files on the list (or a button), download to `~/Downloads`, delete behind a confirmation, copy an object's public
   URL when the bucket has an r2.dev or custom domain.
4. **Workers & Pages**, read-only: the account's Pages projects (those on the zone first), their last deployment's
   status, branch and commit; the Workers on the zone's routes and custom domains, their routes and last change. Each
   links to the dashboard.

## Auth

The project's Cloudflare integration key, `CLOUDFLARE_API_TOKEN` (the catalog's), resolved as the terminals resolve
it: the project's own, else the global one (`integrations::resolved_key`). It is read from `~/.ava/config.json` on
each call and sent as a bearer token; it is never stored elsewhere nor logged. Without one, the tab says so and opens
Settings › Integrations of the project, listing the permissions to give the token.

| Permission                                                | For                                           |
| --------------------------------------------------------- | --------------------------------------------- |
| Zone › Zone › Read                                        | the zones, the match, the overview            |
| Zone › Zone Settings › Edit                               | SSL/TLS mode, Always use HTTPS, Dev mode      |
| Zone › DNS › Edit                                         | the records                                   |
| Zone › Cache Purge › Purge                                | purging                                       |
| Zone › Analytics › Read                                   | the traffic charts                            |
| Zone › Page Rules › Read                                  | the page rules count                          |
| Zone › Workers Routes › Read                              | Workers on the zone                           |
| Account › Workers R2 › Edit                               | buckets and objects                           |
| Account › Workers Scripts › Read, Cloudflare Pages › Read | Workers & Pages                               |
| Account › Registrar › Read                                | the expiry (domains registered at Cloudflare) |

A missing permission costs its part only: the call answers "The Cloudflare token cannot … : give it …".

## Which zone

`Project.cloudflare_zone_id` (`#[serde(default)]`), set from the zone picker in the tab's header ("Change zone").
Unset, the zone is found from the project's hosts (its website, and services named like a domain): the zone whose name
is the host or a parent of it, the longest one winning (`match_zone`, tested). A matched zone is shown with "Matched
from the website" and kept only when the user picks one.

## Endpoints (api.cloudflare.com/client/v4)

- `GET /zones?per_page=50&page=n`, `GET /zones/{id}`
- `GET|PATCH /zones/{id}/settings/{ssl|always_use_https|development_mode}`, `GET /zones/{id}/pagerules`
- `GET /accounts/{acc}/registrar/domains/{name}` (expires_at, auto_renew)
- `POST /graphql`: `viewer.zones.httpRequests1hGroups` (24 h) or `httpRequests1dGroups` (7 days), sums of requests,
  cachedRequests, bytes, threats; `viewer.accounts.r2StorageAdaptiveGroups` (objectCount, payloadSize by bucket)
- `POST /zones/{id}/purge_cache` (`purge_everything` or `files`)
- `GET /zones/{id}/dns_records?per_page=500&page=n`, `POST`, `PATCH /{record}`, `DELETE /{record}`
- `GET /accounts/{acc}/r2/buckets` (cursor), `POST` to create, `GET …/domains/managed` and `…/domains/custom`
- `GET /accounts/{acc}/r2/buckets/{b}/objects?prefix&delimiter=/&per_page=100&cursor`, `GET|PUT|DELETE …/objects/{key}`
- `GET /accounts/{acc}/pages/projects`, `GET /zones/{id}/workers/routes`,
  `GET /accounts/{acc}/workers/domains?zone_id`, `GET /accounts/{acc}/workers/scripts`

## Decisions

- One Rust module, `cloudflare.rs`, with the envelope and errors read in one place (`read_envelope`, tested on
  recorded answers); the GraphQL answers are read likewise. No new dependency.
- The account of R2 and Workers is the zone's account; with no zone, the token's first account.
- Uploads go through the backend as base64 (files from the webview: AVA turns off Tauri's native drop), up to 100 MB
  each; Cloudflare's single PUT takes up to 300 MB.
- Deleting a bucket, editing Workers or Pages, and anything that costs money stay out: the dashboard is a click away.
- The browser demo (`lib/sampleCloudflare.ts`): Halden Store has the Cloudflare integration and the `halden.dev` zone,
  matched from `store.halden.dev`.

## Left (ideas)

- Firewall events and WAF custom rules; Bot Fight Mode; Under Attack mode as a switch.
- Email Routing addresses; Turnstile widgets; D1 databases and KV namespaces of the account.
- Registering a domain, transfers, auto-renew as a switch.
- Bucket CORS and lifecycle rules, deleting a bucket, presigned URLs, multipart uploads past 100 MB.
- Workers' logs (tail) and Pages' build logs in a terminal tab; deploying from AVA through Wrangler.
- Zone matching from Railway's custom domains, once Railway's services are known by host.
