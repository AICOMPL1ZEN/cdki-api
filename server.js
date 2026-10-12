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

// Verhindert unbehandelte Fehler bei inaktiven Pool-Verbindungen.
// Keine Zugangsdaten oder vollständigen Fehlerobjekte protokollieren.
pool.on('error', () => {
  app.log.error('Hintergrundfehler einer PostgreSQL-Verbindung');
});

app.addHook('onClose', async () => {
  await pool.end();
});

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