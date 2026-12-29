// HK Bus Live iOS PWA v1.3.2 — Application Controller

import { BusRepository, Prefs } from './db.js';
import { BusMapController } from './map.js';
import {
  companyColors,
  companyDisplayName,
  escapeHtml,
  filterUpcomingEtas,
  formatDistance,
  formatEtaMinutes,
  formatHhMm,
  formatHhMmSs,
  formatMinutesShort,
} from './utils.js';

const repo = new BusRepository();

const state = {
  tab: 'home',
  lang: Prefs.getLanguage(),
  nowSec: Math.floor(Date.now() / 1000),
  installDismissed: Prefs.getBool('hkbus_install_dismissed'),

  // Home
  cards: [],
  homeEtas: new Map(),
  homeFailedIds: new Set(),
  homeRefreshError: null,
  homeRefreshing: false,
  homeEditing: false,
  homeLastUpdated: null,

  // Search
  searchQuery: '',
  searchFilter: null, // null | 'KMB' | 'CTB' | 'NLB'
  searchResults: [],
  searchSyncing: false,
  searchTimer: null,

  // Nearby
  nearbyRadius: 600,
  nearbyUserLoc: null,
  nearbyStops: [],
  nearbyExpandedKey: null,
  nearbyStopEtas: new Map(),
  nearbyLoadingKeys: new Set(),
  nearbyFailedKeys: new Set(),
  nearbyLoadingLoc: false,
  nearbyLoadingStops: false,
  nearbyMapMode: false,
  nearbyError: null,
  nearbyMap: null,
  nearbyMapFitted: false,

  // Detail
  detailOpen: false,
  detailCompany: 'KMB',
  detailRoute: '',
  detailServiceType: '',
  detailInitialBound: '',
  detailHighlightStopId: '',
  detailHighlightStopSeq: null,
  detailDirections: [],
  detailDirIdx: 0,
  detailLoading: false,
  detailRefreshing: false,
  detailError: null,
  detailMapMode: false,
  detailSelectedStopIdx: null,
  detailFocusLatLon: null,
  detailLastUpdated: null,
  detailRoadSegments: [],
  detailLoadingRoad: false,
  detailMap: null,
  detailEtaTimer: null,
  detailSheetTimer: null,
  detailMapFittedDir: null,
};

let toastTimer = null;

function isIosSafariNotStandalone() {
  const ua = navigator.userAgent || '';
  const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
  return isIos && !standalone;
}

function showToast(msg, ms = 2800) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

function stopLabel(s, lang) {
  return lang === 'TC' && s.nameTc ? s.nameTc : s.nameEn || s.nameTc;
}
function stopAlt(s, lang) {
  return lang === 'TC' ? s.nameEn : s.nameTc;
}
function cardStopLabel(c, lang) {
  return lang === 'TC' && c.stopNameTc ? c.stopNameTc : c.stopNameEn || c.stopNameTc;
}
function cardDestLabel(c, lang) {
  return lang === 'TC' && c.destTc ? c.destTc : c.destEn || c.destTc;
}
function routeOrigLabel(r, lang) {
  return lang === 'TC' && r.origTc ? r.origTc : r.origEn || r.origTc;
}
function routeDestLabel(r, lang) {
  return lang === 'TC' && r.destTc ? r.destTc : r.destEn || r.destTc;
}
function etaRemark(e, lang) {
  return lang === 'TC' && e.rmkTc ? e.rmkTc : e.rmkEn || e.rmkTc;
}

function renderEtaColumnHtml({ etas = [], note = '', loaded = false, failed = false, nowSec, lang }) {
  if (failed) {
    return `<div class="eta-col"><div class="eta-num text eta-amber">${lang === 'TC' ? '無法連線' : 'Offline'}</div></div>`;
  }
  if (!loaded) {
    return `<div class="eta-col"><div class="eta-num" style="color:var(--text-secondary)">--</div></div>`;
  }
  const upcoming = filterUpcomingEtas(etas, nowSec, 3);
  if (upcoming.length === 0) {
    const label = note || (lang === 'TC' ? '暫無班次' : 'No bus');
    return `<div class="eta-col"><div class="eta-note">${escapeHtml(label)}</div></div>`;
  }
  const first = upcoming[0];
  const diff = first.etaEpochSeconds - nowSec;
  const [num, unit] = formatMinutesShort(first.etaEpochSeconds, nowSec, lang);
  const cls = diff < 240 ? 'eta-green' : first.scheduled ? 'eta-amber' : '';
  const t1 = formatHhMm(first.etaEpochSeconds);
  const t2 = upcoming[1] ? formatHhMm(upcoming[1].etaEpochSeconds) : '';
  return `
    <div class="eta-col">
      <div class="eta-main-row">
        <span class="eta-num ${unit ? '' : 'text'} ${cls}">${escapeHtml(num)}</span>
        ${unit ? `<span class="eta-unit">${escapeHtml(unit)}</span>` : ''}
      </div>
      <div class="eta-times">
        <span class="${first.scheduled ? 'eta-amber' : ''}">${t1}</span>
        ${t2 ? `<span style="opacity:.75">${t2}</span>` : ''}
      </div>
    </div>
  `;
}

// ---- Language Sync ----

function applyStaticLabels() {
  const tc = state.lang === 'TC';
  const langChip = tc ? '繁 / EN' : 'EN / 繁';
  document.getElementById('home-lang-btn').textContent = langChip;
  document.getElementById('search-lang-btn').textContent = langChip;
  document.getElementById('nearby-lang-btn').textContent = langChip;
  document.getElementById('home-title').textContent = tc ? '香港巴士到站' : 'HK Bus Live';
  document.getElementById('search-title').textContent = tc ? '搜尋全港路線' : 'Search Routes';
  document.getElementById('nearby-title').textContent = tc ? '附近車站' : 'Nearby Stops';
  document.getElementById('search-input').placeholder = tc
    ? '輸入路線號（如 8P、A25、1M）或目的地...'
    : 'Route number (8P, A25, 1M) or destination...';
  document.querySelector('[data-label="tab-home"]').textContent = tc ? '主頁' : 'Home';
  document.querySelector('[data-label="tab-search"]').textContent = tc ? '搜尋' : 'Search';
  document.querySelector('[data-label="tab-nearby"]').textContent = tc ? '附近' : 'Nearby';
  document.documentElement.lang = tc ? 'zh-Hant' : 'en';
}

function toggleLanguage() {
  state.lang = state.lang === 'TC' ? 'EN' : 'TC';
  Prefs.setLanguage(state.lang);
  applyStaticLabels();
  state.nearbyMap?.setLanguage(state.lang);
  state.detailMap?.setLanguage(state.lang);
  renderCurrentView();
  if (state.detailOpen) {
    renderDetail();
    if (state.detailSelectedStopIdx != null) renderStopSheet();
  }
}

// ---- Tab Switching ----

