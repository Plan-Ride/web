// Departures, stop boards, trip sheet and "follow this bus" for the web client.
import { t, lang, loadingHtml } from './i18n.js';
import { $, $$, esc, api, apiJson, store, config, clock, countdown, delayChip, delayInfo, plate, kindIcon, kindPlate, toast, openSheet, openPage, closeOverlay, log } from './core.js';
import { openSubmit } from './submit.js';
import { cityTown } from './fares.js';
import { plateLine, scheduledAt, tripProgress, usualNow, catchEstimate, communityKey, distanceMeters, readableStop, lineNumber, snapToRoute, referenceAtStop, delayAt, arrivals, hubNow, nextCheckMs, stopPassDetector, earliestBoardingMs, LIVE_GPS_BEFORE_MS, RIDER_GPS_MAX_M, plannerLeg, localToEpoch, todayLocal, lineKind } from './logic.js';

/** Helping with bus positions: 'off' | 'buttons' | 'auto' (earlier versions had an on/off switch). */
export const communityMode = () => store.get('communityMode', store.get('communityOn', false) ? 'buttons' : 'off');

const BOARD_REFRESH_MS = 15000;
const FOLLOW_REFRESH_MS = 15000;
// Material "directions walk" and "directions car" (outlined), for the on foot / by car toggle.
const WALK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" width="18" height="18"><path fill="currentColor" d="M13.5 5.5c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zM9.8 8.9 7 23h2.1l1.8-8 2.1 2v6h2v-7.5l-2.1-2 .6-3C14.8 12 16.8 13 19 13v-2c-1.9 0-3.5-1-4.3-2.4l-1-1.6c-.4-.6-1-1-1.7-1-.3 0-.5.1-.8.1L6 8.3V13h2V9.6l1.8-.7"/></svg>';
const CAR_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" width="18" height="18"><path fill="currentColor" d="M18.92 6.01C18.72 5.42 18.16 5 17.5 5h-11c-.66 0-1.21.42-1.42 1.01L3 12v8c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1h12v1c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-8l-2.08-5.99zM6.85 7h10.29l1.04 3H5.81l1.04-3zM19 17H5v-5h14v5zM7.5 13a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm9 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z"/></svg>';
const BUS_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M4 16c0 .88.39 1.67 1 2.22V20a1 1 0 0 0 1 1h1a1 1 0 0 0 1-1v-1h8v1a1 1 0 0 0 1 1h1a1 1 0 0 0 1-1v-1.78c.61-.55 1-1.34 1-2.22V6c0-3.5-3.58-4-8-4S4 2.5 4 6v10Zm3.5 1a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Zm9 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3ZM18 11H6V6h12v5Z"/></svg>';
const STAR = (on) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="${on ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9L12 3Z"/></svg>`;

const live = {
  stops: null, stopsFailed: false, query: '', results: [], nearby: [], locStatus: 'idle',
  board: null, boardTimer: null,
  onChange: () => {}, // app.js re-renders the ticket tab preview etc.
};
export const liveState = live;

// ------------------------------------------------------------------ stops

export async function loadStops() {
  if (live.stops) return live.stops;
  try {
    live.stops = await apiJson('/api/live/stops');
    live.stopsFailed = false;
  } catch (err) {
    live.stopsFailed = true;
    log('W', 'stops', err.message);
  }
  return live.stops || [];
}
const normalize = (v) => String(v).normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const favIds = () => store.get('favourites', []);
const favourites = () => (live.stops || []).filter((s) => favIds().includes(s.id)).sort((a, b) => favIds().indexOf(a.id) - favIds().indexOf(b.id));
function toggleFavourite(id) {
  const ids = favIds();
  store.set('favourites', ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
}

// ------------------------------------------------------------------ departures tab

let root = null;
export function renderDepartures(el) {
  root = el;
  if (live.board) return renderBoard();
  el.innerHTML = `
    <header class="screen-head"><h1>${t('departures_title')}</h1><button class="text-btn" data-share-code>${t('share_enter_button')}</button></header>
    <div id="follow-slot-dep"></div>
    <div id="journey-bar-dep">${journeyBarHtml()}</div>
    <div class="search"><input type="search" id="stop-q" placeholder="${esc(t('search_stop'))}" value="${esc(live.query)}" autocomplete="off" aria-label="${esc(t('search_stop'))}"></div>
    <div id="dep-results"></div>`;
  const q = $('#stop-q', el);
  q.oninput = () => { live.query = q.value; renderResults(); };
  $('[data-share-code]', el).onclick = enterShareCode;
  bindJourneyBar($('#journey-bar-dep', el));
  renderFollowSlot($('#follow-slot-dep', el));
  loadStops().then(renderResults);
}

function stopRow(stop, meters) {
  const fav = favIds().includes(stop.id);
  const platforms = stop.platforms.map((p) => p.number).filter(Boolean).join(', ');
  const sub = [meters != null ? t('distance_away', meters < 1000 ? `${meters} m` : `${(meters / 1000).toFixed(1)} km`) : '', platforms].filter(Boolean).join(', ');
  return `<li class="row stop-row"><button class="row-main" data-open="${stop.id}"><span class="row-title">${esc(stop.name)}</span>${sub ? `<span class="row-sub">${esc(sub)}</span>` : ''}</button>
    <button class="icon-btn star ${fav ? 'on' : ''}" data-fav="${stop.id}" aria-pressed="${fav}" aria-label="★">${STAR(fav)}</button></li>`;
}

function renderResults() {
  const box = root && $('#dep-results', root);
  if (!box) return;
  let htmlOut = '';
  if (live.stopsFailed) htmlOut += `<div class="notice error">${t('stops_failed')} <button class="text-btn" data-retry>${t('retry')}</button></div>`;
  const key = normalize(live.query);
  if (key) {
    const hits = (live.stops || []).filter((s) => s.key.includes(key))
      .sort((a, b) => (!a.key.startsWith(key)) - (!b.key.startsWith(key)) || a.name.localeCompare(b.name)).slice(0, 40);
    htmlOut += hits.length ? `<ul class="list">${hits.map((s) => stopRow(s)).join('')}</ul>`
      : `<div class="empty"><h3>${t('no_match_title')}</h3><p>${t('no_match_body')}</p></div>`;
  } else {
    const favs = favourites();
    htmlOut += `<h2 class="section-label">${t('favourites')}</h2>` +
      (favs.length ? `<ul class="list">${favs.map((s) => stopRow(s)).join('')}</ul>` : `<p class="hint">${t('favourites_empty')}</p>`);
    htmlOut += `<h2 class="section-label">${t('nearby')}${live.locStatus === 'ready' ? ` <button class="text-btn" data-nearby-refresh>${t('refresh')}</button>` : ''}</h2>`;
    if (live.locStatus === 'ready') htmlOut += `<ul class="list">${live.nearby.map(([s, m]) => stopRow(s, m)).join('')}</ul>`;
    else if (live.locStatus === 'locating') htmlOut += `<p class="hint"><span class="spinner"></span> ${t('locating')}</p>`;
    else {
      if (live.locStatus === 'denied') htmlOut += `<div class="notice">${t('location_denied')}</div>`;
      if (live.locStatus === 'unavailable') htmlOut += `<div class="notice">${t('location_unavailable')}</div>`;
      htmlOut += `<button class="btn outline wide" data-nearby>${t('find_nearby')}</button>`;
    }
  }
  box.innerHTML = htmlOut;
  box.onclick = (e) => {
    const open = e.target.closest('[data-open]');
    const fav = e.target.closest('[data-fav]');
    if (fav) { toggleFavourite(Number(fav.dataset.fav)); renderResults(); live.onChange(); return; }
    if (open) openStop((live.stops || []).find((s) => s.id === Number(open.dataset.open)));
    if (e.target.closest('[data-nearby]')) findNearby(false);
    if (e.target.closest('[data-nearby-refresh]')) findNearby(true);
    if (e.target.closest('[data-retry]')) { live.stops = null; loadStops().then(renderResults); }
  };
}

/** fresh: the Refresh button wants a new fix, not a cached one from minutes ago. */
function findNearby(fresh) {
  if (!('geolocation' in navigator)) { live.locStatus = 'unavailable'; return renderResults(); }
  live.locStatus = 'locating';
  renderResults();
  navigator.geolocation.getCurrentPosition(async (pos) => {
    const stops = await loadStops();
    const { latitude, longitude } = pos.coords;
    live.nearby = stops.map((s) => [s, distanceMeters(latitude, longitude, s.lat, s.lon)]).sort((a, b) => a[1] - b[1]).slice(0, 8);
    live.locStatus = 'ready';
    renderResults();
  }, (err) => {
    live.locStatus = err.code === 1 ? 'denied' : 'unavailable';
    renderResults();
  }, { enableHighAccuracy: fresh, maximumAge: fresh ? 15000 : 600000, timeout: 15000 });
}

// ------------------------------------------------------------------ board

export function openStop(stop, highlight = null) {
  if (!stop) return;
  live.board = { stop, departures: [], loading: true, error: false, updatedAt: 0, highlight };
  if (root) renderBoard();
  refreshBoard();
}

export async function openStopByName(name, highlight) {
  const stop = await apiJson('/api/live/match?name=' + encodeURIComponent(name)).catch(() => null);
  if (stop) return openStop(stop, highlight);
  live.query = readableStop(name).split(', ').pop();
  live.board = null;
  if (root) renderDepartures(root);
}

function closeBoard() {
  clearTimeout(live.boardTimer);
  live.board = null;
  renderDepartures(root);
}

async function refreshBoard() {
  clearTimeout(live.boardTimer);
  const board = live.board;
  if (!board) return;
  const r = await api('/api/live/departures', { platformIds: board.stop.platforms.map((p) => p.id), stopId: board.stop.id });
  if (live.board !== board) return;
  Object.assign(board, r.ok ? { departures: r.json, error: false, updatedAt: hubNow() } : { error: true }, { loading: false });
  renderBoard();
  if (!document.hidden) live.boardTimer = setTimeout(refreshBoard, BOARD_REFRESH_MS);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && live.board) refreshBoard(); });

function renderBoard() {
  const b = live.board;
  if (!root || !b) return;
  const fav = favIds().includes(b.stop.id);
  const now = hubNow();
  const rows = b.departures.map((d, i) => {
    const secs = Math.round((d.departsAtMs - now) / 1000);
    const hl = b.highlight && d.line === b.highlight.line && clock(d.departsAtMs - (d.delaySeconds || 0) * 1000) === b.highlight.time;
    return `<li><button class="departure ${d.isCancelled ? 'cancelled' : ''} ${hl ? 'highlight' : ''}" data-dep="${i}">
      ${kindIcon(lineKind(d.line, d.group, d.vehicle), 22)}${kindPlate(d.line, lineKind(d.line, d.group, d.vehicle))}
      <span class="dep-main"><span class="dep-dest">${esc(d.destination)}</span>
        <span class="dep-sub">${d.platformNumber ? esc(t('platform', d.platformNumber)) : ''} ${d.isCancelled ? `<span class="delay very">${t('cancelled')}</span>` : d.fromTimetable ? `<span class="hint small">${esc(d.operator || t('other_carrier'))}</span>` : delayChip(d.delaySeconds)}</span></span>
      <span class="dep-time"><strong>${esc(countdown(secs))}</strong><span>${clock(d.departsAtMs)}${d.isRealtime ? ` <i class="live-dot" title="${esc(t('live'))}"></i>` : d.fromTimetable ? ` · ${esc(t('timetable'))}` : ''}</span></span>
    </button></li>`;
  }).join('');
  root.innerHTML = `
    <header class="screen-head board-head"><button class="icon-btn" data-back aria-label="${esc(t('back'))}">‹</button><h1>${esc(b.stop.name)}</h1>
      <button class="icon-btn star ${fav ? 'on' : ''}" data-fav aria-pressed="${fav}" aria-label="★">${STAR(fav)}</button></header>
    <div id="follow-slot-board"></div>
    ${b.loading ? loadingHtml() : b.error && !b.departures.length
      ? `<div class="notice error">${t('board_failed')} <button class="text-btn" data-refresh>${t('retry')}</button></div>`
      : b.departures.length ? `<ul class="board">${rows}</ul>` : `<div class="empty"><p>${t('board_empty')}</p></div>`}
    ${b.updatedAt ? `<p class="hint small">${t('updated', clock(b.updatedAt))}</p>` : ''}
    ${config.hub ? `<button class="btn outline wide" data-report-stop>${t('submit_report_stop')}</button>` : ''}`;
  renderFollowSlot($('#follow-slot-board', root));
  root.onclick = (e) => {
    if (e.target.closest('[data-back]')) return closeBoard();
    if (e.target.closest('[data-fav]')) { toggleFavourite(b.stop.id); live.onChange(); return renderBoard(); }
    if (e.target.closest('[data-refresh]')) return refreshBoard();
    if (e.target.closest('[data-report-stop]')) return openSubmit('problem', { stopName: b.stop.name });
    const dep = e.target.closest('[data-dep]');
    if (dep) {
      const d = b.departures[Number(dep.dataset.dep)];
      openTrip({ line: d.line, lineId: d.lineId, routeNumber: d.routeNumber, tripNumber: d.tripNumber, destination: d.destination,
        scheduleUrl: d.scheduleUrl || '', serviceDate: d.serviceDate || '', fromStopId: b.stop.id, plannedSecondOfDay: d.plannedSecondOfDay },
        { boardingPlatformIds: b.stop.platforms.map((p) => p.id) });
    }
  };
}

// Countdowns move between refreshes.
setInterval(() => { if (live.board && !document.hidden && root?.isConnected && !$('#sheet')) renderBoard(); }, 20000);

/** Next three buses from each of the first three favourite stops, for the home tab. */
export async function renderPreview(el) {
  await loadStops();
  const stops = favourites().slice(0, 3);
  if (!stops.length) { el.innerHTML = `<h2 class="section-label">${t('favourites')}</h2><p class="hint pad">${t('ticket_next_hint')}</p>`; return; }
  const boards = await Promise.all(stops.map((stop) => api('/api/live/departures', { platformIds: stop.platforms.map((p) => p.id), stopId: stop.id })));
  // D1: the first favourite's next buses as cards (the first in the next-bus colour), the others as small boards.
  const first = boards[0].ok ? boards[0].json.filter((d) => !d.isCancelled).slice(0, 4) : [];
  const cards = `<div class="section-label"><span>${esc(stops[0].name)}</span><button class="text-btn" data-preview-stop="${stops[0].id}">${t('all_departures')}</button></div>
    <div class="next-cards">${first.map((d, i) => `<button class="next-card ${i === 0 ? 'first' : ''}" data-preview-stop="${stops[0].id}">${plate(d.line)}
      <span class="next-dest">${esc(d.destination)}</span>
      <strong class="next-time">${d.fromTimetable ? clock(d.departsAtMs) : esc(countdown((d.departsAtMs - hubNow()) / 1000))}</strong>
      <span class="next-sub">${d.fromTimetable ? esc(d.operator || t('timetable')) : delayChip(d.delaySeconds)}</span></button>`).join('') || `<p class="hint pad">${t('board_empty')}</p>`}</div>`;
  el.innerHTML = cards + (stops.length > 1 ? `<h2 class="section-label">${t('favourites')}</h2>` : '') + stops.slice(1).map((stop, n) => {
    const i = n + 1;
    const deps = boards[i].ok ? boards[i].json.slice(0, 3) : [];
    return `<button class="preview-board" data-preview-stop="${stop.id}"><span class="preview-name">${esc(stop.name)}</span>
      <ul class="board compact">${deps.map((d) => `<li><div class="departure">${kindIcon(lineKind(d.line, d.group, d.vehicle), 22)}${kindPlate(d.line, lineKind(d.line, d.group, d.vehicle))}<span class="dep-main"><span class="dep-dest">${esc(d.destination)}</span><span class="dep-sub">${d.fromTimetable ? `<span class="hint small">${esc(d.operator || t('timetable'))}</span>` : delayChip(d.delaySeconds)}</span></span>
      <span class="dep-time"><strong>${esc(countdown((d.departsAtMs - hubNow()) / 1000))}</strong><span>${clock(d.departsAtMs)}</span></span></div></li>`).join('') || `<li class="hint small">${t('board_empty')}</li>`}</ul></button>`;
  }).join('');
}

/** A favourite stop tapped on the home tab. */
export async function openStopById(id) {
  await loadStops();
  openStop((live.stops || []).find((s) => s.id === Number(id)));
}

/** The bus being followed, with the user's stops: after tapping its notification. */
export function openFollowed() {
  if (follow) openTrip(follow.ref, { boardingPlatformIds: follow.boardingPlatformIds, alightOrder: follow.alightOrder });
  return !!follow;
}

// ------------------------------------------------------------------ trip sheet

/** EM-0110: a followed city bus left the rider's stop with them on it: kept 3 hours, one per trip (key). */
function addCityRide(town, boardedMs, key) {
  const now = hubNow();
  const kept = (store.get('cityRides', []) || []).filter((r) => now - r[1] < 3 * 3600000 && r[2] !== key);
  store.set('cityRides', [...kept, [town, boardedMs, key]]);
}
/** The city buses ridden in the last 3 hours, for the planner's prices (heldTicket in fares.js). */
export const cityRides = () => (store.get('cityRides', []) || []).filter((r) => hubNow() - r[1] < 3 * 3600000).map(([town, boardedMs]) => ({ town, boardedMs }));

// EM-0095: getting on and off, told apart by an icon as well as the colour.
const ON_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 7 9.6 8.4l2.6 2.6H2v2h10.2l-2.6 2.6L11 17l5-5-5-5zm9 12h-8v2h8c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2h-8v2h8v14z"/></svg>';
const OFF_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m17 7-1.4 1.4 2.6 2.6H8v2h10.2l-2.6 2.6L17 17l5-5-5-5zM4 5h8V3H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h8v-2H4V5z"/></svg>';

let sheetTrip = null; // { ref, boardingPlatformIds, alightOrder, detail, loading, error }

export function openTrip(ref, { boardingPlatformIds = [], alightOrder = null, journey = null } = {}) {
  sheetTrip = { ref, boardingPlatformIds, alightOrder, detail: null, loading: true, error: false, journey, legs: {} };
  const body = openSheet(ref.line + ' → ' + (ref.destination || ''), () => { sheetTrip = null; });
  renderTripSheet(body);
  loadTrip(ref).then((detail) => {
    if (!sheetTrip || sheetTrip.ref !== ref) return;
    Object.assign(sheetTrip, { detail, loading: false });
    if (detail.boardingOrder) sheetTrip.boardingPlatformIds = [detail.boardingOrder];
    if (detail.alightOrder && !detail.fromTimetable) sheetTrip.alightOrder = detail.alightOrder;
    renderTripSheet();
  }).catch(() => { if (sheetTrip) Object.assign(sheetTrip, { loading: false, error: true }); renderTripSheet(); });
}

/** A bus from a planner result: live for SAD Zvolen city buses, else from the timetable. */
export function openScheduledTrip(segment) {
  if (!segment.routeUrl) return;
  const { ref, boardingPlatformIds, alightOrder } = plannerLeg(segment);
  openTrip(ref, { boardingPlatformIds, alightOrder });
}

// Keep an open trip sheet fresh: riders' reports and the bus's position change all the time.
setInterval(() => {
  const s = sheetTrip;
  if (!s || s.loading || s.error || document.hidden || sameRef(follow?.ref, s.ref)) return;
  loadTrip(s.ref).then((detail) => {
    if (sheetTrip !== s) return;
    s.detail = detail;
    renderTripSheet();
  }).catch(() => {});
}, 15000);

/**
 * Trip with the best known position: a rider's phone on the bus, the bus's own GPS
 * (placed by the server), riders' taps, sadzv's delay, the timetable.
 */
async function loadTrip(ref, { withCoordinates = false } = {}) {
  const detail = await apiJson('/api/live/trip', { ...ref, withCoordinates });
  detail.communityKey = communityKey(detail, ref);
  // Riders' reports are read whatever this browser shares: reading sends nothing about the user.
  if (!config.hub || !detail.communityKey) return detail;
  const res = await apiJson('/api/hub/delay?trip=' + encodeURIComponent(detail.communityKey)).catch(() => null);
  const pooled = res?.delay;
  detail.history = res?.history || null;
  detail.crowd = res?.crowd || null;
  // EM-0107: nobody knows where the bus is, so the times stay the timetable's. How late it usually is goes along as a
  // hint only ("Usually ~4 min late"); 2.17.2 shifted every stop by it, which read as a real delay.
  if (!pooled) return detail;
  detail.community = pooled;
  if (pooled.source === 'gps' && hubNow() - pooled.updatedAt < 3 * 60000) {
    Object.assign(detail, { delaySeconds: pooled.delaySeconds, positionSource: 'riderGps' });
  } else if (detail.positionSource !== 'busGps') {
    Object.assign(detail, { delaySeconds: pooled.delaySeconds, positionSource: 'riders' });
  }
  return detail;
}
/** "Usually ~3 min late (late 7 of the last 10 workdays)", or '' without history. */
function historyText(d) {
  const h = d?.history;
  if (!h || (d.positionSource !== 'timetable' && d.positionSource !== 'history')) return '';
  const m = Math.round(usualNow(h, d.stops || []) / 60);
  const usually = m >= 1 ? t('history_late', m) : m <= -1 ? t('history_early', -m) : t('history_on_time');
  return `${usually} ${t('history_runs', h.lateRuns, h.runs, t('history_' + h.dayType))}`;
}
const historyHint = (d) => (historyText(d) ? `<span class="hint small">${esc(historyText(d))}</span>` : '');

const isLive = (d) => d?.positionSource === 'busGps' || d?.positionSource === 'riderGps';

const sameRef = (a, b) => a && b && JSON.stringify(a) === JSON.stringify(b);

const MAP_SVG = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="m15 5.1-6-2.1-6 2.3v15.6l6-2.3 6 2.1 6-2.3V2.8l-6 2.3Zm-1 13.5-4-1.4V5.4l4 1.4v11.8Z"/></svg>';
const CLOSE_SVG = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z"/></svg>';
const SHARE_SVG = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M18 16.1c-.8 0-1.4.3-2 .8l-7.1-4.2c.1-.2.1-.5.1-.7s0-.5-.1-.7l7-4.1c.5.5 1.2.8 2.1.8 1.7 0 3-1.3 3-3s-1.3-3-3-3-3 1.3-3 3c0 .2 0 .5.1.7l-7 4.1c-.5-.5-1.2-.8-2.1-.8-1.7 0-3 1.3-3 3s1.3 3 3 3c.8 0 1.6-.3 2.1-.8l7.1 4.2c-.1.2-.1.4-.1.6 0 1.6 1.3 2.9 2.9 2.9s2.9-1.3 2.9-2.9-1.3-2.9-2.9-2.9Z"/></svg>';

/** "13:50" on a bus's service day as epoch ms (null when either is missing). */
function legMs(ref, hm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hm || ''), d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ref?.serviceDate || '');
  return m && d ? localToEpoch(+d[1], +d[2], +d[3], +m[1], +m[2]) : null;
}
/** One bus of the share payload; EM-0133: the first also carries the rest of the journey ("next"). */
const sharedLeg = (l, withNext) => ({
  ref: l.ref, board: l.boardingPlatformIds || [], alight: l.alightOrder ?? null,
  from: l.fromStop || null, to: l.toStop || null, leaves: legMs(l.ref, l.leaves), arrives: legMs(l.ref, l.arrives),
  ...(withNext && l.nextLegs?.length ? { next: l.nextLegs.map((x) => sharedLeg(x, false)) } : {}),
});
/** The bus (and the rest of its journey) as the share payload, the same as the Android app's: nothing about the sharer. */
const sharePayload = (trip) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(sharedLeg(trip, true)))))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** A shared link's payload back as a journey to show and follow (EM-0133); null without later buses. */
export function sharedJourney(p) {
  const leg = (x) => ({ ref: x.ref, boardingPlatformIds: x.board || [], alightOrder: x.alight ?? null, fromStop: x.from || '', toStop: x.to || null,
    leaves: x.leaves ? clock(x.leaves) : '', arrives: x.arrives ? clock(x.arrives) : null });
  return p?.next?.length ? { ...leg(p), nextLegs: p.next.filter((x) => x?.ref?.line).map(leg) } : null;
}

/**
 * One side of a share over a WebSocket to emhub: status news and the other side's positions as they happen.
 * Reconnects (2 s … 30 s) until closed.
 */
function shareSocket(side, id, token, onMessage) {
  let ws = null, closed = false, wait = 2000;
  const open = () => {
    ws = new WebSocket(`${config.hubWs}/api/v1/shares/live?side=${side}&id=${encodeURIComponent(id)}&token=${encodeURIComponent(token)}`);
    ws.onopen = () => { wait = 2000; };
    ws.onmessage = (e) => { try { onMessage(JSON.parse(e.data)); } catch { /* not ours */ } };
    ws.onclose = () => { if (!closed) { setTimeout(open, wait); wait = Math.min(wait * 2, 30000); } };
  };
  open();
  return {
    send: (obj) => { if (ws?.readyState === 1) ws.send(JSON.stringify(obj)); },
    close: () => { closed = true; ws?.close(); },
  };
}
const outSockets = {}; // share id -> socket, while following

/** Who enters a share code: the name from the signed-in account (app.js sets it), editable. */
export const shareName = { get: () => '' };

/** Share a bus: a link anyone can open, or a one-time code; whoever enters it sends their name and the sharer accepts or declines. */
function shareTrip(trip, destination) {
  const body = openPage(t('share_trip'));
  let made = null, timer = null;
  const stop = () => clearInterval(timer);
  const render = (state) => {
    if (!made) {
      body.innerHTML = `<p class="hint">${t('share_how')}</p><button class="btn wide" data-link>${t('share_link')}</button>
        <button class="btn outline wide" data-code ${config.hub ? '' : 'disabled'}>${t('share_code')}</button><p class="error-text" hidden></p>`;
      return;
    }
    const st = state?.status || 'waiting';
    body.innerHTML = st === 'asked'
      ? `<h3>${esc(t('share_asked', state.name))}</h3><p class="hint small">${t('share_asked_hint')}</p>
         <button class="btn wide" data-answer="accept">${t('share_accept')}</button><button class="btn outline wide" data-answer="decline">${t('share_decline')}</button>`
      : st === 'accepted' ? `<p>${esc(t('share_accepted', state.name))}</p>`
      : st === 'declined' ? `<p>${t('share_declined_self')}</p>`
      : st === 'expired' ? `<p>${t('share_expired')}</p>`
      : `<p class="hint">${t('share_code_tell')}</p><p class="share-code">${esc(made.code.slice(0, 3) + ' ' + made.code.slice(3))}</p><p class="hint small">${t('share_code_valid')}</p>`;
  };
  render();
  body.onclick = async (e) => {
    if (e.target.closest('[data-link]')) {
      const text = t('share_trip_text', trip.ref.line, destination, 'https://app.par.karafa.net/f?t=' + sharePayload(trip));
      if (navigator.share) return navigator.share({ text }).catch(() => {});
      await navigator.clipboard?.writeText(text).catch(() => {});
      return toast(t('share_copied'));
    }
    if (e.target.closest('[data-code]')) {
      const r = await api('/api/hub/shares', { trip: sharePayload(trip), label: `${trip.ref.line} → ${destination}` });
      if (!r.ok) { const err = $('.error-text', body); err.textContent = t('share_code_failed'); err.hidden = false; return; }
      made = r.json;
      render();
      const sock = shareSocket('owner', made.id, made.token, (m) => {
        if (m.type !== 'status' || m.status === 'waiting') return;
        if (!body.querySelector('[data-answer]') || m.status !== 'asked') render(m);
      });
      // Closed without an answer: the code is taken back.
      timer = setInterval(() => {
        if (document.body.contains(body)) return;
        stop(); sock.close();
        if (made && !body.dataset.answered) api(`/api/hub/shares/${made.id}/cancel`, { token: made.token });
      }, 1000);
    }
    const a = e.target.closest('[data-answer]');
    if (a && made) {
      await api(`/api/hub/shares/${made.id}/${a.dataset.answer}`, { token: made.token });
      body.dataset.answered = '1';
      if (a.dataset.answer === 'accept') store.set('sharesOut', [...store.get('sharesOut', []), { id: made.id, token: made.token, name: $('h3', body)?.textContent || '' }]);
      stop();
      render({ status: a.dataset.answer === 'accept' ? 'accepted' : 'declined', name: $('h3', body)?.textContent || '' });
      if (a.dataset.answer === 'decline') made = null;
    }
  };
}

/** A code someone told you: sent with your name; their bus opens once they accept. */
function enterShareCode() {
  const body = openPage(t('share_enter_title'));
  body.innerHTML = `<label class="field"><span>${t('share_enter_code')}</span><input id="share-code" inputmode="numeric" maxlength="6" autocomplete="one-time-code"></label>
    <label class="field"><span>${t('share_your_name')}</span><input id="share-name" maxlength="80" value="${esc(shareName.get())}"></label>
    <p class="hint small">${t('share_enter_hint')}</p><button class="btn wide" id="share-send">${t('share_send')}</button><p class="error-text" hidden></p>`;
  $('#share-send', body).onclick = async () => {
    const code = $('#share-code', body).value.replace(/\D/g, ''), name = $('#share-name', body).value.trim();
    const err = $('.error-text', body);
    if (code.length !== 6 || !name) { err.textContent = t('share_code_wrong'); err.hidden = false; return; }
    const r = await api('/api/hub/shares/claim', { code, name });
    if (!r.ok) { err.textContent = t('share_code_wrong'); err.hidden = false; return; }
    const claim = r.json;
    body.innerHTML = `<p>${esc(t('share_waiting', claim.label))}</p>${loadingHtml()}`;
    const sock = shareSocket('claim', claim.claimId, claim.token, (s) => {
      if (s.type !== 'status' || s.status === 'asked') return;
      sock.close();
      if (s.status !== 'accepted') { body.innerHTML = `<p>${t('share_declined')}</p>`; return; }
      try {
        const p = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s.trip.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
        closeOverlay('page');
        store.set('sharesIn', [...store.get('sharesIn', []), { claimId: claim.claimId, token: claim.token, label: claim.label, line: p.ref.line, trip: p.ref.tripNumber }]);
        openTrip(p.ref, { boardingPlatformIds: p.board || [], alightOrder: p.alight ?? null });
      } catch { body.innerHTML = `<p>${t('share_bad_link')}</p>`; }
    });
  };
}

/**
 * Where the bus is, on OpenStreetMap: the map's tiles around the route, its stops joined in order (passed ones dim), and
 * the bus between the two stops it's between by its expected times. A plain picture (no map library): drag to move.
 */
async function openBusMap(ref, detail, alightOrder) {
  const body = openPage(`${ref.line} → ${detail.destination || ref.destination}`);
  body.innerHTML = loadingHtml();
  const full = detail.stops.every((x) => x.lat != null) ? detail : await loadTrip(ref, { withCoordinates: true }).catch(() => null);
  const stops = (full?.stops || []).filter((x) => x.lat != null);
  if (stops.length < 2) { body.innerHTML = `<div class="empty"><p>${t('map_unavailable')}</p></div>`; return; }
  const incoming = store.get('sharesIn', []).findLast?.((x) => x.line === ref.line && x.trip === ref.tripNumber);
  body.innerHTML = (incoming ? `<label class="row"><span class="row-title">${t('share_back')}</span><input type="checkbox" id="share-back"></label>` : '') +
    '<div class="busmap"><div class="busmap-tiles"></div><svg class="busmap-route"></svg><p class="busmap-credit">© OpenStreetMap</p></div>';
  const box = $('.busmap', body), tiles = $('.busmap-tiles', box), svg = $('.busmap-route', box);
  const W = box.clientWidth, H = box.clientHeight;
  const px = (lat, lon, z) => {
    const n = 256 * 2 ** z, r = (lat * Math.PI) / 180;
    return [((lon + 180) / 360) * n, ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n];
  };
  // EM-0064: the roads between the stops, as drawn or snapped in emHUB (a hop without one stays straight).
  const roads = await apiJson('/api/live/path?stops=' + encodeURIComponent(stops.map((x) => `${x.lat.toFixed(6)},${x.lon.toFixed(6)}`).join(';')))
    .catch(() => []);
  const lats = stops.map((x) => x.lat), lons = stops.map((x) => x.lon);
  let z = 17;
  while (z > 8) {
    const [x1, y1] = px(Math.max(...lats), Math.min(...lons), z), [x2, y2] = px(Math.min(...lats), Math.max(...lons), z);
    if (x2 - x1 < W * 0.85 && y2 - y1 < H * 0.85) break;
    z--;
  }
  const [cx, cy] = px((Math.max(...lats) + Math.min(...lats)) / 2, (Math.max(...lons) + Math.min(...lons)) / 2, z);
  let ox = cx - W / 2, oy = cy - H / 2; // the map's top-left corner, in world pixels
  const draw = () => {
    const tx0 = Math.floor(ox / 256), ty0 = Math.floor(oy / 256), tx1 = Math.floor((ox + W) / 256), ty1 = Math.floor((oy + H) / 256);
    let html = '';
    for (let x = tx0; x <= tx1; x++) for (let y = ty0; y <= ty1; y++) {
      // referrerpolicy: OpenStreetMap's tile servers refuse requests without a Referer (the page's policy sends none).
      html += `<img src="https://tile.openstreetmap.org/${z}/${x}/${y}.png" referrerpolicy="strict-origin-when-cross-origin" style="left:${x * 256 - ox}px;top:${y * 256 - oy}px" alt="">`;
    }
    tiles.innerHTML = html;
    const p = tripProgress(full, { boardingPlatformIds: [], alightOrder });
    const at = stops.map((x) => px(x.lat, x.lon, z)).map(([x, y]) => [x - ox, y - oy]);
    const pos = Math.min(p.position, stops.length - 1), i = Math.floor(pos), f = pos - i, j = Math.min(i + 1, stops.length - 1);
    const road = (k) => (roads[k] || []).map(([lat, lon]) => px(lat, lon, z)).map(([x, y]) => [x - ox, y - oy]);
    const bus = along([at[i], ...(j > i ? road(i) : []), at[j]], f);
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = `<polyline points="${at.flatMap((q, k) => [q, ...road(k)]).map((q) => q.join(',')).join(' ')}" />
      ${at.map((q, k) => `<circle class="${k <= pos ? 'passed' : ''} ${stops[k].order === alightOrder ? 'alight' : ''}" cx="${q[0]}" cy="${q[1]}" r="${stops[k].order === alightOrder ? 8 : 5}"><title>${esc(stops[k].name)}</title></circle>`).join('')}
      <g class="bus" transform="translate(${bus[0]},${bus[1]})"><circle r="14"/><text y="5">${esc(ref.line)}</text></g>
      ${people().map(([name, q]) => { const [x, y] = px(q.lat, q.lon, z); return `<g class="person" transform="translate(${x - ox},${y - oy})"><circle r="9"/><text y="-14">${esc(name)}</text></g>`; }).join('')}`;
  };
  // People sharing by a code: the sharer (here as the receiver), or those this phone shares its followed bus with.
  const people = () => {
    const fresh = (q) => q && hubNow() - q.at * 1000 < 5 * 60000;
    const list = [];
    if (incoming && fresh(sharePositions[incoming.claimId])) list.push([incoming.label.split(' · ')[0], sharePositions[incoming.claimId]]);
    if (sameRef(follow?.ref, ref)) for (const sh of store.get('sharesOut', [])) if (fresh(sharePositions[sh.id])) list.push([sh.name, sharePositions[sh.id]]);
    return list;
  };
  // The sharer's position live over a WebSocket while the map is open; ours back only with the switch on.
  const sock = incoming && shareSocket('claim', incoming.claimId, incoming.token, (m) => {
    if (m.type === 'position') { sharePositions[incoming.claimId] = m.position; draw(); }
  });
  const pollShare = () => {
    if (!sock) return;
    if (!document.body.contains(box)) return sock.close();
    if ($('#share-back', body)?.checked) {
      navigator.geolocation?.getCurrentPosition((pos) => sock.send({ type: 'position', lat: pos.coords.latitude, lon: pos.coords.longitude,
        accuracy: Math.round(pos.coords.accuracy || 0) }), () => {}, { maximumAge: 20000 });
    }
    setTimeout(pollShare, 20000);
  };
  draw();
  pollShare();
  // Drag to look around; the bus moves on by the clock.
  let drag = null;
  box.onpointerdown = (e) => { drag = [e.clientX, e.clientY]; box.setPointerCapture(e.pointerId); };
  box.onpointermove = (e) => { if (!drag) return; ox -= e.clientX - drag[0]; oy -= e.clientY - drag[1]; drag = [e.clientX, e.clientY]; draw(); };
  box.onpointerup = () => { drag = null; };
  const timer = setInterval(() => (document.body.contains(box) ? draw() : clearInterval(timer)), 15000);
}

/** The point a fraction f of the way along a path of [x, y], by length. */
function along(path, f) {
  const lengths = path.slice(1).map((q, k) => Math.hypot(q[0] - path[k][0], q[1] - path[k][1]));
  let left = lengths.reduce((a, b) => a + b, 0) * f;
  for (let k = 0; k < lengths.length; k++) {
    if (left <= lengths[k] && lengths[k] > 0) {
      const t2 = left / lengths[k];
      return [path[k][0] + (path[k + 1][0] - path[k][0]) * t2, path[k][1] + (path[k + 1][1] - path[k][1]) * t2];
    }
    left -= lengths[k];
  }
  return path[path.length - 1];
}

function renderTripSheet(body = $('#sheet .sheet-body')) {
  if (!body || !sheetTrip) return;
  const s = sheetTrip;
  const following = sameRef(follow?.ref, s.ref);
  const waiting = !following && others.some((o) => sameRef(o.ref, s.ref)); // 2.18.0: followed after the live one
  const detail = following && follow.detail ? withPassedTimes(effectiveDetail(follow)) : s.detail;
  const alight = following ? follow.alightOrder : s.alightOrder;
  const status = s.ref.scheduleUrl
    ? (detail?.community && detail.positionSource !== 'timetable' ? `${delayChip(detail.delaySeconds)} <span class="hint small">${esc(ridersText(detail.community.reporters))}</span>` : `<span class="hint small">${t('schedule_only')}</span>`)
    : delayChip(detail?.delaySeconds);
  const statusLine = historyText(detail) ? `${status} ${historyHint(detail)}` : status;
  // EM-0133: the whole journey, followed or opened from a shared link (also before it starts).
  const journey = following && follow.nextLegs?.length ? follow : !following && s.journey?.nextLegs?.length ? s.journey : null;
  let timeline = '';
  if (s.loading) timeline = loadingHtml();
  else if (s.error || !detail?.stops?.length) timeline = `<div class="empty"><p>${t('trip_unavailable')}</p></div>`;
  else {
    const p = tripProgress(detail, { boardingPlatformIds: s.boardingPlatformIds, alightOrder: alight });
    // EM-0057: where you get on is marked too (the timetable says it, or the platform the board was opened at).
    const board = detail.boardingOrder ?? detail.stops.find((x) => (s.boardingPlatformIds || []).includes(x.platformId))?.order;
    timeline = `<ol class="timeline">${detail.stops.map((stop, i) => {
      const passed = i < p.nextIndex, next = i === p.nextIndex, isAlight = stop.order === alight, isBoard = !isAlight && stop.order === board;
      const exp = p.expected[i];
      const shift = (stop.actualMs != null || detail.delaySeconds != null) && clock(exp) !== clock(stop.scheduledMs);
      return `<li class="${passed ? 'passed' : ''} ${next ? 'next' : ''} ${i === p.atStopIndex ? 'at' : ''} ${isAlight ? 'alight' : ''} ${isBoard ? 'boarding' : ''}">
        <button ${!passed ? `data-alight="${stop.order}"` : 'disabled'}>
          <span class="dot"></span><span class="stop-name">${esc(stop.name)}${isAlight ? `<small class="mark">${OFF_ICON}${t('your_stop')}</small>` : ''}${isBoard ? `<small class="mark">${ON_ICON}${t('your_board')}</small>` : ''}${stop.goesOnAs ? `<small>${esc(t('goes_on_as', stop.goesOnAs))}</small>` : ''}${stop.platform ? `<small class="stop-pf">${esc(t('platform', stop.platform))}</small>` : ''}</span>
          <span class="stop-time">${shift ? `<s>${clock(stop.scheduledMs)}</s>${clock(exp)}` : clock(stop.scheduledMs)}</span></button></li>`;
    }).join('')}</ol>`;
  }
  body.innerHTML = `
    <div class="trip-head">${kindPlate(s.ref.line, lineKind(s.ref.line), 'big')}<div class="trip-title"><h3>${esc(detail?.destination || s.ref.destination)}</h3><div>${statusLine}</div></div>
      ${detail?.stops?.length ? `<button class="icon-btn" data-map aria-label="${esc(t('map_open'))}">${MAP_SVG}</button>` : ''}
      <button class="icon-btn" data-share aria-label="${esc(t('share_trip'))}">${SHARE_SVG}</button></div>
    ${waiting ? `<p class="hint">${t('follow_waiting_turn')}</p><button class="btn outline wide" data-unfollow-other>${t('unfollow')}</button>`
      : following
      ? `<p class="hint">${t('following_hint')}</p><button class="btn outline wide" data-unfollow>${t('unfollow')}</button>`
      : `<button class="btn wide" data-follow ${detail?.stops?.length ? '' : 'disabled'}>${BUS_SVG}${t('follow')}</button>
         <button class="btn outline wide" data-add-journey ${detail?.stops?.length ? '' : 'disabled'}>${t('journey_add')}</button>
         ${alight == null ? `<p class="hint small">${t('journey_pick_alight')}</p>` : ''}`}
    <div data-journey-bar>${journeyBarHtml()}</div>
    ${journey ? wholeJourneyHtml(journey, detail) : ''}
    ${timeline}
    ${journey ? journey.nextLegs.map((leg, i) => legStopsHtml(s, leg, i ? journey.nextLegs[i - 1] : journey, i)).join('') : ''}`;
  bindJourneyBar($('[data-journey-bar]', body));
  body.onclick = (e) => {
    if (e.target.closest('[data-follow]')) {
      // EM-0133: a shared journey is followed whole.
      startFollow(s.journey ? { ...s.journey, detail: s.detail } : { ref: s.ref, boardingPlatformIds: s.boardingPlatformIds, alightOrder: s.alightOrder, detail: s.detail });
    }
    if (e.target.closest('[data-unfollow]')) stopFollow();
    if (e.target.closest('[data-unfollow-other]')) { dropOther(s.ref); return renderTripSheet(); }
    if (e.target.closest('[data-map]')) return openBusMap(s.ref, detail, alight);
    if (e.target.closest('[data-share]')) {
      const whole = following ? follow : s.journey;
      return shareTrip(whole || { ref: s.ref, boardingPlatformIds: s.boardingPlatformIds, alightOrder: alight }, detail?.destination || s.ref.destination);
    }
    if (e.target.closest('[data-add-journey]')) addToDraft({ ref: s.ref, boardingPlatformIds: s.boardingPlatformIds, alightOrder: s.alightOrder, ...legStops(s, detail, alight) });
    const a = e.target.closest('[data-alight]');
    if (a && following) setAlight(Number(a.dataset.alight));
    else if (a) s.alightOrder = s.alightOrder === Number(a.dataset.alight) ? null : Number(a.dataset.alight);
    renderTripSheet(body);
  };
  const next = $('.timeline li.next', body);
  // EM-0124: only where the stops can be scrolled by hand too: half open (touch screens) the sheet shows its top, the
  // Follow button, and the stops scroll once it is pulled fully open.
  if (next && !body.dataset.scrolled && getComputedStyle(body).overflowY !== 'hidden') { body.dataset.scrolled = '1'; next.scrollIntoView({ block: 'center' }); }
}

/**
 * The whole journey followed, opened from its card or notification: each bus with where you get on and off and when,
 * and how long each change is, so the trip with its changes is seen at once (the stops below are this bus's).
 */
function wholeJourneyHtml(f, detail) {
  const mins = (hm) => (/^\d{1,2}:\d{2}$/.test(hm || '') ? Number(hm.split(':')[0]) * 60 + Number(hm.split(':')[1]) : null);
  const legs = [f, ...f.nextLegs];
  const rows = legs.map((l, i) => {
    const wait = i ? (mins(l.leaves) - mins(legs[i - 1].arrives) + 1440) % 1440 : null;
    const change = i && mins(l.leaves) != null && mins(legs[i - 1].arrives) != null
      ? `<li class="jw-change">${esc(t('journey_change_wait', wait, readableStop(l.fromStop || legs[i - 1].toStop || '')))}</li>` : '';
    const ends = [l.leaves && `${l.leaves} ${readableStop(l.fromStop || '')}`.trim(), l.toStop && `${l.arrives || ''} ${readableStop(l.toStop)}`.trim()].filter(Boolean);
    return `${change}<li class="jw-leg${i ? '' : ' now'}">${kindPlate(l.ref.line, lineKind(l.ref.line))}<span>${ends.map(esc).join('<br>')}
      ${i ? '' : `<small>${esc(t('journey_now'))}${detail?.delaySeconds != null ? ' ' + delayChip(detail.delaySeconds) : ''}</small>`}</span></li>`;
  }).join('');
  const end = legs.at(-1).arrives;
  return `<section class="journey-whole"><h4>${t('journey_whole')}</h4><ol>${rows}</ol>${end ? `<p class="hint small">${esc(t('journey_there_at', end))}</p>` : ''}</section>`;
}

/**
 * EM-0133: a later bus of the journey in the sheet: the change to it, then all its stops with where you get on and off
 * (loaded once, the first time the sheet shows it).
 */
function legStopsHtml(s, leg, before, i) {
  const key = String(i);
  if (!(key in s.legs)) {
    s.legs[key] = null;
    loadTrip(leg.ref).then((d) => { s.legs[key] = d || { stops: [] }; if (sheetTrip === s) renderTripSheet(); })
      .catch(() => { s.legs[key] = { stops: [] }; if (sheetTrip === s) renderTripSheet(); });
  }
  const d = s.legs[key];
  const wait = legMs(before.ref, before.arrives) && legMs(leg.ref, leg.leaves) ? Math.round((legMs(leg.ref, leg.leaves) - legMs(before.ref, before.arrives)) / 60000) : null;
  const board = d?.boardingOrder ?? d?.stops?.find((x) => (leg.boardingPlatformIds || []).includes(x.platformId))?.order;
  const alight = leg.alightOrder ?? d?.alightOrder;
  const stops = !d ? loadingHtml() : !d.stops?.length ? `<div class="empty"><p>${t('trip_unavailable')}</p></div>`
    : `<ol class="timeline">${d.stops.map((stop) => {
      const isAlight = stop.order === alight, isBoard = !isAlight && stop.order === board;
      return `<li class="${isAlight ? 'alight' : ''} ${isBoard ? 'boarding' : ''}"><button disabled><span class="dot"></span><span class="stop-name">${esc(stop.name)}${isAlight ? `<small class="mark">${OFF_ICON}${t('your_stop')}</small>` : ''}${isBoard ? `<small class="mark">${ON_ICON}${t('your_board')}</small>` : ''}${stop.platform ? `<small class="stop-pf">${esc(t('platform', stop.platform))}</small>` : ''}</span><span class="stop-time">${clock(stop.scheduledMs)}</span></button></li>`;
    }).join('')}</ol>`;
  return `<section class="leg-stops">
    ${wait != null ? `<p class="jw-change">${esc(t('journey_change_wait', Math.max(0, wait), readableStop(leg.fromStop || before.toStop || '')))}</p>` : ''}
    <div class="trip-head">${kindPlate(leg.ref.line, lineKind(leg.ref.line))}<div class="trip-title"><h3>${esc(d?.destination || leg.ref.destination || '')}</h3></div></div>
    ${stops}</section>`;
}

const ridersText = (n) => (n === 1 ? t('community_rider') : t('community_riders', n));

// ------------------------------------------------------------------ follow a bus

let follow = store.get('follow', null); // { ref, boardingPlatformIds, alightOrder, nextLegs, reporter, localDelay, pushId, startedAt }
let followTimer = null;
let fix = null; // latest position (stays on the phone)
let stopCoords = null;

/** Buttons for riders who chose them, on any bus whose position nobody knows live. */
const buttonsOn = () => communityMode() === 'buttons' && config.hub && follow?.detail?.communityKey && !isLive(follow.detail);
const catchOn = () => store.get('catchOn', false);

function saveFollow() {
  if (!follow) return store.set('follow', null);
  const { detail, ...persist } = follow;
  store.set('follow', persist);
}

// ---- journeys: several buses followed one after another (planner connections or built by hand)

// EM-0072: the drive to the stop from the router (position rounded to ~100 m), asked again after 300 m or 3 min.
const drive = { seconds: null, at: 0, from: null };
function askDrive(fix) {
  const moved = !drive.from || distanceMeters(fix.latitude, fix.longitude, drive.from.latitude, drive.from.longitude) > 300;
  if (!moved && hubNow() - drive.at < 180000) return;
  drive.from = fix;
  drive.at = hubNow();
  apiJson(`/api/live/drive?from=${fix.latitude.toFixed(3)},${fix.longitude.toFixed(3)}&to=${stopCoords.lat.toFixed(4)},${stopCoords.lon.toFixed(4)}`)
    .then((r) => { drive.seconds = r.seconds; }).catch(() => {});
}

let draft = store.get('journeyDraft', []); // [{ ref, boardingPlatformIds, alightOrder }]
function setDraft(list) { draft = list; store.set('journeyDraft', list); renderJourneyBars(); }
// 2.18.0: the buses of your own journey line up by when they leave, so the later one can be added first.
function addToDraft(leg) { setDraft([...draft.filter((x) => !sameRef(x.ref, leg.ref)), leg].sort((a, b) => leavesMs(a) - leavesMs(b))); }

/** When a followed bus leaves where the rider gets on: from its stops, else its planner time on its day. */
function leavesMs(f) {
  if (f.leavesAt) return f.leavesAt;
  const d = f.detail;
  if (d?.stops?.length) {
    const st = d.stops.find((x) => (d.boardingOrder != null ? x.order === d.boardingOrder : (f.boardingPlatformIds || []).includes(x.platformId))) || d.stops[0];
    if (st.scheduledMs) return st.scheduledMs;
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(f.ref?.serviceDate || '');
  const day = iso ? { year: +iso[1], month: +iso[2], day: +iso[3] } : todayLocal();
  const m = /(\d{1,2}):(\d{2})/.exec(f.leaves || '');
  if (m) return localToEpoch(day.year, day.month, day.day, +m[1], +m[2]);
  if (f.ref?.plannedSecondOfDay >= 0) return localToEpoch(day.year, day.month, day.day, 0, 0) + f.ref.plannedSecondOfDay * 1000;
  return hubNow();
}

// 2.18.0 (EM-0100, EM-0101): following another bus no longer replaces the one followed. The one leaving first is
// followed live; the others wait here ("Also following") and go live in turn.
let others = store.get('followOthers', []); // [{ ref, boardingPlatformIds, alightOrder, nextLegs, toStop, arrives, leaves, leavesAt }]
const keepOf = ({ ref, boardingPlatformIds, alightOrder, nextLegs = [], fromStop = '', toStop = null, arrives = null, leaves = '', leavesAt }) =>
  ({ ref, boardingPlatformIds, alightOrder, nextLegs, fromStop, toStop, arrives, leaves, leavesAt });
function setOthers(list) { others = list.sort((a, b) => a.leavesAt - b.leavesAt); store.set('followOthers', others); }
/** Followed now or waiting to be. */
export const isFollowed = (ref) => !!ref && (sameRef(follow?.ref, ref) || others.some((o) => sameRef(o.ref, ref)));
function dropOther(ref) { setOthers(others.filter((o) => !sameRef(o.ref, ref))); live.onChange(); renderAllFollowSlots(); }

/** Where the user gets on and off an opened bus and when, for the journey's list (EM-0066, EM-0067). */
function legStops(s, detail, alight) {
  const stops = detail?.stops || [];
  if (stops.length < 2) return {};
  let b = stops.findIndex((x) => (detail.boardingOrder != null ? x.order === detail.boardingOrder : (s.boardingPlatformIds || []).includes(x.platformId)));
  if (b < 0) b = 0;
  let a = stops.findIndex((x) => x.order === (alight ?? detail.alightOrder));
  if (a <= b) a = stops.length - 1;
  return { fromStop: stops[b].name, toStop: stops[a].name, leaves: clock(stops[b].scheduledMs), arrives: clock(stops[a].scheduledMs) };
}

/** Follows [legs] as one journey: each bus until the user's stop, then the next one. */
export function startJourney(legs) {
  if (!legs.length) return;
  const [first, ...rest] = legs;
  startFollow({ ...first, nextLegs: rest });
}

function journeyBarHtml() {
  if (!draft.length) return '';
  const legs = draft.filter((l) => l.fromStop).map((l) => `<li>${esc(`${l.ref.line}  ${l.leaves} ${l.fromStop} → ${l.arrives} ${l.toStop}`)}</li>`).join('');
  return `<div class="journey-bar"><details><summary>${esc(t('journey_draft', draft.map((l) => l.ref.line).join(' → ')))}</summary>
    ${legs ? `<ul class="hint small">${legs}</ul>` : ''}</details>
    <button class="text-btn" data-journey-clear>${t('journey_clear')}</button><button class="btn" data-journey-start>${t('journey_start')}</button></div>`;
}
/** The journey being put together, on Home too (EM-0066). */
export function renderJourneyBar(el) {
  if (!el) return;
  el.innerHTML = journeyBarHtml();
  bindJourneyBar(el);
}
function bindJourneyBar(el) {
  if (!el) return;
  el.onclick = (e) => {
    if (e.target.closest('[data-journey-clear]')) setDraft([]);
    if (e.target.closest('[data-journey-start]')) { startJourney(draft); setDraft([]); }
  };
}
function renderJourneyBars() {
  document.querySelectorAll('#journey-bar-dep, [data-journey-bar]').forEach((el) => { el.innerHTML = journeyBarHtml(); bindJourneyBar(el); });
}

export function startFollow(args, { replace = false } = {}) {
  const { ref, boardingPlatformIds, alightOrder, detail, nextLegs = [], toStop = null, arrives = null, leaves = '' } = args;
  const leavesAt = leavesMs(args);
  if (follow && !replace && !sameRef(follow.ref, ref)) {
    // Another bus: the one leaving first is followed live, the other waits.
    if (leavesAt >= (follow.leavesAt || leavesMs(follow))) {
      setOthers([...others.filter((o) => !sameRef(o.ref, ref)), keepOf({ ...args, leavesAt })]);
      toast(t('follow_also_added', ref.line));
      live.onChange();
      return renderAllFollowSlots();
    }
    setOthers([...others.filter((o) => !sameRef(o.ref, ref)), keepOf({ ...follow, leavesAt: follow.leavesAt || leavesMs(follow) })]);
  } else if (others.some((o) => sameRef(o.ref, ref))) setOthers(others.filter((o) => !sameRef(o.ref, ref)));
  if (follow?.pushId) api('/api/unfollow', { id: follow.pushId });
  stopPass = stopPassDetector();
  lastArrivalStop = -1;
  nextFixAt = 0;
  lastRiderReportAt = 0;
  lastRiderIndex = -1;
  checkIndex = -1;
  leftOnBus = false;
  stopDelay = null;
  passedDelay = new Map();
  spokenNext = -1; offRouteFixes = 0; seenAtBoardingAt = 0; wrongBusSaid = false;
  follow = {
    ref, boardingPlatformIds, alightOrder, detail, nextLegs, toStop, arrives, leaves, leavesAt, fromStop: args.fromStop || '',
    // New random id per bus, so reports can't be linked across trips. (randomUUID is missing on older iOS.)
    reporter: [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join(''),
    localDelay: null, pushId: null, startedAt: hubNow(), note: '',
  };
  stopCoords = null;
  saveFollow();
  followTick();
  live.onChange();
}

/** 2.20.0: the price and payment warning the planner showed for a journey's first bus, kept for the card before boarding. */
export function setPlannedFare(line, fare) {
  store.set('plannedFare', fare?.price || fare?.warning ? { line, price: fare.price || '', warning: fare.warning || '' } : null);
}
const plannedFare = (line) => { const f = store.get('plannedFare', null); return f && f.line === line ? f : null; };

/** The followed bus's line ("" when none): the ticket shown switches by it. */
export const followedLine = () => follow?.ref?.line || '';

export function stopFollow() {
  if (follow?.pushId) api('/api/unfollow', { id: follow.pushId });
  if (follow?.eta) api(`/api/hub/eta/${follow.eta.id}/end`, { token: follow.eta.token }); // "Arrived" for whoever has the link
  // Sharing by a code ends with following.
  for (const sh of store.get('sharesOut', [])) { outSockets[sh.id]?.close(); delete outSockets[sh.id]; api(`/api/hub/shares/${sh.id}/cancel`, { token: sh.token }); }
  store.set('sharesOut', []);
  follow = null;
  saveFollow();
  clearTimeout(followTimer);
  stopGeo();
  // The next bus followed goes live.
  const [next, ...rest] = others;
  if (next) { setOthers(rest); return startFollow(next, { replace: true }); }
  live.onChange();
  renderAllFollowSlots();
}

function setAlight(order) {
  if (!follow) return;
  follow.alightOrder = follow.alightOrder === order ? null : order;
  // EM-0089: the card's "Get off at" follows the stop tapped (none when cleared).
  const stop = follow.alightOrder != null ? follow.detail?.stops.find((s) => s.order === follow.alightOrder) : null;
  follow.toStop = stop?.name || null;
  follow.arrives = stop ? clock(stop.scheduledMs) : null;
  saveFollow();
  if (follow.pushId) subscribePush(true);
  renderAllFollowSlots();
}

/** The rider's own report wins until the pooled delay is newer. */
function effectiveDetail(f) {
  const d = f.detail;
  if (!d) return null;
  // EM-0096: a delay really measured replaces the guess from earlier days, at every stop.
  // EM-0104: on the bus, what this phone measured stays for 5 min: emHUB's pooled answer to the phone's own "arrived"
  // report is newer, but counts an early bus as on time, and the card fell back to "on time" at every stop.
  const mine = f.localDelay?.fromGps && hubNow() - f.localDelay.at <= 5 * 60000;
  if (f.localDelay && (mine || f.localDelay.at >= (d.community?.updatedAt || 0))) {
    return { ...d, delaySeconds: f.localDelay.seconds, positionSource: d.positionSource === 'history' ? 'timetable' : d.positionSource };
  }
  return d;
}

async function followTick() {
  clearTimeout(followTimer);
  if (!follow) return;
  // EM-0093: a long trip (Dudince > Ružomberok, 3 h 07 min) is followed until an hour past its last stop's time.
  const endsAt = (follow.detail?.stops.at(-1)?.scheduledMs || 0) + 3600 * 1000;
  if (hubNow() > Math.max(follow.startedAt + 3 * 3600 * 1000, endsAt)) return stopFollow();
  try {
    const detail = await loadTrip(follow.ref, { withCoordinates: communityMode() === 'auto' });
    if (follow && detail.stops.length) { follow.detail = detail; follow.fetchedAt = hubNow(); follow.offlineSince = 0; }
    // Journey legs from the planner learn where the user gets on and off from their trip link.
    if (follow && !follow.boardingPlatformIds?.length && detail.boardingOrder) {
      follow.boardingPlatformIds = [detail.boardingOrder];
      follow.alightOrder ??= detail.alightOrder ?? null;
      saveFollow();
    } else if (follow && detail.boardingOrder && detail.fromTimetable && !detail.stops.some((x) => follow.boardingPlatformIds.includes(x.platformId))) {
      // sadzv had no stop list: stops come from the timetable with its own numbers. Without this the
      // boarding stop isn't found and the user counts as already on the bus (GPS on all the time).
      follow.boardingPlatformIds = [...follow.boardingPlatformIds, detail.boardingOrder];
      saveFollow();
    }
  } catch (err) {
    log('W', 'follow', err.message);
    // 2.19.0: no connection: following goes on with what was last known (and the phone's GPS); the card says so.
    if (follow && !navigator.onLine) follow.offlineSince ||= follow.fetchedAt || hubNow();
  }
  if (!follow) return;
  const d = effectiveDetail(follow);
  if (d?.stops.length) {
    const p = tripProgress(d, follow);
    // EM-0110: a city bus that left the rider's stop with them on it: when its ticket was bought, for the planner.
    const town = p.onBoard && p.boardingIndex != null && p.boardingExpectedMs > 0 && cityTown(follow.ref.line, p.boardingStopName);
    if (town) addCityRide(town, p.boardingExpectedMs, `${follow.ref.line}|${follow.ref.tripNumber}|${follow.ref.serviceDate || ''}|${p.boardingIndex}`);
    if (p.finished) {
      const [next, ...rest] = follow.nextLegs || [];
      if (next) {
        // Changed buses: follow the next one (and move the push alerts over to it).
        const push = !!follow.pushId;
        toast(t('journey_change', next.ref.line, p.lastStopName));
        startFollow({ ...next, nextLegs: rest }, { replace: true });
        if (push) subscribePush(true);
        return;
      }
      toast(t('follow_arrived', p.lastStopName));
      return stopFollow();
    }
    updateLocation(p);
    speakStops(p);
    sendEta();
  }
  renderAllFollowSlots();
  if (sheetTrip && sameRef(sheetTrip.ref, follow.ref)) renderTripSheet();
  if (!document.hidden) followTimer = setTimeout(followTick, FOLLOW_REFRESH_MS);
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { clearTimeout(followTimer); stopGeo(); } else if (follow) followTick();
});
setInterval(() => { if (follow && !document.hidden) renderAllFollowSlots(); }, 5000); // smooth bus movement

// ---- 2.20.0: each next stop said aloud on board (only while the app is open: a web page can't speak in the background).
let spokenNext = -1;
function speakStops(p) {
  if (!p.onBoard || !store.get('spokenStops', false) || !('speechSynthesis' in window)) return;
  const name = p.nextStopName;
  if (!name || p.nextIndex === spokenNext) return;
  spokenNext = p.nextIndex;
  const u = new SpeechSynthesisUtterance(t(p.nextIndex === p.alightIndex ? 'spoken_get_off' : 'spoken_next', name));
  u.lang = lang() === 'sk' ? 'sk-SK' : 'en-GB';
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
  log('I', 'follow220', `spoken: stop ${p.nextIndex} (alight ${p.alightIndex})`);
}

// ---- 2.20.0: "Am I on the right bus?" Just after standing at the stop, the phone drives away far from this line's route.
const WRONG_BUS_MPS = 6, WRONG_BUS_M = 500, WRONG_BUS_FIXES = 4;
let offRouteFixes = 0, seenAtBoardingAt = 0, wrongBusSaid = false;
function checkWrongBus(coords, stops) {
  const fast = coords.speed != null && coords.speed >= WRONG_BUS_MPS;
  const far = fast && !snapToRoute(coords.latitude, coords.longitude, stops.map((s) => (s.lat != null ? [s.lat, s.lon] : null)), WRONG_BUS_M, null, riderRoads(follow.detail));
  offRouteFixes = far ? offRouteFixes + 1 : 0;
  if (offRouteFixes) log('I', 'follow220', `wrong bus? ${offRouteFixes} fixes far off the route at ${coords.speed.toFixed(1)} m/s, at the stop ${seenAtBoardingAt ? Math.round((hubNow() - seenAtBoardingAt) / 1000) + ' s ago' : 'never'}`);
  if (wrongBusSaid || offRouteFixes < WRONG_BUS_FIXES || !seenAtBoardingAt || hubNow() - seenAtBoardingAt > 30 * 60000) return;
  wrongBusSaid = true;
  const line = follow.ref.line;
  toast(`${t('wrong_bus_title', line)} ${t('wrong_bus_body', line)}`);
  navigator.serviceWorker?.ready.then((reg) => reg.showNotification(t('wrong_bus_title', line), { body: t('wrong_bus_body', line), tag: 'wrong_bus', icon: '/icons/icon-192.png' })).catch(() => {});
}

// ---- catch estimate: location only while waiting, only while visible, never sent.

/**
 * Before the user is at the stop: look at the location only every 1 to 3 minutes (nextCheckMs).
 * Live GPS only on the bus, or at the stop from 4 min before the bus can come (earlier when it
 * is or usually runs early). Same rules as the Android app.
 */
const NEAR_STOP_M = 150;
let nextFixAt = 0;
/** Those this bus is shared with by a code see where this phone is (at most every 20 s, only while the app is open). */
let lastShareAt = 0;
const sharePositions = {}; // the other side's last position, by share id / claim id
function publishShare(c) {
  const out = store.get('sharesOut', []);
  if (!out.length || hubNow() - lastShareAt < 20000 || c?.latitude == null) return;
  lastShareAt = hubNow();
  for (const sh of out) {
    outSockets[sh.id] ??= shareSocket('owner', sh.id, sh.token, (m) => {
      if (m.type === 'position') sharePositions[sh.id] = m.position;
      if (m.type === 'status' && ['cancelled', 'declined'].includes(m.status)) {
        outSockets[sh.id]?.close(); delete outSockets[sh.id];
        store.set('sharesOut', store.get('sharesOut', []).filter((x) => x.id !== sh.id));
      }
    });
    outSockets[sh.id].send({ type: 'position', lat: c.latitude, lon: c.longitude, accuracy: Math.round(c.accuracy || 0) });
  }
}
function shareTick() {
  if (!store.get('sharesOut', []).length || hubNow() - lastShareAt < 60000 || !('geolocation' in navigator)) return;
  navigator.geolocation.getCurrentPosition((pos) => publishShare(pos.coords), () => {}, { maximumAge: 30000, timeout: 20000 });
}

function updateLocation(p) {
  shareTick();
  const auto = communityMode() === 'auto' && config.hub && follow?.detail?.communityKey;
  if ((!auto && !catchOn()) || !('geolocation' in navigator)) return stopGeo();
  if (!p.onBoard) findStopCoords(p);
  const toStop = () => (fix?.latitude != null && stopCoords?.lat != null ? distanceMeters(fix.latitude, fix.longitude, stopCoords.lat, stopCoords.lon) : null);
  const nearStop = stopCoords?.none || (toStop() ?? Infinity) <= NEAR_STOP_M;
  const inWindow = hubNow() >= earliestBoarding(p) - LIVE_GPS_BEFORE_MS;
  if (auto && (p.onBoard || leftOnBus || (inWindow && nearStop))) return startRiderWatch();
  if (riderWatch != null) { navigator.geolocation.clearWatch(riderWatch); riderWatch = null; }
  if (p.onBoard || hubNow() < nextFixAt) return;
  nextFixAt = hubNow() + 60000; // until this check answers
  navigator.geolocation.getCurrentPosition((pos) => {
    fix = pos.coords;
    publishShare(pos.coords);
    // EM-0096: the bus was thought to be still coming, but the phone has gone on down the route: the rider may be on it.
    const stops = follow?.detail?.stops;
    const hit = stops && pos.coords.accuracy <= 50
      ? snapToRoute(pos.coords.latitude, pos.coords.longitude, stops.map((s) => (s.lat != null ? [s.lat, s.lon] : null)), RIDER_GPS_MAX_M, null, riderRoads(follow.detail)) : null;
    if (hit) {
      if (checkIndex >= 0 && hit.index > checkIndex + 0.05 && hit.index > (p.boardingIndex ?? 0) + 0.05) leftOnBus = true;
      checkIndex = hit.index;
    }
    const m = toStop();
    nextFixAt = hubNow() + (m == null ? 60000 : nextCheckMs(m));
    renderAllFollowSlots();
  }, (err) => { if (err.code === 1) fix = { denied: true }; renderAllFollowSlots(); },
  { enableHighAccuracy: true, maximumAge: 20000, timeout: 20000 });
}
/** The follow's boarding time, counting a bus that is or usually runs early. */
const knownPosition = (d) => (follow.ref.scheduleUrl ? !!(d.community || follow.localDelay) : d.delaySeconds != null && d.positionSource !== 'history');
const earliestBoarding = (p) => earliestBoardingMs(effectiveDetail(follow), p, knownPosition(effectiveDetail(follow)));

function findStopCoords(p) {
  if (!stopCoords) {
    stopCoords = { pending: true };
    const name = p.boardingStopName;
    const byName = follow.ref.scheduleUrl || follow.detail?.fromTimetable; // timetable stops have made-up ids
    // emHUB puts a timetable trip's stop on the platform set up for its line and direction; by name it's the stop's middle.
    const at = follow.detail?.stops?.[p.boardingIndex];
    if (byName && at?.lat != null) { stopCoords = { lat: at.lat, lon: at.lon }; return; }
    const fromPlatforms = !byName && live.stops
      ? live.stops.flatMap((s) => s.platforms).find((pl) => follow.boardingPlatformIds.includes(pl.id)) : null;
    (fromPlatforms ? Promise.resolve(fromPlatforms) : loadStops().then(() => {
      const pl = !byName && live.stops.flatMap((s) => s.platforms).find((x) => follow.boardingPlatformIds.includes(x.id));
      return pl || apiJson('/api/live/match?name=' + encodeURIComponent(name)).catch(() => null);
    })).then((c) => {
      // Timetable stops often aren't sadzv stops: use the route's own coordinates.
      const own = follow?.detail?.stops?.[p.boardingIndex];
      stopCoords = c ? { lat: c.lat, lon: c.lon } : own?.lat != null ? { lat: own.lat, lon: own.lon } : { none: true };
      renderAllFollowSlots();
    });
  }
}
function stopGeo() {
  if (riderWatch != null) navigator.geolocation.clearWatch(riderWatch);
  riderWatch = null;
}

// ---- automatic mode: the rider's phone on the bus marks where it is (only the stop is sent).
// A web app can use location only while it is open.

let riderWatch = null, lastRiderIndex = -1, lastRiderReportAt = 0, stopPass = stopPassDetector(), lastArrivalStop = -1;
let checkIndex = -1, leftOnBus = false; // EM-0096: the last location check's place on the route; it went on past the stop
let stopDelay = null; // EM-0104: how late the bus left the last stop this phone saw it leave
let passedDelay = new Map(); // EM-0104: stop index -> how late the bus was there; the stop list keeps those times

/** EM-0104: the stops behind the followed bus keep the time it was really there, not the delay of the moment. */
function withPassedTimes(d) {
  if (!d?.stops?.length) return d;
  const p = tripProgress(d, follow);
  if (d.delaySeconds != null) for (let i = 0; i < Math.min(p.nextIndex, d.stops.length); i++) if (!passedDelay.has(i)) passedDelay.set(i, d.delaySeconds);
  if (!passedDelay.size) return d;
  return { ...d, stops: d.stops.map((st, i) => (st.actualMs == null && passedDelay.has(i) && i < p.nextIndex ? { ...st, actualMs: st.scheduledMs + passedDelay.get(i) * 1000 } : st)) };
}
const STOP_RADIUS_M = 60; // a bus standing this close to a stop is stopped there (timetable stop positions can be tens of metres off)
const MOVING_MPS = 2.5; // slower than this (about 9 km/h) the bus counts as stopped

/** EM-0126: emHUB's road traces from each stop to the next of the followed bus (by the stop each starts at), loaded once. */
const roadsOf = new WeakMap();
function riderRoads(d) {
  if (!follow) return null;
  if (!roadsOf.has(follow)) {
    const f = follow;
    roadsOf.set(f, null);
    const known = d.stops.map((s, i) => (s.lat != null ? i : -1)).filter((i) => i >= 0);
    apiJson('/api/live/path?stops=' + encodeURIComponent(known.map((i) => `${d.stops[i].lat.toFixed(6)},${d.stops[i].lon.toFixed(6)}`).join(';')))
      .then((hops) => {
        const roads = [];
        known.forEach((a, j) => { const b = known[j + 1]; if (b === a + 1 && hops[j]?.length) roads[a] = hops[j]; });
        roadsOf.set(f, roads);
      }).catch(() => roadsOf.delete(f));
  }
  return roadsOf.get(follow);
}

function startRiderWatch() {
  if (riderWatch == null) {
    riderWatch = navigator.geolocation.watchPosition(onRiderFix, () => {}, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
  }
}

/** It says where the bus is only once the rider is on it: on the route, past their stop, moving. */
function onRiderFix(pos) {
  fix = pos.coords;
  publishShare(pos.coords);
  const d = follow?.detail;
  if (!d?.stops?.length || d.stops.every((s) => s.lat == null)) return; // coordinates not loaded yet
  if (pos.coords.accuracy > 50) return;
  const p = tripProgress(effectiveDetail(follow), follow);
  const bs = d.stops[p.boardingIndex ?? 0];
  if (!p.onBoard && bs?.lat != null && distanceMeters(pos.coords.latitude, pos.coords.longitude, bs.lat, bs.lon) <= NEAR_STOP_M) seenAtBoardingAt = hubNow();
  checkWrongBus(pos.coords, d.stops);
  const hit = snapToRoute(pos.coords.latitude, pos.coords.longitude, d.stops.map((s) => (s.lat != null ? [s.lat, s.lon] : null)), RIDER_GPS_MAX_M, p.position, riderRoads(d));
  if (!hit) return;
  const moving = pos.coords.speed != null ? pos.coords.speed >= MOVING_MPS : lastRiderIndex >= 0 && hit.index > lastRiderIndex + 0.05;
  lastRiderIndex = Math.max(lastRiderIndex, hit.index);
  const boarding = p.boardingIndex ?? 0;
  const now = hubNow();
  const scheduled = d.stops.map((s) => s.scheduledMs);
  const arriving = arrivals(d.stops);
  const send = (stopIndex, scheduledMs, kind = 'gps') => {
    lastRiderReportAt = now;
    api('/api/hub/report', { tripKey: d.communityKey, line: follow.ref.line, stopIndex, stopName: d.stops[stopIndex].name,
      scheduledMs, reporter: follow.reporter, kind });
  };
  // Standing within a few tens of metres of a stop: the bus is stopped there.
  const nearest = Math.min(Math.max(Math.round(hit.index), 0), d.stops.length - 1);
  const ns = d.stops[nearest];
  const atStop = ns.lat != null && distanceMeters(pos.coords.latitude, pos.coords.longitude, ns.lat, ns.lon) <= STOP_RADIUS_M;
  // Left (after standing there) or drove past a stop: the exact delay there (timetable times are departures).
  const left = stopPass(hit.index, moving, now, atStop);
  if (left && left[0] >= boarding && left[0] < d.stops.length) {
    const [stop, at, stopped] = left;
    follow.localDelay = { seconds: Math.round((at - scheduled[stop]) / 1000), at: now, fromGps: true };
    stopDelay = follow.localDelay.seconds;
    renderAllFollowSlots();
    // The hub takes "now" from its own clock, so shift the stop time by how long ago it left.
    return send(stop, scheduled[stop] + (now - at), stopped ? 'departed' : 'passed');
  }
  // Stopped at a stop after the boarding one (so the rider is on the bus): it arrived there.
  // The hub counts an early arrival as on time: the bus waits for its departure.
  if (!moving && atStop && nearest > boarding && nearest > lastArrivalStop) {
    lastArrivalStop = nearest;
    return send(nearest, scheduled[nearest], 'arrival');
  }
  if (hit.index < boarding + 0.05 || !moving) return;
  // EM-0104: between stops the place is measured along the straight line from stop to stop, which is rough: the
  // minutes to the next stop went up and down with every fix. The delay at the last stop stays, unless the bus is
  // clearly (a minute) later than that.
  // EM-0130: between stops (not at one) against where the timetable has the bus there: it isn't waiting for a departure.
  const between = atStop ? Math.trunc((now - referenceAtStop(nearest, scheduled, now)) / 1000) : Math.round((now - scheduledAt(hit.index, scheduled, arriving)) / 1000);
  follow.localDelay = { seconds: stopDelay != null && between - stopDelay < 60 ? stopDelay : between, at: now, fromGps: true };
  renderAllFollowSlots();
  if (now - lastRiderReportAt < 15000) return; // between stops: every 15 s
  if (atStop) send(nearest, referenceAtStop(nearest, scheduled, now));
  else send(Math.min(Math.floor(hit.index), d.stops.length - 1), scheduledAt(hit.index, scheduled, arriving));
}

function catchLine(d, p) {
  if (!catchOn() || p.onBoard) return '';
  if (fix?.denied) return `<p class="catch muted">${t('catch_location_off')}</p>`;
  if (!fix || fix.accuracy > 300 || !stopCoords?.lat) return '';
  const known = knownPosition(d);
  if (!known && !store.get('catchTimetable', false)) return '';
  const seconds = Math.trunc((earliestBoarding(p) - hubNow()) / 1000);
  const meters = distanceMeters(fix.latitude, fix.longitude, stopCoords.lat, stopCoords.lon);
  const car = store.get('catchCar', false) && meters > 300;
  if (car) askDrive(fix);
  const e = catchEstimate(meters, seconds, car, car ? drive.seconds : null);
  const walk = Math.max(1, Math.round(e.walkSeconds / 60));
  const k = (key) => (car ? key.replace('catch_', 'catch_car_') : key);
  const text = { atStop: t('catch_at_stop'), relaxed: t(k('catch_leave_in'), walk, Math.round(e.marginSeconds / 60)), leaveSoon: t(k('catch_leave_in'), walk, Math.round(e.marginSeconds / 60)), leaveNow: t(k('catch_leave_now'), walk), miss: t(k('catch_miss'), walk) }[e.verdict];
  const byCar = store.get('catchCar', false);
  return `<p class="catch ${e.verdict}">${esc(known ? text : t('catch_by_timetable', text))}
    <button type="button" class="chip mode-toggle" data-car aria-label="${esc(t(byCar ? 'catch_mode_car' : 'catch_mode_walk'))}">${byCar ? CAR_SVG : WALK_SVG}</button></p>`;
}

// ---- community reports

async function report(index, leaving = false) {
  const d = follow?.detail;
  const stop = d?.stops[index];
  const key = d?.communityKey;
  if (!stop || !key || communityMode() !== 'buttons' || !config.hub) return;
  if (leaving) follow.leavingAt = hubNow(); else follow.hereAt = hubNow();
  // At the stop before departure time: it waits, so that's on time, not early.
  const arrival = !leaving && index === tripProgress(d, follow).boardingIndex;
  const seconds = Math.round((hubNow() - stop.scheduledMs) / 1000);
  follow.localDelay = { seconds: arrival ? Math.max(0, seconds) : seconds, at: hubNow(), fromGps: false };
  follow.note = t('community_thanks');
  saveFollow();
  renderAllFollowSlots();
  try {
    const r = await apiJson('/api/hub/report', { tripKey: key, line: follow.ref.line, stopIndex: index, stopName: stop.name, scheduledMs: stop.scheduledMs, reporter: follow.reporter, kind: arrival ? 'arrival' : 'position' });
    if (r.delay && follow?.detail) follow.detail.community = r.delay;
  } catch {
    if (follow) follow.note = t('community_failed');
  }
  renderAllFollowSlots();
}

// ---- push alerts

const b64ToBytes = (s) => Uint8Array.from(atob((s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function subscribePush(silent) {
  if (!follow) return;
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !config.vapidPublicKey) {
    if (!silent) toast(t('follow_push_ios'));
    return;
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') { if (!silent) toast(t('follow_push_denied')); return; }
  try {
    const reg = await navigator.serviceWorker.ready;
    const subscription = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(config.vapidPublicKey) });
    const r = await apiJson('/api/follow', {
      subscription: subscription.toJSON(), ref: follow.ref, boardingPlatformIds: follow.boardingPlatformIds,
      alightOrder: follow.alightOrder, lang: lang(), community: communityMode() !== 'off',
      arriveLeadMinutes: store.get('arriveLead', 2),
    });
    follow.pushId = r.id;
    saveFollow();
  } catch (err) {
    log('W', 'push', err.message);
    if (!silent) toast(t('follow_push_ios'));
  }
  renderAllFollowSlots();
}

// ---- follow card (ticket tab, departures, board)

function progressTrack(d, p) {
  const hops = Math.max(1, d.stops.length - 1);
  const pct = (i) => `${(i / hops) * 100}%`;
  const points = [p.boardingIndex, p.alightIndex].filter((i) => i != null && i >= 0 && i < d.stops.length);
  return `<div class="track" role="img" aria-label="${esc(p.currentStopName || p.nextStopName || '')}">
    <div class="track-segs">${'<span></span>'.repeat(hops)}</div>
    <div class="track-fill" style="width:${pct(p.position)}"></div>
    ${[...new Set(points)].map((i) => `<i class="track-point ${i <= p.position ? 'done' : ''}" style="left:${pct(i)}"></i>`).join('')}
    <span class="track-bus" style="left:${pct(p.position)}">${BUS_SVG}</span></div>`;
}

const CROWD = ['crowd_1', 'crowd_2', 'crowd_3'];
/**
 * 2.17.0: how full the bus is, from riders on it; said in one tap once the bus has left your stop with you on it (again
 * whenever it changes). Not before: a bus coming or standing at the stop doesn't count.
 */
function crowdHtml(d, p) {
  const c = d.crowd;
  const canReport = config.hub && d.communityKey && p.onBoard && !p.finished;
  if (!c && !canReport) return '';
  return `<div class="crowd">${c ? `<p><b>${esc(t('crowd_now', t(CROWD[Math.min(Math.max(c.level, 1), 3) - 1]), c.minutesAgo))}</b></p>` : ''}
    ${canReport ? `<p class="hint small">${t(hubNow() - (follow.crowdAt || 0) < 300000 ? 'crowd_thanks' : 'crowd_title')}</p>
      <div class="follow-actions">${CROWD.map((k, i) => `<button class="chip ${c?.level === i + 1 ? 'on' : ''}" data-crowd="${i + 1}">${t(k)}</button>`).join('')}</div>` : ''}</div>`;
}

async function reportCrowd(level) {
  const d = follow?.detail;
  if (!d?.communityKey || hubNow() - (follow.crowdAt || 0) < 20000) return; // a double tap is one report
  follow.crowdAt = hubNow();
  const r = await apiJson('/api/hub/crowd', { tripKey: d.communityKey, reporter: follow.reporter, level }).catch(() => null);
  // EM-0086: not sent: say so and let the next tap try again.
  if (!r?.crowd) { if (follow) follow.crowdAt = 0; return toast(t('crowd_failed')); }
  if (follow?.detail) follow.detail.crowd = r.crowd;
  saveFollow();
  renderAllFollowSlots();
}

/** 2.17.0: a link with your arrival, live, for anyone (no app needed); kept current while following, ended on arrival. */
async function shareEta() {
  if (!follow) return;
  if (!follow.eta) {
    const d = follow.detail;
    const stop = follow.nextLegs?.at(-1)?.toStop || follow.toStop || (d && tripProgress(d, follow).alightStopName) || d?.destination || '';
    follow.eta = await apiJson('/api/hub/eta', { stop }).catch(() => null);
    if (!follow.eta) return toast(t('eta_failed'));
    follow.etaSent = '';
    saveFollow();
    sendEta();
  }
  const text = t('eta_share_text', follow.eta.url);
  if (navigator.share) navigator.share({ text }).catch(() => {});
  else navigator.clipboard?.writeText(text).then(() => toast(t('copied')));
  renderAllFollowSlots();
}
function sendEta() {
  const f = follow, d = f && effectiveDetail(f);
  if (!f?.eta || !d?.stops?.length) return;
  const p = tripProgress(d, f);
  const s = d.stops[p.alightIndex ?? d.stops.length - 1];
  // ponytail: a journey's later buses have only a clock time here; the link follows the bus ridden now
  const arrivalMs = s.actualMs || s.scheduledMs + (d.delaySeconds || 0) * 1000;
  const key = `${arrivalMs}|${d.delaySeconds || 0}`;
  if (key === f.etaSent && hubNow() - (f.etaAt || 0) < 120000) return;
  Object.assign(f, { etaSent: key, etaAt: hubNow() });
  api(`/api/hub/eta/${f.eta.id}`, { token: f.eta.token, arrivalMs, delaySeconds: d.delaySeconds || 0, line: f.ref.line });
}

function followCardHtml() {
  const d = follow && effectiveDetail(follow);
  if (!d?.stops?.length) return follow ? `<section class="follow"><p class="hint"><span class="spinner"></span> ${kindPlate(follow.ref.line, lineKind(follow.ref.line))} ${esc(follow.ref.destination)}</p></section>` : '';
  const p = tripProgress(d, follow);
  const f = follow;
  // Where the delay comes from, under its pill (the pill says the delay itself).
  const source = f.localDelay && d.delaySeconds === f.localDelay.seconds ? t(f.localDelay.fromGps ? 'community_your_phone' : 'community_yours')
    : d.community && (d.positionSource === 'riderGps' || d.positionSource === 'riders') ? ridersText(d.community.reporters)
    : d.positionSource === 'history' ? t('history_estimate') : '';

  const title = p.onBoard && p.leavesAtMs && p.currentStopName ? t('follow_leaves', p.currentStopName, clock(p.leavesAtMs))
    : p.onBoard
    ? t('follow_next', p.nextStopName || d.destination, clock(p.nextExpectedMs))
    : t('follow_waiting', clock(p.boardingExpectedMs), p.boardingStopName);
  const then = f.nextLegs?.[0] ? t('journey_then', f.nextLegs[0].ref.line, f.nextLegs[0].ref.destination) : '';
  const sub = [
    p.onBoard && p.currentStopName && t('follow_now_at', p.currentStopName),
    p.onBoard && p.alightStopName && t('follow_get_off', p.alightStopName),
    then,
  ].filter(Boolean).join(' · ');
  const big = countdown(Math.max(0, Math.trunc((p.countdownMs - hubNow()) / 1000)));
  // Whole name ("Detva, aut.st."), shortened only when it would not fit on the button.
  const short = (n) => (n.length > 18 ? n.slice(0, 17).replace(/[, ]+$/, '') + '…' : n);
  let actions = '';
  // Only when the bus can actually be seen: from 30 min before it is due at the user's stop.
  if (buttonsOn() && (p.onBoard || p.secondsToBoarding <= 30 * 60)) {
    // "Bus is here", "Bus is leaving" (the departure moment), then "At <next stop>".
    const after = d.stops[p.boardingIndex + 1];
    if (!p.onBoard && p.boardingIndex != null && f.leavingAt && after) {
      actions = `<button class="chip" data-report="${p.boardingIndex + 1}">${esc(t('community_at', short(after.name)))}</button>`;
    } else if (!p.onBoard && p.boardingIndex != null && !f.leavingAt) {
      actions = f.hereAt
        ? `<button class="chip" data-report="${p.boardingIndex}" data-leaving="1">${t('community_leaving')}</button>`
        : `<button class="chip" data-report="${p.boardingIndex}">${t('community_here')}</button>`;
    }
    else if (p.onBoard) {
      if (d.stops[p.nextIndex]) actions += `<button class="chip" data-report="${p.nextIndex}">${esc(t('community_at', short(d.stops[p.nextIndex].name)))}</button>`;
      if (d.stops[p.nextIndex - 1]) actions += `<button class="chip" data-report="${p.nextIndex - 1}">${esc(t('community_still_at', short(d.stops[p.nextIndex - 1].name)))}</button>`;
    }
  }
  // The card as Android has it: LIVE, share and close; the plate and where the bus goes; the countdown with what it counts
  // to; the delay; how far the bus is; your part of the line with the bus on it and its two ends.
  const live = isLive(d);
  const caption = p.onBoard && p.leavesAtMs && p.currentStopName ? t('follow_until_departure', p.currentStopName)
    : p.onBoard ? t('follow_until_next', p.nextStopName || d.destination) : t('follow_until_departure', p.boardingStopName || '');
  const last = Math.max(1, d.stops.length - 1), start = Math.min(Math.max(p.boardingIndex ?? 0, 0), last - 1);
  const away = p.onBoard ? 0 : Math.ceil(start - p.position);
  const pill = d.positionSource === 'timetable' && d.history && store.get('predictShift', true) ? historyText(d).split(' (')[0]
    : d.positionSource === 'timetable' && f.ref.scheduleUrl ? t('schedule_only') : delayInfo(d.delaySeconds)?.text;
  const very = (d.delaySeconds || 0) >= 300;
  return `<section class="follow fc${store.get('largeFollow', false) ? ' large' : ''}" aria-live="polite">
    <div class="fc-head"><span class="fc-live${live ? ' on' : ''}"><i></i>${esc(t(live ? 'follow_live' : 'follow_timetable'))}</span>
      ${config.hub ? `<button class="fc-icon" data-eta aria-label="${esc(t(f.eta ? 'eta_sharing' : 'eta_share'))}">${SHARE_SVG}</button>` : ''}
      <button class="fc-icon" data-stop aria-label="${esc(t('unfollow'))}">${CLOSE_SVG}</button></div>
    <div class="fc-line"><span class="fc-plate">${esc(plateLine(f.ref.line, lineKind(f.ref.line)))}</span><span class="fc-dest">→ ${esc(d.destination)}</span></div>
    <div class="fc-count"><strong>${esc(big)}</strong><span>${esc(caption)}</span></div>
    ${pill ? `<span class="fc-pill${very ? ' very' : ''}">${esc(pill)}</span>` : ''}
    ${source ? `<p class="fc-note">${esc(source)}</p>` : ''}
    ${f.offlineSince ? `<p class="fc-note">${esc(t('p2p_offline', Math.max(0, Math.round((hubNow() - f.offlineSince) / 60000))))}</p>` : ''}
    ${away > 0 ? `<p class="fc-away">${esc(t(away === 1 ? 'follow_stops_away_1' : away < 5 ? 'follow_stops_away_few' : 'follow_stops_away', away))}</p>` : ''}
    ${!p.onBoard ? boardingHtml(d, p) : ''}
    ${fcTrack(d, p, live)}
    <div class="fc-ends"><span>${esc(p.boardingStopName || d.stops[start]?.name || '')}</span><span>${esc(p.alightStopName || d.destination)}</span></div>
    ${catchLine(d, p)}
    ${sub && p.onBoard ? `<p class="fc-note">${esc(sub)}</p>` : ''}
    ${f.nextLegs?.length ? `<ul class="fc-legs">${[
      f.toStop && f.arrives ? `<li><strong>${esc(t('journey_get_off', f.toStop, f.arrives))}</strong></li>` : '',
      ...f.nextLegs.map((l) => `<li>${esc(t('journey_next_leg', l.ref.line, [l.leaves && `${l.leaves} ${l.fromStop || ''}`.trim(), l.toStop && `${l.toStop} ${l.arrives || ''}`.trim()].filter(Boolean).join(' → ')))}</li>`),
    ].join('')}</ul>` : ''}
    ${f.note ? `<p class="fc-note">${esc(f.note)}</p>` : ''}
    ${actions ? `<div class="follow-actions">${actions}</div>` : ''}
    ${crowdHtml(d, p)}
    <label class="fc-push"><input type="checkbox" data-push ${f.pushId ? 'checked' : ''}> ${t('follow_push')}</label>
    ${othersHtml()}</section>`;
}

/** 2.20.0: before boarding, the platform big with a walk there, and the planner's price and payment warning. */
function boardingHtml(d, p) {
  const stop = d.stops[p.boardingIndex ?? -1];
  const platform = (stop?.platform || '').trim();
  const fare = plannedFare(follow.ref.line);
  if (platform && follow.loggedPlatform !== `${p.boardingIndex}|${platform}`) {
    follow.loggedPlatform = `${p.boardingIndex}|${platform}`;
    log('I', 'follow220', `platform at ${p.boardingStopName} (stop ${p.boardingIndex}): ${platform}`);
  }
  const walk = stop?.lat != null
    ? `<a class="fc-walk" href="https://www.google.com/maps/dir/?api=1&destination=${stop.lat},${stop.lon}&travelmode=walking" target="_blank" rel="noopener">${WALK_SVG}${esc(t('follow_walk_there'))}</a>` : '';
  return `${platform ? `<div class="fc-platform"><span class="fc-pf">${esc(t('platform', platform))}</span>${walk}</div>` : ''}
    ${fare?.price ? `<p class="fc-note">${esc(t('ticket_price', fare.price))}</p>` : ''}
    ${fare?.warning ? `<p class="fc-warn">${esc(fare.warning)} ${esc(t('ticket_buy_single'))}</p>` : ''}`;
}

/** Your part of the line as on Android: a dot per stop, your two stops bigger, the ridden part bright and the bus on it. */
function fcTrack(d, p, live) {
  const last = Math.max(1, d.stops.length - 1), start = Math.min(Math.max(p.boardingIndex ?? 0, 0), last - 1);
  const end = Math.min(Math.max(p.alightIndex ?? last, start + 1), last), hops = end - start;
  const pct = (i) => `${(Math.min(Math.max(i, 0), hops) / hops) * 100}%`;
  const at = p.position - start;
  return `<div class="fc-track" role="img" aria-label="${esc(p.currentStopName || p.nextStopName || '')}"><div class="fc-rail">
    <span class="fc-ridden" style="width:${pct(at)}"></span>
    ${hops <= 40 ? Array.from({ length: hops + 1 }, (_, i) => `<i class="${i === 0 || i === hops ? 'end' : ''}" style="left:${pct(i)}"></i>`).join('') : ''}
    <span class="fc-bus${live ? ' live' : ''}${at < 0 ? ' waiting' : ''}" style="left:${pct(at)}">${BUS_SVG}</span></div></div>`;
}

/** The other buses followed, each with when it leaves and a way to stop following it. */
function othersHtml() {
  if (!others.length) return '';
  return `<div class="also-following"><p class="section-label">${t('also_following')}</p><ul>${others.map((o, i) => {
    const legs = [o, ...(o.nextLegs || [])];
    const route = [o.fromStop || '', legs.at(-1).toStop || o.ref.destination || ''].filter(Boolean).map(readableStop).join(' → ');
    return `<li>${legs.slice(0, 3).map((l) => kindPlate(l.ref.line, lineKind(l.ref.line))).join('')}<span class="also-text">${esc(route)}<br><span class="hint small">${esc(t('follow_leaves', clock(o.leavesAt)))}</span></span>
      <button class="icon-btn" data-drop-other="${i}" aria-label="${esc(t('unfollow'))}">✕</button></li>`;
  }).join('')}</ul></div>`;
}

const MOOD_MINUTES = 8;
/**
 * EM-0121: the followed bus's card is alive like the Android one: the theme's colour, a neighbouring shade and a deeper
 * one drift into each other (~10 s each way). Late it turns orange (red from 5 minutes) and the drift slows, early it
 * turns teal and speeds up, more with each minute up to 8. EM-0127: mixed straight toward that colour (turning the
 * hue took a blue theme through purple, which read as nothing). Set on the slot (it stays while the card inside is
 * redrawn every second), so the colour glides (CSS @property) and the drift keeps its place (a delay from the clock).
 */
function paintFollow(el) {
  const d = follow && effectiveDetail(follow);
  el.classList.toggle('follow-alive', !!d?.stops?.length);
  if (!d?.stops?.length) return;
  const minutes = Math.round((d.delaySeconds || 0) / 60), tone = Math.max(-1, Math.min(1, minutes / MOOD_MINUTES));
  const target = minutes >= 5 ? '#E5332A' : minutes > 0 ? '#F07A1A' : '#13A89A';
  const share = tone ? Math.round(65 + 35 * Math.abs(tone)) : 0;
  const mood = `color-mix(in srgb, ${target} ${share}%, var(--accent))`;
  const speed = tone < 0 ? 1 - tone : 1 - 0.3 * tone, drift = 10 / speed;
  el.style.setProperty('--mood', mood);
  el.style.setProperty('--mood2', `color-mix(in srgb, ${target} ${Math.max(0, share - 15)}%, color-mix(in srgb, var(--accent) 80%, #fff))`);
  el.style.setProperty('--deep', `color-mix(in srgb, ${mood} 70%, #000)`);
  el.style.setProperty('--drift', `${drift.toFixed(2)}s`);
  el.style.setProperty('--drift-at', `${(-(hubNow() / 1000) % (2 * drift)).toFixed(2)}s`);
}

const slots = new Set();
export function renderFollowSlot(el) {
  if (!el) return;
  slots.add(el);
  el.innerHTML = followCardHtml();
  paintFollow(el);
  el.onclick = (e) => {
    const r = e.target.closest('[data-report]');
    if (r) return report(Number(r.dataset.report), !!r.dataset.leaving);
    const crowd = e.target.closest('[data-crowd]');
    if (crowd) return reportCrowd(Number(crowd.dataset.crowd));
    if (e.target.closest('[data-eta]')) return shareEta();
    if (e.target.closest('[data-stop]')) return stopFollow();
    const drop = e.target.closest('[data-drop-other]');
    if (drop) return dropOther(others[Number(drop.dataset.dropOther)]?.ref);
    // EM-0072: on foot or by car today, one tap.
    if (e.target.closest('[data-car]')) { store.set('catchCar', !store.get('catchCar', false)); drive.at = 0; return renderAllFollowSlots(); }
    // The whole card opens the bus with the whole journey (its own buttons, switches and the list of others aside), as on Android.
    if (follow && (e.target.closest('[data-open-trip]') || (e.target.closest('.follow') && !e.target.closest('button, a, input, label, .also-following')))) {
      return openTrip(follow.ref, { boardingPlatformIds: follow.boardingPlatformIds, alightOrder: follow.alightOrder });
    }
  };
  el.onchange = (e) => {
    if (!e.target.matches('[data-push]')) return;
    if (e.target.checked) subscribePush(false);
    else { api('/api/unfollow', { id: follow.pushId }); follow.pushId = null; saveFollow(); }
  };
}
function renderAllFollowSlots() {
  for (const el of slots) {
    if (!el.isConnected) { slots.delete(el); continue; }
    if (el.contains(document.activeElement) && document.activeElement.matches('input')) continue;
    el.innerHTML = followCardHtml();
    paintFollow(el);
  }
}

export function resumeFollow() {
  if (follow) followTick();
}
