'use strict';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const feed = $('#news-feed');
const emptyState = $('#empty-state');
const searchInput = $('#busqueda');

const state = {
  user: null,
  vista: 'inicio',
  q: '',
  tag: '',
  categoria: '',
  canal: 0,
  lista: 0,
  orden: 'recomendado',
  offset: 0,
  limit: 12,
  total: 0,
  hasMore: false,
  completion: null,
  followedCount: 0,
  loadedIds: new Set(),
  seenIds: new Set(),
  loading: false
};
const allowedViews = new Set(['inicio', 'explorar', 'seguidos', 'listas', 'canales', 'perfil', 'busqueda', 'canal', 'lista']);
const initialView = new URLSearchParams(location.search).get('vista');
if (allowedViews.has(initialView)) state.vista = initialView;
let suggestionTimer = null;
let suggestionVersion = 0;
let requestVersion = 0;
let activeFeedController = null;

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));

function normalizeText(value) {
  return String(value || '').toLocaleLowerCase('es')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function highlightText(value) {
  const text = String(value ?? '');
  const terms = normalizeText(state.q).split(/\s+/).filter(term => term.length >= 2);
  if (!terms.length) return esc(text);

  const pieces = [];
  const wordPattern = /[\p{L}\p{N}]+/gu;
  let previousEnd = 0;
  let match;
  while ((match = wordPattern.exec(text))) {
    pieces.push(esc(text.slice(previousEnd, match.index)));
    const word = normalizeText(match[0]);
    const selected = terms.some(term => word.includes(term));
    pieces.push(selected ? `<mark>${esc(match[0])}</mark>` : esc(match[0]));
    previousEnd = match.index + match[0].length;
  }
  pieces.push(esc(text.slice(previousEnd)));
  return pieces.join('');
}

function dateText(value, estimated = false) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const formatted = new Intl.DateTimeFormat('es-CO', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Bogota'
  }).format(date);
  return estimated ? `Recibida ${formatted}` : formatted;
}

function apiUrl(route, params = {}) {
  const url = new URL('/api', location.origin);
  url.searchParams.set('route', route);
  for (const [key, value] of Object.entries(params)) {
    if (value !== '' && value !== null && value !== undefined && value !== 0) {
      url.searchParams.set(key, String(value));
    }
  }
  return url;
}

async function api(route, params = {}, options = {}) {
  const response = await fetch(apiUrl(route, params), {
    credentials: 'same-origin',
    ...options,
    headers: { ...(options.headers || {}) }
  });
  let payload;
  try { payload = await response.json(); }
  catch { throw new Error('El servidor devolvió una respuesta que no es JSON.'); }
  if (!response.ok || !payload.ok) {
    const error = new Error(payload.error || 'No se pudo completar la solicitud.');
    error.status = response.status;
    throw error;
  }
  return payload.data;
}

function post(route, data) {
  return api(route, {}, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });
}

function toast(message) {
  const box = $('#app-toast');
  if (!box) return;
  box.textContent = message;
  box.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => box.classList.remove('show'), 2800);
}

function showAuthMessage(message, type = 'error') {
  const error = $('#auth-error');
  const success = $('#auth-success');
  error.classList.add('hidden');
  success.classList.add('hidden');
  const target = type === 'success' ? success : error;
  target.textContent = message;
  target.classList.remove('hidden');
}

function showAuthTab(which) {
  $('#form-login').classList.toggle('hidden', which !== 'login');
  $('#form-registro').classList.toggle('hidden', which !== 'registro');
  $$('.auth-tab').forEach(button => button.classList.toggle('active', button.dataset.tab === which));
  $('#auth-error').classList.add('hidden');
  $('#auth-success').classList.add('hidden');
}

function showApplication(user) {
  state.user = user;
  $('#auth-view').classList.add('hidden');
  $('#app-shell').classList.remove('hidden');
  $('#welcome-user').textContent = `Hola, ${user.nombre}`;
  $('#user-avatar').textContent = (user.nombre || 'U').trim().slice(0, 1).toLocaleUpperCase('es');
  return refresh();
}

function showLoginView() {
  state.user = null;
  $('#app-shell').classList.add('hidden');
  $('#auth-view').classList.remove('hidden');
}


function channelImage(url, name, extra = '') {
  const initial = esc((name || 'C').trim().slice(0, 1).toLocaleUpperCase('es'));
  if (!url) return `<span class="channel-mark ${extra}">${initial}</span>`;
  return `<span class="channel-avatar ${extra}"><img class="channel-logo" src="${esc(url)}" alt="Logo de ${esc(name)}" loading="lazy" onerror="this.remove();this.parentElement.classList.add('no-logo')"><span class="channel-mark fallback-logo">${initial}</span></span>`;
}

function updateNav() {
  $$('.side-link[data-view]').forEach(link => {
    link.classList.toggle('selected', link.dataset.view === state.vista || (state.vista === 'lista' && link.dataset.view === 'listas'));
  });
}

function closeFilter() {
  $('#filter-panel')?.classList.add('hidden');
  $('#filter-toggle')?.setAttribute('aria-expanded', 'false');
}

