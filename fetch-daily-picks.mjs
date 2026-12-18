#!/usr/bin/env node
/**
 * 카트픽 — '오늘의 특가 TOP 10' 일일 수집 스크립트
 *
 * 인기 생필품 15종의 **실제 가격**을 에누리(mobile.enuri.com) 가격비교에서 하루 1회 수집해
 * `data/daily-picks.json` 으로 저장한다. GitHub Actions(`.github/workflows/daily-picks.yml`)가
 * 매일 06:00(KST)에 실행하고, 앱은 이 JSON 을 GitHub Raw(또는 Pages)에서 받아 화면에 보여 준다.
 *
 * 수집 항목 하나는 이렇게 만든다.
 *  - 품목: 미리 고른 실제 판매량 상위 인기 생필품(삼다수·크리넥스·햇반·신라면/진라면·서울우유·코카콜라/펩시제로·
 *          종가김치·동원참치·맥심 모카골드·비트세제·다우니·스팸·2080치약 …) — 에누리 상품코드(sku)로 고정.
 *  - 마트 기준가: 에누리 판매처 목록 중 **대형마트몰**(이마트몰·SSG.COM·롯데마트몰·홈플러스몰·농협하나로마트)의
 *          배송비 포함 최저 총액. 출처를 `martSource`("이마트몰 기준")로 함께 남긴다.
 *  - 온라인 최저가: 쿠팡 파트너스 키가 있으면 **쿠팡 API 를 1순위**, 없으면 에누리 판매처 중
 *          쿠팡 → 6대 마켓(G마켓·옥션·11번가·롯데ON·SSG·신세계몰) → 그 밖의 판매처 순으로
 *          배송비 포함 최저 총액을 고른다. 출처를 `onlineSource`("에누리 최저가" / "쿠팡 파트너스")로 남긴다.
 *
 * 쿠팡 검색 페이지는 봇 요청을 403 으로 막고(m.coupang.com 도 403, 2026-12-18 실측) 에누리 판매처 목록에도
 * 쿠팡이 없으므로, 파트너스 키 없이 쿠팡 가격을 직접 읽을 공개 경로는 없다. 그래서 키가 있을 때만 쿠팡 가격을
 * 쓰고, 없을 때는 에누리에서 확인한 실제 최저가를 쓴다. (가격을 지어내지 않는다.)
 *
 * 실행:
 *   node server/fetch-daily-picks.mjs                # → ./data/daily-picks.json
 *   node server/fetch-daily-picks.mjs --out=/tmp/x.json
 *   COUPANG_ACCESS_KEY=… COUPANG_SECRET_KEY=… node server/fetch-daily-picks.mjs
 *
 * 의존성 없음(Node 18+ 전역 fetch). 사이트가 개편되어 품목을 못 읽으면 그 품목은 `skipped` 에 이유와 함께 남기고
 * 계속 진행한다. 단, 성공 품목이 3개 미만이면 기존 파일을 덮어쓰지 않고 종료 코드 1 로 끝난다.
 */
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { createHmac } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

const UA =
  'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36 CartPick/1.2.3';
const ENURI_HOST = 'https://m.enuri.com';
const ENURI_CATALOG = 'https://mobile.enuri.com/catalog';
const REQUEST_TIMEOUT_MS = 20_000;
const REQUEST_GAP_MS = Number(process.env.PICKS_REQUEST_GAP_MS ?? 450);
const MIN_OK_ITEMS = 3;

/**
 * 인기 베스트셀러 생필품 15종.
 * - `sku`: 에누리 상품코드(모바일 카탈로그 /catalog/{sku}). 상품이 내려가면 `keyword` 검색으로 다시 찾는다.
 * - `size`: 앱(PackSize)이 읽는 용량 표기. 마트·온라인 같은 상품이므로 양쪽에 같은 값을 쓴다.
 * - `mustContain`: 검색 폴백 때 엉뚱한 상품을 거르기 위한 단어.
 * - `label`: 화면에 한 줄로 보여 줄 짧은 이름.
 */
