// HK Bus Live — Pure utility & parsing helpers (Browser + Node ESM compatible, parity with Android v1.4.3)

export const HK_TZ = 'Asia/Hong_Kong';

const KEEP_UPPER = new Set([
  'MTR', 'TST', 'HK', 'HKU', 'PLB', 'BBI', 'YMCA', 'GPO', 'IFC',
  'HSBC', 'HZMB', 'II', 'III', 'SKH', 'PTI', 'LRT', 'KCR', 'CUHK',
  'HKUST', 'POLY', 'CYT', 'B2', 'KMB', 'CTB', 'NLB', 'LWB',
]);

const HHMM_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: HK_TZ,
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const HHMMSS_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: HK_TZ,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/**
 * Parses ISO-8601 timestamps (KMB/CTB) or NLB local HK timestamps ("YYYY-MM-DD HH:mm:ss").
 * Returns epoch seconds (integer) or null if invalid.
 */
export function parseBusTimestamp(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;

  // NLB format: "2026-12-04 15:05:00" (Asia/Hong_Kong, UTC+08:00, no DST)
  const nlbMatch = s.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/);
  if (nlbMatch) {
    const iso = `${nlbMatch[1]}-${nlbMatch[2]}-${nlbMatch[3]}T${nlbMatch[4]}:${nlbMatch[5]}:${nlbMatch[6]}+08:00`;
    const ms = Date.parse(iso);
    return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
  }

  if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(s)) return null;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

export function isScheduledBus(rmkEn, rmkTc, noGps = null, departed = null) {
  if (departed === 0) return true;
  if (noGps === 1) return true;
  const en = String(rmkEn ?? '').toLowerCase();
  const tc = String(rmkTc ?? '');
  return (
    en.includes('scheduled') ||
    en.includes('not yet departed') ||
    tc.includes('原定') ||
    tc.includes('預定') ||
    tc.includes('尚未開出')
  );
}

const LWB_PREFIX_REGEX = /^(A3|A4|E3|E4|NA3|NA4|R33|R42|S1|S64|N30|N31|N42|N64|X3|X4)/;
const LWB_EXCLUDE = new Set(['N307', 'X42C', 'X42P']);

export function isLwbRoute(company, route) {
  if (company !== 'KMB') return false;
  const r = String(route ?? '').trim().toUpperCase();
  if (!r || LWB_EXCLUDE.has(r)) return false;
  return LWB_PREFIX_REGEX.test(r);
}

export function operatorDisplayName(company, route, lang) {
  if (isLwbRoute(company, route)) {
    return lang === 'TC' ? '龍運' : 'LWB';
  }
  return companyDisplayName(company, lang);
}

export function companyBadgeClass(company, route) {
  return isLwbRoute(company, route) ? 'LWB' : company;
}

const ROUTINE_REMARK_TOKENS = [
  'scheduled departure', 'scheduled bus', 'not yet departed', 'not departed',
  '原定班次', '預定班次', '尚未開出', '無gps定位', '預定時間', '最後班次', '尾班車', '服務時間已過', '服務正常',
  '九巴時段', '城巴時段', '新巴時段', 'kmb cycle', 'ctb cycle', 'nwfb cycle',
  '預計抵站時間會受實際交通狀況影響', '沒有班次途經本站', 'no bus departing', 'no scheduled departure',
  'scheduled', 'no gps', 'last bus', 'ok',
];

const VARIANT_VIA_REGEX = /(?:經[:：]|\bvia\s+).*$/i;

export function isLiveServiceRemark(rmkEn, rmkTc) {
  const tc = String(rmkTc ?? '').trim();
  const en = String(rmkEn ?? '').trim();
  if (!tc && !en) return false;
  let cleaned = `${tc.toLowerCase()} ${en.toLowerCase()}`.replace(VARIANT_VIA_REGEX, ' ');
  for (const token of ROUTINE_REMARK_TOKENS) {
    cleaned = cleaned.split(token).join(' ');
  }
  cleaned = cleaned.replace(/[\s·.,;:()（）\-/]+/g, '');
  return cleaned.length >= 2;
}

