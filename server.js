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
  'http://localhost:4174',
  'http://127.0.0.1:4174',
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
  reply.header(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, x-admin-token, x-cms-user-email'
  );

  if (request.method === 'OPTIONS') {
    return reply.code(204).send();
  }
});

// Healthchecks für Coolify
app.get('/health/live', async () => {
  return { status: 'ok' };
});

app.get('/health/ready', async (request, reply) => {
  try {
    await pool.query('SELECT 1');
    return { status: 'ok', database: 'up' };
  } catch {
    return reply.code(503).send({ status: 'degraded', database: 'down' });
  }
});

// Einfacher In-Memory-Cache (10 Minuten TTL), um API-Quotas zu schonen
const memoryCache = new Map();
const CACHE_TTL_MS = 10 * 60 * 1000;

function getCached(key, customTtlMs = CACHE_TTL_MS) {
  const entry = memoryCache.get(key);
  if (entry && Date.now() - entry.timestamp < customTtlMs) {
    return entry.data;
  }
  return null;
}

function setCached(key, data) {
  memoryCache.set(key, { timestamp: Date.now(), data });
}

function decodeHtmlEntities(str = '') {
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\u00a0/g, ' ')
    .trim();
}

// ─── Rollen & Rechte Definitionen (PaaS-Logik mit Checkboxen) ────────────────
const ROLE_DEFAULT_PERMISSIONS = {
  'Super-Admin': {
    blog_create: true,
    blog_edit: true,
    blog_publish: true,
    blog_delete: true,
    events_manage: true,
    users_manage: true,
  },
  Admin: {
    blog_create: true,
    blog_edit: true,
    blog_publish: true,
    blog_delete: true,
    events_manage: true,
    users_manage: false,
  },
  'Redakteur:in': {
    blog_create: true,
    blog_edit: true,
    blog_publish: true,
    blog_delete: false,
    events_manage: false,
    users_manage: false,
  },
  User: {
    blog_create: true,
    blog_edit: false,
    blog_publish: false,
    blog_delete: false,
    events_manage: false,
    users_manage: false,
  },
};

const SEED_USERS = [
  {
    id: 'boris-thienert',
    name: 'Jan Boris Thienert',
    email: 'hello@compl1zen.ai',
    role: 'Super-Admin',
    permissions: ROLE_DEFAULT_PERMISSIONS['Super-Admin'],
    accessCode: '',
    active: true,
  },
  {
    id: 'redaktion-cdki',
    name: 'CDKI Redaktionsteam',
    email: 'redaktion@chancen-der-ki.de',
    role: 'Redakteur:in',
    permissions: ROLE_DEFAULT_PERMISSIONS['Redakteur:in'],
    accessCode: '',
    active: true,
  },
];

