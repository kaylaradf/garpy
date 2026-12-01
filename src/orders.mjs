// Orders CRUD, isolated concurrent multi-order poller, and multi-order simulation engine.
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
      id, share_id, short_code, merchant, status, link, is_demo, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `),
  get: db.prepare('SELECT * FROM orders WHERE id = ?'),
  byShareId: db.prepare('SELECT * FROM orders WHERE share_id = ?'),
  byLink: db.prepare('SELECT * FROM orders WHERE link = ?'),
  list: db.prepare('SELECT * FROM orders ORDER BY created_at DESC'),
  activeReal: db.prepare(`
    SELECT id, share_id, status, poll_failures, created_at
    FROM orders
    WHERE is_demo = 0 AND status IN ('prepare', 'allocated', 'ontheway')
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
  removeDemo: db.prepare('SELECT id FROM orders WHERE is_demo = 1'),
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
  // ontheway: derive progress from initial_eta_seconds -> current eta_seconds
  if (row.initial_eta_seconds > 0 && row.eta_seconds != null) {
    const ratio = 1 - Math.min(1, Math.max(0, row.eta_seconds / row.initial_eta_seconds));
    return Math.round(35 + ratio * 62); // 35%..97%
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
    is_demo: Boolean(row.is_demo),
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

/**
 * Update an order row cleanly. All 31 parameters (30 SET + 1 WHERE id) are explicitly passed.
 */
export function updateOrder(id, patch) {
  const row = stmts.get.get(id);
  if (!row) return null;

  const now = new Date().toISOString();
  const nextStatus = patch.status !== undefined ? patch.status : row.status;
  const nextEta = patch.eta_seconds !== undefined ? patch.eta_seconds : row.eta_seconds;

  // Capture initial_eta_seconds once we observe a positive ETA while ontheway (or first positive ETA)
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
  demoTracks.delete(id);
  stmts.remove.run(id);
  broadcastRemoved(id);
  broadcastStats(getStats());
  return true;
}

/**
 * Create (or refresh if duplicate) one or more orders from raw pasted Grab share text.
 */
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
  // Check exact link match first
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

  // Deduplicate by resolved share_id or derived orderId (prevents crashes when short link & direct link both pasted)
  if (!existing) {
    existing = stmts.byShareId.get(resolved.shareId) || stmts.get.get(resolved.orderId);
  }

  if (existing) {
    // Re-fetch fresh snapshot immediately (data remains readable even after completion)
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
    0,
    now,
    now
  );
  addEvent(
    resolved.orderId,
    'add',
    `Pesanan ditambahkan${resolved.merchantHint ? `: ${resolved.merchantHint}` : ''}`
  );

  // Immediate first fetch so the client gets full live details right away
  const seeded = await pollSingleOrder(resolved.orderId, { force: true, fetchImpl });
  const finalOrder = seeded || rowToOrder(stmts.get.get(resolved.orderId));
  broadcastOrder(finalOrder);
  broadcastStats(getStats());
  return finalOrder;
}

// =========================================================================
// Isolated Concurrent Multi-Order Poller
// =========================================================================
// Each order has its own { inFlight, nextPollAt, backoffMs } entry.
// Multiple active orders are polled concurrently via Promise.allSettled,
// so a slow, failed, or rate-limited order NEVER blocks any other active order.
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
  if (!row || row.is_demo) return null;
  if (!row.share_id) return null;

  const st = getOrderPollState(id);
  const nowMs = Date.now();

  if (st.inFlight) return null;
  if (!force && nowMs < st.nextPollAt) return null;

  // Hard stale safety expiry (3 hours) so forgotten orders never poll forever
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

    // Transient error (network / 5xx / invalid JSON)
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
  const active = stmts.activeReal.all();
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
  stopDemoLoop();
}

// =========================================================================
// Built-in Multi-Order Live Simulation Engine (3 simultaneous active orders)
// =========================================================================
const demoTracks = new Map();
let demoTimer = null;

