# DAVELYX SIWES PLUG

Static website for DAVELYX: SIWES support pages, the DAVELYX Marketplace (Supabase-backed listings, auth and chat) and, in development, an access-code based SIWES technical report and presentation generator.

## Project layout

| Path | Purpose |
|---|---|
| `*.html` | Public pages (homepage, `siwes.html`, marketplace, sell, item, chat, login, signup, profile) |
| `assets/css`, `assets/js` | Styles and browser scripts. `assets/js/supabase.js` holds the **publishable** Supabase key only |
| `supabase-*.sql` | Historical database scripts (not deployed). To be replaced by ordered migrations |
| `scripts/build.mjs` | Allowlist build: copies only `*.html` and `assets/` into `dist/` |
| `tests/` | Vitest + jsdom tests |

## Development

Requires Node.js 20 or newer.

```bash
npm ci          # install dev tools
npm run lint    # ESLint
npm test        # Vitest
npm run build   # produce dist/ (the only folder a host should publish)
```

Open the pages directly or serve the folder with any static server, for example `npx serve .`.

## Deployment and security rules

- **Only `dist/` is deployed** on Vercel (`vercel.json`). GitHub Pages, the current live host, publishes the repository root, so `_config.yml` excludes SQL, tooling and tests.
- Vercel automatic deployments are disabled for `chore/`, `feature/` and `fix/` branches.
- **Never commit secrets.** OpenAI keys, the Supabase service-role/secret key, access-code hashing secrets and payment keys belong only in the hosting provider's server-side environment variables. A test fails the build if common secret formats appear in source files.
- Production prompts and reference documents for the SIWES generator must never be stored in this public repository.
- Do not merge to `main`, deploy to production or change the live database without the owner's approval.
