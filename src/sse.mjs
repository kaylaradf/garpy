// Unified SSE Hub + Per-Order SSE stream support.
// Eliminates multi-order EventSource leaks by streaming all active updates over a single channel.

const globalClients = new Set();
const orderClients = new Map(); // orderId -> Set<res>

function writeSse(res, event, data) {
  if (res.writableEnded || res.destroyed) return false;
  try {
    if (event) res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
    return true;
  } catch {
    return false;
  }
}

function initSseHeaders(res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.flushHeaders?.();
}

/**
 * Subscribe a client to the unified stream (receives initial snapshot + live order/stats/removal events).
 */
export function attachGlobalStream(req, res, initialSnapshot) {
  initSseHeaders(res);
  globalClients.add(res);

  writeSse(res, 'snapshot', initialSnapshot);

  const cleanup = () => {
    globalClients.delete(res);
  };
  req.on('close', cleanup);
  res.on('error', cleanup);
}

/**
 * Subscribe a client to a single order stream (backward-compatible endpoint).
 */
export function attachOrderStream(req, res, orderId, initialOrder) {
  initSseHeaders(res);
  let set = orderClients.get(orderId);
  if (!set) {
    set = new Set();
    orderClients.set(orderId, set);
  }
  set.add(res);

  writeSse(res, null, initialOrder);

  const cleanup = () => {
    const s = orderClients.get(orderId);
    if (s) {
      s.delete(res);
      if (s.size === 0) orderClients.delete(orderId);
    }
  };
  req.on('close', cleanup);
  res.on('error', cleanup);
}

/**
 * Broadcast a single order update to all unified listeners and matching per-order listeners.
 */
export function broadcastOrder(order) {
  for (const res of [...globalClients]) {
    if (!writeSse(res, 'order', order)) globalClients.delete(res);
  }
  const perOrder = orderClients.get(order.id);
  if (perOrder) {
    for (const res of [...perOrder]) {
      if (!writeSse(res, null, order)) perOrder.delete(res);
    }
    if (perOrder.size === 0) orderClients.delete(order.id);
  }
}

/**
 * Broadcast stats update to all unified listeners.
 */
export function broadcastStats(stats) {
  for (const res of [...globalClients]) {
    if (!writeSse(res, 'stats', stats)) globalClients.delete(res);
  }
}

/**
 * Broadcast order deletion to all unified listeners.
 */
export function broadcastRemoved(id) {
  for (const res of [...globalClients]) {
    if (!writeSse(res, 'removed', { id })) globalClients.delete(res);
  }
}

// Keepalive ping every 20s to prevent proxy/mobile disconnects
const keepAliveTimer = setInterval(() => {
  for (const res of [...globalClients]) {
    if (res.writableEnded || res.destroyed) {
      globalClients.delete(res);
    } else {
      try { res.write(': ping\n\n'); } catch { globalClients.delete(res); }
    }
  }
  for (const [oid, set] of orderClients.entries()) {
    for (const res of [...set]) {
      if (res.writableEnded || res.destroyed) {
        set.delete(res);
      } else {
        try { res.write(': ping\n\n'); } catch { set.delete(res); }
      }
    }
    if (set.size === 0) orderClients.delete(oid);
  }
}, 20000);
keepAliveTimer.unref();

export function closeAllStreams() {
  clearInterval(keepAliveTimer);
  for (const res of globalClients) {
    try { res.end(); } catch {}
  }
  globalClients.clear();
  for (const set of orderClients.values()) {
    for (const res of set) {
      try { res.end(); } catch {}
    }
  }
  orderClients.clear();
}