function switchTab(tab) {
  state.tab = tab;
  document.getElementById('view-home').classList.toggle('hidden', tab !== 'home');
  document.getElementById('view-search').classList.toggle('hidden', tab !== 'search');
  document.getElementById('view-nearby').classList.toggle('hidden', tab !== 'nearby');
  document.querySelectorAll('.tab-btn').forEach((b) => {
    b.classList.toggle('active', b.getAttribute('data-tab') === tab);
  });
  if (tab === 'search') {
    ensureSearchLoaded();
  } else if (tab === 'nearby') {
    renderNearby();
    if (!state.nearbyUserLoc && !state.nearbyLoadingLoc) {
      requestLocationAndSearch();
    }
    state.nearbyMap?.invalidateSize();
  } else {
    renderHome();
  }
}

function renderCurrentView() {
  if (state.tab === 'home') renderHome();
  else if (state.tab === 'search') renderSearch();
  else renderNearby();
}

// ---- HOME ----

async function loadHomeCards() {
  state.cards = await repo.getPinnedCards();
  renderHome();
}

async function refreshHomeNow() {
  if (state.homeRefreshing) return;
  state.homeRefreshing = true;
  document.getElementById('home-progress').classList.add('active');
  try {
    const res = await repo.refreshAllPinnedCardsDetailed(state.lang);
    state.cards = res.cards;
    const activeIds = new Set(res.cards.map((c) => c.id));
    const merged = new Map();
    for (const [k, v] of state.homeEtas.entries()) {
      if (activeIds.has(k)) merged.set(k, v);
    }
    for (const [k, v] of res.results.entries()) merged.set(k, v);
    state.homeEtas = merged;
    state.homeFailedIds = res.failedCardIds;
    if (res.results.size > 0 || res.failedCardIds.size === 0) {
      state.homeLastUpdated = Math.floor(Date.now() / 1000);
    }
    if (res.failedCardIds.size === 0) {
      state.homeRefreshError = null;
    } else if (res.results.size === 0) {
      state.homeRefreshError =
        state.lang === 'TC' ? '無法更新到站時間，請檢查網絡連線' : 'Unable to refresh ETAs. Check connection.';
    } else {
      state.homeRefreshError =
        state.lang === 'TC'
          ? '部分路線暫時無法更新，顯示上次成功資料'
          : 'Some routes failed to update; showing cached times.';
    }
  } catch {
    state.homeRefreshError =
      state.lang === 'TC' ? '無法更新到站時間，請檢查網絡連線' : 'Unable to refresh ETAs. Check connection.';
  } finally {
    state.homeRefreshing = false;
    document.getElementById('home-progress').classList.remove('active');
    renderHome();
  }
}

function renderHomeHeaderSub() {
  const tc = state.lang === 'TC';
  let sub = formatHhMm(state.nowSec);
  if (state.homeLastUpdated) {
    sub += (tc ? ' · 已更新 ' : ' · Updated ') + formatHhMmSs(state.homeLastUpdated);
  }
  document.getElementById('home-sub').textContent = sub;
}

function renderHome() {
  const tc = state.lang === 'TC';
  renderHomeHeaderSub();
  document.getElementById('home-edit-btn').classList.toggle('active', state.homeEditing);

  const container = document.getElementById('home-content');
  let html = '';

  if (isIosSafariNotStandalone() && !state.installDismissed) {
    html += `
      <div class="banner install">
        <span>${
          tc
            ? '💡 免 App Store 安裝：點 Safari 下方「分享」→「加入主畫面」，即可像原生 App 全螢幕使用。'
            : '💡 Tap Safari Share → "Add to Home Screen" to install permanently without the App Store.'
        }</span>
        <button class="banner-btn" type="button" data-action="dismiss-install">${tc ? '知道了' : 'OK'}</button>
      </div>
    `;
  }

  if (state.homeRefreshError) {
    html += `
      <div class="banner warn">
        <span>${escapeHtml(state.homeRefreshError)}</span>
        <button class="banner-btn" type="button" data-action="home-retry">${tc ? '重試' : 'Retry'}</button>
      </div>
    `;
  }

  if (state.cards.length === 0) {
    html += `
      <div class="center-state">
        <div style="font-size:17px;font-weight:700;">${tc ? '尚未收藏任何巴士路線' : 'No pinned bus routes yet'}</div>
        <p>${
          tc
            ? '搜尋九巴、城巴或新大嶼山巴士路線並釘選車站，即可在主頁即時查看。'
            : 'Search KMB, Citybus, or NLB routes and pin your stop to view live ETAs here.'
        }</p>
        <button class="btn-primary" type="button" data-action="go-search">${tc ? '＋ 新增收藏路線' : '+ Add Bus Route'}</button>
      </div>
    `;
    container.innerHTML = html;
    bindHomeEvents(container);
    return;
  }

  html += '<div class="card-list">';
  state.cards.forEach((card, idx) => {
    const etaRes = state.homeEtas.get(card.id) || null;
    const isFailed = !etaRes && state.homeFailedIds.has(card.id);
    const badgeLong = card.route.length > 4 ? 'long' : '';
    const destText = (tc ? '往 ' : 'To ') + cardDestLabel(card, state.lang);
    const stopText = cardStopLabel(card, state.lang);
    const note = etaRes ? (tc ? etaRes.noteTc : etaRes.noteEn) : '';

    html += `
      <div class="card ${state.homeEditing ? '' : 'clickable'}" data-card-id="${card.id}">
        <div class="pin-row">
          <div class="pin-badge-col">
            <span class="route-badge ${card.company} ${badgeLong}">${escapeHtml(card.route)}</span>
            <span class="company-pill ${card.company}">${escapeHtml(companyDisplayName(card.company, state.lang))}</span>
          </div>
          <div class="pin-info">
            <div class="pin-dest">${escapeHtml(destText)}</div>
            <div class="pin-stop">${escapeHtml(stopText)}</div>
          </div>
          ${
            state.homeEditing
              ? `
            <div class="edit-actions">
              <button class="icon-btn" type="button" data-move-up="${card.id}" ${idx === 0 ? 'disabled' : ''} aria-label="Move up">↑</button>
              <button class="icon-btn" type="button" data-move-down="${card.id}" ${idx === state.cards.length - 1 ? 'disabled' : ''} aria-label="Move down">↓</button>
              <button class="icon-btn eta-danger" type="button" data-remove="${card.id}" aria-label="Remove">✕</button>
            </div>`
              : renderEtaColumnHtml({
                  etas: etaRes?.etas || [],
                  note,
                  loaded: Boolean(etaRes),
                  failed: isFailed,
                  nowSec: state.nowSec,
                  lang: state.lang,
                })
          }
        </div>
      </div>
    `;
  });
  html += '</div>';
  html += `<button class="btn-outline btn-full" type="button" data-action="go-search">${tc ? '＋ 搜尋並新增收藏路線' : '+ Search & Add Route'}</button>`;

  container.innerHTML = html;
  bindHomeEvents(container);
}

