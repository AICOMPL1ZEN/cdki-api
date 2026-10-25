import Fastify from 'fastify';
import pg from 'pg';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';

// Lokal die .env laden; in Coolify kommen die Variablen
// aus der Ressourcenkonfiguration.
try {
  loadEnvFile(fileURLToPath(new URL('./.env', import.meta.url)));
} catch (error) {
  if (error.code !== 'ENOENT') {
    throw error;
  }
}

const app = Fastify({
  logger: true,
  requestTimeout: 30000,
  bodyLimit: 1048576,
});

const requiredVariables = [
  'PGHOST',
  'PGPORT',
  'PGDATABASE',
  'PGUSER',
  'PGPASSWORD',
];

for (const name of requiredVariables) {
  if (!process.env[name]) {
    throw new Error(`Erforderliche Umgebungsvariable fehlt: ${name}`);
  }
}

const pool = new pg.Pool({
  max: 5,
  connectionTimeoutMillis: 3000,
  idleTimeoutMillis: 30000,
  statement_timeout: 3000,
  query_timeout: 5000,
  application_name: 'cdki-api-local',
});

pool.on('error', () => {
  app.log.error('Hintergrundfehler einer PostgreSQL-Verbindung');
});

app.addHook('onClose', async () => {
  await pool.end();
});

// CORS für www.chancen-der-ki.de und lokale Entwicklung
const ALLOWED_ORIGINS = new Set([
  'https://www.chancen-der-ki.de',
  'https://chancen-der-ki.de',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]);

app.addHook('onRequest', async (request, reply) => {
  const origin = request.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    reply.header('Access-Control-Allow-Origin', origin);
    reply.header('Vary', 'Origin');
  } else {
    reply.header('Access-Control-Allow-Origin', 'https://www.chancen-der-ki.de');
  }
  reply.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  reply.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (request.method === 'OPTIONS') {
    return reply.code(204).send();
  }
});

// Einfacher In-Memory-Cache (10 Minuten TTL), um API-Quotas zu schonen
const memoryCache = new Map();
const CACHE_TTL_MS = 10 * 60 * 1000;

function getCached(key) {
  const entry = memoryCache.get(key);
  if (entry && Date.now() - entry.timestamp < CACHE_TTL_MS) {
    return entry.data;
  }
  return null;
}

function setCached(key, data) {
  memoryCache.set(key, { timestamp: Date.now(), data });
}

// Hilfsfunktion: ISO-8601-Dauer (PT1H2M3S) in Sekunden & lesbares Format umwandeln
function parseIsoDuration(iso) {
  const match = String(iso || '').match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!match) return { seconds: 0, formatted: '' };
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2] || 0);
  const seconds = Number(match[3] || 0);
  const totalSeconds = hours * 3600 + minutes * 60 + seconds;
  const pad = (n) => String(n).padStart(2, '0');
  const formatted = hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${minutes}:${pad(seconds)}`;
  return { seconds: totalSeconds, formatted };
}

// Kanal-ID automatisch über @handle ermitteln, falls nicht als ENV gesetzt
let resolvedChannelId = process.env.YOUTUBE_CHANNEL_ID || '';

// Letzter erfolgreicher Abruf (Fallback bei Fehlern, nie RSS)
let lastGoodYoutubeCatalog = null;

const YT_API = 'https://www.googleapis.com/youtube/v3';

// Einheitlicher Abruf. Die URL (enthält den Key) wird nie geloggt.
async function ytFetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) {
    let reason = '';
    try {
      const body = await res.json();
      reason = body?.error?.errors?.[0]?.reason || body?.error?.message || '';
    } catch {
      // Antwort ohne JSON-Body
    }
    throw new Error(`YouTube API HTTP ${res.status} ${reason}`.trim());
  }
  return res.json();
}

async function fetchPlaylistVideoIds(playlistId, apiKey, maxItems = 500) {
  const ids = [];
  let pageToken = '';
  while (ids.length < maxItems) {
    const url =
      `${YT_API}/playlistItems?part=contentDetails&maxResults=50` +
      `&playlistId=${encodeURIComponent(playlistId)}&key=${apiKey}` +
      (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '');
    const json = await ytFetchJson(url);
    for (const item of json.items || []) {
      const id = item?.contentDetails?.videoId;
      if (id) ids.push(id);
    }
    pageToken = json.nextPageToken;
    if (!pageToken) break;
  }
  return ids;
}

async function resolveYoutubeChannelId() {
  if (resolvedChannelId) return resolvedChannelId;
  const handle = process.env.YOUTUBE_HANDLE || '@chancenderki';
  const cleanHandle = handle.startsWith('@') ? handle : `@${handle}`;
  const apiKey = process.env.YOUTUBE_API_KEY;

  if (apiKey) {
    const url = `${YT_API}/channels?part=id&forHandle=${encodeURIComponent(cleanHandle)}&key=${apiKey}`;
    const json = await ytFetchJson(url);
    const id = json?.items?.[0]?.id;
    if (id) {
      resolvedChannelId = id;
      return id;
    }
  }

  // Fallback nur für die Kanal-ID: öffentliche Kanalseite auslesen
  const pageRes = await fetch(`https://www.youtube.com/${cleanHandle}`, {
    headers: { 'Accept-Language': 'de-DE,de;q=0.9' },
  });
  if (pageRes.ok) {
    const html = await pageRes.text();
    const match = html.match(/"externalId":"(UC[a-zA-Z0-9_-]{22})"/);
    if (match?.[1]) {
      resolvedChannelId = match[1];
      return resolvedChannelId;
    }
  }
  return '';
}

