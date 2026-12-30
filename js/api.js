// HK Bus Live — Open Data API client & parsers (CORS-verified browser endpoints, parity with Android v1.4.3)

import {
  decodeEncodedPolyline,
  filterNoticesForRoute,
  formatHhMmCompact,
  formatServiceDayLabel,
  htmlToPlainText,
  isBusRelatedNotice,
  isScheduledBus,
  niceCase,
  parseBusTimestamp,
  parseFloatOrNull,
  parseIntOrNull,
  parseNoticeEpochDay,
  simplifyPolylineByDistance,
  splitNlbRouteName,
} from './utils.js';

const KMB_BASE = 'https://data.etabus.gov.hk/v1/transport/kmb';
const CTB_BASE = 'https://rt.data.gov.hk/v2/transport/citybus';
const NLB_BASE = 'https://rt.data.gov.hk/v2/transport/nlb';
const HKBUS_ROUTE_FARE_URL = 'https://data.hkbus.app/routeFareList.min.json';
const HKBUS_WAYPOINTS_BASE = 'https://hkbus.github.io/route-waypoints';
const OSRM_BASE = 'https://router.project-osrm.org/route/v1/driving';
const TD_SPECIAL_NEWS_URL = 'https://www.td.gov.hk/en/special_news/trafficnews.xml';
const TD_TRAFFIC_NOTICES_URL = 'https://www.td.gov.hk/datagovhk_tis/traffic-notices/Special_Traffic_and_Transport_Arrangement.xml';
const KMB_ANNOUNCE_BASE = 'https://search.kmb.hk/KMBWebSite/Function/FunctionRequest.ashx';
const KMB_NOTICE_FILE_BASE = 'https://search.kmb.hk/KMBWebSite/AnnouncementPicture.ashx?url=';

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