// ─── Initiale Blog-Beiträge (PostgreSQL) ────────────────────────────────────
const SEED_BLOG_POSTS = [
  {
    id: 'ki-im-mittelstand-change-management-2026',
    slug: 'ki-im-mittelstand-change-management-2026',
    title: 'Warum KI-Projekte selten an der Technik scheitern – sondern am Mitnehmen der Menschen',
    subtitle: 'Impulse aus unserer Fishbowl-Diskussion und dem DIWODO-Messepodcast',
    category: 'Responsible AI & Praxis',
    readingTime: '4 Min. Lesezeit',
    authorName: 'Jan Boris Thienert',
    authorRole: 'Gründer CHANCEN DER KI®',
    publishedAt: '2026-11-05T10:00:00+01:00',
    featured: true,
    status: 'published',
    tags: ['Change Management', 'Mittelstand', 'AI for Good', 'DIWODO'],
    excerpt:
      'Viele Unternehmen starten KI-Initiativen mit einer reinen Tool-Auswahl. In der Praxis entscheidet jedoch etwas ganz anderes über den Erfolg: psychologische Sicherheit, echte Beteiligung und klare Leitplanken im Alltag.',
    content: `Wenn wir in unseren Community-Events und AI Coffee Talks mit Verantwortlichen aus dem deutschsprachigen Mittelstand sprechen, zeigt sich fast immer dasselbe Muster: Die Lizenz für das erste große Sprachmodell ist schnell beschafft – doch nach wenigen Wochen stagniert die Nutzung im Team.

## 1. KI-Kummer ernst nehmen statt weglächeln

Veränderung erzeugt Reibung. Wer im Arbeitsalltag plötzlich hört, dass Prozesse „jetzt mit KI automatisiert“ werden, fragt sich völlig zu Recht: Was bedeutet das für meine eigene Rolle und meine Wertschätzung im Unternehmen? Erst wenn Führungskräfte diesen KI-Kummer offen ansprechen, entsteht der Raum für Neugier.

## 2. Vom Top-Down-Rollout zur echten Beteiligung

Statt fertige Prompt-Vorgaben von oben zu verordnen, funktionieren offene Lernformate wie Barcamps, interne Erfahrungsaustausche und Tandem-Teams deutlich besser. Mitarbeitende wissen selbst am besten, welche repetitiven Aufgaben ihnen im Alltag Zeit rauben.

## 3. Klare Leitplanken geben Sicherheit

Verantwortungsvolle KI (Responsible AI) ist kein Bremsklotz, sondern das Sicherheitsnetz, das mutiges Ausprobieren überhaupt erst möglich macht. Wenn klar geregelt ist, welche Daten in welches System dürfen und wo der Mensch immer die letzte Entscheidung trifft, wächst das Vertrauen im gesamten Team.`,
  },
  {
    id: 'barcamp-kultur-gemeinsam-lernen',
    slug: 'barcamp-kultur-gemeinsam-lernen',
    title: '6 Jahre CHANCEN DER KI®: Warum offener Erfahrungsaustausch wichtiger ist als jeder Hype',
    subtitle: 'Ein Blick hinter die Kulissen der größten deutschsprachigen KI-Community',
    category: 'Community & Events',
    readingTime: '3 Min. Lesezeit',
    authorName: 'CDKI Redaktionsteam',
    authorRole: 'Community Redaktion',
    publishedAt: '2026-10-28T09:00:00+01:00',
    featured: false,
    status: 'published',
    tags: ['Community', 'Barcamp', 'AI Coffee Talk', 'Netzwerk'],
    excerpt:
      'Mit über 26.000 Mitgliedern zeigt unsere Community jeden Tag, wie wertvoll der ehrliche Austausch auf Augenhöhe ist – jenseits von Marketing-Folien und leeren Versprechungen.',
    content: `Seit unserer Gründung im Oktober 2020 verfolgen wir bei CHANCEN DER KI® ein klares Ziel: Künstliche Intelligenz verständlich, nahbar und verantwortungsvoll in die Praxis zu bringen.

## Was unsere Formate besonders macht

Ob beim wöchentlichen Blick auf neue Entwicklungen, in unseren AI Coffee Talks auf YouTube oder vor Ort bei regionalen Meetups und Barcamps: Bei uns stehen echte Praxiserfahrungen im Mittelpunkt. Was hat im Betrieb wirklich funktioniert? Wo lagen die Stolpersteine?

## Mach mit und bring Deine Perspektive ein

Unser neuer Community-Blog öffnet genau diesen Raum auch für längere Fachbeiträge, Rückblicke und Gastimpulse aus der Community. Wenn Du ein Thema teilen möchtest, sprich uns jederzeit über unsere LinkedIn-Gruppe oder bei einem unserer nächsten Events an!`,
  },
];

// ─── Events & LinkedIn-Events (PostgreSQL) ───────────────────────────────────
const SEED_EVENTS = [
  {
    id: 'ki-weihnachts-barcamp-2026',
    title: 'KI-Weihnachts-Barcamp 2026',
    startsAt: '2026-12-11T09:00:00+01:00',
    endsAt: '2026-12-11T16:00:00+01:00',
    location: 'Online · LinkedIn Event',
    mode: 'Online · Kostenlos',
    tags: ['Barcamp', 'CHANCEN DER KI', 'AI Performance Academy'],
    url: 'https://www.linkedin.com/events/ki-weihnachts-barcamp20267525292751828152320/',
    ctaLabel: 'Zur Anmeldung auf LinkedIn',
    description:
      'Unser kostenloses Online-Barcamp zum Jahresabschluss – gemeinsam veranstaltet von CHANCEN DER KI und der AI Performance Academy. Bring Deine Themen, Fragen und Praxis-Sessions rund um Künstliche Intelligenz ein und vernetze Dich mit der Community. Alle Details und die kostenlose Anmeldung findest Du direkt im LinkedIn-Event.',
    status: 'published',
  },
  {
    id: 'kicu-ulm-2026-11-04',
    title: 'KI im Betrieb – konkret, ehrlich, zum Mitmachen',
    startsAt: '2026-11-04T17:30:00+01:00',
    endsAt: '2026-11-04T20:30:00+01:00',
    location: 'KICU – Künstliche Intelligenz Campus Ulm',
    mode: 'Vor Ort',
    tags: ['Fishbowl', 'Netzwerken'],
    url: 'https://www.chancen-der-ki.de/#events',
    ctaLabel: 'Ticket sichern',
    description:
      'Praxisnahe Einblicke, offene Fishbowl-Diskussion und direktes Netzwerken vor Ort im KICU Ulm.',
    status: 'published',
  },
];