function bindHomeEvents(container) {
  container.querySelector('[data-action="dismiss-install"]')?.addEventListener('click', () => {
    state.installDismissed = true;
    Prefs.setBool('hkbus_install_dismissed', true);
    renderHome();
  });
  container.querySelector('[data-action="home-retry"]')?.addEventListener('click', () => refreshHomeNow());
  container.querySelectorAll('[data-action="go-search"]').forEach((b) =>
    b.addEventListener('click', () => switchTab('search'))
  );
  container.querySelectorAll('[data-move-up]').forEach((b) =>
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      await repo.movePinnedCard(Number(b.getAttribute('data-move-up')), true);
      await loadHomeCards();
    })
  );
  container.querySelectorAll('[data-move-down]').forEach((b) =>
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      await repo.movePinnedCard(Number(b.getAttribute('data-move-down')), false);
      await loadHomeCards();
    })
  );
  container.querySelectorAll('[data-remove]').forEach((b) =>
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      await repo.removePinnedCard(Number(b.getAttribute('data-remove')));
      await loadHomeCards();
    })
  );
  if (!state.homeEditing) {
    container.querySelectorAll('[data-card-id]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = Number(el.getAttribute('data-card-id'));
        const card = state.cards.find((c) => c.id === id);
        if (card) {
          openRouteDetail({
            company: card.company,
            route: card.route,
            serviceType: card.serviceType,
            initialBound: card.bound,
            highlightStopId: card.stopId,
            highlightStopSeq: card.stopSeq ?? null,
          });
        }
      });
    });
  }
}

// ---- SEARCH ----

async function ensureSearchLoaded() {
  if (state.searchResults.length > 0 || state.searchSyncing) {
    renderSearch();
    return;
  }
  state.searchSyncing = true;
  renderSearch();
  try {
    await repo.ensureRouteCatalog(false);
    await runSearchNow();
  } finally {
    state.searchSyncing = false;
    renderSearch();
  }
}

async function runSearchNow() {
  state.searchResults = await repo.searchRoutes(state.searchQuery, state.searchFilter);
  renderSearch();
}

async function forceRefreshSearchCatalog() {
  if (state.searchSyncing) return;
  state.searchSyncing = true;
  renderSearch();
  try {
    const res = await repo.forceRefreshAllBusData();
    await runSearchNow();
    const tc = state.lang === 'TC';
    if (res.allOk) {
      showToast(tc ? '已更新全港路線、車站與馬路資料（收藏已保留）' : 'Updated all routes, stops & road maps (favorites kept)');
    } else if (res.routesOk) {
      showToast(tc ? '已更新路線目錄，部分附加資料暫時未能連線' : 'Updated routes; some auxiliary data could not be synced');
    } else {
      showToast(tc ? '無法連線更新，已保留原有離線資料' : 'Refresh failed — kept existing cached data');
    }
  } finally {
    state.searchSyncing = false;
    renderSearch();
  }
}

function renderSearch() {
  const tc = state.lang === 'TC';
  document.getElementById('search-progress').classList.toggle('active', state.searchSyncing);
  document.getElementById('search-sync-btn').disabled = state.searchSyncing;
  document.getElementById('search-clear-btn').classList.toggle('hidden', !state.searchQuery);

  const chipsEl = document.getElementById('search-chips');
  const filters = [
    { id: '', label: tc ? '全部' : 'All' },
    { id: 'KMB', label: tc ? '九巴 / 龍運' : 'KMB / LWB' },
    { id: 'CTB', label: tc ? '城巴' : 'Citybus' },
    { id: 'NLB', label: tc ? '新大嶼山巴士' : 'NLB' },
  ];
  chipsEl.innerHTML = filters
    .map(
      (f) =>
        `<button class="chip ${(state.searchFilter || '') === f.id ? 'active' : ''}" type="button" data-filter="${f.id}">${f.label}</button>`
    )
    .join('');
  chipsEl.querySelectorAll('[data-filter]').forEach((b) => {
    b.addEventListener('click', () => {
      const val = b.getAttribute('data-filter');
      state.searchFilter = val || null;
      runSearchNow();
    });
  });

  const container = document.getElementById('search-content');
  if (state.searchResults.length === 0) {
    if (state.searchSyncing) {
      container.innerHTML = `<div class="center-state"><div class="spinner"></div><p>${
        tc ? '正在同步九巴、城巴及嶼巴路線...' : 'Syncing HK bus routes...'
      }</p></div>`;
    } else {
      container.innerHTML = `<div class="center-state"><p>${
        tc ? '找不到相符路線，可試試其他關鍵字或按右上角重整。' : 'No matching routes found.'
      }</p></div>`;
    }
    return;
  }

  // Cap initial DOM nodes to 150 for snappy 60fps scrolling on iPhone
  const visible = state.searchResults.slice(0, 150);
  const moreCount = state.searchResults.length - visible.length;
  let html = '<div class="card-list">';
  visible.forEach((r, idx) => {
    const longCls = r.route.length > 4 ? 'long' : '';
    html += `
      <div class="card clickable" data-route-idx="${idx}" style="padding:11px 12px;">
        <div class="search-row">
          <span class="route-badge sm ${r.company} ${longCls}">${escapeHtml(r.route)}</span>
          <div class="search-row-info">
            <div class="search-row-top">
              <span class="search-dest">${escapeHtml((tc ? '往 ' : 'To ') + routeDestLabel(r, state.lang))}</span>
              <span class="company-pill ${r.company}">${escapeHtml(companyDisplayName(r.company, state.lang))}</span>
            </div>
            <div class="search-orig">${escapeHtml((tc ? '由 ' : 'From ') + routeOrigLabel(r, state.lang))}</div>
          </div>
        </div>
      </div>
    `;
  });
  html += '</div>';
  if (moreCount > 0) {
    html += `<div style="text-align:center;font-size:12px;color:var(--text-secondary);padding:12px 0;">${
      tc ? `另有 ${moreCount} 條路線，請輸入更精確關鍵字篩選` : `${moreCount} more routes — type to filter`
    }</div>`;
  }
  container.innerHTML = html;
  container.querySelectorAll('[data-route-idx]').forEach((el) => {
    el.addEventListener('click', () => {
      const r = visible[Number(el.getAttribute('data-route-idx'))];
      if (r) {
        openRouteDetail({
          company: r.company,
          route: r.route,
          serviceType: r.serviceType,
          initialBound: r.bound,
        });
      }
    });
  });
}

// ---- NEARBY ----

function stopKey(stop) {
  return `${stop.company}_${stop.stopId}`;
}

function requestLocationAndSearch() {
  const tc = state.lang === 'TC';
  if (!navigator.geolocation) {
    state.nearbyError = tc ? '此瀏覽器不支援 GPS 定位' : 'Geolocation not supported';
    renderNearby();
    return;
  }
  state.nearbyLoadingLoc = true;
  state.nearbyError = null;
  renderNearby();

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      state.nearbyLoadingLoc = false;
      state.nearbyUserLoc = [pos.coords.latitude, pos.coords.longitude];
      state.nearbyMapFitted = false;
      loadNearbyStops();
    },
    (err) => {
      state.nearbyLoadingLoc = false;
      if (err.code === 1) {
        state.nearbyError = tc
          ? '定位權限被拒。請到 iPhone「設定 → 隱私權與安全性 → 定位服務 → Safari 網站」開啟「使用 App 期間」。'
          : 'Location denied. Enable in iPhone Settings → Privacy & Security → Location Services → Safari Websites.';
      } else {
        state.nearbyError = tc ? '未能取得目前位置，請確認已開啟定位服務' : 'Unable to obtain current location';
      }
      renderNearby();
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 }
  );
}