export const CANDIDATES = [
  {
    id: 'water', category: '생수', sku: '70000086',
    keyword: '삼다수 2L 12입', label: '삼다수 그린 2L×12', size: '2L×12',
    mustContain: ['삼다수', '2L', '12'],
  },
  {
    id: 'tissue', category: '화장지', sku: '57524917',
    keyword: '크리넥스 울트라클린 30롤', label: '크리넥스 울트라클린 30롤', size: '30개',
    mustContain: ['크리넥스', '30'],
  },
  {
    id: 'rice', category: '즉석식품', sku: '696530',
    keyword: '햇반 백미 210g 24개', label: 'CJ 햇반 백미 210g×24', size: '210g×24',
    mustContain: ['햇반', '210g', '24'],
  },
  {
    id: 'ramen_shin', category: '라면', sku: '686911',
    keyword: '신라면 120g 20개', label: '농심 신라면 120g×20', size: '120g×20',
    mustContain: ['신라면', '20'],
  },
  {
    id: 'ramen_jin', category: '라면', sku: '1220590',
    keyword: '진라면 매운맛 120g 20개', label: '진라면 매운맛 120g×20', size: '120g×20',
    mustContain: ['진라면', '매운맛', '20'],
  },
  {
    id: 'milk', category: '우유', sku: '135374479',
    keyword: '서울우유 나100% 1L 4개', label: '서울우유 나100% 1L×4', size: '1L×4',
    mustContain: ['서울우유', '100%', '4'],
  },
  {
    id: 'cola', category: '음료', sku: '127472193',
    keyword: '코카콜라 1.25L 6개', label: '코카콜라 1.25L×6', size: '1.25L×6',
    mustContain: ['코카콜라', '1.25L', '6'],
  },
  {
    id: 'pepsi', category: '음료', sku: '115942581',
    keyword: '펩시 제로슈거 라임 1.25L 6개', label: '펩시 제로슈거 1.25L×6', size: '1.25L×6',
    mustContain: ['펩시', '제로', '1.25L', '6'],
  },
  {
    id: 'kimchi', category: '김치', sku: '820272',
    keyword: '종가 포기김치 3kg', label: '종가 포기김치 3kg', size: '3kg',
    mustContain: ['종가', '포기김치', '3kg'],
  },
  {
    id: 'tuna', category: '통조림', sku: '662483',
    keyword: '동원 라이트 스탠다드 참치 150g 12개', label: '동원 라이트참치 150g×12', size: '150g×12',
    mustContain: ['동원', '참치', '150g', '12'],
  },
  {
    id: 'coffee', category: '커피', sku: '665261',
    keyword: '맥심 모카골드 마일드 100T', label: '맥심 모카골드 마일드 100T', size: '100개',
    mustContain: ['맥심', '모카골드', '100'],
  },
  {
    id: 'detergent', category: '세제', sku: '143156859',
    keyword: '비트 콜드워시 2.7L', label: '비트 콜드워시 세제 2.7L', size: '2.7L',
    mustContain: ['비트', '2.7L'],
  },
  {
    id: 'softener', category: '섬유유연제', sku: '13345080',
    keyword: '다우니 호텔컬렉션 미스티크 1L 4개', label: '다우니 호텔컬렉션 1L×4', size: '1L×4',
    mustContain: ['다우니', '1L', '4'],
  },
  {
    id: 'spam', category: '캔햄', sku: '1566881',
    keyword: '스팸 클래식 200g 10개', label: 'CJ 스팸 클래식 200g×10', size: '200g×10',
    mustContain: ['스팸', '200g', '10'],
  },
  {
    id: 'toothpaste', category: '생활용품', sku: '27609490',
    keyword: '2080 퓨어 마운틴 핑크솔트 치약 120g 3개', label: '2080 퓨어마운틴 치약 3개', size: '120g×3',
    mustContain: ['2080', '120g', '3'],
  },
];

/** 대형마트몰 — '마트 기준가' 로 삼는 판매처. */
const MART_SHOPS = /^(이마트몰|SSG\.COM|롯데마트몰|홈플러스몰?|농협하나로마트|하나로마트)$/i;
const MART_PRIORITY = ['이마트몰', 'SSG.COM', '롯데마트몰', '홈플러스몰', '홈플러스', '농협하나로마트', '하나로마트'];
const martPriority = (name) => {
  const i = MART_PRIORITY.findIndex((m) => m.toLowerCase() === name.toLowerCase());
  return i < 0 ? 99 : i;
};

