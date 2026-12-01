// Orders CRUD and isolated concurrent multi-order poller.
import { db } from './db.mjs';
import {
  extractGrabUrls,
  fetchBookingDetails,
  resolveShareLink,
} from './grab.mjs';
import { broadcastOrder, broadcastRemoved, broadcastStats } from './sse.mjs';
import { getStats } from './stats.mjs';

export const ACTIVE_STATUSES = new Set(['prepare', 'allocated', 'ontheway']);
const TERMINAL_STATUSES = new Set(['completed', 'delivered', 'cancelled', 'expired']);
const BASE_POLL_MS = Math.max(2000, Number(process.env.GARP_POLL_MS) || 5000);
const MAX_FAILURES = 30;
const STALE_ORDER_MS = 3 * 60 * 60 * 1000; // 3 hours fallback expiry

const stmts = {
  insert: db.prepare(`
    INSERT INTO orders (
      id, share_id, short_code, merchant, status, link, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `),
  get: db.prepare('SELECT * FROM orders WHERE id = ?'),
  byShareId: db.prepare('SELECT * FROM orders WHERE share_id = ?'),
  byLink: db.prepare('SELECT * FROM orders WHERE link = ?'),
  list: db.prepare('SELECT * FROM orders ORDER BY created_at DESC'),
  active: db.prepare(`
    SELECT id, share_id, status, poll_failures, created_at
    FROM orders
    WHERE status IN ('prepare', 'allocated', 'ontheway')
  `),
  update: db.prepare(`
    UPDATE orders SET
      share_id = ?,
      short_code = ?,
      booking_code = ?,
      merchant = ?,
      status = ?,
      status_message = ?,
      eta_seconds = ?,
      initial_eta_seconds = ?,
      driver_name = ?,
      driver_vehicle = ?,
      driver_plate = ?,
      driver_rating = ?,
      driver_photo = ?,
      driver_lat = ?,
      driver_lng = ?,
      pickup_lat = ?,
      pickup_lng = ?,
      dest_lat = ?,
      dest_lng = ?,
      dest_text = ?,
      route = ?,
      traffic = ?,
      multi_stop = ?,
      error = ?,
      poll_failures = ?,
      total_price = ?,
      complete_time = ?,
      dropoff_time = ?,
      driver_arrival_time = ?,
      updated_at = ?
    WHERE id = ?
  `),
  remove: db.prepare('DELETE FROM orders WHERE id = ?'),
  addEvent: db.prepare('INSERT INTO events (order_id, ts, kind, text) VALUES (?, ?, ?, ?)'),
  getEvents: db.prepare('SELECT id, ts, kind, text FROM events WHERE order_id = ? ORDER BY id DESC LIMIT 30'),
};

function safeJsonParse(str) {
  if (!str) return null;
  try {
    return JSON.parse(str);
  } catch {
    return null;
  }
}

function computeProgress(row) {
  if (row.status === 'completed' || row.status === 'delivered') return 100;
  if (row.status === 'cancelled' || row.status === 'expired') return 0;
  if (row.status === 'prepare') return 18;
  if (row.status === 'allocated') return 32;
  if (row.initial_eta_seconds > 0 && row.eta_seconds != null) {
    const ratio = 1 - Math.min(1, Math.max(0, row.eta_seconds / row.initial_eta_seconds));
    return Math.round(35 + ratio * 62);
  }
  return 58;
}

export function rowToOrder(row, { includeEvents = false } = {}) {
  if (!row) return null;
  const order = {
    id: row.id,
    share_id: row.share_id,
    short_code: row.short_code,
    booking_code: row.booking_code,
    merchant: row.merchant,
    status: row.status,
    status_message: row.status_message,
    eta_seconds: row.eta_seconds,
    initial_eta_seconds: row.initial_eta_seconds,
    progress: computeProgress(row),
    driver_name: row.driver_name,
    driver_vehicle: row.driver_vehicle,
    driver_plate: row.driver_plate,
    driver_rating: row.driver_rating,
    driver_photo: row.driver_photo,
    driver_lat: row.driver_lat,
    driver_lng: row.driver_lng,
    pickup_lat: row.pickup_lat,
    pickup_lng: row.pickup_lng,
    dest_lat: row.dest_lat,
    dest_lng: row.dest_lng,
    dest_text: row.dest_text,
    route: safeJsonParse(row.route),
    traffic: safeJsonParse(row.traffic),
    multi_stop: Boolean(row.multi_stop),
    link: row.link,
    error: row.error,
    total_price: row.total_price,
    created_at: row.created_at,
    updated_at: row.updated_at,
    complete_time: row.complete_time,
    dropoff_time: row.dropoff_time,
    driver_arrival_time: row.driver_arrival_time,
  };
  if (includeEvents) {
    order.events = stmts.getEvents.all(row.id);
  }
  return order;
}

export function addEvent(orderId, kind, text) {
  stmts.addEvent.run(orderId, new Date().toISOString(), kind, text);
}

export function listOrders() {
  return stmts.list.all().map((r) => rowToOrder(r));
}

export function getOrder(id, opts) {
  const row = stmts.get.get(id);
  return rowToOrder(row, opts);
}

