export interface DashboardBootstrap {
  authRequired: boolean;
  defaultStreamMode: "redirect" | "proxy";
  defaultProxyEnabled: boolean;
  defaultProxyProtocol: string;
  defaultProxyCountry: string;
  proxyApiUrl: string;
  allowQueryCredentials: boolean;
}

export function renderDashboardHtml(bootstrap: DashboardBootstrap): string {
  const safeBootstrap = JSON.stringify(bootstrap).replace(/</g, "\\u003c");
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>STALKER // NEXUS — IPTV M3U Gateway</title>
  <style>
    :root {
      --bg: #050810;
      --bg-elev: rgba(13, 20, 36, 0.72);
      --bg-card: rgba(15, 23, 42, 0.68);
      --border: rgba(94, 234, 212, 0.16);
      --border-strong: rgba(56, 189, 248, 0.42);
      --text: #e2e8f0;
      --muted: #94a3b8;
      --cyan: #22d3ee;
      --violet: #a78bfa;
      --emerald: #34d399;
      --amber: #fbbf24;
      --rose: #fb7185;
      --radius: 16px;
      --shadow: 0 20px 60px rgba(0, 0, 0, 0.55);
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: var(--sans);
      background:
        radial-gradient(circle at 12% 10%, rgba(34, 211, 238, 0.14), transparent 36%),
        radial-gradient(circle at 88% 12%, rgba(167, 139, 250, 0.16), transparent 38%),
        radial-gradient(circle at 50% 90%, rgba(52, 211, 153, 0.08), transparent 42%),
        var(--bg);
      color: var(--text);
      min-height: 100vh;
      line-height: 1.5;
      overflow-x: hidden;
    }

    body::before {
      content: "";
      position: fixed;
      inset: 0;
      pointer-events: none;
      background-image:
        linear-gradient(rgba(34, 211, 238, 0.03) 1px, transparent 1px),
        linear-gradient(90deg, rgba(34, 211, 238, 0.03) 1px, transparent 1px);
      background-size: 48px 48px;
      mask-image: radial-gradient(ellipse at center, black 40%, transparent 90%);
      z-index: 0;
    }

    .shell {
      position: relative;
      z-index: 1;
      max-width: 1380px;
      margin: 0 auto;
      padding: 20px 20px 64px;
    }

    /* Header */
    .topbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding: 16px 22px;
      border-radius: var(--radius);
      background: var(--bg-elev);
      border: 1px solid var(--border);
      backdrop-filter: blur(18px);
      box-shadow: var(--shadow);
      margin-bottom: 20px;
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 14px;
    }

    .brand-orb {
      width: 42px;
      height: 42px;
      border-radius: 12px;
      background: linear-gradient(135deg, var(--cyan), var(--violet));
      display: grid;
      place-items: center;
      font-weight: 800;
      font-family: var(--mono);
      color: #031018;
      box-shadow: 0 0 28px rgba(34, 211, 238, 0.45);
    }

    .brand h1 {
      font-size: 1.15rem;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      background: linear-gradient(90deg, #fff, var(--cyan), var(--violet));
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }

    .brand p {
      font-size: 0.78rem;
      color: var(--muted);
      font-family: var(--mono);
    }

    .topbar-controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
    }

    .pill {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 6px 12px;
      border-radius: 999px;
      font-size: 0.75rem;
      font-family: var(--mono);
      background: rgba(15, 23, 42, 0.85);
      border: 1px solid var(--border);
      color: var(--text);
    }

    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--emerald);
      box-shadow: 0 0 10px var(--emerald);
    }
    .dot.warn { background: var(--amber); box-shadow: 0 0 10px var(--amber); }
    .dot.err { background: var(--rose); box-shadow: 0 0 10px var(--rose); }

    /* Inputs & Buttons */
    input, select, textarea {
      background: rgba(6, 11, 24, 0.85);
      border: 1px solid rgba(148, 163, 184, 0.25);
      border-radius: 10px;
      color: var(--text);
      padding: 9px 12px;
      font-size: 0.86rem;
      font-family: var(--sans);
      outline: none;
      transition: border-color 0.2s, box-shadow 0.2s;
    }

    input:focus, select:focus, textarea:focus {
      border-color: var(--cyan);
      box-shadow: 0 0 0 3px rgba(34, 211, 238, 0.14);
    }

    button, .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 7px;
      border: 1px solid var(--border);
      background: rgba(30, 41, 59, 0.75);
      color: var(--text);
      padding: 9px 14px;
      border-radius: 10px;
      font-size: 0.83rem;
      font-weight: 600;
      cursor: pointer;
      text-decoration: none;
      transition: transform 0.15s, border-color 0.2s, background 0.2s, box-shadow 0.2s;
    }

    button:hover, .btn:hover {
      border-color: var(--border-strong);
      background: rgba(34, 211, 238, 0.14);
      transform: translateY(-1px);
    }

    .btn-primary {
      background: linear-gradient(135deg, rgba(34, 211, 238, 0.92), rgba(99, 102, 241, 0.92));
      color: #031018;
      border-color: transparent;
      box-shadow: 0 6px 24px rgba(34, 211, 238, 0.28);
    }
    .btn-primary:hover {
      background: linear-gradient(135deg, #67e8f9, #818cf8);
      color: #031018;
    }

    .btn-danger {
      border-color: rgba(251, 113, 133, 0.35);
      color: var(--rose);
    }
    .btn-danger:hover {
      background: rgba(251, 113, 133, 0.14);
      border-color: var(--rose);
    }

    .btn-sm { padding: 6px 10px; font-size: 0.76rem; border-radius: 8px; }

    /* Stats grid */
    .stats {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(185px, 1fr));
      gap: 14px;
      margin-bottom: 20px;
    }

    .stat {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 15px 18px;
      backdrop-filter: blur(14px);
      position: relative;
      overflow: hidden;
    }

    .stat::after {
      content: "";
      position: absolute;
      inset: 0 auto auto 0;
      height: 2px;
      width: 100%;
      background: linear-gradient(90deg, var(--cyan), transparent);
      opacity: 0.55;
    }

    .stat-label {
      font-size: 0.72rem;
      text-transform: uppercase;
      letter-spacing: 0.09em;
      color: var(--muted);
      margin-bottom: 5px;
    }

    .stat-value {
      font-size: 1.05rem;
      font-weight: 700;
      font-family: var(--mono);
      word-break: break-all;
    }

    /* Glass panels */
    .panel {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 20px;
      backdrop-filter: blur(16px);
      box-shadow: var(--shadow);
      margin-bottom: 20px;
    }

    .panel-title {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 16px;
    }

    .panel-title h2 {
      font-size: 0.95rem;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--cyan);
      display: flex;
      align-items: center;
      gap: 8px;
    }

    /* Builder grid */
    .builder-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
      gap: 12px;
      margin-bottom: 14px;
    }

    .field {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }

    .field label {
      font-size: 0.72rem;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--muted);
      font-family: var(--mono);
    }

    .toggles {
      display: flex;
      flex-wrap: wrap;
      gap: 14px;
      margin-bottom: 14px;
    }

    .toggle {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 0.83rem;
      color: var(--text);
      cursor: pointer;
    }
    .toggle input { accent-color: var(--cyan); width: 16px; height: 16px; }

    .url-bar {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: stretch;
      background: rgba(3, 7, 18, 0.85);
      border: 1px solid var(--border-strong);
      border-radius: 12px;
      padding: 10px 12px;
    }

    .url-output {
      flex: 1 1 300px;
      font-family: var(--mono);
      font-size: 0.82rem;
      color: var(--cyan);
      background: transparent;
      border: none;
      padding: 6px;
      min-width: 0;
    }

    /* Tabs */
    .tabs {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-bottom: 16px;
    }

    .tab {
      padding: 9px 16px;
      border-radius: 11px;
      border: 1px solid var(--border);
      background: rgba(15, 23, 42, 0.65);
      color: var(--muted);
      font-weight: 600;
      font-size: 0.84rem;
      cursor: pointer;
    }
    .tab.active {
      color: #031018;
      background: linear-gradient(135deg, var(--cyan), var(--violet));
      border-color: transparent;
      box-shadow: 0 0 20px rgba(34, 211, 238, 0.35);
    }

    .toolbar {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      margin-bottom: 16px;
      align-items: center;
    }
    .toolbar input { flex: 1 1 240px; }

    /* Cards Grid */
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
      gap: 12px;
    }

    .item-card {
      background: rgba(7, 12, 26, 0.82);
      border: 1px solid rgba(148, 163, 184, 0.16);
      border-radius: 13px;
      padding: 13px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      transition: border-color 0.18s, transform 0.18s;
    }
    .item-card:hover {
      border-color: rgba(34, 211, 238, 0.45);
      transform: translateY(-2px);
    }

    .item-head {
      display: flex;
      gap: 11px;
      align-items: center;
    }

    .thumb {
      width: 48px;
      height: 48px;
      border-radius: 10px;
      object-fit: contain;
      background: rgba(30, 41, 59, 0.65);
      border: 1px solid rgba(148, 163, 184, 0.15);
      flex-shrink: 0;
    }

    .thumb.poster {
      width: 58px;
      height: 82px;
      object-fit: cover;
    }

    .item-meta { min-width: 0; flex: 1; }
    .item-name {
      font-weight: 700;
      font-size: 0.9rem;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .item-sub {
      font-size: 0.74rem;
      color: var(--muted);
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: center;
      margin-top: 2px;
    }

    .badge {
      display: inline-block;
      padding: 2px 6px;
      border-radius: 6px;
      font-size: 0.66rem;
      font-family: var(--mono);
      font-weight: 700;
      border: 1px solid rgba(34, 211, 238, 0.35);
      color: var(--cyan);
      background: rgba(34, 211, 238, 0.08);
    }
    .badge.violet { color: var(--violet); border-color: rgba(167, 139, 250, 0.38); background: rgba(167, 139, 250, 0.1); }
    .badge.green { color: var(--emerald); border-color: rgba(52, 211, 153, 0.38); background: rgba(52, 211, 153, 0.1); }
    .badge.amber { color: var(--amber); border-color: rgba(251, 191, 36, 0.38); background: rgba(251, 191, 36, 0.1); }

    .item-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: auto;
    }

    /* Table for Proxies */
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 0.82rem; font-family: var(--mono); }
    th, td { padding: 10px 12px; text-align: left; border-bottom: 1px solid rgba(148, 163, 184, 0.12); }
    th { color: var(--muted); font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.08em; }
    tr:hover td { background: rgba(34, 211, 238, 0.04); }

    /* Modal */
    .modal-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(2, 6, 23, 0.8);
      backdrop-filter: blur(8px);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 20px;
      z-index: 50;
    }
    .modal-backdrop.open { display: flex; }
    .modal {
      width: min(680px, 100%);
      max-height: 84vh;
      overflow-y: auto;
      background: #0b1224;
      border: 1px solid var(--border-strong);
      border-radius: 18px;
      padding: 22px;
      box-shadow: var(--shadow);
    }

    /* Notice / Empty */
    .empty {
      text-align: center;
      padding: 36px 20px;
      color: var(--muted);
      font-family: var(--mono);
      font-size: 0.85rem;
    }

    .toast {
      position: fixed;
      right: 20px;
      bottom: 20px;
      background: #0f172a;
      border: 1px solid var(--cyan);
      color: var(--text);
      padding: 12px 18px;
      border-radius: 12px;
      font-size: 0.84rem;
      font-family: var(--mono);
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.6);
      transform: translateY(100px);
      opacity: 0;
      transition: transform 0.25s, opacity 0.25s;
      z-index: 80;
    }
    .toast.show { transform: translateY(0); opacity: 1; }

    .auth-banner {
      display: none;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 12px;
      border-color: rgba(251, 191, 36, 0.45);
      background: rgba(120, 53, 15, 0.2);
    }
    .auth-banner.show { display: flex; }

    .hidden { display: none !important; }
  </style>
