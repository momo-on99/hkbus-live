// HK Bus Live — Pure utility & parsing helpers (Browser + Node ESM compatible)

export const HK_TZ = 'Asia/Hong_Kong';

const KEEP_UPPER = new Set([
  'MTR', 'TST', 'HK', 'HKU', 'PLB', 'BBI', 'YMCA', 'GPO', 'IFC',
  'HSBC', 'HZMB', 'II', 'III', 'SKH', 'PTI', 'LRT', 'KCR', 'CUHK',
  'HKUST', 'POLY', 'CYT', 'B2', 'KMB', 'CTB', 'NLB',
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

  // Require a timezone offset or Z for strict ISO parsing (mirrors OffsetDateTime.parse)
  if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(s)) return null;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

export function isScheduledBus(rmkEn, rmkTc, noGps = null) {
  if (noGps === 1) return true;
  const en = String(rmkEn ?? '').toLowerCase();
  const tc = String(rmkTc ?? '');
  return en.includes('scheduled') || tc.includes('原定') || tc.includes('預定');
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

/**
 * Ensures multi-segment route geometry flows from first stop toward last stop.
 * For circular routes (endpoints <= 300 m) with >= 4 stops, compares 1/3 and 2/3 progression points.
 */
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

export function companyDisplayName(company, lang) {
  switch (company) {
    case 'KMB':
      return lang === 'TC' ? '九巴' : 'KMB';
    case 'CTB':
      return lang === 'TC' ? '城巴' : 'Citybus';
    case 'NLB':
      return lang === 'TC' ? '嶼巴' : 'NLB';
    default:
      return company;
  }
}

export function companyColors(company) {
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

export function defaultPinnedCards() {
  return [
    {
      company: 'KMB',
      route: '8P',
      serviceType: '1',
      bound: 'O',
      stopId: '',
      stopNameEn: 'Loading first stop...',
      stopNameTc: '載入車站中...',
      destEn: 'Tsim Sha Tsui (Circular)',
      destTc: '尖沙咀(循環線)',
      sortOrder: 0,
      stopSeq: null,
    },
    {
      company: 'CTB',
      route: 'A25',
      serviceType: '',
      bound: 'O',
      stopId: '',
      stopNameEn: 'Loading first stop...',
      stopNameTc: '載入車站中...',
      destEn: 'Airport / Kai Tak',
      destTc: '機場 / 啟德',
      sortOrder: 1,
      stopSeq: null,
    },
    {
      company: 'CTB',
      route: 'E23',
      serviceType: '',
      bound: 'O',
      stopId: '',
      stopNameEn: 'Loading first stop...',
      stopNameTc: '載入車站中...',
      destEn: 'Airport / Tsz Wan Shan',
      destTc: '機場 / 慈雲山',
      sortOrder: 2,
      stopSeq: null,
    },
  ];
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
