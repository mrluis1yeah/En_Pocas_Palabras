-- Esquema PostgreSQL para Neon. Ejecutar una sola vez en la consola SQL de Neon.
-- No se insertan noticias ficticias: el primer recolector RSS llenará el feed.

CREATE TABLE IF NOT EXISTS usuarios (
  id BIGSERIAL PRIMARY KEY,
  uuid UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  nombre VARCHAR(80) NOT NULL,
  correo VARCHAR(190) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  categorias_preferidas_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  canales_frecuentes_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  fecha_registro TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS categorias (
  id BIGSERIAL PRIMARY KEY,
  nombre VARCHAR(60) NOT NULL UNIQUE,
  slug VARCHAR(80) NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS canales (
  id BIGSERIAL PRIMARY KEY,
  uuid UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  nombre VARCHAR(120) NOT NULL UNIQUE,
  descripcion VARCHAR(500) NOT NULL DEFAULT '',
  logo_url TEXT NOT NULL DEFAULT '',
  url_web TEXT NOT NULL DEFAULT '',
  rss_url TEXT NOT NULL DEFAULT '',
  categoria_id BIGINT REFERENCES categorias(id) ON DELETE SET NULL,
  activo BOOLEAN NOT NULL DEFAULT TRUE,
  fecha_creacion TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS noticias (
  id BIGSERIAL PRIMARY KEY,
  uuid UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  canal_id BIGINT NOT NULL REFERENCES canales(id) ON DELETE CASCADE,
  categoria_id BIGINT REFERENCES categorias(id) ON DELETE SET NULL,
  titulo VARCHAR(500) NOT NULL,
  resumen_corto TEXT NOT NULL DEFAULT '',
  resumen_largo TEXT NOT NULL DEFAULT '',
  imagen_url TEXT NOT NULL DEFAULT '',
  video_url TEXT NOT NULL DEFAULT '',
  enlace_original TEXT NOT NULL UNIQUE,
  guid_externo TEXT NOT NULL DEFAULT '',
  etiquetas_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  fecha_publicacion TIMESTAMPTZ NOT NULL,
  fecha_es_estimada BOOLEAN NOT NULL DEFAULT FALSE,
  fecha_registro TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  estado VARCHAR(16) NOT NULL DEFAULT 'publicada' CHECK (estado IN ('publicada','archivada')),
  CONSTRAINT uq_noticia_canal_guid UNIQUE (canal_id, guid_externo)
);

CREATE INDEX IF NOT EXISTS idx_noticias_feed ON noticias(estado, fecha_publicacion DESC);
CREATE INDEX IF NOT EXISTS idx_noticias_canal ON noticias(canal_id, fecha_publicacion DESC);
CREATE INDEX IF NOT EXISTS idx_noticias_categoria ON noticias(categoria_id);
CREATE INDEX IF NOT EXISTS idx_noticias_tags ON noticias USING GIN(etiquetas_json);

CREATE TABLE IF NOT EXISTS suscripciones (
  usuario_id BIGINT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  canal_id BIGINT NOT NULL REFERENCES canales(id) ON DELETE CASCADE,
  fecha TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(usuario_id, canal_id)
);

CREATE TABLE IF NOT EXISTS listas (
  id BIGSERIAL PRIMARY KEY,
  uuid UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  usuario_id BIGINT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  nombre VARCHAR(60) NOT NULL,
  es_favoritos BOOLEAN NOT NULL DEFAULT FALSE,
  tipo_sistema VARCHAR(12) NULL CHECK (tipo_sistema IS NULL OR tipo_sistema IN ('likes','saved')),
  fecha_creacion TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_lista_usuario_nombre UNIQUE(usuario_id, nombre)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_lista_usuario_tipo
  ON listas(usuario_id, tipo_sistema) WHERE tipo_sistema IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_lista_usuario ON listas(usuario_id);

CREATE TABLE IF NOT EXISTS lista_noticias (
  lista_id BIGINT NOT NULL REFERENCES listas(id) ON DELETE CASCADE,
  noticia_id BIGINT NOT NULL REFERENCES noticias(id) ON DELETE CASCADE,
  fecha_agregada TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(lista_id, noticia_id)
);
CREATE INDEX IF NOT EXISTS idx_lista_noticias_noticia ON lista_noticias(noticia_id);

CREATE TABLE IF NOT EXISTS reacciones_noticia (
  usuario_id BIGINT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  noticia_id BIGINT NOT NULL REFERENCES noticias(id) ON DELETE CASCADE,
  fecha TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(usuario_id, noticia_id)
);

-- Una lectura por usuario/noticia. Permite mostrar solo lo que aún no ha leído.
CREATE TABLE IF NOT EXISTS vistas_noticia (
  usuario_id BIGINT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  noticia_id BIGINT NOT NULL REFERENCES noticias(id) ON DELETE CASCADE,
  vista_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(usuario_id, noticia_id)
);
CREATE INDEX IF NOT EXISTS idx_vistas_usuario ON vistas_noticia(usuario_id, vista_en DESC);

INSERT INTO categorias(nombre, slug) VALUES
  ('Colombia','colombia'),
  ('Internacional','internacional'),
  ('Política','politica'),
  ('Economía','economia'),
  ('Tecnología','tecnologia'),
  ('Ciencia','ciencia'),
  ('Cultura','cultura'),
  ('Deportes','deportes')
ON CONFLICT (slug) DO NOTHING;

-- Fuentes tomadas del archivo Index(1).html adjunto.
INSERT INTO canales(nombre, descripcion, logo_url, url_web, rss_url, categoria_id) VALUES
  ('BBC Mundo','Noticias internacionales y actualidad en español.','https://www.google.com/s2/favicons?domain=bbc.com&sz=128','https://www.bbc.com/mundo','https://feeds.bbci.co.uk/mundo/rss.xml',(SELECT id FROM categorias WHERE slug='internacional')),
  ('El País','Información y reportajes de actualidad internacional.','https://www.google.com/s2/favicons?domain=elpais.com&sz=128','https://elpais.com','https://feeds.elpais.com/mrss-s/pages/ep/site/elpais.com/portada',(SELECT id FROM categorias WHERE slug='internacional')),
  ('DW Español','Información internacional, análisis y reportajes.','https://www.google.com/s2/favicons?domain=dw.com&sz=128','https://www.dw.com/es','https://rss.dw.com/xml/rss-sp-all',(SELECT id FROM categorias WHERE slug='internacional')),
  ('Xataka','Noticias y análisis sobre tecnología y cultura digital.','https://www.google.com/s2/favicons?domain=xataka.com&sz=128','https://www.xataka.com','https://www.xataka.com/feedburner.xml',(SELECT id FROM categorias WHERE slug='tecnologia')),
  ('El Tiempo','Noticias de Colombia y actualidad nacional.','https://www.google.com/s2/favicons?domain=eltiempo.com&sz=128','https://www.eltiempo.com','https://www.eltiempo.com/rss/colombia.xml',(SELECT id FROM categorias WHERE slug='colombia')),
  ('BBC Ciencia','Ciencia, investigación y divulgación.','https://www.google.com/s2/favicons?domain=bbc.com&sz=128','https://www.bbc.com/mundo/temas/ciencia','https://feeds.bbci.co.uk/mundo/temas/ciencia/rss.xml',(SELECT id FROM categorias WHERE slug='ciencia'))
ON CONFLICT (nombre) DO UPDATE SET
  descripcion=EXCLUDED.descripcion,
  logo_url=EXCLUDED.logo_url,
  url_web=EXCLUDED.url_web,
  rss_url=EXCLUDED.rss_url,
  categoria_id=EXCLUDED.categoria_id;
