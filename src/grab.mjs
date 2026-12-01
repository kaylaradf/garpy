// GrabFood Share-My-Ride API client & parser.
// Based on verified field observations (GRABFOOD_TRACKING_API.md & FIELD_OBSERVATIONS.md):
//   1. Short link https://app.grab.com/s/<code> -> 302 Location with shareOrderLink=<token>
//   2. Direct link https://sharelocation.grab.com/o/<token>
//   3. Poll GET https://api.grab.com/api/v1/safety/sharemyride/<token>/bookingdetails?fullData=true
//   4. Polyline encodedSteps uses 1e6 precision (NOT standard Google 1e5).
//   5. sessionStatus stays ACTIVE after completion -> use combined terminal signal.
//   6. driver.location resets to (0,0) on COMPLETED -> discard (0,0).
import crypto from 'node:crypto';

export const API_BASE = 'https://api.grab.com';
export const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

const SHORT_RE = /^\/s\/([A-Za-z0-9_-]+)\/?$/;
const SHARE_PATH_RE = /^\/o\/([A-Za-z0-9]+)\/?$/;
const URL_IN_TEXT_RE = /https?:\/\/[^\s<>()]+/gi;
const TERMINAL_SUBSTRINGS = ['COMPLETE', 'CANCEL', 'DELIVER', 'EXPIRED', 'TERMINAT'];

// Cache short_code -> { shareId, merchantHint } so expired short-links remain resolvable in memory.
const shortCodeCache = new Map();

/**
 * Validate whether a URL is an allowed Grab share link (SSRF-safe).
 */