async function fetchText(url, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${url}`);
    return await resp.text();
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

// ---- Pure-JS XML helpers (works identically in Safari & Node.js) ----

function decodeXmlEntities(str) {
  return String(str ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const c = parseInt(n, 10);
      return c >= 1 && c <= 0xffff ? String.fromCharCode(c) : '';
    })
    .replace(/&#[xX]([0-9a-fA-F]+);/g, (_, h) => {
      const c = parseInt(h, 16);
      return c >= 1 && c <= 0xffff ? String.fromCharCode(c) : '';
    })
    .replace(/&amp;/g, '&');
}

function extractTagBlocks(xml, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'gi');
  const out = [];
  let m;
  while ((m = re.exec(xml)) !== null) out.push(m[1]);
  return out;
}

function extractTagText(block, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i');
  const m = block.match(re);
  if (!m) return '';
  return decodeXmlEntities(m[1]).trim();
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

/**
 * Parses Citybus routes. When validBoundsMap (Map<route, Set<'O'|'I'>>) is supplied,
 * filters out ghost directions and non-passenger codes not present in routeFareList.
 */
export function parseCtbRoutes(json, validBoundsMap = null) {
  const data = json?.data || [];
  const out = [];
  const useFilter = validBoundsMap && validBoundsMap.size > 0;
  for (const dto of data) {
    const route = String(dto.route ?? '').trim();
    if (!route) continue;
    const origEn = String(dto.orig_en ?? '').trim();
    const origTc = String(dto.orig_tc ?? '').trim();
    const destEn = String(dto.dest_en ?? '').trim();
    const destTc = String(dto.dest_tc ?? '').trim();
    if (useFilter) {
      const valid = validBoundsMap.get(route);
      if (!valid || valid.size === 0) continue;
      if (valid.has('O')) {
        out.push({ company: 'CTB', route, bound: 'O', serviceType: '', origEn, origTc, destEn, destTc });
      }
      if (valid.has('I')) {
        out.push({ company: 'CTB', route, bound: 'I', serviceType: '', origEn: destEn, origTc: destTc, destEn: origEn, destTc: origTc });
      }
    } else {
      out.push({ company: 'CTB', route, bound: 'O', serviceType: '', origEn, origTc, destEn, destTc });
      out.push({ company: 'CTB', route, bound: 'I', serviceType: '', origEn: destEn, origTc: destTc, destEn: origEn, destTc: origTc });
    }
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
    const noGps = dto.noGPS != null ? Number(dto.noGPS) : null;
    const depFlag = dto.departed != null ? Number(dto.departed) : null;
    const sched = isScheduledBus(null, null, noGps, depFlag);
    const departed = depFlag === 1 || (!sched && depFlag !== 0);
    const liveConfirmed = depFlag === 1 && noGps !== 1;
    const wheelchair = Number(dto.wheelChair) === 1;
    const variantNote = String(dto.routeVariantName ?? '').trim();
    etas.push({
      etaEpochSeconds: epoch,
      scheduled: sched,
      departed,
      liveConfirmed,
      wheelchair,
      variantNote,
      rmkEn: sched ? 'Scheduled' : '',
      rmkTc: sched ? '預定班次' : '',
    });
  }
  const cleanMsg = String(json?.message ?? '').replace(/<br\s*\/?>/gi, '\n').trim();
  return { etas, message: cleanMsg };
}

function parseFreqToDayGroups(freqObj, serviceDayMap) {
  if (!freqObj || typeof freqObj !== 'object') return [];
  const groups = [];
  for (const [dayCode, slotObj] of Object.entries(freqObj)) {
    if (!slotObj || typeof slotObj !== 'object' || Object.keys(slotObj).length === 0) continue;
    const parsedSlots = [];
    let lastOrder = -1;
    let lastBus = '';
    for (const [startKey, slotVal] of Object.entries(slotObj)) {
      const rawStart = String(startKey).trim();
      const startOrder = parseIntOrNull(rawStart.replace(':', '')) ?? 9999;
      const startFmt = formatHhMmCompact(rawStart);
      if (Array.isArray(slotVal) && slotVal.length >= 2 && slotVal[0] != null) {
        const endRaw = String(slotVal[0]).trim();
        const secVal = parseIntOrNull(slotVal[1]);
        if (endRaw && secVal != null && secVal > 0) {
          const endFmt = formatHhMmCompact(endRaw);
          const endOrder = parseIntOrNull(endRaw.replace(':', '')) ?? startOrder;
          if (endOrder >= lastOrder) {
            lastOrder = endOrder;
            lastBus = endFmt;
          }
          parsedSlots.push({
            order: startOrder,
            slot: { startTime: startFmt, endTime: endFmt, headwayMin: Math.max(1, Math.floor((secVal + 30) / 60)) },
          });
          continue;
        }
      }
      if (startOrder >= lastOrder) {
        lastOrder = startOrder;
        lastBus = startFmt;
      }
      parsedSlots.push({ order: startOrder, slot: { startTime: startFmt, endTime: null, headwayMin: null } });
    }
    if (parsedSlots.length === 0) continue;
    parsedSlots.sort((a, b) => a.order - b.order);
    const slots = parsedSlots.map((p) => p.slot);
    const firstBus = slots[0].startTime;
    const fallbackLast = slots[slots.length - 1].endTime || slots[slots.length - 1].startTime;
    const { labelTc, labelEn, sortOrder } = formatServiceDayLabel(dayCode, serviceDayMap[dayCode]);
    groups.push({
      dayCode,
      labelTc,
      labelEn,
      sortOrder,
      firstBus,
      lastBus: lastBus || fallbackLast,
      slots,
    });
  }
  return groups.sort(
    (a, b) =>
      a.sortOrder - b.sortOrder ||
      (parseIntOrNull(a.dayCode) ?? Number.MAX_SAFE_INTEGER) - (parseIntOrNull(b.dayCode) ?? Number.MAX_SAFE_INTEGER)
  );
}

export function parseRouteFareBundle(root) {
  const routeList = root?.routeList;
  if (!routeList || typeof routeList !== 'object') {
    return {
      gtfsEntries: [],
      ctbNlbStops: [],
      ctbNlbRouteStops: [],
      timetables: [],
      fares: [],
      jointRoutes: [],
      ctbValidBounds: new Map(),
    };
  }
  const stopListObj = root?.stopList && typeof root.stopList === 'object' ? root.stopList : null;
  const serviceDayMap = {};
  if (root?.serviceDayMap && typeof root.serviceDayMap === 'object') {
    for (const [k, v] of Object.entries(root.serviceDayMap)) {
      if (Array.isArray(v)) serviceDayMap[k] = v.map((x) => String(x));
    }
  }

  const bestGtfs = new Map();
  const bestSeeds = new Map();
  const bestTimetables = new Map();
  const bestFares = new Map();
  const bestJointRoutes = new Map();
  const ctbValidBounds = new Map();
  const refCtbStops = new Set();
  const refNlbStops = new Set();

  const putTimetable = (key, svcRank, entry) => {
    const prev = bestTimetables.get(key);
    if (!prev) {
      bestTimetables.set(key, { rank: svcRank, entry });
    } else if (prev.entry.dayGroups.length === 0 && entry.dayGroups.length > 0) {
      bestTimetables.set(key, { rank: svcRank, entry });
    } else if (prev.entry.dayGroups.length > 0 && entry.dayGroups.length > 0 && svcRank < prev.rank) {
      bestTimetables.set(key, { rank: svcRank, entry });
    } else if (
      prev.entry.dayGroups.length === 0 &&
      entry.dayGroups.length === 0 &&
      prev.entry.journeyTimeMinutes == null &&
      entry.journeyTimeMinutes != null
    ) {
      bestTimetables.set(key, { rank: svcRank, entry });
    }
  };

  const putFare = (key, svcRank, entry) => {
    const prev = bestFares.get(key);
    if (!prev) {
      bestFares.set(key, { rank: svcRank, entry });
    } else if (prev.entry.fares.length === 0 && entry.fares.length > 0) {
      bestFares.set(key, { rank: svcRank, entry });
    } else if (prev.entry.fares.length > 0 && entry.fares.length > 0 && svcRank < prev.rank) {
      bestFares.set(key, { rank: svcRank, entry });
    }
  };

  for (const obj of Object.values(routeList)) {
    if (!obj || typeof obj !== 'object') continue;
    const gtfsId = obj.gtfsId != null ? String(obj.gtfsId).trim() : '';
    const routeNo = obj.route != null ? String(obj.route).trim() : '';
    if (!routeNo) continue;
    const svcStr = obj.serviceType != null ? String(obj.serviceType).trim() : '';
    const svcRank = parseIntOrNull(svcStr) ?? 999;
    const nlbId = obj.nlbId != null ? String(obj.nlbId).trim() : '';
    const boundObj = obj.bound && typeof obj.bound === 'object' ? obj.bound : null;
    const stopsObj = obj.stops && typeof obj.stops === 'object' ? obj.stops : null;
    const journeyTimeMinutes = parseIntOrNull(obj.jt);
    const dayGroups = parseFreqToDayGroups(obj.freq, serviceDayMap);
    const fares = Array.isArray(obj.fares) ? obj.fares.map((x) => String(x ?? '').trim()).filter(Boolean) : [];
    const faresHoliday = Array.isArray(obj.faresHoliday)
      ? obj.faresHoliday.map((x) => String(x ?? '').trim()).filter(Boolean)
      : [];
    const cos = Array.isArray(obj.co) ? obj.co.map((c) => String(c).toLowerCase()) : [];

    // Capture joint KMB+CTB pairings preserving each operator's own bound letter
    if (cos.includes('kmb') && cos.includes('ctb')) {
      const kb = boundObj?.kmb != null ? String(boundObj.kmb).trim() : '';
      const cbRaw = boundObj?.ctb != null ? String(boundObj.ctb).trim() : '';
      const kStops = Array.isArray(stopsObj?.kmb) ? stopsObj.kmb.map((s) => String(s ?? '').trim()).filter(Boolean) : [];
      const cStops = Array.isArray(stopsObj?.ctb) ? stopsObj.ctb.map((s) => String(s ?? '').trim()).filter(Boolean) : [];
      if (kb && cbRaw && kStops.length > 0 && cStops.length > 0) {
        const cBounds = cbRaw === 'OI' || cbRaw === 'IO' ? ['O', 'I'] : [cbRaw];
        const st = svcStr || '1';
        for (const cb of cBounds) {
          const jk = `${routeNo}|${kb}|${cb}|${st}`;
          const prev = bestJointRoutes.get(jk);
          if (!prev || svcRank < prev.rank) {
            bestJointRoutes.set(jk, {
              rank: svcRank,
              entry: { route: routeNo, kmbBound: kb, ctbBound: cb, serviceType: st, kmbStops: kStops, ctbStops: cStops },
            });
          }
        }
      }
    }

    for (const coStr of cos) {
      if (coStr === 'kmb') {
        if (!boundObj) continue;
        const b = boundObj.kmb != null ? String(boundObj.kmb).trim() : '';
        if (!b) continue;
        const st = svcStr || '1';
        const key = `KMB|${routeNo}|${b}|${st}`;
        if (gtfsId) {
          const prev = bestGtfs.get(key);
          if (!prev || svcRank < prev.rank) {
            bestGtfs.set(key, {
              rank: svcRank,
              entry: { company: 'KMB', route: routeNo, bound: b, serviceType: st, gtfsId, wpBound: b },
            });
          }
        }
        if (dayGroups.length > 0 || journeyTimeMinutes != null) {
          putTimetable(key, svcRank, { company: 'KMB', route: routeNo, bound: b, serviceType: st, journeyTimeMinutes, dayGroups });
        }
        if (fares.length > 0 || faresHoliday.length > 0) {
          putFare(key, svcRank, { company: 'KMB', route: routeNo, bound: b, serviceType: st, fares, faresHoliday });
        }
      } else if (coStr === 'ctb') {
        const bRaw = boundObj?.ctb != null ? String(boundObj.ctb).trim() : '';
        if (!bRaw) continue;
        const isCircularCombined = bRaw === 'OI' || bRaw === 'IO';
        if (!isCircularCombined && (bRaw === 'O' || bRaw === 'I')) {
          let set = ctbValidBounds.get(routeNo);
          if (!set) {
            set = new Set();
            ctbValidBounds.set(routeNo, set);
          }
          set.add(bRaw);
        }
        const targetBounds = isCircularCombined ? ['O', 'I'] : [bRaw];
        const effectiveRank = isCircularCombined ? svcRank + 1000 : svcRank;
        const stopIds = Array.isArray(stopsObj?.ctb) ? stopsObj.ctb.map((s) => String(s ?? '').trim()).filter(Boolean) : [];
        if (stopIds.length > 0) {
          for (const sid of stopIds) refCtbStops.add(sid);
        }
        for (const tb of targetBounds) {
          const key = `CTB|${routeNo}|${tb}|`;
          if (gtfsId) {
            const prev = bestGtfs.get(key);
            if (!prev || effectiveRank < prev.rank) {
              bestGtfs.set(key, {
                rank: effectiveRank,
                entry: { company: 'CTB', route: routeNo, bound: tb, serviceType: '', gtfsId, wpBound: tb },
              });
            }
          }
          if (stopIds.length > 0) {
            const curStopsLen = isCircularCombined ? -1 : stopIds.length;
            const prevSeed = bestSeeds.get(key);
            const better =
              !prevSeed ||
              curStopsLen > prevSeed.len ||
              (curStopsLen === prevSeed.len && effectiveRank < prevSeed.rank);
            if (better) {
              bestSeeds.set(key, {
                len: curStopsLen,
                rank: effectiveRank,
                seed: {
                  company: 'CTB',
                  route: routeNo,
                  bound: tb,
                  serviceType: '',
                  stops: stopIds.map((sid, idx) => [idx + 1, sid]),
                },
              });
            }
          }
          if (dayGroups.length > 0 || journeyTimeMinutes != null) {
            putTimetable(key, effectiveRank, { company: 'CTB', route: routeNo, bound: tb, serviceType: '', journeyTimeMinutes, dayGroups });
          }
          if (fares.length > 0 || faresHoliday.length > 0) {
            putFare(key, effectiveRank, { company: 'CTB', route: routeNo, bound: tb, serviceType: '', fares, faresHoliday });
          }
        }
      } else if (coStr === 'nlb') {
        if (!nlbId) continue;
        const key = `NLB|${routeNo}|${nlbId}|`;
        if (gtfsId) {
          const wpB = boundObj?.nlb != null ? String(boundObj.nlb).trim() || 'O' : 'O';
          const prev = bestGtfs.get(key);
          if (!prev || svcRank < prev.rank) {
            bestGtfs.set(key, {
              rank: svcRank,
              entry: { company: 'NLB', route: routeNo, bound: nlbId, serviceType: '', gtfsId, wpBound: wpB },
            });
          }
        }
        const stopIds = Array.isArray(stopsObj?.nlb) ? stopsObj.nlb.map((s) => String(s ?? '').trim()).filter(Boolean) : [];
        if (stopIds.length > 0) {
          for (const sid of stopIds) refNlbStops.add(sid);
          const prevSeed = bestSeeds.get(key);
          const better =
            !prevSeed ||
            stopIds.length > prevSeed.len ||
            (stopIds.length === prevSeed.len && svcRank < prevSeed.rank);
          if (better) {
            bestSeeds.set(key, {
              len: stopIds.length,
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
        if (dayGroups.length > 0 || journeyTimeMinutes != null) {
          putTimetable(key, svcRank, { company: 'NLB', route: routeNo, bound: nlbId, serviceType: '', journeyTimeMinutes, dayGroups });
        }
        if (fares.length > 0 || faresHoliday.length > 0) {
          putFare(key, svcRank, { company: 'NLB', route: routeNo, bound: nlbId, serviceType: '', fares, faresHoliday });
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
    timetables: [...bestTimetables.values()].map((v) => v.entry),
    fares: [...bestFares.values()].map((v) => v.entry),
    jointRoutes: [...bestJointRoutes.values()].map((v) => v.entry),
    ctbValidBounds,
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

// ---- TD Special Traffic News & Traffic Notices (ACAO: *) ----

export function parseTdSpecialTrafficNews(rawXml) {
  if (!rawXml || !String(rawXml).trim()) return [];
  const clean = String(rawXml).replace(/^\uFEFF/, '');
  const blocks = extractTagBlocks(clean, 'message');
  const out = [];
  blocks.forEach((el, i) => {
    const statusEn = extractTagText(el, 'INCIDENT_STATUS_EN');
    const statusTc = extractTagText(el, 'INCIDENT_STATUS_CN');
    if (statusEn.toLowerCase() === 'closed' || statusTc === '完結') return;

    const id = extractTagText(el, 'ID') || extractTagText(el, 'INCIDENT_NUMBER') || `stn_${i}`;
    const headingTc = extractTagText(el, 'INCIDENT_HEADING_CN');
    const headingEn = extractTagText(el, 'INCIDENT_HEADING_EN');
    const detailTc = extractTagText(el, 'INCIDENT_DETAIL_CN');
    const detailEn = extractTagText(el, 'INCIDENT_DETAIL_EN');
    const locationTc = extractTagText(el, 'LOCATION_CN');
    const locationEn = extractTagText(el, 'LOCATION_EN');
    const dateRaw = extractTagText(el, 'ANNOUNCEMENT_DATE').replace('T', ' ').slice(0, 16);
    const contentTc = htmlToPlainText(extractTagText(el, 'CONTENT_CN'));
    const contentEn = htmlToPlainText(extractTagText(el, 'CONTENT_EN'));

    const titleTc = [detailTc || headingTc, locationTc].filter(Boolean).join(' · ');
    const titleEn = [detailEn || headingEn, locationEn].filter(Boolean).join(' · ');
    if (!isBusRelatedNotice(titleTc, contentTc, titleEn, contentEn)) return;

    out.push({
      id: `stn_${id}`,
      source: 'TD_SPECIAL_NEWS',
      titleTc: titleTc || titleEn,
      titleEn: titleEn || titleTc,
      contentTc: contentTc || contentEn,
      contentEn: contentEn || contentTc,
      dateText: dateRaw,
      isUrgent: true,
      detailUrl: '',
    });
  });
  return out;
}

export function parseTdTrafficNotices(
  rawXml,
  maxAgeDays = 180,
  todayEpochDay = Math.floor(Date.now() / 86400000)
) {
  if (!rawXml || !String(rawXml).trim()) return [];
  const clean = String(rawXml).replace(/^\uFEFF/, '');
  const blocks = extractTagBlocks(clean, 'Notice');
  const cutoff = todayEpochDay - maxAgeDays;
  const out = [];
  blocks.forEach((el, i) => {
    const tnid = extractTagText(el, 'TNID') || `tn_${i}`;
    const titleTc = extractTagText(el, 'Title_TC');
    const titleEn = extractTagText(el, 'Title_EN');
    const dateText = extractTagText(el, 'StartEffectiveDate');
    const epochDay = parseNoticeEpochDay(dateText);
    if (epochDay != null && epochDay < cutoff) return;
    const contentTc = htmlToPlainText(extractTagText(el, 'Content_TC'));
    const contentEn = htmlToPlainText(extractTagText(el, 'Content_EN'));
    if (!isBusRelatedNotice(titleTc, contentTc, titleEn, contentEn)) return;

    out.push({
      id: `tn_${tnid}`,
      source: 'TD_TRAFFIC_NOTICE',
      titleTc: titleTc || titleEn,
      titleEn: titleEn || titleTc,
      contentTc: contentTc || contentEn,
      contentEn: contentEn || contentTc,
      dateText,
      isUrgent: false,
      detailUrl: '',
    });
  });
  return out.sort(
    (a, b) => (parseNoticeEpochDay(b.dateText) ?? Number.MIN_SAFE_INTEGER) - (parseNoticeEpochDay(a.dateText) ?? Number.MIN_SAFE_INTEGER)
  );
}

// ---- KMB / LWB Official Per-Route Notices (ACAO: *) ----

const HTML_BODY_REGEX = /<body[^>]*>([\s\S]*?)<\/body>/i;

export function parseKmbRouteNotices(parsed, route, htmlBodies = {}) {
  const data = Array.isArray(parsed?.data) ? parsed.data : [];
  if (data.length === 0) return [];
  const seen = new Set();
  const out = [];
  data.forEach((dto, idx) => {
    const file = String(dto.kpi_noticeimageurl ?? '').trim();
    const titleTc = String(dto.kpi_title_chi ?? '').trim();
    const titleEn = String(dto.kpi_title ?? '').trim();
    if (!titleTc && !titleEn) return;
    const dedupKey = `${file}|${titleTc}|${titleEn}`;
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);

    const refNo = String(dto.kpi_referenceno ?? '').trim();
    const detailUrl = file ? `${KMB_NOTICE_FILE_BASE}${encodeURIComponent(file)}` : '';
    const isHtml = /\.html?$/i.test(file);

    const rawBody = isHtml ? String(htmlBodies[file] ?? '') : '';
    let bodyText = '';
    if (rawBody.trim()) {
      const inner = rawBody.match(HTML_BODY_REGEX)?.[1] ?? rawBody;
      bodyText = htmlToPlainText(inner);
    }

    const refPrefix = refNo ? `${refNo}\n` : '';
    const contentTc = bodyText
      ? bodyText
      : detailUrl
      ? `${refPrefix}點擊下方按鈕開啟九巴／龍運官方完整通告（PDF／圖片）。`
      : refNo || titleTc;
    const contentEn = bodyText
      ? bodyText
      : detailUrl
      ? `${refPrefix}Tap below to open the official KMB / LWB passenger notice (PDF / image).`
      : refNo || titleEn;

    const idPart = dto.krbpiid != null && String(dto.krbpiid).trim() ? String(dto.krbpiid).trim() : String(idx);
    out.push({
      id: `kmb_${route}_${idPart}`,
      source: 'OPERATOR_OFFICIAL',
      titleTc: titleTc || titleEn,
      titleEn: titleEn || titleTc,
      contentTc,
      contentEn,
      dateText: refNo,
      isUrgent: isHtml,
      detailUrl,
    });
  });
  return out;
}

export function officialOperatorNoticeUrl(company, route, lang) {
  if (company === 'CTB') {
    const l = lang === 'TC' ? 0 : 1;
    return `https://mobile.citybus.com.hk/nwp3/getnotice.php?id=${encodeURIComponent(String(route).trim())}&l=${l}`;
  }
  if (company === 'NLB') {
    return lang === 'TC' ? 'https://www.nlb.com.hk/tc/news' : 'https://www.nlb.com.hk/en/news';
  }
  return null;
}