export function updateOrder(id, patch) {
  const row = stmts.get.get(id);
  if (!row) return null;

  const now = new Date().toISOString();
  const nextStatus = patch.status !== undefined ? patch.status : row.status;
  const nextEta = patch.eta_seconds !== undefined ? patch.eta_seconds : row.eta_seconds;

  let nextInitialEta = row.initial_eta_seconds;
  if (nextEta != null && nextEta > 0) {
    if (nextInitialEta == null || (row.status !== 'ontheway' && nextStatus === 'ontheway')) {
      nextInitialEta = nextEta;
    } else if (nextEta > nextInitialEta) {
      nextInitialEta = nextEta;
    }
  }

  const nextRoute =
    patch.route === undefined
      ? row.route
      : patch.route === null
        ? null
        : JSON.stringify(patch.route);

  const nextTraffic =
    patch.traffic === undefined
      ? row.traffic
      : patch.traffic === null
        ? null
        : JSON.stringify(patch.traffic);

  const nextDriverLat = patch.driver_lat !== undefined ? patch.driver_lat : row.driver_lat;
  const nextDriverLng = patch.driver_lng !== undefined ? patch.driver_lng : row.driver_lng;

  stmts.update.run(
    patch.share_id !== undefined ? patch.share_id : row.share_id,
    patch.short_code !== undefined ? patch.short_code : row.short_code,
    patch.booking_code !== undefined ? patch.booking_code : row.booking_code,
    patch.merchant !== undefined && patch.merchant !== null ? patch.merchant : row.merchant,
    nextStatus,
    patch.status_message !== undefined ? patch.status_message : row.status_message,
    nextEta,
    nextInitialEta,
    patch.driver_name !== undefined && patch.driver_name !== null ? patch.driver_name : row.driver_name,
    patch.driver_vehicle !== undefined && patch.driver_vehicle !== null ? patch.driver_vehicle : row.driver_vehicle,
    patch.driver_plate !== undefined && patch.driver_plate !== null ? patch.driver_plate : row.driver_plate,
    patch.driver_rating !== undefined && patch.driver_rating !== null ? patch.driver_rating : row.driver_rating,
    patch.driver_photo !== undefined && patch.driver_photo !== null ? patch.driver_photo : row.driver_photo,
    nextDriverLat,
    nextDriverLng,
    patch.pickup_lat !== undefined && patch.pickup_lat !== null ? patch.pickup_lat : row.pickup_lat,
    patch.pickup_lng !== undefined && patch.pickup_lng !== null ? patch.pickup_lng : row.pickup_lng,
    patch.dest_lat !== undefined && patch.dest_lat !== null ? patch.dest_lat : row.dest_lat,
    patch.dest_lng !== undefined && patch.dest_lng !== null ? patch.dest_lng : row.dest_lng,
    patch.dest_text !== undefined && patch.dest_text !== null ? patch.dest_text : row.dest_text,
    nextRoute,
    nextTraffic,
    patch.multi_stop !== undefined ? (patch.multi_stop ? 1 : 0) : row.multi_stop,
    patch.error !== undefined ? patch.error : row.error,
    patch.poll_failures !== undefined ? patch.poll_failures : row.poll_failures,
    patch.total_price !== undefined ? patch.total_price : row.total_price,
    patch.complete_time !== undefined && patch.complete_time !== null ? patch.complete_time : row.complete_time,
    patch.dropoff_time !== undefined && patch.dropoff_time !== null ? patch.dropoff_time : row.dropoff_time,
    patch.driver_arrival_time !== undefined && patch.driver_arrival_time !== null
      ? patch.driver_arrival_time
      : row.driver_arrival_time,
    now,
    id
  );

  if (row.status !== nextStatus) {
    addEvent(id, 'status', `Status berubah: ${row.status} → ${nextStatus}`);
  }

  return rowToOrder(stmts.get.get(id));
}

export function deleteOrder(id) {
  const row = stmts.get.get(id);
  if (!row) return false;
  pollState.delete(id);
  stmts.remove.run(id);
  broadcastRemoved(id);
  broadcastStats(getStats());
  return true;
}

export async function createOrdersFromInput(rawText, fetchImpl = fetch) {
  const urls = extractGrabUrls(rawText);
  if (urls.length === 0) {
    const err = new Error(
      'Tidak ditemukan share link Grab yang valid. Tempel link app.grab.com/s/... atau sharelocation.grab.com/o/...'
    );
    err.statusCode = 400;
    throw err;
  }

  const results = [];
  for (const url of urls) {
    const order = await createOrRefreshSingleUrl(url, fetchImpl);
    results.push(order);
  }
  return results;
}

