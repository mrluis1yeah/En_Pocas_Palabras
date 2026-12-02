'use strict';

const { XMLParser } = require('fast-xml-parser');
const he = require('he');

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  cdataPropName: '__cdata',
  trimValues: true,
  parseTagValue: false,
  processEntities: true
});

const STOP_WORDS = new Set([
  'para','como','pero','sobre','entre','hasta','desde','donde','cuando','quien','cual',
  'este','esta','estos','estas','tiene','tienen','hacer','puede','pueden','tras','ante',
  'bajo','contra','segun','durante','mediante','más','menos','muy','todo','toda','todos',
  'todas','otro','otra','otros','otras','mismo','misma','sus','las','los','una','uno',
  'del','por','con','sin','que','una','unos','unas','the','and','from','with','this','that'
]);

function textOf(value) {
  if (value == null) return '';
  if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join(' ');
  if (typeof value === 'object') return textOf(value['#text'] ?? value.__cdata ?? value['@_value'] ?? '');
  return String(value);
}

function firstItem(value) {
  return Array.isArray(value) ? value[0] : value;
}

function safeHttpUrl(value, baseUrl = '') {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const parsed = baseUrl ? new URL(raw, baseUrl) : new URL(raw);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : '';
  } catch { return ''; }
}

function cleanHtml(value, maxLength = 1800) {
  let html = textOf(value);
  if (!html) return '';
  html = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/(p|div|h[1-6]|li|blockquote|section|article)>/gi, '\n\n')
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const decoded = he.decode(html, { isAttributeValue: false });
  return decoded
    .replace(/[\t\u00a0 ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, maxLength);
}

function imageFromHtml(value, baseUrl = '') {
  const html = textOf(value);
  const match = html.match(/<(?:img|amp-img)\b[^>]*(?:src|data-src|data-original)=["']([^"']+)["'][^>]*>/i);
  return match ? safeHttpUrl(he.decode(match[1]), baseUrl) : '';
}

function mediaUrl(value, baseUrl = '') {
  const item = firstItem(value);
  if (!item) return '';
  if (typeof item === 'string') return safeHttpUrl(item, baseUrl);
  return safeHttpUrl(item['@_url'] || item['@_href'] || item.url || item.href || item['#text'], baseUrl);
}

function linkFromItem(item, baseUrl = '') {
  const links = Array.isArray(item.link) ? item.link : [item.link];
  const atomLink = links.find(link => link && typeof link === 'object' && (!link['@_rel'] || link['@_rel'] === 'alternate'));
  const rawLink = atomLink || firstItem(item.link || item.id || item.guid);
  if (typeof rawLink === 'object') return safeHttpUrl(rawLink['@_href'] || rawLink['@_url'] || rawLink['#text'], baseUrl);
  return safeHttpUrl(textOf(rawLink), baseUrl);
}

function normalizeWords(value) {
  return String(value || '').toLocaleLowerCase('es')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim().split(/\s+/)
    .filter(word => word.length >= 4 && !STOP_WORDS.has(word));
}

function makeTags(title) {
  const output = [];
  for (const word of normalizeWords(title)) {
    const tag = word.slice(0, 32);
    if (!output.some(existing => existing.toLowerCase() === tag.toLowerCase())) output.push(tag);
    if (output.length >= 10) break;
  }
  return output;
}

function normalizeItem(item, channel) {
  const title = cleanHtml(item.title, 500) || 'Noticia sin título';
  const contentValue = item['content:encoded'] || item.content || item.description || item.summary || item['content:encodedSnippet'];
  const descriptionValue = item.description || item.summary || contentValue;
  const longText = cleanHtml(contentValue, 2400) || cleanHtml(descriptionValue, 2400);
  const shortText = cleanHtml(descriptionValue, 420) || longText.slice(0, 420);
  const link = linkFromItem(item, channel.url_web || channel.rss_url);
  if (!link) return null;

  const enclosure = item.enclosure;
  const enclosureUrl = mediaUrl(enclosure, link);
  const mediaContentUrl = mediaUrl(item['media:content'] || item['media:thumbnail'] || item.thumbnail, link);
  const image = enclosureUrl || mediaContentUrl || imageFromHtml(contentValue, link) || imageFromHtml(descriptionValue, link);
  const videoType = typeof enclosure === 'object' ? String(enclosure['@_type'] || '') : '';
  const videoUrl = videoType.startsWith('video/') ? enclosureUrl : '';
  const imageUrl = videoUrl ? '' : image;
  const published = textOf(item.pubDate || item.published || item.updated || item['dc:date'] || item.date);
  const parsedDate = published ? new Date(published) : null;
  const hasPublishedDate = Boolean(parsedDate && !Number.isNaN(parsedDate.getTime()) && parsedDate.getTime() > 0);
  // Si el feed no publica fecha válida, usamos la fecha de recepción y la
  // marcamos como estimada para que no se elimine como si fuera de 1970.
  const publishedAt = hasPublishedDate ? parsedDate : new Date();
  const guid = cleanHtml(item.guid || item.id || link, 1000) || link;
  return {
    titulo: title,
    resumen_corto: shortText || 'La fuente publicó esta noticia. Abre la publicación original para consultar los detalles.',
    resumen_largo: longText || shortText,
    imagen_url: imageUrl,
    video_url: videoUrl,
    enlace_original: link,
    guid_externo: guid,
    etiquetas: makeTags(title),
    fecha_publicacion: publishedAt.toISOString(),
    fecha_es_estimada: !hasPublishedDate
  };
}

async function readRss(channel) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(channel.rss_url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'EnPocasPalabras/5.0 (+lector RSS)',
        'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*'
      }
    });
    if (!response.ok) throw new Error(`El RSS respondió HTTP ${response.status}`);
    const xml = await response.text();
    if (!xml || xml.length > 5_000_000) throw new Error('El RSS está vacío o supera el límite de lectura.');

    const parsed = parser.parse(xml);
    const root = parsed.rss?.channel || parsed.feed || parsed.RDF || parsed['rdf:RDF'] || parsed;
    let items = root.item || root.entry || parsed['rdf:RDF']?.item || [];
    if (!Array.isArray(items)) items = items ? [items] : [];

    return items.slice(0, 20)
      .map(item => normalizeItem(item, channel))
      .filter(Boolean);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { readRss, safeHttpUrl, cleanHtml, makeTags, normalizeWords };