function updateHeading() {
  const orderWrap = $('#orden-wrap');
  const canSort = ['inicio', 'explorar'].includes(state.vista);
  if (orderWrap) orderWrap.classList.toggle('hidden', !canSort);
  let heading = 'Para ti';
  if (state.vista === 'explorar') heading = 'Explorar';
  else if (state.vista === 'seguidos') heading = 'Seguidos';
  else if (state.vista === 'canales') heading = 'Canales';
  else if (state.vista === 'listas' || state.vista === 'lista') heading = 'Mis listas';
  else if (state.vista === 'perfil') heading = 'Mi perfil';
  else if (state.vista === 'canal') heading = 'Publicaciones del canal';
  else if (state.vista === 'busqueda') heading = 'Resultados de búsqueda';
  $('#page-title').textContent = heading;
}

function renderActiveFilters() {
  const chips = [];
  if (state.q) chips.push(`<button type="button" class="active-filter" data-clear-filter="q">Búsqueda: ${esc(state.q)} <b>×</b></button>`);
  if (state.tag) chips.push(`<button type="button" class="active-filter" data-clear-filter="tag">Etiqueta: ${esc(state.tag)} <b>×</b></button>`);
  if (state.categoria) chips.push(`<button type="button" class="active-filter" data-clear-filter="categoria">Categoría: ${esc(state.categoria)} <b>×</b></button>`);
  if (state.canal) chips.push(`<button type="button" class="active-filter" data-clear-filter="canal">Canal seleccionado <b>×</b></button>`);
  $('#active-filters').innerHTML = chips.join('');
}

const ic = name => `<svg class="ic" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const motionBehavior = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
const saveLabel = saved => `${ic(saved ? 'bookmark-fill' : 'bookmark')} ${saved ? 'Guardado' : 'Guardar'}`;
const reactionText = n => `${Number(n) || 0} ${Number(n) === 1 ? 'reacción' : 'reacciones'}`;
function setReactions(card, total) {
  const box = card && $('.reaction-count', card);
  if (box) box.textContent = reactionText(total);
}

function galleryMarkup(news, category, prioritize = false) {
  if (news.video_url) return `<div class="nc-media g1"><video class="news-media" controls preload="none" playsinline src="${esc(news.video_url)}"></video></div>`;
  const list = (Array.isArray(news.imagenes) && news.imagenes.length ? news.imagenes : [news.imagen_url]).filter(Boolean).slice(0, 4);
  if (!list.length) return `<div class="nc-media g1"><div class="media-placeholder"><span>En Pocas Palabras</span><b>${esc(category)}</b></div></div>`;
  const fail = "this.replaceWith(Object.assign(document.createElement('div'),{className:'media-placeholder'}))";
  return `<div class="nc-media g${list.length}">${list.map((url, index) => {
    const priority = prioritize && index === 0;
    return `<img class="news-media" src="${esc(url)}" alt="Imagen de la noticia: ${esc(news.titulo)}" loading="${priority ? 'eager' : 'lazy'}" decoding="async" fetchpriority="${priority ? 'high' : 'low'}" onerror="${fail}">`;
  }).join('')}</div>`;
}

function cardMarkup(news, prioritizeImage = false) {
  const newsId = Number(news.id);
  const tags = (Array.isArray(news.etiquetas) ? news.etiquetas : []).slice(0, 6)
    .map(tag => `<button type="button" class="inline-tag" data-tag="${esc(tag)}">#${esc(tag)}</button>`).join('');
  const category = news.categoria || 'Actualidad';
  const original = news.enlace_original || '#';
  const hasLong = news.resumen_largo && news.resumen_largo !== news.resumen_corto;
  const archived = news.estado === 'archivada' ? '<span class="archived-pill">En tu biblioteca</span>' : '';
  return `<article class="news-card slide" id="noticia-${newsId}" data-news-id="${newsId}" data-news-uuid="${esc(news.uuid || '')}" aria-roledescription="diapositiva">
    <header class="nc-head">
      <button class="channel-link" type="button" data-channel="${Number(news.canal_id)}">
        ${channelImage(news.canal_logo, news.canal)}
        <span><b>${esc(news.canal || 'Fuente')}</b><small>${esc(dateText(news.fecha_publicacion, news.fecha_es_estimada))}</small></span>
      </button>
      <button class="follow-mini ${news.seguido ? 'on' : ''}" type="button" data-follow="${Number(news.canal_id)}">${news.seguido ? 'Siguiendo' : 'Seguir +'}</button>
    </header>
    <div class="nc-body">
      <div class="nc-copy">
        <div class="nc-kick"><span class="category-pill">${esc(category)}</span>${archived}</div>
        <h2><a href="${esc(original)}" target="_blank" rel="noopener noreferrer">${highlightText(news.titulo)}</a></h2>
        <p class="quick-summary">${highlightText(news.resumen_corto || 'Resumen no disponible. Consulta la fuente original.')}</p>
        ${hasLong ? `<button type="button" class="read-more" aria-expanded="false">Leer resumen completo ${ic('down')}</button><div class="long-summary hidden">${highlightText(news.resumen_largo)}</div>` : ''}
        <div class="news-tags">${tags}</div>
      </div>
      ${galleryMarkup(news, category, prioritizeImage)}
    </div>
    <footer class="nc-foot">
      <div class="nc-meta">
        <span class="reaction-count">${reactionText(news.validaciones)}</span>
        <div class="save-wrap">
          <button class="list-toggle ${news.guardada ? 'saved' : ''}" type="button" data-list-toggle="${newsId}" aria-expanded="false">${saveLabel(news.guardada)}</button>
          <div class="save-menu hidden" data-list-picker="${newsId}"><div class="save-menu-title">Guardar en…</div><div class="list-picker-options"><span class="text-2 small">Cargando tus listas…</span></div></div>
        </div>
      </div>
      <div class="nc-actions">
        <button class="act act-valid ${news.validada ? 'liked' : ''}" type="button" data-like="${newsId}" aria-pressed="${news.validada ? 'true' : 'false'}">${ic('check')}<span>Válido</span></button>
        <button class="act act-share" type="button" data-share="${newsId}" data-title="${esc(news.titulo)}" data-url="${esc(original)}">${ic('share')}<span>Difundir</span></button>
        <a class="act act-site" href="${esc(original)}" target="_blank" rel="noopener noreferrer" aria-label="Ir al sitio de ${esc(news.canal || 'la fuente')}">${ic('external')}<span>Ir al sitio</span></a>
      </div>
    </footer>
  </article>`;
}

