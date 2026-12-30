# Moods & Genres Dataset

Lightweight, zero-dependency YouTube Music **Moods & Genres index** for **ytify**, built weekly via GitHub Actions and served from **GitHub Pages** (`dist/mgr-index.json`) with zero git-history bloat.

## What it produces

`dist/mgr-index.json` (~823 KB raw / ~400 KB gzipped, built in ~7s from strictly 50 `/browse` calls):

- `categories` — 11 Moods & moments + 38 Genres (`name`, `kind`, `params`)
- `playlists` — official curated playlists only (`RDCLAK...`), mapped to their `moods` (`{ cat, shelf }`) and `genres`
- `albums` — genre albums (`MPREb_...` / `OLAK5uy_...`), mapped to their `genres`

Explicitly excluded:
- Community playlists (`PL...`)
- Music videos (OMVs)
- Recursive playlist crawling and per-video `/next`/`/player` calls
- Committing generated JSON back to `main`

## Build locally

```bash
bun run src/build-index.ts
```

## Deployment

[`.github/workflows/deploy-index.yml`](.github/workflows/deploy-index.yml) runs every Sunday at `00:00 UTC` (and on manual `workflow_dispatch`) and deploys `./dist` to **GitHub Pages** (enable **Settings → Pages → Source: GitHub Actions**).