/**
 * Extracts official Citybus or NLB notices from the GitHub Actions synced snapshot JSON.
 */
export function parseOperatorNoticesSnapshot(snapshot, company, route) {
  if (!snapshot || typeof snapshot !== 'object') return [];
  const r = String(route ?? '').trim();
  if (!r) return [];

  if (company === 'CTB') {
    const ids = snapshot.ctbByRoute?.[r];
    if (!Array.isArray(ids) || ids.length === 0) return [];
    const dict = snapshot.notices || {};
    return ids
      .map((id, idx) => {
        const entry = dict[id];
        if (!entry) return null;
        const date = String(entry.date ?? '').trim();
        return {
          id: `ctb_${r}_${idx}_${id}`,
          source: 'OPERATOR_OFFICIAL',
          titleTc: String(entry.titleTc || entry.titleEn || '').trim(),
          titleEn: String(entry.titleEn || entry.titleTc || '').trim(),
          contentTc: date
            ? `城巴官方乘客通告（${date}）。點擊下方按鈕查看完整 PDF。`
            : '城巴官方乘客通告。點擊下方按鈕查看完整 PDF。',
          contentEn: date
            ? `Official Citybus passenger notice (${date}). Tap below to view full PDF.`
            : 'Official Citybus passenger notice. Tap below to view full PDF.',
          dateText: date,
          isUrgent: Boolean(entry.urgent),
          detailUrl: String(entry.url ?? '').trim(),
        };
      })
      .filter(Boolean);
  }

  if (company === 'NLB') {
    const list = Array.isArray(snapshot.nlbNotices) ? snapshot.nlbNotices : [];
    const formatted = list.map((n) => ({
      id: String(n.id ?? ''),
      source: 'OPERATOR_OFFICIAL',
      titleTc: String(n.titleTc || n.titleEn || '').trim(),
      titleEn: String(n.titleEn || n.titleTc || '').trim(),
      contentTc: String(n.contentTc || n.titleTc || '').trim(),
      contentEn: String(n.contentEn || n.titleEn || '').trim(),
      dateText: String(n.dateText ?? '').trim(),
      isUrgent: false,
      detailUrl: String(n.detailUrl ?? '').trim(),
    }));
    return filterNoticesForRoute(formatted, 'NLB', r);
  }

  return [];
}