async function loadNearbyStops() {
  if (!state.nearbyUserLoc) return;
  const [lat, lon] = state.nearbyUserLoc;
  state.nearbyLoadingStops = true;
  renderNearby();
  try {
    await repo.ensureRouteCatalog(false);
    state.nearbyStops = await repo.findNearbyStops(lat, lon, state.nearbyRadius);
  } catch {
    state.nearbyError = state.lang === 'TC' ? '下載車站資料失敗，請檢查網絡連線' : 'Failed to load bus stops';
  } finally {
    state.nearbyLoadingStops = false;
    renderNearby();
  }
}

async function toggleExpandNearbyStop(stop) {
  const key = stopKey(stop);
  if (state.nearbyExpandedKey === key) {
    state.nearbyExpandedKey = null;
    renderNearby();
    return;
  }
  state.nearbyExpandedKey = key;
  await refreshNearbyStopEtas(stop);
}

async function refreshNearbyStopEtas(stop) {
  const key = stopKey(stop);
  state.nearbyLoadingKeys.add(key);
  state.nearbyFailedKeys.delete(key);
  renderNearby();
  try {
    const res = await repo.fetchNearbyStopEtas(stop, state.lang);
    if (res.failed) {
      state.nearbyFailedKeys.add(key);
    } else {
      state.nearbyStopEtas.set(key, res.routes);
      state.nearbyFailedKeys.delete(key);
    }
  } catch {
    state.nearbyFailedKeys.add(key);
  } finally {
    state.nearbyLoadingKeys.delete(key);
    renderNearby();
  }
}

function buildNearbyStopCardInner(res, expanded) {
  const tc = state.lang === 'TC';
  const key = stopKey(res.stop);
  const loading = state.nearbyLoadingKeys.has(key);
  const failed = state.nearbyFailedKeys.has(key);
  const routes = state.nearbyStopEtas.get(key) || [];

  let bodyHtml = '';
  if (expanded) {
    bodyHtml += '<div class="nearby-body">';
    if (loading) {
      bodyHtml += '<div style="display:flex;justify-content:center;padding:16px;"><div class="spinner"></div></div>';
    } else if (failed) {
      bodyHtml += `
        <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 14px;gap:8px;">
          <span style="font-size:12px;color:var(--eta-amber);">${
            tc ? '無法取得即時班次，請檢查網絡連線' : 'Failed to load departures. Check connection.'
          }</span>
          <button class="banner-btn" type="button" data-nearby-retry="${escapeHtml(key)}">${tc ? '重試' : 'Retry'}</button>
        </div>
      `;
    } else if (routes.length === 0) {
      bodyHtml += `<div style="padding:12px 14px;font-size:12px;color:var(--text-secondary);">${
        tc ? '暫無此站即時路線班次' : 'No live departures found at this stop.'
      }</div>`;
    } else {
      routes.forEach((r, idx) => {
        const longCls = r.route.length > 4 ? 'long' : '';
        bodyHtml += `
          <div class="nearby-route-row" data-nearby-open="${escapeHtml(key)}|${idx}">
            <span class="route-badge sm ${r.company} ${longCls}">${escapeHtml(r.route)}</span>
            <span class="nearby-route-dest">${escapeHtml((tc ? '往 ' : 'To ') + routeDestLabel(r, state.lang))}</span>
            ${renderEtaColumnHtml({
              etas: r.etas,
              note: '',
              loaded: true,
              failed: false,
              nowSec: state.nowSec,
              lang: state.lang,
            })}
          </div>
        `;
      });
    }
    bodyHtml += '</div>';
  }

  return `
    <div class="nearby-header" data-nearby-toggle="${escapeHtml(key)}">
      <div class="nearby-meta">
        <div class="nearby-name">${escapeHtml(stopLabel(res.stop, state.lang))}</div>
        <div class="nearby-sub">
          <span class="company-pill ${res.stop.company}">${escapeHtml(companyDisplayName(res.stop.company, state.lang))}</span>
          <span>${escapeHtml(formatDistance(res.distanceMeters, state.lang))}</span>
        </div>
      </div>
      <span style="color:var(--text-secondary);font-size:16px;">${expanded ? '⌃' : '⌄'}</span>
    </div>
    ${bodyHtml}
  `;
}

function bindNearbyCardEvents(root) {
  root.querySelectorAll('[data-nearby-toggle]').forEach((el) => {
    el.addEventListener('click', () => {
      const k = el.getAttribute('data-nearby-toggle');
      const res = state.nearbyStops.find((s) => stopKey(s.stop) === k);
      if (res) toggleExpandNearbyStop(res.stop);
    });
  });
  root.querySelectorAll('[data-nearby-retry]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const k = el.getAttribute('data-nearby-retry');
      const res = state.nearbyStops.find((s) => stopKey(s.stop) === k);
      if (res) refreshNearbyStopEtas(res.stop);
    });
  });
  root.querySelectorAll('[data-nearby-open]').forEach((el) => {
    el.addEventListener('click', () => {
      const [k, idxStr] = el.getAttribute('data-nearby-open').split('|');
      const res = state.nearbyStops.find((s) => stopKey(s.stop) === k);
      const r = state.nearbyStopEtas.get(k)?.[Number(idxStr)];
      if (res && r) {
        openRouteDetail({
          company: r.company,
          route: r.route,
          serviceType: r.serviceType,
          initialBound: r.bound,
          highlightStopId: res.stop.stopId,
        });
      }
    });
  });
}

