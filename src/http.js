'use strict';

function send(res, status, payload, headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  res.end(JSON.stringify(payload));
}

function ok(res, data = {}, status = 200, extra = {}) {
  return send(res, status, { ok: true, data, ...extra });
}

function fail(res, message, status = 400) {
  return send(res, status, { ok: false, error: message });
}

async function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1_000_000) throw new Error('El cuerpo de la solicitud es demasiado grande.');
  }
  if (!raw) return {};
  try { return JSON.parse(raw); }
  catch { throw new Error('El contenido enviado no es JSON válido.'); }
}

function requestUrl(req) {
  return new URL(req.url || '/', `https://${req.headers.host || 'localhost'}`);
}

module.exports = { send, ok, fail, readJson, requestUrl };
