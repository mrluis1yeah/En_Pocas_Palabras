'use strict';

const { query, transaction } = require('../src/db');
const { getUser, setSession, clearSession, passwordHash, passwordMatches, publicUser } = require('../src/auth');
const { ok, fail, readJson, requestUrl } = require('../src/http');
const { normalizeWords } = require('../src/rss');

const NORMALIZE_SQL = "translate(lower(%s), 'áéíóúüñ', 'aeiouun')";
const STOP_WORDS = new Set(['para','como','pero','sobre','entre','hasta','desde','donde','cuando','quien','cual','este','esta','estos','estas','tiene','tienen','hacer','puede','pueden','tras','ante','bajo','contra','segun','durante','mediante','más','menos','muy','todo','toda','todos','todas','otro','otra','otros','otras','mismo','misma','sus','las','los','una','uno','del','por','con','sin','que','unos','unas']);

function normalized(value) {
  return String(value || '').toLocaleLowerCase('es')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function escapeLike(value) {
  return value.replace(/[\\%_]/g, char => `\\${char}`);
}

function ensureMethod(req, res, method) {
  if (req.method !== method) {
    fail(res, 'Método no permitido.', 405);
    return false;
  }
  return true;
}

async function ensureSystemList(client, userId, type) {
  const label = type === 'likes' ? 'Publicaciones que me gustan' : 'Guardados';
  const found = await client.query(
    'SELECT id FROM listas WHERE usuario_id=$1 AND tipo_sistema=$2 LIMIT 1', [userId, type]
  );
  if (found.rows[0]) return Number(found.rows[0].id);
  const created = await client.query(
    `INSERT INTO listas (uuid, usuario_id, nombre, es_favoritos, tipo_sistema)
     VALUES (gen_random_uuid(), $1, $2, $3, $4) RETURNING id`,
    [userId, label, type === 'saved', type]
  );
  return Number(created.rows[0].id);
}

async function authRoute(req, res, route) {
  if (route === 'auth/me') {
    const user = await getUser(req);
    // Renueva la cookie mientras la sesión siga siendo válida (ventana móvil de 30 días).
    if (user) setSession(res, req, user);
    return ok(res, { user: user ? publicUser(user) : null });
  }
  if (route === 'auth/logout') {
    if (!ensureMethod(req, res, 'POST')) return;
    clearSession(res, req);
    return ok(res, { cerrado: true });
  }
  if (route === 'auth/register') {
    if (!ensureMethod(req, res, 'POST')) return;
    const body = await readJson(req);
    const nombre = String(body.nombre || '').trim();
    const correo = String(body.correo || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (nombre.length < 2 || nombre.length > 80) return fail(res, 'El nombre debe tener entre 2 y 80 caracteres.', 422);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) return fail(res, 'Escribe un correo electrónico válido.', 422);
    if (password.length < 8 || password.length > 100) return fail(res, 'La contraseña debe tener entre 8 y 100 caracteres.', 422);
    const hash = await passwordHash(password);
    try {
      const user = await transaction(async client => {
        const created = await client.query(
          'INSERT INTO usuarios (uuid,nombre,correo,password_hash) VALUES (gen_random_uuid(),$1,$2,$3) RETURNING id,uuid,nombre,correo',
          [nombre, correo, hash]
        );
        const row = created.rows[0];
        await ensureSystemList(client, row.id, 'saved');
        await ensureSystemList(client, row.id, 'likes');
        return row;
      });
      setSession(res, req, user);
      return ok(res, { user: publicUser(user) }, 201);
    } catch (error) {
      if (error.code === '23505') return fail(res, 'Ese correo ya tiene una cuenta. Inicia sesión.', 409);
      throw error;
    }
  }
  if (route === 'auth/login') {
    if (!ensureMethod(req, res, 'POST')) return;
    const body = await readJson(req);
    const correo = String(body.correo || '').trim().toLowerCase();
    const password = String(body.password || '');
    const rows = await query(
      'SELECT id,uuid,nombre,correo,password_hash FROM usuarios WHERE correo=$1 LIMIT 1', [correo]
    );
    const user = rows[0];
    if (!user || !(await passwordMatches(password, user.password_hash))) {
      return fail(res, 'Correo o contraseña incorrectos.', 401);
    }
    await transaction(async client => {
      await ensureSystemList(client, user.id, 'saved');
      await ensureSystemList(client, user.id, 'likes');
    });
    setSession(res, req, user);
    return ok(res, { user: publicUser(user) });
  }
  return fail(res, 'Ruta de autenticación desconocida.', 404);
}

async function feedRoute(req, res, user) {
  if (req.method !== 'GET' && req.method !== 'POST') return fail(res, 'Método no permitido.', 405);
  const url = requestUrl(req);
  const body = req.method === 'POST' ? await readJson(req) : {};
  const view = url.searchParams.get('vista') || 'inicio';
  const queryText = String(url.searchParams.get('q') || '').trim();
  const tag = String(url.searchParams.get('tag') || '').trim();
  const category = String(url.searchParams.get('categoria') || '').trim();
  const channelId = Math.max(0, Number(url.searchParams.get('canal') || 0));
  const listId = Math.max(0, Number(url.searchParams.get('lista_id') || 0));
  const order = url.searchParams.get('orden') === 'reciente' ? 'reciente' : 'recomendado';
  const limit = Math.max(1, Math.min(40, Number(url.searchParams.get('limit') || 40)));
  // Se pagina excluyendo IDs ya entregados: las lecturas cambian el conjunto
  // de noticias pendientes, así que OFFSET provocaría saltos entre páginas.
  const offset = 0;
  const rawExcludedIds = Array.isArray(body.exclude_ids)
    ? body.exclude_ids
    : String(url.searchParams.get('exclude_ids') || '').split(',');
  const excludeIds = [...new Set(rawExcludedIds
    .map(value => Number(value))
    .filter(value => Number.isSafeInteger(value) && value > 0))].slice(0, 10000);
  const filters = [];
  const values = [];
  const add = (clause, value) => {
    values.push(value);
    filters.push(clause.replace('?', `$${values.length}`));
  };

  if (listId) {
    const owned = await query('SELECT id FROM listas WHERE id=$1 AND usuario_id=$2 LIMIT 1', [listId, user.id]);
    if (!owned.length) return fail(res, 'No existe esa lista en tu cuenta.', 404);
    values.push(listId);
    const listParam = values.length;
    values.push(Number(user.id));
    const ownerParam = values.length;
    filters.push(`EXISTS (SELECT 1 FROM lista_noticias ln JOIN listas l ON l.id=ln.lista_id
                         WHERE ln.noticia_id=n.id AND l.id=$${listParam} AND l.usuario_id=$${ownerParam})`);
  } else {
    filters.push("n.estado = 'publicada'");
    filters.push("n.fecha_publicacion >= NOW() - INTERVAL '30 days'");
    if (view === 'seguidos') {
      add('EXISTS (SELECT 1 FROM suscripciones sx WHERE sx.usuario_id=? AND sx.canal_id=n.canal_id)', Number(user.id));
      add('NOT EXISTS (SELECT 1 FROM vistas_noticia vv WHERE vv.usuario_id=? AND vv.noticia_id=n.id)', Number(user.id));
    } else if (view === 'inicio') {
      add('NOT EXISTS (SELECT 1 FROM vistas_noticia vv WHERE vv.usuario_id=? AND vv.noticia_id=n.id)', Number(user.id));
    } else if (view === 'explorar') {
      add('NOT EXISTS (SELECT 1 FROM suscripciones sx WHERE sx.usuario_id=? AND sx.canal_id=n.canal_id)', Number(user.id));
    }
  }

  if (excludeIds.length) {
    values.push(excludeIds);
    filters.push(`n.id <> ALL($${values.length}::bigint[])`);
  }

  if (channelId) add('n.canal_id = ?', channelId);
  if (category) add('cat.slug = ?', category);
  if (tag) {
    const normalizedTag = normalized(tag);
    add(`EXISTS (SELECT 1 FROM jsonb_array_elements_text(n.etiquetas_json) AS tags(etiqueta)
                 WHERE ${NORMALIZE_SQL.replace('%s', 'tags.etiqueta')} = ?)`, normalizedTag);
  }
  if (queryText) {
    const tokens = normalized(queryText).split(/\s+/).filter(word => word.length >= 2).slice(0, 8);
    const searchable = NORMALIZE_SQL.replace('%s', "concat_ws(' ', n.titulo, n.resumen_corto, n.resumen_largo, c.nombre, cat.nombre, n.etiquetas_json::text)");
    for (const token of tokens) add(`${searchable} LIKE ? ESCAPE '\\'`, `%${escapeLike(token)}%`);
  }

  const whereSql = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  const countRows = await query(
    `SELECT COUNT(*)::int AS total FROM noticias n
     JOIN canales c ON c.id=n.canal_id LEFT JOIN categorias cat ON cat.id=n.categoria_id
     ${whereSql}`,
    values
  );
  const total = Number(countRows[0]?.total || 0);
  const dataValues = [...values];
  let orderSql = 'n.fecha_publicacion DESC';
  if (order === 'recomendado') {
    dataValues.push(Number(user.id));
    const userParam = dataValues.length;
    orderSql = `(
      CASE WHEN EXISTS (SELECT 1 FROM suscripciones srt WHERE srt.usuario_id=$${userParam} AND srt.canal_id=n.canal_id) THEN 30 ELSE 0 END
      + LEAST(36, (SELECT COUNT(*) FROM reacciones_noticia rct WHERE rct.noticia_id=n.id) * 3)
      + GREATEST(0, 48 - EXTRACT(EPOCH FROM (NOW() - n.fecha_publicacion)) / 3600)
      + CASE WHEN EXISTS (
          SELECT 1 FROM usuarios pref
          WHERE pref.id=$${userParam}
            AND COALESCE(pref.categorias_preferidas_json, '[]'::jsonb) @> jsonb_build_array(n.categoria_id)
        ) THEN 18 ELSE 0 END
      + LEAST(24, COALESCE((
          SELECT (pref.canales_frecuentes_json ->> n.canal_id::text)::int
          FROM usuarios pref WHERE pref.id=$${userParam}
        ), 0) * 4)
    ) DESC, n.fecha_publicacion DESC`;
  }
  dataValues.push(limit, offset);
  const limitParam = dataValues.length - 1;
  const offsetParam = dataValues.length;

  const rows = await query(
    `SELECT n.id, n.uuid, n.titulo, n.resumen_corto, n.resumen_largo,
       n.imagen_url, n.video_url, n.enlace_original, n.fecha_publicacion, n.fecha_es_estimada,
       n.etiquetas_json AS etiquetas, n.estado,
       c.id AS canal_id, c.uuid AS canal_uuid, c.nombre AS canal,
       COALESCE(NULLIF(c.logo_url,''), 'https://www.google.com/s2/favicons?domain=' ||
          regexp_replace(c.url_web, '^https?://(www\\.)?', '') || '&sz=128') AS canal_logo,
       c.descripcion AS canal_descripcion, c.url_web AS canal_web,
       cat.nombre AS categoria, cat.slug AS categoria_slug,
       EXISTS (SELECT 1 FROM listas ls JOIN lista_noticias ln ON ln.lista_id=ls.id
               WHERE ls.usuario_id=$${dataValues.length + 1} AND ls.tipo_sistema='saved' AND ln.noticia_id=n.id) AS guardada,
       EXISTS (SELECT 1 FROM suscripciones su WHERE su.usuario_id=$${dataValues.length + 1} AND su.canal_id=c.id) AS seguido,
       (SELECT COUNT(*)::int FROM reacciones_noticia rr WHERE rr.noticia_id=n.id) AS validaciones,
       EXISTS (SELECT 1 FROM reacciones_noticia rm WHERE rm.usuario_id=$${dataValues.length + 1} AND rm.noticia_id=n.id) AS validada
     FROM noticias n JOIN canales c ON c.id=n.canal_id LEFT JOIN categorias cat ON cat.id=n.categoria_id
     ${whereSql}
     ORDER BY ${orderSql}
     LIMIT $${limitParam} OFFSET $${offsetParam}`,
    [...dataValues, Number(user.id)]
  );

  const followedRows = await query('SELECT COUNT(*)::int AS total FROM suscripciones WHERE usuario_id=$1', [user.id]);
  let completion = null;
  if (total === 0 && !queryText && !tag && !category && !channelId && !listId) {
    if (view === 'seguidos' && !Number(followedRows[0]?.total || 0)) {
      completion = 'no_followed';
    } else if (view === 'inicio' || view === 'seguidos') {
      const availableSql = view === 'seguidos'
        ? `SELECT COUNT(*)::int AS total FROM noticias n
           JOIN suscripciones sx ON sx.canal_id=n.canal_id AND sx.usuario_id=$1
           WHERE n.estado='publicada' AND n.fecha_publicacion >= NOW() - INTERVAL '30 days'`
        : `SELECT COUNT(*)::int AS total FROM noticias n
           WHERE n.estado='publicada' AND n.fecha_publicacion >= NOW() - INTERVAL '30 days'`;
      const availableRows = await query(availableSql, view === 'seguidos' ? [user.id] : []);
      if (Number(availableRows[0]?.total || 0) > 0) {
        completion = view === 'seguidos' ? 'all_followed' : 'all_news';
      }
    }
  }
  return ok(res, {
    rows,
    meta: {
      total, offset, limit,
      has_more: rows.length < total,
      completion,
      followed_count: Number(followedRows[0]?.total || 0)
    }
  });
}

async function suggestionsRoute(req, res) {
  const url = requestUrl(req);
  const q = normalized(url.searchParams.get('q') || '');
  const [rows, channels, categories] = await Promise.all([
    query(
      `SELECT n.titulo, n.etiquetas_json AS etiquetas, c.id AS canal_id, c.nombre AS canal,
         c.logo_url AS canal_logo, cat.nombre AS categoria, cat.slug AS categoria_slug
       FROM noticias n JOIN canales c ON c.id=n.canal_id LEFT JOIN categorias cat ON cat.id=n.categoria_id
       WHERE n.estado='publicada'
       ORDER BY n.fecha_publicacion DESC LIMIT 400`
    ),
    query('SELECT id, nombre, logo_url FROM canales WHERE activo=TRUE ORDER BY nombre'),
    query('SELECT nombre, slug FROM categorias ORDER BY nombre')
  ]);
  const candidates = new Map();
  const add = (type, value, id = null, weight = 1, icon = '') => {
    const label = String(value || '').trim();
    const key = `${type}:${String(id ?? '')}:${normalized(label)}`;
    if (!normalized(label)) return;
    const current = candidates.get(key) || { tipo: type, valor: label, id, icon, frecuencia: 0 };
    if (icon && !current.icon) current.icon = icon;
    current.frecuencia += weight;
    candidates.set(key, current);
  };

  for (const channel of channels) add('canal', channel.nombre, Number(channel.id), 1, channel.logo_url || '');
  for (const category of categories) add('categoria', category.nombre, category.slug, 1);

  for (const row of rows) {
    add('canal', row.canal, Number(row.canal_id), 1, row.canal_logo || '');
    if (row.categoria) add('categoria', row.categoria, row.categoria_slug, 1);
    const tags = Array.isArray(row.etiquetas) ? row.etiquetas : [];
    for (const tagValue of tags) add('tag', tagValue, null, 2);
    const tokens = normalizeWords(row.titulo).slice(0, 14);
    const uniqueWords = [...new Set(tokens)];
    for (const word of uniqueWords) add('keyword', word, null, 1);
    for (let i = 0; i < tokens.length - 1; i++) {
      const phrase = `${tokens[i]} ${tokens[i + 1]}`;
      add('keyword', phrase, null, 2);
    }
  }

  const result = [...candidates.values()]
    .filter(item => {
      if (!q) return true;
      const label = normalized(item.valor);
      return label.includes(q) || q.split(' ').every(part => label.includes(part));
    })
    .sort((a, b) => {
      const aStarts = q && normalized(a.valor).startsWith(q) ? 1 : 0;
      const bStarts = q && normalized(b.valor).startsWith(q) ? 1 : 0;
      if (aStarts !== bStarts) return bStarts - aStarts;
      const typeRank = { canal: 3, tag: 2, categoria: 2, keyword: 1 };
      if (typeRank[a.tipo] !== typeRank[b.tipo]) return typeRank[b.tipo] - typeRank[a.tipo];
      return b.frecuencia - a.frecuencia || a.valor.localeCompare(b.valor, 'es');
    })
    .slice(0, 10);

  return ok(res, result);
}

async function channelsRoute(res, user) {
  const rows = await query(
    `SELECT c.id, c.uuid, c.nombre, c.descripcion, c.logo_url, c.url_web, c.rss_url,
       cat.nombre AS categoria,
       (SELECT COUNT(*)::int FROM noticias n WHERE n.canal_id=c.id AND n.estado='publicada') AS total,
       (SELECT COUNT(*)::int FROM noticias n2 JOIN reacciones_noticia r2 ON r2.noticia_id=n2.id WHERE n2.canal_id=c.id) AS validaciones,
       (SELECT MAX(n3.fecha_publicacion) FROM noticias n3 WHERE n3.canal_id=c.id AND n3.estado='publicada') AS ultima_publicacion,
       EXISTS(SELECT 1 FROM suscripciones s WHERE s.canal_id=c.id AND s.usuario_id=$1) AS seguido
     FROM canales c LEFT JOIN categorias cat ON cat.id=c.categoria_id
     WHERE c.activo=TRUE ORDER BY total DESC,c.nombre`, [user.id]
  );
  return ok(res, rows);
}

async function listsRoute(req, res, user) {
  await transaction(async client => {
    await ensureSystemList(client, user.id, 'saved');
    await ensureSystemList(client, user.id, 'likes');
  });
  const url = requestUrl(req);
  const newsId = Number(url.searchParams.get('noticia_id') || 0);
  if (newsId) {
    const rows = await query(
      `SELECT l.id,l.uuid,l.nombre,l.tipo_sistema,
        EXISTS(SELECT 1 FROM lista_noticias ln WHERE ln.lista_id=l.id AND ln.noticia_id=$1) AS incluida
       FROM listas l WHERE l.usuario_id=$2
       ORDER BY CASE l.tipo_sistema WHEN 'likes' THEN 1 WHEN 'saved' THEN 2 ELSE 3 END,l.fecha_creacion`,
      [newsId, user.id]
    );
    return ok(res, rows);
  }
  const rows = await query(
    `SELECT l.id,l.uuid,l.nombre,l.es_favoritos,l.tipo_sistema,l.fecha_creacion,
       COUNT(ln.noticia_id)::int AS total
     FROM listas l LEFT JOIN lista_noticias ln ON ln.lista_id=l.id
     WHERE l.usuario_id=$1 GROUP BY l.id
     ORDER BY CASE l.tipo_sistema WHEN 'likes' THEN 1 WHEN 'saved' THEN 2 ELSE 3 END,l.fecha_creacion DESC`,
    [user.id]
  );
  return ok(res, rows);
}

async function actionsRoute(req, res, user) {
  if (!ensureMethod(req, res, 'POST')) return;
  const body = await readJson(req);
  const accion = String(body.accion || '');
  const id = Number(body.id || 0);

  if (accion === 'registrar_vista' && id > 0) {
    const result = await transaction(async client => {
      const article = await client.query(
        `SELECT canal_id, categoria_id FROM noticias
         WHERE id=$1 AND estado IN ('publicada','archivada') LIMIT 1`, [id]
      );
      if (!article.rows.length) throw Object.assign(new Error('No se encontró esta noticia.'), { statusCode: 404 });

      // Una lectura se registra una sola vez. Solo la primera lectura modifica
      // las preferencias para que volver a abrir una noticia no infle el ranking.
      const inserted = await client.query(
        `INSERT INTO vistas_noticia (usuario_id,noticia_id)
         VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING noticia_id`, [user.id, id]
      );
      const nueva = inserted.rowCount > 0;
      if (nueva) {
        const channelId = String(article.rows[0].canal_id);
        await client.query(
          `UPDATE usuarios
           SET canales_frecuentes_json = jsonb_set(
             COALESCE(canales_frecuentes_json, '{}'::jsonb),
             ARRAY[$2::text],
             to_jsonb(COALESCE((canales_frecuentes_json ->> $2::text)::int, 0) + 1),
             TRUE
           )
           WHERE id=$1`, [user.id, channelId]
        );
        const categoryId = article.rows[0].categoria_id;
        if (categoryId !== null) {
          await client.query(
            `UPDATE usuarios
             SET categorias_preferidas_json = CASE
               WHEN COALESCE(categorias_preferidas_json, '[]'::jsonb) @> jsonb_build_array($2::bigint)
                 THEN COALESCE(categorias_preferidas_json, '[]'::jsonb)
               ELSE COALESCE(categorias_preferidas_json, '[]'::jsonb) || jsonb_build_array($2::bigint)
             END
             WHERE id=$1`, [user.id, categoryId]
          );
        }
      }
      return { registrada: true, nueva };
    });
    return ok(res, result);
  }

  if (accion === 'seguir' && id > 0) {
    const channel = await query('SELECT id FROM canales WHERE id=$1 AND activo=TRUE', [id]);
    if (!channel.length) return fail(res, 'Este canal ya no está disponible.', 404);
    const followed = await transaction(async client => {
      const current = await client.query('SELECT 1 FROM suscripciones WHERE usuario_id=$1 AND canal_id=$2', [user.id, id]);
      if (current.rows.length) {
        await client.query('DELETE FROM suscripciones WHERE usuario_id=$1 AND canal_id=$2', [user.id, id]);
        return false;
      }
      await client.query('INSERT INTO suscripciones(usuario_id,canal_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [user.id, id]);
      return true;
    });
    return ok(res, { seguido: followed });
  }

  if (accion === 'validar' && id > 0) {
    const result = await transaction(async client => {
      const news = await client.query('SELECT id FROM noticias WHERE id=$1 AND estado IN (\'publicada\',\'archivada\')', [id]);
      if (!news.rows.length) throw Object.assign(new Error('No se encontró esta noticia.'), { statusCode: 404 });
      const likesId = await ensureSystemList(client, user.id, 'likes');
      const current = await client.query('SELECT 1 FROM reacciones_noticia WHERE usuario_id=$1 AND noticia_id=$2', [user.id, id]);
      let validada;
      if (current.rows.length) {
        await client.query('DELETE FROM reacciones_noticia WHERE usuario_id=$1 AND noticia_id=$2', [user.id, id]);
        await client.query('DELETE FROM lista_noticias WHERE lista_id=$1 AND noticia_id=$2', [likesId, id]);
        validada = false;
      } else {
        await client.query('INSERT INTO reacciones_noticia(usuario_id,noticia_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [user.id, id]);
        await client.query('INSERT INTO lista_noticias(lista_id,noticia_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [likesId, id]);
        validada = true;
      }
      const count = await client.query('SELECT COUNT(*)::int AS total FROM reacciones_noticia WHERE noticia_id=$1', [id]);
      return { validada, total: Number(count.rows[0].total) };
    });
    return ok(res, result);
  }

  if (accion === 'crear_lista') {
    const nombre = String(body.nombre || '').trim();
    if (!nombre || nombre.length > 60) return fail(res, 'El nombre debe tener entre 1 y 60 caracteres.', 422);
    try {
      const rows = await query(
        'INSERT INTO listas(uuid,usuario_id,nombre,es_favoritos,tipo_sistema) VALUES(gen_random_uuid(),$1,$2,FALSE,NULL) RETURNING id,nombre',
        [user.id, nombre]
      );
      return ok(res, rows[0], 201);
    } catch (error) {
      if (error.code === '23505') return fail(res, 'Ya tienes una lista con ese nombre.', 409);
      throw error;
    }
  }

  if (accion === 'eliminar_lista' && id > 0) {
    const result = await query('DELETE FROM listas WHERE id=$1 AND usuario_id=$2 AND tipo_sistema IS NULL RETURNING id', [id, user.id]);
    return ok(res, { eliminada: result.length > 0 });
  }

  if (accion === 'agregar_lista' && id > 0) {
    const listaId = Number(body.lista_id || 0);
    const result = await transaction(async client => {
      const news = await client.query('SELECT id FROM noticias WHERE id=$1 AND estado IN (\'publicada\',\'archivada\')', [id]);
      if (!news.rows.length) throw Object.assign(new Error('No se encontró esta noticia.'), { statusCode: 404 });
      const owned = await client.query('SELECT tipo_sistema,nombre FROM listas WHERE id=$1 AND usuario_id=$2', [listaId, user.id]);
      if (!owned.rows.length) throw Object.assign(new Error('No se encontró esa lista.'), { statusCode: 404 });
      const existing = await client.query('SELECT 1 FROM lista_noticias WHERE lista_id=$1 AND noticia_id=$2', [listaId, id]);
      let agregada;
      if (existing.rows.length) {
        await client.query('DELETE FROM lista_noticias WHERE lista_id=$1 AND noticia_id=$2', [listaId, id]);
        if (owned.rows[0].tipo_sistema === 'likes') {
          await client.query('DELETE FROM reacciones_noticia WHERE usuario_id=$1 AND noticia_id=$2', [user.id, id]);
        }
        agregada = false;
      } else {
        await client.query('INSERT INTO lista_noticias(lista_id,noticia_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [listaId, id]);
        if (owned.rows[0].tipo_sistema === 'likes') {
          await client.query('INSERT INTO reacciones_noticia(usuario_id,noticia_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [user.id, id]);
        }
        agregada = true;
      }
      const counts = await client.query('SELECT COUNT(*)::int AS total FROM reacciones_noticia WHERE noticia_id=$1', [id]);
      return { agregada, tipo: owned.rows[0].tipo_sistema, nombre: owned.rows[0].nombre, validaciones: Number(counts.rows[0].total) };
    });
    return ok(res, result);
  }

  return fail(res, 'Acción no válida.', 400);
}

async function profileRoute(res, user) {
  return ok(res, {
    uuid: user.uuid,
    nombre: user.nombre,
    correo: user.correo,
    fecha_registro: user.fecha_registro
  });
}

module.exports = async function handler(req, res) {
  try {
    const url = requestUrl(req);
    const route = url.searchParams.get('route') || 'auth/me';

    if (route.startsWith('auth/')) return await authRoute(req, res, route);

    const user = await getUser(req);
    if (!user) return fail(res, 'Inicia sesión para continuar.', 401);

    if (route === 'news/feed') return await feedRoute(req, res, user);
    if (route === 'news/suggestions') return await suggestionsRoute(req, res);
    if (route === 'channels') return await channelsRoute(res, user);
    if (route === 'lists') return await listsRoute(req, res, user);
    if (route === 'profile') return await profileRoute(res, user);
    if (route === 'actions') return await actionsRoute(req, res, user);
    return fail(res, 'No existe esa ruta de API.', 404);
  } catch (error) {
    const status = Number(error.statusCode) || 500;
    console.error('[En pocas palabras API]', error);
    return fail(res, status === 500 ? 'Ocurrió un error en el servidor. Revisa las variables de entorno y la base de datos.' : error.message, status);
  }
};