async function ensureDatabaseTablesAndSeed() {
  // 1. Events-Tabelle
  await pool.query(`
    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      starts_at TIMESTAMPTZ NOT NULL,
      ends_at TIMESTAMPTZ,
      location TEXT NOT NULL DEFAULT 'Online · LinkedIn Event',
      mode TEXT NOT NULL DEFAULT 'Online · Kostenlos',
      tags JSONB NOT NULL DEFAULT '[]'::jsonb,
      url TEXT NOT NULL DEFAULT '',
      cta_label TEXT NOT NULL DEFAULT 'Zur Anmeldung',
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'published',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  for (const ev of SEED_EVENTS) {
    await pool.query(
      `
      INSERT INTO events (
        id, title, starts_at, ends_at, location, mode, tags, url, cta_label, description, status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11)
      ON CONFLICT (id) DO NOTHING;
      `,
      [
        ev.id,
        ev.title,
        ev.startsAt,
        ev.endsAt,
        ev.location,
        ev.mode,
        JSON.stringify(ev.tags || []),
        ev.url,
        ev.ctaLabel,
        ev.description,
        ev.status || 'published',
      ]
    );
  }

  // 2. CMS-Rollen & Nutzer-Tabelle
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cms_users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      role TEXT NOT NULL DEFAULT 'Redakteur:in',
      permissions JSONB NOT NULL DEFAULT '{}'::jsonb,
      access_code TEXT NOT NULL DEFAULT '',
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  for (const u of SEED_USERS) {
    await pool.query(
      `
      INSERT INTO cms_users (id, name, email, role, permissions, access_code, active)
      VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
      ON CONFLICT (id) DO NOTHING;
      `,
      [
        u.id,
        u.name,
        u.email.toLowerCase(),
        u.role,
        JSON.stringify(u.permissions || ROLE_DEFAULT_PERMISSIONS[u.role] || {}),
        u.accessCode || '',
        u.active !== false,
      ]
    );
  }

  // 3. Blog-Posts-Tabelle
  await pool.query(`
    CREATE TABLE IF NOT EXISTS blog_posts (
      id TEXT PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'KI-Praxis',
      reading_time TEXT NOT NULL DEFAULT '3 Min. Lesezeit',
      author_name TEXT NOT NULL DEFAULT 'CHANCEN DER KI® Redaktion',
      author_role TEXT NOT NULL DEFAULT 'Redaktion',
      published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      featured BOOLEAN NOT NULL DEFAULT FALSE,
      status TEXT NOT NULL DEFAULT 'published',
      tags JSONB NOT NULL DEFAULT '[]'::jsonb,
      excerpt TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      cover_image TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  for (const post of SEED_BLOG_POSTS) {
    await pool.query(
      `
      INSERT INTO blog_posts (
        id, slug, title, subtitle, category, reading_time,
        author_name, author_role, published_at, featured, status,
        tags, excerpt, content, cover_image
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14, $15)
      ON CONFLICT (id) DO NOTHING;
      `,
      [
        post.id,
        post.slug,
        post.title,
        post.subtitle || '',
        post.category || 'KI-Praxis',
        post.readingTime || '3 Min. Lesezeit',
        post.authorName || 'Jan Boris Thienert',
        post.authorRole || 'CHANCEN DER KI®',
        post.publishedAt,
        Boolean(post.featured),
        post.status || 'published',
        JSON.stringify(post.tags || []),
        post.excerpt || '',
        post.content || '',
        post.coverImage || '',
      ]
    );
  }
}

function mapDbRowToEvent(row) {
  return {
    id: row.id,
    title: row.title,
    start: row.starts_at ? new Date(row.starts_at).toISOString() : null,
    end: row.ends_at ? new Date(row.ends_at).toISOString() : null,
    location: row.location || 'Online · LinkedIn Event',
    mode: row.mode || 'Online',
    tags: Array.isArray(row.tags) ? row.tags : [],
    url: row.url || '',
    ctaLabel: row.cta_label || 'Zur Anmeldung',
    cta_label: row.cta_label || 'Zur Anmeldung',
    description: row.description || '',
    status: row.status || 'published',
  };
}

function mapDbRowToBlogPost(row) {
  return {
    id: row.id,
    slug: row.slug || row.id,
    title: row.title,
    subtitle: row.subtitle || '',
    category: row.category || 'KI-Praxis',
    readingTime: row.reading_time || '3 Min. Lesezeit',
    authorName: row.author_name || 'Jan Boris Thienert',
    authorRole: row.author_role || 'CHANCEN DER KI®',
    publishedAt: row.published_at ? new Date(row.published_at).toISOString() : new Date().toISOString(),
    featured: Boolean(row.featured),
    status: row.status || 'published',
    tags: Array.isArray(row.tags) ? row.tags : [],
    excerpt: row.excerpt || '',
    content: row.content || '',
    coverImage: row.cover_image || '',
  };
}

function mapDbRowToCmsUser(row) {
  const defaultPerms = ROLE_DEFAULT_PERMISSIONS[row.role] || ROLE_DEFAULT_PERMISSIONS['Redakteur:in'];
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    permissions: { ...defaultPerms, ...(row.permissions || {}) },
    hasAccessCode: Boolean(row.access_code && String(row.access_code).trim().length > 0),
    active: Boolean(row.active),
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
  };
}

function slugifyId(input = '') {
  return String(input)
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

async function fetchLinkedInEventMeta(url) {
  try {
    const parsed = new URL(url);
    if (!parsed.hostname.endsWith('linkedin.com')) return {};
    const res = await fetch(parsed.toString(), {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; CDKI-EventBot/1.0; +https://www.chancen-der-ki.de)',
        'Accept-Language': 'de-DE,de;q=0.9',
      },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return {};
    const html = await res.text();
    const ogTitle =
      html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i)?.[1] ||
      html.match(/<title>([^<]+)<\/title>/i)?.[1] ||
      '';
    const ogDesc =
      html.match(/<meta[^>]+property="og:description"[^>]+content="([^"]+)"/i)?.[1] ||
      html.match(/<meta[^>]+name="description"[^>]+content="([^"]+)"/i)?.[1] ||
      '';
    return {
      title: decodeHtmlEntities(ogTitle.replace(/\s*\|\s*LinkedIn.*$/i, '')),
      description: decodeHtmlEntities(ogDesc),
    };
  } catch {
    return {};
  }
}

