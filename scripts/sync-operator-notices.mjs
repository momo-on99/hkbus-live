// Automated Citybus + NLB official passenger notices snapshot generator (Node 22 ESM, zero npm deps).
// Uses official public endpoints with full TLS verification (pass NODE_EXTRA_CA_CERTS=scripts/godaddy_g2_intermediate.crt for www.nlb.com.hk).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { htmlToPlainText } from '../js/utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_FILE = path.resolve(__dirname, '../data/operator-notices.json');
const FORCE = process.argv.includes('--force');

const CTB_ROUTES_URL = 'https://rt.data.gov.hk/v2/transport/citybus/route/ctb';
const ROUTE_FARE_URL = 'https://data.hkbus.app/routeFareList.min.json';
const CTB_NOTICE_BASE = 'https://mobile.citybus.com.hk/nwp3/getnotice.php';
const NLB_NEWS_TC_URL = 'https://www.nlb.com.hk/tc/news';
const NLB_NEWS_EN_URL = 'https://www.nlb.com.hk/en/news';

const CTB_ROW_REGEX = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
const CTB_OPEN_URL_REGEX = /window\.open\(['"](https?:\/\/[^'"]+)['"]\)/i;
const CTB_DATE_REGEX = /<font[^>]*>\s*(\d{4}-\d{2}-\d{2})\s*<\/font>/i;
const CTB_AFTER_BR_REGEX = /<br\s*\/?>([\s\S]*?)<\/td>/i;
const CTB_URGENT_REGEX = /緊急|暫停|封路|取消|emergency|suspend|closure|cancel/i;

const NLB_HREF_REGEX = /href="\/(?:tc|en)\/news\/(\d+)"/gi;
const NLB_H2_REGEX = /<h2[^>]*>([\s\S]*?)<\/h2>/gi;
const NLB_DATE_REGEX = /(\d{4}-\d{2}-\d{2})/;
const NLB_EXCERPT_REGEX = /<div\s+class="news-excerpt[^"]*"[^>]*>([\s\S]*?)<\/div>/i;

