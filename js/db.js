// HK Bus Live — IndexedDB storage & Repository (full parity with Android v1.4.3)

import * as api from './api.js';
import {
  alignSegmentsToStops,
  compareRouteNumber,
  deduplicateNearbyRoutes,
  defaultPinnedCards,
  filterEtaRowsBySeq,
  filterNoticesForRoute,
  groupNearbyStops,
  haversineMeters,
  isScheduledBus,
  niceCase,
  parseBusTimestamp,
  parseIntOrNull,
} from './utils.js';

const DB_NAME = 'hkbus_ios_v1';
const DB_VERSION = 2;
const CATALOG_SCHEMA_VERSION = 2;
const CATALOG_TTL_MS = 24 * 60 * 60 * 1000;
const GTFS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const POLYLINE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const TD_NOTICES_TTL_MS = 15 * 60 * 1000;
const OPERATOR_NOTICES_TTL_MS = 5 * 60 * 1000;

export const Prefs = {
  getLanguage() {
    const v = localStorage.getItem('hkbus_lang');
    return v === 'EN' ? 'EN' : 'TC';
  },
  setLanguage(lang) {
    localStorage.setItem('hkbus_lang', lang);
  },
  getThemePalette() {
    const v = localStorage.getItem('hkbus_theme_palette');
    if (v === 'COFFEE' || v === 'OCEAN_BLUE') return v;
    return 'DEFAULT';
  },
  setThemePalette(palette) {
    localStorage.setItem('hkbus_theme_palette', palette);
  },
  getMapStyle() {
    const v = localStorage.getItem('hkbus_map_style');
    if (v === 'LANDSD_SATELLITE' || v === 'CARTO_AUTO') return v;
    return 'LANDSD_MAP';
  },
  setMapStyle(style) {
    localStorage.setItem('hkbus_map_style', style);
  },
  getNum(key) {
    return Number(localStorage.getItem(key) || '0') || 0;
  },
  setNum(key, val) {
    localStorage.setItem(key, String(val));
  },
  getBool(key) {
    return localStorage.getItem(key) === '1';
  },
  setBool(key, val) {
    localStorage.setItem(key, val ? '1' : '0');
  },
};

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('routes')) {
        db.createObjectStore('routes', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('stops')) {
        const s = db.createObjectStore('stops', { keyPath: 'key' });
        s.createIndex('by_company', 'company', { unique: false });
      }
      if (!db.objectStoreNames.contains('route_stops')) {
        db.createObjectStore('route_stops', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('stop_routes')) {
        db.createObjectStore('stop_routes', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('route_gtfs')) {
        db.createObjectStore('route_gtfs', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('route_polylines')) {
        db.createObjectStore('route_polylines', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('pinned_cards')) {
        db.createObjectStore('pinned_cards', { keyPath: 'id', autoIncrement: true });
      }
      // v2 stores (preserving existing pinned_cards)
      if (!db.objectStoreNames.contains('route_timetables')) {
        db.createObjectStore('route_timetables', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('route_fares')) {
        db.createObjectStore('route_fares', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('joint_routes')) {
        db.createObjectStore('joint_routes', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('traffic_notices')) {
        db.createObjectStore('traffic_notices', { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbReq(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

const rKey = (company, route, bound, serviceType) => `${company}|${route}|${bound}|${serviceType || ''}`;
const sKey = (company, stopId) => `${company}|${stopId}`;

export class BusRepository {
  constructor() {
    this._dbPromise = openDb();
    this._routesCache = null;
    this._stopsCache = null;
    this._jointRoutesCache = null;
    this._catalogLock = null;
    this._kmbStopsLock = null;
    this._gtfsLock = null;
    this._operatorNoticesCache = new Map();
    this._snapshotCache = null; // { ts, data }
    this._tdNoticesLock = null;
    this._lastCtbValidBounds = null;
  }

  async _db() {
    return this._dbPromise;
  }

  async init() {
    if (!Prefs.getBool('hkbus_seeded')) {
      const defaults = defaultPinnedCards();
      if (defaults.length > 0) {
        const existing = await this.getPinnedCards();
        if (existing.length === 0) {
          const db = await this._db();
          const tx = db.transaction('pinned_cards', 'readwrite');
          const store = tx.objectStore('pinned_cards');
          for (const c of defaults) store.add(c);
          await txDone(tx);
        }
      }
      Prefs.setBool('hkbus_seeded', true);
    }

    // One-time schema v2 upgrade sync (populates fares, timetables, joint routes & filters CTB ghosts)
    if (Prefs.getNum('hkbus_catalog_schema') < CATALOG_SCHEMA_VERSION) {
      // Clear stale routes/gtfs sync timestamps so next ensures refresh cleanly while keeping pinned_cards
      Prefs.setNum('hkbus_routes_synced', 0);
      Prefs.setNum('hkbus_gtfs_synced', 0);
      Prefs.setNum('hkbus_catalog_schema', CATALOG_SCHEMA_VERSION);
    }
  }

  // ---- Pinned Cards ----

  async getPinnedCards() {
    const db = await this._db();
    const rows = await idbReq(db.transaction('pinned_cards', 'readonly').objectStore('pinned_cards').getAll());
    return rows.sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  }

  async upsertPinnedCard(card) {
    const db = await this._db();
    const all = await this.getPinnedCards();
    const match = all.find(
      (c) =>
        c.company === card.company &&
        c.route === card.route &&
        (c.serviceType || '') === (card.serviceType || '') &&
        c.bound === card.bound
    );
    const tx = db.transaction('pinned_cards', 'readwrite');
    const store = tx.objectStore('pinned_cards');
    if (match) {
      store.put({
        ...card,
        id: match.id,
        sortOrder: match.sortOrder,
      });
    } else {
      const maxOrder = all.reduce((m, c) => Math.max(m, c.sortOrder ?? 0), -1);
      const { id, ...rest } = card;
      store.add({ ...rest, sortOrder: maxOrder + 1 });
    }
    await txDone(tx);
  }

  async removePinnedCard(id) {
    const db = await this._db();
    const tx = db.transaction('pinned_cards', 'readwrite');
    tx.objectStore('pinned_cards').delete(id);
    await txDone(tx);
  }

  async movePinnedCard(id, moveUp) {
    const list = await this.getPinnedCards();
    const idx = list.findIndex((c) => c.id === id);
    if (idx < 0) return;
    const targetIdx = moveUp ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= list.length) return;
    const a = list[idx];
    const b = list[targetIdx];
    const tmp = a.sortOrder;
    const db = await this._db();
    const tx = db.transaction('pinned_cards', 'readwrite');
    const store = tx.objectStore('pinned_cards');
    store.put({ ...a, sortOrder: b.sortOrder });
    store.put({ ...b, sortOrder: tmp === b.sortOrder ? targetIdx : tmp });
    await txDone(tx);
  }

  // ---- Routes & Stops Catalog ----

  async _getAllRoutesInternal() {
    if (this._routesCache) return this._routesCache;
    const db = await this._db();
    const rows = await idbReq(db.transaction('routes', 'readonly').objectStore('routes').getAll());
    this._routesCache = rows;
    return rows;
  }

  async _replaceAllRoutes(routes) {
    const db = await this._db();
    const tx = db.transaction('routes', 'readwrite');
    const store = tx.objectStore('routes');
    store.clear();
    const records = [];
    for (const r of routes) {
      const rec = { ...r, key: rKey(r.company, r.route, r.bound, r.serviceType) };
      store.put(rec);
      records.push(rec);
    }
    await txDone(tx);
    this._routesCache = records;
  }

  async _upsertStops(stops) {
    if (!stops?.length) return;
    const db = await this._db();
    const tx = db.transaction('stops', 'readwrite');
    const store = tx.objectStore('stops');
    for (const s of stops) {
      store.put({ ...s, key: sKey(s.company, s.stopId) });
    }
    await txDone(tx);
    this._stopsCache = null;
  }

  async _hasCompanyStop(company) {
    const db = await this._db();
    const idx = db.transaction('stops', 'readonly').objectStore('stops').index('by_company');
    const count = await idbReq(idx.count(company));
    return count > 0;
  }

  async ensureGtfsMappings(force = false) {
    if (this._gtfsLock) return this._gtfsLock;
    this._gtfsLock = (async () => {
      const now = Date.now();
      const db = await this._db();
      const gtfsCount = await idbReq(db.transaction('route_gtfs', 'readonly').objectStore('route_gtfs').count());
      const faresCount = await idbReq(db.transaction('route_fares', 'readonly').objectStore('route_fares').count());
      const ttCount = await idbReq(db.transaction('route_timetables', 'readonly').objectStore('route_timetables').count());
      const hasCtb = await this._hasCompanyStop('CTB');
      const hasNlb = await this._hasCompanyStop('NLB');
      const hasData = gtfsCount > 0 && faresCount > 0 && ttCount > 0 && hasCtb && hasNlb;
      const expired = now - Prefs.getNum('hkbus_gtfs_synced') > GTFS_TTL_MS;
      if (!force && hasData && !expired) return true;

      const bundle = await api.fetchRouteFareBundle().catch(() => null);
      if (bundle && bundle.gtfsEntries.length > 0) {
        await this._saveRouteFareBundle(bundle);
        this._lastCtbValidBounds = bundle.ctbValidBounds;
        Prefs.setNum('hkbus_gtfs_synced', now);
        return true;
      }
      return false;
    })().finally(() => {
      this._gtfsLock = null;
    });
    return this._gtfsLock;
  }

  async ensureRouteCatalog(force = false) {
    if (this._catalogLock) return this._catalogLock;
    this._catalogLock = (async () => {
      const now = Date.now();
      const existing = await this._getAllRoutesInternal();
      const hasData = existing.length > 0;
      const expired = now - Prefs.getNum('hkbus_routes_synced') > CATALOG_TTL_MS;
      if (!force && hasData && !expired) return true;

      await this.ensureGtfsMappings(false);
      const validBounds = this._lastCtbValidBounds;

      const [kmb, ctb, nlb] = await Promise.all([
        api.fetchKmbAllRoutes().catch(() => null),
        api.fetchCtbAllRoutes(validBounds).catch(() => null),
        api.fetchNlbAllRoutes().catch(() => null),
      ]);
      const combined = [...(kmb || []), ...(ctb || []), ...(nlb || [])];
      if (combined.length > 0 && (kmb || ctb || !hasData)) {
        await this._replaceAllRoutes(combined);
        Prefs.setNum('hkbus_routes_synced', now);
        return true;
      }
      return false;
    })().finally(() => {
      this._catalogLock = null;
    });
    return this._catalogLock;
  }

  async ensureKmbStopsCatalog(force = false) {
    if (this._kmbStopsLock) return this._kmbStopsLock;
    this._kmbStopsLock = (async () => {
      const now = Date.now();
      const hasData = await this._hasCompanyStop('KMB');
      const expired = now - Prefs.getNum('hkbus_kmb_stops_synced') > CATALOG_TTL_MS;
      if (!force && hasData && !expired) return true;

      const stops = await api.fetchKmbAllStops().catch(() => null);
      if (stops && stops.length > 0) {
        await this._upsertStops(stops);
        Prefs.setNum('hkbus_kmb_stops_synced', now);
        return true;
      }
      return false;
    })().finally(() => {
      this._kmbStopsLock = null;
    });
    return this._kmbStopsLock;
  }

  async _saveRouteFareBundle(bundle) {
    const db = await this._db();
    // 1. GTFS mappings
    {
      const tx = db.transaction('route_gtfs', 'readwrite');
      const store = tx.objectStore('route_gtfs');
      store.clear();
      for (const e of bundle.gtfsEntries) {
        store.put({ ...e, key: rKey(e.company, e.route, e.bound, e.serviceType) });
      }
      await txDone(tx);
    }
    // 2. Timetables
    if (bundle.timetables?.length) {
      const tx = db.transaction('route_timetables', 'readwrite');
      const store = tx.objectStore('route_timetables');
      store.clear();
      for (const t of bundle.timetables) {
        store.put({ ...t, key: rKey(t.company, t.route, t.bound, t.serviceType) });
      }
      await txDone(tx);
    }
    // 3. Fares
    if (bundle.fares?.length) {
      const tx = db.transaction('route_fares', 'readwrite');
      const store = tx.objectStore('route_fares');
      store.clear();
      for (const f of bundle.fares) {
        store.put({ ...f, key: rKey(f.company, f.route, f.bound, f.serviceType) });
      }
      await txDone(tx);
    }
    // 4. Joint routes
    if (bundle.jointRoutes?.length) {
      const tx = db.transaction('joint_routes', 'readwrite');
      const store = tx.objectStore('joint_routes');
      store.clear();
      for (const j of bundle.jointRoutes) {
        store.put({ ...j, key: `${j.route}|${j.kmbBound}|${j.ctbBound}|${j.serviceType}` });
      }
      await txDone(tx);
      this._jointRoutesCache = bundle.jointRoutes;
    }
    // 5. CTB & NLB stops
    if (bundle.ctbNlbStops.length > 0) {
      await this._upsertStops(bundle.ctbNlbStops);
    }
    // 6. Seed route_stops where no fresh API data exists + build stop_routes reverse index
    if (bundle.ctbNlbRouteStops.length > 0) {
      await this._seedRouteStopsIfNotFresh(bundle.ctbNlbRouteStops);
    }
  }

  async _seedRouteStopsIfNotFresh(seeds) {
    const db = await this._db();
    const existingAll = await idbReq(db.transaction('route_stops', 'readonly').objectStore('route_stops').getAll());
    const freshKeys = new Set(existingAll.filter((r) => r.updatedAt > 0).map((r) => r.key));

    const revMap = new Map();
    const tx = db.transaction(['route_stops', 'stop_routes'], 'readwrite');
    const rsStore = tx.objectStore('route_stops');
    const srStore = tx.objectStore('stop_routes');

    for (const seed of seeds) {
      const k = rKey(seed.company, seed.route, seed.bound, seed.serviceType);
      if (!freshKeys.has(k)) {
        rsStore.put({
          key: k,
          company: seed.company,
          route: seed.route,
          bound: seed.bound,
          serviceType: seed.serviceType,
          items: seed.stops,
          updatedAt: 0,
        });
      }
      const routeRef = { company: seed.company, route: seed.route, bound: seed.bound, serviceType: seed.serviceType };
      for (const [, stopId] of seed.stops) {
        const sk = sKey(seed.company, stopId);
        let list = revMap.get(sk);
        if (!list) {
          list = [];
          revMap.set(sk, list);
        }
        if (!list.some((x) => x.route === routeRef.route && x.bound === routeRef.bound && x.serviceType === routeRef.serviceType)) {
          list.push(routeRef);
        }
      }
    }

    for (const [sk, routes] of revMap.entries()) {
      srStore.put({ key: sk, routes });
    }
    await txDone(tx);
  }

  async _updateReverseIndexForRoute(company, route, bound, serviceType, items) {
    if (company === 'KMB') return;
    const db = await this._db();
    const uniqueStopIds = [...new Set(items.map(([, id]) => id))];
    const tx = db.transaction('stop_routes', 'readwrite');
    const store = tx.objectStore('stop_routes');
    for (const sid of uniqueStopIds) {
      const sk = sKey(company, sid);
      const existing = await idbReq(store.get(sk));
      const routes = existing?.routes ? [...existing.routes] : [];
      if (!routes.some((x) => x.route === route && x.bound === bound && (x.serviceType || '') === (serviceType || ''))) {
        routes.push({ company, route, bound, serviceType: serviceType || '' });
        store.put({ key: sk, routes });
      }
    }
    await txDone(tx);
  }

  async _getRouteStopEntry(company, route, bound, serviceType) {
    const db = await this._db();
    return idbReq(
      db.transaction('route_stops', 'readonly').objectStore('route_stops').get(rKey(company, route, bound, serviceType))
    );
  }

  async _saveRouteStops(company, route, bound, serviceType, items, updatedAt = Date.now()) {
    const db = await this._db();
    const tx = db.transaction('route_stops', 'readwrite');
    tx.objectStore('route_stops').put({
      key: rKey(company, route, bound, serviceType),
      company,
      route,
      bound,
      serviceType: serviceType || '',
      items,
      updatedAt,
    });
    await txDone(tx);
    await this._updateReverseIndexForRoute(company, route, bound, serviceType, items);
  }

  async _getStopsByIds(company, stopIds) {
    const db = await this._db();
    const store = db.transaction('stops', 'readonly').objectStore('stops');
    const unique = [...new Set(stopIds)];
    const map = new Map();
    await Promise.all(
      unique.map(async (id) => {
        const s = await idbReq(store.get(sKey(company, id)));
        if (s) map.set(id, s);
      })
    );
    return map;
  }

  async _getFareEntry(company, route, bound, serviceType) {
    const db = await this._db();
    return idbReq(
      db.transaction('route_fares', 'readonly').objectStore('route_fares').get(rKey(company, route, bound, serviceType))
    );
  }

  async loadRouteTimetable(company, route, bound, serviceType) {
    await this.ensureGtfsMappings(false);
    const db = await this._db();
    const exact = await idbReq(
      db.transaction('route_timetables', 'readonly').objectStore('route_timetables').get(rKey(company, route, bound, serviceType))
    );
    if (exact) return exact;
    const all = await idbReq(db.transaction('route_timetables', 'readonly').objectStore('route_timetables').getAll());
    return all.find((t) => t.company === company && t.route === route && t.bound === bound) || null;
  }

  async _getAllJointRoutes() {
    if (this._jointRoutesCache) return this._jointRoutesCache;
    const db = await this._db();
    const rows = await idbReq(db.transaction('joint_routes', 'readonly').objectStore('joint_routes').getAll());
    this._jointRoutesCache = rows;
    return rows;
  }

  async getJointPartner(company, route, bound, serviceType) {
    if (company === 'NLB') return null;
    const all = await this._getAllJointRoutes();
    if (company === 'KMB') {
      const st = serviceType || '1';
      return (
        all.find((j) => j.route === route && j.kmbBound === bound && j.serviceType === st) ||
        all.find((j) => j.route === route && j.kmbBound === bound) ||
        null
      );
    }
    return (
      all.find((j) => j.route === route && j.ctbBound === bound && j.serviceType === '1') ||
      all.find((j) => j.route === route && j.ctbBound === bound) ||
      null
    );
  }

  async searchRoutes(query, companyFilter) {
    const q = String(query ?? '').trim();
    const qLower = q.toLowerCase();
    const all = await this._getAllRoutesInternal();
    const filtered = all.filter((r) => {
      if (companyFilter && r.company !== companyFilter) return false;
      if (!qLower) return true;
      return (
        r.route.toLowerCase().includes(qLower) ||
        r.origEn.toLowerCase().includes(qLower) ||
        r.origTc.toLowerCase().includes(qLower) ||
        r.destEn.toLowerCase().includes(qLower) ||
        r.destTc.toLowerCase().includes(qLower)
      );
    });
    const coRank = { KMB: 0, CTB: 1, NLB: 2 };
    filtered.sort((a, b) => {
      if (qLower) {
        const aExact = a.route.toLowerCase() === qLower;
        const bExact = b.route.toLowerCase() === qLower;
        if (aExact !== bExact) return aExact ? -1 : 1;
        const aPref = a.route.toLowerCase().startsWith(qLower);
        const bPref = b.route.toLowerCase().startsWith(qLower);
        if (aPref !== bPref) return aPref ? -1 : 1;
      }
      const numCmp = compareRouteNumber(a.route, b.route);
      if (numCmp !== 0) return numCmp;
      const coCmp = (coRank[a.company] ?? 9) - (coRank[b.company] ?? 9);
      if (coCmp !== 0) return coCmp;
      const bCmp = String(a.bound).localeCompare(String(b.bound));
      if (bCmp !== 0) return bCmp;
      return (parseIntOrNull(a.serviceType) ?? 99) - (parseIntOrNull(b.serviceType) ?? 99);
    });
    return filtered;
  }

  // ---- Route Directions ----

  async loadRouteDirections(company, route, serviceType) {
    await this.ensureRouteCatalog(false);
    await this.ensureGtfsMappings(false);
    if (company === 'KMB') await this.ensureKmbStopsCatalog(false);

    const getMeta = async () => {
      const all = await this._getAllRoutesInternal();
      return all.filter(
        (r) =>
          r.company === company &&
          r.route === route &&
          (company !== 'KMB' || !serviceType || r.serviceType === serviceType)
      );
    };

    let metaRoutes = await getMeta();
    if (metaRoutes.length === 0) {
      await this.ensureRouteCatalog(true);
      metaRoutes = await getMeta();
    }

    if (company === 'KMB') return this._loadKmbDirections(route, serviceType || '1', metaRoutes);
    if (company === 'CTB') return this._loadCtbDirections(route, metaRoutes);
    return this._loadNlbDirections(metaRoutes);
  }

  _attachFaresAndPartner(stops, fareEntry, joint, company) {
    const fares = fareEntry?.fares || [];
    const faresHoliday = fareEntry?.faresHoliday || [];
    const partnerStops = joint ? (company === 'KMB' ? joint.ctbStops : joint.kmbStops) : [];
    const partnerCo = joint ? (company === 'KMB' ? 'CTB' : 'KMB') : null;
    const partnerBound = joint ? (company === 'KMB' ? joint.ctbBound : joint.kmbBound) : null;
    const partnerSvc = joint ? (company === 'KMB' ? '' : joint.serviceType) : '';

    return stops.map((item, idx) => {
      const fare = fares[idx] || (fares.length > 0 && idx === 0 ? fares[0] : null);
      const fareHoliday = faresHoliday[idx] || (faresHoliday.length > 0 && idx === 0 ? faresHoliday[0] : null);
      const pStopId = partnerStops && partnerStops.length === stops.length ? partnerStops[idx] : null;
      return {
        ...item,
        fare: fare || null,
        fareHoliday: fareHoliday || null,
        partnerStop: pStopId
          ? { company: partnerCo, bound: partnerBound, serviceType: partnerSvc, stopId: pStopId, seq: idx + 1 }
          : null,
      };
    });
  }

  async _loadKmbDirections(route, serviceType, metaRoutes) {
    const metaMap = new Map(metaRoutes.map((m) => [m.bound, m]));
    const bounds = ['O', 'I'].filter((b) => metaMap.has(b) || metaMap.size === 0);
    const sem = api.createSemaphore(6);

    const dirs = await Promise.all(
      bounds.map(async (b) => {
        const entry = await this._getRouteStopEntry('KMB', route, b, serviceType);
        let seqIds = entry?.items || [];
        const isStale = Date.now() - (entry?.updatedAt || 0) > CATALOG_TTL_MS;
        if (seqIds.length === 0 || isStale) {
          const fetched = await api.fetchKmbRouteStops(route, b, serviceType).catch(() => null);
          if (fetched && fetched.length > 0) {
            seqIds = fetched;
            await this._saveRouteStops('KMB', route, b, serviceType, seqIds);
          }
        }
        if (seqIds.length === 0) return null;

        const [cached, fareEntry, joint] = await Promise.all([
          this._getStopsByIds('KMB', seqIds.map(([, id]) => id)),
          this._getFareEntry('KMB', route, b, serviceType),
          this.getJointPartner('KMB', route, b, serviceType),
        ]);
        const missing = [...new Set(seqIds.map(([, id]) => id).filter((id) => !cached.has(id)))];
        if (missing.length > 0) {
          const fetchedStops = (
            await Promise.all(missing.map((id) => sem(() => api.fetchKmbStopInfo(id).catch(() => null))))
          ).filter(Boolean);
          if (fetchedStops.length > 0) {
            await this._upsertStops(fetchedStops);
            for (const s of fetchedStops) cached.set(s.stopId, s);
          }
        }

        const rawStops = seqIds.map(([seq, id]) => ({
          seq,
          stop: cached.get(id) || { company: 'KMB', stopId: id, nameEn: `Stop ${seq}`, nameTc: `車站 ${seq}`, lat: null, lon: null },
          etas: [],
          noteEn: '',
          noteTc: '',
          loaded: false,
        }));
        const stops = this._attachFaresAndPartner(rawStops, fareEntry, joint, 'KMB');
        const meta = metaMap.get(b);
        return {
          bound: b,
          origEn: meta?.origEn || stops[0]?.stop.nameEn || '',
          origTc: meta?.origTc || stops[0]?.stop.nameTc || '',
          destEn: meta?.destEn || stops[stops.length - 1]?.stop.nameEn || '',
          destTc: meta?.destTc || stops[stops.length - 1]?.stop.nameTc || '',
          fullFare: fareEntry?.fares?.[0] || null,
          jointPartner: joint ? { company: 'CTB', bound: joint.ctbBound, serviceType: '' } : null,
          stops,
        };
      })
    );
    return dirs.filter(Boolean);
  }

  async _loadCtbDirections(route, metaRoutes) {
    const metaMap = new Map(metaRoutes.map((m) => [m.bound, m]));
    const sem = api.createSemaphore(6);

    const dirs = await Promise.all(
      ['O', 'I'].filter((b) => metaMap.has(b) || metaMap.size === 0).map(async (b) => {
        const entry = await this._getRouteStopEntry('CTB', route, b, '');
        let seqIds = entry?.items || [];
        const isStale = Date.now() - (entry?.updatedAt || 0) > CATALOG_TTL_MS;
        if (seqIds.length === 0 || isStale) {
          const fetched = await api.fetchCtbRouteStops(route, b).catch(() => null);
          if (fetched && fetched.length > 0) {
            seqIds = fetched;
            await this._saveRouteStops('CTB', route, b, '', seqIds);
          }
        }
        if (seqIds.length === 0) return null;

        const [cached, fareEntry, joint] = await Promise.all([
          this._getStopsByIds('CTB', seqIds.map(([, id]) => id)),
          this._getFareEntry('CTB', route, b, ''),
          this.getJointPartner('CTB', route, b, ''),
        ]);
        const missing = [...new Set(seqIds.map(([, id]) => id).filter((id) => !cached.has(id)))];
        if (missing.length > 0) {
          const fetchedStops = (
            await Promise.all(missing.map((id) => sem(() => api.fetchCtbStopInfo(id).catch(() => null))))
          ).filter(Boolean);
          if (fetchedStops.length > 0) {
            await this._upsertStops(fetchedStops);
            for (const s of fetchedStops) cached.set(s.stopId, s);
          }
        }

        const rawStops = seqIds.map(([seq, id]) => ({
          seq,
          stop: cached.get(id) || { company: 'CTB', stopId: id, nameEn: `Stop ${seq}`, nameTc: `車站 ${seq}`, lat: null, lon: null },
          etas: [],
          noteEn: '',
          noteTc: '',
          loaded: false,
        }));
        const stops = this._attachFaresAndPartner(rawStops, fareEntry, joint, 'CTB');
        const meta = metaMap.get(b);
        return {
          bound: b,
          origEn: meta?.origEn || stops[0]?.stop.nameEn || '',
          origTc: meta?.origTc || stops[0]?.stop.nameTc || '',
          destEn: meta?.destEn || stops[stops.length - 1]?.stop.nameEn || '',
          destTc: meta?.destTc || stops[stops.length - 1]?.stop.nameTc || '',
          fullFare: fareEntry?.fares?.[0] || null,
          jointPartner: joint ? { company: 'KMB', bound: joint.kmbBound, serviceType: joint.serviceType } : null,
          stops,
        };
      })
    );
    return dirs.filter(Boolean);
  }

  async _loadNlbDirections(metaRoutes) {
    const sorted = [...metaRoutes].sort((a, b) => (parseIntOrNull(a.bound) ?? 999999) - (parseIntOrNull(b.bound) ?? 999999));
    const dirs = await Promise.all(
      sorted.map(async (meta) => {
        const routeId = meta.bound;
        const entry = await this._getRouteStopEntry('NLB', meta.route, routeId, '');
        let seqIds = entry?.items || [];
        const isStale = Date.now() - (entry?.updatedAt || 0) > CATALOG_TTL_MS;
        let stopMap = new Map();

        if (seqIds.length === 0 || isStale) {
          const fetched = await api.fetchNlbRouteStops(routeId).catch(() => null);
          if (fetched && fetched.length > 0) {
            const stopsToSave = fetched.map(([, s]) => s);
            await this._upsertStops(stopsToSave);
            for (const s of stopsToSave) stopMap.set(s.stopId, s);
            seqIds = fetched.map(([seq, s]) => [seq, s.stopId]);
            await this._saveRouteStops('NLB', meta.route, routeId, '', seqIds);
          }
        }
        if (seqIds.length > 0 && stopMap.size === 0) {
          stopMap = await this._getStopsByIds('NLB', seqIds.map(([, id]) => id));
          const missing = seqIds.some(([, id]) => !stopMap.has(id));
          if (missing) {
            const fetched = await api.fetchNlbRouteStops(routeId).catch(() => []);
            if (fetched.length > 0) {
              const stopsToSave = fetched.map(([, s]) => s);
              await this._upsertStops(stopsToSave);
              for (const s of stopsToSave) stopMap.set(s.stopId, s);
            }
          }
        }
        if (seqIds.length === 0) return null;

        const fareEntry = await this._getFareEntry('NLB', meta.route, routeId, '');
        const rawStops = seqIds.map(([seq, id]) => ({
          seq,
          stop: stopMap.get(id) || { company: 'NLB', stopId: id, nameEn: `Stop ${seq}`, nameTc: `車站 ${seq}`, lat: null, lon: null },
          etas: [],
          noteEn: '',
          noteTc: '',
          loaded: false,
        }));
        const stops = this._attachFaresAndPartner(rawStops, fareEntry, null, 'NLB');
        return {
          bound: routeId,
          origEn: meta.origEn,
          origTc: meta.origTc,
          destEn: meta.destEn,
          destTc: meta.destTc,
          fullFare: fareEntry?.fares?.[0] || null,
          jointPartner: null,
          stops,
        };
      })
    );
    return dirs.filter(Boolean);
  }

  // ---- ETAs ----

  async fetchKmbRouteAllEtas(route, serviceType) {
    const rows = await api.fetchKmbRouteEta(route, serviceType);
    const grouped = new Map();
    for (const row of rows) {
      const dir = String(row.dir || 'O');
      const seq = parseIntOrNull(row.seq);
      if (seq == null) continue;
      const key = `${dir}|${seq}`;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(row);
    }
    const result = new Map();
    for (const [k, list] of grouped.entries()) {
      result.set(k, this._rowsToStopEtaResult(list, 'KMB'));
    }
    return result;
  }

  _rowsToStopEtaResult(rows, company) {
    let noteEn = '';
    let noteTc = '';
    const etas = [];
    for (const d of rows) {
      const t = parseBusTimestamp(d.eta);
      if (t != null) {
        const sched = isScheduledBus(d.rmk_en, d.rmk_tc);
        const departed = !sched;
        // Citybus API has no departed flag; avoid misleading blue "Live" badge
        const liveConfirmed = company === 'KMB' && departed;
        etas.push({
          etaEpochSeconds: t,
          scheduled: sched,
          departed,
          liveConfirmed,
          wheelchair: false,
          variantNote: '',
          operatorTag: null,
          rmkEn: String(d.rmk_en ?? '').trim(),
          rmkTc: String(d.rmk_tc ?? '').trim(),
        });
      } else if (String(d.rmk_en ?? '').trim() || String(d.rmk_tc ?? '').trim()) {
        noteEn = String(d.rmk_en ?? '').trim();
        noteTc = String(d.rmk_tc ?? '').trim();
      }
    }
    etas.sort((a, b) => a.etaEpochSeconds - b.etaEpochSeconds);
    return { etas, noteEn, noteTc };
  }

  mergeJointEtas(primaryEtas, partnerEtas, primaryCo, partnerCo) {
    if (!partnerEtas || partnerEtas.length === 0) return primaryEtas || [];
    const taggedPrimary = (primaryEtas || []).map((e) => ({ ...e, operatorTag: e.operatorTag || primaryCo }));
    const taggedPartner = partnerEtas.map((e) => ({ ...e, operatorTag: e.operatorTag || partnerCo }));
    return [...taggedPrimary, ...taggedPartner].sort((a, b) => a.etaEpochSeconds - b.etaEpochSeconds);
  }

  async fetchSingleStopEta(company, route, serviceType, bound, stopId, seq, lang) {
    if (company === 'KMB') {
      const rows = await api.fetchKmbSingleStopEta(stopId, route, serviceType);
      const dirRows = rows.filter((r) => r.dir === bound);
      const entry = await this._getRouteStopEntry('KMB', route, bound, serviceType);
      const isDup = (entry?.items || []).filter(([, id]) => id === stopId).length > 1;
      const target = filterEtaRowsBySeq(dirRows, seq, isDup, (r) => parseIntOrNull(r.seq));
      return this._rowsToStopEtaResult(target, 'KMB');
    }
    if (company === 'CTB') {
      const rows = await api.fetchCtbStopRouteEta(stopId, route);
      const dirRows = rows.filter((r) => r.dir === bound);
      const entry = await this._getRouteStopEntry('CTB', route, bound, '');
      const isDup = (entry?.items || []).filter(([, id]) => id === stopId).length > 1;
      const target = filterEtaRowsBySeq(dirRows, seq, isDup, (r) => parseIntOrNull(r.seq));
      return this._rowsToStopEtaResult(target, 'CTB');
    }
    const { etas, message } = await api.fetchNlbStopEta(bound, stopId, lang);
    etas.sort((a, b) => a.etaEpochSeconds - b.etaEpochSeconds);
    const note = etas.length === 0 ? message : '';
    return { etas, noteEn: note, noteTc: note };
  }

  _resolvePinnedStopSeq(card, seqIds) {
    if (card.stopSeq != null && (seqIds.length === 0 || seqIds.some(([s, id]) => s === card.stopSeq && id === card.stopId))) {
      return card.stopSeq;
    }
    const found = seqIds.find(([, id]) => id === card.stopId);
    return found ? found[0] : null;
  }

  async refreshAllPinnedCardsDetailed(lang) {
    await this.ensureRouteCatalog(false);
    let cards = await this.getPinnedCards();
    const failedCardIds = new Set();
    let resolvedAny = false;

    for (const card of cards) {
      if (!card.stopId) {
        const dirs = await this.loadRouteDirections(card.company, card.route, card.serviceType).catch(() => null);
        const dir = dirs?.find((d) => d.bound === card.bound) || dirs?.[0];
        const firstItem = dir?.stops?.[0];
        if (dir && firstItem) {
          await this.upsertPinnedCard({
            ...card,
            bound: dir.bound,
            stopId: firstItem.stop.stopId,
            stopNameEn: firstItem.stop.nameEn,
            stopNameTc: firstItem.stop.nameTc,
            destEn: dir.destEn,
            destTc: dir.destTc,
            stopSeq: firstItem.seq,
          });
          resolvedAny = true;
        } else {
          failedCardIds.add(card.id);
        }
      }
    }
    if (resolvedAny) cards = await this.getPinnedCards();

    const results = new Map();
    const kmbCards = cards.filter((c) => c.company === 'KMB' && c.stopId);
    const kmbRouteKeys = [...new Set(kmbCards.map((c) => `${c.route}|${c.serviceType || '1'}`))];
    const kmbRouteEtaMap = new Map();
    await Promise.all(
      kmbRouteKeys.map(async (rk) => {
        const [r, st] = rk.split('|');
        const map = await this.fetchKmbRouteAllEtas(r, st).catch(() => null);
        kmbRouteEtaMap.set(rk, map);
      })
    );

    const mergeCardPartner = async (card, seq, baseRes) => {
      if (card.company === 'NLB' || seq == null) return baseRes;
      const joint = await this.getJointPartner(card.company, card.route, card.bound, card.serviceType);
      if (!joint) return baseRes;
      const pStops = card.company === 'KMB' ? joint.ctbStops : joint.kmbStops;
      const pStopId = pStops?.[seq - 1];
      if (!pStopId) return baseRes;
      const pCo = card.company === 'KMB' ? 'CTB' : 'KMB';
      const pBound = card.company === 'KMB' ? joint.ctbBound : joint.kmbBound;
      const pSvc = card.company === 'KMB' ? '' : joint.serviceType;
      const pRes = await this.fetchSingleStopEta(pCo, card.route, pSvc, pBound, pStopId, seq, lang).catch(() => null);
      if (!pRes || pRes.etas.length === 0) return baseRes;
      return {
        etas: this.mergeJointEtas(baseRes.etas, pRes.etas, card.company, pCo),
        noteEn: baseRes.noteEn || pRes.noteEn,
        noteTc: baseRes.noteTc || pRes.noteTc,
      };
    };

    for (const card of kmbCards) {
      const map = kmbRouteEtaMap.get(`${card.route}|${card.serviceType || '1'}`);
      const entry = await this._getRouteStopEntry('KMB', card.route, card.bound, card.serviceType || '1');
      const seq = this._resolvePinnedStopSeq(card, entry?.items || []);
      let res = map && seq != null ? map.get(`${card.bound}|${seq}`) : null;
      if (!res) {
        res = await this.fetchSingleStopEta('KMB', card.route, card.serviceType || '1', card.bound, card.stopId, seq, lang).catch(() => null);
      }
      if (res) results.set(card.id, await mergeCardPartner(card, seq, res));
      else failedCardIds.add(card.id);
    }

    const otherCards = cards.filter((c) => c.company !== 'KMB' && c.stopId);
    await Promise.all(
      otherCards.map(async (card) => {
        const entry = await this._getRouteStopEntry(card.company, card.route, card.bound, card.serviceType || '');
        const seq = this._resolvePinnedStopSeq(card, entry?.items || []);
        const res = await this.fetchSingleStopEta(card.company, card.route, card.serviceType || '', card.bound, card.stopId, seq, lang).catch(() => null);
        if (res) results.set(card.id, await mergeCardPartner(card, seq, res));
        else failedCardIds.add(card.id);
      })
    );

    return { cards, results, failedCardIds };
  }

  // ---- Nearby Stops (Merged) ----

  async findNearbyStopGroups(lat, lon, radiusMeters) {
    await Promise.all([
      this.ensureKmbStopsCatalog(false),
      this.ensureGtfsMappings(false),
    ]);

    if (!this._stopsCache) {
      const db = await this._db();
      const rows = await idbReq(db.transaction('stops', 'readonly').objectStore('stops').getAll());
      this._stopsCache = rows.filter((s) => s.lat != null && s.lon != null);
    }

    const latDelta = radiusMeters / 111000;
    const cosLat = Math.max(0.1, Math.cos((lat * Math.PI) / 180));
    const lonDelta = radiusMeters / (111000 * cosLat);
    const minLat = lat - latDelta;
    const maxLat = lat + latDelta;
    const minLon = lon - lonDelta;
    const maxLon = lon + lonDelta;

    const out = [];
    for (const stop of this._stopsCache) {
      if (stop.lat < minLat || stop.lat > maxLat || stop.lon < minLon || stop.lon > maxLon) continue;
      const dist = haversineMeters(lat, lon, stop.lat, stop.lon);
      if (dist <= radiusMeters) out.push({ stop, distanceMeters: dist });
    }
    out.sort((a, b) => a.distanceMeters - b.distanceMeters);
    return groupNearbyStops(out);
  }

  async fetchNearbyGroupEtas(group, lang) {
    const outcomes = await Promise.all(group.stops.map((s) => this.fetchNearbyStopEtas(s, lang)));
    const allOk = outcomes.some((o) => !o.failed);
    if (!allOk) return { routes: [], failed: true };
    const flat = outcomes.flatMap((o) => o.routes);
    return { routes: deduplicateNearbyRoutes(flat), failed: false };
  }

  async fetchNearbyStopEtas(stop, lang) {
    if (stop.company === 'KMB') {
      const rows = await api.fetchKmbStopEta(stop.stopId).catch(() => null);
      if (!rows) return { routes: [], failed: true };
      const grouped = new Map();
      for (const r of rows) {
        const rt = String(r.route ?? '').trim();
        if (!rt) continue;
        const dir = String(r.dir ?? 'O').trim() || 'O';
        const st = String(r.service_type ?? '1').trim() || '1';
        const key = `${rt}|${dir}|${st}`;
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key).push(r);
      }
      const list = [...grouped.entries()].map(([key, rowsList]) => {
        const [route, bound, serviceType] = key.split('|');
        const first = rowsList[0];
        const etas = rowsList
          .map((d) => {
            const t = parseBusTimestamp(d.eta);
            if (t == null) return null;
            const sched = isScheduledBus(d.rmk_en, d.rmk_tc);
            return {
              etaEpochSeconds: t,
              scheduled: sched,
              departed: !sched,
              liveConfirmed: !sched,
              wheelchair: false,
              variantNote: '',
              rmkEn: String(d.rmk_en ?? '').trim(),
              rmkTc: String(d.rmk_tc ?? '').trim(),
            };
          })
          .filter(Boolean)
          .sort((a, b) => a.etaEpochSeconds - b.etaEpochSeconds);
        return {
          company: 'KMB',
          stopId: stop.stopId,
          route,
          bound,
          serviceType,
          destEn: niceCase(first.dest_en ?? ''),
          destTc: String(first.dest_tc ?? '').trim(),
          etas,
        };
      });
      list.sort((a, b) => compareRouteNumber(a.route, b.route));
      return { routes: list, failed: false };
    }

    const db = await this._db();
    const rev = await idbReq(
      db.transaction('stop_routes', 'readonly').objectStore('stop_routes').get(sKey(stop.company, stop.stopId))
    );
    const refs = rev?.routes || [];
    if (refs.length === 0) return { routes: [], failed: false };

    const allRoutes = await this._getAllRoutesInternal();
    const metaMap = new Map(allRoutes.map((r) => [r.key, r]));
    const sem = api.createSemaphore(6);

    const outcomes = await Promise.all(
      refs.map((ref) =>
        sem(async () => {
          const meta = metaMap.get(rKey(ref.company, ref.route, ref.bound, ref.serviceType));
          if (!meta) return null;
          const res = await this.fetchSingleStopEta(
            ref.company,
            ref.route,
            ref.serviceType,
            ref.bound,
            stop.stopId,
            null,
            lang
          ).catch(() => null);
          return {
            ok: res != null,
            item: {
              company: ref.company,
              stopId: stop.stopId,
              route: ref.route,
              bound: ref.bound,
              serviceType: ref.serviceType,
              destEn: meta.destEn,
              destTc: meta.destTc,
              etas: res?.etas || [],
            },
          };
        })
      )
    );
    const valid = outcomes.filter(Boolean);
    if (valid.length === 0) return { routes: [], failed: false };
    if (valid.every((o) => !o.ok)) return { routes: [], failed: true };
    const routes = valid.map((o) => o.item).sort((a, b) => compareRouteNumber(a.route, b.route));
    return { routes, failed: false };
  }

  // ---- Route Notices (Official KMB/LWB + TD XML) ----

  async loadAllTdNotices(force = false) {
    if (this._tdNoticesLock) return this._tdNoticesLock;
    this._tdNoticesLock = (async () => {
      const now = Date.now();
      const db = await this._db();
      const cachedRows = await idbReq(db.transaction('traffic_notices', 'readonly').objectStore('traffic_notices').getAll());
      const expired = now - Prefs.getNum('hkbus_td_notices_synced') > TD_NOTICES_TTL_MS;
      if (!force && cachedRows.length > 0 && !expired) {
        return cachedRows.sort((a, b) => (a.isUrgent === b.isUrgent ? 0 : a.isUrgent ? -1 : 1));
      }

      const [special, general] = await Promise.all([
        api.fetchTdSpecialTrafficNews().catch(() => null),
        api.fetchTdTrafficNotices().catch(() => null),
      ]);
      if (special != null || general != null) {
        const merged = [...(special || []), ...(general || [])];
        const tx = db.transaction('traffic_notices', 'readwrite');
        const store = tx.objectStore('traffic_notices');
        store.clear();
        for (const n of merged) store.put(n);
        await txDone(tx);
        Prefs.setNum('hkbus_td_notices_synced', now);
        return merged;
      }
      return cachedRows;
    })().finally(() => {
      this._tdNoticesLock = null;
    });
    return this._tdNoticesLock;
  }

  async _loadOfficialKmbNotices(route, bound, force = false) {
    const key = `KMB|${route}|${bound}`;
    const now = Date.now();
    const cached = this._operatorNoticesCache.get(key);
    if (!force && cached && now - cached.ts < OPERATOR_NOTICES_TTL_MS) {
      return cached.items;
    }
    const items = await api.fetchKmbRouteNotices(route, bound).catch(() => null);
    if (items != null) {
      this._operatorNoticesCache.set(key, { ts: now, items });
      return items;
    }
    return cached?.items || [];
  }

  async _loadOperatorSnapshot(force = false) {
    const now = Date.now();
    if (!force && this._snapshotCache && now - this._snapshotCache.ts < OPERATOR_NOTICES_TTL_MS) {
      return { data: this._snapshotCache.data, failed: false };
    }
    const snap = await api.fetchOperatorNoticesSnapshot().catch(() => null);
    if (snap && typeof snap === 'object') {
      this._snapshotCache = { ts: now, data: snap };
      return { data: snap, failed: false };
    }
    if (this._snapshotCache) {
      return { data: this._snapshotCache.data, failed: false };
    }
    return { data: null, failed: true };
  }

  async loadRouteNotices(company, route, bound = 'O', force = false) {
    let officialPromise;
    if (company === 'KMB') {
      officialPromise = this._loadOfficialKmbNotices(route, bound, force).then((items) => ({
        items,
        updatedAt: null,
        failed: false,
      }));
    } else {
      officialPromise = this._loadOperatorSnapshot(force).then(({ data, failed }) => ({
        items: data ? api.parseOperatorNoticesSnapshot(data, company, route) : [],
        updatedAt: data?.updatedAt || null,
        failed,
      }));
    }

    const [officialRes, allTd] = await Promise.all([
      officialPromise,
      this.loadAllTdNotices(force),
    ]);
    const matchedTd = filterNoticesForRoute(allTd, company, route);
    const combined = [...officialRes.items, ...matchedTd];
    const seen = new Set();
    const deduped = combined.filter((n) => {
      if (seen.has(n.id)) return false;
      seen.add(n.id);
      return true;
    });
    return {
      routeNotices: deduped,
      allTdNotices: allTd,
      operatorNoticesUpdatedAt: officialRes.updatedAt,
      operatorFetchFailed: officialRes.failed,
    };
  }

  // ---- Road Geometry ----

  async loadRouteRoadGeometry(company, route, serviceType, bound, stopCoords) {
    const now = Date.now();
    const db = await this._db();
    const key = rKey(company, route, bound, serviceType);
    const cached = await idbReq(db.transaction('route_polylines', 'readonly').objectStore('route_polylines').get(key));
    if (cached && now - cached.updatedAt < POLYLINE_TTL_MS && cached.source !== 'STOP_STRAIGHT') {
      return { segments: alignSegmentsToStops(cached.segments, stopCoords), source: cached.source };
    }

    await this.ensureGtfsMappings(false);
    let mapping = await idbReq(db.transaction('route_gtfs', 'readonly').objectStore('route_gtfs').get(key));
    if (!mapping) {
      const all = await idbReq(db.transaction('route_gtfs', 'readonly').objectStore('route_gtfs').getAll());
      mapping = all.find((m) => m.company === company && m.route === route && m.bound === bound) || null;
    }

    if (mapping) {
      const segs = await api.fetchRouteWaypoints(mapping.gtfsId, mapping.wpBound).catch(() => null);
      if (segs && segs.length > 0) {
        const aligned = alignSegmentsToStops(segs, stopCoords);
        const geom = { key, segments: aligned, source: 'OFFICIAL_ROAD', updatedAt: now };
        const tx = db.transaction('route_polylines', 'readwrite');
        tx.objectStore('route_polylines').put(geom);
        await txDone(tx);
        return { segments: aligned, source: 'OFFICIAL_ROAD' };
      }
    }

    if (stopCoords.length >= 2) {
      const osrmSegs = await api.fetchOsrmRoadPolyline(stopCoords).catch(() => null);
      if (osrmSegs && osrmSegs.length > 0) {
        const geom = { key, segments: osrmSegs, source: 'OSRM_ROAD', updatedAt: now };
        const tx = db.transaction('route_polylines', 'readwrite');
        tx.objectStore('route_polylines').put(geom);
        await txDone(tx);
        return { segments: osrmSegs, source: 'OSRM_ROAD' };
      }
    }

    if (cached) return { segments: cached.segments, source: cached.source };
    return {
      segments: stopCoords.length >= 2 ? [stopCoords] : [],
      source: 'STOP_STRAIGHT',
    };
  }

  /**
   * Downloads latest data FIRST and only replaces local caches on success (favorites preserved).
   */
  async forceRefreshAllBusData() {
    const now = Date.now();
    const bundle = await api.fetchRouteFareBundle().catch(() => null);
    const validBounds = bundle?.ctbValidBounds || this._lastCtbValidBounds;
    const [kmb, ctb, nlb, kmbStops] = await Promise.all([
      api.fetchKmbAllRoutes().catch(() => null),
      api.fetchCtbAllRoutes(validBounds).catch(() => null),
      api.fetchNlbAllRoutes().catch(() => null),
      api.fetchKmbAllStops().catch(() => null),
    ]);

    const combined = [...(kmb || []), ...(ctb || []), ...(nlb || [])];
    const routesOk = (kmb != null || ctb != null) && combined.length > 0;
    const kmbStopsOk = Boolean(kmbStops && kmbStops.length > 0);
    const gtfsOk = Boolean(bundle && bundle.gtfsEntries.length > 0);

    if (routesOk) {
      const db = await this._db();
      const tx = db.transaction(['route_stops', 'route_polylines', 'stop_routes'], 'readwrite');
      tx.objectStore('route_stops').clear();
      tx.objectStore('route_polylines').clear();
      tx.objectStore('stop_routes').clear();
      await txDone(tx);
      await this._replaceAllRoutes(combined);
      Prefs.setNum('hkbus_routes_synced', now);
    }
    if (kmbStopsOk) {
      await this._upsertStops(kmbStops);
      Prefs.setNum('hkbus_kmb_stops_synced', now);
    }
    if (gtfsOk) {
      await this._saveRouteFareBundle(bundle);
      this._lastCtbValidBounds = bundle.ctbValidBounds;
      Prefs.setNum('hkbus_gtfs_synced', now);
      Prefs.setNum('hkbus_catalog_schema', CATALOG_SCHEMA_VERSION);
    }
    this._operatorNoticesCache.clear();

    return {
      routesOk,
      kmbStopsOk,
      gtfsOk,
      allOk: routesOk && kmbStopsOk && gtfsOk,
    };
  }
}