/** 6대 마켓 — 온라인 최저가를 고를 때 우선 보는 대형 온라인몰. */
const MAJOR_ONLINE = /^(쿠팡|Coupang|G마켓|옥션|11번가|롯데ON|SSG\.COM|신세계몰|GS SHOP|현대Hmall|하프클럽|위메프|티몬|배민상회|올웨이즈|네이버|네이버쇼핑)$/i;

// ---------------------------------------------------------------------------
// 유틸
// ---------------------------------------------------------------------------

const text = (v) => (v === null || v === undefined ? '' : String(v).trim());

function wonFromText(v) {
  const digits = text(v).replace(/,/g, '').match(/\d+/);
  return digits ? Number(digits[0]) : 0;
}

/** "무료배송" → 0, "4,900원" → 4900, "3만원 이상 무료" → 0 */
export function parseShippingWon(raw) {
  const t = text(raw);
  if (!t) return 0;
  if (/무료/.test(t)) return 0;
  const m = t.replace(/,/g, '').match(/(\d[\d]*)\s*원/);
  return m ? Number(m[1]) : 0;
}

function formatKst(date) {
  const k = new Date(date.getTime() + 9 * 60 * 60 * 1000);
  return k.toISOString().replace('Z', '+09:00');
}

function decodeEntities(raw) {
  return text(raw)
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
}

function compact(name) {
  return text(name).toLowerCase().replace(/[\s[\](){}.,·/|+*&_\-–—"'`:]/g, '');
}

/** 두 글자 묶음(bigram)이 얼마나 겹치는지(0~1) — 앱의 OnlinePrice.similarity 와 같은 방식. */
export function similarity(a, b) {
  const q = compact(a);
  const n = compact(b);
  if (q.length < 2 || n.length < 2) return 0;
  const qg = new Set();
  for (let i = 0; i < q.length - 1; i++) qg.add(q.slice(i, i + 2));
  if (qg.size === 0) return 0;
  const ng = new Set();
  for (let i = 0; i < n.length - 1; i++) ng.add(n.slice(i, i + 2));
  let hit = 0;
  for (const g of qg) if (ng.has(g)) hit++;
  return hit / qg.size;
}

/** 검색 결과가 그 품목인지 확인한다 — 꼭 있어야 하는 단어가 모두 들어 있는지. */
export function matchesCandidate(name, candidate) {
  const flat = compact(name);
  return (candidate.mustContain || []).every((token) => flat.includes(compact(token)));
}

const MIXED_WORDS = ['모듬', '모음', '골라담기', '혼합', '랜덤'];
const N_KINDS = /\d\s*종/;
const SIZE_TOKEN = /\d+(?:[.,]\d+)?\s*(?:kg|g|ml|㎖|L|개|입|매|구|팩|봉|곽)/i;

/**
 * 여러 품목을 `+`로 묶은 혼합·모듬·골라담기 세트인지 — 앱(OnlinePrice.isMixedSet)과 같은 잣대.
 * 예: `농심 신라면컵6개 + 튀김우동컵6개 + 새우탕컵6개 + 오징어짬뽕컵6개`
 */
export function isMixedSet(name) {
  const n = text(name);
  if (!n) return false;
  if (MIXED_WORDS.some((w) => n.includes(w))) return true;
  if (N_KINDS.test(n)) return true;
  if (!n.includes('+')) return false;
  const parts = n.split('+').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return false;
  // `+`로 이어진 조각 중 용량·수량 표기가 붙은 조각이 둘 이상이면 서로 다른 품목을 묶은 세트다.
  const withSize = parts.filter((p) => SIZE_TOKEN.test(p)).length;
  return withSize >= 2;
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

async function fetchText(url, tries = 2) {
  let lastError;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          'User-Agent': UA,
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'ko-KR,ko;q=0.9',
        },
      });
      const body = await res.text();
      if (res.status >= 500 && attempt < tries) {
        await sleep(1200);
        continue;
      }
      return { status: res.status, url: res.url, body };
    } catch (error) {
      lastError = error;
      if (attempt < tries) await sleep(1200);
    }
  }
  throw lastError ?? new Error('request failed');
}

