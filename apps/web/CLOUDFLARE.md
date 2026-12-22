# Cloudflare hosting

carbonhq.sh runs on Cloudflare Workers: the site and the docs each deploy as a worker, and the domain's DNS lives there too. Vercel keeps a copy of both projects as the fallback the domain can switch back to. CBN-330.

| | Cloudflare | Vercel (fallback) |
|---|---|---|
| Site | `carbon-web` worker, through [OpenNext](https://opennext.js.org/cloudflare) | `carbon-web` project |
| Docs | `carbon-docs` worker, `apps/docs/cloudflare-worker.js` | `carbon-docs` project |
| DNS | carbonhq.sh's zone lives here | — |

## Deploy

```bash
pnpm deploy:cloudflare
```

Builds the docs and deploys them, then builds the site pointed at the docs worker and deploys it. Needs `wrangler login` once. It refuses uncommitted changes unless you pass `--allow-dirty`; `--site-only` skips the docs and takes their address from `DOCS_ORIGIN`.

A deploy does not move the domain. It updates `carbon-web.forge-matthieu-pm.workers.dev`, and carbonhq.sh while the domain points at Cloudflare, which is the normal state. A merge to `main` changes nothing live: the install scripts and the download page stay as they were until the next deploy, so deploy after every release.

## Switch the domain

`pnpm domain vercel` moves carbonhq.sh to the fallback; `pnpm domain cloudflare` brings it back.

```bash
pnpm domain status
pnpm domain cloudflare
pnpm domain vercel
```

Only the apex moves; www stays on Vercel, which keeps serving its last deploy and redirects to the apex. A switch is a few API calls and takes seconds; the apex has no address only between one host's record going and the other's arriving. A new Cloudflare custom domain then waits a minute or two on its certificate. The script does not wait for the site: check it yourself once the old answer's 60-second TTL has passed, with `curl -sI https://carbonhq.sh/ | grep -i server` (`cloudflare` or `Vercel`).

**Never chain a switch with anything slow in one secret card.** A card's command is stopped after five minutes, and a run stopped between removing one record and adding the next leaves carbonhq.sh with no address, which resolvers then cache for up to 30 minutes (the zone's negative TTL). That happened on the first test. If it ever does, `pnpm domain vercel` puts the record back.

It needs a Cloudflare API token, created at dash.cloudflare.com → My Profile → API Tokens, with:

- Zone → DNS → Edit, and Zone → Workers Routes → Edit, on carbonhq.sh
- Account → Workers Scripts → Edit

Run it through a secret card so the token never lands in a file or the transcript:

```bash
carbon secret command --purpose "Switch carbonhq.sh" --field CLOUDFLARE_API_TOKEN -- pnpm domain cloudflare
```

## Secrets

`RESEND_API_KEY`, `RESEND_NEWSLETTER_SEGMENT_ID` and `RESEND_WELCOME_TEMPLATE_ID` live on the worker itself, so deploys keep them. Vercel will not hand them back, so set them by hand, once and again when one changes:

```bash
carbon secret command --purpose "Store the site's Resend secrets on Cloudflare" \
  --field RESEND_API_KEY --field RESEND_NEWSLETTER_SEGMENT_ID \
  --field RESEND_WELCOME_TEMPLATE_ID -- node apps/web/scripts/cloudflare-secrets.mjs
```

The roadmap's upvotes (CBN-332) live in Upstash Redis, reached over HTTPS so both hosts count into one store. Vercel's Upstash integration sets `KV_REST_API_URL` and `KV_REST_API_TOKEN` there; the worker needs the same two, through the same script:

```bash
carbon secret command --purpose "Store the roadmap vote store on Cloudflare" \
  --field KV_REST_API_URL --field KV_REST_API_TOKEN -- node apps/web/scripts/cloudflare-secrets.mjs
```

Without them the vote buttons draw nothing and the rest of the page is unchanged.

The showcase (CBN-346) keeps its projects in that same Upstash store and its screenshots in the `carbon-showcase` R2 bucket, written over R2's S3 API so both hosts use one path. It needs four secrets on each host, and `SHOWCASE_PUBLIC_URL` (the bucket's public address) beside them:

- `SHOWCASE_ADMIN_TOKEN`: any long random string. It opens `/showcase/admin`.
- `SHOWCASE_BROWSER_TOKEN`: a Cloudflare API token with Browser Rendering → Edit. It takes the screenshot on approval.
- `SHOWCASE_R2_ACCESS_KEY_ID` and `SHOWCASE_R2_SECRET_ACCESS_KEY`: an R2 API token with Object Read & Write on `carbon-showcase`.

```bash
carbon secret command --purpose "Store the showcase's secrets on Cloudflare" \
  --field SHOWCASE_ADMIN_TOKEN --field SHOWCASE_BROWSER_TOKEN \
  --field SHOWCASE_R2_ACCESS_KEY_ID --field SHOWCASE_R2_SECRET_ACCESS_KEY -- node apps/web/scripts/cloudflare-secrets.mjs
```

The public address is the bucket's `r2.dev` one, which Cloudflare rate-limits. Give the bucket a custom domain and change `SHOWCASE_PUBLIC_URL` once the showcase sees real traffic; stored projects keep the address they were captured under, so recapture them after.

Without the store the page shows its seed project and no Add button; without the rest, submissions are taken and approval says what is missing.

Plain settings sit in `wrangler.jsonc`'s `vars`. A new environment variable goes there, and on Vercel too, or the fallback runs without it.

## What differs from Vercel

- **Pages are served as built.** The cache is OpenNext's static-assets one, which needs no R2 bucket. The download link and the nav's GitHub figures, which Vercel refreshed on a timer, hold their build-time values until the next deploy.
- **Nothing may read a file at request time.** Workers have no filesystem. A static page may, since Next renders it during the build, but a route rendered per request must import what it reads: `import text from "./file.md?raw"`, which `next.config.ts`'s Turbopack rule turns into a string.
- **A rewrite onto a file in `public/` goes in `beforeFiles` and in `wrangler.jsonc`'s `run_worker_first`.** Cloudflare serves a file before the worker runs, so a rewritten path only finds its file when the worker is told to look.
- **The site cannot fetch its own hostname.** A worker fetching carbonhq.sh does not reach itself; `fetchSelf` in `src/lib/self-fetch.ts` goes through the `WORKER_SELF_REFERENCE` binding instead, and is a plain `fetch` on Vercel.
- **`fetch` takes no `redirect: "error"`.** Use `"manual"`.
- **The worker must stay under 3 MiB gzipped** on the free plan. It is about 2.8 MiB, and `wrangler deploy --dry-run --outdir /tmp/x` in `apps/web` measures it.