function interpolateRoute(waypoints, stepsPerSegment = 6) {
  const pts = [];
  for (let i = 0; i < waypoints.length - 1; i++) {
    const [lat1, lng1] = waypoints[i];
    const [lat2, lng2] = waypoints[i + 1];
    for (let s = 0; s < stepsPerSegment; s++) {
      const t = s / stepsPerSegment;
      pts.push([
        Number((lat1 + (lat2 - lat1) * t).toFixed(6)),
        Number((lng1 + (lng2 - lng1) * t).toFixed(6)),
      ]);
    }
  }
  pts.push(waypoints[waypoints.length - 1]);
  return pts;
}

const DEMO_SCENARIOS = [
  {
    id: 'DEMO000001',
    share_id: 'demo_share_00000001',
    booking_code: 'A-SIM91KLP2X8DAV',
    merchant: 'Sate Taichan Senayan - Sudirman',
    driver_name: 'Budi Santoso',
    driver_vehicle: 'Honda Vario 160',
    driver_plate: 'B 4821 KTR',
    driver_rating: 4.9,
    dest_text: 'Jl. Jend. Sudirman Kav. 52, SCBD',
    total_price: 54000,
    multi_stop: 0,
    initialStatus: 'ontheway',
    status_message: 'Out for delivery! — Driver sedang menuju lokasimu.',
    waypoints: [
      [-6.2248, 106.8018],
      [-6.2236, 106.8045],
      [-6.2225, 106.8068],
      [-6.2238, 106.8092],
      [-6.2255, 106.8104],
      [-6.2266, 106.8126],
    ],
    etaPerStep: 14,
  },
  {
    id: 'DEMO000002',
    share_id: 'demo_share_00000002',
    booking_code: 'A-SIM44QWE9R1DAV',
    merchant: 'Bakmi GM - Plaza Semanggi',
    driver_name: 'Rizky Pratama',
    driver_vehicle: 'Yamaha NMAX 155',
    driver_plate: 'B 3190 UYM',
    driver_rating: 5.0,
    dest_text: 'Menara Karya, Jl. H.R. Rasuna Said',
    total_price: 68000,
    multi_stop: 1,
    initialStatus: 'ontheway',
    status_message: 'Out for delivery! — Mengantar pesanan lain di dekat rute.',
    waypoints: [
      [-6.2196, 106.8142],
      [-6.2214, 106.8178],
      [-6.2238, 106.8214],
      [-6.2265, 106.8245],
      [-6.2292, 106.8271],
      [-6.2315, 106.8290],
    ],
    etaPerStep: 18,
  },
  {
    id: 'DEMO000003',
    share_id: 'demo_share_00000003',
    booking_code: 'A-SIM77MNB3V5DAV',
    merchant: 'Kopi Kenangan - Kuningan City',
    driver_name: 'Hendra Wijaya',
    driver_vehicle: 'Honda Beat 110',
    driver_plate: 'B 6092 WPL',
    driver_rating: 4.8,
    dest_text: 'Apartemen Ambassador, Karet Kuningan',
    total_price: 42000,
    multi_stop: 0,
    initialStatus: 'prepare',
    status_message: "Kitchen's preparing your order — Dapur sedang menyiapkan pesananmu.",
    waypoints: [
      [-6.2249, 106.8295],
      [-6.2240, 106.8272],
      [-6.2230, 106.8256],
      [-6.2224, 106.8241],
      [-6.2232, 106.8224],
    ],
    etaPerStep: 12,
  },
];