// ---------------------------------------------------------------------------
// 에누리 파싱
// ---------------------------------------------------------------------------

/** 검색 HTML 의 JSON-LD(schema.org ItemList) → 상품 후보. */
export function parseSearch(html) {
  const out = [];
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html || ''))) {
    let json;
    try { json = JSON.parse(m[1].trim()); } catch { continue; }
    const list = json?.itemListElement;
    if (!Array.isArray(list)) continue;
    for (const el of list) {
      const item = el?.item ?? el;
      const name = text(item?.name);
      const offers = item?.offers;
      if (!name || !offers) continue;
      const lowPrice = Number(offers.lowPrice ?? offers.price ?? 0);
      if (!(lowPrice > 0)) continue;
      out.push({
        name: decodeEntities(name),
        lowPrice,
        sku: text(item.sku),
        url: text(item.url),
        rating: item.aggregateRating?.ratingValue ?? null,
        reviews: Number(item.aggregateRating?.reviewCount ?? 0) || 0,
      });
    }
  }
  return out;
}

/**
 * 카탈로그 HTML(Next.js flight 응답)에 이스케이프된 `"priceList":[…]` 를 꺼내 판매처 목록으로 만든다.
 * 화면 스타일 클래스는 바뀌어도 이 JSON 구조는 상품 데이터라 잘 견딘다.
 */