</head>
<body>
  <div class="shell">
    <header class="topbar">
      <div class="brand">
        <div class="brand-orb">S//</div>
        <div>
          <h1>Stalker // Nexus</h1>
          <p>Cloudflare Workers • KV Cache • VOD/Series • Geonode Proxy Tunnel</p>
        </div>
      </div>
      <div class="topbar-controls">
        <select id="portalSelect" title="Select Portal"></select>
        <button id="addPortalBtn" class="btn-sm">+ Portal</button>
        <button id="managePortalsBtn" class="btn-sm">⚙ Manage</button>
        <button id="analyzePortalsBtn" class="btn-sm">⚡ Analyze All</button>
        <button id="purgeCacheBtn" class="btn-sm btn-danger">Purge Cache</button>
        <span class="pill" id="statusPill"><span class="dot warn" id="statusDot"></span><span id="statusText">Connecting...</span></span>
      </div>
    </header>

    <section class="panel auth-banner" id="authBanner">
      <div>
        <strong>API Key Protection Enabled</strong>
        <div style="font-size:0.8rem;color:var(--muted);">Enter your Worker <code>API_KEY</code> to unlock status, playlists, and browsing.</div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <input id="apiKeyInput" type="password" placeholder="API Key..." />
        <button id="saveApiKeyBtn" class="btn-primary">Unlock</button>
      </div>
    </section>

    <section class="stats">
      <div class="stat"><div class="stat-label">Active Portal</div><div class="stat-value" id="statPortal">—</div></div>
      <div class="stat"><div class="stat-label">Live Channels</div><div class="stat-value" id="statChannels">—</div></div>
      <div class="stat"><div class="stat-label">Expires</div><div class="stat-value" id="statExpires">—</div></div>
      <div class="stat"><div class="stat-label">Tariff / Max Online</div><div class="stat-value" id="statTariff">—</div></div>
      <div class="stat"><div class="stat-label">Cache / Proxy</div><div class="stat-value" id="statCacheProxy">—</div></div>
    </section>

    <!-- Playlist Builder -->
    <section class="panel">
      <div class="panel-title">
        <h2>⚡ Interactive M3U Playlist Builder</h2>
        <span class="pill" id="builderHint">TiviMate • OTT Navigator • VLC • Kodi</span>
      </div>
      <div class="builder-grid">
        <div class="field">
          <label for="bType">Playlist Type</label>
          <select id="bType">
            <option value="live">Live TV (/playlist.m3u8)</option>
            <option value="vod">VOD Movies (/vod.m3u8)</option>
            <option value="series">Series (/series.m3u8)</option>
            <option value="all">Combined (/all.m3u8)</option>
          </select>
        </div>
        <div class="field">
          <label for="bGroup">Include Groups (comma)</label>
          <input id="bGroup" placeholder="e.g. Sports, Movies" />
        </div>
        <div class="field">
          <label for="bExclude">Exclude Groups (comma)</label>
          <input id="bExclude" placeholder="e.g. Adult, Radio" />
        </div>
        <div class="field">
          <label for="bSearch">Search / Keyword</label>
          <input id="bSearch" placeholder="e.g. Sky, ESPN, 4K" />
        </div>
        <div class="field">
          <label for="bRegex">Regex Filter</label>
          <input id="bRegex" placeholder="e.g. ^(BBC|HBO)" />
        </div>
        <div class="field">
          <label for="bSort">Sort Order</label>
          <select id="bSort">
            <option value="default">Portal Default</option>
            <option value="name_asc">Name (A → Z)</option>
            <option value="name_desc">Name (Z → A)</option>
            <option value="group">Group + Name</option>
            <option value="number">Channel Number</option>
          </select>
        </div>
        <div class="field">
          <label for="bStreamMode">Stream Delivery</label>
          <select id="bStreamMode">
            <option value="redirect">302 Redirect (Fastest)</option>
            <option value="proxy">Stream Proxy (CORS + HLS Rewrite)</option>
          </select>
        </div>
        <div class="field">
          <label for="bProxy">Indian (IN) Proxy Routing</label>
          <select id="bProxy">
            <option value="">Default (Portal Setting)</option>
            <option value="only">Pinned IN Proxy Only (Strict)</option>
            <option value="1">Force IN Proxy</option>
            <option value="0">Force Direct</option>
          </select>
        </div>
        <div class="field">
          <label for="bProxyCountry">Proxy Country</label>
          <select id="bProxyCountry">
            <option value="IN">India Only (IN)</option>
          </select>
        </div>
        <div class="field">
          <label for="bUaPreset">Custom User-Agent</label>
          <select id="bUaPreset">
            <option value="">Portal Default (MAG250)</option>
            <option value="VLC/3.0.20 LibVLC/3.0.20">VLC Player</option>
            <option value="TiviMate/4.7.0 (Android 12)">TiviMate</option>
            <option value="OTT Navigator/1.6.9">OTT Navigator</option>
          </select>
        </div>
        <div class="field">
          <label for="bLimit">Max Entries</label>
          <input id="bLimit" type="number" min="1" placeholder="Unlimited" />
        </div>
      </div>

      <div class="toggles">
        <label class="toggle"><input type="checkbox" id="bHdOnly" /> HD / FHD / 4K Only</label>
        <label class="toggle"><input type="checkbox" id="bInfo" checked /> Include Portal Info Group</label>
      </div>

      <div class="url-bar">
        <input class="url-output" id="generatedUrl" readonly />
        <button id="copyUrlBtn" class="btn-primary">Copy URL</button>
        <a id="openUrlBtn" class="btn" target="_blank" rel="noopener">Open</a>
        <a id="downloadUrlBtn" class="btn" download="playlist.m3u8">Download</a>
      </div>
      <p style="font-size:0.78rem;color:var(--muted);margin-top:10px;">
        <strong>OTT Navigator / TiviMate tip:</strong> For best reliability with <strong>Live TV + VOD + Series</strong>, use <strong>Xtream Codes</strong> login below (instead of M3U), or add <code>/vod.m3u8</code> &amp; <code>/series.m3u8</code> as separate M3U playlists.
      </p>
      <div style="margin-top:12px;padding:12px 14px;border-radius:12px;background:rgba(3,7,18,0.65);border:1px solid var(--border);display:grid;gap:8px;">
        <div style="font-size:0.78rem;font-weight:700;color:var(--cyan);font-family:var(--mono);">📡 Xtream Codes Login (OTT Navigator / TiviMate / IPTV Smarters / Televizo)</div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px;font-family:var(--mono);font-size:0.76rem;">
          <div>Server URL: <code id="xtreamServer"></code> <button type="button" class="btn-sm" id="copyXtreamServer">Copy</button></div>
          <div>Username: <code id="xtreamUser">default</code> <button type="button" class="btn-sm" id="copyXtreamUser">Copy</button></div>
          <div>Password: <code id="xtreamPass">any</code> <button type="button" class="btn-sm" id="copyXtreamPass">Copy</button></div>
        </div>
      </div>
    </section>

    <!-- Explorer Tabs -->
    <section class="panel">
      <div class="tabs">
        <button class="tab active" data-tab="live">📡 Live TV</button>
        <button class="tab" data-tab="vod">🎬 VOD Movies</button>
        <button class="tab" data-tab="series">📺 Series</button>
        <button class="tab" data-tab="proxies">🛰 Proxies</button>
        <button class="tab" data-tab="hits" id="hitsTabBtn">🎯 Saved Hits</button>
      </div>

      <!-- Live Tab -->
      <div id="tab-live">
        <div class="toolbar">
          <input id="liveSearch" placeholder="Search live channels or groups..." />
          <select id="liveGroup"><option value="">All Groups</option></select>
          <label class="toggle"><input type="checkbox" id="liveHd" /> HD</label>
          <button id="refreshLiveBtn" class="btn-sm">Refresh</button>
        </div>
        <div id="liveGrid" class="grid"><div class="empty">Waiting for portal data...</div></div>
      </div>

      <!-- VOD Tab -->
      <div id="tab-vod" class="hidden">
        <div class="toolbar">
          <input id="vodSearch" placeholder="Search movies..." />
          <select id="vodCategory"><option value="*">All Categories</option></select>
          <button id="vodLoadBtn" class="btn-primary btn-sm">Search VOD</button>
          <button id="vodCopyM3uBtn" class="btn-sm" title="Copy M3U playlist URL for selected category">Copy Category M3U</button>
          <button id="vodPrevBtn" class="btn-sm">← Prev</button>
          <span class="pill" id="vodPagePill">Page 1</span>
          <button id="vodNextBtn" class="btn-sm">Next →</button>
        </div>
        <div id="vodGrid" class="grid"><div class="empty">Click "Search VOD" or switch category to load movies.</div></div>
      </div>

      <!-- Series Tab -->
      <div id="tab-series" class="hidden">
        <div class="toolbar">
          <input id="seriesSearch" placeholder="Search series..." />
          <select id="seriesCategory"><option value="*">All Categories</option></select>
          <button id="seriesLoadBtn" class="btn-primary btn-sm">Search Series</button>
          <button id="seriesPrevBtn" class="btn-sm">← Prev</button>
          <span class="pill" id="seriesPagePill">Page 1</span>
          <button id="seriesNextBtn" class="btn-sm">Next →</button>
        </div>
        <div id="seriesGrid" class="grid"><div class="empty">Click "Search Series" to load shows.</div></div>
      </div>

      <!-- Proxies Tab -->
      <div id="tab-proxies" class="hidden">
        <div class="toolbar">
          <select id="proxySourceFilter" title="Proxy list source">
            <option value="all">All (Geonode + Proxifly IN)</option>
            <option value="proxifly">Proxifly IN</option>
            <option value="geonode">Geonode API</option>
          </select>
          <select id="proxyProtoFilter">
            <option value="http">HTTP</option>
            <option value="socks5">SOCKS5</option>
            <option value="socks4">SOCKS4</option>
          </select>
          <select id="proxyCountryFilter">
            <option value="IN">India Only (IN)</option>
          </select>
          <select id="proxyScanMode" title="Scan target mode">
            <option value="auto">Auto (Active Portal)</option>
            <option value="connectivity">Connectivity Check</option>
          </select>
          <button id="proxyRefreshBtn" class="btn-sm">Refresh Pool</button>
          <button id="proxyScanAllBtn" class="btn-primary btn-sm">🚀 Scan Active Portal</button>
          <button id="autoProxyAllBtn" class="btn-primary btn-sm" style="background:linear-gradient(135deg,#10b981,#06b6d4);color:#041016;">⚡ Auto-Find Fastest IN (All Portals)</button>
          <button id="proxyStopScanBtn" class="btn-danger btn-sm hidden">Stop Scan</button>
          <span class="pill" id="proxyMetaPill">Source: Geonode IN + Proxifly IN</span>
        </div>
        <div id="scanProgressWrap" class="hidden" style="margin-bottom:14px;padding:12px 14px;border-radius:12px;background:rgba(3,7,18,0.82);border:1px solid var(--border-strong);">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;font-family:var(--mono);font-size:0.78rem;margin-bottom:8px;">
            <span id="scanProgressLabel">Preparing scan...</span>
            <span id="scanHitsLabel" class="badge green">0 hits saved</span>
          </div>
          <div style="height:8px;width:100%;border-radius:999px;background:rgba(148,163,184,0.18);overflow:hidden;">
            <div id="scanProgressBar" style="height:100%;width:0%;background:linear-gradient(90deg,var(--cyan),var(--emerald));transition:width 0.25s;"></div>
          </div>
        </div>
        <p style="font-size:0.78rem;color:var(--muted);margin-bottom:12px;">
          Merges live proxies from <code>proxylist.geonode.com/api/proxy-list</code> and <code>proxifly/free-proxy-list (IN)</code>, cached in Workers KV.
          <strong>Scan All Proxies</strong> tests every proxy in parallel batches and automatically saves every working hit (and pins the fastest one to the active portal) in <code>STALKER_KV</code>.
        </p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Proxy</th>
                <th>Source</th>
                <th>Protocol</th>
                <th>Country</th>
                <th>Anonymity</th>
                <th>Uptime</th>
                <th>Latency</th>
                <th>Status / Action</th>
              </tr>
            </thead>
            <tbody id="proxyTableBody">
              <tr><td colspan="8" class="empty">Click "Refresh Pool" or "Scan All Proxies" to start.</td></tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Saved Hits Tab -->
      <div id="tab-hits" class="hidden">
        <div class="toolbar">
          <button id="hitsRefreshBtn" class="btn-primary btn-sm">Refresh Hits</button>
          <button id="hitsPruneBtn" class="btn-sm">Prune Non-IN</button>
          <button id="hitsExportBtn" class="btn-sm">Export JSON</button>
          <button id="hitsClearBtn" class="btn-danger btn-sm">Clear All</button>
          <span class="pill" id="hitsMetaPill">0 saved hits</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Mode / Portal</th>
                <th>Working Proxy</th>
                <th>Latency</th>
                <th>Portal Info</th>
                <th>Verified</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody id="hitsTableBody">
              <tr><td colspan="6" class="empty">No saved hits yet. Run "Scan All Proxies" to find &amp; save hits.</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>
  </div>

  <!-- Generic Modal -->
  <div class="modal-backdrop" id="modalBackdrop">
    <div class="modal">
      <div class="panel-title">
        <h2 id="modalTitle">Details</h2>
        <button id="modalCloseBtn" class="btn-sm">Close</button>
      </div>
      <div id="modalBody"></div>
    </div>
  </div>

  <div class="toast" id="toast"></div>

  <script>
    const BOOTSTRAP = ${safeBootstrap};
    const state = {
      apiKey: localStorage.getItem("stalker_api_key") || "",
      portalId: "",
      channels: [],
      genres: [],
      vodPage: 1,
      seriesPage: 1,
      portals: [],
      hits: [],
      pinned: {},
      scanning: false,
      stopScan: false,
    };

    const $ = (id) => document.getElementById(id);

    function toast(msg) {
      const el = $("toast");
      el.textContent = msg;
      el.classList.add("show");
      clearTimeout(toast._t);
      toast._t = setTimeout(() => el.classList.remove("show"), 2600);
    }

    function escapeHtml(str) {
      return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    function authHeaders() {
      const h = {};
      if (state.apiKey) h["X-API-Key"] = state.apiKey;
      return h;
    }

    function apiUrl(path, params = {}) {
      const u = new URL(path, window.location.origin);
      if (state.portalId) u.searchParams.set("portal", state.portalId);
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, String(v));
      }
      return u.toString();
    }

    async function apiFetch(path, params = {}, options = {}) {
      const res = await fetch(apiUrl(path, params), {
        ...options,
        headers: { ...authHeaders(), ...(options.headers || {}) },
      });
      if (res.status === 401) {
        $("authBanner").classList.add("show");
        setStatus("err", "Auth Required");
        throw new Error("Unauthorized — enter API Key");
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || ("HTTP " + res.status));
      return data;
    }

    function setStatus(kind, text) {
      const dot = $("statusDot");
      dot.className = "dot" + (kind === "err" ? " err" : kind === "warn" ? " warn" : "");
      $("statusText").textContent = text;
    }

    function updateBuilderUrl() {
      const type = $("bType").value;
      const pathMap = { live: "/playlist.m3u8", vod: "/vod.m3u8", series: "/series.m3u8", all: "/all.m3u8" };
      const u = new URL(pathMap[type] || "/playlist.m3u8", window.location.origin);
      if (state.portalId) u.searchParams.set("portal", state.portalId);
      if (state.apiKey) u.searchParams.set("key", state.apiKey);
      const set = (k, v) => { if (v) u.searchParams.set(k, v); };
      set("group", $("bGroup").value.trim());
      set("exclude", $("bExclude").value.trim());
      set("search", $("bSearch").value.trim());
      set("regex", $("bRegex").value.trim());
      if ($("bSort").value !== "default") u.searchParams.set("sort", $("bSort").value);
      if ($("bStreamMode").value === "proxy") u.searchParams.set("stream_mode", "proxy");
      set("proxy", $("bProxy").value);
      set("proxy_country", $("bProxyCountry").value);
      set("ua", $("bUaPreset").value);
      set("limit", $("bLimit").value.trim());
      if ($("bHdOnly").checked) u.searchParams.set("hd", "1");
      if (!$("bInfo").checked) u.searchParams.set("info", "0");

      const finalUrl = u.toString();
      $("generatedUrl").value = finalUrl;
      $("openUrlBtn").href = finalUrl;
      $("downloadUrlBtn").href = finalUrl;
      $("downloadUrlBtn").download = type + ".m3u8";

      $("xtreamServer").textContent = window.location.origin;
      $("xtreamUser").textContent = state.portalId || "default";
      $("xtreamPass").textContent = state.apiKey || "any";
    }

    async function loadPortals() {
      try {
        const data = await apiFetch("/api/portals");
        state.portals = data.portals || [];
        const sel = $("portalSelect");
        sel.innerHTML = "";
        if (state.portals.length === 0) {
          const opt = document.createElement("option");
          opt.value = "";
          opt.textContent = "No portals configured";
          sel.appendChild(opt);
          return;
        }
        state.portals.forEach((p) => {
          const opt = document.createElement("option");
          opt.value = p.id;
          opt.textContent = p.name + " (" + p.host + ")";
          sel.appendChild(opt);
        });
        if (!state.portalId || !state.portals.some((p) => p.id === state.portalId)) {
          state.portalId = state.portals[0].id;
        }
        sel.value = state.portalId;
      } catch (e) {
        console.warn("Portals load error:", e);
      }
    }

    async function loadStatusAndChannels(forceRefresh = false) {
      try {
        setStatus("warn", "Syncing...");
        const [status, chData] = await Promise.all([
          apiFetch("/api/status", forceRefresh ? { refresh: "1" } : {}),
          apiFetch("/api/channels", forceRefresh ? { refresh: "1" } : {}),
        ]);
        $("authBanner").classList.remove("show");
        setStatus("ok", "Online • " + (status.cached ? "KV HIT" : "LIVE"));
        $("statPortal").textContent = (status.portal?.name || "—") + " • " + (status.portal?.host || "");
        $("statChannels").textContent = String(chData.total ?? 0);
        $("statExpires").textContent = status.accountInfo?.end_date || "Unknown";
        const maxConn = status.maxOnline ?? "Unknown";
        $("statTariff").textContent = (status.accountInfo?.tariff_plan || "Standard") + " / " + maxConn;
        $("statCacheProxy").textContent = (chData.cached ? "KV HIT" : "MISS") + " • " + (status.portal?.preferredProxy ? ("PIN " + status.portal.preferredProxy.split(" ")[0]) : status.usedProxy ? "PROXY" : "DIRECT");

        state.channels = chData.channels || [];
        state.genres = chData.genres || [];
        const groupSel = $("liveGroup");
        const prev = groupSel.value;
        groupSel.innerHTML = '<option value="">All Groups (' + state.genres.length + ')</option>';
        state.genres.forEach((g) => {
          const opt = document.createElement("option");
          opt.value = g.title;
          opt.textContent = g.title;
          groupSel.appendChild(opt);
        });
        groupSel.value = prev;
        renderLiveChannels();
      } catch (err) {
        setStatus("err", "Error");
        $("liveGrid").innerHTML = '<div class="empty">' + escapeHtml(err.message) + "</div>";
      }
    }

    function fallbackIcon(letter) {
      return "data:image/svg+xml," + encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" rx="12" fill="#1e293b"/><text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="#22d3ee" font-family="monospace" font-size="22" font-weight="700">' +
        (letter || "TV").slice(0, 2).toUpperCase() + "</text></svg>"
      );
    }

    function streamLink(ch) {
      const u = new URL("/" + encodeURIComponent(ch.streamId) + ".m3u8", window.location.origin);
      if (state.portalId) u.searchParams.set("portal", state.portalId);
      if (state.apiKey) u.searchParams.set("key", state.apiKey);
      if ($("bStreamMode").value === "proxy") u.searchParams.set("mode", "proxy");
      if ($("bProxy").value) u.searchParams.set("proxy", $("bProxy").value);
      return u.toString();
    }

    function renderLiveChannels() {
      const q = $("liveSearch").value.trim().toLowerCase();
      const g = $("liveGroup").value;
      const hd = $("liveHd").checked;

      const filtered = state.channels.filter((ch) => {
        if (g && ch.groupTitle !== g) return false;
        if (hd && !ch.hd) return false;
        if (q && !ch.name.toLowerCase().includes(q) && !ch.groupTitle.toLowerCase().includes(q)) return false;
        return true;
      });

      const grid = $("liveGrid");
      if (filtered.length === 0) {
        grid.innerHTML = '<div class="empty">No channels match your filter.</div>';
        return;
      }

      const slice = filtered.slice(0, 120);
      grid.innerHTML = "";
      slice.forEach((ch) => {
        const card = document.createElement("div");
        card.className = "item-card";
        const url = streamLink(ch);
        card.innerHTML =
          '<div class="item-head">' +
            '<img class="thumb" loading="lazy" alt="" src="' + escapeHtml(ch.logo || fallbackIcon(ch.name)) + '" />' +
            '<div class="item-meta">' +
              '<div class="item-name">' + escapeHtml(ch.name) + '</div>' +
              '<div class="item-sub"><span>' + escapeHtml(ch.groupTitle) + '</span>' +
                (ch.hd ? '<span class="badge">HD</span>' : "") +
                (ch.archive ? '<span class="badge green">CATCHUP</span>' : "") +
              '</div>' +
            '</div>' +
          '</div>' +
          '<div class="item-actions">' +
            '<button class="btn-sm btn-primary" data-play="' + escapeHtml(url) + '" data-play-title="' + escapeHtml(ch.name) + '" data-play-live="1">▶ Watch</button>' +
            '<button class="btn-sm" data-copy="' + escapeHtml(url) + '">Copy</button>' +
            '<a class="btn btn-sm" href="' + escapeHtml(url) + '" target="_blank" rel="noopener">Open</a>' +
            '<button class="btn-sm" data-epg="' + escapeHtml(ch.id) + '" data-epg-name="' + escapeHtml(ch.name) + '" data-epg-stream="' + escapeHtml(ch.streamId) + '" data-epg-archive="' + (ch.archive ? "1" : "0") + '">' + (ch.archive ? "EPG / Catchup" : "EPG") + '</button>' +
          '</div>';
        const img = card.querySelector("img");
        img.onerror = () => { img.onerror = null; img.src = fallbackIcon(ch.name); };
        grid.appendChild(card);
      });

      if (filtered.length > slice.length) {
        const more = document.createElement("div");
        more.className = "empty";
        more.style.gridColumn = "1 / -1";
        more.textContent = "Showing " + slice.length + " of " + filtered.length + " channels. Narrow your search to see more.";
        grid.appendChild(more);
      }
    }

    async function loadVod(type, page) {
      const prefix = type === "series" ? "series" : "vod";
      const grid = $(prefix + "Grid");
      grid.innerHTML = '<div class="empty">Loading ' + type + '...</div>';
      try {
        const data = await apiFetch("/api/" + prefix, {
          category: $(prefix + "Category").value || "*",
          search: $(prefix + "Search").value.trim(),
          page,
          pages: 4,
        });
        if (type === "series") state.seriesPage = data.page || 1;
        else state.vodPage = data.page || 1;
        const shownCount = Array.isArray(data.items) ? data.items.length : 0;
        $(prefix + "PagePill").textContent = "Page " + (data.page || 1) + " • " + shownCount + " shown (total ~" + (data.totalItems || shownCount) + ")";

        const catSel = $(prefix + "Category");
        const activePortalKey = state.portalId || "__default__";
        if (catSel.getAttribute("data-portal") !== activePortalKey) {
          catSel.innerHTML = '<option value="*">All Categories</option>';
          catSel.value = "*";
          catSel.setAttribute("data-portal", activePortalKey);
        }
        if (catSel.options.length <= 1 && Array.isArray(data.categories)) {
          data.categories.forEach((c) => {
            const opt = document.createElement("option");
            opt.value = c.id;
            opt.textContent = c.title;
            catSel.appendChild(opt);
          });
        }

        const items = data.items || [];
        if (items.length === 0) {
          grid.innerHTML = '<div class="empty">No ' + type + ' found.</div>';
          return;
        }
        grid.innerHTML = "";
        items.forEach((item) => {
          const card = document.createElement("div");
          card.className = "item-card";
          const streamUrl = (() => {
            const u = new URL("/stream/" + type + "/" + encodeURIComponent(item.id) + ".mp4", window.location.origin);
            u.searchParams.set("type", type);
            u.searchParams.set("cmd", item.cmd || item.id);
            if (state.portalId) u.searchParams.set("portal", state.portalId);
            if (state.apiKey) u.searchParams.set("key", state.apiKey);
            if ($("bStreamMode").value === "proxy") u.searchParams.set("mode", "proxy");
            return u.toString();
          })();

          card.innerHTML =
            '<div class="item-head">' +
              '<img class="thumb poster" loading="lazy" alt="" src="' + escapeHtml(item.logo || fallbackIcon(item.name)) + '" />' +
              '<div class="item-meta">' +
                '<div class="item-name">' + escapeHtml(item.name) + '</div>' +
                '<div class="item-sub">' +
                  (item.year ? '<span class="badge violet">' + escapeHtml(item.year) + '</span>' : "") +
                  (item.rating ? '<span class="badge amber">★ ' + escapeHtml(item.rating) + '</span>' : "") +
                  (item.hd ? '<span class="badge">HD</span>' : "") +
                '</div>' +
                '<div class="item-sub">' + escapeHtml(item.groupTitle || "") + '</div>' +
              '</div>' +
            '</div>' +
            '<div class="item-actions">' +
              (type === "series"
                ? '<button class="btn-sm btn-primary" data-episodes="' + escapeHtml(item.id) + '" data-title="' + escapeHtml(item.name) + '" data-cmd="' + escapeHtml(item.cmd || "") + '">Episodes</button>'
                : '<button class="btn-sm btn-primary" data-play="' + escapeHtml(streamUrl) + '" data-play-title="' + escapeHtml(item.name) + '">▶ Watch</button><button class="btn-sm" data-copy="' + escapeHtml(streamUrl) + '">Copy</button><a class="btn btn-sm" href="' + escapeHtml(streamUrl) + '" target="_blank" rel="noopener">Open</a>') +
            '</div>';
          const img = card.querySelector("img");
          img.onerror = () => { img.onerror = null; img.src = fallbackIcon(item.name); };
          grid.appendChild(card);
        });
      } catch (err) {
        grid.innerHTML = '<div class="empty">' + escapeHtml(err.message) + "</div>";
      }
    }

    async function loadProxies(refresh = false) {
      const tbody = $("proxyTableBody");
      tbody.innerHTML = '<tr><td colspan="8" class="empty">Fetching proxy list...</td></tr>';
      try {
        const data = await apiFetch("/api/proxies", {
          source: $("proxySourceFilter").value,
          proxy_protocol: $("proxyProtoFilter").value,
          proxy_country: $("proxyCountryFilter").value,
          refresh: refresh ? "1" : "",
        });
        const srcLabel = (data.source || $("proxySourceFilter").value || "all").toUpperCase();
        $("proxyMetaPill").textContent = (data.count || 0) + " proxies • " + srcLabel + " • " + (data.cached ? "KV HIT" : "FRESH");
        const proxies = data.proxies || [];
        if (proxies.length === 0) {
          tbody.innerHTML = '<tr><td colspan="8" class="empty">No matching proxies returned for this filter.</td></tr>';
          return;
        }
        tbody.innerHTML = "";
        proxies.slice(0, 80).forEach((p) => {
          const src = (p.source || "geonode").toUpperCase();
          const tr = document.createElement("tr");
          tr.innerHTML =
            "<td>" + escapeHtml(p.ip + ":" + p.port) + "</td>" +
            '<td><span class="badge ' + (src === "PROXIFLY" ? "green" : "") + '">' + escapeHtml(src) + "</span></td>" +
            '<td><span class="badge">' + escapeHtml(p.protocol.toUpperCase()) + "</span></td>" +
            "<td>" + escapeHtml(p.country + (p.city ? " · " + p.city : "")) + "</td>" +
            "<td>" + escapeHtml(p.anonymityLevel) + "</td>" +
            '<td><span class="badge ' + (p.upTime >= 85 ? "green" : "amber") + '">' + escapeHtml(p.upTime + "%") + "</span></td>" +
            "<td>" + escapeHtml((p.responseTime || p.latency || "?") + " ms") + "</td>" +
            '<td><button class="btn-sm" data-test-proxy="' + escapeHtml(p.ip + ":" + p.port) + '" data-test-proto="' + escapeHtml(p.protocol) + '">Test</button></td>';
          tbody.appendChild(tr);
        });
      } catch (err) {
        tbody.innerHTML = '<tr><td colspan="8" class="empty">' + escapeHtml(err.message) + "</td></tr>";
      }
    }

    let activeHls = null;

    function openModal(title, html) {
      $("modalTitle").textContent = title;
      $("modalBody").innerHTML = html;
      $("modalBackdrop").classList.add("open");
    }

    function closeModal() {
      if (activeHls) {
        try { activeHls.destroy(); } catch {}
        activeHls = null;
      }
      const vid = $("modalBody").querySelector("video");
      if (vid) {
        try { vid.pause(); vid.removeAttribute("src"); vid.load(); } catch {}
      }
      $("modalBackdrop").classList.remove("open");
    }

    async function loadHlsJs() {
      if (window.Hls) return window.Hls;
      await new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = "https://cdn.jsdelivr.net/npm/hls.js@1.5.18/dist/hls.min.js";
        s.onload = resolve;
        s.onerror = () => reject(new Error("Failed to load hls.js"));
        document.head.appendChild(s);
      });
      return window.Hls;
    }

    function buildCatchupPlayUrl(streamId, utcSec, durationSec, epgId, channelId) {
      const u = new URL("/catchup/" + encodeURIComponent(streamId) + ".m3u8", window.location.origin);
      if (state.portalId) u.searchParams.set("portal", state.portalId);
      if (state.apiKey) u.searchParams.set("key", state.apiKey);
      if (channelId) u.searchParams.set("ch_id", String(channelId));
      u.searchParams.set("utc", String(Math.floor(utcSec)));
      u.searchParams.set("lutc", String(Math.floor(Date.now() / 1000)));
      u.searchParams.set("duration", String(Math.max(60, Math.floor(durationSec || 3600))));
      if (epgId) u.searchParams.set("epg_id", String(epgId));
      if ($("bStreamMode").value === "proxy") u.searchParams.set("mode", "proxy");
      if ($("bProxy").value) u.searchParams.set("proxy", $("bProxy").value);
      return u.toString();
    }

    async function playInBrowser(rawUrl, title, isLive) {
      const u = new URL(rawUrl, window.location.origin);
      u.searchParams.set("mode", "proxy");
      const playUrl = u.toString();
      openModal(
        "▶ " + (title || "Player"),
        '<video id="nexusVideo" controls autoplay playsinline style="width:100%;max-height:65vh;border-radius:10px;background:#000;"></video>' +
        '<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:8px;">' +
          '<button type="button" class="btn-sm" id="pBack30">-30s</button>' +
          '<button type="button" class="btn-sm" id="pFwd30">+30s</button>' +
          '<select id="pSpeed" style="padding:4px 8px;border-radius:8px;font-size:0.74rem;background:#0f172a;color:var(--text);border:1px solid var(--border);">' +
            '<option value="0.75">0.75x</option><option value="1" selected>1x</option><option value="1.25">1.25x</option><option value="1.5">1.5x</option><option value="2">2x</option>' +
          '</select>' +
          '<button type="button" class="btn-sm" id="pCopyRaw">Copy Direct URL</button>' +
        '</div>' +
        '<div id="playerStatus" style="margin-top:8px;font-family:var(--mono);font-size:0.75rem;color:var(--muted);">Connecting via Worker stream proxy...</div>'
      );
      const video = $("nexusVideo");
      const statusEl = $("playerStatus");
      $("pBack30").onclick = () => { try { video.currentTime = Math.max(0, video.currentTime - 30); } catch {} };
      $("pFwd30").onclick = () => { try { video.currentTime = video.currentTime + 30; } catch {} };
      $("pSpeed").onchange = (e) => { try { video.playbackRate = Number(e.target.value) || 1; } catch {} };
      $("pCopyRaw").onclick = async () => {
        await navigator.clipboard.writeText(rawUrl);
        toast("Direct stream URL copied for VLC / OTT Navigator!");
      };
      try {
        if (isLive || playUrl.includes(".m3u8")) {
          if (video.canPlayType("application/vnd.apple.mpegurl")) {
            video.src = playUrl;
            await video.play().catch(() => {});
            statusEl.textContent = "Playing natively (HLS)";
            return;
          }
          const Hls = await loadHlsJs();
          if (Hls && Hls.isSupported()) {
            let networkRetries = 0;
            let mediaRetries = 0;
            activeHls = new Hls({ enableWorker: true, maxBufferLength: 30 });
            activeHls.loadSource(playUrl);
            activeHls.attachMedia(video);
            activeHls.on(Hls.Events.MANIFEST_PARSED, () => {
              statusEl.textContent = "Playing via hls.js (CORS proxy)";
              video.play().catch(() => {});
            });
            activeHls.on(Hls.Events.ERROR, (_ev, data) => {
              if (!data?.fatal) return;
              if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries < 2) {
                networkRetries += 1;
                statusEl.textContent = "Network hiccup — recovering (" + networkRetries + "/2)...";
                activeHls.startLoad();
                return;
              }
              if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 2) {
                mediaRetries += 1;
                statusEl.textContent = "Media decode glitch — recovering (" + mediaRetries + "/2)...";
                activeHls.recoverMediaError();
                return;
              }
              statusEl.textContent = "HLS error (" + (data.details || data.type) + ") — copy Direct URL for VLC / OTT Navigator or toggle Stream Mode.";
            });
            return;
          }
        }
        video.src = playUrl;
        video.onerror = () => {
          statusEl.textContent = "Browser codec/stream error — copy Direct URL and open in VLC or OTT Navigator.";
        };
        await video.play().catch(() => {});
        statusEl.textContent = "Playing direct MP4/MKV via Worker proxy";
      } catch (err) {
        statusEl.textContent = "Player error: " + (err?.message || err);
      }
    }

    async function showEpg(channelId, name, streamId, hasArchive) {
      openModal("EPG • " + name, '<div class="empty">Loading program guide...</div>');
      try {
        const data = await apiFetch("/api/epg", { ch_id: channelId });
        const programs = data.programs || [];
        if (programs.length === 0) {
          $("modalBody").innerHTML = '<div class="empty">No EPG data returned by portal.</div>';
          return;
        }
        const nowSec = Math.floor(Date.now() / 1000);
        const resolvedStream = streamId || channelId;
        const shiftBar = hasArchive
          ? '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px;padding-bottom:10px;border-bottom:1px solid var(--border);">' +
              '<span style="font-family:var(--mono);font-size:0.74rem;color:var(--muted);align-self:center;">Quick Catchup:</span>' +
              [1, 2, 6, 12, 24].map((hrs) => {
                const cu = buildCatchupPlayUrl(resolvedStream, nowSec - hrs * 3600, 3600, "", channelId);
                return '<button type="button" class="btn-sm" data-play="' + escapeHtml(cu) + '" data-play-title="' + escapeHtml(name + " (-" + hrs + "h)") + '" data-play-live="1">-' + hrs + 'h</button>';
              }).join("") +
            '</div>'
          : "";
        $("modalBody").innerHTML = shiftBar + programs.map((p) => {
          const st = Number(p.start_timestamp || 0);
          const en = Number(p.stop_timestamp || 0);
          const dur = Number(p.duration || (en > st ? en - st : 3600)) || 3600;
          const isPast = st > 0 && st < nowSec && (hasArchive || String(p.mark_archive) === "1");
          const epgId = p.id || (p.real_id !== undefined ? String(p.real_id) : "");
          const cuUrl = isPast ? buildCatchupPlayUrl(resolvedStream, st, dur, epgId, channelId) : "";
          return '<div style="padding:10px 0;border-bottom:1px solid rgba(148,163,184,0.14);display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">' +
            '<div style="flex:1;min-width:0;">' +
              '<div style="font-family:var(--mono);font-size:0.75rem;color:var(--cyan);">' + escapeHtml((p.time || "") + " → " + (p.time_to || "")) + (isPast ? ' <span class="badge green">ARCHIVE</span>' : "") + '</div>' +
              '<div style="font-weight:700;">' + escapeHtml(p.name || "Untitled") + '</div>' +
              (p.descr ? '<div style="font-size:0.8rem;color:var(--muted);">' + escapeHtml(p.descr) + '</div>' : "") +
            '</div>' +
            (cuUrl
              ? '<div style="display:flex;gap:6px;flex-shrink:0;">' +
                  '<button class="btn-sm btn-primary" data-play="' + escapeHtml(cuUrl) + '" data-play-title="' + escapeHtml(name + " • " + (p.name || "Catchup")) + '" data-play-live="1">▶ Catchup</button>' +
                  '<button class="btn-sm" data-copy="' + escapeHtml(cuUrl) + '">Copy</button>' +
                '</div>'
              : "") +
          '</div>';
        }).join("");
      } catch (err) {
        $("modalBody").innerHTML = '<div class="empty">' + escapeHtml(err.message) + '</div>';
      }
    }

    async function showEpisodes(seriesId, title, cmd = "") {
      openModal("Episodes • " + title, '<div class="empty">Loading seasons & episodes...</div>');
      try {
        const data = await apiFetch("/api/series/episodes", { id: seriesId, name: title, cmd });
        const eps = data.episodes || [];
        if (eps.length === 0) {
          $("modalBody").innerHTML = '<div class="empty">No episodes found for this series.</div>';
          return;
        }
        $("modalBody").innerHTML = eps.map((ep) => {
          const u = new URL("/stream/series/" + encodeURIComponent(ep.id) + ".mp4", window.location.origin);
          u.searchParams.set("type", "series");
          u.searchParams.set("cmd", ep.cmd || cmd);
          u.searchParams.set("episode", String(ep.seriesNumber));
          if (state.portalId) u.searchParams.set("portal", state.portalId);
          if (state.apiKey) u.searchParams.set("key", state.apiKey);
          if ($("bStreamMode").value === "proxy") u.searchParams.set("mode", "proxy");
          return '<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:9px 0;border-bottom:1px solid rgba(148,163,184,0.14);">' +
            '<span>' + escapeHtml(ep.name) + '</span>' +
            '<div style="display:flex;gap:6px;">' +
              '<button class="btn-sm btn-primary" data-play="' + escapeHtml(u.toString()) + '" data-play-title="' + escapeHtml(ep.name) + '">▶ Watch</button>' +
              '<button class="btn-sm" data-copy="' + escapeHtml(u.toString()) + '">Copy</button>' +
              '<a class="btn btn-sm" href="' + escapeHtml(u.toString()) + '" target="_blank" rel="noopener">Open</a>' +
            '</div></div>';
        }).join("");
      } catch (err) {
        $("modalBody").innerHTML = '<div class="empty">' + escapeHtml(err.message) + '</div>';
      }
    }

    function advancedPortalFieldsHtml(p = {}) {
      const stbOptions = ["MAG250","MAG254","MAG256","MAG270","MAG275","MAG322","MAG324","MAG349","MAG351","MAG420","MAG424","MAG520","MAG524"];
      const stbVal = p.stbType || "MAG250";
      const uaVal = p.uaProfile || "";
      const linkVal = p.linkType || "";
      const proxyModeVal = p.proxyMode || "direct_first";
      const syncVal = p.channelSyncMode || "auto";
      return (
        '<details style="border:1px solid var(--border);border-radius:10px;padding:10px 12px;background:rgba(3,7,18,0.5);">' +
          '<summary style="cursor:pointer;font-weight:700;font-size:0.8rem;color:var(--cyan);font-family:var(--mono);">⚙ Advanced Options (Fix Unfetched Portals)</summary>' +
          '<div style="display:grid;gap:9px;margin-top:10px;">' +
            '<div class="field"><label>API Path (blank = auto-detect)</label><input name="apiPath" value="' + escapeHtml(p.apiPath || "") + '" placeholder="/portal.php or /stalker_portal/server/load.php" /></div>' +
            '<div class="field"><label>STB Model</label><select name="stbType">' +
              stbOptions.map((m) => '<option value="' + m + '"' + (m === stbVal ? " selected" : "") + ">" + m + "</option>").join("") +
            '</select></div>' +
            '<div class="field"><label>UA Profile (NexusSTB presets)</label><select name="uaProfile">' +
              '<option value=""' + (!uaVal ? " selected" : "") + '>Default (MAG250)</option>' +
              '<option value="mag"' + (uaVal === "mag" ? " selected" : "") + '>MAG Classic</option>' +
              '<option value="mag-modern"' + (uaVal === "mag-modern" ? " selected" : "") + '>MAG Modern (rev 2738)</option>' +
              '<option value="tivimate"' + (uaVal === "tivimate" ? " selected" : "") + '>TiviMate 5.1.5</option>' +
              '<option value="chrome-stb"' + (uaVal === "chrome-stb" ? " selected" : "") + '>Chrome STB Browser</option>' +
            '</select></div>' +
            '<div class="field"><label>Link Type</label><select name="linkType">' +
              '<option value=""' + (!linkVal ? " selected" : "") + '>Auto</option>' +
              '<option value="WiFi"' + (linkVal === "WiFi" ? " selected" : "") + '>WiFi</option>' +
              '<option value="Ethernet"' + (linkVal === "Ethernet" ? " selected" : "") + '>Ethernet</option>' +
            '</select></div>' +
            '<div class="field"><label>Proxy Routing Mode</label><select name="proxyMode">' +
              '<option value="direct_first"' + (proxyModeVal === "direct_first" ? " selected" : "") + '>Direct First (fallback to proxy)</option>' +
              '<option value="proxy_first"' + (proxyModeVal === "proxy_first" ? " selected" : "") + '>Proxy First (CUSTOM / Pinned IN / IN Pool)</option>' +
              '<option value="proxy_only"' + (proxyModeVal === "proxy_only" ? " selected" : "") + '>Pinned IN Proxy Only (Strict TiviMate)</option>' +
              '<option value="direct_only"' + (proxyModeVal === "direct_only" ? " selected" : "") + '>Direct Only</option>' +
            '</select></div>' +
            '<div class="field"><label>Channel Sync Mode</label><select name="channelSyncMode">' +
              '<option value="auto"' + (syncVal === "auto" ? " selected" : "") + '>Auto (get_all_channels → get_ordered_list)</option>' +
              '<option value="all"' + (syncVal === "all" ? " selected" : "") + '>get_all_channels Only</option>' +
              '<option value="ordered"' + (syncVal === "ordered" ? " selected" : "") + '>Paginated get_ordered_list Only</option>' +
            '</select></div>' +
            '<div class="field"><label>Timezone Cookie</label><input name="timezone" value="' + escapeHtml(p.timezone || "GMT") + '" placeholder="GMT or Asia/Kolkata" /></div>' +
            '<label class="toggle"><input type="checkbox" name="autoDeviceIds"' + (p.autoDeviceIds !== false ? " checked" : "") + ' /> Auto-compute SN/DeviceID/Signature from MAC</label>' +
            '<label class="toggle"><input type="checkbox" name="usePost"' + (p.usePost ? " checked" : "") + ' /> Use POST form-urlencoded (bypass GET WAF)</label>' +
            '<label class="toggle"><input type="checkbox" name="skipSecondHandshake"' + (p.skipSecondHandshake ? " checked" : "") + ' /> Skip 2nd handshake (keep 1st token)</label>' +
          '</div>' +
        '</details>'
      );
    }

    function readPortalForm(form) {
      const fd = new FormData(form);
      const body = Object.fromEntries(fd.entries());
      body.autoDeviceIds = form.elements.autoDeviceIds ? form.elements.autoDeviceIds.checked : true;
      body.usePost = form.elements.usePost ? form.elements.usePost.checked : false;
      body.skipSecondHandshake = form.elements.skipSecondHandshake ? form.elements.skipSecondHandshake.checked : false;
      return body;
    }

    function openAddPortalModal() {
      openModal("Add KV Portal Profile",
        '<form id="portalForm" style="display:grid;gap:10px;">' +
          '<div class="field"><label>ID (slug)</label><input name="id" required placeholder="e.g. sports-eu" /></div>' +
          '<div class="field"><label>Display Name</label><input name="name" required placeholder="e.g. Sports EU Portal" /></div>' +
          '<div class="field"><label>Portal Host</label><input name="host" required placeholder="example.com:8080" /></div>' +
          '<div class="field"><label>MAC Address</label><input name="mac" required placeholder="00:1A:79:XX:XX:XX" /></div>' +
          '<div class="field"><label>Serial Number</label><input name="serial" placeholder="Optional (auto-derived if blank)" /></div>' +
          '<div class="field"><label>Device ID</label><input name="deviceId" placeholder="Optional (auto-derived if blank)" /></div>' +
          '<div class="field"><label>Protocol</label><select name="protocol"><option value="http">http</option><option value="https">https</option></select></div>' +
          advancedPortalFieldsHtml({}) +
          '<button type="submit" class="btn-primary">Save Portal to KV</button>' +
        '</form>'
      );
      $("portalForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const body = readPortalForm(e.target);
        try {
          await apiFetch("/api/portals", {}, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
          toast("Portal saved to KV!");
          closeModal();
          await loadPortals();
          state.portalId = String(body.id).toLowerCase();
          $("portalSelect").value = state.portalId;
          updateBuilderUrl();
          await loadStatusAndChannels(true);
        } catch (err) {
          toast("Error: " + err.message);
        }
      });
    }

    function openEditPortalModal(portal) {
      openModal("Edit Advanced Options • " + portal.name,
        '<form id="editPortalForm" style="display:grid;gap:10px;">' +
          '<div style="font-size:0.78rem;color:var(--muted);font-family:var(--mono);">' +
            escapeHtml(portal.protocol + "://" + portal.host + " · " + portal.macMasked) +
          '</div>' +
          '<div class="field"><label>Display Name</label><input name="name" value="' + escapeHtml(portal.name) + '" /></div>' +
          '<div class="field"><label>Protocol</label><select name="protocol">' +
            '<option value="http"' + (portal.protocol === "http" ? " selected" : "") + '>http</option>' +
            '<option value="https"' + (portal.protocol === "https" ? " selected" : "") + '>https</option>' +
          '</select></div>' +
          advancedPortalFieldsHtml(portal) +
          '<button type="submit" class="btn-primary">Save Changes</button>' +
        '</form>'
      );
      $("editPortalForm").querySelector("details").open = true;
      $("editPortalForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const body = readPortalForm(e.target);
        body.id = portal.id;
        try {
          await apiFetch("/api/portals", {}, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
          toast("Updated " + portal.name + "!");
          await loadPortals();
          openManagePortalsModal();
          if (state.portalId === portal.id) loadStatusAndChannels(true);
        } catch (err) {
          toast("Update failed: " + err.message);
        }
      });
    }

    async function runPortalDiagnose(portalId, name) {
      openModal("Auto-Fix Diagnose • " + name, '<div class="empty">Testing API paths, UA profiles, GET/POST, auto device IDs, and channel sync modes...</div>');
      try {
        const res = await apiFetch("/api/portals/diagnose", {}, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ portalId, apply: false }),
        });
        const rows = (res.checks || []).map((c) =>
          '<tr>' +
            '<td>' + escapeHtml(c.step) + '</td>' +
            '<td>' + escapeHtml(c.apiPath) + '</td>' +
            '<td>' + escapeHtml(c.uaProfile + " / " + c.method) + '</td>' +
            '<td>' + (c.ok ? '<span class="badge green">OK</span>' : '<span class="badge" style="color:var(--rose);border-color:rgba(251,113,133,0.4);">FAIL</span>') + '</td>' +
            '<td style="font-size:0.74rem;">' + escapeHtml(c.detail) + '</td>' +
          '</tr>'
        ).join("");
        $("modalBody").innerHTML =
          '<p style="font-size:0.84rem;margin-bottom:12px;">' + escapeHtml(res.summary || "") + '</p>' +
          '<div class="table-wrap" style="margin-bottom:12px;"><table><thead><tr><th>Step</th><th>Path</th><th>UA / Method</th><th>Result</th><th>Detail</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
          (res.recommendedPatch && res.portal?.source === "kv"
            ? '<button id="applyDiagFixBtn" class="btn-primary">Apply Recommended Fix to KV</button>'
            : '<button id="diagDoneBtn" class="btn-sm">Done</button>');
        const doneBtn = $("diagDoneBtn");
        if (doneBtn) doneBtn.addEventListener("click", closeModal);
        const applyBtn = $("applyDiagFixBtn");
        if (applyBtn) {
          applyBtn.addEventListener("click", async () => {
            try {
              await apiFetch("/api/portals", {}, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ id: portalId, ...res.recommendedPatch }),
              });
              toast("Applied fix to " + name + "!");
              closeModal();
              await loadPortals();
              state.portalId = portalId;
              $("portalSelect").value = portalId;
              loadStatusAndChannels(true);
            } catch (err) {
              toast("Apply failed: " + err.message);
            }
          });
        }
      } catch (err) {
        $("modalBody").innerHTML = '<div class="empty">' + escapeHtml(err.message) + '</div>';
      }
    }

    async function openManagePortalsModal() {
      await loadPortals();
      if (state.portals.length === 0) {
        openModal("Manage Portals", '<div class="empty">No portals saved yet. Click "+ Portal" to add one.</div>');
        return;
      }
      const rows = state.portals.map((p) =>
        '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;padding:12px 0;border-bottom:1px solid rgba(148,163,184,0.14);">' +
          '<div style="min-width:200px;flex:1;">' +
            '<div style="font-weight:700;">' + escapeHtml(p.name) + ' <span class="badge">' + escapeHtml(p.source.toUpperCase()) + '</span></div>' +
            '<div style="font-size:0.74rem;color:var(--muted);font-family:var(--mono);">' +
              escapeHtml(p.protocol + "://" + p.host + (p.apiPath || "") + " · " + p.macMasked) +
            '</div>' +
            '<div style="font-size:0.7rem;color:var(--muted);font-family:var(--mono);margin-top:3px;">' +
              'Mode: ' + escapeHtml(p.proxyMode || "direct_first") +
              ' · Sync: ' + escapeHtml(p.channelSyncMode || "auto") +
              (p.uaProfile ? ' · UA: ' + escapeHtml(p.uaProfile) : "") +
              (p.usePost ? ' · POST' : "") +
              (p.skipSecondHandshake ? ' · 1-HS' : "") +
              (p.preferredProxy ? ' · Pin: ' + escapeHtml(p.preferredProxy) : "") +
            '</div>' +
          '</div>' +
          '<div style="display:flex;flex-wrap:wrap;gap:6px;">' +
            '<button class="btn-sm btn-primary" data-diag-portal="' + escapeHtml(p.id) + '" data-diag-name="' + escapeHtml(p.name) + '">Auto-Fix</button>' +
            (p.source === "kv" ? '<button class="btn-sm" data-edit-portal="' + escapeHtml(p.id) + '">Edit</button>' : "") +
            (p.preferredProxy ? '<button class="btn-sm" data-unpin-portal="' + escapeHtml(p.id) + '">Unpin</button>' : "") +
            (p.source === "kv" ? '<button class="btn-sm btn-danger" data-del-portal="' + escapeHtml(p.id) + '" data-del-name="' + escapeHtml(p.name) + '">Remove</button>' : "") +
          '</div>' +
        '</div>'
      ).join("");
      openModal("Manage Portals (" + state.portals.length + ")", rows);
    }

    async function loadSavedHits() {
      const tbody = $("hitsTableBody");
      try {
        const data = await apiFetch("/api/hits");
        state.hits = data.hits || [];
        state.pinned = data.pinned || {};
        $("hitsMetaPill").textContent = state.hits.length + " saved hit" + (state.hits.length === 1 ? "" : "s");
        $("hitsTabBtn").textContent = "🎯 Saved Hits (" + state.hits.length + ")";

        if (state.hits.length === 0) {
          tbody.innerHTML = '<tr><td colspan="6" class="empty">No saved hits yet. Run "Scan All Proxies" to find &amp; save hits.</td></tr>';
          return;
        }
        tbody.innerHTML = "";
        state.hits.forEach((h) => {
          const p = h.proxy || {};
          const proxyLabel = (p.protocol || "http") + "://" + p.ip + ":" + p.port;
          const pinnedObj = state.pinned[h.portalId];
          const isPinned = pinnedObj && pinnedObj.ip === p.ip && Number(pinnedObj.port) === Number(p.port);
          const infoParts = [];
          if (h.tokenReceived) infoParts.push('<span class="badge green">TOKEN</span>');
          if (h.expires) infoParts.push("Exp: " + escapeHtml(h.expires));
          if (h.tariff) infoParts.push(escapeHtml(h.tariff));
          if (h.serverIp) infoParts.push("IP: " + escapeHtml(h.serverIp));
          if (h.mode === "connectivity") infoParts.push("HTTP " + escapeHtml(h.status));
          const when = h.verifiedAt ? new Date(h.verifiedAt).toLocaleString() : "—";

          const tr = document.createElement("tr");
          tr.innerHTML =
            "<td><div><strong>" + escapeHtml(h.portalName || h.portalId) + "</strong></div>" +
              '<div style="font-size:0.72rem;color:var(--muted);">' + escapeHtml(h.portalHost || h.targetUrl || "") +
              (h.macMasked ? " · " + escapeHtml(h.macMasked) : "") + "</div></td>" +
            '<td><span class="badge">' + escapeHtml((p.protocol || "http").toUpperCase()) + "</span> " +
              escapeHtml(proxyLabel) + " · " + escapeHtml(p.country || "??") +
              (isPinned ? ' <span class="badge green">PINNED</span>' : "") + "</td>" +
            "<td>" + escapeHtml(h.durationMs + " ms") + "</td>" +
            '<td style="font-size:0.74rem;">' + (infoParts.join(" · ") || "—") + "</td>" +
            '<td style="font-size:0.72rem;color:var(--muted);">' + escapeHtml(when) + "</td>" +
            '<td style="white-space:nowrap;">' +
              (h.mode === "portal" && h.portalId !== "query"
                ? (isPinned
                  ? '<button class="btn-sm" data-unpin-portal="' + escapeHtml(h.portalId) + '">Unpin</button> '
                  : '<button class="btn-sm btn-primary" data-pin-hit="' + escapeHtml(h.id) + '" data-pin-portal="' + escapeHtml(h.portalId) + '">Pin</button> ')
                : "") +
              '<button class="btn-sm btn-danger" data-del-hit="' + escapeHtml(h.id) + '">Delete</button>' +
            "</td>";
          tbody.appendChild(tr);
        });
      } catch (err) {
        tbody.innerHTML = '<tr><td colspan="6" class="empty">' + escapeHtml(err.message) + "</td></tr>";
      }
    }

    async function runProxyScanAll() {
      if (state.scanning) return;
      state.scanning = true;
      state.stopScan = false;
      const scanBtn = $("proxyScanAllBtn");
      const stopBtn = $("proxyStopScanBtn");
      const wrap = $("scanProgressWrap");
      const bar = $("scanProgressBar");
      const label = $("scanProgressLabel");
      const hitsLabel = $("scanHitsLabel");
      const tbody = $("proxyTableBody");

      scanBtn.disabled = true;
      stopBtn.classList.remove("hidden");
      wrap.classList.remove("hidden");
      bar.style.width = "0%";
      hitsLabel.textContent = "0 hits saved";
      label.textContent = "Loading proxy pool...";
      tbody.innerHTML = "";

      const source = $("proxySourceFilter").value;
      const protocol = $("proxyProtoFilter").value;
      const country = $("proxyCountryFilter").value;
      const mode = $("proxyScanMode").value;
      let offset = 0;
      let total = 0;
      let totalHits = 0;
      let bestHit = null;
      let activePortalId = state.portalId || "";

      try {
        while (!state.stopScan) {
          const res = await apiFetch("/api/proxies/scan", {}, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              source,
              protocol,
              country,
              mode,
              portalId: state.portalId || undefined,
              offset,
              batchSize: 5,
              saveHits: true,
              pinFastest: false,
            }),
          });
          total = res.total || 0;
          if (res.portal?.id) activePortalId = res.portal.id;
          const items = res.results || [];
          items.forEach((item) => {
            const p = item.proxy;
            const src = (p.source || "geonode").toUpperCase();
            if (item.hit) {
              totalHits += 1;
              if (!bestHit || item.durationMs < bestHit.durationMs) {
                bestHit = item;
              }
            }
            const tr = document.createElement("tr");
            tr.innerHTML =
              "<td>" + escapeHtml(p.ip + ":" + p.port) + "</td>" +
              '<td><span class="badge ' + (src === "PROXIFLY" ? "green" : "") + '">' + escapeHtml(src) + "</span></td>" +
              '<td><span class="badge">' + escapeHtml(p.protocol.toUpperCase()) + "</span></td>" +
              "<td>" + escapeHtml(p.country + (p.city ? " · " + p.city : "")) + "</td>" +
              "<td>" + escapeHtml(p.anonymityLevel) + "</td>" +
              '<td><span class="badge ' + (p.upTime >= 85 ? "green" : "amber") + '">' + escapeHtml(p.upTime + "%") + "</span></td>" +
              "<td>" + escapeHtml(item.durationMs + " ms") + "</td>" +
              "<td>" + (item.hit
                ? '<span class="badge green">HIT • SAVED</span>' + (item.expires ? ' <span style="font-size:0.7rem;color:var(--muted);">Exp ' + escapeHtml(item.expires) + "</span>" : "")
                : '<span class="badge" style="color:var(--rose);border-color:rgba(251,113,133,0.4);">FAIL</span> <span style="font-size:0.7rem;color:var(--muted);">' + escapeHtml((item.error || "").slice(0, 38)) + "</span>") +
              "</td>";
            if (item.hit) {
              tbody.prepend(tr);
            } else {
              tbody.appendChild(tr);
            }
          });

          offset = res.nextOffset ?? (offset + items.length);
          const pct = total > 0 ? Math.min(100, Math.round((offset / total) * 100)) : 100;
          bar.style.width = pct + "%";
          hitsLabel.textContent = totalHits + " hit" + (totalHits === 1 ? "" : "s") + " saved";
          label.textContent = "Scanned " + offset + " / " + total + " proxies (" + (res.mode === "portal" ? "Portal Handshake" : "Connectivity") + ")...";
          $("proxyMetaPill").textContent = offset + "/" + total + " scanned • " + totalHits + " hits";

          if (res.done || items.length === 0) break;
        }

        // Auto-pin the single fastest portal hit discovered across the whole scan
        if (bestHit && mode !== "connectivity" && activePortalId && activePortalId !== "query") {
          try {
            const pinRes = await apiFetch("/api/hits/pin", {}, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ portalId: activePortalId, proxy: bestHit.proxy, lockProxyOnly: true }),
            });
            toast("Scan done! " + totalHits + " IN hits saved · Locked " + pinRes.pinnedProxy);
          } catch {
            toast("Scan done! " + totalHits + " hits saved.");
          }
        } else {
          toast((state.stopScan ? "Scan stopped. " : "Scan complete! ") + totalHits + " hit" + (totalHits === 1 ? "" : "s") + " saved to KV.");
        }
        label.textContent = (state.stopScan ? "Stopped at " : "Complete! Scanned ") + offset + " / " + total + " IN proxies.";
        await loadSavedHits();
        await loadPortals();
      } catch (err) {
        label.textContent = "Scan error: " + err.message;
        toast("Scan error: " + err.message);
      } finally {
        state.scanning = false;
        scanBtn.disabled = false;
        stopBtn.classList.add("hidden");
      }
    }

    async function runAutoProxyAllPortals() {
      if (state.scanning) return;
      state.scanning = true;
      state.stopScan = false;
      const autoBtn = $("autoProxyAllBtn");
      const scanBtn = $("proxyScanAllBtn");
      const stopBtn = $("proxyStopScanBtn");
      const wrap = $("scanProgressWrap");
      const bar = $("scanProgressBar");
      const label = $("scanProgressLabel");
      const hitsLabel = $("scanHitsLabel");
      const tbody = $("proxyTableBody");

      autoBtn.disabled = true;
      scanBtn.disabled = true;
      stopBtn.classList.remove("hidden");
      wrap.classList.remove("hidden");
      bar.style.width = "0%";
      hitsLabel.textContent = "0 IN hits saved";
      label.textContent = "Auto-probing all portals with Indian (IN) proxies...";
      tbody.innerHTML = "";

      const maxPerPortal = 35;
      let portalIndex = 0;
      let offset = 0;
      let totalHits = 0;
      let totalPortals = Math.max(1, (state.portals || []).length);

      try {
        while (!state.stopScan) {
          const res = await apiFetch("/api/portals/auto-proxy", {}, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              portalIndex,
              offset,
              batchSize: 5,
              timeoutMs: 5500,
              applyPin: true,
              lockProxyOnly: true,
            }),
          });
          totalPortals = res.totalPortals || totalPortals;
          const pName = res.portal?.name || res.portal?.id || ("Portal " + (portalIndex + 1));
          const items = res.results || [];
          items.forEach((item) => {
            const p = item.proxy;
            if (item.hit) totalHits += 1;
            const tr = document.createElement("tr");
            tr.innerHTML =
              "<td>" + escapeHtml(p.ip + ":" + p.port) + "</td>" +
              '<td><span class="badge green">' + escapeHtml(pName) + "</span></td>" +
              '<td><span class="badge">' + escapeHtml(p.protocol.toUpperCase()) + "</span></td>" +
              "<td>IN</td>" +
              "<td>" + escapeHtml(p.anonymityLevel || "unknown") + "</td>" +
              '<td><span class="badge ' + (p.upTime >= 85 ? "green" : "amber") + '">' + escapeHtml(p.upTime + "%") + "</span></td>" +
              "<td>" + escapeHtml(item.durationMs + " ms") + "</td>" +
              "<td>" + (item.hit
                ? '<span class="badge green">IN HIT' + (res.pinnedProxy && item.durationMs === res.bestHit?.durationMs ? " • PINNED" : "") + "</span>"
                : '<span class="badge" style="color:var(--rose);border-color:rgba(251,113,133,0.4);">FAIL</span> <span style="font-size:0.7rem;color:var(--muted);">' + escapeHtml((item.error || "").slice(0, 32)) + "</span>") +
              "</td>";
            if (item.hit) {
              tbody.prepend(tr);
            } else {
              tbody.appendChild(tr);
            }
          });

          offset = res.nextOffset ?? (offset + items.length);
          const pct = Math.min(100, Math.round((((portalIndex) + Math.min(1, offset / Math.max(1, Math.min(maxPerPortal, res.totalProxies || maxPerPortal)))) / totalPortals) * 100));
          bar.style.width = pct + "%";
          hitsLabel.textContent = totalHits + " IN hit" + (totalHits === 1 ? "" : "s") + " saved";
          label.textContent = "[" + (portalIndex + 1) + "/" + totalPortals + "] " + pName + ": tested " + offset + " IN proxies" + (res.pinnedProxy ? " • Pinned " + res.pinnedProxy : "");

          if (res.portalDone || offset >= maxPerPortal || items.length === 0) {
            if (portalIndex + 1 >= totalPortals) break;
            portalIndex += 1;
            offset = 0;
          }
        }
        toast((state.stopScan ? "Auto-find stopped. " : "Auto-find complete! ") + totalHits + " IN hit(s) saved & fastest pinned per portal.");
        label.textContent = (state.stopScan ? "Stopped. " : "Complete! ") + totalHits + " IN hit(s) saved across " + totalPortals + " portal(s).";
        await loadSavedHits();
        await loadPortals();
      } catch (err) {
        label.textContent = "Auto-find error: " + err.message;
        toast("Auto-find error: " + err.message);
      } finally {
        state.scanning = false;
        autoBtn.disabled = false;
        scanBtn.disabled = false;
        stopBtn.classList.add("hidden");
      }
    }

    // Wire events
    document.addEventListener("click", async (e) => {
      const copyBtn = e.target.closest("[data-copy]");
      if (copyBtn) {
        await navigator.clipboard.writeText(copyBtn.getAttribute("data-copy"));
        toast("Stream URL copied!");
        return;
      }
      const epgBtn = e.target.closest("[data-epg]");
      if (epgBtn) {
        showEpg(
          epgBtn.getAttribute("data-epg"),
          epgBtn.getAttribute("data-epg-name"),
          epgBtn.getAttribute("data-epg-stream") || "",
          epgBtn.getAttribute("data-epg-archive") === "1"
        );
        return;
      }
      const epBtn = e.target.closest("[data-episodes]");
      if (epBtn) {
        showEpisodes(epBtn.getAttribute("data-episodes"), epBtn.getAttribute("data-title"), epBtn.getAttribute("data-cmd") || "");
        return;
      }
      const pinBtn = e.target.closest("[data-pin-hit]");
      if (pinBtn) {
        try {
          const res = await apiFetch("/api/hits/pin", {}, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              hitId: pinBtn.getAttribute("data-pin-hit"),
              portalId: pinBtn.getAttribute("data-pin-portal"),
            }),
          });
          toast("Pinned " + res.pinnedProxy);
          await loadSavedHits();
        } catch (err) {
          toast("Pin failed: " + err.message);
        }
        return;
      }
      const unpinBtn = e.target.closest("[data-unpin-portal]");
      if (unpinBtn) {
        try {
          await apiFetch("/api/hits/unpin", {}, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ portalId: unpinBtn.getAttribute("data-unpin-portal") }),
          });
          toast("Unpinned proxy");
          await loadSavedHits();
        } catch (err) {
          toast("Unpin failed: " + err.message);
        }
        return;
      }
      const diagBtn = e.target.closest("[data-diag-portal]");
      if (diagBtn) {
        runPortalDiagnose(diagBtn.getAttribute("data-diag-portal"), diagBtn.getAttribute("data-diag-name"));
        return;
      }
      const editPortalBtn = e.target.closest("[data-edit-portal]");
      if (editPortalBtn) {
        const pid = editPortalBtn.getAttribute("data-edit-portal");
        const found = state.portals.find((x) => x.id === pid);
        if (found) openEditPortalModal(found);
        return;
      }
      const delPortalBtn = e.target.closest("[data-del-portal]");
      if (delPortalBtn) {
        const pid = delPortalBtn.getAttribute("data-del-portal");
        const pname = delPortalBtn.getAttribute("data-del-name") || pid;
        if (!confirm('Remove portal "' + pname + '" from KV?')) return;
        try {
          await apiFetch("/api/portals", { id: pid }, { method: "DELETE" });
          toast("Removed portal " + pname);
          if (state.portalId === pid) state.portalId = "";
          await loadPortals();
          updateBuilderUrl();
          await openManagePortalsModal();
          if (state.portalId) loadStatusAndChannels(false);
        } catch (err) {
          toast("Remove failed: " + err.message);
        }
        return;
      }
      const delHitBtn = e.target.closest("[data-del-hit]");
      if (delHitBtn) {
        try {
          await apiFetch("/api/hits", { id: delHitBtn.getAttribute("data-del-hit") }, { method: "DELETE" });
          toast("Hit deleted");
          await loadSavedHits();
        } catch (err) {
          toast("Delete failed: " + err.message);
        }
        return;
      }
      const playBtn = e.target.closest("[data-play]");
      if (playBtn) {
        const playUrl = playBtn.getAttribute("data-play");
        const playTitle = playBtn.getAttribute("data-play-title") || "Stream";
        const isLive = playBtn.getAttribute("data-play-live") === "1";
        if (playUrl) playInBrowser(playUrl, playTitle, isLive);
        return;
      }
      const testBtn = e.target.closest("[data-test-proxy]");
      if (testBtn) {
        const hp = testBtn.getAttribute("data-test-proxy").split(":");
        const proto = testBtn.getAttribute("data-test-proto");
        testBtn.textContent = "...";
        try {
          const res = await apiFetch("/api/proxies/test", { ip: hp[0], port: hp[1], protocol: proto });
          toast(res.ok ? ("Proxy OK • " + res.durationMs + "ms (HTTP " + res.status + ")") : ("Proxy FAIL: " + res.error));
          testBtn.textContent = res.ok ? res.durationMs + "ms" : "FAIL";
        } catch (err) {
          toast("Test error: " + err.message);
          testBtn.textContent = "ERR";
        }
      }
    });

    document.querySelectorAll(".tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const tab = btn.getAttribute("data-tab");
        ["live", "vod", "series", "proxies", "hits"].forEach((t) => {
          $("tab-" + t).classList.toggle("hidden", t !== tab);
        });
        const pKey = state.portalId || "__default__";
        if (tab === "vod" && $("vodGrid").getAttribute("data-loaded-portal") !== pKey) {
          $("vodGrid").setAttribute("data-loaded-portal", pKey);
          loadVod("vod", 1);
        }
        if (tab === "series" && $("seriesGrid").getAttribute("data-loaded-portal") !== pKey) {
          $("seriesGrid").setAttribute("data-loaded-portal", pKey);
          loadVod("series", 1);
        }
        if (tab === "proxies" && $("proxyTableBody").querySelectorAll("tr").length <= 1) {
          loadProxies(false);
        }
        if (tab === "hits") {
          loadSavedHits();
        }
      });
    });

    ["bType", "bGroup", "bExclude", "bSearch", "bRegex", "bSort", "bStreamMode", "bProxy", "bProxyCountry", "bUaPreset", "bLimit", "bHdOnly", "bInfo"].forEach((id) => {
      $(id).addEventListener("input", updateBuilderUrl);
      $(id).addEventListener("change", updateBuilderUrl);
    });

    $("copyUrlBtn").addEventListener("click", async () => {
      await navigator.clipboard.writeText($("generatedUrl").value);
      toast("Playlist URL copied!");
    });
    $("copyXtreamServer").addEventListener("click", async () => {
      await navigator.clipboard.writeText($("xtreamServer").textContent);
      toast("Xtream Server URL copied!");
    });
    $("copyXtreamUser").addEventListener("click", async () => {
      await navigator.clipboard.writeText($("xtreamUser").textContent);
      toast("Xtream Username copied!");
    });
    $("copyXtreamPass").addEventListener("click", async () => {
      await navigator.clipboard.writeText($("xtreamPass").textContent);
      toast("Xtream Password copied!");
    });

    $("portalSelect").addEventListener("change", () => {
      state.portalId = $("portalSelect").value;
      state.vodPage = 1;
      state.seriesPage = 1;
      $("vodGrid").removeAttribute("data-loaded-portal");
      $("seriesGrid").removeAttribute("data-loaded-portal");
      updateBuilderUrl();
      loadStatusAndChannels(false);
    });

    $("addPortalBtn").addEventListener("click", openAddPortalModal);
    $("managePortalsBtn").addEventListener("click", openManagePortalsModal);
    $("modalCloseBtn").addEventListener("click", closeModal);
    $("modalBackdrop").addEventListener("click", (e) => { if (e.target === $("modalBackdrop")) closeModal(); });

    $("purgeCacheBtn").addEventListener("click", async () => {
      try {
        const res = await apiFetch("/api/cache/purge", {}, { method: "POST" });
        toast("Purged " + (res.deleted ?? 0) + " cached entries");
        loadStatusAndChannels(true);
      } catch (err) {
        toast("Purge failed: " + err.message);
      }
    });

    $("saveApiKeyBtn").addEventListener("click", () => {
      state.apiKey = $("apiKeyInput").value.trim();
      localStorage.setItem("stalker_api_key", state.apiKey);
      updateBuilderUrl();
      loadPortals().then(() => {
        loadStatusAndChannels(false);
        loadSavedHits();
      });
    });

    $("liveSearch").addEventListener("input", renderLiveChannels);
    $("liveGroup").addEventListener("change", renderLiveChannels);
    $("liveHd").addEventListener("change", renderLiveChannels);
    $("refreshLiveBtn").addEventListener("click", () => loadStatusAndChannels(true));

    $("vodLoadBtn").addEventListener("click", () => loadVod("vod", 1));
    $("vodCopyM3uBtn").addEventListener("click", async () => {
      const cat = $("vodCategory").value || "*";
      const u = new URL("/vod.m3u8", window.location.origin);
      if (state.portalId) u.searchParams.set("portal", state.portalId);
      if (state.apiKey) u.searchParams.set("key", state.apiKey);
      if (cat && cat !== "*") u.searchParams.set("category", cat);
      const q = $("vodSearch").value.trim();
      if (q) u.searchParams.set("search", q);
      u.searchParams.set("pages", "8");
      if ($("bStreamMode").value === "proxy") u.searchParams.set("stream_mode", "proxy");
      if ($("bProxy").value) u.searchParams.set("proxy", $("bProxy").value);
      await navigator.clipboard.writeText(u.toString());
      toast("VOD Category M3U URL copied!");
    });
    $("vodCategory").addEventListener("change", () => loadVod("vod", 1));
    $("vodPrevBtn").addEventListener("click", () => loadVod("vod", Math.max(1, state.vodPage - 4)));
    $("vodNextBtn").addEventListener("click", () => loadVod("vod", state.vodPage + 4));

    $("seriesLoadBtn").addEventListener("click", () => loadVod("series", 1));
    $("seriesCategory").addEventListener("change", () => loadVod("series", 1));
    $("seriesPrevBtn").addEventListener("click", () => loadVod("series", Math.max(1, state.seriesPage - 4)));
    $("seriesNextBtn").addEventListener("click", () => loadVod("series", state.seriesPage + 4));

    $("proxyRefreshBtn").addEventListener("click", () => loadProxies(true));
    $("proxyScanAllBtn").addEventListener("click", runProxyScanAll);
    $("autoProxyAllBtn").addEventListener("click", runAutoProxyAllPortals);
    $("proxyStopScanBtn").addEventListener("click", () => { state.stopScan = true; toast("Stopping after current batch..."); });
    $("proxySourceFilter").addEventListener("change", () => loadProxies(false));
    $("proxyProtoFilter").addEventListener("change", () => loadProxies(false));
    $("proxyCountryFilter").addEventListener("change", () => loadProxies(false));

    $("hitsRefreshBtn").addEventListener("click", loadSavedHits);
    $("hitsPruneBtn").addEventListener("click", async () => {
      try {
        const res = await apiFetch("/api/hits/prune-non-in", {}, { method: "POST" });
        toast("Pruned " + (res.removedHits ?? 0) + " non-IN hits & " + (res.removedPinned ?? 0) + " non-IN pinned proxies");
        await loadSavedHits();
        await loadPortals();
      } catch (err) {
        toast("Prune failed: " + err.message);
      }
    });
    $("hitsClearBtn").addEventListener("click", async () => {
      try {
        const res = await apiFetch("/api/hits", { all: "1" }, { method: "DELETE" });
        toast("Cleared " + (res.deleted ?? 0) + " saved hits");
        await loadSavedHits();
      } catch (err) {
        toast("Clear failed: " + err.message);
      }
    });
    $("hitsExportBtn").addEventListener("click", () => {
      const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), hits: state.hits, pinned: state.pinned }, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "stalker-proxy-hits.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    });

    $("analyzePortalsBtn").addEventListener("click", async () => {
      openModal("⚡ Portal Feature Analysis (Catchup • EPG • VOD • Series)", '<div class="empty">Analyzing all configured portals...</div>');
      try {
        const res = await apiFetch("/api/portals/analyze", {}, { method: "POST" });
        const reports = res.reports || [];
        if (reports.length === 0) {
          $("modalBody").innerHTML = '<div class="empty">No portals configured.</div>';
          return;
        }
        const rows = reports.map((r) => {
          const chTxt = (r.channels?.total || 0) + " ch (" + (r.channels?.archiveEnabled || 0) + " archive)";
          const epgTxt = r.epg?.working ? ("OK (" + r.epg.sampleCount + ", " + r.epg.pastShowsCount + " past)") : (r.epgError ? "ERR" : "None");
          const vodTxt = r.vod?.working ? ("OK (" + r.vod.categories + " cats, ~" + r.vod.totalItems + " items)") : (r.vodError ? "ERR" : "None");
          const serTxt = r.series?.working ? ("OK (" + r.series.categories + " cats)") : (r.seriesError ? "ERR" : "None");
          const cuTxt = r.catchup?.mode && r.catchup.mode !== "none" ? r.catchup.mode : (r.catchupError ? "ERR" : "None");
          const errList = [r.error, r.channelsError, r.vodError, r.seriesError, r.epgError, r.catchupError].filter(Boolean);
          const errHtml = errList.length > 0
            ? "<br><span style='font-size:0.68rem;color:var(--rose);'>" + escapeHtml(errList.join(" | ").slice(0, 140)) + "</span>"
            : "";
          return "<tr>" +
            "<td><strong>" + escapeHtml(r.portalName || r.portalId) + "</strong><br><span style='font-size:0.72rem;color:var(--muted)'>" + escapeHtml(r.host) + "</span>" + errHtml + "</td>" +
            "<td>" + escapeHtml(chTxt) + "</td>" +
            "<td><span class='badge " + (r.epg?.working ? "green" : "amber") + "'>" + escapeHtml(epgTxt) + "</span></td>" +
            "<td><span class='badge " + (r.vod?.working ? "green" : "amber") + "'>" + escapeHtml(vodTxt) + "</span></td>" +
            "<td>" + escapeHtml(serTxt) + "</td>" +
            "<td><span class='badge " + (cuTxt !== "None" && cuTxt !== "ERR" ? "green" : "amber") + "'>" + escapeHtml(cuTxt) + "</span></td>" +
          "</tr>";
        }).join("");
        $("modalBody").innerHTML =
          '<div class="table-wrap"><table><thead><tr><th>Portal</th><th>Live / Archive</th><th>EPG</th><th>VOD</th><th>Series</th><th>Catchup</th></tr></thead><tbody>' +
          rows +
          "</tbody></table></div>";
      } catch (err) {
        $("modalBody").innerHTML = '<div class="empty">' + escapeHtml(err.message) + "</div>";
      }
    });

    // Apply defaults from Worker env
    $("bStreamMode").value = BOOTSTRAP.defaultStreamMode || "redirect";
    if (BOOTSTRAP.defaultProxyEnabled) $("bProxy").value = "1";
    if (BOOTSTRAP.defaultProxyCountry) $("bProxyCountry").value = BOOTSTRAP.defaultProxyCountry;
    if (BOOTSTRAP.defaultProxyProtocol) $("proxyProtoFilter").value = BOOTSTRAP.defaultProxyProtocol;
    if (BOOTSTRAP.authRequired && !state.apiKey) $("authBanner").classList.add("show");
    if (state.apiKey) $("apiKeyInput").value = state.apiKey;

    updateBuilderUrl();
    loadPortals().then(() => {
      loadStatusAndChannels(false);
      loadSavedHits();
    });
  </script>
</body>
</html>`;
}