function renderNearby() {
  const tc = state.lang === 'TC';
  const rChips = document.getElementById('nearby-radius-chips');
  rChips.innerHTML = [
    { m: 300, label: '300 m' },
    { m: 600, label: '600 m' },
    { m: 1000, label: '1 km' },
  ]
    .map(
      (it) => `<button class="chip ${state.nearbyRadius === it.m ? 'active' : ''}" type="button" data-radius="${it.m}">${it.label}</button>`
    )
    .join('');
  rChips.querySelectorAll('[data-radius]').forEach((b) => {
    b.addEventListener('click', () => {
      state.nearbyRadius = Number(b.getAttribute('data-radius'));
      state.nearbyMapFitted = false;
      if (state.nearbyUserLoc) loadNearbyStops();
      else renderNearby();
    });
  });

  document.getElementById('nearby-progress').classList.toggle('active', state.nearbyLoadingLoc || state.nearbyLoadingStops);
  document.getElementById('nearby-map-btn').classList.toggle('active', state.nearbyMapMode);

  const errEl = document.getElementById('nearby-error');
  if (state.nearbyError) {
    errEl.innerHTML = `<span>${escapeHtml(state.nearbyError)}</span><button class="banner-btn" type="button" data-action="nearby-reloc">${tc ? '重試' : 'Retry'}</button>`;
    errEl.classList.remove('hidden');
    errEl.querySelector('[data-action="nearby-reloc"]')?.addEventListener('click', () => requestLocationAndSearch());
  } else {
    errEl.classList.add('hidden');
  }

  const listWrap = document.getElementById('nearby-list-wrap');
  const mapWrap = document.getElementById('nearby-map-wrap');
  const mapSheet = document.getElementById('nearby-map-sheet');

  if (state.nearbyMapMode) {
    listWrap.classList.add('hidden');
    mapWrap.classList.remove('hidden');
    if (!state.nearbyMap) {
      state.nearbyMap = new BusMapController(mapWrap, {
        lang: state.lang,
        onLocateClick: () => requestLocationAndSearch(),
        onPinClick: (pin) => {
          const res = state.nearbyStops.find((s) => stopKey(s.stop) === pin.id);
          if (res) toggleExpandNearbyStop(res.stop);
        },
      });
    }
    const pins = state.nearbyStops
      .filter((r) => r.stop.lat != null && r.stop.lon != null)
      .map((r) => ({
        id: stopKey(r.stop),
        title: stopLabel(r.stop, state.lang),
        snippet: `${companyDisplayName(r.stop.company, state.lang)} · ${formatDistance(r.distanceMeters, state.lang)}`,
        lat: r.stop.lat,
        lon: r.stop.lon,
        color: companyColors(r.stop.company).bg,
        isHighlighted: stopKey(r.stop) === state.nearbyExpandedKey,
      }));
    state.nearbyMap.update({
      pins,
      drawPolyline: false,
      userLocation: state.nearbyUserLoc,
      autoFit: !state.nearbyMapFitted,
    });
    if (pins.length > 0 || state.nearbyUserLoc) state.nearbyMapFitted = true;
    state.nearbyMap.invalidateSize();

    const selectedRes = state.nearbyStops.find((s) => stopKey(s.stop) === state.nearbyExpandedKey);
    if (selectedRes) {
      mapSheet.innerHTML = buildNearbyStopCardInner(selectedRes, true);
      mapSheet.classList.remove('hidden');
      bindNearbyCardEvents(mapSheet);
    } else {
      mapSheet.classList.add('hidden');
    }
    return;
  }

  mapWrap.classList.add('hidden');
  mapSheet.classList.add('hidden');
  listWrap.classList.remove('hidden');

  if (!state.nearbyUserLoc && !state.nearbyLoadingLoc) {
    listWrap.innerHTML = `
      <div class="center-state">
        <div style="font-size:17px;font-weight:700;">${tc ? '需要定位權限尋找附近巴士站' : 'Location needed to find nearby stops'}</div>
        <p>${
          tc
            ? '座標僅在本機計算距離，不會上傳你的位置資料。第一次使用請允許 Safari 存取位置。'
            : 'Your coordinates stay on your device to compute distances to nearby stops.'
        }</p>
        <button class="btn-primary" type="button" data-action="nearby-grant">${tc ? '取得目前位置' : 'Get Current Location'}</button>
      </div>
    `;
    listWrap.querySelector('[data-action="nearby-grant"]')?.addEventListener('click', () => requestLocationAndSearch());
    return;
  }

  if (state.nearbyStops.length === 0 && !state.nearbyLoadingLoc && !state.nearbyLoadingStops) {
    listWrap.innerHTML = `<div class="center-state"><p>${
      tc ? '附近範圍內找不到車站，可嘗試擴大搜尋半徑或重新定位。' : 'No bus stops found nearby. Try increasing the radius.'
    }</p></div>`;
    return;
  }

  let html = '<div class="card-list">';
  for (const res of state.nearbyStops) {
    const expanded = stopKey(res.stop) === state.nearbyExpandedKey;
    html += `<div class="card nearby-card">${buildNearbyStopCardInner(res, expanded)}</div>`;
  }
  html += '</div>';
  listWrap.innerHTML = html;
  bindNearbyCardEvents(listWrap);
}

// ---- ROUTE DETAIL ----

async function openRouteDetail({ company, route, serviceType, initialBound, highlightStopId = '', highlightStopSeq = null }) {
  state.detailOpen = true;
  state.detailCompany = company;
  state.detailRoute = route;
  state.detailServiceType = serviceType || '';
  state.detailInitialBound = initialBound || '';
  state.detailHighlightStopId = highlightStopId || '';
  state.detailHighlightStopSeq = highlightStopSeq;
  state.detailDirections = [];
  state.detailDirIdx = 0;
  state.detailLoading = true;
  state.detailError = null;
  state.detailMapMode = false;
  state.detailSelectedStopIdx = null;
  state.detailFocusLatLon = null;
  state.detailLastUpdated = null;
  state.detailRoadSegments = [];
  state.detailLoadingRoad = false;
  state.detailMapFittedDir = null;

  const view = document.getElementById('view-detail');
  view.classList.remove('slide-out');
  view.setAttribute('aria-hidden', 'false');
  renderDetail();

  try {
    const dirs = await repo.loadRouteDirections(company, route, state.detailServiceType);
    state.detailDirections = dirs;
    if (dirs.length === 0) {
      state.detailError = state.lang === 'TC' ? '無法載入此路線車站資料，請稍後再試。' : 'Unable to load stops for this route.';
      return;
    }
    const targetIdx = dirs.findIndex((d) => d.bound === state.detailInitialBound);
    state.detailDirIdx = targetIdx >= 0 ? targetIdx : 0;
    state.detailLoading = false;
    renderDetail();

    // Scroll to exact stopSeq if provided
    if (state.detailHighlightStopId) {
      const stops = dirs[state.detailDirIdx].stops;
      let idx = -1;
      if (state.detailHighlightStopSeq != null) {
        idx = stops.findIndex((s) => s.stop.stopId === state.detailHighlightStopId && s.seq === state.detailHighlightStopSeq);
      }
      if (idx < 0) idx = stops.findIndex((s) => s.stop.stopId === state.detailHighlightStopId);
      if (idx >= 0) {
        setTimeout(() => {
          const el = document.querySelector(`[data-tl-idx="${idx}"]`);
          el?.scrollIntoView({ block: 'center' });
        }, 120);
      }
    }

    startDetailEtaLoop();
    loadDetailRoadGeometry();
  } catch (e) {
    state.detailError = e.message || 'Error';
  } finally {
    state.detailLoading = false;
    renderDetail();
  }
}

function closeRouteDetail() {
  state.detailOpen = false;
  clearInterval(state.detailEtaTimer);
  clearInterval(state.detailSheetTimer);
  state.detailSelectedStopIdx = null;
  document.getElementById('stop-sheet-backdrop').classList.add('hidden');
  const view = document.getElementById('view-detail');
  view.classList.add('slide-out');
  view.setAttribute('aria-hidden', 'true');
  if (state.detailMap) {
    state.detailMap.destroy();
    state.detailMap = null;
  }
  loadHomeCards();
}

function startDetailEtaLoop() {
  clearInterval(state.detailEtaTimer);
  refreshDetailEtasNow();
  state.detailEtaTimer = setInterval(() => {
    if (state.detailOpen) refreshDetailEtasNow();
  }, 30000);
}

