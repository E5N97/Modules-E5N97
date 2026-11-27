// ==========================================
// ⚙️ SORA MODULE — ANIWATCH TV
// ==========================================
// aniwatchtv.ws is a HiAnime-style site. Every season is its own entry
// (/black-clover-season-2-9052), so the module needs no season handling.
//
//   Search    GET /search?keyword=<text>
//             -> <div class="flw-item"> cards: poster in the <img>, the show
//                link /<slug>-<id> inside <h3 class="film-name">
//   Entry     GET /<slug>-<id>
//             -> description in .film-description, facts as
//                <span class="item-head">Aired:</span><span class="name">…
//   Episodes  GET /api/theme/episode/list/<id>        -> {status, html}
//             html holds <a class="ep-item" data-number data-id title>
//   Servers   GET /api/theme/episode/servers?episodeId=<epId> -> {status, html}
//             html holds <div class="server-item" data-type="sub|dub|raw"
//             data-server-name data-hash="<base64 of the embed url>">
//   Embed     GET <embed url> (Referer: the site)
//             The page carries window.__P="<blob>": base64 of JSON XORed with
//             the key "otaku-embed-v1" (see /core/obfuscate.js on the embed
//             host). The JSON has src (HLS master), subtitles[] (WebVTT) and
//             the intro/outro skip times.
//   Playback  The HLS playlists answer 403 unless Referer is the embed host's
//             origin (https://zokoanime.video/). Segments are plain MPEG-TS
//             disguised as .ts.jpg on edge hosts and need no headers.

const AW_BASE = "https://aniwatchtv.ws";
const AW_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
const AW_EMBED_KEY = "otaku-embed-v1";

// ==========================================
// 🌐 NETWORK
// ==========================================

async function soraFetch(url, options = { headers: {}, method: 'GET', body: null }) {
    const headers = options.headers || {};
    if (!headers["User-Agent"]) headers["User-Agent"] = AW_UA;
    try {
        if (typeof fetchv2 !== 'undefined') {
            return await fetchv2(url, headers, options.method ?? 'GET', options.body ?? null);
        } else {
            return await fetch(url, { ...options, headers: headers });
        }
    } catch (e) {
        try { return await fetch(url, { ...options, headers: headers }); } catch (error) { return null; }
    }
}

async function readBody(response) {
    if (!response) return "";
    if (typeof response.text === 'function') return await response.text();
    if (typeof response.data === 'string') return response.data;
    return "";
}

function withTimeout(promise, ms) {
    if (typeof setTimeout !== 'function') return promise;
    return new Promise(resolve => {
        const timer = setTimeout(() => resolve(null), ms);
        promise.then(v => { clearTimeout(timer); resolve(v); }, () => { clearTimeout(timer); resolve(null); });
    });
}

async function getText(url, headers) {
    return await withTimeout(readBody(await soraFetch(url, { method: 'GET', headers: headers || {} })), 15000) || "";
}

async function awHtml(path) {
    return await getText(`${AW_BASE}${path}`, {
        "User-Agent": AW_UA, "Accept": "text/html,application/xhtml+xml", "Referer": `${AW_BASE}/`
    });
}

async function awJson(path) {
    const body = await getText(`${AW_BASE}${path}`, {
        "User-Agent": AW_UA, "Accept": "application/json", "X-Requested-With": "XMLHttpRequest", "Referer": `${AW_BASE}/`
    });
    if (!body) return null;
    try { return JSON.parse(body); } catch (e) { return null; }
}