function setStage() {
  feed.innerHTML = `<div class="carousel-stage">
    <button type="button" class="car-btn prev" data-car="-1" aria-label="Noticia anterior">${ic('prev')}</button>
    <div class="car-track" id="car-track" tabindex="0" role="region" aria-roledescription="carrusel" aria-label="Noticias. Usa las flechas del teclado para avanzar."></div>
    <button type="button" class="car-btn next" data-car="1" aria-label="Noticia siguiente">${ic('next')}</button>
  </div>`;
  return $('#car-track');
}

function renderNews(rows, append = false) {
  if (!rows.length && !append) {
    feed.innerHTML = '';
    emptyState.classList.add('hidden');
    if (state.completion && !hasActiveSearchFilters()) renderCompletion(state.completion);
    else emptyState.classList.remove('hidden');
    return;
  }
  emptyState.classList.add('hidden');
  const track = !append || !$('#car-track') ? setStage() : $('#car-track');
  track.insertAdjacentHTML('beforeend', rows.map((news, index) => cardMarkup(news, !append && index === 0)).join(''));
  rows.forEach(news => state.loadedIds.add(Number(news.id)));
  observeNewsViews();
  requestAnimationFrame(syncCarousel);
}

function hasActiveSearchFilters() {
  return Boolean(state.q || state.tag || state.categoria || state.canal || state.lista);
}

function completionMarkup(type) {
  const wrap = body => `<section class="completion-card slide" aria-label="Fin de las noticias"><span class="completion-heart" aria-hidden="true">♡</span>${body}</section>`;
  if (type === 'all_followed') {
    return wrap(`<h2>¡Lectura al día!</h2><p>Has visto todas las noticias recientes de tus canales preferidos, Felicidades, pero ... ¿ya viste las noticias de los otros canales?</p><button class="btn btn-epp" type="button" data-completion-explore>Explorar otros canales</button>`);
  }
  if (type === 'no_followed') {
    return wrap(`<h2>Tu feed está por construirse</h2><p>Aún no sigues canales. Descubre algunos medios y vuelve aquí para reunir sus noticias recientes.</p><button class="btn btn-epp" type="button" data-completion-channels>Descubrir canales</button>`);
  }
  return wrap(`<h2 class="visually-hidden">Todo al día</h2><p>Perfecto, ya has visto todas las noticias más recientes, espera un poco hasta que el servidor haga un reporte de las noticias más recientes para ti ♡</p>`);
}

function renderCompletion(type) {
  if ($('.completion-card', feed)) return;
  const track = $('#car-track') || setStage();
  track.insertAdjacentHTML('beforeend', completionMarkup(type));
  requestAnimationFrame(syncCarousel);
}

function maybeShowCompletion() {
  if (!['inicio', 'seguidos'].includes(state.vista) || hasActiveSearchFilters() || state.hasMore) return;
  if (state.loadedIds.size && state.loadedIds.size === state.seenIds.size) {
    renderCompletion(state.vista === 'seguidos' ? 'all_followed' : 'all_news');
  }
}

function observeNewsViews() {
  if (!('IntersectionObserver' in window)) return;
  if (!observeNewsViews.observer) {
    observeNewsViews.observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        const card = entry.target;
        const id = Number(card.dataset.newsId);
        if (!id || state.seenIds.has(id) || card.dataset.viewPending === 'true') return;
        state.seenIds.add(id);
        card.dataset.viewPending = 'true';
        card.classList.add('news-seen');
        post('actions', { accion: 'registrar_vista', id }).then(() => {
          delete card.dataset.viewPending;
          observeNewsViews.observer.unobserve(card);
          maybeShowCompletion();
        }).catch(() => {
          delete card.dataset.viewPending;
          state.seenIds.delete(id);
          card.classList.remove('news-seen');
          // La tarjeta permanece observada; al salir y volver a ella,
          // el navegador podrá intentar registrar la lectura nuevamente.
        });
      });
    }, { threshold: 0.55 });
  }
  $$('.news-card[data-news-id]').forEach(card => {
    const id = Number(card.dataset.newsId);
    if (id && !state.seenIds.has(id)) observeNewsViews.observer.observe(card);
  });
}