export function niceCase(text) {
  if (!text || !String(text).trim()) return String(text ?? '');
  const s = String(text);
  if (/[a-z]/.test(s)) return s.trim();
  return s
    .replace(/[A-Za-z0-9]+/g, (word) => {
      if (/\d/.test(word) || KEEP_UPPER.has(word)) return word;
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .trim();
}

export function splitNlbRouteName(name) {
  const s = String(name ?? '');
  const idx = s.indexOf('>');
  if (idx >= 0) {
    return [s.slice(0, idx).trim(), s.slice(idx + 1).trim()];
  }
  const t = s.trim();
  return [t, t];
}

export function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const clamped = Math.min(1, Math.max(0, a));
  return 2 * R * Math.asin(Math.sqrt(clamped));
}

export function formatEtaMinutes(etaEpochSec, nowEpochSec, lang) {
  const diff = etaEpochSec - nowEpochSec;
  if (diff < 45) return lang === 'TC' ? '即將抵達' : 'Arriving';
  const mins = Math.floor((diff + 30) / 60);
  return lang === 'TC' ? `${mins} 分鐘` : `${mins} min`;
}

export function formatMinutesShort(etaEpochSec, nowEpochSec, lang) {
  const diff = etaEpochSec - nowEpochSec;
  if (diff < 45) return [lang === 'TC' ? '即將抵達' : 'Arriving', ''];
  const mins = String(Math.floor((diff + 30) / 60));
  return [mins, lang === 'TC' ? '分' : 'min'];
}

export function formatHhMm(epochSec) {
  return HHMM_FMT.format(new Date(epochSec * 1000));
}

export function formatHhMmSs(epochSec) {
  return HHMMSS_FMT.format(new Date(epochSec * 1000));
}

export function formatDistance(meters, lang) {
  if (meters < 1000) return `${Math.floor(meters)} m`;
  const km = (meters / 1000).toFixed(1);
  return lang === 'TC' ? `${km} 公里` : `${km} km`;
}

export function filterUpcomingEtas(etas, nowEpochSec, limit = 3) {
  return etas
    .filter((it) => it && it.etaEpochSeconds != null && it.etaEpochSeconds > nowEpochSec - 60)
    .sort((a, b) => a.etaEpochSeconds - b.etaEpochSeconds)
    .slice(0, limit);
}

/**
 * Prevents mixing ETA rows from another visit to the same stop in circular/duplicate directions.
 */
export function filterEtaRowsBySeq(dirRows, expectedSeq, isDuplicateStopInDirection, seqExtractor) {
  if (expectedSeq == null) return dirRows;
  const exact = dirRows.filter((row) => seqExtractor(row) === expectedSeq);
  if (exact.length > 0) return exact;
  const distinctSeqs = new Set(
    dirRows.map(seqExtractor).filter((v) => v != null && !Number.isNaN(v))
  );
  if (isDuplicateStopInDirection || distinctSeqs.size > 1) return [];
  return dirRows;
}

const ROUTE_REGEX = /^([A-Za-z]*)(\d+)(.*)$/;

export function compareRouteNumber(a, b) {
  const sa = String(a ?? '').trim();
  const sb = String(b ?? '').trim();
  const ma = sa.match(ROUTE_REGEX);
  const mb = sb.match(ROUTE_REGEX);
  if (ma && mb) {
    const prefA = ma[1];
    const prefB = mb[1];
    if ((prefA.length === 0) !== (prefB.length === 0)) {
      return prefA.length === 0 ? -1 : 1;
    }
    const pCmp = prefA.toLowerCase().localeCompare(prefB.toLowerCase());
    if (pCmp !== 0) return pCmp;
    const numA = parseInt(ma[2], 10);
    const numB = parseInt(mb[2], 10);
    if (numA !== numB) return numA - numB;
    return ma[3].toLowerCase().localeCompare(mb[3].toLowerCase());
  }
  return sa.toLowerCase().localeCompare(sb.toLowerCase());
}

export function decodeEncodedPolyline(encoded) {
  if (!encoded) return [];
  const path = [];
  let index = 0;
  const len = encoded.length;
  let lat = 0;
  let lng = 0;
  while (index < len) {
    let result = 0;
    let shift = 0;
    let b;
    do {
      if (index >= len) return path;
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lat += (result & 1) !== 0 ? ~(result >> 1) : result >> 1;

    result = 0;
    shift = 0;
    do {
      if (index >= len) return path;
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lng += (result & 1) !== 0 ? ~(result >> 1) : result >> 1;

    path.push([lat / 1e5, lng / 1e5]);
  }
  return path;
}

export function simplifyPolylineByDistance(points, minSpacingMeters = 8) {
  if (!points || points.length <= 2 || minSpacingMeters <= 0) return points || [];
  const out = [points[0]];
  let lastKept = points[0];
  for (let i = 1; i < points.length - 1; i++) {
    const pt = points[i];
    if (haversineMeters(lastKept[0], lastKept[1], pt[0], pt[1]) >= minSpacingMeters) {
      out.push(pt);
      lastKept = pt;
    }
  }
  const end = points[points.length - 1];
  const last = out[out.length - 1];
  if (last[0] !== end[0] || last[1] !== end[1]) {
    out.push(end);
  }
  return out;
}

export function alignSegmentsToStops(segments, stops) {
  if (!segments?.length || !stops || stops.length < 2) return segments || [];
  const firstStop = stops[0];
  const lastStop = stops[stops.length - 1];

  if (haversineMeters(firstStop[0], firstStop[1], lastStop[0], lastStop[1]) <= 300) {
    if (stops.length < 4) return segments;
    const flat = segments.flat();
    if (flat.length < 4) return segments;
    const stopEarly = stops[Math.floor(stops.length / 3)];
    const stopLate = stops[Math.floor((stops.length * 2) / 3)];
    const ptEarly = flat[Math.floor(flat.length / 3)];
    const ptLate = flat[Math.floor((flat.length * 2) / 3)];
    const forwardScore =
      haversineMeters(ptEarly[0], ptEarly[1], stopEarly[0], stopEarly[1]) +
      haversineMeters(ptLate[0], ptLate[1], stopLate[0], stopLate[1]);
    const reverseScore =
      haversineMeters(ptEarly[0], ptEarly[1], stopLate[0], stopLate[1]) +
      haversineMeters(ptLate[0], ptLate[1], stopEarly[0], stopEarly[1]);
    if (reverseScore + 100 < forwardScore) {
      return [...segments].reverse().map((seg) => [...seg].reverse());
    }
    return segments;
  }

  const firstSeg = segments.find((s) => s.length > 0);
  const lastSeg = [...segments].reverse().find((s) => s.length > 0);
  if (!firstSeg || !lastSeg) return segments;
  const segStart = firstSeg[0];
  const segEnd = lastSeg[lastSeg.length - 1];

  const forwardScore =
    haversineMeters(segStart[0], segStart[1], firstStop[0], firstStop[1]) +
    haversineMeters(segEnd[0], segEnd[1], lastStop[0], lastStop[1]);
  const reverseScore =
    haversineMeters(segStart[0], segStart[1], lastStop[0], lastStop[1]) +
    haversineMeters(segEnd[0], segEnd[1], firstStop[0], firstStop[1]);

  if (reverseScore + 50 < forwardScore) {
    return [...segments].reverse().map((seg) => [...seg].reverse());
  }
  return segments;
}

// ---- Nearby stop merging & deduplication ----

const STOP_BAY_CODE_REGEX = /\s*[（(][A-Za-z]{1,3}\d{1,4}[)）]\s*$/;
const STOP_NAME_STRIP_REGEX = /[\s\-–—()（）[\]/,.·]+/g;
const COMPANY_ORDER = { KMB: 0, CTB: 1, NLB: 2 };

export function normalizeStopName(name) {
  return String(name ?? '')
    .trim()
    .replace(STOP_BAY_CODE_REGEX, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeStopNameKey(name) {
  return normalizeStopName(name).toLowerCase().replace(STOP_NAME_STRIP_REGEX, '');
}

export function groupNearbyStops(stops) {
  if (!stops || stops.length === 0) return [];
  const sorted = [...stops].sort((a, b) => a.distanceMeters - b.distanceMeters);
  const clusters = [];

  for (const item of sorted) {
    const itemTcKey = normalizeStopNameKey(item.stop.nameTc);
    const itemEnKey = normalizeStopNameKey(item.stop.nameEn);
    const itemLat = item.stop.lat;
    const itemLon = item.stop.lon;

    const matched = clusters.find((cluster) => {
      const anchor = cluster[0].stop;
      if (itemLat == null || itemLon == null || anchor.lat == null || anchor.lon == null) {
        return false;
      }
      const dist = haversineMeters(itemLat, itemLon, anchor.lat, anchor.lon);
      if (dist <= 35) return true;
      if (dist <= 150) {
        const anchorTcKey = normalizeStopNameKey(anchor.nameTc);
        const anchorEnKey = normalizeStopNameKey(anchor.nameEn);
        return (
          (itemTcKey.length > 0 && itemTcKey === anchorTcKey) ||
          (itemEnKey.length > 0 && itemEnKey === anchorEnKey)
        );
      }
      return false;
    });

    if (matched) matched.push(item);
    else clusters.push([item]);
  }

  return clusters.map((cluster) => {
    const primary = cluster[0].stop;
    const displayNameTc =
      normalizeStopName(primary.nameTc) ||
      cluster.map((c) => normalizeStopName(c.stop.nameTc)).find(Boolean) ||
      '';
    const displayNameEn =
      normalizeStopName(primary.nameEn) ||
      cluster.map((c) => normalizeStopName(c.stop.nameEn)).find(Boolean) ||
      '';
    const companies = [...new Set(cluster.map((c) => c.stop.company))].sort(
      (a, b) => (COMPANY_ORDER[a] ?? 9) - (COMPANY_ORDER[b] ?? 9)
    );
    return {
      groupId: `${primary.company}_${primary.stopId}`,
      displayNameTc,
      displayNameEn,
      primaryStop: primary,
      stops: cluster.map((c) => c.stop),
      companies,
      distanceMeters: cluster[0].distanceMeters,
      lat: primary.lat,
      lon: primary.lon,
    };
  });
}

export function deduplicateNearbyRoutes(routes) {
  if (!routes || routes.length <= 1) return routes || [];
  const merged = new Map();

  for (const r of routes) {
    const destKey = normalizeStopNameKey(r.destTc || r.destEn);
    const key = `${r.company}|${r.route}|${r.bound}|${destKey}`;
    const prev = merged.get(key);
    if (!prev) {
      merged.set(key, r);
      continue;
    }
    const prevRank = parseIntOrNull(prev.serviceType) ?? Number.MAX_SAFE_INTEGER;
    const curRank = parseIntOrNull(r.serviceType) ?? Number.MAX_SAFE_INTEGER;
    const base = curRank < prevRank || (prev.etas.length === 0 && r.etas.length > 0) ? r : prev;
    const combinedEtas = [...(prev.etas || []), ...(r.etas || [])].sort(
      (a, b) => (a.etaEpochSeconds ?? Number.MAX_SAFE_INTEGER) - (b.etaEpochSeconds ?? Number.MAX_SAFE_INTEGER)
    );
    const uniqueEtas = [];
    for (const eta of combinedEtas) {
      const t = eta.etaEpochSeconds;
      const dup =
        t != null &&
        uniqueEtas.some((p) => p.etaEpochSeconds != null && Math.abs(p.etaEpochSeconds - t) <= 30);
      if (!dup) uniqueEtas.push(eta);
    }
    merged.set(key, { ...base, etas: uniqueEtas });
  }

  return [...merged.values()].sort((a, b) => {
    const rCmp = compareRouteNumber(a.route, b.route);
    if (rCmp !== 0) return rCmp;
    const cCmp = (COMPANY_ORDER[a.company] ?? 9) - (COMPANY_ORDER[b.company] ?? 9);
    if (cCmp !== 0) return cCmp;
    return String(a.bound).localeCompare(String(b.bound));
  });
}

// ---- Timetable helpers ----

export function formatHhMmCompact(hhmm) {
  const s = String(hhmm ?? '').trim();
  if (s.includes(':')) return s;
  if (/^\d{4}$/.test(s)) return `${s.slice(0, 2)}:${s.slice(2, 4)}`;
  if (/^\d{3}$/.test(s)) return `0${s.slice(0, 1)}:${s.slice(1, 3)}`;
  return s;
}

export function formatDisplayTimetableTime(hhmm, lang) {
  const s = formatHhMmCompact(hhmm);
  const parts = s.split(':');
  if (parts.length === 2) {
    const hh = parseIntOrNull(parts[0]);
    const mm = parseIntOrNull(parts[1]);
    if (hh != null && mm != null && hh >= 24) {
      const nextDay = `${String(hh % 24).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
      return lang === 'TC' ? `${nextDay} (翌日)` : `${nextDay} (+1)`;
    }
  }
  return s;
}

export function formatServiceDayLabel(dayCode, dayFlags) {
  const codeInt = parseIntOrNull(dayCode) ?? 0;
  const hasPh = (codeInt & 128) !== 0;
  const flags =
    Array.isArray(dayFlags) && dayFlags.length >= 7
      ? dayFlags.map((v) => String(v) === '1')
      : [
          (codeInt & 1) !== 0,
          (codeInt & 2) !== 0,
          (codeInt & 4) !== 0,
          (codeInt & 8) !== 0,
          (codeInt & 16) !== 0,
          (codeInt & 32) !== 0,
          (codeInt & 64) !== 0,
        ];
  const [sun, mon, tue, wed, thu, fri, sat] = flags;
  const allWeekdays = mon && tue && wed && thu && fri;
  const noWeekdays = !mon && !tue && !wed && !thu && !fri;

  if (allWeekdays && sat && sun) return { labelTc: '每日', labelEn: 'Daily', sortOrder: 0 };
  if (allWeekdays && !sat && !sun) {
    return {
      labelTc: hasPh ? '星期一至五及公眾假期' : '星期一至五',
      labelEn: hasPh ? 'Mon – Fri & Public Holidays' : 'Mon – Fri',
      sortOrder: 1,
    };
  }
  if (allWeekdays && sat && !sun) {
    return {
      labelTc: hasPh ? '星期一至六及公眾假期' : '星期一至六',
      labelEn: hasPh ? 'Mon – Sat & Public Holidays' : 'Mon – Sat',
      sortOrder: 2,
    };
  }
  if (noWeekdays && sat && !sun) {
    return {
      labelTc: hasPh ? '星期六及公眾假期' : '星期六',
      labelEn: hasPh ? 'Sat & Public Holidays' : 'Saturday',
      sortOrder: 3,
    };
  }
  if (noWeekdays && sat && sun) {
    return {
      labelTc: hasPh ? '星期六、日及公眾假期' : '星期六及日',
      labelEn: hasPh ? 'Sat, Sun & Public Holidays' : 'Sat & Sun',
      sortOrder: 4,
    };
  }
  if (noWeekdays && !sat && sun) {
    return {
      labelTc: hasPh ? '星期日及公眾假期' : '星期日',
      labelEn: hasPh ? 'Sun & Public Holidays' : 'Sunday',
      sortOrder: 4,
    };
  }
  if (noWeekdays && !sat && !sun && hasPh) {
    return { labelTc: '公眾假期', labelEn: 'Public Holidays', sortOrder: 5 };
  }
  const tcDays = ['日', '一', '二', '三', '四', '五', '六'];
  const enDays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const activeIdx = [1, 2, 3, 4, 5, 6].filter((i) => flags[i]);
  if (sun) activeIdx.push(0);
  if (activeIdx.length === 0) return { labelTc: '特別班次', labelEn: 'Special Service', sortOrder: 6 };
  return {
    labelTc: '星期' + activeIdx.map((i) => tcDays[i]).join('、') + (hasPh ? '及公眾假期' : ''),
    labelEn: activeIdx.map((i) => enDays[i]).join(', ') + (hasPh ? ' & Public Holidays' : ''),
    sortOrder: 5,
  };
}

// ---- Notice HTML cleaning & route matching ----

const HTML_BREAK_REGEX = /<(?:br\s*\/?|\/p|\/div|\/li|\/tr)>/gi;
const HTML_TAG_REGEX = /<[^>]+>/g;
const HTML_NUM_ENTITY_REGEX = /&#(\d+);/g;
const HTML_HEX_ENTITY_REGEX = /&#[xX]([0-9a-fA-F]+);/g;

export function htmlToPlainText(raw) {
  if (!raw || !String(raw).trim()) return '';
  let s = String(raw)
    .replace(HTML_BREAK_REGEX, '\n')
    .replace(HTML_TAG_REGEX, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'");
  s = s.replace(HTML_NUM_ENTITY_REGEX, (_, num) => {
    const code = parseInt(num, 10);
    return code >= 1 && code <= 0xffff ? String.fromCharCode(code) : '';
  });
  s = s.replace(HTML_HEX_ENTITY_REGEX, (_, hex) => {
    const code = parseInt(hex, 16);
    return code >= 1 && code <= 0xffff ? String.fromCharCode(code) : '';
  });
  return s
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/[ \t]+/g, ' '))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const BUS_RELATED_REGEX = /巴士|九巴|城巴|嶼巴|龍運|隧巴|過海|通宵線|專營巴士|\bbus\b|\bkmb\b|\bcitybus\b|\bctb\b|\bnlb\b|\blwb\b|cross harbour/i;

export function isBusRelatedNotice(titleTc, contentTc, titleEn, contentEn) {
  return BUS_RELATED_REGEX.test(`${titleTc}\n${contentTc}\n${titleEn}\n${contentEn}`);
}

const ROUTE_CONTEXT_REGEX = /路線|九巴|城巴|嶼巴|龍運|巴士|隧巴|過海|號線|Route|Routes|KMB|CTB|Citybus|NLB|LWB|Bus|Buses/i;
const DMY_DOT_REGEX = /(\d{1,2})\.(\d{1,2})\.(\d{4})/;
const YMD_DASH_REGEX = /(\d{4})-(\d{2})-(\d{2})/;

export function parseNoticeEpochDay(dateText) {
  const s = String(dateText ?? '').trim();
  if (!s) return null;
  let y = null;
  let mo = null;
  let d = null;
  const dmy = s.match(DMY_DOT_REGEX);
  if (dmy) {
    d = parseInt(dmy[1], 10);
    mo = parseInt(dmy[2], 10);
    y = parseInt(dmy[3], 10);
  } else {
    const ymd = s.match(YMD_DASH_REGEX);
    if (ymd) {
      y = parseInt(ymd[1], 10);
      mo = parseInt(ymd[2], 10);
      d = parseInt(ymd[3], 10);
    }
  }
  if (y == null || mo == null || d == null) return null;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const ms = Date.UTC(y, mo - 1, d);
  const dt = new Date(ms);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return Math.floor(ms / 86400000);
}

const NON_ROUTE_SUFFIX_REGEX = /^(?:\s*(?:日|月|年|時|分|秒|米|公里|條|個|號(?!線)|班|樓|室|期|段|座|小時|分鐘|am|pm|a\.m\.|p\.m\.|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|(?:metres?|meters?|mins?|minutes?|hrs?|hours?|days?|weeks?|months?|years?|km|kg|m|per|px)\b)|-(?:hours?|minutes?|mins?|hrs?|days?)\b|\.\d|:\d)/i;
const EN_DATE_LIST_AFTER_REGEX = /^(?:\s*(?:,|and|&|to|-)\s*\d{1,2})*\s+(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i;
const QTY_PREFIX_REGEX = /(?:exceeding|about|approximately|around|aged|length(?:\s+of)?)\s*$/i;
const GENERIC_PREFIX_REGEX = /(?:第|約|共|於|約有|燈柱|編號|Chapter|Cap\.|Regulation)\s*$/i;
const GMB_PREFIX_REGEX = /GMB|Green\s+Minibus|專線小巴|綠巴|小巴|New\s+Territories\s+Route\s+No\.|Hong\s+Kong\s+Island\s+Route\s+No\.|Kowloon\s+Route\s+No\./gi;
const OP_TAG_REGEX = /九巴|龍運|\bKMB\b|\bLWB\b|城巴|\bCitybus\b|\bCTB\b|嶼巴|新大嶼山|\bNLB\b|New\s+Lantao|過海|聯營|隧巴|Cross[-\s]Harbour|\bXHT\b/gi;
const FRANCHISED_TAG_REGEX = /九巴|龍運|\bKMB\b|\bLWB\b|城巴|\bCitybus\b|\bCTB\b|嶼巴|新大嶼山|\bNLB\b|New\s+Lantao/i;

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function classifyOpTag(tag) {
  const t = String(tag).toLowerCase();
  if (t.includes('過海') || t.includes('聯營') || t.includes('隧巴') || t.includes('cross') || t.includes('xht')) {
    return 'JOINT';
  }
  if (t.includes('九巴') || t.includes('龍運') || t === 'kmb' || t === 'lwb') return 'KMB';
  if (t.includes('城巴') || t.includes('citybus') || t === 'ctb') return 'CTB';
  if (t.includes('嶼巴') || t.includes('新大嶼山') || t === 'nlb' || t.includes('lantao')) return 'NLB';
  return 'UNKNOWN';
}

const SOURCE_RANK = {
  OPERATOR_OFFICIAL: 0,
  OPERATOR_REMARK: 1,
  TD_SPECIAL_NEWS: 2,
  TD_TRAFFIC_NOTICE: 3,
};

export function filterNoticesForRoute(notices, company, route) {
  const r = String(route ?? '').trim();
  if (!r || !notices || notices.length === 0) return [];
  const isPureNumeric = /^\d+$/.test(r);
  const numVal = isPureNumeric ? parseInt(r, 10) : null;
  const tokenRegex = new RegExp(`(?<![A-Za-z0-9])${escapeRegex(r)}(?![A-Za-z0-9])`, 'gi');

  function matchesText(fullText) {
    if (!fullText || !String(fullText).trim()) return false;
    const segments = String(fullText).split(/[\n。；;]+/);
    for (const seg of segments) {
      if (!ROUTE_CONTEXT_REGEX.test(seg)) continue;
      tokenRegex.lastIndex = 0;
      let m;
      while ((m = tokenRegex.exec(seg)) !== null) {
        const after = seg.slice(m.index + m[0].length);
        const before = seg.slice(0, m.index);

        if (NON_ROUTE_SUFFIX_REGEX.test(after)) continue;

        const bTrim = before.trimEnd();
        const aTrim = after.trimStart();
        if ((bTrim.endsWith('(') || bTrim.endsWith('（')) && (aTrim.startsWith(')') || aTrim.startsWith('）'))) {
          continue;
        }

        if (numVal != null && numVal >= 1 && numVal <= 31 && EN_DATE_LIST_AFTER_REGEX.test(after)) {
          continue;
        }

        if (isPureNumeric && QTY_PREFIX_REGEX.test(before)) continue;
        if (GENERIC_PREFIX_REGEX.test(before)) continue;

        if (before.endsWith('.')) continue;
        if (before.endsWith('/') && /\d{1,2}\/$/.test(before) && isPureNumeric && r.length <= 2) continue;
        if (after.startsWith('/') && /^\/\d{4}\b/.test(after)) continue;

        const localWindow = before.slice(-70);
        const gmbMatches = [...localWindow.matchAll(GMB_PREFIX_REGEX)];
        if (gmbMatches.length > 0) {
          const lastGmb = gmbMatches[gmbMatches.length - 1];
          const afterGmb = localWindow.slice(lastGmb.index + lastGmb[0].length);
          if (!FRANCHISED_TAG_REGEX.test(afterGmb)) continue;
        }

        const opMatches = [...before.matchAll(OP_TAG_REGEX)];
        if (opMatches.length > 0) {
          const nearestOp = classifyOpTag(opMatches[opMatches.length - 1][0]);
          if (nearestOp !== 'JOINT' && nearestOp !== 'UNKNOWN' && nearestOp !== company) continue;
        }

        return true;
      }
    }
    return false;
  }

  return notices
    .filter((n) => matchesText(`${n.titleTc}\n${n.contentTc}`) || matchesText(`${n.titleEn}\n${n.contentEn}`))
    .sort((a, b) => {
      if (Boolean(a.isUrgent) !== Boolean(b.isUrgent)) return a.isUrgent ? -1 : 1;
      const ra = SOURCE_RANK[a.source] ?? 9;
      const rb = SOURCE_RANK[b.source] ?? 9;
      if (ra !== rb) return ra - rb;
      const da = parseNoticeEpochDay(a.dateText) ?? Number.MIN_SAFE_INTEGER;
      const db = parseNoticeEpochDay(b.dateText) ?? Number.MIN_SAFE_INTEGER;
      return db - da;
    });
}

export function companyDisplayName(company, lang) {
  switch (company) {
    case 'KMB':
      return lang === 'TC' ? '九巴' : 'KMB';
    case 'LWB':
      return lang === 'TC' ? '龍運' : 'LWB';
    case 'CTB':
      return lang === 'TC' ? '城巴' : 'Citybus';
    case 'NLB':
      return lang === 'TC' ? '嶼巴' : 'NLB';
    default:
      return company;
  }
}

export function companyColors(company, route = '') {
  if (company === 'LWB' || isLwbRoute(company, route)) {
    return { bg: '#E86A17', fg: '#FFFFFF', arrow: '#FFFFFF' };
  }
  switch (company) {
    case 'CTB':
      return { bg: '#FFD100', fg: '#002868', arrow: '#002868' };
    case 'NLB':
      return { bg: '#007A5E', fg: '#FFFFFF', arrow: '#FFFFFF' };
    case 'KMB':
    default:
      return { bg: '#DA251D', fg: '#FFFFFF', arrow: '#FFFFFF' };
  }
}

/**
 * First-time installs start with an empty Home page so users choose their own routes.
 */
export function defaultPinnedCards() {
  return [];
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function parseIntOrNull(val) {
  if (val == null || val === '') return null;
  const n = parseInt(String(val), 10);
  return Number.isNaN(n) ? null : n;
}

export function parseFloatOrNull(val) {
  if (val == null || val === '') return null;
  const n = parseFloat(String(val));
  return Number.isNaN(n) ? null : n;
}