function extractRequestToken(request) {
  const headerToken = String(request.headers['x-admin-token'] || '').trim();
  if (headerToken) return headerToken;
  const authHeader = String(request.headers.authorization || '');
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return '';
}

// Authentifiziert entweder über Master-Token (ADMIN_API_TOKEN) oder über
// einen angelegten CMS-User (E-Mail + persönlicher Zugangscode bzw. Master-Token)
async function resolveAuthActor(request, reply, requiredPermission = null) {
  const expectedToken = process.env.ADMIN_API_TOKEN;
  if (!expectedToken) {
    reply.code(503).send({
      error: 'ADMIN_API_TOKEN ist in Coolify noch nicht gesetzt.',
    });
    return null;
  }

  const token = extractRequestToken(request);
  const userEmail = String(request.headers['x-cms-user-email'] || '').trim().toLowerCase();

  if (!token) {
    reply.code(401).send({ error: 'Bitte Admin-Token oder Zugangscode eingeben.' });
    return null;
  }

  let actor = null;

  // Fall 1: Spezifische Nutzer-E-Mail wurde mitgeschickt
  if (userEmail) {
    try {
      const res = await pool.query(
        'SELECT * FROM cms_users WHERE LOWER(email) = $1 AND active = TRUE LIMIT 1',
        [userEmail]
      );
      const userRow = res.rows[0];
      if (userRow) {
        const personalCode = String(userRow.access_code || '').trim();
        const validMaster = token === expectedToken;
        const validPersonal = personalCode.length >= 4 && token === personalCode;
        if (validMaster || validPersonal) {
          actor = mapDbRowToCmsUser(userRow);
        }
      }
    } catch {
      // Fallback auf Master-Token
    }
  }

  // Fall 2: Master-Token ohne spezifische E-Mail -> Super-Admin
  if (!actor && token === expectedToken) {
    actor = {
      id: 'super-admin',
      name: 'Jan Boris Thienert (Super-Admin)',
      email: 'hello@compl1zen.ai',
      role: 'Super-Admin',
      permissions: ROLE_DEFAULT_PERMISSIONS['Super-Admin'],
      active: true,
    };
  }

  if (!actor) {
    reply.code(401).send({ error: 'Zugangscode oder Admin-Token ungültig.' });
    return null;
  }

  if (
    requiredPermission &&
    actor.role !== 'Super-Admin' &&
    !actor.permissions?.[requiredPermission]
  ) {
    reply.code(403).send({
      error: `Deine Rolle (${actor.role}) hat keine Berechtigung für: ${requiredPermission}`,
    });
    return null;
  }

  return actor;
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

// ─── Spreadshop Integration (Shop-ID 1575254) ────────────────────────────────
const SPREADSHOP_ID = process.env.SPREADSHOP_ID || '1575254';
const SPREADSHOP_BASE_URL = (process.env.SPREADSHOP_URL || 'https://chancen-der-ki.myspreadshop.de').replace(/\/+$/, '');
const SPREADSHOP_ALL_URL = `${SPREADSHOP_BASE_URL}/all`;
const SHOP_CACHE_TTL_MS = 15 * 60 * 1000; // 15 Minuten Cache

let shopCache = {
  items: null,
  fetchedAt: 0,
};

function parseSpreadshopAllHtml(html, apiBaseUrl = '') {
  const items = [];
  const seen = new Set();

  const tileRegex = /<div class="sprd-product-tile">([\s\S]*?)<\/div>\s*<\/div>\s*<\/li>/g;
  let match;

  while ((match = tileRegex.exec(html)) !== null) {
    const block = match[1];

    const linkMatch = block.match(/<a[^>]+class="sprd-product-tile__overlay"[^>]+href="([^"]+)"/i);
    const titleMatch =
      block.match(/<p[^>]+class="sprd-product-tile__product-info__name"[^>]*>([\s\S]*?)<\/p>/i) ||
      block.match(/<a[^>]+class="sprd-product-tile__overlay"[^>]+title="([^"]+)"/i);
    const imgMatch = block.match(/<img[^>]+src="(https:\/\/image\.spreadshirtmedia\.net\/[^"]+)"/i);
    const priceMatch = block.match(/<p[^>]+class="sprd-product-tile__product-info__price"[^>]*>([\s\S]*?)<\/p>/i);

    if (!linkMatch || !titleMatch) continue;

    const rawHref = decodeHtmlEntities(linkMatch[1]);
    const productUrl = rawHref.startsWith('http')
      ? rawHref
      : `${SPREADSHOP_BASE_URL}${rawHref.startsWith('/') ? '' : '/'}${rawHref}`;

    const sellableMatch = rawHref.match(/[?&]sellable=([^&]+)/i);
    const id = sellableMatch ? sellableMatch[1] : rawHref;
    if (seen.has(id)) continue;
    seen.add(id);

    const title = decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, ''));
    const price = priceMatch ? decodeHtmlEntities(priceMatch[1].replace(/<[^>]+>/g, '')) : '';

    let rawImageUrl = imgMatch ? decodeHtmlEntities(imgMatch[1]) : '';
    if (rawImageUrl) {
      rawImageUrl = rawImageUrl
        .replace(/([?&])width=\d+/i, '$1width=600')
        .replace(/([?&])height=\d+/i, '$1height=600');
    }

    const colors = [];
    const colorRegex = /<button[^>]+title="([^"]+)"[^>]+style="background-color:(#[0-9a-fA-F]{3,6})/gi;
    let cMatch;
    while ((cMatch = colorRegex.exec(block)) !== null) {
      colors.push({
        name: decodeHtmlEntities(cMatch[1]),
        hex: cMatch[2],
      });
    }

    const proxyImageUrl = rawImageUrl
      ? `${apiBaseUrl}/api/shop/image?url=${encodeURIComponent(rawImageUrl)}`
      : '';

    items.push({
      id,
      title,
      price,
      productUrl,
      imageUrl: proxyImageUrl,
      colors,
    });
  }

  return items;
}