function addLoadMoreButton() {
  requestAnimationFrame(syncCarousel); // la carga de más noticias es automática cerca del final
}

async function loadFeed({ append = false } = {}) {
  if (append && state.loading) return;
  if (!append) {
    requestVersion++;
    activeFeedController?.abort();
    state.offset = 0;
    state.loadedIds = new Set();
    state.seenIds = new Set();
    observeNewsViews.observer?.disconnect();
    state.completion = null;
    feed.innerHTML = '<div class="loading">Cargando noticias…</div>';
    resetCarouselInfo();
  } else {
    $('.load-more-wrap button', feed)?.setAttribute('disabled', 'disabled');
    $('.load-more-wrap button', feed)?.replaceChildren(document.createTextNode('Cargando…'));
  }

  const currentRequest = requestVersion;
  const controller = new AbortController();
  activeFeedController = controller;
  state.loading = true;
  renderActiveFilters();
  try {
    const result = await api('news/feed', {
      vista: state.vista === 'lista' ? 'inicio' : state.vista,
      orden: state.orden,
      q: state.q,
      tag: state.tag,
      categoria: state.categoria,
      canal: state.canal,
      lista_id: state.lista,
      limit: state.limit,
      offset: 0
    }, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ exclude_ids: [...state.loadedIds] }),
      signal: controller.signal
    });
    if (currentRequest !== requestVersion) return;
    const rows = result.rows || [];
    state.total = (append ? state.offset : 0) + Number(result.meta?.total || 0);
    state.hasMore = Boolean(result.meta?.has_more);
    state.completion = result.meta?.completion || null;
    state.followedCount = Number(result.meta?.followed_count || 0);

    if (!append && !rows.length) {
      renderNews([], false);
      return;
    }
    $('.load-more-wrap', feed)?.remove();
    renderNews(rows, append);
    state.offset += rows.length;
    addLoadMoreButton();
    maybeShowCompletion();
  } catch (error) {
    if (currentRequest === requestVersion && error.name !== 'AbortError') {
      feed.innerHTML = `<div class="alert alert-danger">${esc(error.message)}</div>`;
    }
  } finally {
    if (currentRequest === requestVersion) {
      state.loading = false;
      activeFeedController = null;
    }
  }
}

async function loadMoreNews() {
  if (state.hasMore && !state.loading) await loadFeed({ append: true });
}

async function showSuggestions(query = '') {
  const box = $('#filter-suggestions');
  if (!box) return;
  const currentSuggestion = ++suggestionVersion;
  try {
    const rows = await api('news/suggestions', { q: query });
    if (currentSuggestion !== suggestionVersion) return;
    if (!rows.length) {
      box.innerHTML = '<span class="muted small">No hay coincidencias. Puedes pulsar Enter para buscar el texto completo.</span>';
      return;
    }
    box.innerHTML = rows.map(item => {
      const kind = item.tipo === 'canal' ? 'CANAL' : item.tipo === 'tag' ? 'ETIQUETA' : item.tipo === 'categoria' ? 'CATEGORÍA' : 'TEMA';
      const note = item.tipo === 'canal' ? 'Ver publicaciones de este medio' : item.tipo === 'categoria' ? 'Filtrar por categoría' : item.tipo === 'tag' ? 'Filtrar por etiqueta' : 'Buscar este tema';
      const icon = item.tipo === 'canal' && item.icon
        ? `<img class="suggestion-icon" src="${esc(item.icon)}" alt="" loading="lazy" onerror="this.remove()">`
        : '';
      return `<button type="button" class="suggestion-item" data-suggest-type="${esc(item.tipo)}" data-suggest-id="${esc(item.id ?? '')}" data-suggest-value="${esc(item.valor)}"><span class="suggestion-kind">${kind}</span><b>${icon}${esc(item.valor)}</b><small>${note}</small></button>`;
    }).join('');
  } catch (error) {
    box.innerHTML = `<span class="muted small">${esc(error.message)}</span>`;
  }
}

function applySuggestion(type, id, value) {
  state.q = '';
  state.tag = '';
  state.categoria = '';
  state.canal = 0;
  state.lista = 0;
  searchInput.value = '';
  if (type === 'canal') {
    state.canal = Number(id);
    state.vista = 'canal';
  } else if (type === 'tag') {
    state.tag = value;
    state.vista = 'busqueda';
  } else if (type === 'categoria') {
    state.categoria = String(id || normalizeText(value));
    state.vista = 'busqueda';
  } else {
    state.q = value;
    searchInput.value = value;
    state.vista = 'busqueda';
  }
  closeFilter();
  refresh();
}

function channelColor(id) {
  const palette = ['#17324d', '#563b70', '#285b55', '#76502d', '#35456e', '#74434e'];
  return palette[(Number(id) * 7) % palette.length];
}

function cancelPendingFeed() {
  resetCarouselInfo();
  requestVersion++;
  activeFeedController?.abort();
  activeFeedController = null;
  state.loading = false;
}