// YouTube-Katalog ausschließlich über die Data API v3.
// Shorts = Playlist UUSH<Kanal> (entspricht /@CHANCENDERKI/shorts).
// Talks  = alle Uploads (UU<Kanal>) abzüglich der Shorts.
async function fetchYoutubeCatalog() {
  const cached = getCached('youtube_catalog');
  if (cached) return cached;

  try {
    const apiKey = process.env.YOUTUBE_API_KEY;
    if (!apiKey) throw new Error('YOUTUBE_API_KEY fehlt in der Umgebung');

    const channelId = await resolveYoutubeChannelId();
    if (!channelId) throw new Error('Kanal-ID nicht ermittelbar');

    const suffix = channelId.slice(2);
    const [allIds, shortIds] = await Promise.all([
      fetchPlaylistVideoIds(`UU${suffix}`, apiKey),
      fetchPlaylistVideoIds(`UUSH${suffix}`, apiKey),
    ]);
    if (allIds.length === 0 && shortIds.length === 0) {
      throw new Error('YouTube lieferte keine Videos');
    }

    const shortSet = new Set(shortIds);
    const ids = [...new Set([...allIds, ...shortIds])];

    const videos = [];
    const shorts = [];

    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50);
      const json = await ytFetchJson(
        `${YT_API}/videos?part=snippet,contentDetails,statistics&id=${chunk.join(',')}&key=${apiKey}`
      );

      for (const v of json.items || []) {
        const { formatted } = parseIsoDuration(v.contentDetails?.duration);
        const item = {
          id: v.id,
          videoId: v.id,
          title: v.snippet?.title || '',
          description: v.snippet?.description || '',
          publishedAt: v.snippet?.publishedAt || '',
          duration: formatted,
          views: v.statistics?.viewCount || '0',
          thumbnail:
            v.snippet?.thumbnails?.maxres?.url ||
            v.snippet?.thumbnails?.high?.url ||
            v.snippet?.thumbnails?.medium?.url ||
            `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`,
        };
        if (shortSet.has(v.id)) shorts.push(item);
        else videos.push(item);
      }
    }

    const byNewest = (a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt));
    videos.sort(byNewest);
    shorts.sort(byNewest);

    const result = {
      source: 'youtube-data-api',
      fetchedAt: new Date().toISOString(),
      stale: false,
      videos,
      shorts,
    };
    lastGoodYoutubeCatalog = result;
    setCached('youtube_catalog', result);
    return result;
  } catch (err) {
    console.error('YouTube API Fehler:', err.message);
    if (lastGoodYoutubeCatalog) {
      return { ...lastGoodYoutubeCatalog, stale: true, lastError: err.message };
    }
    throw err;
  }
}

app.get('/health/live', async () => {
  return {
    status: 'ok',
    service: 'cdki-api',
  };
});

app.get('/health/ready', async (request, reply) => {
  reply.header('Cache-Control', 'no-store');

  try {
    await pool.query('SELECT 1');

    return {
      status: 'ok',
      service: 'cdki-api',
      database: 'connected',
    };
  } catch (error) {
    request.log.warn(
      { dbErrorCode: error.code ?? 'UNKNOWN' },
      'Datenbankprüfung fehlgeschlagen'
    );

    return reply.code(503).send({
      status: 'not_ready',
      service: 'cdki-api',
      database: 'unavailable',
    });
  }
});