async function fetchSpreadshopProducts(apiBaseUrl) {
  const now = Date.now();
  if (shopCache.items && shopCache.items.length > 0 && now - shopCache.fetchedAt < SHOP_CACHE_TTL_MS) {
    return {
      shopId: SPREADSHOP_ID,
      shopUrl: SPREADSHOP_ALL_URL,
      fetchedAt: new Date(shopCache.fetchedAt).toISOString(),
      stale: false,
      count: shopCache.items.length,
      items: shopCache.items,
    };
  }

  const res = await fetch(SPREADSHOP_ALL_URL, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; CDKI-ShopPreview/1.0; +https://www.chancen-der-ki.de)',
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'de-DE,de;q=0.9',
    },
    signal: AbortSignal.timeout(10000),
  });

  if (!res.ok) {
    throw new Error(`Spreadshop request failed with status ${res.status}`);
  }

  const html = await res.text();
  const items = parseSpreadshopAllHtml(html, apiBaseUrl);

  if (items.length > 0) {
    shopCache = { items, fetchedAt: now };
  }

  return {
    shopId: SPREADSHOP_ID,
    shopUrl: SPREADSHOP_ALL_URL,
    fetchedAt: new Date(now).toISOString(),
    stale: false,
    count: items.length,
    items,
  };
}

