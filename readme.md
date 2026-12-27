# ⚡ STALKER // NEXUS — Stalker-Portal to M3U Gateway

A feature-rich, modular **Cloudflare Workers** application (ES modules + TypeScript + `wrangler.jsonc` + Workers KV) that transforms Stalker-Portal accounts into fast, filterable **Live TV, VOD, and Series** M3U playlists with a sleek futuristic web dashboard, optional **API key auth**, **stream proxy with CORS & HLS rewriting**, and **Geonode proxy tunneling** (`https://proxylist.geonode.com/api/proxy-list`).

---

## ✨ Features

- **Futuristic Web Dashboard (`/`)**: Dark glassmorphic UI with live portal status, interactive M3U playlist builder, Live TV/VOD/Series browsers, EPG popup, Geonode proxy pool viewer & live tester, multi-portal switcher, KV portal manager, and cache purge controls.
- **Live TV, VOD & Series Support**:
  - `/playlist.m3u8` — Live TV channels
  - `/vod.m3u8` — VOD movies
  - `/series.m3u8` — Series episodes (auto-expands seasons/episodes)
  - `/all.m3u8` — Combined playlist
- **Advanced Playlist Filtering & Customization**:
  - `?group=Sports,News` — Include groups (comma-separated)
  - `?exclude=Adult,Radio` — Exclude groups
  - `?search=ESPN` — Keyword filter
  - `?regex=^(BBC|HBO)` — Case-insensitive regex filter
  - `?sort=name_asc|name_desc|group|number` — Sorting
  - `?hd=1` — HD / FHD / 4K channels only
  - `?limit=100` — Limit playlist entries
  - `?info=0` — Hide `Portal | Info` block
  - `?ua=VLC/3.0.20` — Inject custom `#EXTVLCOPT:http-user-agent=...`
- **Workers KV Caching**: Caches portal tokens/sessions, genres, channel lists, VOD/Series listings, and the Geonode proxy pool with configurable TTLs (`TOKEN_CACHE_TTL`, `PLAYLIST_CACHE_TTL`, `VOD_CACHE_TTL`, `PROXY_CACHE_TTL`). Pass `?refresh=1` to bypass cache or `POST /api/cache/purge` to clear it.
- **Stream Proxy Mode & CORS**:
  - Default `redirect` mode returns a fast `302` redirect to the portal stream URL.
  - `?stream_mode=proxy` (or `?mode=proxy` on stream URLs) streams media through the Worker with `Range` and full CORS headers, and automatically rewrites HLS `.m3u8` manifests and `#EXT-X-KEY` URIs through `/proxy/segment`.
- **Multi-Portal & Query Credentials + Optional API Key Auth**:
  - Configure default portal via secrets (`STALKER_HOST`, `STALKER_MAC`, etc.)
  - Configure multiple named portals via `PORTALS_JSON` or dynamically via the dashboard (`POST /api/portals`, stored in KV)
  - Pass ad-hoc credentials via URL query params (`?host=...&mac=...`) when `ALLOW_QUERY_CREDENTIALS="true"`
  - Set `API_KEY` as a Wrangler secret to protect every API & playlist endpoint using constant-time SHA-256 verification (`?key=...`, `X-API-Key`, or `Authorization: Bearer ...`).
- **India-Only (`IN`) Multi-Source Proxy Integration (Geonode IN + Proxifly IN)**:
  - Strictly enforces **Indian (`IN`) proxies only** across pools, saved hits, and pinned portal proxies (`http`, `https`, `socks5`, and `socks4` SOCKS4a) from:
    - Geonode API (`sort_by=latency&sort_type=asc&country=IN`)
    - Proxifly India list (`https://raw.githubusercontent.com/proxifly/free-proxy-list/refs/heads/main/proxies/countries/IN/data.txt`) via `PROXY_EXTRA_URLS`
  - **Auto-Find Fastest IN (All Portals)** (`POST /api/portals/auto-proxy`) probes all portals using Indian proxies, saves every working hit in `STALKER_KV`, pins the lowest-latency IN proxy onto each portal, and locks `proxyMode="proxy_only"`.
  - **Strict TiviMate Playback**: When `proxyMode="proxy_only"` (or `?proxy=only` / `?strict_proxy=1`), playback routes strictly through that portal's pinned Indian proxy with **no** direct fallback and **no** non-IN proxies.
  - Per-request overrides: `?source=all|proxifly|geonode`, `?proxy=only|1|0`, `?proxy_protocol=http|https|socks5|socks4`
  - Inspect & test proxies at `/api/proxies` and `/api/proxies/test?ip=...&port=...&protocol=http`
  - **Note on TiviMate VOD & Series**: `/playlist.m3u8` only contains Live TV. Add `/vod.m3u8`, `/series.m3u8`, or `/all.m3u8` for Movies & Shows in M3U mode. Every generated stream URL is permanently pinned to its respective `portal=<id>`.
  - **Note on public proxies**: Free public proxies vary widely in uptime/speed, and Cloudflare Workers blocks outbound TCP sockets to private/loopback and Cloudflare IP ranges.