async function loadChannels() {
  cancelPendingFeed();
  updateHeading();
  feed.innerHTML = '<div class="loading">Cargando canales…</div>';
  emptyState.classList.add('hidden');
  try {
    const rows = await api('channels');
    feed.innerHTML = `<div class="channels-grid">${rows.map(channel => `
      <article class="channel-card channel-profile" style="--channel-tone:${channelColor(channel.id)}">
        <div class="channel-cover"></div>
        <div class="channel-profile-main">${channelImage(channel.logo_url, channel.nombre, 'profile-logo')}<div class="channel-profile-info"><h3>${esc(channel.nombre)}</h3><span class="channel-official">Canal</span></div></div>
        <p>${esc(channel.descripcion || 'Fuente informativa disponible en la plataforma.')}</p>
        <div class="channel-stats"><span><b>${Number(channel.total) || 0}</b><small>publicaciones</small></span><span><b>${Number(channel.validaciones) || 0}</b><small>validaciones</small></span><span><b>${esc(dateText(channel.ultima_publicacion) || '—')}</b><small>última publicación</small></span></div>
        <div class="channel-buttons"><button class="btn btn-soft" type="button" data-open-channel="${Number(channel.id)}">Ver publicaciones</button><button class="btn btn-epp ${channel.seguido ? 'on' : ''}" type="button" data-follow="${Number(channel.id)}">${channel.seguido ? 'Siguiendo' : 'Seguir +'}</button></div>
        ${channel.url_web ? `<a class="channel-site" href="${esc(channel.url_web)}" target="_blank" rel="noopener noreferrer">Sitio oficial ↗</a>` : ''}
      </article>`).join('')}</div>`;
  } catch (error) {
    feed.innerHTML = `<div class="alert alert-danger">${esc(error.message)}</div>`;
  }
}

async function loadLists() {
  cancelPendingFeed();
  updateHeading();
  try {
    const rows = await api('lists');
    feed.innerHTML = `<section class="lists-manager">
      <div class="lists-intro"><h2>Tu biblioteca</h2><p>Dos listas esenciales ya están listas. Puedes crear colecciones personales para organizar lo que te interesa.</p></div>
      <form id="create-list-form" class="create-list-form"><input class="form-control" name="nombre" maxlength="60" required placeholder="Nombre de tu nueva lista"><button class="btn btn-epp" type="submit">＋ Crear lista</button></form>
      <div class="lists-grid">${rows.map(list => `<article class="user-list-card ${list.tipo_sistema ? 'system-list' : ''}">
        <button class="user-list-open" type="button" data-open-list="${Number(list.id)}"><span class="list-icon">${list.tipo_sistema === 'likes' ? '♥' : list.tipo_sistema === 'saved' ? '▣' : '☷'}</span><b>${esc(list.nombre)}</b><small>${Number(list.total) || 0} publicaciones</small></button>
        ${list.tipo_sistema ? '<span class="system-list-label">Lista principal</span>' : `<button class="delete-list" type="button" data-delete-list="${Number(list.id)}" title="Eliminar lista">Eliminar</button>`}
      </article>`).join('')}</div>
    </section>`;
    emptyState.classList.add('hidden');
  } catch (error) {
    feed.innerHTML = `<div class="alert alert-danger">${esc(error.message)}</div>`;
  }
}

async function loadProfile() {
  cancelPendingFeed();
  updateHeading();
  try {
    const profile = await api('profile');
    feed.innerHTML = `<div class="profile-card"><div class="profile-avatar">${esc((profile.nombre || 'U').slice(0, 1).toLocaleUpperCase('es'))}</div><h2>${esc(profile.nombre)}</h2><p>${esc(profile.correo)}</p><small>Cuenta creada: ${esc(dateText(profile.fecha_registro))}</small><hr><p class="muted">Tus noticias guardadas, listas y canales seguidos están asociados a esta cuenta.</p><button class="btn btn-soft" type="button" id="profile-logout">Cerrar sesión</button></div>`;
    emptyState.classList.add('hidden');
  } catch (error) {
    feed.innerHTML = `<div class="alert alert-danger">${esc(error.message)}</div>`;
  }
}

function refresh() {
  updateNav();
  updateHeading();
  window.EPPLoader?.setProgress(68);
  if (state.vista === 'canales') return loadChannels();
  if (state.vista === 'perfil') return loadProfile();
  if (state.vista === 'listas') return loadLists();
  if (state.vista === 'lista') return loadFeed();
  return loadFeed();
}

function resetFilters() {
  state.q = '';
  state.tag = '';
  state.categoria = '';
  state.canal = 0;
  state.lista = 0;
  searchInput.value = '';
}

async function logout() {
  try { await post('auth/logout', {}); }
  catch { /* La cookie también expira en el navegador al terminar sesión. */ }
  location.reload();
}

// Formularios de cuenta
$$('[data-tab],[data-switch]').forEach(button => button.addEventListener('click', () => {
  showAuthTab(button.dataset.tab || button.dataset.switch);
}));

$('#form-login').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  try {
    const form = new FormData(event.currentTarget);
    const result = await post('auth/login', Object.fromEntries(form.entries()));
    showApplication(result.user);
  } catch (error) { showAuthMessage(error.message); }
  finally { button.disabled = false; }
});

$('#form-registro').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  try {
    const form = new FormData(event.currentTarget);
    const result = await post('auth/register', Object.fromEntries(form.entries()));
    showApplication(result.user);
  } catch (error) { showAuthMessage(error.message); }
  finally { button.disabled = false; }
});

