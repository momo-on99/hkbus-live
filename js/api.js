// HK Bus Live — Open Data API client & parsers (all endpoints support browser CORS, no API key)

import {
  decodeEncodedPolyline,
  isScheduledBus,
  niceCase,
  parseBusTimestamp,
  parseFloatOrNull,
  parseIntOrNull,
  simplifyPolylineByDistance,
  splitNlbRouteName,
} from './utils.js';

const KMB_BASE = 'https://data.etabus.gov.hk/v1/transport/kmb';
const CTB_BASE = 'https://rt.data.gov.hk/v2/transport/citybus';
const NLB_BASE = 'https://rt.data.gov.hk/v2/transport/nlb';
const HKBUS_ROUTE_FARE_URL = 'https://data.hkbus.app/routeFareList.min.json';
const HKBUS_WAYPOINTS_BASE = 'https://hkbus.github.io/route-waypoints';
const OSRM_BASE = 'https://router.project-osrm.org/route/v1/driving';

async function fetchJson(url, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${url}`);
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

export function createSemaphore(max) {
  let active = 0;
  const queue = [];
  return async (fn) => {
    if (active >= max) {
      await new Promise((resolve) => queue.push(resolve));
    }
    active++;
    try {
      return await fn();
    } finally {
      active--;
      if (queue.length > 0) queue.shift()();
    }
  };
}

// ---- Parsers ----

export function parseKmbRoutes(json) {
  const data = json?.data || [];
  const out = [];
  for (const dto of data) {
    const route = String(dto.route ?? '').trim();
    if (!route) continue;
    out.push({
      company: 'KMB',
      route,
      bound: String(dto.bound ?? 'O').trim() || 'O',
      serviceType: String(dto.service_type ?? '1').trim() || '1',
      origEn: niceCase(dto.orig_en ?? ''),
      origTc: String(dto.orig_tc ?? '').trim(),
      destEn: niceCase(dto.dest_en ?? ''),
      destTc: String(dto.dest_tc ?? '').trim(),
    });
  }
  return out;
}

export function parseKmbStops(json) {
  const data = json?.data || [];
  const out = [];
  for (const dto of data) {
    const stopId = String(dto.stop ?? '').trim();
    if (!stopId) continue;
    out.push({
      company: 'KMB',
      stopId,
      nameEn: niceCase(dto.name_en ?? ''),
      nameTc: String(dto.name_tc ?? '').trim(),
      lat: parseFloatOrNull(dto.lat),
      lon: parseFloatOrNull(dto.long),
    });
  }
  return out;
}

export function parseCtbRoutes(json) {
  const data = json?.data || [];
  const out = [];
  for (const dto of data) {
    const route = String(dto.route ?? '').trim();
    if (!route) continue;
    const origEn = String(dto.orig_en ?? '').trim();
    const origTc = String(dto.orig_tc ?? '').trim();
    const destEn = String(dto.dest_en ?? '').trim();
    const destTc = String(dto.dest_tc ?? '').trim();
    out.push({ company: 'CTB', route, bound: 'O', serviceType: '', origEn, origTc, destEn, destTc });
    out.push({ company: 'CTB', route, bound: 'I', serviceType: '', origEn: destEn, origTc: destTc, destEn: origEn, destTc: origTc });
  }
  return out;
}

export function parseNlbRoutes(json) {
  const routes = json?.routes || [];
  const out = [];
  for (const dto of routes) {
    const routeId = String(dto.routeId ?? '').trim();
    const routeNo = String(dto.routeNo ?? '').trim();
    if (!routeId || !routeNo) continue;
    const [origTc, destTc] = splitNlbRouteName(dto.routeName_c ?? '');
    const [origEn, destEn] = splitNlbRouteName(dto.routeName_e ?? '');
    out.push({
      company: 'NLB',
      route: routeNo,
      bound: routeId,
      serviceType: '',
      origEn,
      origTc,
      destEn,
      destTc,
    });
  }
  return out;
}

export function parseNlbEtas(json) {
  const arr = json?.estimatedArrivals || [];
  const etas = [];
  for (const dto of arr) {
    const epoch = parseBusTimestamp(dto.estimatedArrivalTime);
    if (epoch == null) continue;
    const sched = isScheduledBus(null, null, dto.noGPS);
    const variant = String(dto.routeVariantName ?? '').trim();
    const rmkEn = [sched ? 'Scheduled' : '', variant].filter(Boolean).join(' · ');
    const rmkTc = [sched ? '預定班次' : '', variant].filter(Boolean).join(' · ');
    etas.push({
      etaEpochSeconds: epoch,
      scheduled: sched,
      rmkEn,
      rmkTc,
    });
  }
  const cleanMsg = String(json?.message ?? '').replace(/<br\s*\/?>/gi, '\n').trim();
  return { etas, message: cleanMsg };
}

export function parseRouteFareBundle(root) {
  const routeList = root?.routeList;
  if (!routeList || typeof routeList !== 'object') {
    return { gtfsEntries: [], ctbNlbStops: [], ctbNlbRouteStops: [] };
  }
  const stopListObj = root?.stopList && typeof root.stopList === 'object' ? root.stopList : null;

  const bestGtfs = new Map();
  const bestSeeds = new Map();
  const refCtbStops = new Set();
  const refNlbStops = new Set();

  for (const obj of Object.values(routeList)) {
    if (!obj || typeof obj !== 'object') continue;
    const gtfsId = obj.gtfsId != null ? String(obj.gtfsId).trim() : '';
    const routeNo = obj.route != null ? String(obj.route).trim() : '';
    if (!routeNo) continue;
    const svcStr = obj.serviceType != null ? String(obj.serviceType).trim() : '';
    const svcRank = parseIntOrNull(svcStr) ?? Number.MAX_SAFE_INTEGER;
    const nlbId = obj.nlbId != null ? String(obj.nlbId).trim() : '';
    const boundObj = obj.bound && typeof obj.bound === 'object' ? obj.bound : null;
    const stopsObj = obj.stops && typeof obj.stops === 'object' ? obj.stops : null;
    const cos = Array.isArray(obj.co) ? obj.co.map((c) => String(c).toLowerCase()) : [];

    for (const coStr of cos) {
      if (coStr === 'kmb') {
        if (!gtfsId || !boundObj) continue;
        const b = boundObj.kmb != null ? String(boundObj.kmb).trim() : '';
        if (!b) continue;
        const st = svcStr || '1';
        const key = `KMB|${routeNo}|${b}|${st}`;
        const prev = bestGtfs.get(key);
        if (!prev || svcRank < prev.rank) {
          bestGtfs.set(key, { rank: svcRank, entry: { company: 'KMB', route: routeNo, bound: b, serviceType: st, gtfsId, wpBound: b } });
        }
      } else if (coStr === 'ctb') {
        const b = boundObj?.ctb != null ? String(boundObj.ctb).trim() : '';
        if (!b) continue;
        const key = `CTB|${routeNo}|${b}|`;
        if (gtfsId) {
          const prev = bestGtfs.get(key);
          if (!prev || svcRank < prev.rank) {
            bestGtfs.set(key, { rank: svcRank, entry: { company: 'CTB', route: routeNo, bound: b, serviceType: '', gtfsId, wpBound: b } });
          }
        }
        const rawStops = Array.isArray(stopsObj?.ctb) ? stopsObj.ctb : [];
        const stopIds = rawStops.map((s) => String(s ?? '').trim()).filter(Boolean);
        if (stopIds.length > 0) {
          for (const sid of stopIds) refCtbStops.add(sid);
          const prevSeed = bestSeeds.get(key);
          if (!prevSeed || svcRank < prevSeed.rank) {
            bestSeeds.set(key, {
              rank: svcRank,
              seed: {
                company: 'CTB',
                route: routeNo,
                bound: b,
                serviceType: '',
                stops: stopIds.map((sid, idx) => [idx + 1, sid]),
              },
            });
          }
        }
      } else if (coStr === 'nlb') {
        if (!nlbId) continue;
        const key = `NLB|${routeNo}|${nlbId}|`;
        if (gtfsId) {
          const wpB = boundObj?.nlb != null ? String(boundObj.nlb).trim() || 'O' : 'O';
          const prev = bestGtfs.get(key);
          if (!prev || svcRank < prev.rank) {
            bestGtfs.set(key, { rank: svcRank, entry: { company: 'NLB', route: routeNo, bound: nlbId, serviceType: '', gtfsId, wpBound: wpB } });
          }
        }
        const rawStops = Array.isArray(stopsObj?.nlb) ? stopsObj.nlb : [];
        const stopIds = rawStops.map((s) => String(s ?? '').trim()).filter(Boolean);
        if (stopIds.length > 0) {
          for (const sid of stopIds) refNlbStops.add(sid);
          const prevSeed = bestSeeds.get(key);
          if (!prevSeed || svcRank < prevSeed.rank) {
            bestSeeds.set(key, {
              rank: svcRank,
              seed: {
                company: 'NLB',
                route: routeNo,
                bound: nlbId,
                serviceType: '',
                stops: stopIds.map((sid, idx) => [idx + 1, sid]),
              },
            });
          }
        }
      }
    }
  }

  const ctbNlbStops = [];
  if (stopListObj) {
    const buildStop = (company, stopId) => {
      const st = stopListObj[stopId];
      if (!st || typeof st !== 'object') return null;
      return {
        company,
        stopId,
        nameEn: String(st.name?.en ?? '').trim(),
        nameTc: String(st.name?.zh ?? '').trim(),
        lat: parseFloatOrNull(st.location?.lat),
        lon: parseFloatOrNull(st.location?.lng),
      };
    };
    for (const sid of refCtbStops) {
      const s = buildStop('CTB', sid);
      if (s) ctbNlbStops.push(s);
    }
    for (const sid of refNlbStops) {
      const s = buildStop('NLB', sid);
      if (s) ctbNlbStops.push(s);
    }
  }

  return {
    gtfsEntries: [...bestGtfs.values()].map((v) => v.entry),
    ctbNlbStops,
    ctbNlbRouteStops: [...bestSeeds.values()].map((v) => v.seed),
  };
}

export function parseRouteWaypointsGeoJson(root) {
  const features = Array.isArray(root?.features) ? root.features : [];
  const segments = [];
  for (const feat of features) {
    const geom = feat?.geometry;
    if (!geom) continue;
    const type = geom.type;
    const coords = geom.coordinates;
    if (!Array.isArray(coords)) continue;

    if (type === 'MultiLineString') {
      for (const line of coords) {
        if (!Array.isArray(line)) continue;
        const pts = line
          .filter((p) => Array.isArray(p) && p.length >= 2)
          .map((p) => [Number(p[1]), Number(p[0])])
          .filter(([lat, lon]) => Number.isFinite(lat) && Number.isFinite(lon));
        if (pts.length >= 2) segments.push(simplifyPolylineByDistance(pts, 8));
      }
    } else if (type === 'LineString') {
      const pts = coords
        .filter((p) => Array.isArray(p) && p.length >= 2)
        .map((p) => [Number(p[1]), Number(p[0])])
        .filter(([lat, lon]) => Number.isFinite(lat) && Number.isFinite(lon));
      if (pts.length >= 2) segments.push(simplifyPolylineByDistance(pts, 8));
    }
  }
  return segments;
}

// ---- Network Endpoints ----

export async function fetchKmbAllRoutes() {
  return parseKmbRoutes(await fetchJson(`${KMB_BASE}/route/`, 25000));
}

export async function fetchKmbAllStops() {
  return parseKmbStops(await fetchJson(`${KMB_BASE}/stop`, 25000));
}

export async function fetchKmbRouteStops(route, bound, serviceType) {
  const dir = bound === 'I' ? 'inbound' : 'outbound';
  const st = serviceType || '1';
  const json = await fetchJson(`${KMB_BASE}/route-stop/${encodeURIComponent(route)}/${dir}/${encodeURIComponent(st)}`);
  return (json?.data || [])
    .map((dto) => [parseIntOrNull(dto.seq), String(dto.stop ?? '').trim()])
    .filter(([seq, id]) => seq != null && id.length > 0)
    .sort((a, b) => a[0] - b[0]);
}

export async function fetchKmbStopInfo(stopId) {
  const json = await fetchJson(`${KMB_BASE}/stop/${encodeURIComponent(stopId)}`);
  const dto = json?.data;
  if (!dto || !dto.stop) return null;
  return {
    company: 'KMB',
    stopId: String(dto.stop).trim(),
    nameEn: niceCase(dto.name_en ?? ''),
    nameTc: String(dto.name_tc ?? '').trim(),
    lat: parseFloatOrNull(dto.lat),
    lon: parseFloatOrNull(dto.long),
  };
}

export async function fetchKmbRouteEta(route, serviceType) {
  const st = serviceType || '1';
  const json = await fetchJson(`${KMB_BASE}/route-eta/${encodeURIComponent(route)}/${encodeURIComponent(st)}`);
  return json?.data || [];
}

export async function fetchKmbStopEta(stopId) {
  const json = await fetchJson(`${KMB_BASE}/stop-eta/${encodeURIComponent(stopId)}`);
  return json?.data || [];
}

export async function fetchKmbSingleStopEta(stopId, route, serviceType) {
  const st = serviceType || '1';
  const json = await fetchJson(`${KMB_BASE}/eta/${encodeURIComponent(stopId)}/${encodeURIComponent(route)}/${encodeURIComponent(st)}`);
  return json?.data || [];
}

export async function fetchCtbAllRoutes() {
  return parseCtbRoutes(await fetchJson(`${CTB_BASE}/route/ctb`, 25000));
}

export async function fetchCtbRouteStops(route, bound) {
  const dir = bound === 'I' ? 'inbound' : 'outbound';
  const json = await fetchJson(`${CTB_BASE}/route-stop/ctb/${encodeURIComponent(route)}/${dir}`);
  return (json?.data || [])
    .map((dto) => [parseIntOrNull(dto.seq), String(dto.stop ?? '').trim()])
    .filter(([seq, id]) => seq != null && id.length > 0)
    .sort((a, b) => a[0] - b[0]);
}

export async function fetchCtbStopInfo(stopId) {
  const json = await fetchJson(`${CTB_BASE}/stop/${encodeURIComponent(stopId)}`);
  const dto = json?.data;
  if (!dto || !dto.stop) return null;
  return {
    company: 'CTB',
    stopId: String(dto.stop).trim(),
    nameEn: String(dto.name_en ?? '').trim(),
    nameTc: String(dto.name_tc ?? '').trim(),
    lat: parseFloatOrNull(dto.lat),
    lon: parseFloatOrNull(dto.long),
  };
}

export async function fetchCtbStopRouteEta(stopId, route) {
  const json = await fetchJson(`${CTB_BASE}/eta/ctb/${encodeURIComponent(stopId)}/${encodeURIComponent(route)}`);
  return json?.data || [];
}

export async function fetchNlbAllRoutes() {
  return parseNlbRoutes(await fetchJson(`${NLB_BASE}/route.php?action=list`, 25000));
}

export async function fetchNlbRouteStops(routeId) {
  const json = await fetchJson(`${NLB_BASE}/stop.php?action=list&routeId=${encodeURIComponent(routeId)}`);
  const stops = json?.stops || [];
  const out = [];
  stops.forEach((dto, idx) => {
    const id = String(dto.stopId ?? '').trim();
    if (!id) return;
    out.push([
      idx + 1,
      {
        company: 'NLB',
        stopId: id,
        nameEn: String(dto.stopName_e ?? '').trim(),
        nameTc: String(dto.stopName_c ?? '').trim(),
        lat: parseFloatOrNull(dto.latitude),
        lon: parseFloatOrNull(dto.longitude),
      },
    ]);
  });
  return out;
}

export async function fetchNlbStopEta(routeId, stopId, lang) {
  const langCode = lang === 'TC' ? 'zh' : 'en';
  const json = await fetchJson(
    `${NLB_BASE}/stop.php?action=estimatedArrivals&routeId=${encodeURIComponent(routeId)}&stopId=${encodeURIComponent(stopId)}&language=${langCode}`
  );
  return parseNlbEtas(json);
}

export async function fetchRouteFareBundle() {
  return parseRouteFareBundle(await fetchJson(HKBUS_ROUTE_FARE_URL, 35000));
}

export async function fetchRouteWaypoints(gtfsId, wpBound) {
  return parseRouteWaypointsGeoJson(await fetchJson(`${HKBUS_WAYPOINTS_BASE}/${encodeURIComponent(gtfsId)}-${encodeURIComponent(wpBound)}.json`, 20000));
}

export async function fetchOsrmRoadPolyline(stops) {
  if (!stops || stops.length < 2) return [];
  const segments = [];
  const maxChunk = 45;
  let start = 0;
  while (start < stops.length - 1) {
    const end = Math.min(start + maxChunk - 1, stops.length - 1);
    const slice = stops.slice(start, end + 1);
    const coordStr = slice.map(([lat, lon]) => `${lon.toFixed(6)},${lat.toFixed(6)}`).join(';');
    const json = await fetchJson(`${OSRM_BASE}/${coordStr}?overview=full&geometries=polyline`, 20000);
    const encoded = json?.routes?.[0]?.geometry || '';
    const pts = decodeEncodedPolyline(encoded);
    if (pts.length >= 2) segments.push(simplifyPolylineByDistance(pts, 8));
    if (end === stops.length - 1) break;
    start = end;
  }
  return segments;
}