export function isValidGrabUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password || u.port || u.hash) return false;
    if (/^https:\/\/[^/]+:\d+/i.test(raw)) return false;
    if (u.hostname === 'app.grab.com') {
      if (SHORT_RE.test(u.pathname)) return true;
      if (u.pathname === '/open' && u.searchParams.get('shareOrderLink')) return true;
      return false;
    }
    if (u.hostname === 'sharelocation.grab.com') {
      return SHARE_PATH_RE.test(u.pathname);
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Extract one or more valid Grab URLs from raw pasted text (e.g. "Track my order from X. https://app.grab.com/s/...").
 */
export function extractGrabUrls(text) {
  if (!text || typeof text !== 'string') return [];
  const matches = text.match(URL_IN_TEXT_RE) || [];
  const seen = new Set();
  const out = [];
  for (const raw of matches) {
    const cleaned = raw.replace(/[).,!'"\]}>]+$/g, '');
    if (isValidGrabUrl(cleaned) && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
}

/**
 * Extract share token and optional merchant hint from a URL, redirect Location, or HTML snippet.
 */
export function extractTokenFromText(text) {
  if (!text) return { shareId: null, merchantHint: null };
  let shareId = null;
  let merchantHint = null;

  const pathMatch = text.match(/sharelocation\.grab\.com\/o\/([A-Za-z0-9]{10,})/i);
  if (pathMatch) shareId = pathMatch[1];

  const paramMatch = text.match(/[?&]shareOrderLink=([A-Za-z0-9]{10,})/i);
  if (!shareId && paramMatch) shareId = paramMatch[1];

  // Try parsing merchant hint from 302 og_description query param
  try {
    const u = new URL(text);
    const og = u.searchParams.get('og_description') || '';
    const m = og.match(/from\s+(.+?)(?:\s+on\s+Grab|\.|$)/i);
    if (m && m[1]) merchantHint = m[1].trim();
  } catch {
    // not a full URL
  }

  return { shareId, merchantHint };
}

/**
 * Resolve a Grab share link (short link or direct sharelocation link) to { shareId, orderId, shortCode, merchantHint }.
 */
export async function resolveShareLink(rawUrl, fetchImpl = fetch) {
  const url = rawUrl.trim();
  if (!isValidGrabUrl(url)) {
    throw new Error('Link bukan share link Grab yang valid (app.grab.com/s/... atau sharelocation.grab.com/o/...)');
  }

  const parsed = new URL(url);

  // Case 1: Already a direct sharelocation.grab.com/o/<token> or /open?shareOrderLink=<token>
  const direct = extractTokenFromText(url);
  if (direct.shareId) {
    return {
      shareId: direct.shareId,
      orderId: deriveOrderId(direct.shareId),
      shortCode: parsed.searchParams.get('short_link_code') || null,
      merchantHint: direct.merchantHint,
    };
  }

  // Case 2: Short link https://app.grab.com/s/<code>
  const shortMatch = parsed.pathname.match(SHORT_RE);
  if (!shortMatch) {
    throw new Error('Format link Grab tidak dikenali');
  }
  const shortCode = shortMatch[1];

  const cached = shortCodeCache.get(shortCode);
  if (cached) {
    return {
      shareId: cached.shareId,
      orderId: deriveOrderId(cached.shareId),
      shortCode,
      merchantHint: cached.merchantHint,
    };
  }

  const shortUrl = `https://app.grab.com/s/${shortCode}`;
  const reqHeaders = { 'User-Agent': MOBILE_UA, Accept: 'text/html,application/xhtml+xml,*/*' };

  const tryExtract = async (method, redirect) => {
    try {
      const res = await fetchImpl(shortUrl, {
        method,
        redirect,
        headers: reqHeaders,
        signal: AbortSignal.timeout(12000),
      });
      const loc = res.headers.get('location') || '';
      const fromLoc = extractTokenFromText(loc);
      if (fromLoc.shareId) return fromLoc;

      const fromFinalUrl = extractTokenFromText(res.url || '');
      if (fromFinalUrl.shareId) return fromFinalUrl;

      if (method === 'GET' && redirect === 'follow') {
        const body = (await res.text()).slice(0, 8000);
        const fromBody = extractTokenFromText(body);
        if (fromBody.shareId) return fromBody;
      }
      return null;
    } catch {
      return null;
    }
  };

  // 3-tier fallback matching verified field behavior:
  // 1) GET manual redirect (fastest, reads 302 Location + og_description)
  // 2) GET follow redirect (reads final URL or SPA HTML)
  // 3) HEAD manual redirect
  let resolved = await tryExtract('GET', 'manual');
  if (!resolved) resolved = await tryExtract('GET', 'follow');
  if (!resolved) resolved = await tryExtract('HEAD', 'manual');

  if (!resolved?.shareId) {
    throw new Error(
      'Gagal resolve short link Grab (kemungkinan order sudah selesai/expired). ' +
        'Jika order masih aktif, buka link di browser lalu tempel URL sharelocation.grab.com/o/...'
    );
  }

  shortCodeCache.set(shortCode, resolved);
  return {
    shareId: resolved.shareId,
    orderId: deriveOrderId(resolved.shareId),
    shortCode,
    merchantHint: resolved.merchantHint,
  };
}

/**
 * Decode Grab encoded polyline (separate latitude & longitude strings, precision 1e6).
 * Verified: point[0] == driver.location, point[-1] == dropOff coordinates.
 */
export function decodeGrabPolyline(latStr, lngStr) {
  if (!latStr || !lngStr || typeof latStr !== 'string' || typeof lngStr !== 'string') {
    return null;
  }

  const decodeChannel = (str) => {
    const out = [];
    let chunk = 0;
    let shift = 0;
    let total = 0;

    for (let i = 0; i < str.length; i++) {
      const b = str.charCodeAt(i) - 63;
      if (b < 0) return null;
      chunk |= (b & 0x1f) << shift;
      shift += 5;
      if (b < 0x20) {
        const delta = chunk & 1 ? ~(chunk >> 1) : chunk >> 1;
        total += delta;
        out.push(total / 1e6);
        chunk = 0;
        shift = 0;
      }
    }
    return out;
  };

  const lats = decodeChannel(latStr);
  const lngs = decodeChannel(lngStr);
  if (!lats || !lngs) return null;

  const n = Math.min(lats.length, lngs.length);
  if (n < 2) return null;

  const points = new Array(n);
  for (let i = 0; i < n; i++) {
    // Sanity bounds check
    if (Math.abs(lats[i]) > 90 || Math.abs(lngs[i]) > 180) return null;
    points[i] = [lats[i], lngs[i]];
  }
  return points;
}

/**
 * Map raw Grab bookingdetails JSON into normalized GARP order fields.
 */
export function mapBookingPayload(data) {
  const booking = data.booking || {};
  const driver = data.driver || {};
  const route = data.route || {};
  const msg = data.messageStatus || {};
  const add = data.additionalOrderDetail || {};

  const bookingState = String(booking.bookingState || '').toUpperCase();
  const sessionStatus = String(data.sessionStatus || '').toUpperCase();
  const bookingCode = booking.bookingCode || null;

  const title = msg.title || '';
  const processMsg = msg.processMsg?.message || '';
  const statusMessage = [title, processMsg].filter(Boolean).join(' — ') || null;
  const combinedText = `${title} ${processMsg}`.toLowerCase();

  // Driver GPS: discard (0, 0) reset after completion
  const rawLat = driver.location?.latitude;
  const rawLng = driver.location?.longitude;
  const hasValidDriverLoc =
    typeof rawLat === 'number' &&
    typeof rawLng === 'number' &&
    Number.isFinite(rawLat) &&
    Number.isFinite(rawLng) &&
    !(rawLat === 0 && rawLng === 0);

  const driverLat = hasValidDriverLoc ? rawLat : null;
  const driverLng = hasValidDriverLoc ? rawLng : null;

  // Pickup (merchant) & DropOff (customer) coordinates
  const pickupLoc = booking.pickup?.location || {};
  const pickupLat = typeof pickupLoc.latitude === 'number' && pickupLoc.latitude !== 0 ? pickupLoc.latitude : null;
  const pickupLng = typeof pickupLoc.longitude === 'number' && pickupLoc.longitude !== 0 ? pickupLoc.longitude : null;

  const dropOff = booking.dropOff || {};
  const dropLoc = dropOff.location || dropOff.latlng || {};
  const destLat = typeof (dropLoc.latitude ?? dropLoc.lat) === 'number' ? (dropLoc.latitude ?? dropLoc.lat) : null;
  const destLng = typeof (dropLoc.longitude ?? dropLoc.lng) === 'number' ? (dropLoc.longitude ?? dropLoc.lng) : null;

  // Reliable combined terminal detection (FIELD_OBSERVATIONS sec.4)
  const completeFlag = Number(add.completeFlag || 0);
  const isCancelled =
    bookingState.includes('CANCEL') ||
    bookingState.includes('EXPIRED') ||
    sessionStatus.includes('TERMINAT') ||
    sessionStatus.includes('CANCEL') ||
    sessionStatus.includes('EXPIRED');

  const isCompleted =
    bookingState === 'COMPLETED' ||
    completeFlag === 1 ||
    combinedText.includes('thanks for ordering') ||
    (!isCancelled && TERMINAL_SUBSTRINGS.some((sub) => bookingState.includes(sub)));

  let status;
  if (isCancelled) {
    status = 'cancelled';
  } else if (isCompleted) {
    status = 'completed';
  } else if (
    bookingState === 'ORDER_EXECUTING' ||
    bookingState === 'ON_THE_WAY' ||
    bookingState.includes('OUT_FOR_DELIVERY')
  ) {
    status = 'ontheway';
  } else if (bookingState.includes('ALLOCATED')) {
    status = 'allocated';
  } else {
    status = 'prepare';
  }

  // ETAs: [driver->merchant, merchant->customer] before pickup; [next_stop] after pickup.
  const etas = Array.isArray(route.ETAs) ? route.ETAs.filter((v) => typeof v === 'number' && Number.isFinite(v)) : [];
  let etaSeconds = null;
  if (status === 'completed' || status === 'cancelled') {
    etaSeconds = 0;
  } else if (etas.length > 1) {
    etaSeconds = Math.max(0, Math.round(etas[1]));
  } else if (etas.length === 1) {
    etaSeconds = Math.max(0, Math.round(etas[0]));
  }

  // Multi-order / double-order detection via driver.plannedSteps (FIELD_OBSERVATIONS sec.9)
  const steps = Array.isArray(driver.plannedSteps) ? driver.plannedSteps : [];
  const allCodes = new Set();
  let otherActiveDropOff = false;
  for (const st of steps) {
    const codes = Array.isArray(st.bookingCodes) ? st.bookingCodes : [];
    for (const c of codes) allCodes.add(c);
    if (st.state === 'ACTIVE' && st.isDropOff && bookingCode && !codes.includes(bookingCode)) {
      otherActiveDropOff = true;
    }
  }
  const multiStop = otherActiveDropOff || allCodes.size > 1 ? 1 : 0;

  // Decode road-snapped Grab polyline (1e6 precision) & traffic segments
  const enc = route.encodedSteps;
  const decodedRoute = enc ? decodeGrabPolyline(enc.latitude, enc.longitude) : null;
  let traffic = null;
  if (decodedRoute && Array.isArray(route.traffic) && route.traffic.length === decodedRoute.length - 1) {
    traffic = route.traffic;
  }

  return {
    booking_code: bookingCode,
    merchant: booking.pickup?.keywords || null,
    status,
    status_message: statusMessage,
    eta_seconds: etaSeconds,
    driver_name: driver.name || null,
    driver_vehicle: driver.vehicleModel || null,
    driver_plate: driver.vehiclePlateNumber || null,
    driver_rating: typeof driver.rating === 'number' ? driver.rating : null,
    driver_photo: driver.profilePic || null,
    driver_lat: driverLat,
    driver_lng: driverLng,
    pickup_lat: pickupLat,
    pickup_lng: pickupLng,
    dest_lat: destLat,
    dest_lng: destLng,
    dest_text: dropOff.keywords || null,
    route: status === 'completed' || status === 'cancelled' ? null : decodedRoute,
    traffic: status === 'completed' || status === 'cancelled' ? null : traffic,
    multi_stop: multiStop,
    complete_time: booking.completeTime || booking.dropOffTime || null,
    dropoff_time: booking.dropOffTime || null,
    driver_arrival_time: booking.driverArrivalTime || null,
  };
}

/**
 * Fetch current booking details from Grab API for a resolved shareId.
 * Returns discriminated result: { kind: 'ok' | 'gone' | 'rate_limit' | 'transient', ... }
 */
export async function fetchBookingDetails(shareId, fetchImpl = fetch) {
  const endpoint = `${API_BASE}/api/v1/safety/sharemyride/${encodeURIComponent(shareId)}/bookingdetails?fullData=true`;

  let res;
  try {
    res = await fetchImpl(endpoint, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Origin: 'https://sharelocation.grab.com',
        Referer: `https://sharelocation.grab.com/o/${encodeURIComponent(shareId)}`,
        'User-Agent': MOBILE_UA,
      },
      signal: AbortSignal.timeout(12000),
    });
  } catch (err) {
    return { kind: 'transient', message: `Jaringan error: ${err.message}` };
  }

  if (res.status === 404) {
    return { kind: 'gone', message: 'Sesi tracking sudah tidak ditemukan (404)' };
  }

  if (res.status === 429) {
    const retryAfter = Number(res.headers.get('retry-after'));
    const retryAfterMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : null;
    return { kind: 'rate_limit', retryAfterMs, message: 'Grab API rate limited (429)' };
  }

  if (res.status >= 500 || !res.ok) {
    return { kind: 'transient', message: `Grab API HTTP ${res.status}` };
  }

  let data;
  try {
    data = await res.json();
  } catch {
    return { kind: 'transient', message: 'Respon Grab bukan JSON valid' };
  }

  if (!data || data.pass === false) {
    return { kind: 'gone', message: 'Sesi tracking berakhir atau token tidak valid' };
  }

  return {
    kind: 'ok',
    raw: data,
    mapped: mapBookingPayload(data),
  };
}

export function deriveOrderId(shareId) {
  if (shareId && shareId.length >= 10) {
    return shareId.slice(-10);
  }
  return newOrderId();
}

export function newOrderId() {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.randomBytes(10);
  let out = '';
  for (let i = 0; i < 10; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

export function clearShortCodeCache() {
  shortCodeCache.clear();
}
