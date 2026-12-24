# Design notes

Decisions, trade-offs and mistakes. Sections are added as the work happens.

## Slice 0: static export from a folder layout that imports plain `.mjs`

Question: can a Next 16.5 App Router site with `output: 'export'` import the gate (`plugin/gate/*.mjs`, plain Node ESM with JSDoc types) from outside `app/`, so the hooks and the browser run the same code?

Result, measured on 2026-12-24 with Next 16.5.3 (Turbopack) and TypeScript 5.9.3:

- `next build` finished in a few seconds and wrote `out/` with `index.html`, `runs/`, `plugin/`, `icon.svg`. A client component importing `../plugin/gate/gate.mjs` and `rules.mjs` was bundled into the page chunks.
- `tsc --noEmit` with `allowJs` and `checkJs` passes for the `.mjs` files (`npm run typecheck`). The site config (`tsconfig.json`) reads only `app`, `components`, `lib`, `shared` and `plugin/gate`, because `.vercelignore` removes `record`, `evals`, `test`, `scripts`, `sample-app` and `recordings` from the deployment.
- Free RAM on the build machine stayed about 3.1 GB before and after; the build did not push it down measurably.
- Dynamic routes (`/runs/[id]`) need `generateStaticParams` under static export, read from `public/data/runs.json` at build time.
- Dynamic route under export: `generateStaticParams` returning an empty array fails the build ("at least one route must be generated"); with one id it builds `out/runs/<id>/index.html`. The run page therefore returns a placeholder id when `public/data/runs.json` is missing or empty, and renders "no recorded runs".
- `vercel.json` sets only `"framework": "nextjs"`. Vercel's own guidance says a static export does not need the Output Directory changed, and an override of it is a known cause of "routes-manifest.json couldn't be found" errors, so `outputDirectory` is left out. Not yet tested on Vercel itself.
- TypeScript 7 is the current `latest` tag; this repo pins 5.9.3 because Next's type check uses the JavaScript compiler API.
