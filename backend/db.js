import dotenv from 'dotenv';
import pg from 'pg';

dotenv.config();

const { Pool } = pg;

function resolveSslConfig(connectionString) {
  if (!connectionString) return false;

  const lower = connectionString.toLowerCase();
  if (lower.includes('sslmode=disable') || process.env.PGSSL === 'false') {
    return false;
  }

  const isLocal =
    lower.includes('localhost') ||
    lower.includes('127.0.0.1') ||
    lower.includes('::1');

  if (isLocal && process.env.PGSSL !== 'true') {
    return false;
  }

  // Dukungan SSL untuk Neon, Supabase, Render, dan Railway PostgreSQL
  return { rejectUnauthorized: false };
}

if (!process.env.DATABASE_URL) {
  console.warn('[DB] Peringatan: DATABASE_URL belum diatur di environment variable.');
}

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: resolveSslConfig(process.env.DATABASE_URL),
  max: 15,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

pool.on('error', (err) => {
  console.error('[DB] Unexpected PostgreSQL pool error:', err.message);
});

export async function query(text, params = []) {
  return pool.query(text, params);
}

export async function withTransaction(callback) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function checkDbHealth() {
  const res = await pool.query('SELECT 1 AS ok');
  return res.rows[0]?.ok === 1;
}