async function refreshDetailEtasNow() {
  const dirIdx = state.detailDirIdx;
  const dir = state.detailDirections[dirIdx];
  if (!dir || state.detailRefreshing) return;
  state.detailRefreshing = true;
  document.getElementById('detail-progress').classList.add('active');

  try {
    if (state.detailCompany === 'KMB') {
      const etaMap = await repo.fetchKmbRouteAllEtas(state.detailRoute, state.detailServiceType).catch(() => null);
      if (etaMap) {
        for (const d of state.detailDirections) {
          d.stops = d.stops.map((item) => {
            const res = etaMap.get(`${d.bound}|${item.seq}`);
            return res
              ? { ...item, etas: res.etas, noteEn: res.noteEn, noteTc: res.noteTc, loaded: true }
              : { ...item, etas: [], noteEn: '', noteTc: '', loaded: true };
          });
        }
        state.detailLastUpdated = Math.floor(Date.now() / 1000);
        renderDetail();
        if (state.detailSelectedStopIdx != null) renderStopSheet();
      }
    } else {
      // Prioritize highlighted stop & surrounding stops first for CTB/NLB
      const total = dir.stops.length;
      const hiIdx = state.detailHighlightStopId
        ? Math.max(0, dir.stops.findIndex((s) => s.stop.stopId === state.detailHighlightStopId && (state.detailHighlightStopSeq == null || s.seq === state.detailHighlightStopSeq)))
        : 0;
      const start = Math.max(0, hiIdx - 4);
      const end = Math.min(total - 1, hiIdx + 8);
      const ordered = [];
      for (let i = start; i <= end; i++) ordered.push(i);
      for (let i = 0; i < total; i++) if (i < start || i > end) ordered.push(i);

      for (let p = 0; p < ordered.length; p += 6) {
        if (!state.detailOpen || state.detailDirIdx !== dirIdx) return;
        const batch = ordered.slice(p, p + 6);
        const fetched = await Promise.all(
          batch.map(async (idx) => {
            const item = dir.stops[idx];
            const res = await repo
              .fetchSingleStopEta(
                state.detailCompany,
                state.detailRoute,
                state.detailServiceType,
                dir.bound,
                item.stop.stopId,
                item.seq,
                state.lang
              )
              .catch(() => null);
            return [idx, res];
          })
        );
        const curDir = state.detailDirections[dirIdx];
        if (!curDir) return;
        for (const [idx, res] of fetched) {
          if (res && curDir.stops[idx]) {
            curDir.stops[idx] = { ...curDir.stops[idx], etas: res.etas, noteEn: res.noteEn, noteTc: res.noteTc, loaded: true };
          }
        }
        renderDetail();
        if (state.detailSelectedStopIdx != null) renderStopSheet();
      }
      state.detailLastUpdated = Math.floor(Date.now() / 1000);
      renderDetail();
    }
  } finally {
    state.detailRefreshing = false;
    document.getElementById('detail-progress').classList.remove('active');
  }
}

async function loadDetailRoadGeometry() {
  const dirIdx = state.detailDirIdx;
  const dir = state.detailDirections[dirIdx];
  if (!dir) return;
  const stopCoords = dir.stops
    .filter((s) => s.stop.lat != null && s.stop.lon != null)
    .map((s) => [s.stop.lat, s.stop.lon]);

  state.detailRoadSegments = [];
  state.detailLoadingRoad = true;
  state.detailMap?.setLoadingLine(true);

  try {
    const geom = await repo.loadRouteRoadGeometry(
      state.detailCompany,
      state.detailRoute,
      state.detailServiceType,
      dir.bound,
      stopCoords
    );
    if (state.detailDirIdx === dirIdx) {
      state.detailRoadSegments = geom.segments;
      if (state.detailMapMode) renderDetailMap();
    }
  } finally {
    if (state.detailDirIdx === dirIdx) {
      state.detailLoadingRoad = false;
      state.detailMap?.setLoadingLine(false);
    }
  }
}

function getPinnedCardForCurrentRoute() {
  return state.cards.find(
    (c) =>
      c.company === state.detailCompany &&
      c.route === state.detailRoute &&
      (c.serviceType || '') === (state.detailServiceType || '')
  );
}

function isStopPinnedInDir(item, bound) {
  const p = getPinnedCardForCurrentRoute();
  if (!p) return false;
  return item.stop.stopId === p.stopId && bound === p.bound && (p.stopSeq == null || item.seq === p.stopSeq);
}

function renderDetail() {
  const tc = state.lang === 'TC';
  const dir = state.detailDirections[state.detailDirIdx] || null;
  const badge = document.getElementById('detail-badge');
  badge.className = `route-badge sm ${state.detailCompany} ${state.detailRoute.length > 4 ? 'long' : ''}`;
  badge.textContent = state.detailRoute;

  document.getElementById('detail-title').textContent = dir
    ? (tc ? '往 ' : 'To ') + (tc ? dir.destTc || dir.destEn : dir.destEn || dir.destTc)
    : companyDisplayName(state.detailCompany, state.lang);

  const subParts = [];
  if (dir?.stops?.length) subParts.push(tc ? `${dir.stops.length} 個站` : `${dir.stops.length} stops`);
  if (state.detailLastUpdated) subParts.push(formatHhMmSs(state.detailLastUpdated));
  document.getElementById('detail-sub').textContent = subParts.join(' · ');

  document.getElementById('detail-swap-btn').classList.toggle('hidden', state.detailDirections.length <= 1);
  document.getElementById('detail-map-btn').classList.toggle('active', state.detailMapMode);

  const listWrap = document.getElementById('detail-list-wrap');
  const mapWrap = document.getElementById('detail-map-wrap');

  if (state.detailLoading) {
    mapWrap.classList.add('hidden');
    listWrap.classList.remove('hidden');
    listWrap.innerHTML = `<div class="center-state"><div class="spinner"></div><p>${
      tc ? '正在載入車站資料...' : 'Loading route stops...'
    }</p></div>`;
    return;
  }

  if (state.detailError || !dir) {
    mapWrap.classList.add('hidden');
    listWrap.classList.remove('hidden');
    listWrap.innerHTML = `<div class="center-state"><p>${escapeHtml(state.detailError || 'No data')}</p><button class="btn-primary" type="button" data-action="detail-retry">${
      tc ? '重試' : 'Retry'
    }</button></div>`;
    listWrap.querySelector('[data-action="detail-retry"]')?.addEventListener('click', () =>
      openRouteDetail({
        company: state.detailCompany,
        route: state.detailRoute,
        serviceType: state.detailServiceType,
        initialBound: state.detailInitialBound,
        highlightStopId: state.detailHighlightStopId,
        highlightStopSeq: state.detailHighlightStopSeq,
      })
    );
    return;
  }

  if (state.detailMapMode) {
    listWrap.classList.add('hidden');
    mapWrap.classList.remove('hidden');
    renderDetailMap();
    return;
  }

  mapWrap.classList.add('hidden');
  listWrap.classList.remove('hidden');
  const coColor = companyColors(state.detailCompany).bg;
  let html = '';
  dir.stops.forEach((item, idx) => {
    const up = filterUpcomingEtas(item.etas, state.nowSec, 3);
    const isArriving = up[0] && up[0].etaEpochSeconds - state.nowSec < 60;
    const isPinned = isStopPinnedInDir(item, dir.bound);
    const dotBg = isArriving ? 'var(--eta-green)' : coColor;
    const innerBg = isArriving ? 'var(--bg)' : isPinned ? 'var(--eta-amber)' : 'var(--bg)';
    const alt = stopAlt(item.stop, state.lang);

    html += `
      <div class="tl-row" data-tl-idx="${idx}">
        <div class="tl-axis">
          ${idx > 0 ? `<div class="tl-line-top" style="background:${coColor};"></div>` : ''}
          ${idx < dir.stops.length - 1 ? `<div class="tl-line-bot" style="background:${coColor};"></div>` : ''}
          <div class="tl-dot ${isArriving ? 'arriving' : ''}" style="background:${dotBg};">
            <div class="tl-dot-inner" style="background:${innerBg};"></div>
          </div>
        </div>
        <div class="tl-seq">${idx + 1}</div>
        <div class="tl-info">
          <div class="tl-name ${isPinned ? 'pinned' : ''}">
            <span>${escapeHtml(stopLabel(item.stop, state.lang))}</span>
            ${isPinned ? '<span style="font-size:12px;">📌</span>' : ''}
          </div>
          ${alt ? `<div class="tl-alt">${escapeHtml(alt)}</div>` : ''}
        </div>
        <div class="tl-eta">
          ${renderEtaColumnHtml({
            etas: item.etas,
            note: tc ? item.noteTc || item.noteEn : item.noteEn || item.noteTc,
            loaded: item.loaded,
            failed: false,
            nowSec: state.nowSec,
            lang: state.lang,
          })}
        </div>
      </div>
    `;
  });
  listWrap.innerHTML = html;
  listWrap.querySelectorAll('[data-tl-idx]').forEach((el) => {
    el.addEventListener('click', () => openStopSheet(Number(el.getAttribute('data-tl-idx'))));
  });
}