export function parseCatalogSellers(html) {
  if (!html) return [];
  const plain = html.replace(/\\\\/g, '\\').replace(/\\"/g, '"').replace(/\\u0026/g, '&');
  const sellers = [];
  const marker = '"priceList":[';
  let from = 0;
  for (;;) {
    const idx = plain.indexOf(marker, from);
    if (idx < 0) break;
    const start = plain.indexOf('[', idx);
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let i = start; i < plain.length; i++) {
      const c = plain[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === '[') depth++;
      else if (c === ']') { depth--; if (depth === 0) { end = i + 1; break; } }
    }
    if (end < 0) break;
    from = end;
    let list;
    try { list = JSON.parse(plain.slice(start, end)); } catch { continue; }
    if (!Array.isArray(list)) continue;
    for (const s of list) {
      const shopName = text(s?.shopName);
      const price = Number(s?.price ?? 0);
      if (!shopName || !(price > 0)) continue;
      const deliveryText = text(s?.deliveryText);
      sellers.push({
        shopName,
        price,
        deliveryText,
        shippingWon: parseShippingWon(deliveryText),
        bridgePageLink: text(s?.bridgePageLink),
        type: text(s?.type),
        goodsCode: text(s?.goodsCode),
      });
    }
  }
  // 같은 판매처·가격·배송비 중복 제거
  const seen = new Set();
  return sellers.filter((s) => {
    const key = `${s.shopName}|${s.price}|${s.shippingWon}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ---------------------------------------------------------------------------
// 가격 고르기
// ---------------------------------------------------------------------------

const totalOf = (s) => s.price + (s.shippingWon || 0);

function cheapest(list) {
  return [...list].sort((a, b) => totalOf(a) - totalOf(b) || a.price - b.price)[0] ?? null;
}

/** 대형마트몰 후보 — 배송비 포함 최저 총액. 동률이면 이마트몰 → SSG.COM 순. */
export function pickMart(sellers) {
  const list = sellers.filter((s) => MART_SHOPS.test(s.shopName));
  list.sort((a, b) => totalOf(a) - totalOf(b) || a.price - b.price || martPriority(a.shopName) - martPriority(b.shopName));
  return list[0] ?? null;
}

/**
 * 온라인 최저가 — 마트몰을 뺀 판매처 중
 * ① 쿠팡 ② 6대 마켓 ③ 그 밖의 판매처 순으로, 각 묶음 안에서 배송비 포함 최저 총액.
 */
export function pickOnline(sellers) {
  const nonMart = sellers.filter((s) => !MART_SHOPS.test(s.shopName));
  const coupang = nonMart.filter((s) => /^(쿠팡|coupang)$/i.test(s.shopName));
  if (coupang.length) return cheapest(coupang);
  const major = nonMart.filter((s) => MAJOR_ONLINE.test(s.shopName));
  if (major.length) return cheapest(major);
  return cheapest(nonMart);
}

// ---------------------------------------------------------------------------
// 쿠팡 파트너스 (키가 있을 때만) — 앱의 CoupangPartners.kt 와 같은 HMAC 서명
// ---------------------------------------------------------------------------

const COUPANG_HOST = 'https://api-gateway.coupang.com';
const COUPANG_SEARCH_PATH = '/v2/providers/affiliate_open_api/apis/openapi/v1/products/search';

function rfc3986(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

export function coupangAuthorization({ accessKey, secretKey }, keyword, limit = 10, subId = '', now = new Date()) {
  const params = { keyword, limit: String(limit) };
  if (subId) params.subId = subId;
  const query = Object.keys(params).sort().map((k) => `${rfc3986(k)}=${rfc3986(params[k])}`).join('&');
  const p2 = (n) => String(n).padStart(2, '0');
  const datetime = `${p2(now.getUTCFullYear() % 100)}${p2(now.getUTCMonth() + 1)}${p2(now.getUTCDate())}T${p2(now.getUTCHours())}${p2(now.getUTCMinutes())}${p2(now.getUTCSeconds())}Z`;
  const message = datetime + 'GET' + COUPANG_SEARCH_PATH + query;
  const signature = createHmac('sha256', secretKey).update(message).digest('hex');
  return {
    url: `${COUPANG_HOST}${COUPANG_SEARCH_PATH}?${query}`,
    headers: {
      Authorization: `CEA algorithm=HmacSHA256, access-key=${accessKey}, signed-date=${datetime}, signature=${signature}`,
      'Content-Type': 'application/json;charset=UTF-8',
    },
  };
}

async function searchCoupang(candidate, config) {
  if (!config?.accessKey || !config?.secretKey) return null;
  try {
    const { url, headers } = coupangAuthorization(config, candidate.keyword, 10, config.subId || '');
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!res.ok) return null;
    const body = await res.json();
    const data = body?.data;
    const list = Array.isArray(data) ? data : (data?.productData ?? []);
    const matched = list
      .map((p) => ({
        name: text(p.productName),
        price: Number(p.productPrice ?? 0),
        url: text(p.productUrl),
        isRocket: Boolean(p.isRocket),
      }))
      .filter((p) => p.price > 0 && matchesCandidate(p.name, candidate) && !isMixedSet(p.name))
      .sort((a, b) => a.price - b.price);
    const best = matched[0];
    if (!best) return null;
    return {
      shopName: best.isRocket ? '쿠팡 로켓배송' : '쿠팡',
      price: best.price,
      deliveryText: best.isRocket ? '무료배송' : '배송비 별도',
      shippingWon: 0,
      bridgePageLink: best.url,
      source: '쿠팡 파트너스',
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 품목 하나 수집
// ---------------------------------------------------------------------------

async function fetchCatalog(sku) {
  const res = await fetchText(`${ENURI_CATALOG}/${encodeURIComponent(sku)}`);
  if (res.status < 200 || res.status >= 300) return { ok: false, reason: `카탈로그 HTTP ${res.status}` };
  const sellers = parseCatalogSellers(res.body);
  if (!sellers.length) return { ok: false, reason: '판매처 목록을 찾지 못함' };
  const title = decodeEntities(/<title>([^<]+)<\/title>/i.exec(res.body)?.[1]).replace(/\s*[-|]\s*에누리.*$/, '').trim();
  return { ok: true, sellers, url: `${ENURI_CATALOG}/${sku}`, name: title }; 
}

/** SKU 카탈로그가 비었거나 마트몰이 없으면 에누리 검색으로 같은 상품을 다시 찾는다. */
async function findCatalogBySearch(candidate) {
  const res = await fetchText(`${ENURI_HOST}/search.jsp?keyword=${encodeURIComponent(candidate.keyword)}`);
  if (res.status < 200 || res.status >= 300) return null;
  const list = parseSearch(res.body)
    .filter((it) => it.sku && matchesCandidate(it.name, candidate) && !isMixedSet(it.name))
    .sort((a, b) => similarity(candidate.keyword, b.name) - similarity(candidate.keyword, a.name))
    .slice(0, 3);
  for (const found of list) {
    await sleep(REQUEST_GAP_MS);
    const cat = await fetchCatalog(found.sku);
    if (cat.ok && pickMart(cat.sellers) && pickOnline(cat.sellers)) {
      return { ...cat, sku: found.sku, productName: found.name };
    }
  }
  return null;
}

export async function collectItem(candidate, { coupangConfig = null, now = new Date() } = {}) {
  // 1) 고정 SKU 카탈로그
  let cat = null;
  try {
    cat = await fetchCatalog(candidate.sku);
  } catch (error) {
    cat = { ok: false, reason: `연결 실패: ${error.message}` };
  }
  let sku = candidate.sku;
  let productName = '';
  if (cat.ok) {
    productName = text(cat.name);
  } else {
    cat = null;
  }

  let mart = cat ? pickMart(cat.sellers) : null;
  let online = cat ? pickOnline(cat.sellers) : null;

  // 2) 카탈로그 실패 또는 마트몰/온라인 판매처가 없으면 검색 폴백
  if (!mart || !online) {
    await sleep(REQUEST_GAP_MS);
    try {
      const fallback = await findCatalogBySearch(candidate);
      if (fallback) {
        cat = fallback;
        sku = fallback.sku;
        productName = fallback.productName;
        mart = pickMart(cat.sellers);
        online = pickOnline(cat.sellers);
      }
    } catch { /* 아래에서 사유를 남긴다 */ }
  }

  if (!cat) return { ok: false, id: candidate.id, reason: '에누리에서 상품을 찾지 못함' };
  if (!mart) return { ok: false, id: candidate.id, reason: '대형마트몰(이마트몰·SSG·롯데마트몰 등) 판매가 없음' };
  if (!online) return { ok: false, id: candidate.id, reason: '온라인 판매처 가격 없음' };

  // 3) 쿠팡 파트너스 키가 있으면 쿠팡 가격을 1순위로
  const coupang = await searchCoupang(candidate, coupangConfig);
  let onlineSource = '에누리 최저가';
  let onlineStore = online.shopName;
  let onlinePriceWon = online.price;
  let onlineShippingWon = online.shippingWon;
  let onlineShippingText = online.deliveryText;
  let onlineUrl = online.bridgePageLink || cat.url;
  let coupangChecked = false;

  if (coupang) {
    coupangChecked = true;
    const enuriBestTotal = totalOf(online);
    // 쿠팡 가격이 에누리 최저가보다 비싸지 않을 때만 쿠팡을 대표 최저가로 쓴다.
    if (coupang.price <= enuriBestTotal) {
      onlineSource = coupang.source;
      onlineStore = coupang.shopName;
      onlinePriceWon = coupang.price;
      onlineShippingWon = coupang.shippingWon;
      onlineShippingText = coupang.deliveryText;
      onlineUrl = coupang.bridgePageLink;
    }
  }

  const martTotal = totalOf(mart);
  const onlineTotal = onlinePriceWon + onlineShippingWon;
  const savedWon = martTotal - onlineTotal;
  const checkedAt = formatKst(now);

  return {
    ok: true,
    item: {
      id: candidate.id,
      category: candidate.category,
      label: candidate.label,
      name: productName || candidate.label,
      keyword: candidate.keyword,
      size: candidate.size,
      sku: String(sku),
      sourceUrl: cat.url,
      martStore: mart.shopName,
      martSource: `${mart.shopName} 기준`,
      martPriceWon: mart.price,
      martShippingWon: mart.shippingWon,
      martShippingText: mart.deliveryText || '무료배송',
      martTotalWon: martTotal,
      onlineStore,
      onlineSource,
      onlinePriceWon,
      onlineShippingWon,
      onlineShippingText,
      onlineTotalWon: onlineTotal,
      onlineUrl,
      savedWon,
      savedRate: martTotal > 0 ? Math.round((savedWon / martTotal) * 1000) / 10 : 0,
      coupangChecked,
      checkedAt,
    },
  };
}

// ---------------------------------------------------------------------------
// 전체 실행
// ---------------------------------------------------------------------------

export async function buildDailyPicks({ candidates = CANDIDATES, coupangConfig = null, now = new Date(), log = console.log } = {}) {
  const items = [];
  const skipped = [];
  for (const candidate of candidates) {
    try {
      const result = await collectItem(candidate, { coupangConfig, now });
      if (result.ok) {
        items.push(result.item);
        log(`  ✓ ${candidate.id.padEnd(11)} ${result.item.martStore} ${result.item.martTotalWon.toLocaleString()}원 ↔ ${result.item.onlineStore} ${result.item.onlineTotalWon.toLocaleString()}원 (${result.item.savedWon >= 0 ? '절약 ' + result.item.savedWon.toLocaleString() : '마트가 ' + (-result.item.savedWon).toLocaleString() + '원 쌈'})`);
      } else {
        skipped.push({ id: result.id, reason: result.reason });
        log(`  ✗ ${candidate.id.padEnd(11)} ${result.reason}`);
      }
    } catch (error) {
      skipped.push({ id: candidate.id, reason: error.message });
      log(`  ✗ ${candidate.id.padEnd(11)} 오류: ${error.message}`);
    }
    await sleep(REQUEST_GAP_MS);
  }

  // 오늘의 특가 순위 — 온라인 최저가가 마트 기준가보다 많이 싼 순(절약액 내림차순).
  items.sort((a, b) => b.savedWon - a.savedWon || a.id.localeCompare(b.id));
  items.forEach((item, i) => { item.rank = i + 1; });

  const payload = {
    schema: 1,
    app: 'com.hanjae.cartpick',
    title: '오늘의 특가 TOP 10',
    updatedAt: formatKst(now),
    source: '에누리 가격비교(m.enuri.com) 대형마트몰·온라인 판매가',
    note: '가격은 수집 시점의 배송비 포함 총액입니다. 실제 판매가는 판매처에서 확인하세요.',
    count: items.length,
    items,
    skipped,
  };
  return payload;
}

function parseArgs(argv) {
  const args = {};
  for (const a of argv.slice(2)) {
    if (a === '--no-coupang') args.noCoupang = true;
    else if (a.startsWith('--out=')) args.out = a.slice(6);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv);
  const outPath = path.resolve(process.cwd(), args.out ?? 'data/daily-picks.json');
  const coupangConfig = args.noCoupang ? null : {
    accessKey: process.env.COUPANG_ACCESS_KEY ?? '',
    secretKey: process.env.COUPANG_SECRET_KEY ?? '',
    subId: process.env.COUPANG_SUB_ID ?? '',
  };
  console.log(`카트픽 오늘의 특가 수집 — 품목 ${CANDIDATES.length}종, 출처 에누리 가격비교` +
    (coupangConfig.accessKey && coupangConfig.secretKey ? ' + 쿠팡 파트너스' : ' (쿠팡 파트너스 키 없음 → 에누리 최저가 사용)'));

  const payload = await buildDailyPicks({ coupangConfig });
  console.log(`\n성공 ${payload.items.length}종 · 건너뜀 ${payload.skipped.length}종`);

  if (payload.items.length < MIN_OK_ITEMS) {
    console.error(`성공 품목이 ${MIN_OK_ITEMS}개 미만이라 기존 파일을 덮어쓰지 않습니다.`);
    process.exitCode = 1;
    return;
  }

  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log(`저장: ${outPath} (${payload.items.length}종, updatedAt ${payload.updatedAt})`);

  // 다시 읽어 형식을 검증한다.
  const check = JSON.parse(await readFile(outPath, 'utf8'));
  if (!check.updatedAt || !Array.isArray(check.items) || check.items.length < MIN_OK_ITEMS) {
    console.error('저장된 JSON 검증 실패');
    process.exitCode = 1;
  }
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().catch((error) => {
    console.error('수집 실패:', error);
    process.exitCode = 1;
  });
}
