'use strict';

const { runDailyUpdate } = require('../src/feed');
const { ok, fail } = require('../src/http');

module.exports = async function cronHandler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') return fail(res, 'Método no permitido.', 405);
  const secret = process.env.CRON_SECRET;
  const authorization = req.headers.authorization || '';
  if (!secret || authorization !== `Bearer ${secret}`) return fail(res, 'No autorizado.', 401);

  try {
    const report = await runDailyUpdate();
    return ok(res, report);
  } catch (error) {
    console.error('[En pocas palabras CRON]', error);
    return fail(res, 'La actualización diaria falló. Revisa los registros de Vercel.', 500);
  }
};