$('#logout-button').addEventListener('click', logout);

// Buscador, filtros y autocompletado de títulos, frases, etiquetas, canales y categorías.
$('#search-form').addEventListener('submit', event => {
  event.preventDefault();
  state.q = searchInput.value.trim();
  state.tag = '';
  state.categoria = '';
  state.canal = 0;
  state.lista = 0;
  state.vista = 'busqueda';
  closeFilter();
  refresh();
});

$('#filter-toggle').addEventListener('click', () => {
  const panel = $('#filter-panel');
  const opening = panel.classList.contains('hidden');
  panel.classList.toggle('hidden');
  $('#filter-toggle').setAttribute('aria-expanded', opening ? 'true' : 'false');
  if (opening) showSuggestions(searchInput.value.trim());
});
$('#filter-close').addEventListener('click', closeFilter);
$('#clear-filters').addEventListener('click', () => {
  resetFilters();
  state.vista = 'inicio';
  closeFilter();
  refresh();
});
searchInput.addEventListener('input', () => {
  clearTimeout(suggestionTimer);
  const value = searchInput.value.trim();
  if ($('#filter-panel').classList.contains('hidden')) {
    $('#filter-panel').classList.remove('hidden');
    $('#filter-toggle').setAttribute('aria-expanded', 'true');
  }
  suggestionTimer = setTimeout(() => showSuggestions(value), 220);
});
$('#orden').addEventListener('change', event => {
  if (!['inicio', 'explorar'].includes(state.vista)) return;
  state.orden = event.target.value;
  loadFeed();
});

// Navegación principal.
$$('.side-link[data-view], [data-view-link]').forEach(link => link.addEventListener('click', event => {
  const view = link.dataset.view || link.dataset.viewLink;
  if (!view) return;
  event.preventDefault();
  state.vista = view;
  resetFilters();
  closeFilter();
  refresh();
}));

