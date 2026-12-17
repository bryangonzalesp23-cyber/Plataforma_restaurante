import pg from 'pg';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Sube desde src/config hasta backend/.env
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error('Falta DATABASE_URL en backend/.env');
}

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

export async function verificarConexionDB() {
  const client = await pool.connect();
  try {
    await client.query('SELECT NOW()');
    console.log('Conectado a PostgreSQL correctamente');
  } finally {
    client.release();
  }
}