export async function fetchOperatorNoticesSnapshot() {
  return await fetchJson('./data/operator-notices.json', 12000);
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

export async function fetchCtbAllRoutes(validBoundsMap = null) {
  return parseCtbRoutes(await fetchJson(`${CTB_BASE}/route/ctb`, 25000), validBoundsMap);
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
  return parseRouteWaypointsGeoJson(
    await fetchJson(`${HKBUS_WAYPOINTS_BASE}/${encodeURIComponent(gtfsId)}-${encodeURIComponent(wpBound)}.json`, 20000)
  );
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

export async function fetchTdSpecialTrafficNews() {
  return parseTdSpecialTrafficNews(await fetchText(TD_SPECIAL_NEWS_URL, 20000));
}

export async function fetchTdTrafficNotices() {
  return parseTdTrafficNotices(await fetchText(TD_TRAFFIC_NOTICES_URL, 25000));
}

export async function fetchKmbRouteNotices(route, bound) {
  const kmbBound = bound === 'I' ? '2' : '1';
  const url = `${KMB_ANNOUNCE_BASE}?action=getAnnounce&route=${encodeURIComponent(String(route).trim())}&bound=${kmbBound}`;
  const parsed = await fetchJson(url, 15000);
  const data = Array.isArray(parsed?.data) ? parsed.data : [];
  const htmlFiles = [...new Set(data.map((d) => String(d.kpi_noticeimageurl ?? '').trim()).filter((f) => /\.html?$/i.test(f)))].slice(0, 6);
  const bodies = {};
  await Promise.all(
    htmlFiles.map(async (file) => {
      try {
        bodies[file] = await fetchText(`${KMB_NOTICE_FILE_BASE}${encodeURIComponent(file)}`, 10000);
      } catch {
        bodies[file] = '';
      }
    })
  );
  return parseKmbRouteNotices(parsed, route, bodies);
}