// Acciones delegadas para tarjetas, listas, canales y sugerencias.
document.addEventListener('click', async event => {
  const themeBtn = event.target.closest('[data-theme-set]');
  if (themeBtn) { applyTheme(themeBtn.dataset.themeSet, true); return; }
  const follow = event.target.closest('[data-follow]');
  if (follow) {
    follow.disabled = true;
    try {
      const result = await post('actions', { accion: 'seguir', id: follow.dataset.follow });
      toast(result.seguido ? 'Canal añadido a Seguidos' : 'Dejaste de seguir este canal');
      if (state.vista === 'canales') await loadChannels();
      else if (state.vista === 'seguidos') await loadFeed();
      else {
        const card = follow.closest('.news-card');
        follow.textContent = result.seguido ? 'Siguiendo' : 'Seguir +';
        follow.classList.toggle('on', result.seguido);
        if (card) card.querySelector('.channel-link')?.classList.toggle('followed', result.seguido);
      }
    } catch (error) { toast(error.message); }
    finally { follow.disabled = false; }
    return;
  }

  const like = event.target.closest('[data-like]');
  if (like) {
    like.disabled = true;
    try {
      const result = await post('actions', { accion: 'validar', id: like.dataset.like });
      like.classList.toggle('liked', result.validada);
      like.setAttribute('aria-pressed', result.validada ? 'true' : 'false');
      setReactions(like.closest('.news-card'), result.total);
      toast(result.validada ? 'Marcaste esta noticia como válida' : 'Quitaste tu validación');
      if (state.lista) await loadFeed();
    } catch (error) { toast(error.message); }
    finally { like.disabled = false; }
    return;
  }

  const share = event.target.closest('[data-share]');
  if (share) {
    const payload = { title: share.dataset.title || 'En pocas palabras', text: 'Mira esta noticia:', url: share.dataset.url || location.href };
    try {
      if (navigator.share) await navigator.share(payload);
      else if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(payload.url); toast('Enlace copiado. Ya puedes compartirlo.'); }
      else window.prompt('Copia el enlace para compartirlo:', payload.url);
    } catch (error) { if (error.name !== 'AbortError') toast('No se pudo compartir este enlace.'); }
    return;
  }

  const toggle = event.target.closest('[data-list-toggle]');
  if (toggle) {
    const newsId = toggle.dataset.listToggle;
    const menu = $(`[data-list-picker="${newsId}"]`);
    const opening = menu.classList.contains('hidden');
    $$('.save-menu').forEach(item => item.classList.add('hidden'));
    $$('[data-list-toggle]').forEach(button => button.setAttribute('aria-expanded', 'false'));
    if (!opening) return;
    menu.classList.remove('hidden');
    toggle.setAttribute('aria-expanded', 'true');
    try {
      const rows = await api('lists', { noticia_id: newsId });
      menu.querySelector('.list-picker-options').innerHTML = rows.map(list => `
        <button type="button" class="list-choice ${list.incluida ? 'selected' : ''}"
          data-put-list="${newsId}" data-list-id="${Number(list.id)}" data-list-type="${esc(list.tipo_sistema || 'custom')}" data-list-name="${esc(list.nombre)}">
          ${list.incluida ? '✓' : '＋'} ${esc(list.nombre)} <small>${list.incluida ? 'Guardada' : 'Guardar aquí'}</small>
        </button>`).join('');
    } catch (error) { menu.querySelector('.list-picker-options').textContent = error.message; }
    return;
  }

  const put = event.target.closest('[data-put-list]');
  if (put) {
    put.disabled = true;
    try {
      const result = await post('actions', { accion: 'agregar_lista', id: put.dataset.putList, lista_id: put.dataset.listId });
      put.classList.toggle('selected', result.agregada);
      put.innerHTML = `${result.agregada ? '✓' : '＋'} ${esc(put.dataset.listName)} <small>${result.agregada ? 'Guardada' : 'Guardar aquí'}</small>`;
      const card = put.closest('.news-card');
      const likeButton = card?.querySelector('[data-like]');
      if (put.dataset.listType === 'likes' && likeButton) {
        likeButton.classList.toggle('liked', result.agregada);
        likeButton.setAttribute('aria-pressed', result.agregada ? 'true' : 'false');
        setReactions(card, result.validaciones);
      }
      const saveButton = card?.querySelector('[data-list-toggle]');
      if (saveButton && put.dataset.listType === 'saved') {
        saveButton.classList.toggle('saved', result.agregada);
        saveButton.innerHTML = saveLabel(result.agregada);
      }
      toast(result.agregada ? `Guardada en “${result.nombre}”` : `Quitada de “${result.nombre}”`);
      if (state.lista === Number(put.dataset.listId) && !result.agregada) await loadFeed();
    } catch (error) { toast(error.message); }
    finally { put.disabled = false; }
    return;
  }

  const suggestion = event.target.closest('[data-suggest-type]');
  if (suggestion) {
    applySuggestion(suggestion.dataset.suggestType, suggestion.dataset.suggestId, suggestion.dataset.suggestValue);
    return;
  }

  const tag = event.target.closest('[data-tag]');
  if (tag) {
    state.tag = tag.dataset.tag;
    state.q = '';
    state.categoria = '';
    state.canal = 0;
    state.lista = 0;
    state.vista = 'busqueda';
    searchInput.value = '';
    refresh();
    return;
  }

  const channel = event.target.closest('[data-channel], [data-open-channel]');
  if (channel) {
    state.canal = Number(channel.dataset.channel || channel.dataset.openChannel);
    state.tag = '';
    state.categoria = '';
    state.lista = 0;
    state.q = '';
    searchInput.value = '';
    state.vista = 'canal';
    refresh();
    return;
  }

  const more = event.target.closest('.read-more');
  if (more) {
    const card = more.closest('.news-card');
    const long = $('.long-summary', card);
    const expanded = long.classList.toggle('hidden') === false;
    card.classList.toggle('expanded', expanded);
    more.setAttribute('aria-expanded', String(expanded));
    more.innerHTML = expanded ? `Cerrar resumen ${ic('up')}` : `Leer resumen completo ${ic('down')}`;
    return;
  }

  const loadMore = event.target.closest('[data-load-more]');
  if (loadMore) { await loadMoreNews(); return; }

  const deleteList = event.target.closest('[data-delete-list]');
  if (deleteList) {
    if (!confirm('¿Eliminar esta lista? Las noticias originales no se borrarán.')) return;
    try {
      await post('actions', { accion: 'eliminar_lista', id: deleteList.dataset.deleteList });
      await loadLists();
      toast('Lista eliminada');
    } catch (error) { toast(error.message); }
    return;
  }

  const openList = event.target.closest('[data-open-list]');
  if (openList) {
    state.lista = Number(openList.dataset.openList);
    state.vista = 'lista';
    state.canal = 0;
    state.tag = '';
    state.categoria = '';
    state.q = '';
    searchInput.value = '';
    refresh();
    return;
  }

  const clearFilter = event.target.closest('[data-clear-filter]');
  if (clearFilter) {
    const key = clearFilter.dataset.clearFilter;
    if (key === 'q') state.q = '';
    if (key === 'tag') state.tag = '';
    if (key === 'categoria') state.categoria = '';
    if (key === 'canal') { state.canal = 0; state.vista = 'inicio'; }
    searchInput.value = state.q;
    refresh();
    return;
  }

  if (event.target.closest('[data-completion-explore]')) {
    state.vista = 'explorar'; resetFilters(); refresh(); return;
  }
  if (event.target.closest('[data-completion-channels]')) {
    state.vista = 'canales'; resetFilters(); refresh(); return;
  }
  if (event.target.closest('#profile-logout')) { await logout(); return; }

  if (!event.target.closest('.save-wrap')) {
    $$('.save-menu').forEach(menu => menu.classList.add('hidden'));
    $$('[data-list-toggle]').forEach(button => button.setAttribute('aria-expanded', 'false'));
  }
  if (!event.target.closest('#filter-panel') && !event.target.closest('#filter-toggle')) closeFilter();
});

feed.addEventListener('submit', async event => {
  if (event.target.id !== 'create-list-form') return;
  event.preventDefault();
  const input = event.target.elements.nombre;
  try {
    await post('actions', { accion: 'crear_lista', nombre: input.value.trim() });
    toast('Lista creada');
    await loadLists();
  } catch (error) { toast(error.message); }
});