function renderDetailMap() {
  const dir = state.detailDirections[state.detailDirIdx];
  if (!dir) return;
  const mapWrap = document.getElementById('detail-map-wrap');
  if (!state.detailMap) {
    state.detailMap = new BusMapController(mapWrap, {
      lang: state.lang,
      onPinClick: (pin) => {
        const idx = Number(pin.id);
        if (!Number.isNaN(idx)) openStopSheet(idx);
      },
    });
  }
  const tc = state.lang === 'TC';
  const colors = companyColors(state.detailCompany);
  const pins = dir.stops
    .map((item, idx) => {
      if (item.stop.lat == null || item.stop.lon == null) return null;
      const up = filterUpcomingEtas(item.etas, state.nowSec, 1);
      const arriving = up[0] && up[0].etaEpochSeconds - state.nowSec < 240;
      const isPinned = isStopPinnedInDir(item, dir.bound);
      const pinColor = arriving ? '#16A34A' : isPinned ? '#D97706' : colors.bg;
      const snippet = up[0]
        ? `${formatEtaMinutes(up[0].etaEpochSeconds, state.nowSec, state.lang)} (${formatHhMm(up[0].etaEpochSeconds)})`
        : tc
        ? '點擊查看班次'
        : 'Tap for ETAs';
      return {
        id: String(idx),
        title: `${idx + 1}. ${stopLabel(item.stop, state.lang)}`,
        snippet,
        lat: item.stop.lat,
        lon: item.stop.lon,
        color: pinColor,
        isHighlighted: isPinned || idx === state.detailSelectedStopIdx,
      };
    })
    .filter(Boolean);

  const shouldFit = state.detailMapFittedDir !== dir.bound && !state.detailFocusLatLon;
  state.detailMap.setLoadingLine(state.detailLoadingRoad);
  state.detailMap.update({
    pins,
    drawPolyline: true,
    routeLineColor: colors.bg,
    routeArrowColor: colors.arrow,
    routeSegments: state.detailRoadSegments,
    focusLatLon: state.detailFocusLatLon,
    autoFit: shouldFit,
  });
  if (pins.length > 0 && shouldFit) state.detailMapFittedDir = dir.bound;
  state.detailFocusLatLon = null;
  state.detailMap.invalidateSize();
}

// ---- STOP DETAIL BOTTOM SHEET ----

function openStopSheet(idx) {
  state.detailSelectedStopIdx = idx;
  renderStopSheet();
  document.getElementById('stop-sheet-backdrop').classList.remove('hidden');
  clearInterval(state.detailSheetTimer);
  refreshSingleSelectedStop(idx);
  state.detailSheetTimer = setInterval(() => {
    if (state.detailSelectedStopIdx != null) refreshSingleSelectedStop(state.detailSelectedStopIdx);
  }, 15000);
}

function closeStopSheet() {
  state.detailSelectedStopIdx = null;
  clearInterval(state.detailSheetTimer);
  document.getElementById('stop-sheet-backdrop').classList.add('hidden');
}

async function refreshSingleSelectedStop(idx) {
  const dirIdx = state.detailDirIdx;
  const dir = state.detailDirections[dirIdx];
  const item = dir?.stops?.[idx];
  if (!item) return;
  const res = await repo
    .fetchSingleStopEta(
      state.detailCompany,
      state.detailRoute,
      state.detailServiceType,
      dir.bound,
      item.stop.stopId,
      item.seq,
      state.lang
    )
    .catch(() => null);
  if (!res || state.detailDirIdx !== dirIdx || !state.detailDirections[dirIdx]?.stops?.[idx]) return;
  state.detailDirections[dirIdx].stops[idx] = {
    ...item,
    etas: res.etas,
    noteEn: res.noteEn,
    noteTc: res.noteTc,
    loaded: true,
  };
  if (state.detailSelectedStopIdx === idx) renderStopSheet();
  if (!state.detailMapMode) renderDetail();
}