app.get('/api/youtube/thumbnail/:id', async (request, reply) => {
  const { id } = request.params;
  if (!id || !/^[A-Za-z0-9_-]{6,20}$/.test(id)) {
    return reply.code(400).send({ error: 'Ungültige Video-ID' });
  }
  const thumbUrl = `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  const res = await fetch(thumbUrl);
  if (!res.ok) {
    return reply.code(404).send({ error: 'Thumbnail nicht gefunden' });
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  reply
    .header('Content-Type', 'image/jpeg')
    .header('Cache-Control', 'public, max-age=86400')
    .send(buffer);
});

// YouTube-Endpunkte
app.get('/api/youtube/videos', async (request, reply) => {
  try {
    const catalog = await fetchYoutubeCatalog();
    return {
      source: catalog.source,
      fetchedAt: catalog.fetchedAt,
      stale: catalog.stale,
      count: catalog.videos.length,
      items: catalog.videos,
    };
  } catch (error) {
    request.log.error({ err: error.message }, 'YouTube-Videos konnten nicht geladen werden');
    return reply.code(503).send({ error: error.message, items: [] });
  }
});

app.get('/api/youtube/shorts', async (request, reply) => {
  try {
    const catalog = await fetchYoutubeCatalog();
    return {
      source: catalog.source,
      fetchedAt: catalog.fetchedAt,
      stale: catalog.stale,
      count: catalog.shorts.length,
      items: catalog.shorts,
    };
  } catch (error) {
    request.log.error({ err: error.message }, 'YouTube-Shorts konnten nicht geladen werden');
    return reply.code(503).send({ error: error.message, items: [] });
  }
});




app.get('/api/youtube/thumbnail/:id', async (request, reply) => {
  const { id } = request.params;
  if (!id || !/^[A-Za-z0-9_-]{6,20}$/.test(id)) {
    return reply.code(400).send({ error: 'Ungültige Video-ID' });
  }
  const thumbUrl = `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  const res = await fetch(thumbUrl);
  if (!res.ok) {
    return reply.code(404).send({ error: 'Thumbnail nicht gefunden' });
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  reply
    .header('Content-Type', 'image/jpeg')
    .header('Cache-Control', 'public, max-age=86400')
    .send(buffer);
});

// YouTube-Endpunkte
app.get('/api/youtube/videos', async (request) => {
  try {
    const catalog = await fetchYoutubeCatalog();
    return { items: catalog.videos };
  } catch (error) {
    request.log.warn({ err: error.message }, 'YouTube-Videos konnten nicht geladen werden');
    return { items: [] };
  }
});

app.get('/api/youtube/shorts', async (request) => {
  try {
    const catalog = await fetchYoutubeCatalog();
    return { items: catalog.shorts };
  } catch (error) {
    request.log.warn({ err: error.message }, 'YouTube-Shorts konnten nicht geladen werden');
    return { items: [] };
  }
});

// Bluesky-Endpunkt (öffentliche API, kein Key nötig)
app.get('/api/social/bluesky', async (request) => {
  try {
    const cached = getCached('bluesky_feed');
    if (cached) return { items: cached };

    const actor = process.env.BLUESKY_HANDLE || 'chancenderki.bsky.social';
    const url = `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(actor)}&limit=8&filter=posts_no_replies`;
    const res = await fetch(url);
    if (!res.ok) return { items: [] };

    const json = await res.json();
    const items = (json.feed || []).map((entry) => {
      const post = entry.post || {};
      const record = post.record || {};
      const uriParts = String(post.uri || '').split('/');
      const rkey = uriParts[uriParts.length - 1] || '';
      const handle = post.author?.handle || actor;
      return {
        id: post.cid || post.uri,
        text: record.text || '',
        createdAt: record.createdAt || post.indexedAt || '',
        likes: post.likeCount || 0,
        reposts: post.repostCount || 0,
        replies: post.replyCount || 0,
        url: rkey ? `https://bsky.app/profile/${handle}/post/${rkey}` : `https://bsky.app/profile/${handle}`,
      };
    });

    setCached('bluesky_feed', items);
    return { items };
  } catch (error) {
    request.log.warn({ err: error.message }, 'Bluesky-Feed konnte nicht geladen werden');
    return { items: [] };
  }
});

// Instagram- und Events-Endpunkte (saubere JSON-Antwort statt HTML-Fallback)
app.get('/api/social/instagram', async () => {
  return { items: [] };
});

app.get('/api/events', async () => {
  return { items: [] };
});

let stopping = false;

async function shutdown(signal) {
  if (stopping) return;
  stopping = true;

  app.log.info({ signal }, 'API wird beendet');

  const timeout = setTimeout(() => {
    app.log.error('Zeitlimit beim Beenden erreicht');
    process.exit(1);
  }, 10000);
  timeout.unref();

  try {
    await app.close();
    clearTimeout(timeout);
  } catch (error) {
    app.log.error(error);
    process.exit(1);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

try {
  await app.listen({
    host: process.env.HOST || '127.0.0.1',
    port: 3001,
  });
} catch (error) {
  app.log.error(error);
  await pool.end();
  process.exit(1);
}
