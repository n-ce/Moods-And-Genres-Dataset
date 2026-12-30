/**
 * Lightweight, zero-dependency Moods & Genres index builder.
 *
 * - Fetches strictly the 50 /browse pages (1 root + 11 moods + 38 genres).
 * - Never calls /next, /player, or individual playlist/video endpoints.
 * - Keeps ONLY official curated playlists (RDCLAK...) and genre albums (MPREb_/OLAK5uy_).
 * - Excludes Community playlists (PL...) and Music videos (OMV).
 * - Preserves Google CDN avatar/image path buckets (formatThumbnailId).
 * - Writes deterministic sorted JSON to dist/mgr-index.json (never commits to main).
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const YTM_BROWSE_URL =
  "https://music.youtube.com/youtubei/v1/browse?prettyPrint=false";
const AVATAR_HOST = /(^|\.)(googleusercontent\.com|ggpht\.com)$/;

interface CategoryEntry {
  name: string;
  kind: "mood" | "genre";
  params: string;
}

interface PlaylistMeta {
  name: string;
  img: string;
  author?: string;
  moods: { cat: string; shelf: string }[];
  genres: string[];
}

interface AlbumMeta {
  name: string;
  img: string;
  author: string;
  year?: string;
  genres: string[];
}

interface MgrIndex {
  generatedAt: string;
  categories: Record<string, CategoryEntry>;
  playlists: Record<string, PlaylistMeta>;
  albums: Record<string, AlbumMeta>;
}

function cleanId(rawId: string | undefined): string {
  if (!rawId) return "";
  let id = rawId.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(id)) return id;
  if (id.startsWith("VL_")) id = id.substring(3);
  else if (id.startsWith("VL-")) id = id.substring(3);
  else if (id.startsWith("VL")) id = id.substring(2);
  if (id.startsWith("MPED_")) id = id.substring(5);
  else if (id.startsWith("MPED-")) id = id.substring(5);
  else if (id.startsWith("MPED")) id = id.substring(4);
  return id;
}

function getThumbnail(thumbnails: { url?: string; width?: number }[] = []): string {
  if (!thumbnails.length) return "";
  let best = thumbnails[0];
  for (const t of thumbnails) {
    if ((t?.width ?? 0) > (best?.width ?? 0)) best = t;
  }
  return best?.url || "";
}

function formatThumbnailId(rawUrl?: string): string {
  if (!rawUrl) return "";
  const fullUrl = rawUrl.startsWith("//") ? `https:${rawUrl}` : rawUrl;
  if (fullUrl.includes("/vi/")) {
    return fullUrl.split("/vi/")[1]?.split("/")[0] || "";
  }
  try {
    const urlObj = new URL(fullUrl);
    if (!AVATAR_HOST.test(urlObj.hostname)) return "";
    const segments = urlObj.pathname.split("/").filter(Boolean);
    const id = segments.pop()?.split("=")[0] || "";
    if (!id) return "";
    return segments.length ? "/" + [...segments, id].join("/") : id;
  } catch {
    return "";
  }
}

function rawText(node?: { simpleText?: string; runs?: { text?: string }[] }): string {
  if (!node) return "";
  if (typeof node.simpleText === "string") return node.simpleText;
  if (Array.isArray(node.runs)) {
    return node.runs.map((r) => r?.text || "").join("");
  }
  return "";
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/&/g, "and")
    .replace(/[\/\\?%*:|"<>]/g, " ")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function sortKeys<T extends Record<string, any>>(obj: T): T {
  const sorted: Record<string, any> = {};
  for (const k of Object.keys(obj).sort()) {
    sorted[k] = obj[k];
  }
  return sorted as T;
}

async function ytmBrowse(body: Record<string, unknown>): Promise<any> {
  const res = await fetch(YTM_BROWSE_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      Origin: "https://music.youtube.com",
      Referer: "https://music.youtube.com/",
    },
    body: JSON.stringify({
      context: {
        client: {
          clientName: "WEB_REMIX",
          clientVersion: "1.20250101.01.00",
          hl: "en",
          gl: "US",
        },
      },
      ...body,
    }),
  });

  if (!res.ok) {
    throw new Error(`YTM browse HTTP ${res.status}`);
  }
  return res.json();
}

function classifyShelf(title: string): "songs" | "videos" | "albums" | "community" | "curated" {
  const t = title.toLowerCase();
  if (/^songs$|top songs/.test(t)) return "songs";
  if (/music videos|\bvideos\b/.test(t)) return "videos";
  if (/\balbums\b|new releases/.test(t)) return "albums";
  if (/community playlists/.test(t)) return "community";
  return "curated";
}

function extractAlbumAuthorAndYear(subtitle: string): { author: string; year?: string } {
  const parts = subtitle.split("•").map((p) => p.trim()).filter(Boolean);
  const year = parts.find((p) => /^(19|20)\d{2}$/.test(p));
  const filtered = parts.filter(
    (p) => !/^(album|ep|single)$/i.test(p) && p !== year,
  );
  return { author: filtered.join(" • ") || "Unknown Artist", year };
}

async function run() {
  const startedAt = Date.now();
  const root = await ytmBrowse({ browseId: "FEmusic_moods_and_genres" });
  const rootSections: any[] =
    root?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer
      ?.content?.sectionListRenderer?.contents || [];

  const categories: Record<string, CategoryEntry> = {};
  for (const sec of rootSections) {
    const groupTitle = rawText(sec?.gridRenderer?.header?.gridHeaderRenderer?.title).toLowerCase();
    const kind: "mood" | "genre" = groupTitle.includes("genre") ? "genre" : "mood";
    for (const item of sec?.gridRenderer?.items || []) {
      const btn = item?.musicNavigationButtonRenderer;
      if (!btn) continue;
      const name = rawText(btn.buttonText).trim();
      const params = btn.clickCommand?.browseEndpoint?.params;
      if (!name || !params) continue;
      const slug = slugify(name);
      categories[slug] = {
        name,
        kind,
        params,
      };
    }
  }

  const playlists: Record<string, PlaylistMeta> = {};
  const albums: Record<string, AlbumMeta> = {};

  const slugs = Object.keys(categories).sort();
  console.log(`Found ${slugs.length} categories. Fetching in batches of 5...`);

  const BATCH_SIZE = 5;
  for (let i = 0; i < slugs.length; i += BATCH_SIZE) {
    const batch = slugs.slice(i, i + BATCH_SIZE);
    await Promise.all(
      batch.map(async (slug) => {
        const cat = categories[slug];
        try {
          const page = await ytmBrowse({
            browseId: "FEmusic_moods_and_genres_category",
            params: cat.params,
          });
          const sections: any[] =
            page?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]
              ?.tabRenderer?.content?.sectionListRenderer?.contents || [];

          for (const sec of sections) {
            const carousel = sec?.musicCarouselShelfRenderer;
            if (!carousel) continue;
            const shelfTitle = rawText(
              carousel.header?.musicCarouselShelfBasicHeaderRenderer?.title,
            ).trim();
            const shelfType = classifyShelf(shelfTitle);

            if (shelfType === "songs" || shelfType === "videos" || shelfType === "community") {
              continue;
            }

            for (const entry of carousel.contents || []) {
              const row = entry?.musicTwoRowItemRenderer;
              if (!row) continue;

              const browseId = cleanId(row.navigationEndpoint?.browseEndpoint?.browseId);
              if (!browseId) continue;

              const name = rawText(row.title).trim();
              const subtitle = rawText(row.subtitle).trim();
              const img = formatThumbnailId(
                getThumbnail(
                  row.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail
                    ?.thumbnails || [],
                ),
              );

              if (shelfType === "albums" || browseId.startsWith("MPRE") || browseId.startsWith("OLAK")) {
                if (!browseId.startsWith("MPRE") && !browseId.startsWith("OLAK")) continue;
                const { author, year } = extractAlbumAuthorAndYear(subtitle);
                const existing = albums[browseId];
                if (existing) {
                  if (cat.kind === "genre" && !existing.genres.includes(slug)) {
                    existing.genres.push(slug);
                  }
                } else {
                  albums[browseId] = {
                    name: name || "Unknown",
                    img,
                    author,
                    ...(year ? { year } : {}),
                    genres: cat.kind === "genre" ? [slug] : [],
                  };
                }
                continue;
              }

              // Official curated playlists only (RDCLAK...)
              if (!browseId.startsWith("RDCLAK")) continue;
              const cleanAuthor =
                subtitle.toLowerCase() === "playlist • youtube music"
                  ? undefined
                  : subtitle || undefined;

              const existing = playlists[browseId];
              if (existing) {
                if (cat.kind === "mood") {
                  if (!existing.moods.some((m) => m.cat === slug && m.shelf === shelfTitle)) {
                    existing.moods.push({ cat: slug, shelf: shelfTitle });
                  }
                } else if (!existing.genres.includes(slug)) {
                  existing.genres.push(slug);
                }
                if (!existing.author && cleanAuthor) existing.author = cleanAuthor;
              } else {
                playlists[browseId] = {
                  name: name || "Unknown",
                  img,
                  ...(cleanAuthor ? { author: cleanAuthor } : {}),
                  moods: cat.kind === "mood" ? [{ cat: slug, shelf: shelfTitle }] : [],
                  genres: cat.kind === "genre" ? [slug] : [],
                };
              }
            }
          }
        } catch (err) {
          console.warn(`Failed category ${slug}:`, err);
        }
      }),
    );
  }

  for (const p of Object.values(playlists)) {
    p.genres.sort();
    p.moods.sort((a, b) => a.cat.localeCompare(b.cat) || a.shelf.localeCompare(b.shelf));
  }
  for (const a of Object.values(albums)) {
    a.genres.sort();
  }

  const index: MgrIndex = {
    generatedAt: new Date().toISOString(),
    categories: sortKeys(categories),
    playlists: sortKeys(playlists),
    albums: sortKeys(albums),
  };

  const outDir = join(import.meta.dir, "..", "dist");
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, "mgr-index.json");
  const raw = JSON.stringify(index);
  writeFileSync(outPath, raw);

  const gzipped = Bun.gzipSync(Buffer.from(raw));
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(
    `Done in ${elapsedSec}s: ${Object.keys(categories).length} categories, ${Object.keys(playlists).length} curated playlists, ${Object.keys(albums).length} albums`,
  );
  console.log(
    `Output: ${outPath} (${(raw.length / 1024).toFixed(1)} KB raw, ${(gzipped.length / 1024).toFixed(1)} KB gzipped)`,
  );
}

run();