function renderStopSheet() {
  const idx = state.detailSelectedStopIdx;
  const dir = state.detailDirections[state.detailDirIdx];
  const item = idx != null ? dir?.stops?.[idx] : null;
  if (!item || !dir) return;

  const tc = state.lang === 'TC';
  const isPinned = isStopPinnedInDir(item, dir.bound);
  const upcoming = filterUpcomingEtas(item.etas, state.nowSec, 3);
  const alt = stopAlt(item.stop, state.lang);

  let etaHtml = '';
  if (!item.loaded) {
    etaHtml = `<div style="color:var(--text-secondary);font-size:13.5px;">${tc ? '正在載入到站時間...' : 'Loading arrival times...'}</div>`;
  } else if (upcoming.length === 0) {
    const note = (tc ? item.noteTc || item.noteEn : item.noteEn || item.noteTc) || (tc ? '暫時沒有班次資料' : 'No upcoming buses');
    etaHtml = `<div style="color:var(--text-secondary);font-size:13.5px;">${escapeHtml(note)}</div>`;
  } else {
    etaHtml = upcoming
      .map((eta, i) => {
        const diff = eta.etaEpochSeconds - state.nowSec;
        const cls = diff < 240 ? 'eta-green' : eta.scheduled ? 'eta-amber' : '';
        const rmk = etaRemark(eta, state.lang);
        return `
          <div class="sheet-eta-row">
            <div class="sheet-eta-left">
              <span style="color:var(--text-secondary);font-size:13px;">${i + 1}.</span>
              <span class="${eta.scheduled ? 'eta-amber' : ''}" style="font-size:18px;font-weight:700;">${formatHhMm(eta.etaEpochSeconds)}</span>
              <span class="${cls}" style="font-size:15px;font-weight:600;">${escapeHtml(formatEtaMinutes(eta.etaEpochSeconds, state.nowSec, state.lang))}</span>
            </div>
            ${rmk ? `<span style="font-size:12px;color:var(--text-secondary);">${escapeHtml(rmk)}</span>` : ''}
          </div>
        `;
      })
      .join('');
  }

  const hasCoords = item.stop.lat != null && item.stop.lon != null;
  const appleMapsUrl = hasCoords
    ? `https://maps.apple.com/?ll=${item.stop.lat},${item.stop.lon}&q=${encodeURIComponent(stopLabel(item.stop, state.lang))}`
    : '';

  const panel = document.getElementById('stop-sheet-panel');
  panel.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-top">
      <span style="font-size:12px;color:var(--text-secondary);">${tc ? `第 ${idx + 1} / ${dir.stops.length} 站` : `Stop ${idx + 1} of ${dir.stops.length}`}</span>
      <div>
        <button class="icon-btn" type="button" data-sheet-nav="prev" ${idx <= 0 ? 'disabled' : ''}>‹</button>
        <button class="icon-btn" type="button" data-sheet-nav="next" ${idx >= dir.stops.length - 1 ? 'disabled' : ''}>›</button>
      </div>
    </div>
    <div class="sheet-title">${escapeHtml(stopLabel(item.stop, state.lang))}</div>
    ${alt ? `<div class="sheet-sub">${escapeHtml(alt)}</div>` : ''}
    <div class="sheet-eta-box">${etaHtml}</div>
    <div class="sheet-actions">
      <button class="btn-primary ${isPinned ? 'pinned' : ''}" type="button" data-sheet-act="pin">
        ${isPinned ? (tc ? '📌 已設為主頁' : '📌 Pinned') : tc ? '📌 釘選主頁' : '📌 Pin'}
      </button>
      ${
        hasCoords
          ? `
        <button class="btn-outline" type="button" data-sheet-act="map">${tc ? '地圖' : 'Map'}</button>
        <a class="btn-outline" style="text-decoration:none;" href="${appleMapsUrl}" target="_blank" rel="noopener">${tc ? '導航' : 'Go'}</a>
      `
          : ''
      }
    </div>
  `;

  panel.querySelector('[data-sheet-nav="prev"]')?.addEventListener('click', () => {
    if (idx > 0) openStopSheet(idx - 1);
  });
  panel.querySelector('[data-sheet-nav="next"]')?.addEventListener('click', () => {
    if (idx < dir.stops.length - 1) openStopSheet(idx + 1);
  });
  panel.querySelector('[data-sheet-act="pin"]')?.addEventListener('click', async () => {
    await repo.upsertPinnedCard({
      company: state.detailCompany,
      route: state.detailRoute,
      serviceType: state.detailServiceType,
      bound: dir.bound,
      stopId: item.stop.stopId,
      stopNameEn: item.stop.nameEn,
      stopNameTc: item.stop.nameTc,
      destEn: dir.destEn,
      destTc: dir.destTc,
      stopSeq: item.seq,
    });
    state.cards = await repo.getPinnedCards();
    showToast(
      tc ? `已將「${stopLabel(item.stop, state.lang)}」釘選至主頁` : `Pinned ${stopLabel(item.stop, state.lang)} to Home`
    );
    renderStopSheet();
    renderDetail();
  });
  panel.querySelector('[data-sheet-act="map"]')?.addEventListener('click', () => {
    state.detailFocusLatLon = [item.stop.lat, item.stop.lon];
    state.detailMapMode = true;
    closeStopSheet();
    renderDetail();
  });
}

// ---- Boot & Event Wiring ----

async function boot() {
  applyStaticLabels();

  // Register Service Worker for offline shell & iOS standalone launch
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // Tab bar
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab')));
  });

  // Top bar actions
  document.getElementById('home-lang-btn').addEventListener('click', toggleLanguage);
  document.getElementById('search-lang-btn').addEventListener('click', toggleLanguage);
  document.getElementById('nearby-lang-btn').addEventListener('click', toggleLanguage);
  document.getElementById('home-refresh-btn').addEventListener('click', refreshHomeNow);
  document.getElementById('home-edit-btn').addEventListener('click', () => {
    state.homeEditing = !state.homeEditing;
    renderHome();
  });

  // Search
  const searchInput = document.getElementById('search-input');
  searchInput.addEventListener('input', () => {
    state.searchQuery = searchInput.value;
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(runSearchNow, 120);
  });
  document.getElementById('search-clear-btn').addEventListener('click', () => {
    state.searchQuery = '';
    searchInput.value = '';
    runSearchNow();
  });
  document.getElementById('search-sync-btn').addEventListener('click', forceRefreshSearchCatalog);

  // Nearby
  document.getElementById('nearby-map-btn').addEventListener('click', () => {
    state.nearbyMapMode = !state.nearbyMapMode;
    renderNearby();
  });
  document.getElementById('nearby-locate-btn').addEventListener('click', requestLocationAndSearch);

  // Detail
  document.getElementById('detail-back-btn').addEventListener('click', closeRouteDetail);
  document.getElementById('detail-swap-btn').addEventListener('click', () => {
    if (state.detailDirections.length <= 1) return;
    state.detailDirIdx = (state.detailDirIdx + 1) % state.detailDirections.length;
    state.detailSelectedStopIdx = null;
    state.detailFocusLatLon = null;
    state.detailMapFittedDir = null;
    renderDetail();
    refreshDetailEtasNow();
    loadDetailRoadGeometry();
  });
  document.getElementById('detail-map-btn').addEventListener('click', () => {
    state.detailMapMode = !state.detailMapMode;
    renderDetail();
  });
  document.getElementById('detail-refresh-btn').addEventListener('click', refreshDetailEtasNow);

  // Bottom sheet dismiss on backdrop tap
  document.getElementById('stop-sheet-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'stop-sheet-backdrop') closeStopSheet();
  });

  // Init DB & Home
  await repo.init();
  await loadHomeCards();
  refreshHomeNow();

  // 1s live countdown ticker (Home, Nearby, Detail)
  setInterval(() => {
    state.nowSec = Math.floor(Date.now() / 1000);
    if (state.detailOpen) {
      if (!state.detailMapMode && !state.detailLoading) renderDetail();
      if (state.detailSelectedStopIdx != null) renderStopSheet();
    } else if (state.tab === 'home') {
      renderHome();
    } else if (state.tab === 'nearby' && state.nearbyExpandedKey) {
      renderNearby();
    }
  }, 1000);

  // 30s auto ETA refresh for Home
  setInterval(() => {
    if (state.tab === 'home' && !state.detailOpen && !document.hidden) {
      refreshHomeNow();
    }
  }, 30000);
}

boot();