---

## 📁 Project Structure

```
wrangler.jsonc          # Worker config, KV binding, vars, observability (logs + traces)
package.json            # Scripts for dev, deploy, types, typecheck, and tests
tsconfig.json           # Strict TypeScript config
.dev.vars.example       # Template for local secrets
src/
  index.ts              # Main ES module router (ExportedHandler<AppEnv>)
  types.ts              # Shared TypeScript interfaces
  config.ts             # Multi-portal resolver, proxy options, constant-time API auth
  crypto.ts             # Web Crypto MD5/SHA-256 & timing-safe comparison
  cache.ts              # Workers KV JSON cache helpers
  logger.ts             # Structured JSON logger
  proxy.ts              # Geonode proxy fetcher/cache + cloudflare:sockets tunnel
  stalker.ts            # Stalker-Portal API client (Live, VOD, Series, EPG)
  m3u.ts                # Advanced M3U playlist generator
  stream.ts             # Redirect/proxy stream handler & HLS manifest rewriter
  dashboard.ts          # Futuristic web dashboard UI served at /
test/
  worker.spec.ts        # Vitest suite inside the Workers runtime
```

---

## 🚀 Quick Start (Wrangler)

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Create a Workers KV namespace** and paste the returned ID into `wrangler.jsonc`:
   ```bash
   npx wrangler kv namespace create STALKER_KV
   ```

3. **Set local secrets** (copy `.dev.vars.example` to `.dev.vars`):
   ```bash
   cp .dev.vars.example .dev.vars
   ```

4. **Run locally:**
   ```bash
   npm run dev
   ```
   Open the local URL printed by Wrangler to access the **Stalker // Nexus** dashboard.

5. **Run checks & tests:**
   ```bash
   npm run check
   ```

6. **Configure production secrets & deploy:**
   ```bash
   npx wrangler secret put STALKER_HOST
   npx wrangler secret put STALKER_MAC
   npx wrangler secret put STALKER_SERIAL
   npx wrangler secret put STALKER_DEVICE_ID
   npx wrangler secret put STALKER_DEVICE_ID_2
   # Optional:
   npx wrangler secret put API_KEY
   npx wrangler secret put PORTALS_JSON
   npx wrangler secret put CUSTOM_PROXY_URL   # e.g. http://user:pass@my-vps:3128 or socks5://user:pass@my-vps:1080

   npm run deploy
   ```

---

## 🔌 API Endpoints

| Route | Description |
| --- | --- |
| `GET /` | Futuristic web dashboard & playlist builder |
| `GET /health` | Health check (KV, auth, proxy status) |
| `GET /playlist.m3u8` | Live TV M3U playlist (supports all filter/sort/proxy params) |
| `GET /vod.m3u8` | VOD movies M3U playlist |
| `GET /series.m3u8` | Series episodes M3U playlist |
| `GET /all.m3u8` | Combined Live + VOD + Series playlist |
| `GET /:id.m3u8` | Live TV stream (`302` redirect or `?mode=proxy`) |
| `GET /stream/vod/:id.mp4` | VOD stream (`?cmd=...&mode=proxy\|redirect`) |
| `GET /stream/series/:id.mp4` | Series episode stream (`?cmd=...&episode=N`) |
| `GET /proxy/segment?u=...` | HLS segment / sub-manifest proxy with CORS |
| `GET /api/status` | Active portal session, account expiry, tariff, cache/proxy status |
| `GET /api/channels` | Channels & genres JSON |
| `GET /api/vod` | Paginated VOD movies JSON |
| `GET /api/series` | Paginated Series list JSON |
| `GET /api/series/episodes?id=...` | Seasons & episodes for a series |
| `GET /api/epg?ch_id=...` | Short EPG schedule for a channel |
| `GET/POST/PATCH/DELETE /api/portals` | List, add, update advanced options, or remove portal profiles in KV |
| `POST /api/portals/diagnose` | Probe API paths, UA profiles, GET/POST, auto device IDs, and `get_all_channels` vs `get_ordered_list` |
| `GET /api/proxies` | Inspect/refresh cached proxy pool (`?source=all\|proxifly\|geonode`) |
| `GET /api/proxies/test` | Test a specific proxy (`?ip=...&port=...&protocol=http\|https\|socks5\|socks4`) |
| `POST /api/proxies/scan` | Batched proxy scanner (up to 6 concurrent, supports `source`); auto-saves hits & pins fastest proxy |
| `GET/POST/DELETE /api/hits` | List, save, delete, or clear saved proxy hits in `STALKER_KV` |
| `POST /api/hits/pin` | Pin a saved hit's proxy onto a portal ID (`preferredProxy`) |
| `POST /api/hits/unpin` | Remove a pinned proxy from a portal ID |
| `POST /api/cache/purge` | Purge cached entries for current portal (or `?all=1`) |

---

## 📜 Credits & License

Originally created by [@tg_aadi](https://t.me/tg_aadi). Free for educational purposes — you are responsible for how you use it.