app.get('/api/shop/products', async (request, reply) => {
  const proto = (request.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
  const host = request.headers['x-forwarded-host'] || request.headers.host || 'api.chancen-der-ki.de';
  const apiBaseUrl = `${proto}://${host}`;

  try {
    const payload = await fetchSpreadshopProducts(apiBaseUrl);
    reply.header('Cache-Control', 'public, max-age=300');
    return payload;
  } catch (err) {
    request.log.error({ err }, 'Failed to fetch Spreadshop products');
    if (shopCache.items && shopCache.items.length > 0) {
      return {
        shopId: SPREADSHOP_ID,
        shopUrl: SPREADSHOP_ALL_URL,
        fetchedAt: new Date(shopCache.fetchedAt).toISOString(),
        stale: true,
        count: shopCache.items.length,
        items: shopCache.items,
      };
    }
    return reply.code(502).send({
      error: 'SHOP_UNAVAILABLE',
      shopUrl: SPREADSHOP_ALL_URL,
      items: [],
    });
  }
});

app.get('/api/shop/image', async (request, reply) => {
  const rawUrl = String(request.query?.url || '');
  if (!rawUrl) {
    return reply.code(400).send({ error: 'Missing url parameter' });
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return reply.code(400).send({ error: 'Invalid url parameter' });
  }

  const allowedHosts = new Set([
    'image.spreadshirtmedia.net',
    'image.spreadshirtmedia.com',
    'shop.myspreadshop.de',
  ]);
  if (parsed.protocol !== 'https:' || !allowedHosts.has(parsed.hostname)) {
    return reply.code(403).send({ error: 'Host not allowed' });
  }

  try {
    const upstream = await fetch(parsed.toString(), {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; CDKI-ShopImageProxy/1.0)',
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(10000),
    });

    if (!upstream.ok) {
      return reply.code(upstream.status).send({ error: 'Upstream image error' });
    }

    const contentType = upstream.headers.get('content-type') || 'image/png';
    const buffer = Buffer.from(await upstream.arrayBuffer());

    reply
      .header('Content-Type', contentType)
      .header('Cache-Control', 'public, max-age=86400, immutable')
      .send(buffer);
  } catch (err) {
    request.log.error({ err }, 'Failed to proxy Spreadshop image');
    return reply.code(502).send({ error: 'Image proxy failed' });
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

// Instagram-Endpunkt
app.get('/api/social/instagram', async () => {
  return { items: [] };
});

// ─── Öffentliche & Admin Events-Endpunkte ────────────────────────────────────
app.get('/api/events', async (request) => {
  try {
    const result = await pool.query(
      `
      SELECT id, title, starts_at, ends_at, location, mode, tags, url, cta_label, description, status
      FROM events
      WHERE status = 'published'
      ORDER BY starts_at ASC;
      `
    );
    return {
      source: 'postgres',
      count: result.rows.length,
      items: result.rows.map(mapDbRowToEvent),
    };
  } catch (error) {
    request.log.warn({ err: error.message }, 'Events aus PostgreSQL nicht abrufbar, nutze Fallback');
    return {
      source: 'fallback',
      count: SEED_EVENTS.length,
      items: SEED_EVENTS.map((ev) => ({
        id: ev.id,
        title: ev.title,
        start: ev.startsAt,
        end: ev.endsAt,
        location: ev.location,
        mode: ev.mode,
        tags: ev.tags,
        url: ev.url,
        ctaLabel: ev.ctaLabel,
        cta_label: ev.ctaLabel,
        description: ev.description,
        status: ev.status || 'published',
      })),
    };
  }
});

// Admin-Liste aller Events (auch Entwürfe) für EventAdminModal
app.get('/api/admin/events', async (request, reply) => {
  const actor = await resolveAuthActor(request, reply, 'events_manage');
  if (!actor) return;

  const result = await pool.query(
    `
    SELECT id, title, starts_at, ends_at, location, mode, tags, url, cta_label, description, status
    FROM events
    ORDER BY starts_at ASC;
    `
  );
  return {
    source: 'postgres',
    actor,
    count: result.rows.length,
    items: result.rows.map(mapDbRowToEvent),
  };
});

// LinkedIn-Vorschau für EventAdminModal
app.post('/api/events/import-linkedin', async (request, reply) => {
  const actor = await resolveAuthActor(request, reply, 'events_manage');
  if (!actor) return;

  const url = String(request.body?.url || '').trim();
  if (!url) {
    return reply.code(400).send({ error: 'Bitte eine LinkedIn-Event-URL angeben.' });
  }
  const meta = await fetchLinkedInEventMeta(url);
  return {
    url,
    title: meta.title || '',
    description: meta.description || '',
    location: 'Online · LinkedIn Event',
    mode: 'Online · Kostenlos',
    ctaLabel: 'Zur Anmeldung auf LinkedIn',
    tags: ['LinkedIn Event', 'CHANCEN DER KI'],
  };
});

// Neues Event oder LinkedIn-Event anlegen / aktualisieren (Upsert)
app.post('/api/events', async (request, reply) => {
  const actor = await resolveAuthActor(request, reply, 'events_manage');
  if (!actor) return;

  const body = request.body || {};
  const rawUrl = String(body.url || body.linkedinUrl || '').trim();
  const isLinkedIn = rawUrl.includes('linkedin.com/events/');

  let meta = {};
  if (isLinkedIn && (!body.title || !body.description)) {
    meta = await fetchLinkedInEventMeta(rawUrl);
  }

  const title = String(body.title || meta.title || '').trim();
  const startsAt = body.start || body.startsAt;
  if (!title || !startsAt) {
    return reply.code(400).send({
      error: 'Bitte mindestens Titel und Startdatum angeben.',
    });
  }

  const endsAt = body.end || body.endsAt || null;
  const id = String(body.id || slugifyId(`${title}-${String(startsAt).slice(0, 10)}`)).trim();
  const location = String(
    body.location || (isLinkedIn ? 'Online · LinkedIn Event' : 'Online / DACH')
  ).trim();
  const mode = String(body.mode || (isLinkedIn ? 'Online · Kostenlos' : 'Online')).trim();
  const tags = Array.isArray(body.tags)
    ? body.tags
    : isLinkedIn
      ? ['LinkedIn Event', 'CHANCEN DER KI']
      : [];
  const ctaLabel = String(
    body.ctaLabel || body.cta_label || (isLinkedIn ? 'Zur Anmeldung auf LinkedIn' : 'Zur Anmeldung')
  ).trim();
  const description = String(body.description || meta.description || '').trim();
  const status = String(body.status || 'published').trim();

  const result = await pool.query(
    `
    INSERT INTO events (
      id, title, starts_at, ends_at, location, mode, tags, url, cta_label, description, status, updated_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, NOW())
    ON CONFLICT (id) DO UPDATE SET
      title = EXCLUDED.title,
      starts_at = EXCLUDED.starts_at,
      ends_at = EXCLUDED.ends_at,
      location = EXCLUDED.location,
      mode = EXCLUDED.mode,
      tags = EXCLUDED.tags,
      url = EXCLUDED.url,
      cta_label = EXCLUDED.cta_label,
      description = EXCLUDED.description,
      status = EXCLUDED.status,
      updated_at = NOW()
    RETURNING *;
    `,
    [id, title, startsAt, endsAt, location, mode, JSON.stringify(tags), rawUrl, ctaLabel, description, status]
  );

  return { item: mapDbRowToEvent(result.rows[0]) };
});

app.delete('/api/events/:id', async (request, reply) => {
  const actor = await resolveAuthActor(request, reply, 'events_manage');
  if (!actor) return;
  const { id } = request.params;
  await pool.query('DELETE FROM events WHERE id = $1', [id]);
  return { deleted: id };
});

// ─── Blog-Endpunkte (Öffentlich & Redaktions-CMS) ────────────────────────────
app.get('/api/blog', async (request) => {
  try {
    const result = await pool.query(
      `
      SELECT *
      FROM blog_posts
      WHERE status = 'published'
      ORDER BY featured DESC, published_at DESC;
      `
    );
    return {
      source: 'postgres',
      count: result.rows.length,
      items: result.rows.map(mapDbRowToBlogPost),
    };
  } catch (error) {
    request.log.warn({ err: error.message }, 'Blog aus PostgreSQL nicht abrufbar, nutze Fallback');
    return {
      source: 'fallback',
      count: SEED_BLOG_POSTS.length,
      items: SEED_BLOG_POSTS,
    };
  }
});

app.get('/api/admin/blog', async (request, reply) => {
  const actor = await resolveAuthActor(request, reply);
  if (!actor) return;

  const result = await pool.query(
    `
    SELECT *
    FROM blog_posts
    ORDER BY published_at DESC, updated_at DESC;
    `
  );
  return {
    source: 'postgres',
    actor,
    count: result.rows.length,
    items: result.rows.map(mapDbRowToBlogPost),
  };
});

app.post('/api/blog', async (request, reply) => {
  const body = request.body || {};
  const isPublishing = (body.status || 'published') === 'published';
  const requiredPerm = body.id ? 'blog_edit' : 'blog_create';

  const actor = await resolveAuthActor(request, reply, requiredPerm);
  if (!actor) return;

  if (isPublishing && actor.role !== 'Super-Admin' && !actor.permissions?.blog_publish) {
    return reply.code(403).send({
      error: 'Deine Rolle kann Beiträge als Entwurf speichern, aber noch nicht direkt veröffentlichen.',
    });
  }

  const title = String(body.title || '').trim();
  if (!title) {
    return reply.code(400).send({ error: 'Bitte einen Titel für den Blog-Beitrag eingeben.' });
  }

  const id = String(body.id || slugifyId(title) || `post-${Date.now()}`).trim();
  const slug = String(body.slug || id).trim();
  const subtitle = String(body.subtitle || '').trim();
  const category = String(body.category || 'KI-Praxis').trim();
  const content = String(body.content || '').trim();
  const wordCount = content.split(/\s+/).filter(Boolean).length;
  const readingTime = String(
    body.readingTime || `${Math.max(1, Math.round(wordCount / 180))} Min. Lesezeit`
  ).trim();
  const authorName = String(body.authorName || actor.name || 'Jan Boris Thienert').trim();
  const authorRole = String(body.authorRole || actor.role || 'CHANCEN DER KI®').trim();
  const publishedAt = body.publishedAt || new Date().toISOString();
  const featured = Boolean(body.featured);
  const status = String(body.status || 'published').trim();
  const tags = Array.isArray(body.tags)
    ? body.tags
    : String(body.tags || '')
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
  const excerpt = String(
    body.excerpt || content.replace(/#+\s*/g, '').slice(0, 220).trim()
  ).trim();
  const coverImage = String(body.coverImage || '').trim();

  const result = await pool.query(
    `
    INSERT INTO blog_posts (
      id, slug, title, subtitle, category, reading_time,
      author_name, author_role, published_at, featured, status,
      tags, excerpt, content, cover_image, updated_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14, $15, NOW())
    ON CONFLICT (id) DO UPDATE SET
      slug = EXCLUDED.slug,
      title = EXCLUDED.title,
      subtitle = EXCLUDED.subtitle,
      category = EXCLUDED.category,
      reading_time = EXCLUDED.reading_time,
      author_name = EXCLUDED.author_name,
      author_role = EXCLUDED.author_role,
      published_at = EXCLUDED.published_at,
      featured = EXCLUDED.featured,
      status = EXCLUDED.status,
      tags = EXCLUDED.tags,
      excerpt = EXCLUDED.excerpt,
      content = EXCLUDED.content,
      cover_image = EXCLUDED.cover_image,
      updated_at = NOW()
    RETURNING *;
    `,
    [
      id,
      slug,
      title,
      subtitle,
      category,
      readingTime,
      authorName,
      authorRole,
      publishedAt,
      featured,
      status,
      JSON.stringify(tags),
      excerpt,
      content,
      coverImage,
    ]
  );

  return { item: mapDbRowToBlogPost(result.rows[0]), actor };
});

app.delete('/api/blog/:id', async (request, reply) => {
  const actor = await resolveAuthActor(request, reply, 'blog_delete');
  if (!actor) return;
  const { id } = request.params;
  await pool.query('DELETE FROM blog_posts WHERE id = $1', [id]);
  return { deleted: id };
});

// ─── Rollen- & Rechteverwaltung (Super-Admin, Admin, Redakteur:in, User) ─────
app.get('/api/admin/me', async (request, reply) => {
  const actor = await resolveAuthActor(request, reply);
  if (!actor) return;
  return { actor, roleDefaults: ROLE_DEFAULT_PERMISSIONS };
});

app.get('/api/admin/users', async (request, reply) => {
  const actor = await resolveAuthActor(request, reply);
  if (!actor) return;

  const result = await pool.query('SELECT * FROM cms_users ORDER BY created_at ASC');
  return {
    actor,
    roleDefaults: ROLE_DEFAULT_PERMISSIONS,
    items: result.rows.map(mapDbRowToCmsUser),
  };
});

app.post('/api/admin/users', async (request, reply) => {
  const actor = await resolveAuthActor(request, reply, 'users_manage');
  if (!actor) return;

  const body = request.body || {};
  const name = String(body.name || '').trim();
  const email = String(body.email || '').trim().toLowerCase();
  if (!name || !email) {
    return reply.code(400).send({ error: 'Bitte Name und E-Mail-Adresse angeben.' });
  }

  const role = ROLE_DEFAULT_PERMISSIONS[body.role] ? body.role : 'Redakteur:in';
  const id = String(body.id || slugifyId(name) || `user-${Date.now()}`).trim();
  const permissions = {
    ...ROLE_DEFAULT_PERMISSIONS[role],
    ...(body.permissions || {}),
  };
  const active = body.active !== false;
  const accessCode =
    typeof body.accessCode === 'string' ? body.accessCode.trim() : undefined;

  let result;
  if (accessCode !== undefined && accessCode.length > 0) {
    result = await pool.query(
      `
      INSERT INTO cms_users (id, name, email, role, permissions, access_code, active, updated_at)
      VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, NOW())
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        email = EXCLUDED.email,
        role = EXCLUDED.role,
        permissions = EXCLUDED.permissions,
        access_code = EXCLUDED.access_code,
        active = EXCLUDED.active,
        updated_at = NOW()
      RETURNING *;
      `,
      [id, name, email, role, JSON.stringify(permissions), accessCode, active]
    );
  } else {
    result = await pool.query(
      `
      INSERT INTO cms_users (id, name, email, role, permissions, active, updated_at)
      VALUES ($1, $2, $3, $4, $5::jsonb, $6, NOW())
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        email = EXCLUDED.email,
        role = EXCLUDED.role,
        permissions = EXCLUDED.permissions,
        active = EXCLUDED.active,
        updated_at = NOW()
      RETURNING *;
      `,
      [id, name, email, role, JSON.stringify(permissions), active]
    );
  }

  return { item: mapDbRowToCmsUser(result.rows[0]) };
});

app.delete('/api/admin/users/:id', async (request, reply) => {
  const actor = await resolveAuthActor(request, reply, 'users_manage');
  if (!actor) return;
  const { id } = request.params;
  if (id === 'boris-thienert') {
    return reply.code(400).send({ error: 'Der Haupt-Super-Admin kann nicht gelöscht werden.' });
  }
  await pool.query('DELETE FROM cms_users WHERE id = $1', [id]);
  return { deleted: id };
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
  await ensureDatabaseTablesAndSeed();
  app.log.info('PostgreSQL-Tabellen (events, cms_users, blog_posts) geprüft und Initialdaten abgeglichen');
} catch (error) {
  app.log.warn({ err: error.message }, 'Initialisierung der PostgreSQL-Tabellen beim Start übersprungen');
}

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
