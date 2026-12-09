'use strict';

const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { query } = require('./db');

const COOKIE_NAME = 'epw_session';
const SESSION_SECONDS = 60 * 60 * 24 * 30;

function parseCookies(header = '') {
  const result = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    try { result[name] = decodeURIComponent(value); } catch { result[name] = value; }
  }
  return result;
}

function cookieHeader(token, req, maxAge = SESSION_SECONDS) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
    `Expires=${maxAge === 0 ? 'Thu, 01 Jan 1970 00:00:00 GMT' : new Date(Date.now() + maxAge * 1000).toUTCString()}`
  ];
  const forwardedProto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const host = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').split(',')[0].trim().toLowerCase();
  const isLocalHost = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
  // Secure en HTTPS/proxy, pero no en localhost HTTP durante el desarrollo.
  if (forwardedProto === 'https' || (process.env.NODE_ENV === 'production' && !isLocalHost)) parts.push('Secure');
  return parts.join('; ');
}

function setSession(res, req, user) {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error('Configura JWT_SECRET con una cadena aleatoria de al menos 32 caracteres.');
  }
  const token = jwt.sign({ sub: String(user.id), name: user.nombre }, process.env.JWT_SECRET, {
    algorithm: 'HS256', expiresIn: SESSION_SECONDS
  });
  res.setHeader('Set-Cookie', cookieHeader(token, req));
}

function clearSession(res, req) {
  res.setHeader('Set-Cookie', cookieHeader('', req, 0));
}

async function getUser(req) {
  const token = parseCookies(req.headers.cookie || '')[COOKIE_NAME];
  if (!token || !process.env.JWT_SECRET) return null;

  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    return null;
  }

  const userId = Number(payload.sub);
  if (!Number.isSafeInteger(userId) || userId <= 0) return null;
  const rows = await query(
    'SELECT id, uuid, nombre, correo, fecha_registro FROM usuarios WHERE id = $1 LIMIT 1',
    [userId]
  );
  return rows[0] || null;
}

async function passwordHash(password) {
  return bcrypt.hash(password, 12);
}

async function passwordMatches(password, hash) {
  return bcrypt.compare(password, hash);
}

function publicUser(user) {
  return { id: Number(user.id), uuid: user.uuid, nombre: user.nombre, correo: user.correo };
}

module.exports = { getUser, setSession, clearSession, passwordHash, passwordMatches, publicUser };
