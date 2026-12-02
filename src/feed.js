'use strict';

const { query, transaction } = require('./db');
const { readRss } = require('./rss');

async function refreshFeeds() {
  const channels = await query(
    `SELECT c.id, c.nombre, c.rss_url, c.logo_url, c.url_web, cat.nombre AS categoria
     FROM canales c LEFT JOIN categorias cat ON cat.id = c.categoria_id
     WHERE c.activo = TRUE AND c.rss_url IS NOT NULL AND c.rss_url <> ''
     ORDER BY c.id`
  );

  // Consulta las fuentes en paralelo: un RSS lento no retrasa todos los demás.
  const report = await Promise.all(channels.map(async channel => {
    try {
      const items = await readRss(channel);
      let channelInserted = 0;
      for (const item of items) {
        const rows = await query(
          `INSERT INTO noticias
           (uuid, canal_id, categoria_id, titulo, resumen_corto, resumen_largo, imagen_url, video_url,
            enlace_original, guid_externo, etiquetas_json, fecha_publicacion, fecha_es_estimada, estado)
           SELECT gen_random_uuid(), $1, c.categoria_id, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, 'publicada'
           FROM canales c WHERE c.id = $1
           ON CONFLICT DO NOTHING
           RETURNING id`,
          [channel.id, item.titulo, item.resumen_corto, item.resumen_largo, item.imagen_url,
            item.video_url, item.enlace_original, item.guid_externo, JSON.stringify(item.etiquetas), item.fecha_publicacion, item.fecha_es_estimada]
        );
        if (rows.length) channelInserted++;
      }
      return { canal: channel.nombre, leidas: items.length, nuevas: channelInserted, estado: 'ok' };
    } catch (error) {
      return { canal: channel.nombre, leidas: 0, nuevas: 0, estado: 'error', detalle: error.message };
    }
  }));

  const inserted = report.reduce((total, item) => total + item.nuevas, 0);
  return { canales: channels.length, nuevas: inserted, reporte: report };
}

async function cleanOldNews() {
  const configuredDays = Number(process.env.NEWS_RETENTION_DAYS || 30);
  const retentionDays = Number.isFinite(configuredDays)
    ? Math.max(7, Math.min(365, configuredDays))
    : 30;
  return transaction(async client => {
    const archived = await client.query(
      `UPDATE noticias n SET estado = 'archivada'
       WHERE n.fecha_publicacion < NOW() - ($1::int * INTERVAL '1 day')
         AND n.estado = 'publicada'
         AND EXISTS (
           SELECT 1 FROM lista_noticias ln
           JOIN listas l ON l.id = ln.lista_id
           WHERE ln.noticia_id = n.id AND l.usuario_id IS NOT NULL
         )`,
      [retentionDays]
    );
    const deleted = await client.query(
      `DELETE FROM noticias n
       WHERE n.fecha_publicacion < NOW() - ($1::int * INTERVAL '1 day')
         AND NOT EXISTS (SELECT 1 FROM lista_noticias ln WHERE ln.noticia_id = n.id)`,
      [retentionDays]
    );
    return {
      dias_retencion: retentionDays,
      archivadas_por_guardados: archived.rowCount,
      eliminadas: deleted.rowCount
    };
  });
}

async function runDailyUpdate() {
  const feedReport = await refreshFeeds();
  const cleanupReport = await cleanOldNews();
  return { ...feedReport, limpieza: cleanupReport, ejecutado_en: new Date().toISOString() };
}

module.exports = { refreshFeeds, cleanOldNews, runDailyUpdate };
