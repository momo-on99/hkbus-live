// HK Bus Live iOS PWA v1.4.3-ios — Application Controller (full parity with Android v1.4.3)

import { officialOperatorNoticeUrl } from './api.js';
import { BusRepository, Prefs } from './db.js';
import { BusMapController } from './map.js';
import {
  companyBadgeClass,
  companyColors,
  companyDisplayName,
  escapeHtml,
  filterUpcomingEtas,
  formatDisplayTimetableTime,
  formatDistance,
  formatEtaMinutes,
  formatHhMm,
  formatHhMmSs,
  formatMinutesShort,
  isLiveServiceRemark,
  isLwbRoute,
  operatorDisplayName,
  parseIntOrNull,
} from './utils.js';

const APP_VERSION = '1.4.4-ios';
const APP_BUILD = 11;

const repo = new BusRepository();

const state = {
  tab: 'home',
  lang: Prefs.getLanguage(),
  theme: Prefs.getThemePalette(),
  nowSec: Math.floor(Date.now() / 1000),
  installDismissed: Prefs.getBool('hkbus_install_dismissed'),
  lastResumeRefreshMs: 0,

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
  searchScrollReset: false,

  // Nearby (merged stop groups)
  nearbyRadius: 600,
  nearbyUserLoc: null,
  nearbyGroups: [],
  nearbyExpandedKey: null,
  nearbyGroupEtas: new Map(),
  nearbyLoadingKeys: new Set(),
  nearbyFailedKeys: new Set(),
  nearbyLoadingLoc: false,
  nearbyLoadingStops: false,
  nearbyMapMode: false,
  nearbyError: null,
  nearbyMap: null,
  nearbyMapFitted: false,

  // Settings
  settingsSyncing: false,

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
  detailTimetable: null,
  detailNotices: [],
  detailAllTdNotices: [],
  detailNoticesUpdatedAt: null,
  detailNoticesSnapshotFailed: false,
  detailLoadingNotices: false,

  // Cached DOM signatures (prevents destroying clickable buttons every 1s)
  _quickbarSig: '',
  _bannerSig: '',

  // Modal Sheet ('timetable' | 'notices' | null)
  modalType: null,
  noticeTab: 'route',
  expandedNoticeId: null,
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

function applyThemePalette(palette) {
  state.theme = palette;
  const root = document.documentElement;
  if (palette === 'COFFEE') root.dataset.theme = 'coffee';
  else if (palette === 'OCEAN_BLUE') root.dataset.theme = 'ocean';
  else delete root.dataset.theme;

  const metaLight = document.querySelector('meta[name="theme-color"][media*="light"]');
  const metaDark = document.querySelector('meta[name="theme-color"][media*="dark"]');
  if (palette === 'COFFEE') {
    if (metaLight) metaLight.setAttribute('content', '#F7F2EC');
    if (metaDark) metaDark.setAttribute('content', '#16110E');
  } else if (palette === 'OCEAN_BLUE') {
    if (metaLight) metaLight.setAttribute('content', '#EEF6FA');
    if (metaDark) metaDark.setAttribute('content', '#071622');
  } else {
    if (metaLight) metaLight.setAttribute('content', '#F5F7FB');
    if (metaDark) metaDark.setAttribute('content', '#0A0E14');
  }
}

function stopLabel(s, lang) {
  return lang === 'TC' && s.nameTc ? s.nameTc : s.nameEn || s.nameTc;
}
function stopAlt(s, lang) {
  return lang === 'TC' ? s.nameEn : s.nameTc;
}
function groupLabel(g, lang) {
  return lang === 'TC' && g.displayNameTc ? g.displayNameTc : g.displayNameEn || g.displayNameTc;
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
function specialServiceLabel(company, serviceType, lang) {
  if (company !== 'KMB') return '';
  const n = parseIntOrNull(serviceType);
  if (n != null && n > 1) return lang === 'TC' ? `特別班 #${n}` : `Special #${n}`;
  return '';
}

function renderEtaColumnHtml({ etas = [], note = '', loaded = false, failed = false, nowSec, lang, showBadges = true }) {
  const tc = lang === 'TC';
  if (failed) {
    return `<div class="eta-col"><div class="eta-num text eta-amber">${tc ? '無法連線' : 'Offline'}</div></div>`;
  }
  if (!loaded) {
    return `<div class="eta-col"><div class="eta-num" style="color:var(--text-secondary)">--</div></div>`;
  }
  const upcoming = filterUpcomingEtas(etas, nowSec, 3);
  if (upcoming.length === 0) {
    const label = note || (tc ? '暫無班次' : 'No bus');
    return `<div class="eta-col"><div class="eta-note">${escapeHtml(label)}</div></div>`;
  }
  const first = upcoming[0];
  const diff = first.etaEpochSeconds - nowSec;
  const isDeparted = Boolean(first.departed) && !first.scheduled;
  const isLive = isDeparted && Boolean(first.liveConfirmed);
  const [num, unit] = formatMinutesShort(first.etaEpochSeconds, nowSec, lang);
  const numCls = diff < 240 && isDeparted ? 'eta-green' : first.scheduled ? 'eta-amber' : isLive ? '' : '';

  const p1 = (isDeparted ? (tc ? '預計 ' : 'Est. ') : tc ? '原定 ' : 'Sch. ') + formatHhMm(first.etaEpochSeconds);
  const second = upcoming[1];
  const p2 = second
    ? (Boolean(second.departed) && !second.scheduled ? (tc ? '預計 ' : 'Est. ') : tc ? '原定 ' : 'Sch. ') +
      formatHhMm(second.etaEpochSeconds)
    : '';

  let badgeHtml = '';
  if (showBadges) {
    const pills = [];
    if (first.wheelchair) pills.push(`<span class="wc-icon" title="Wheelchair">♿</span>`);
    if (first.operatorTag) {
      const opCls = first.operatorTag === 'KMB' && isLwbRoute('KMB', '') ? 'LWB' : first.operatorTag;
      pills.push(`<span class="eta-op-pill ${opCls}">${escapeHtml(companyDisplayName(first.operatorTag, lang))}</span>`);
    }
    if (isLive) {
      pills.push(`<span class="eta-live-pill ${diff < 240 ? 'green' : ''}">${tc ? '實時' : 'Live'}</span>`);
    } else if (first.scheduled) {
      pills.push(`<span class="eta-live-pill amber">${tc ? '原定' : 'Sch.'}</span>`);
    }
    if (pills.length > 0) badgeHtml = `<div class="eta-badges-row">${pills.join('')}</div>`;
  }

  const variantHtml = first.variantNote ? `<div class="eta-variant">${escapeHtml(first.variantNote)}</div>` : '';

  return `
    <div class="eta-col">
      <div class="eta-main-row">
        <span class="eta-num ${unit ? '' : 'text'} ${numCls}">${escapeHtml(num)}</span>
        ${unit ? `<span class="eta-unit">${escapeHtml(unit)}</span>` : ''}
      </div>
      ${badgeHtml}
      <div class="eta-times">
        <span class="${first.scheduled ? 'eta-amber' : isLive ? 'eta-green' : ''}">${p1}</span>
      </div>
      ${p2 ? `<div class="eta-times" style="opacity:.72"><span>${p2}</span></div>` : ''}
      ${variantHtml}
    </div>
  `;
}

// ---- Language Sync ----

function applyStaticLabels() {
  const tc = state.lang === 'TC';
  document.getElementById('home-title').textContent = tc ? '香港巴士到站' : 'HK Bus Live';
  document.getElementById('search-title').textContent = tc ? '搜尋全港路線' : 'Search Routes';
  document.getElementById('nearby-title').textContent = tc ? '附近車站' : 'Nearby Stops';
  document.getElementById('settings-title').textContent = tc ? '設定' : 'Settings';
  document.getElementById('search-input').placeholder = tc
    ? '搜尋路線號或目的地（如 8P、A25）'
    : 'Route number (8P, A25, 1M) or destination...';
  document.querySelector('[data-label="tab-home"]').textContent = tc ? '主頁' : 'Home';
  document.querySelector('[data-label="tab-search"]').textContent = tc ? '搜尋' : 'Search';
  document.querySelector('[data-label="tab-nearby"]').textContent = tc ? '附近' : 'Nearby';
  document.querySelector('[data-label="tab-settings"]').textContent = tc ? '設定' : 'Settings';
  document.documentElement.lang = tc ? 'zh-Hant' : 'en';
}

function setLanguage(lang) {
  state.lang = lang === 'EN' ? 'EN' : 'TC';
  Prefs.setLanguage(state.lang);
  applyStaticLabels();
  state.nearbyMap?.setLanguage(state.lang);
  state.detailMap?.setLanguage(state.lang);
  renderCurrentView();
  if (state.detailOpen) {
    renderDetail();
    if (state.detailCompany === 'NLB') {
      refreshDetailEtasNow();
    }
    if (state.detailSelectedStopIdx != null) renderStopSheet();
    if (state.modalType) renderModalSheet();
  }
}

// ---- Tab Switching ----

function switchTab(tab) {
  state.tab = tab;
  document.getElementById('view-home').classList.toggle('hidden', tab !== 'home');
  document.getElementById('view-search').classList.toggle('hidden', tab !== 'search');
  document.getElementById('view-nearby').classList.toggle('hidden', tab !== 'nearby');
  document.getElementById('view-settings').classList.toggle('hidden', tab !== 'settings');
  document.querySelectorAll('.tab-btn').forEach((b) => {
    b.classList.toggle('active', b.getAttribute('data-tab') === tab);
  });
  if (tab === 'search') {
    ensureSearchLoaded();
  } else if (tab === 'nearby') {
    renderNearby();
    if (!state.nearbyUserLoc && !state.nearbyLoadingLoc) requestLocationAndSearch();
    state.nearbyMap?.invalidateSize();
  } else if (tab === 'settings') {
    renderSettings();
  } else {
    renderHome();
  }
}

function renderCurrentView() {
  if (state.tab === 'home') renderHome();
  else if (state.tab === 'search') renderSearch();
  else if (state.tab === 'nearby') renderNearby();
  else renderSettings();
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
    for (const [k, v] of state.homeEtas.entries()) if (activeIds.has(k)) merged.set(k, v);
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
        <div class="empty-bus-icon">
          <svg viewBox="0 0 24 24" width="36" height="36" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6v6"/><path d="M15 6v6"/><path d="M2 12h19.6"/><path d="M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3"/><circle cx="7" cy="18" r="2"/><path d="M9 18h5"/><circle cx="16" cy="18" r="2"/></svg>
        </div>
        <div style="font-size:18px;font-weight:700;">${tc ? '主頁暫時空白' : 'Your home screen is empty'}</div>
        <p>${
          tc
            ? '搜尋九巴／龍運、城巴或新大嶼山巴士路線，選擇你的上車站並按「釘選主頁」，即可在這裡即時查看。'
            : 'Search KMB / LWB, Citybus, or NLB routes and pin your stop to view live arrival times here.'
        }</p>
        <button class="btn-primary" type="button" data-action="go-search">${tc ? '＋ 搜尋並新增路線' : '+ Search & Add Route'}</button>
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
    const badgeCls = companyBadgeClass(card.company, card.route);
    const badgeLong = card.route.length > 4 ? 'long' : '';
    const destText = (tc ? '往 ' : 'To ') + cardDestLabel(card, state.lang);
    const stopText = cardStopLabel(card, state.lang);
    const note = etaRes ? (tc ? etaRes.noteTc : etaRes.noteEn) : '';

    html += `
      <div class="card ${state.homeEditing ? '' : 'clickable'}" data-card-id="${card.id}">
        <div class="pin-row">
          <div class="pin-badge-col">
            <span class="route-badge ${badgeCls} ${badgeLong}">${escapeHtml(card.route)}</span>
            <span class="company-pill ${badgeCls}">${escapeHtml(operatorDisplayName(card.company, card.route, state.lang))}</span>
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
              : `<div data-eta-card-id="${card.id}">${renderEtaColumnHtml({
                  etas: etaRes?.etas || [],
                  note,
                  loaded: Boolean(etaRes),
                  failed: isFailed,
                  nowSec: state.nowSec,
                  lang: state.lang,
                })}</div>`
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
    await runSearchNow(true);
  } finally {
    state.searchSyncing = false;
    renderSearch();
  }
}

async function runSearchNow(resetScroll = false) {
  state.searchResults = await repo.searchRoutes(state.searchQuery, state.searchFilter);
  if (resetScroll) state.searchScrollReset = true;
  renderSearch();
}

async function forceRefreshCatalog(source = 'search') {
  if (state.searchSyncing || state.settingsSyncing) return;
  if (source === 'settings') state.settingsSyncing = true;
  else state.searchSyncing = true;
  renderCurrentView();
  try {
    const res = await repo.forceRefreshAllBusData();
    if (state.tab === 'search') await runSearchNow(true);
    const tc = state.lang === 'TC';
    if (res.allOk) {
      showToast(tc ? '已更新路線、車站、票價與時間表（收藏已保留）' : 'Updated routes, stops, fares & timetables (favorites kept)');
    } else if (res.routesOk) {
      showToast(tc ? '已更新路線目錄，部分附加資料暫時未能連線' : 'Updated routes; some auxiliary data could not be synced');
    } else {
      showToast(tc ? '無法連線更新，已保留原有離線資料' : 'Refresh failed — kept existing cached data');
    }
  } finally {
    state.searchSyncing = false;
    state.settingsSyncing = false;
    renderCurrentView();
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
      runSearchNow(true);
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

  const visible = state.searchResults.slice(0, 150);
  const moreCount = state.searchResults.length - visible.length;
  let html = '<div class="card-list">';
  visible.forEach((r, idx) => {
    const badgeCls = companyBadgeClass(r.company, r.route);
    const longCls = r.route.length > 4 ? 'long' : '';
    const specLabel = specialServiceLabel(r.company, r.serviceType, state.lang);
    html += `
      <div class="card clickable" data-route-idx="${idx}" style="padding:11px 12px;">
        <div class="search-row">
          <span class="route-badge sm ${badgeCls} ${longCls}">${escapeHtml(r.route)}</span>
          <div class="search-row-info">
            <div class="search-row-top">
              <span class="search-dest">${escapeHtml((tc ? '往 ' : 'To ') + routeDestLabel(r, state.lang))}</span>
              <span class="company-pill ${badgeCls}">${escapeHtml(operatorDisplayName(r.company, r.route, state.lang))}</span>
              ${specLabel ? `<span class="special-pill">${escapeHtml(specLabel)}</span>` : ''}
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
  if (state.searchScrollReset) {
    container.scrollTop = 0;
    state.searchScrollReset = false;
  }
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

// ---- NEARBY (Merged Stops) ----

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
      loadNearbyGroups();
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

async function loadNearbyGroups() {
  if (!state.nearbyUserLoc) return;
  const [lat, lon] = state.nearbyUserLoc;
  state.nearbyLoadingStops = true;
  renderNearby();
  try {
    await repo.ensureRouteCatalog(false);
    state.nearbyGroups = await repo.findNearbyStopGroups(lat, lon, state.nearbyRadius);
  } catch {
    state.nearbyError = state.lang === 'TC' ? '下載車站資料失敗，請檢查網絡連線' : 'Failed to load bus stops';
  } finally {
    state.nearbyLoadingStops = false;
    renderNearby();
  }
}

async function toggleExpandNearbyGroup(group) {
  const key = group.groupId;
  if (state.nearbyExpandedKey === key) {
    state.nearbyExpandedKey = null;
    renderNearby();
    return;
  }
  state.nearbyExpandedKey = key;
  await refreshNearbyGroupEtas(group);
}

async function refreshNearbyGroupEtas(group) {
  const key = group.groupId;
  state.nearbyLoadingKeys.add(key);
  state.nearbyFailedKeys.delete(key);
  renderNearby();
  try {
    const res = await repo.fetchNearbyGroupEtas(group, state.lang);
    if (res.failed) {
      state.nearbyFailedKeys.add(key);
    } else {
      state.nearbyGroupEtas.set(key, res.routes);
      state.nearbyFailedKeys.delete(key);
    }
  } catch {
    state.nearbyFailedKeys.add(key);
  } finally {
    state.nearbyLoadingKeys.delete(key);
    renderNearby();
  }
}

function buildNearbyGroupCardInner(group, expanded) {
  const tc = state.lang === 'TC';
  const key = group.groupId;
  const loading = state.nearbyLoadingKeys.has(key);
  const failed = state.nearbyFailedKeys.has(key);
  const routes = state.nearbyGroupEtas.get(key) || [];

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
        const badgeCls = companyBadgeClass(r.company, r.route);
        const longCls = r.route.length > 4 ? 'long' : '';
        bodyHtml += `
          <div class="nearby-route-row" data-nearby-open="${escapeHtml(key)}|${idx}">
            <span class="route-badge sm ${badgeCls} ${longCls}">${escapeHtml(r.route)}</span>
            <span class="nearby-route-dest">${escapeHtml((tc ? '往 ' : 'To ') + routeDestLabel(r, state.lang))}</span>
            <div data-eta-nearby="${escapeHtml(key)}|${idx}">${renderEtaColumnHtml({
              etas: r.etas,
              note: '',
              loaded: true,
              failed: false,
              nowSec: state.nowSec,
              lang: state.lang,
              showBadges: false,
            })}</div>
          </div>
        `;
      });
    }
    bodyHtml += '</div>';
  }

  const pillsHtml = group.companies
    .map((co) => `<span class="company-pill ${co}">${escapeHtml(companyDisplayName(co, state.lang))}</span>`)
    .join('');
  const mergedCountNote =
    group.stops.length > 1 ? ` · ${tc ? `已合併 ${group.stops.length} 個站位` : `${group.stops.length} stops merged`}` : '';

  return `
    <div class="nearby-header" data-nearby-toggle="${escapeHtml(key)}">
      <div class="nearby-meta">
        <div class="nearby-name">${escapeHtml(groupLabel(group, state.lang))}</div>
        <div class="nearby-sub">
          <span class="operator-pill-row">${pillsHtml}</span>
          <span>${escapeHtml(formatDistance(group.distanceMeters, state.lang) + mergedCountNote)}</span>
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
      const g = state.nearbyGroups.find((s) => s.groupId === k);
      if (g) toggleExpandNearbyGroup(g);
    });
  });
  root.querySelectorAll('[data-nearby-retry]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const k = el.getAttribute('data-nearby-retry');
      const g = state.nearbyGroups.find((s) => s.groupId === k);
      if (g) refreshNearbyGroupEtas(g);
    });
  });
  root.querySelectorAll('[data-nearby-open]').forEach((el) => {
    el.addEventListener('click', () => {
      const [k, idxStr] = el.getAttribute('data-nearby-open').split('|');
      const g = state.nearbyGroups.find((s) => s.groupId === k);
      const r = state.nearbyGroupEtas.get(k)?.[Number(idxStr)];
      if (g && r) {
        openRouteDetail({
          company: r.company,
          route: r.route,
          serviceType: r.serviceType,
          initialBound: r.bound,
          highlightStopId: r.stopId || g.primaryStop.stopId,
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
      if (state.nearbyUserLoc) loadNearbyGroups();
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
          const g = state.nearbyGroups.find((s) => s.groupId === pin.id);
          if (g) toggleExpandNearbyGroup(g);
        },
      });
    }
    const pins = state.nearbyGroups
      .filter((g) => g.lat != null && g.lon != null)
      .map((g) => ({
        id: g.groupId,
        title: groupLabel(g, state.lang),
        snippet: `${g.companies.map((c) => companyDisplayName(c, state.lang)).join(' / ')} · ${formatDistance(g.distanceMeters, state.lang)}`,
        lat: g.lat,
        lon: g.lon,
        color: g.companies.length > 1 ? '#0F62FE' : companyColors(g.companies[0]).bg,
        isHighlighted: g.groupId === state.nearbyExpandedKey,
      }));
    state.nearbyMap.update({
      pins,
      drawPolyline: false,
      userLocation: state.nearbyUserLoc,
      autoFit: !state.nearbyMapFitted,
    });
    if (pins.length > 0 || state.nearbyUserLoc) state.nearbyMapFitted = true;
    state.nearbyMap.invalidateSize();

    const selectedGroup = state.nearbyGroups.find((s) => s.groupId === state.nearbyExpandedKey);
    if (selectedGroup) {
      mapSheet.innerHTML = buildNearbyGroupCardInner(selectedGroup, true);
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
            ? '座標僅在本機計算距離，並自動合併同名或極近車站。第一次使用請允許 Safari 存取位置。'
            : 'Your coordinates stay on your device. Nearby same-name stops are automatically merged.'
        }</p>
        <button class="btn-primary" type="button" data-action="nearby-grant">${tc ? '取得目前位置' : 'Get Current Location'}</button>
      </div>
    `;
    listWrap.querySelector('[data-action="nearby-grant"]')?.addEventListener('click', () => requestLocationAndSearch());
    return;
  }

  if (state.nearbyGroups.length === 0 && !state.nearbyLoadingLoc && !state.nearbyLoadingStops) {
    listWrap.innerHTML = `<div class="center-state"><p>${
      tc ? '附近範圍內找不到車站，可嘗試擴大搜尋半徑或重新定位。' : 'No bus stops found nearby. Try increasing the radius.'
    }</p></div>`;
    return;
  }

  let html = '<div class="card-list">';
  for (const g of state.nearbyGroups) {
    const expanded = g.groupId === state.nearbyExpandedKey;
    html += `<div class="card nearby-card">${buildNearbyGroupCardInner(g, expanded)}</div>`;
  }
  html += '</div>';
  listWrap.innerHTML = html;
  bindNearbyCardEvents(listWrap);
}