export function startDemo() {
  clearDemo();
  const now = new Date().toISOString();
  const created = [];

  for (const sc of DEMO_SCENARIOS) {
    const fullRoute = interpolateRoute(sc.waypoints, 6);
    const pickup = fullRoute[0];
    const dest = fullRoute[fullRoute.length - 1];
    const totalEta = (fullRoute.length - 1) * sc.etaPerStep;
    const traffic = fullRoute.slice(1).map((_, idx) => (idx % 7 === 3 || idx % 7 === 4 ? 1 : 0));

    stmts.insert.run(
      sc.id,
      sc.share_id,
      sc.id.slice(-6),
      sc.merchant,
      sc.initialStatus,
      `https://sharelocation.grab.com/o/${sc.share_id}`,
      1,
      now,
      now
    );
    addEvent(sc.id, 'add', `Simulasi dimulai: ${sc.merchant}`);

    const updated = updateOrder(sc.id, {
      booking_code: sc.booking_code,
      merchant: sc.merchant,
      status: sc.initialStatus,
      status_message: sc.status_message,
      eta_seconds: totalEta,
      driver_name: sc.driver_name,
      driver_vehicle: sc.driver_vehicle,
      driver_plate: sc.driver_plate,
      driver_rating: sc.driver_rating,
      driver_lat: pickup[0],
      driver_lng: pickup[1],
      pickup_lat: pickup[0],
      pickup_lng: pickup[1],
      dest_lat: dest[0],
      dest_lng: dest[1],
      dest_text: sc.dest_text,
      route: fullRoute,
      traffic,
      multi_stop: sc.multi_stop,
      total_price: sc.total_price,
    });

    demoTracks.set(sc.id, {
      scenario: sc,
      fullRoute,
      index: 0,
      prepareTicks: sc.initialStatus === 'prepare' ? 4 : 0,
    });
    if (updated) {
      broadcastOrder(updated);
      created.push(updated);
    }
  }

  broadcastStats(getStats());
  ensureDemoLoop();
  return created;
}

function tickDemo() {
  if (demoTracks.size === 0) {
    stopDemoLoop();
    return;
  }

  for (const [id, track] of [...demoTracks.entries()]) {
    const row = stmts.get.get(id);
    if (!row) {
      demoTracks.delete(id);
      continue;
    }

    if (track.prepareTicks > 0) {
      track.prepareTicks--;
      if (track.prepareTicks === 0) {
        const updated = updateOrder(id, {
          status: 'ontheway',
          status_message: 'Out for delivery! — Driver mulai mengantar pesananmu.',
        });
        if (updated) broadcastOrder(updated);
      }
      continue;
    }

    track.index = Math.min(track.index + 1, track.fullRoute.length - 1);
    const remainingRoute = track.fullRoute.slice(track.index);
    const [lat, lng] = track.fullRoute[track.index];
    const stepsLeft = track.fullRoute.length - 1 - track.index;

    if (stepsLeft <= 0) {
      const doneIso = new Date().toISOString();
      const updated = updateOrder(id, {
        status: 'completed',
        status_message: 'Thanks for ordering with us. Enjoy!',
        eta_seconds: 0,
        driver_lat: null,
        driver_lng: null,
        route: null,
        traffic: null,
        multi_stop: 0,
        complete_time: doneIso,
        dropoff_time: doneIso,
        driver_arrival_time: doneIso,
      });
      demoTracks.delete(id);
      if (updated) {
        addEvent(id, 'end', 'Pesanan simulasi tiba di tujuan');
        broadcastOrder(updated);
        broadcastStats(getStats());
      }
      continue;
    }

    const etaSeconds = stepsLeft * track.scenario.etaPerStep;
    const traffic = remainingRoute.slice(1).map((_, idx) => ((idx + track.index) % 7 === 3 ? 1 : 0));
    const stillMulti = track.scenario.multi_stop && track.index < Math.floor(track.fullRoute.length * 0.55);

    const updated = updateOrder(id, {
      status: 'ontheway',
      status_message:
        stepsLeft <= 2
          ? 'Look forward to delighting you again. — Driver sudah di dekat pintu!'
          : stillMulti
            ? 'Out for delivery! — Mengantar pesanan lain di dekat rute.'
            : 'Out for delivery! — Driver sedang menuju lokasimu.',
      eta_seconds: etaSeconds,
      driver_lat: lat,
      driver_lng: lng,
      route: remainingRoute,
      traffic,
      multi_stop: stillMulti ? 1 : 0,
    });
    if (updated) broadcastOrder(updated);
  }
}

function ensureDemoLoop() {
  if (demoTimer) return;
  demoTimer = setInterval(tickDemo, 2500);
  demoTimer.unref();
}

function stopDemoLoop() {
  if (demoTimer) {
    clearInterval(demoTimer);
    demoTimer = null;
  }
}

export function clearDemo() {
  stopDemoLoop();
  const demoRows = stmts.removeDemo.all();
  for (const r of demoRows) {
    demoTracks.delete(r.id);
    pollState.delete(r.id);
    stmts.remove.run(r.id);
    broadcastRemoved(r.id);
  }
  broadcastStats(getStats());
  return demoRows.length;
}