function decodeEntities(text) {
    if (!text) return "";
    return String(text)
        .replace(/<[^>]+>/g, ' ')
        .replace(/&#x27;|&#039;|&#39;|&rsquo;/g, "'")
        .replace(/&quot;|&#34;/g, '"')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
        .replace(/&#(\d+);/g, (m, code) => String.fromCharCode(parseInt(code, 10)))
        .replace(/\s+/g, ' ')
        .trim();
}

// ==========================================
// 🔍 SEARCH
// ==========================================

// href = aw://<slug>-<id>
async function searchResults(keyword) {
    try {
        const html = await awHtml(`/search?keyword=${encodeURIComponent(keyword)}`);
        const results = [];
        const seen = {};

        const blocks = String(html).split(/<div class="flw-item/).slice(1);
        for (const block of blocks) {
            const chunk = block.slice(0, 3000);
            const link = chunk.match(/<h3 class="film-name">[\s\S]*?<a[^>]+href="(?:https?:\/\/[^\/"]+)?\/([a-z0-9\-]+-\d+)"[^>]*>([\s\S]*?)<\/a>/);
            if (!link) continue;
            const slug = link[1];
            if (seen[slug]) continue;
            seen[slug] = true;

            const title = decodeEntities(link[2]) || slug;
            const image = (chunk.match(/<img[^>]+src="([^"]+)"/) || [])[1] || "";
            results.push({ title: title, image: decodeEntities(image), href: `aw://${slug}` });
        }
        return JSON.stringify(results);
    } catch (error) {
        return JSON.stringify([]);
    }
}

// ==========================================
// 📖 DETAILS
// ==========================================

function parseHref(url) {
    const slug = String(url).replace('aw://', '').replace(/^\/+|\/+$/g, '');
    const m = slug.match(/-(\d+)$/);
    return { slug: slug, id: m ? m[1] : "" };
}

// <span class="item-head">Aired:</span><span class="name">…</span>
function infoRow(html, label) {
    const re = new RegExp('<span class="item-head">\\s*' + label + '\\s*</span>([\\s\\S]*?)</div>');
    const m = html.match(re);
    if (!m) return "";
    // Several values (genres, studios) are separate links: keep them apart.
    const parts = m[1].split(/<\/a>/).map(part => decodeEntities(part)).filter(part => part);
    return parts.join(', ');
}

async function extractDetails(url) {
    const ref = parseHref(url);
    try {
        const html = await awHtml(`/${ref.slug}`);

        const desc = html.match(/<div class="film-description[^"]*">\s*<div class="text">([\s\S]*?)<\/div>/);
        const description = desc ? decodeEntities(desc[1]) : "";

        const aliases = [infoRow(html, "Synonyms:"), infoRow(html, "Japanese:")].filter(x => x).join(" | ");
        const genres = infoRow(html, "Genres:");
        const aired = infoRow(html, "Aired:");
        const status = infoRow(html, "Status:");

        return JSON.stringify([{
            description: description || "No synopsis available.",
            aliases: [aliases, genres ? `Genres: ${genres}` : ""].filter(x => x).join(" | "),
            airdate: [aired, status].filter(x => x).join(" · ")
        }]);
    } catch (error) {
        return JSON.stringify([{ description: 'Loading error.', aliases: '', airdate: '' }]);
    }
}

// ==========================================
// 📂 EPISODES
// ==========================================

// href = aw-play://<episode id>
async function extractEpisodes(url) {
    const ref = parseHref(url);
    try {
        const data = await awJson(`/api/theme/episode/list/${ref.id}`);
        if (!data || !data.status || !data.html) return JSON.stringify([]);

        const episodes = [];
        const seen = {};
        const re = /<a\b[^>]*class="[^"]*\bep-item\b[^"]*"[^>]*>/g;
        let m;
        while ((m = re.exec(data.html)) !== null) {
            const tag = m[0];
            const id = (tag.match(/data-id="(\d+)"/) || [])[1];
            const number = parseInt((tag.match(/data-number="(\d+)"/) || [])[1], 10);
            if (!id || seen[id]) continue;
            seen[id] = true;
            const title = decodeEntities((tag.match(/\btitle="([^"]*)"/) || [])[1]);
            episodes.push({
                href: `aw-play://${id}`,
                number: isNaN(number) ? episodes.length + 1 : number,
                season: 1,
                title: title || `Episode ${number}`
            });
        }
        episodes.sort((a, b) => a.number - b.number);
        return JSON.stringify(episodes);
    } catch (error) {
        return JSON.stringify([]);
    }
}

// ==========================================
// 🔐 EMBED DECODING
// ==========================================

function base64Bytes(str) {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const clean = String(str).replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
    const out = [];
    let buffer = 0, bits = 0;
    for (let i = 0; i < clean.length; i++) {
        const v = alphabet.indexOf(clean.charAt(i));
        if (v < 0) continue;
        buffer = (buffer << 6) | v;
        bits += 6;
        if (bits >= 8) { bits -= 8; out.push((buffer >> bits) & 255); buffer &= (1 << bits) - 1; }
    }
    return out;
}

function utf8Decode(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length;) {
        const b = bytes[i++];
        if (b < 0x80) s += String.fromCharCode(b);
        else if (b < 0xe0) s += String.fromCharCode(((b & 31) << 6) | (bytes[i++] & 63));
        else if (b < 0xf0) s += String.fromCharCode(((b & 15) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63));
        else {
            const cp = ((b & 7) << 18) | ((bytes[i++] & 63) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63);
            const c = cp - 0x10000;
            s += String.fromCharCode(0xd800 + (c >> 10), 0xdc00 + (c & 1023));
        }
    }
    return s;
}

// base64(XOR(utf8 json, "otaku-embed-v1")) -> object (or null)
function deobfuscate(blob) {
    const raw = base64Bytes(blob);
    const bytes = raw.map((b, i) => b ^ AW_EMBED_KEY.charCodeAt(i % AW_EMBED_KEY.length));
    try { return JSON.parse(utf8Decode(bytes)); } catch (e) { return null; }
}

function originOf(url) {
    const m = String(url).match(/^https?:\/\/[^\/]+/);
    return m ? m[0] : "";
}

// ==========================================
// 🎬 PLAYBACK
// ==========================================

// Standard base64 text -> string (atob is not guaranteed in Sora).
function base64Text(text) {
    return utf8Decode(base64Bytes(text));
}

async function extractStreamUrl(url) {
    const episodeId = String(url).replace('aw-play://', '').replace(/\D/g, '');
    const streams = [];
    const subtitleList = [];

    try {
        const data = await awJson(`/api/theme/episode/servers?episodeId=${encodeURIComponent(episodeId)}`);
        if (!data || !data.status || !data.html) {
            console.log("[Player] AniWatch: no server list");
            return JSON.stringify({ type: "none" });
        }

        // <div class="item server-item" data-type="sub" data-server-name="X" data-hash="…">
        const servers = [];
        const re = /<div\b[^>]*class="[^"]*\bserver-item\b[^"]*"[^>]*>/g;
        let m;
        while ((m = re.exec(data.html)) !== null) {
            const tag = m[0];
            const hash = (tag.match(/data-hash="([^"]+)"/) || [])[1];
            if (!hash) continue;
            servers.push({
                type: (tag.match(/data-type="([^"]+)"/) || [])[1] || "sub",
                name: decodeEntities((tag.match(/data-server-name="([^"]*)"/) || [])[1]) || "Server",
                embed: base64Text(hash)
            });
        }
        if (servers.length === 0) return JSON.stringify({ type: "none" });

        const resolved = await Promise.all(servers.map(async (server) => {
            const page = await getText(server.embed, { "User-Agent": AW_UA, "Accept": "text/html", "Referer": `${AW_BASE}/` });
            const pm = page.match(/window\.__P\s*=\s*"([^"]+)"/);
            if (!pm) return null;
            return deobfuscate(pm[1]);
        }));

        servers.forEach((server, i) => {
            const config = resolved[i];
            if (!config || !config.src) {
                console.log(`[Player] AniWatch: ${server.name} (${server.type}) could not be decoded`);
                return;
            }
            const origin = originOf(server.embed);
            const label = server.type === "dub" ? "Dub" : (server.type === "raw" ? "Raw" : "Sub");
            streams.push({
                title: `${server.name} · ${label}`,
                streamUrl: config.src,
                headers: { "Referer": `${origin}/`, "Origin": origin, "User-Agent": AW_UA }
            });
            // Soft subtitles belong to the sub/raw stream only.
            if (server.type !== "dub" && Array.isArray(config.subtitles)) {
                for (const sub of config.subtitles) {
                    if (sub && sub.src && !subtitleList.some(s => s.url === sub.src)) {
                        subtitleList.push({ url: sub.src, label: sub.label || sub.lang || "Subtitles", isDefault: !!sub.default });
                    }
                }
            }
        });

        if (streams.length === 0) return JSON.stringify({ type: "none" });

        // Sora takes one default subtitle track; prefer English.
        const preferred = subtitleList.filter(s => /english|^en/i.test(s.label))[0] || subtitleList[0];
        return JSON.stringify({
            type: "servers",
            streams: streams,
            subtitles: preferred ? preferred.url : "",
            subtitlesHeaders: {},
            allSubtitles: subtitleList.map(s => ({ url: s.url, language: s.label, default: s.isDefault }))
        });
    } catch (error) {
        console.log(`[Player] AniWatch error: ${error}`);
        return JSON.stringify({ type: "none" });
    }
}