// ---- SETTINGS ----

function renderSettings() {
  const tc = state.lang === 'TC';
  document.getElementById('settings-progress').classList.toggle('active', state.settingsSyncing);
  const container = document.getElementById('settings-content');

  const palettes = [
    {
      id: 'COFFEE',
      title: tc ? '咖啡色' : 'Coffee',
      desc: tc ? '溫暖咖啡色調，柔和護眼' : 'Warm coffee tones, soft on the eyes',
      dots: ['#F7F2EC', '#8B5A2B', '#241B16'],
    },
    {
      id: 'OCEAN_BLUE',
      title: tc ? '海藍色' : 'Ocean Blue',
      desc: tc ? '清爽海藍色調，明亮清晰' : 'Crisp, calm ocean blue tones',
      dots: ['#EEF6FA', '#0077B6', '#0E2538'],
    },
    {
      id: 'DEFAULT',
      title: tc ? '經典藍' : 'Classic Blue',
      desc: tc ? '原有經典藍色主題' : 'Original classic blue palette',
      dots: ['#F5F7FB', '#0F62FE', '#1A222E'],
    },
  ];

  container.innerHTML = `
    <div class="settings-section-title">🌐 ${tc ? '語言 / Language' : 'Language'}</div>
    <div class="settings-card">
      <div class="lang-grid">
        <button class="lang-option ${state.lang === 'TC' ? 'active' : ''}" type="button" data-set-lang="TC">
          <strong>繁體中文</strong>
          <span>Traditional Chinese</span>
        </button>
        <button class="lang-option ${state.lang === 'EN' ? 'active' : ''}" type="button" data-set-lang="EN">
          <strong>English</strong>
          <span>英文介面</span>
        </button>
      </div>
    </div>

    <div class="settings-section-title">🎨 ${tc ? 'App 主題顏色' : 'App Theme Color'}</div>
    <div class="settings-card">
      ${palettes
        .map(
          (p) => `
        <button class="theme-swatch-card ${state.theme === p.id ? 'active' : ''}" type="button" data-set-theme="${p.id}">
          <div class="swatch-dots">
            ${p.dots.map((c) => `<span class="swatch-dot" style="background:${c}"></span>`).join('')}
          </div>
          <div class="theme-info">
            <strong>${p.title}</strong>
            <span>${p.desc}</span>
          </div>
          ${state.theme === p.id ? '<span style="color:var(--accent);font-weight:700;">✓</span>' : ''}
        </button>
      `
        )
        .join('')}
      <div class="settings-note">${
        tc
          ? '提示：主題顏色會自動配合 iPhone 系統淺色／深色模式。'
          : 'Tip: Themes automatically follow iPhone light/dark mode.'
      }</div>
    </div>

    <div class="settings-section-title">🔄 ${tc ? '離線資料與更新' : 'Data & Sync'}</div>
    <div class="settings-card">
      <button class="btn-outline" style="width:100%;" type="button" data-action="settings-sync" ${state.settingsSyncing ? 'disabled' : ''}>
        ${state.settingsSyncing ? (tc ? '同步中...' : 'Syncing...') : tc ? '強制同步全部路線、票價與時間表' : 'Force Sync Routes, Fares & Timetables'}
      </button>
      <div class="settings-note">${
        tc ? '更新過程會保留你已收藏的路線與設定。' : 'Your pinned routes and preferences are preserved.'
      }</div>
    </div>

    <div class="settings-section-title">ℹ️ ${tc ? '版本與關於' : 'Version & About'}</div>
    <div class="settings-card">
      <div class="settings-row">
        <span class="settings-row-label">${tc ? '應用程式名稱' : 'App Name'}</span>
        <span class="settings-row-val">${tc ? '香港巴士到站 (HK Bus Live)' : 'HK Bus Live'}</span>
      </div>
      <div class="settings-divider"></div>
      <div class="settings-row">
        <span class="settings-row-label">${tc ? '目前版本' : 'Version'}</span>
        <span class="settings-row-val accent">v${APP_VERSION} (Build ${APP_BUILD})</span>
      </div>
      <div class="settings-divider"></div>
      <div class="settings-row">
        <span class="settings-row-label">${tc ? '支援巴士公司' : 'Operators'}</span>
        <span class="settings-row-val">${tc ? '九巴 / 龍運 · 城巴 · 嶼巴' : 'KMB / LWB · Citybus · NLB'}</span>
      </div>
      <div class="settings-divider"></div>
      <div class="settings-note">${
        tc
          ? '資料來源：香港政府資料一線通（九巴、城巴、嶼巴）、三巴官方路線通告（九巴即時／城巴與嶼巴自動同步）、運輸署特別交通消息與交通通告、地政總署地圖、hkbus 時間表與路線軌跡。\n\n本程式免 API Key，永久免費，無廣告與追蹤。'
          : 'Data sources: DATA.GOV.HK (KMB, Citybus, NLB), official operator notices (KMB live; CTB & NLB auto-synced), Transport Department traffic news & notices, Lands Dept maps, and hkbus timetable/waypoint feeds.\n\nNo API key, ads, or tracking.'
      }</div>
    </div>
  `;

  container.querySelectorAll('[data-set-lang]').forEach((b) => {
    b.addEventListener('click', () => setLanguage(b.getAttribute('data-set-lang')));
  });
  container.querySelectorAll('[data-set-theme]').forEach((b) => {
    b.addEventListener('click', () => {
      const p = b.getAttribute('data-set-theme');
      Prefs.setThemePalette(p);
      applyThemePalette(p);
      renderSettings();
    });
  });
  container.querySelector('[data-action="settings-sync"]')?.addEventListener('click', () => forceRefreshCatalog('settings'));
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
  state.detailTimetable = null;
  state.detailNotices = [];
  state.detailAllTdNotices = [];
  state.detailNoticesUpdatedAt = null;
  state.detailNoticesSnapshotFailed = false;
  state.detailLoadingNotices = false;
  state._quickbarSig = '';
  state._bannerSig = '';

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

    if (state.detailHighlightStopId) {
      const stops = dirs[state.detailDirIdx].stops;
      let idx = -1;
      if (state.detailHighlightStopSeq != null) {
        idx = stops.findIndex((s) => s.stop.stopId === state.detailHighlightStopId && s.seq === state.detailHighlightStopSeq);
      }
      if (idx < 0) idx = stops.findIndex((s) => s.stop.stopId === state.detailHighlightStopId);
      if (idx >= 0) {
        setTimeout(() => {
          document.querySelector(`[data-tl-idx="${idx}"]`)?.scrollIntoView({ block: 'center' });
        }, 120);
      }
    }

    startDetailEtaLoop();
    loadDetailRoadGeometry();
    loadDetailTimetableAndNotices(false);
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
  state.modalType = null;
  document.getElementById('stop-sheet-backdrop').classList.add('hidden');
  document.getElementById('modal-sheet-backdrop').classList.add('hidden');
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

async function loadDetailTimetableAndNotices(forceNotices = false) {
  const dir = state.detailDirections[state.detailDirIdx];
  if (!dir) return;
  const bound = dir.bound;
  state.detailLoadingNotices = true;
  renderDetailQuickbarAndBanner();
  if (state.modalType === 'notices') renderModalSheet();

  const [tt, noticeRes] = await Promise.all([
    repo.loadRouteTimetable(state.detailCompany, state.detailRoute, bound, state.detailServiceType).catch(() => null),
    repo.loadRouteNotices(state.detailCompany, state.detailRoute, bound, forceNotices).catch(() => ({
      routeNotices: [],
      allTdNotices: [],
      operatorNoticesUpdatedAt: null,
      operatorFetchFailed: state.detailCompany !== 'KMB',
    })),
  ]);

  if (!state.detailOpen || state.detailDirections[state.detailDirIdx]?.bound !== bound) return;
  state.detailTimetable = tt;
  state.detailNotices = noticeRes.routeNotices || [];
  state.detailAllTdNotices = noticeRes.allTdNotices || [];
  state.detailNoticesUpdatedAt = noticeRes.operatorNoticesUpdatedAt || null;
  state.detailNoticesSnapshotFailed = Boolean(noticeRes.operatorFetchFailed);
  state.detailLoadingNotices = false;
  renderDetailQuickbarAndBanner();
  if (state.modalType) renderModalSheet();
}

function getCombinedRouteNotices() {
  const dir = state.detailDirections[state.detailDirIdx];
  const remarks = [];
  if (dir) {
    const seen = new Set();
    for (const item of dir.stops) {
      if (!isLiveServiceRemark(item.noteEn, item.noteTc)) continue;
      const text = (item.noteTc || item.noteEn).trim();
      if (!text || seen.has(text)) continue;
      seen.add(text);
      remarks.push({
        id: `rmk_${item.seq}_${text.slice(0, 12)}`,
        source: 'OPERATOR_REMARK',
        titleTc: item.noteTc || item.noteEn,
        titleEn: item.noteEn || item.noteTc,
        contentTc: item.noteTc || item.noteEn,
        contentEn: item.noteEn || item.noteTc,
        dateText: '',
        isUrgent: false,
        detailUrl: '',
      });
    }
  }
  const merged = [...state.detailNotices, ...remarks];
  const rank = { OPERATOR_OFFICIAL: 0, OPERATOR_REMARK: 1, TD_SPECIAL_NEWS: 2, TD_TRAFFIC_NOTICE: 3 };
  return merged.sort((a, b) => {
    if (Boolean(a.isUrgent) !== Boolean(b.isUrgent)) return a.isUrgent ? -1 : 1;
    return (rank[a.source] ?? 9) - (rank[b.source] ?? 9);
  });
}

async function refreshDetailEtasNow() {
  const dirIdx = state.detailDirIdx;
  const dir = state.detailDirections[dirIdx];
  if (!dir || state.detailRefreshing) return;
  state.detailRefreshing = true;
  document.getElementById('detail-progress').classList.add('active');

  try {
    if (state.detailCompany === 'KMB') {
      const [etaMap, partnerEtaChecks] = await Promise.all([
        repo.fetchKmbRouteAllEtas(state.detailRoute, state.detailServiceType).catch(() => null),
        Promise.resolve(dir.jointPartner),
      ]);
      if (etaMap) {
        for (const d of state.detailDirections) {
          d.stops = d.stops.map((item) => {
            const res = etaMap.get(`${d.bound}|${item.seq}`);
            return res
              ? { ...item, etas: res.etas, noteEn: res.noteEn, noteTc: res.noteTc, loaded: true }
              : { ...item, etas: [], noteEn: '', noteTc: '', loaded: true };
          });
        }
        // Merge CTB partner ETAs if joint route
        if (partnerEtaChecks && state.detailDirections[dirIdx]) {
          const curDir = state.detailDirections[dirIdx];
          for (let p = 0; p < curDir.stops.length; p += 6) {
            if (!state.detailOpen || state.detailDirIdx !== dirIdx) break;
            const slice = curDir.stops.slice(p, p + 6);
            await Promise.all(
              slice.map(async (item, off) => {
                if (!item.partnerStop) return;
                const pRes = await repo
                  .fetchSingleStopEta(
                    item.partnerStop.company,
                    state.detailRoute,
                    item.partnerStop.serviceType,
                    item.partnerStop.bound,
                    item.partnerStop.stopId,
                    item.partnerStop.seq,
                    state.lang
                  )
                  .catch(() => null);
                if (pRes?.etas?.length) {
                  curDir.stops[p + off] = {
                    ...curDir.stops[p + off],
                    etas: repo.mergeJointEtas(curDir.stops[p + off].etas, pRes.etas, 'KMB', item.partnerStop.company),
                  };
                }
              })
            );
          }
        }
        state.detailLastUpdated = Math.floor(Date.now() / 1000);
        renderDetail();
        if (state.detailSelectedStopIdx != null) renderStopSheet();
      }
    } else {
      const kmbPartnerMap = dir.jointPartner?.company === 'KMB'
        ? await repo.fetchKmbRouteAllEtas(state.detailRoute, dir.jointPartner.serviceType).catch(() => null)
        : null;

      const total = dir.stops.length;
      const hiIdx = state.detailHighlightStopId
        ? Math.max(
            0,
            dir.stops.findIndex(
              (s) =>
                s.stop.stopId === state.detailHighlightStopId &&
                (state.detailHighlightStopSeq == null || s.seq === state.detailHighlightStopSeq)
            )
          )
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
            const item = curDir.stops[idx];
            let mergedEtas = res.etas;
            if (kmbPartnerMap && item.partnerStop) {
              const pRes = kmbPartnerMap.get(`${item.partnerStop.bound}|${item.partnerStop.seq}`);
              if (pRes?.etas?.length) {
                mergedEtas = repo.mergeJointEtas(res.etas, pRes.etas, state.detailCompany, 'KMB');
              }
            }
            curDir.stops[idx] = { ...item, etas: mergedEtas, noteEn: res.noteEn, noteTc: res.noteTc, loaded: true };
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

function getPinnedCardForCurrentRoute(bound = null) {
  return state.cards.find(
    (c) =>
      c.company === state.detailCompany &&
      c.route === state.detailRoute &&
      (c.serviceType || '') === (state.detailServiceType || '') &&
      (bound == null || c.bound === bound)
  );
}

function isStopPinnedInDir(item, bound) {
  const p = getPinnedCardForCurrentRoute(bound);
  if (!p) return false;
  return item.stop.stopId === p.stopId && bound === p.bound && (p.stopSeq == null || item.seq === p.stopSeq);
}

function renderDetailQuickbarAndBanner() {
  const tc = state.lang === 'TC';
  const dir = state.detailDirections[state.detailDirIdx] || null;
  const qb = document.getElementById('detail-quickbar');
  const bn = document.getElementById('detail-notice-banner');
  if (state.detailLoading || state.detailError || !dir) {
    if (state._quickbarSig !== 'HIDDEN') {
      qb.classList.add('hidden');
      state._quickbarSig = 'HIDDEN';
    }
    if (state._bannerSig !== 'HIDDEN') {
      bn.classList.add('hidden');
      state._bannerSig = 'HIDDEN';
    }
    return;
  }

  const notices = getCombinedRouteNotices();
  const hasUrgent = notices.some((n) => n.isUrgent);
  const countText = notices.length > 0 ? ` (${notices.length})` : '';
  const qbSig = `${state.lang}|${notices.length}|${hasUrgent}`;
  if (state._quickbarSig !== qbSig) {
    state._quickbarSig = qbSig;
    qb.classList.remove('hidden');
    qb.innerHTML = `
      <button class="quick-action-btn" type="button" data-quick="timetable">
        <span>🕒</span><span>${tc ? '時間表' : 'Timetable'}</span>
      </button>
      <button class="quick-action-btn ${notices.length > 0 ? (hasUrgent ? 'has-urgent' : 'has-notice') : ''}" type="button" data-quick="notices">
        <span>📢</span><span>${tc ? `路線消息${countText}` : `Notices${countText}`}</span>
      </button>
    `;
    qb.querySelector('[data-quick="timetable"]')?.addEventListener('click', () => openModalSheet('timetable'));
    qb.querySelector('[data-quick="notices"]')?.addEventListener('click', () => openModalSheet('notices'));
  }

  if (notices.length > 0) {
    const txt = tc
      ? hasUrgent
        ? `此路線有 ${notices.length} 則即時交通／改道通告，點擊查看`
        : `此路線有 ${notices.length} 則官方通告，點擊查看`
      : hasUrgent
      ? `${notices.length} live traffic / diversion notice(s). Tap to view.`
      : `${notices.length} official notice(s). Tap to view.`;
    const bnSig = `${state.lang}|${notices.length}|${hasUrgent}|${txt}`;
    if (state._bannerSig !== bnSig) {
      state._bannerSig = bnSig;
      bn.classList.remove('hidden');
      bn.innerHTML = `<button class="notice-banner ${hasUrgent ? 'urgent' : ''}" type="button"><span>📢 ${escapeHtml(txt)}</span></button>`;
      bn.querySelector('button')?.addEventListener('click', () => openModalSheet('notices'));
    }
  } else if (state._bannerSig !== 'HIDDEN') {
    state._bannerSig = 'HIDDEN';
    bn.classList.add('hidden');
  }
}

function renderDetail() {
  const tc = state.lang === 'TC';
  const dir = state.detailDirections[state.detailDirIdx] || null;
  const badgeCls = companyBadgeClass(state.detailCompany, state.detailRoute);
  const badge = document.getElementById('detail-badge');
  badge.className = `route-badge sm ${badgeCls} ${state.detailRoute.length > 4 ? 'long' : ''}`;
  badge.textContent = state.detailRoute;

  document.getElementById('detail-title').textContent = dir
    ? (tc ? '往 ' : 'To ') + (tc ? dir.destTc || dir.destEn : dir.destEn || dir.destTc)
    : operatorDisplayName(state.detailCompany, state.detailRoute, state.lang);

  const subParts = [];
  if (dir?.stops?.length) subParts.push(tc ? `${dir.stops.length} 個站` : `${dir.stops.length} stops`);
  if (dir?.fullFare) subParts.push(`$${dir.fullFare}`);
  const spec = specialServiceLabel(state.detailCompany, state.detailServiceType, state.lang);
  if (spec) subParts.push(spec);
  if (state.detailLastUpdated) subParts.push(formatHhMmSs(state.detailLastUpdated));
  document.getElementById('detail-sub').textContent = subParts.join(' · ');

  document.getElementById('detail-swap-btn').classList.toggle('hidden', state.detailDirections.length <= 1);
  document.getElementById('detail-map-btn').classList.toggle('active', state.detailMapMode);

  renderDetailQuickbarAndBanner();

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
  const coColor = companyColors(state.detailCompany, state.detailRoute).bg;
  let html = '';
  dir.stops.forEach((item, idx) => {
    const up = filterUpcomingEtas(item.etas, state.nowSec, 3);
    const isArriving = up[0] && up[0].etaEpochSeconds - state.nowSec < 60;
    const isPinned = isStopPinnedInDir(item, dir.bound);
    const dotBg = isArriving ? 'var(--eta-green)' : coColor;
    const innerBg = isArriving ? 'var(--bg)' : isPinned ? 'var(--eta-amber)' : 'var(--bg)';
    const alt = stopAlt(item.stop, state.lang);

    let fareText = '';
    if (item.fare) {
      if (item.fareHoliday && item.fareHoliday !== item.fare) {
        fareText = tc ? `車資 $${item.fare} · 假日 $${item.fareHoliday}` : `Fare $${item.fare} · Hol. $${item.fareHoliday}`;
      } else {
        fareText = tc ? `車資 $${item.fare}` : `Fare $${item.fare}`;
      }
    }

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
          ${fareText ? `<div class="tl-fare">${escapeHtml(fareText)}</div>` : ''}
        </div>
        <div class="tl-eta" data-eta-stop-idx="${idx}">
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
  const colors = companyColors(state.detailCompany, state.detailRoute);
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

// ---- TIMETABLE / ROUTE NOTICES MODAL SHEET ----

function openModalSheet(type) {
  state.modalType = type;
  if (type === 'notices') {
    state.noticeTab = 'route';
    const notices = getCombinedRouteNotices();
    const firstUrgentOfficial = notices.find((n) => n.source === 'OPERATOR_OFFICIAL' && n.isUrgent);
    state.expandedNoticeId = firstUrgentOfficial?.id || (notices.length === 1 ? notices[0].id : null);
  }
  renderModalSheet();
  document.getElementById('modal-sheet-backdrop').classList.remove('hidden');
}

function closeModalSheet() {
  state.modalType = null;
  document.getElementById('modal-sheet-backdrop').classList.add('hidden');
}

function renderModalSheet() {
  const tc = state.lang === 'TC';
  const panel = document.getElementById('modal-sheet-panel');
  const dir = state.detailDirections[state.detailDirIdx];
  const badgeCls = companyBadgeClass(state.detailCompany, state.detailRoute);

  if (state.modalType === 'timetable') {
    const tt = state.detailTimetable;
    let body = '';
    if (!tt || (!tt.dayGroups?.length && tt.journeyTimeMinutes == null)) {
      body = `<div class="center-state" style="padding:28px 16px;"><p>${
        tc ? '暫未有此方向的公開時間表資料。' : 'No public timetable available for this direction.'
      }</p></div>`;
    } else {
      if (tt.journeyTimeMinutes != null) {
        body += `<div class="timetable-meta">${
          tc ? `參考全程行車時間：約 ${tt.journeyTimeMinutes} 分鐘` : `Estimated journey time: ~${tt.journeyTimeMinutes} min`
        }</div>`;
      }
      body += '<div class="notice-list">';
      for (const g of tt.dayGroups || []) {
        const firstFmt = formatDisplayTimetableTime(g.firstBus, state.lang);
        const lastFmt = formatDisplayTimetableTime(g.lastBus, state.lang);
        const slotsHtml = (g.slots || [])
          .map((s) => {
            const st = formatDisplayTimetableTime(s.startTime, state.lang);
            if (!s.endTime) {
              return `<div class="timetable-slot"><span>${escapeHtml(st)}</span><span>${tc ? '定點班次' : 'Fixed'}</span></div>`;
            }
            const et = formatDisplayTimetableTime(s.endTime, state.lang);
            return `<div class="timetable-slot"><span>${escapeHtml(st)} – ${escapeHtml(et)}</span><span>${
              tc ? `每 ${s.headwayMin} 分鐘` : `Every ${s.headwayMin} min`
            }</span></div>`;
          })
          .join('');
        body += `
          <div class="timetable-card">
            <div class="timetable-day">${escapeHtml(tc ? g.labelTc : g.labelEn)}</div>
            <div class="timetable-range">${escapeHtml(tc ? `首班 ${firstFmt} · 尾班 ${lastFmt}` : `First ${firstFmt} · Last ${lastFmt}`)}</div>
            ${slotsHtml}
          </div>
        `;
      }
      body += '</div>';
    }

    panel.innerHTML = `
      <div class="sheet-handle"></div>
      <div class="modal-header">
        <span class="route-badge sm ${badgeCls}">${escapeHtml(state.detailRoute)}</span>
        <div class="modal-header-title">${escapeHtml(tc ? '服務時間表' : 'Route Timetable')}</div>
        <button class="icon-btn" type="button" data-modal-close aria-label="Close">✕</button>
      </div>
      ${dir ? `<div class="sheet-sub">${escapeHtml((tc ? '往 ' : 'To ') + (tc ? dir.destTc : dir.destEn))}</div>` : ''}
      ${body}
    `;
    panel.querySelector('[data-modal-close]')?.addEventListener('click', closeModalSheet);
    return;
  }

  // Notices modal
  const routeNotices = getCombinedRouteNotices();
  const allTd = state.detailAllTdNotices || [];
  const showing = state.noticeTab === 'route' ? routeNotices : allTd;
  const extUrl = officialOperatorNoticeUrl(state.detailCompany, state.detailRoute, state.lang);
  const opName = operatorDisplayName(state.detailCompany, state.detailRoute, state.lang);

  const formatSyncTime = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return formatHhMm(Math.floor(d.getTime() / 1000));
  };

  const extBoxHtml =
    state.noticeTab === 'route' && extUrl
      ? state.detailNoticesSnapshotFailed
        ? `
      <div class="notice-ext-box">
        <span>${
          tc
            ? `暫時未能載入${opName}官方通告快取（請檢查網絡連線），你可先直接開啟官方頁面查看。`
            : `Unable to load cached official ${opName} notices right now. Open the official page directly below.`
        }</span>
        <a class="notice-link-btn" href="${escapeHtml(extUrl)}" target="_blank" rel="noopener">
          ↗ ${tc ? `開啟${opName}官方通告頁` : `Open Official ${opName} Notices`}
        </a>
      </div>
    `
        : `
      <div class="notice-ext-box" style="flex-direction:row;align-items:center;justify-content:space-between;gap:8px;padding:7px 11px;">
        <span style="font-size:11px;color:var(--text-secondary);">${
          tc
            ? `${opName}官方通告已自動同步${state.detailNoticesUpdatedAt ? `（${formatSyncTime(state.detailNoticesUpdatedAt)}）` : ''}`
            : `Official ${opName} notices synced${state.detailNoticesUpdatedAt ? ` (${formatSyncTime(state.detailNoticesUpdatedAt)})` : ''}`
        }</span>
        <a class="notice-link-btn" style="margin-top:0;padding:4px 9px;font-size:11px;white-space:nowrap;" href="${escapeHtml(extUrl)}" target="_blank" rel="noopener">
          ↗ ${tc ? '官網原文' : 'Official'}
        </a>
      </div>
    `
      : '';

  let listHtml = '';
  if (state.detailLoadingNotices && showing.length === 0) {
    listHtml = `<div class="center-state" style="padding:24px;"><div class="spinner"></div></div>`;
  } else if (showing.length === 0) {
    const emptyMsg =
      state.noticeTab === 'route' && state.detailNoticesSnapshotFailed && extUrl
        ? tc
          ? `未能取得${opName}官方通告清單，請點擊上方「開啟${opName}官方通告頁」查看最新消息。`
          : `Could not load ${opName} official notices. Tap above to open the official page.`
        : tc
        ? '此路線目前沒有改道、改站或特別交通通告。\n你可切換到「全港巴士通告」查看地區道路消息。'
        : 'No diversions, stop changes, or special traffic notices for this route.';
    listHtml = `<div class="center-state" style="padding:24px 12px;"><p>${escapeHtml(emptyMsg)}</p></div>`;
  } else {
    listHtml = showing
      .map((n) => {
        const isExp = state.expandedNoticeId === n.id;
        let srcLabel = '';
        let srcCls = 'info';
        if (n.source === 'OPERATOR_OFFICIAL') {
          srcLabel = tc ? (n.isUrgent ? `${opName} 即時交通` : `${opName} 通告`) : n.isUrgent ? `${opName} Live` : `${opName} Notice`;
          srcCls = n.isUrgent ? 'urgent' : 'warn';
        } else if (n.source === 'OPERATOR_REMARK') {
          srcLabel = tc ? '即時服務提示' : 'Live Service';
          srcCls = 'warn';
        } else if (n.source === 'TD_SPECIAL_NEWS') {
          srcLabel = tc ? '運輸署特別交通消息' : 'TD Special News';
          srcCls = 'urgent';
        } else {
          srcLabel = tc ? '運輸署交通通告' : 'TD Traffic Notice';
          srcCls = 'info';
        }
        return `
          <div class="notice-card" data-notice-id="${escapeHtml(n.id)}">
            <div class="notice-card-top">
              <span class="notice-source-pill ${srcCls}">${escapeHtml(srcLabel)}</span>
              ${n.dateText ? `<span class="notice-date">${escapeHtml(n.dateText)}</span>` : ''}
            </div>
            <div class="notice-title-row">
              <div class="notice-title">${escapeHtml(tc ? n.titleTc : n.titleEn)}</div>
              <span style="color:var(--text-secondary);">${isExp ? '⌃' : '⌄'}</span>
            </div>
            ${
              isExp
                ? `<div class="notice-body">${escapeHtml(tc ? n.contentTc : n.contentEn)}${
                    n.detailUrl
                      ? `<div><a class="notice-link-btn" href="${escapeHtml(n.detailUrl)}" target="_blank" rel="noopener">↗ ${
                          tc ? '查看官方完整通告 (PDF / 網頁)' : 'Open Official Notice'
                        }</a></div>`
                      : ''
                  }</div>`
                : ''
            }
          </div>
        `;
      })
      .join('');
  }

  panel.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="modal-header">
      <span class="route-badge sm ${badgeCls}">${escapeHtml(state.detailRoute)}</span>
      <div class="modal-header-title">${tc ? '路線消息（改路／改站）' : 'Route Notices'}</div>
      <button class="icon-btn" type="button" data-notice-refresh aria-label="Refresh">↻</button>
    </div>
    <div class="modal-tabs">
      <button class="modal-tab ${state.noticeTab === 'route' ? 'active' : ''}" type="button" data-ntab="route">
        ${tc ? `此路線相關 (${routeNotices.length})` : `This Route (${routeNotices.length})`}
      </button>
      <button class="modal-tab ${state.noticeTab === 'all' ? 'active' : ''}" type="button" data-ntab="all">
        ${tc ? `全港巴士通告 (${allTd.length})` : `All HK Bus (${allTd.length})`}
      </button>
    </div>
    ${extBoxHtml}
    <div class="notice-list">${listHtml}</div>
  `;

  panel.querySelector('[data-notice-refresh]')?.addEventListener('click', () => loadDetailTimetableAndNotices(true));
  panel.querySelectorAll('[data-ntab]').forEach((b) => {
    b.addEventListener('click', () => {
      state.noticeTab = b.getAttribute('data-ntab');
      state.expandedNoticeId = null;
      renderModalSheet();
    });
  });
  panel.querySelectorAll('[data-notice-id]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('a')) return;
      const id = el.getAttribute('data-notice-id');
      state.expandedNoticeId = state.expandedNoticeId === id ? null : id;
      renderModalSheet();
    });
  });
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
  const [res, pRes] = await Promise.all([
    repo
      .fetchSingleStopEta(
        state.detailCompany,
        state.detailRoute,
        state.detailServiceType,
        dir.bound,
        item.stop.stopId,
        item.seq,
        state.lang
      )
      .catch(() => null),
    item.partnerStop
      ? repo
          .fetchSingleStopEta(
            item.partnerStop.company,
            state.detailRoute,
            item.partnerStop.serviceType,
            item.partnerStop.bound,
            item.partnerStop.stopId,
            item.partnerStop.seq,
            state.lang
          )
          .catch(() => null)
      : Promise.resolve(null),
  ]);
  if (!res || state.detailDirIdx !== dirIdx || !state.detailDirections[dirIdx]?.stops?.[idx]) return;
  const mergedEtas = pRes?.etas?.length
    ? repo.mergeJointEtas(res.etas, pRes.etas, state.detailCompany, item.partnerStop.company)
    : res.etas;
  state.detailDirections[dirIdx].stops[idx] = {
    ...item,
    etas: mergedEtas,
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

  let fareLabel = '';
  if (item.fare) {
    fareLabel =
      item.fareHoliday && item.fareHoliday !== item.fare
        ? tc
          ? `車資：$${item.fare}（平日） / $${item.fareHoliday}（假日）`
          : `Fare: $${item.fare} (Weekday) / $${item.fareHoliday} (Holiday)`
        : tc
        ? `車資：$${item.fare}`
        : `Fare: $${item.fare}`;
  }

  let etaHtml = '';
  if (!item.loaded) {
    etaHtml = `<div style="color:var(--text-secondary);font-size:13.5px;">${tc ? '正在載入到站時間...' : 'Loading arrival times...'}</div>`;
  } else if (upcoming.length === 0) {
    const note = (tc ? item.noteTc || item.noteEn : item.noteEn || item.noteTc) || (tc ? '暫時沒有班次資料' : 'No upcoming buses');
    etaHtml = `<div style="color:var(--text-secondary);font-size:13.5px;">${escapeHtml(note)}</div>`;
  } else {
    const anyDeparted = upcoming.some((e) => Boolean(e.departed) && !e.scheduled);
    etaHtml = upcoming
      .map((eta, i) => {
        const t = eta.etaEpochSeconds;
        const isSoon = t - state.nowSec < 240;
        const isDeparted = Boolean(eta.departed) && !eta.scheduled;
        const isLive = isDeparted && Boolean(eta.liveConfirmed);
        const cls = isSoon && isDeparted ? 'eta-green' : isLive ? '' : isDeparted ? '' : 'eta-amber';
        const badgeText = isLive
          ? tc ? '已開出 · 實時' : 'Departed · Live'
          : isDeparted
          ? tc ? '預計班次' : 'Estimated'
          : tc ? '原定班次' : 'Scheduled';
        const badgeCls = isLive ? (isSoon ? 'green' : '') : isDeparted ? 'neutral' : 'amber';
        const timeLabel = (isDeparted ? (tc ? '預計 ' : 'Est. ') : tc ? '原定 ' : 'Sch. ') + formatHhMm(t);
        const opTagHtml = eta.operatorTag
          ? `<span class="eta-op-pill ${eta.operatorTag}">${escapeHtml(companyDisplayName(eta.operatorTag, state.lang))}</span>`
          : '';
        const rmk = etaRemark(eta, state.lang);
        return `
          <div style="display:flex;flex-direction:column;gap:3px;">
            <div class="sheet-eta-row">
              <div class="sheet-eta-left">
                <span style="color:var(--text-secondary);font-size:13px;">${i + 1}.</span>
                <span class="${isDeparted ? '' : 'eta-amber'}" style="font-size:16px;font-weight:700;">${timeLabel}</span>
                <span class="${cls}" style="font-size:14px;font-weight:600;">${escapeHtml(formatEtaMinutes(t, state.nowSec, state.lang))}</span>
                ${eta.wheelchair ? '<span class="wc-icon">♿</span>' : ''}
              </div>
              <div class="eta-badges-row">${opTagHtml}<span class="eta-live-pill ${badgeCls}">${badgeText}</span></div>
            </div>
            ${eta.variantNote || rmk ? `<div style="font-size:11px;color:var(--text-secondary);padding-left:18px;">${escapeHtml(eta.variantNote || rmk)}</div>` : ''}
          </div>
        `;
      })
      .join('');
    if (anyDeparted) {
      etaHtml += `<div style="font-size:11px;color:var(--text-secondary);border-top:0.5px solid var(--divider);padding-top:6px;">${
        tc ? '預計到達時間會受實際路面交通狀況影響。' : 'Estimated arrival times may be affected by traffic conditions.'
      }</div>`;
    }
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
    ${fareLabel ? `<div style="font-size:12px;color:var(--accent);font-weight:600;">${escapeHtml(fareLabel)}</div>` : ''}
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

function onAppResume() {
  const now = Date.now();
  if (now - state.lastResumeRefreshMs < 2000) return;
  state.lastResumeRefreshMs = now;
  state.nowSec = Math.floor(now / 1000);
  if (state.detailOpen) {
    refreshDetailEtasNow();
    loadDetailTimetableAndNotices(false);
  } else {
    refreshHomeNow();
  }
}

async function boot() {
  applyThemePalette(state.theme);
  applyStaticLabels();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab')));
  });

  document.getElementById('home-refresh-btn').addEventListener('click', refreshHomeNow);
  document.getElementById('home-edit-btn').addEventListener('click', () => {
    state.homeEditing = !state.homeEditing;
    renderHome();
  });

  const searchInput = document.getElementById('search-input');
  searchInput.addEventListener('input', () => {
    state.searchQuery = searchInput.value;
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => runSearchNow(true), 120);
  });
  document.getElementById('search-clear-btn').addEventListener('click', () => {
    state.searchQuery = '';
    searchInput.value = '';
    runSearchNow(true);
  });
  document.getElementById('search-sync-btn').addEventListener('click', () => forceRefreshCatalog('search'));

  document.getElementById('nearby-map-btn').addEventListener('click', () => {
    state.nearbyMapMode = !state.nearbyMapMode;
    renderNearby();
  });
  document.getElementById('nearby-locate-btn').addEventListener('click', requestLocationAndSearch);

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
    loadDetailTimetableAndNotices(false);
  });
  document.getElementById('detail-map-btn').addEventListener('click', () => {
    state.detailMapMode = !state.detailMapMode;
    renderDetail();
  });
  document.getElementById('detail-refresh-btn').addEventListener('click', () => {
    refreshDetailEtasNow();
    loadDetailTimetableAndNotices(true);
  });

  document.getElementById('stop-sheet-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'stop-sheet-backdrop') closeStopSheet();
  });
  document.getElementById('modal-sheet-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modal-sheet-backdrop') closeModalSheet();
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) onAppResume();
  });
  window.addEventListener('pageshow', onAppResume);

  await repo.init();
  await loadHomeCards();
  state.lastResumeRefreshMs = Date.now();
  refreshHomeNow();

  const updateVisibleEtaCountdowns = () => {
    const tc = state.lang === 'TC';
    if (state.detailOpen) {
      const dir = state.detailDirections[state.detailDirIdx];
      if (!state.detailMapMode && !state.detailLoading && dir) {
        document.querySelectorAll('[data-eta-stop-idx]').forEach((el) => {
          const idx = Number(el.getAttribute('data-eta-stop-idx'));
          const item = dir.stops[idx];
          if (!item) return;
          el.innerHTML = renderEtaColumnHtml({
            etas: item.etas,
            note: tc ? item.noteTc || item.noteEn : item.noteEn || item.noteTc,
            loaded: item.loaded,
            failed: false,
            nowSec: state.nowSec,
            lang: state.lang,
          });
        });
      }
      if (state.detailSelectedStopIdx != null) renderStopSheet();
    } else if (state.tab === 'home') {
      renderHomeHeaderSub();
      if (!state.homeEditing) {
        document.querySelectorAll('[data-eta-card-id]').forEach((el) => {
          const id = Number(el.getAttribute('data-eta-card-id'));
          const card = state.cards.find((c) => c.id === id);
          if (!card) return;
          const etaRes = state.homeEtas.get(card.id) || null;
          const isFailed = !etaRes && state.homeFailedIds.has(card.id);
          const note = etaRes ? (tc ? etaRes.noteTc : etaRes.noteEn) : '';
          el.innerHTML = renderEtaColumnHtml({
            etas: etaRes?.etas || [],
            note,
            loaded: Boolean(etaRes),
            failed: isFailed,
            nowSec: state.nowSec,
            lang: state.lang,
          });
        });
      }
    } else if (state.tab === 'nearby' && state.nearbyExpandedKey) {
      document.querySelectorAll('[data-eta-nearby]').forEach((el) => {
        const [k, idxStr] = el.getAttribute('data-eta-nearby').split('|');
        const r = state.nearbyGroupEtas.get(k)?.[Number(idxStr)];
        if (!r) return;
        el.innerHTML = renderEtaColumnHtml({
          etas: r.etas,
          note: '',
          loaded: true,
          failed: false,
          nowSec: state.nowSec,
          lang: state.lang,
          showBadges: false,
        });
      });
    }
  };

  setInterval(() => {
    state.nowSec = Math.floor(Date.now() / 1000);
    updateVisibleEtaCountdowns();
  }, 1000);

  setInterval(() => {
    if (state.tab === 'home' && !state.detailOpen && !document.hidden) {
      refreshHomeNow();
    }
  }, 30000);
}

boot();