async function fetchText(url, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { signal: ctrl.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${url}`);
    return await resp.text();
  } finally {
    clearTimeout(t);
  }
}

function normalizeUrl(raw) {
  const s = String(raw ?? '').trim();
  return s.toLowerCase().startsWith('http://') ? 'https://' + s.slice(7) : s;
}

function extractCtbItems(html) {
  if (!html) return [];
  const items = [];
  const seen = new Set();
  for (const rowMatch of html.matchAll(CTB_ROW_REGEX)) {
    const row = rowMatch[1];
    const urlMatch = row.match(CTB_OPEN_URL_REGEX);
    if (!urlMatch) continue;
    const url = normalizeUrl(urlMatch[1]);
    if (seen.has(url)) continue;
    seen.add(url);
    const date = (row.match(CTB_DATE_REGEX)?.[1] || '').trim();
    const titleRaw = row.match(CTB_AFTER_BR_REGEX)?.[1] || '';
    const title = htmlToPlainText(titleRaw);
    if (!title) continue;
    items.push({ url, date, title });
  }
  return items;
}

function noticeKeyFromUrl(url) {
  const m = url.match(/\/([A-Za-z0-9_-]+)\.pdf/i);
  if (m) {
    // Strip leading C/E language prefix so TC & EN PDFs share one ID (e.g. C202601770a03 / E202601770a03 -> 202601770a03)
    const base = m[1].replace(/^[CE]/i, '');
    return base;
  }
  return url.toLowerCase();
}

function extractNlbCards(html) {
  if (!html) return [];
  const out = [];
  const seen = new Set();
  for (const m of html.matchAll(NLB_HREF_REGEX)) {
    const id = m[1];
    if (seen.has(id)) continue;
    seen.add(id);
    const start = Math.max(0, m.index - 1400);
    const win = html.slice(start, m.index + m[0].length);
    const h2s = [...win.matchAll(NLB_H2_REGEX)];
    if (!h2s.length) continue;
    const title = htmlToPlainText(h2s[h2s.length - 1][1]);
    if (!title) continue;
    const afterIdx = Math.max(0, win.toLowerCase().lastIndexOf('<h2'));
    const cardSlice = win.slice(afterIdx);
    const date = cardSlice.match(NLB_DATE_REGEX)?.[1] || '';
    const excerpt = htmlToPlainText(cardSlice.match(NLB_EXCERPT_REGEX)?.[1] || '');
    out.push({ id, title, date, excerpt });
  }
  return out;
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

async function getActiveCtbRoutes() {
  const [ctbRaw, bundleRaw] = await Promise.all([
    fetchText(CTB_ROUTES_URL, 25000),
    fetchText(ROUTE_FARE_URL, 35000),
  ]);
  const ctbJson = JSON.parse(ctbRaw);
  const bundle = JSON.parse(bundleRaw);
  const validSet = new Set();
  for (const obj of Object.values(bundle?.routeList || {})) {
    const cos = Array.isArray(obj?.co) ? obj.co.map((c) => String(c).toLowerCase()) : [];
    if (!cos.includes('ctb')) continue;
    const bRaw = String(obj?.bound?.ctb ?? '').trim();
    if (bRaw === 'O' || bRaw === 'I' || bRaw === 'OI' || bRaw === 'IO') {
      const rt = String(obj?.route ?? '').trim();
      if (rt) validSet.add(rt);
    }
  }
  const routes = [];
  const seen = new Set();
  for (const dto of ctbJson?.data || []) {
    const rt = String(dto?.route ?? '').trim();
    if (!rt || seen.has(rt)) continue;
    if (validSet.size > 0 && !validSet.has(rt)) continue;
    seen.add(rt);
    routes.push(rt);
  }
  return routes.sort();
}

async function main() {
  const t0 = Date.now();
  const ctbRoutes = await getActiveCtbRoutes();
  console.log(`Active CTB routes: ${ctbRoutes.length}`);

  const notices = {};
  const ctbByRoute = {};
  let ctbOk = 0;
  let ctbErr = 0;

  await mapLimit(ctbRoutes, 12, async (route) => {
    try {
      const enc = encodeURIComponent(route);
      const [tcHtml, enHtml] = await Promise.all([
        fetchText(`${CTB_NOTICE_BASE}?id=${enc}&l=0`, 15000),
        fetchText(`${CTB_NOTICE_BASE}?id=${enc}&l=1`, 15000),
      ]);
      const tcItems = extractCtbItems(tcHtml);
      const enItems = extractCtbItems(enHtml);
      const enByKey = new Map(enItems.map((it) => [noticeKeyFromUrl(it.url), it]));
      const primary = tcItems.length > 0 ? tcItems : enItems;
      const routeIds = [];
      primary.forEach((item, idx) => {
        const key = noticeKeyFromUrl(item.url);
        const enMatch = enByKey.get(key) || enItems[idx];
        const titleTc = tcItems.length > 0 ? item.title : enMatch?.title || item.title;
        const titleEn = enMatch?.title || item.title;
        const date = item.date || enMatch?.date || '';
        const urgent = CTB_URGENT_REGEX.test(`${titleTc} ${titleEn}`);
        if (!notices[key]) {
          notices[key] = {
            titleTc: titleTc || titleEn,
            titleEn: titleEn || titleTc,
            date,
            url: item.url,
            urgent,
          };
        }
        if (!routeIds.includes(key)) routeIds.push(key);
      });
      if (routeIds.length > 0) ctbByRoute[route] = routeIds;
      ctbOk++;
    } catch {
      ctbErr++;
    }
  });

  // Sort keys deterministically so unchanged runs produce identical JSON
  const sortedNotices = {};
  for (const k of Object.keys(notices).sort()) sortedNotices[k] = notices[k];
  const sortedCtbByRoute = {};
  for (const k of Object.keys(ctbByRoute).sort()) sortedCtbByRoute[k] = ctbByRoute[k];

  // Fetch NLB official news (TC + EN) with full TLS validation via NODE_EXTRA_CA_CERTS
  let nlbNotices = [];
  let nlbOk = false;
  try {
    const [tcHtml, enHtml] = await Promise.all([
      fetchText(NLB_NEWS_TC_URL, 20000),
      fetchText(NLB_NEWS_EN_URL, 20000),
    ]);
    const tcCards = extractNlbCards(tcHtml);
    const enById = new Map(extractNlbCards(enHtml).map((c) => [c.id, c]));
    const primary = tcCards.length > 0 ? tcCards : [...enById.values()];
    nlbNotices = primary.map((card) => {
      const en = enById.get(card.id);
      const titleTc = tcCards.length > 0 ? card.title : en?.title || '';
      const titleEn = en?.title || card.title;
      return {
        id: `nlb_news_${card.id}`,
        titleTc: titleTc || titleEn,
        titleEn: titleEn || titleTc,
        contentTc: card.excerpt || titleTc,
        contentEn: en?.excerpt || card.excerpt || titleEn,
        dateText: card.date || en?.date || '',
        detailUrl: `https://www.nlb.com.hk/tc/news/${card.id}`,
      };
    });
    nlbOk = nlbNotices.length > 0;
  } catch (err) {
    console.warn('NLB news fetch failed:', err.cause?.code || err.message);
  }

  // Keep previous snapshot if both operators failed catastrophically
  let prev = null;
  if (fs.existsSync(OUT_FILE)) {
    try {
      prev = JSON.parse(fs.readFileSync(OUT_FILE, 'utf8'));
    } catch {}
  }

  const finalPayloadBody = {
    notices: ctbOk > 0 ? sortedNotices : prev?.notices || {},
    ctbByRoute: ctbOk > 0 ? sortedCtbByRoute : prev?.ctbByRoute || {},
    nlbNotices: nlbOk ? nlbNotices : prev?.nlbNotices || [],
  };

  const prevBody = prev
    ? { notices: prev.notices || {}, ctbByRoute: prev.ctbByRoute || {}, nlbNotices: prev.nlbNotices || [] }
    : null;

  const changed = FORCE || !prevBody || JSON.stringify(finalPayloadBody) !== JSON.stringify(prevBody);

  if (changed) {
    fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
    const out = {
      updatedAt: new Date().toISOString(),
      ...finalPayloadBody,
    };
    fs.writeFileSync(OUT_FILE, JSON.stringify(out), 'utf8');
    console.log(
      `Wrote ${OUT_FILE} in ${Date.now() - t0}ms | CTB ok=${ctbOk} err=${ctbErr} routesWithNotice=${Object.keys(finalPayloadBody.ctbByRoute).length} uniqueNotices=${Object.keys(finalPayloadBody.notices).length} | NLB=${finalPayloadBody.nlbNotices.length}`
    );
  } else {
    console.log(
      `No content changes in ${Date.now() - t0}ms | CTB ok=${ctbOk} err=${ctbErr} | NLB=${finalPayloadBody.nlbNotices.length}`
    );
  }
}

main().catch((err) => {
  console.error('sync-operator-notices failed:', err);
  process.exit(1);
});