async function createOrRefreshSingleUrl(url, fetchImpl = fetch) {
  let existing = stmts.byLink.get(url);

  let resolved;
  try {
    resolved = await resolveShareLink(url, fetchImpl);
  } catch (err) {
    if (existing) {
      return rowToOrder(existing, { includeEvents: true });
    }
    err.statusCode = 400;
    throw err;
  }

  if (!existing) {
    existing = stmts.byShareId.get(resolved.shareId) || stmts.get.get(resolved.orderId);
  }

  if (existing) {
    const refreshed = await pollSingleOrder(existing.id, { force: true, fetchImpl });
    return refreshed || rowToOrder(stmts.get.get(existing.id), { includeEvents: true });
  }

  const now = new Date().toISOString();
  stmts.insert.run(
    resolved.orderId,
    resolved.shareId,
    resolved.shortCode,
    resolved.merchantHint || null,
    'prepare',
    url,
    now,
    now
  );
  addEvent(
    resolved.orderId,
    'add',
    `Pesanan ditambahkan${resolved.merchantHint ? `: ${resolved.merchantHint}` : ''}`
  );

  const seeded = await pollSingleOrder(resolved.orderId, { force: true, fetchImpl });
  const finalOrder = seeded || rowToOrder(stmts.get.get(resolved.orderId));
  broadcastOrder(finalOrder);
  broadcastStats(getStats());
  return finalOrder;
}

// =========================================================================
// Isolated Concurrent Multi-Order Poller
// =========================================================================
const pollState = new Map();

function getOrderPollState(id) {
  let st = pollState.get(id);
  if (!st) {
    st = { inFlight: false, nextPollAt: 0, backoffMs: BASE_POLL_MS };
    pollState.set(id, st);
  }
  return st;
}

export async function pollSingleOrder(id, { force = false, fetchImpl = fetch } = {}) {
  const row = stmts.get.get(id);
  if (!row || !row.share_id) return null;

  const st = getOrderPollState(id);
  const nowMs = Date.now();

  if (st.inFlight) return null;
  if (!force && nowMs < st.nextPollAt) return null;

  const ageMs = nowMs - new Date(row.created_at).getTime();
  if (!force && ACTIVE_STATUSES.has(row.status) && ageMs >= STALE_ORDER_MS) {
    const expired = updateOrder(id, {
      status: 'expired',
      error: 'Sesi melebihi batas waktu pantau (3 jam)',
      route: null,
      traffic: null,
    });
    pollState.delete(id);
    if (expired) {
      broadcastOrder(expired);
      broadcastStats(getStats());
    }
    return expired;
  }

  st.inFlight = true;
  try {
    const res = await fetchBookingDetails(row.share_id, fetchImpl);

    if (res.kind === 'ok') {
      st.backoffMs = BASE_POLL_MS;
      st.nextPollAt = Date.now() + BASE_POLL_MS;

      const updated = updateOrder(id, {
        ...res.mapped,
        error: null,
        poll_failures: 0,
      });

      if (updated) {
        if (TERMINAL_STATUSES.has(updated.status)) {
          pollState.delete(id);
        }
        broadcastOrder(updated);
        broadcastStats(getStats());
      }
      return updated;
    }

    if (res.kind === 'gone') {
      pollState.delete(id);
      const nextStatus = TERMINAL_STATUSES.has(row.status)
        ? row.status
        : row.driver_name
          ? 'completed'
          : 'expired';
      const updated = updateOrder(id, {
        status: nextStatus,
        error: nextStatus === 'expired' ? res.message : null,
        route: null,
        traffic: null,
      });
      if (updated) {
        addEvent(id, 'end', res.message);
        broadcastOrder(updated);
        broadcastStats(getStats());
      }
      return updated;
    }

    if (res.kind === 'rate_limit') {
      st.backoffMs = res.retryAfterMs || Math.min(st.backoffMs * 2, 60000);
      st.nextPollAt = Date.now() + st.backoffMs;
      return null;
    }

    const failures = (row.poll_failures || 0) + 1;
    st.backoffMs = Math.min(BASE_POLL_MS * Math.min(failures + 1, 6), 30000);
    st.nextPollAt = Date.now() + st.backoffMs;

    if (failures >= MAX_FAILURES) {
      pollState.delete(id);
      const updated = updateOrder(id, {
        status: 'expired',
        poll_failures: failures,
        error: `Tracking berhenti setelah ${MAX_FAILURES}x gagal: ${res.message}`,
        route: null,
        traffic: null,
      });
      if (updated) {
        addEvent(id, 'error', updated.error);
        broadcastOrder(updated);
        broadcastStats(getStats());
      }
      return updated;
    }

    const updated = updateOrder(id, {
      poll_failures: failures,
      error: res.message,
    });
    if (updated) broadcastOrder(updated);
    return updated;
  } finally {
    st.inFlight = false;
  }
}

export async function pollActiveOrders(fetchImpl = fetch) {
  const active = stmts.active.all();
  if (active.length === 0) return;

  await Promise.allSettled(
    active.map((row) => pollSingleOrder(row.id, { fetchImpl }))
  );
}

let pollerTimer = null;
export function startPoller() {
  if (pollerTimer) return pollerTimer;
  pollerTimer = setInterval(() => {
    pollActiveOrders().catch((e) => console.error('[poller]', e.message));
  }, 2000);
  pollerTimer.unref();
  return pollerTimer;
}

export function stopPoller() {
  if (pollerTimer) {
    clearInterval(pollerTimer);
    pollerTimer = null;
  }
}
