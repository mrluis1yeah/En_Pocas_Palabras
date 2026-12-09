'use strict';

const { Pool, neonConfig } = require('@neondatabase/serverless');
const WebSocket = require('ws');

// Neon usa WebSockets en su driver serverless. El pool se reutiliza por instancia.
neonConfig.webSocketConstructor = WebSocket;

function getPool() {
  if (!process.env.DATABASE_URL) {
    throw new Error('Falta DATABASE_URL. Configura la conexión de Neon en las variables de entorno.');
  }
  if (!global.__enPocasPalabrasPool) {
    global.__enPocasPalabrasPool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 1,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 10000
    });
    global.__enPocasPalabrasPool.on('error', error => {
      console.error('[Neon pool]', error);
    });
  }
  return global.__enPocasPalabrasPool;
}

async function query(text, values = []) {
  const result = await getPool().query(text, values);
  return result.rows;
}

async function transaction(work) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { query, transaction, getPool };
