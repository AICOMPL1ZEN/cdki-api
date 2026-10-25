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

// Hilfsfunktion: Kanal-ID automatisch über @handle ermitteln, falls nicht als ENV gesetzt
let resolvedChannelId = process.env.YOUTUBE_CHANNEL_ID || '';

let lastGoodYoutubeCatalog = null;

async function fetchUploadVideoIds(uploadsPlaylistId, apiKey, maxItems = 300) {
  const ids = [];
  let pageToken = '';
  while (ids.length < maxItems) {
    const url =
      `https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&maxResults=50&playlistId=${uploadsPlaylistId}&key=${apiKey}` +
      (pageToken ? `&pageToken=${pageToken}` : '');
    const res = await fetch(url);
    if (!res.ok) throw new Error(`playlistItems HTTP ${res.status}`);
    const json = await res.json();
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
  const apiKey = process.env.YOUTUBE_API_KEY;

  if (apiKey) {
    const cleanHandle = handle.startsWith('@') ? handle : `@${handle}`;
    const url = `https://www.googleapis.com/youtube/v3/channels?part=id&forHandle=${encodeURIComponent(cleanHandle)}&key=${apiKey}`;
    const res = await fetch(url);
    if (res.ok) {
      const json = await res.json();
      const id = json?.items?.[0]?.id;
      if (id) {
        resolvedChannelId = id;
        return id;
      }
    }
  }

  // Fallback: Aus der öffentlichen Kanalseite auslesen
  const pageRes = await fetch(`https://www.youtube.com/${handle}`, {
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

// YouTube-Daten abrufen (nutzt YouTube Data API v3, falls YOUTUBE_API_KEY vorhanden, sonst RSS-Feed)
async function fetchYoutubeCatalog() {
  const cached = getCached('youtube_catalog');
  if (cached) return cached;

  const apiKey = process.env.YOUTUBE_API_KEY;
  const channelId = await resolveYoutubeChannelId();

  if (!channelId) {
    return { videos: [], shorts: [] };
  }

  // Weg 1: Offizielle YouTube Data API v3 (mit Dauer, Views & Shorts-Trennung)
  if (apiKey) {
    try {
      const uploadsPlaylistId = `UU${channelId.slice(2)}`;
      const videoIds = await fetchUploadVideoIds(uploadsPlaylistId, apiKey);

      const videos = [];
      const shorts = [];

      for (let i = 0; i < videoIds.length; i += 50) {
        const chunk = videoIds.slice(i, i + 50);
        const detailsUrl = `https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails,statistics&id=${chunk.join(',')}&key=${apiKey}`;
        const detailsRes = await fetch(detailsUrl);
        if (!detailsRes.ok) throw new Error(`videos HTTP ${detailsRes.status}`);
        const detailsJson = await detailsRes.json();

        for (const v of detailsJson.items || []) {
          const { seconds, formatted } = parseIsoDuration(v.contentDetails?.duration);
          const title = v.snippet?.title || '';
          const description = v.snippet?.description || '';
          const isShort =
            (seconds > 0 && seconds <= 180 && /#shorts/i.test(`${title} ${description}`)) ||
            (seconds > 0 && seconds <= 65);

          const item = {
            id: v.id,
            videoId: v.id,
            title,
            description,
            publishedAt: v.snippet?.publishedAt || '',
            duration: formatted,
            views: v.statistics?.viewCount || '0',
            thumbnail:
              v.snippet?.thumbnails?.maxres?.url ||
              v.snippet?.thumbnails?.high?.url ||
              v.snippet?.thumbnails?.medium?.url ||
              `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`,
          };

          if (isShort) shorts.push(item);
          else videos.push(item);
        }
      }

      const byNewest = (a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt));
      videos.sort(byNewest);
      shorts.sort(byNewest);

      if (videos.length > 0 || shorts.length > 0) {
        const result = { videos, shorts };
        lastGoodYoutubeCatalog = result;
        setCached('youtube_catalog', result);
        return result;
      }
    } catch (err) {
      console.error('YouTube API Fehler:', err.message);
      if (lastGoodYoutubeCatalog) return lastGoodYoutubeCatalog;
    }
  }


  // Weg 2: Öffentlicher YouTube-RSS-Feed (funktioniert sofort ohne API-Key)
  const rssUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
  const rssRes = await fetch(rssUrl);
  if (!rssRes.ok) {
    return { videos: [], shorts: [] };
  }

  const xml = await rssRes.text();
  const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map((m) => m[1]);
  const videos = [];
  const shorts = [];

  for (const entry of entries) {
    const videoId = entry.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)?.[1] || '';
    const title = entry.match(/<title>([^<]+)<\/title>/)?.[1] || '';
    const publishedAt = entry.match(/<published>([^<]+)<\/published>/)?.[1] || '';
    const description = entry.match(/<media:description>([\s\S]*?)<\/media:description>/)?.[1] || '';
    const views = entry.match(/views="(\d+)"/)?.[1] || '';

    if (!videoId) continue;

    const item = {
      id: videoId,
      videoId,
      title,
      description,
      publishedAt,
      duration: '',
      views,
      thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    };

    if (/#shorts/i.test(`${title} ${description}`)) {
      shorts.push(item);
    } else {
      videos.push(item);
    }
  }

  const result = { videos, shorts };
  setCached('youtube_catalog', result);
  return result;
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