// ---------- Carrusel: foco activo, contador, progreso, teclado y carga automática ----------
function carouselSlides() { return $$('.slide', $('#car-track') || document.createElement('div')); }

function resetCarouselInfo() {
  const count = $('#carousel-count'), bar = $('#progress-bar');
  if (count) count.textContent = '';
  if (bar) bar.style.width = '0';
}

function syncCarousel() {
  const track = $('#car-track');
  const slides = carouselSlides();
  if (!track || !slides.length) { resetCarouselInfo(); return; }
  const mid = track.scrollLeft + track.clientWidth / 2;
  let best = 0, nearest = Infinity;
  slides.forEach((slide, i) => {
    const distance = Math.abs(slide.offsetLeft + slide.offsetWidth / 2 - mid);
    if (distance < nearest) { nearest = distance; best = i; }
  });
  slides.forEach((slide, i) => {
    slide.classList.toggle('is-active', i === best);
    if (i === best) slide.removeAttribute('inert'); else slide.setAttribute('inert', '');
  });
  state.index = best;
  const newsCount = $$('.news-card', track).length;
  if (newsCount) $('#carousel-count').textContent = `${Math.min(best + 1, newsCount)} de ${newsCount}${state.hasMore ? '+' : ''}`;
  $('#progress-bar').style.width = `${((best + 1) / slides.length) * 100}%`;
  $('.car-btn.prev')?.toggleAttribute('disabled', best === 0);
  $('.car-btn.next')?.toggleAttribute('disabled', best === slides.length - 1);
  if (state.hasMore && !state.loading && best >= slides.length - 3) loadMoreNews();
}

function goToSlide(index) {
  const track = $('#car-track');
  const slides = carouselSlides();
  if (!track || !slides.length) return;
  const slide = slides[Math.max(0, Math.min(slides.length - 1, index))];
  track.scrollTo({ left: slide.offsetLeft - (track.clientWidth - slide.offsetWidth) / 2, behavior: motionBehavior() });
}

let syncFrame = 0;
feed.addEventListener('scroll', () => {
  cancelAnimationFrame(syncFrame);
  syncFrame = requestAnimationFrame(syncCarousel);
}, true);
window.addEventListener('resize', () => requestAnimationFrame(syncCarousel));

feed.addEventListener('click', event => {
  const button = event.target.closest('[data-car]');
  if (button) { goToSlide((state.index || 0) + Number(button.dataset.car)); return; }
  if (event.target.id === 'car-track') { // clic sobre la tarjeta vecina asomada
    const active = $('.slide.is-active', event.target);
    if (!active) return;
    const box = active.getBoundingClientRect();
    if (event.clientX < box.left) goToSlide((state.index || 0) - 1);
    else if (event.clientX > box.right) goToSlide((state.index || 0) + 1);
  }
});

feed.addEventListener('keydown', event => {
  if (!$('#car-track') || event.target.closest('input, select, textarea, video')) return;
  const keys = { ArrowRight: 1, ArrowLeft: -1 };
  if (event.key in keys) { event.preventDefault(); goToSlide((state.index || 0) + keys[event.key]); }
  else if (event.key === 'Home') { event.preventDefault(); goToSlide(0); }
  else if (event.key === 'End') { event.preventDefault(); goToSlide(carouselSlides().length - 1); }
});

// ---------- Tema: sigue prefers-color-scheme salvo que la persona elija Día u Oscuro ----------
function applyTheme(mode, save = false) {
  const dark = mode === 'oscuro';
  document.documentElement.dataset.bsTheme = dark ? 'dark' : 'light';
  const iconVariant = dark ? 'oscuro' : 'claro';
  const iconFiles = { isotipo: `/imagenes/iconos/isotipo-${iconVariant}.svg`, logotipo: `/imagenes/iconos/logotipo-${iconVariant}.svg` };
  $$('[data-theme-icon]').forEach(image => {
    const source = iconFiles[image.dataset.themeIcon];
    if (source && image.getAttribute('src') !== source) image.setAttribute('src', source);
  });
  const favicon = document.getElementById('site-favicon');
  if (favicon) favicon.href = iconFiles.isotipo;
  if (save) {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    try { localStorage.setItem('epp-tema', mode); } catch { /* sin almacenamiento */ }
  }
  $$('[data-theme-set]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.themeSet === mode)));
}
applyTheme(document.documentElement.dataset.bsTheme === 'dark' ? 'oscuro' : 'claro');
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', event => {
  let saved = null;
  try { saved = localStorage.getItem('epp-tema'); } catch { /* sin almacenamiento */ }
  if (!saved) applyTheme(event.matches ? 'oscuro' : 'claro');
});

async function boot() {
  const loader = window.EPPLoader;
  loader?.setProgress(8);
  try {
    const response = await api('auth/me');
    loader?.setProgress(42);
    if (response.user) {
      // Espera la primera carga del feed antes de retirar la pantalla de carga.
      await showApplication(response.user);
    } else {
      showLoginView();
    }
    loader?.setProgress(100);
  } catch (error) {
    // Un error de red/servidor no equivale a que la sesión haya terminado.
    showLoginView();
    showAuthMessage(`No pudimos comprobar tu sesión (${error.message}). No la hemos cerrado. Revisa la conexión y vuelve a intentarlo.`);
    loader?.setProgress(100);
  }
}

boot();
