import test from 'node:test';
import assert from 'node:assert/strict';

// Use in-memory SQLite for isolated tests
process.env.GARP_DB_PATH = ':memory:';
process.env.GARP_POLL_MS = '2000';

const {
  clearShortCodeCache,
  decodeGrabPolyline,
  extractGrabUrls,
  isValidGrabUrl,
  mapBookingPayload,
  resolveShareLink,
} = await import('../src/grab.mjs');

const {
  clearDemo,
  createOrdersFromInput,
  deleteOrder,
  getOrder,
  listOrders,
  pollActiveOrders,
  startDemo,
} = await import('../src/orders.mjs');

const { getStats } = await import('../src/stats.mjs');
const { createServer } = await import('../server.mjs');

/** Helper: encode coordinate array with Grab 1e6 precision to test decoder roundtrip */
function encodeGrabChannel(values) {
  let prev = 0;
  let out = '';
  for (const v of values) {
    const scaled = Math.round(v * 1e6);
    let delta = scaled - prev;
    prev = scaled;
    let s = delta < 0 ? ~(delta << 1) : delta << 1;
    while (s >= 0x20) {
      out += String.fromCharCode((0x20 | (s & 0x1f)) + 63);
      s >>= 5;
    }
    out += String.fromCharCode(s + 63);
  }
  return out;
}

test('extractGrabUrls extracts single/multiple Grab URLs from raw share text and blocks unsafe URLs', () => {
  const urls = extractGrabUrls(
    'Lacak pesanan saya dari Warung Soto. https://app.grab.com/s/AbC12345) dan https://sharelocation.grab.com/o/klb5oetmOvH6ZHzWOMdE. ' +
      'Abaikan https://evil.example/s/hack dan http://app.grab.com/s/httpOnly'
  );
  assert.deepEqual(urls, [
    'https://app.grab.com/s/AbC12345',
    'https://sharelocation.grab.com/o/klb5oetmOvH6ZHzWOMdE',
  ]);
  assert.equal(isValidGrabUrl('https://app.grab.com:443/s/abc123'), false);
  assert.equal(isValidGrabUrl('https://user@app.grab.com/s/abc123'), false);
});

test('decodeGrabPolyline decodes 1e6 precision coordinates accurately', () => {
  const sample = [
    [-7.731117, 109.003699],
    [-7.728500, 109.009123],
    [-7.718626, 109.023742],
  ];
  const latStr = encodeGrabChannel(sample.map((p) => p[0]));
  const lngStr = encodeGrabChannel(sample.map((p) => p[1]));
  const decoded = decodeGrabPolyline(latStr, lngStr);
  assert.equal(decoded.length, 3);
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(decoded[i][0] - sample[i][0]) < 1e-6);
    assert.ok(Math.abs(decoded[i][1] - sample[i][1]) < 1e-6);
  }
});

test('resolveShareLink resolves 302 short link, caches it, and extracts merchant hint', async () => {
  clearShortCodeCache();
  let calls = 0;
  const fakeFetch = async () => {
    calls++;
    return new Response(null, {
      status: 302,
      headers: {
        location:
          'https://app.grab.com/open?screenType=GRABFOOD&shareOrderLink=lgb0LF7dy7TL9NIyk5l5&og_description=Track+my+order+from+Warung+Soto+Ambyar.',
      },
    });
  };

  const first = await resolveShareLink('https://app.grab.com/s/6fErEvQn', fakeFetch);
  assert.equal(first.shareId, 'lgb0LF7dy7TL9NIyk5l5');
  assert.equal(first.orderId, 'TL9NIyk5l5');
  assert.equal(first.merchantHint, 'Warung Soto Ambyar');
  assert.equal(calls, 1);

  // Second call hits cache without network
  const second = await resolveShareLink('https://app.grab.com/s/6fErEvQn', fakeFetch);
  assert.equal(second.shareId, 'lgb0LF7dy7TL9NIyk5l5');
  assert.equal(calls, 1);
});

test('mapBookingPayload handles COMPLETED with sessionStatus=ACTIVE, completeFlag=0, and (0,0) reset', () => {
  const completedPayload = {
    pass: true,
    sessionStatus: 'ACTIVE', // Real Grab behavior: stays ACTIVE!
    driver: {
      name: 'JOHN DOE',
      rating: 5,
      location: { latitude: 0, longitude: 0 }, // Reset to (0,0) on completion
      vehicleModel: 'Honda Vario 125',
      vehiclePlateNumber: 'R 0000 XX',
    },
    booking: {
      bookingCode: 'A-TEST0001AV',
      bookingState: 'COMPLETED',
      pickup: { keywords: 'Dunia Sop', location: { latitude: -7.7245, longitude: 109.0169 } },
      dropOff: { keywords: 'Jl. Example No.8', location: { latitude: -7.7185, longitude: 109.0238 } },
      dropOffTime: '2026-10-25T07:05:37Z',
      completeTime: '2026-10-25T07:07:46Z',
    },
    route: { ETAs: null, encodedSteps: null, traffic: null },
    messageStatus: { title: 'Thanks for ordering with us. Enjoy!', processMsg: { message: '' } },
    additionalOrderDetail: { completeFlag: 0 }, // Real Grab quirk: can remain 0!
  };

  const mapped = mapBookingPayload(completedPayload);
  assert.equal(mapped.status, 'completed');
  assert.equal(mapped.driver_lat, null);
  assert.equal(mapped.driver_lng, null);
  assert.equal(mapped.eta_seconds, 0);
  assert.equal(mapped.complete_time, '2026-10-25T07:07:46Z');
});

test('mapBookingPayload detects multi-stop (double order) via plannedSteps', () => {
  const doubleOrderPayload = {
    pass: true,
    sessionStatus: 'ACTIVE',
    driver: {
      name: 'BUDI',
      location: { latitude: -6.22, longitude: 106.81 },
      plannedSteps: [
        { bookingCodes: ['A-OTHERORDER'], state: 'ACTIVE', isDropOff: true },
        { bookingCodes: ['A-MYORDER'], state: 'DRIVER_ACCEPTED', isDropOff: true },
      ],
    },
    booking: {
      bookingCode: 'A-MYORDER',
      bookingState: 'ORDER_EXECUTING',
      pickup: { keywords: 'Bakmi GM' },
      dropOff: { keywords: 'SCBD' },
    },
    route: { ETAs: [240] },
    messageStatus: { title: 'Out for delivery!' },
    additionalOrderDetail: { completeFlag: 0 },
  };

  const mapped = mapBookingPayload(doubleOrderPayload);
  assert.equal(mapped.status, 'ontheway');
  assert.equal(mapped.multi_stop, 1);
  assert.equal(mapped.eta_seconds, 240);
});

test('concurrent multi-order polling isolates failures/429s and deduplicates short vs direct links', async () => {
  clearShortCodeCache();

  const mockFetch = async (url) => {
    const u = String(url);
    // Short link resolver for order 1
    if (u === 'https://app.grab.com/s/ORDERONE') {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://sharelocation.grab.com/o/tokOrderOne0000001' },
      });
    }
    // Order 1: healthy active order
    if (u.includes('tokOrderOne0000001')) {
      return Response.json({
        pass: true,
        sessionStatus: 'ACTIVE',
        driver: { name: 'Driver Satu', location: { latitude: -6.221, longitude: 106.811 } },
        booking: {
          bookingCode: 'A-ONE',
          bookingState: 'ORDER_EXECUTING',
          pickup: { keywords: 'Resto Satu' },
          dropOff: { keywords: 'Rumah Satu', location: { latitude: -6.225, longitude: 106.815 } },
        },
        route: { ETAs: [300] },
        messageStatus: { title: 'Out for delivery!' },
      });
    }
    // Order 2: 429 rate limited
    if (u.includes('tokOrderTwo0000002')) {
      return new Response('rate limit', { status: 429, headers: { 'retry-after': '30' } });
    }
    // Order 3: 500 server error
    if (u.includes('tokOrderThr0000003')) {
      return new Response('boom', { status: 500 });
    }
    return new Response('not found', { status: 404 });
  };

  // Add 3 active orders at once
  const created = await createOrdersFromInput(
    'https://app.grab.com/s/ORDERONE https://sharelocation.grab.com/o/tokOrderTwo0000002 https://sharelocation.grab.com/o/tokOrderThr0000003',
    mockFetch
  );
  assert.equal(created.length, 3);

  // Deduplication check: pasting the direct sharelocation URL for Order 1 must NOT create a duplicate
  const dup = await createOrdersFromInput(
    'https://sharelocation.grab.com/o/tokOrderOne0000001',
    mockFetch
  );
  assert.equal(dup.length, 1);
  assert.equal(dup[0].id, created[0].id);
  assert.equal(listOrders().length, 3);

  // Concurrent poll: Order 1 stays healthy while Order 2 (429) and Order 3 (500) fail cleanly in isolation
  await pollActiveOrders(mockFetch);
  const o1 = getOrder(created[0].id);
  const o3 = getOrder(created[2].id);
  assert.equal(o1.merchant, 'Resto Satu');
  assert.equal(o1.status, 'ontheway');
  assert.equal(o1.error, null);
  assert.ok(o3.error && o3.error.includes('500'));

  // Cleanup
  for (const o of created) deleteOrder(o.id);
});

test('HTTP server + unified SSE + 3-order demo simulation endpoints work end-to-end', async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // Health
    const health = await fetch(`${base}/health`).then((r) => r.json());
    assert.equal(health.ok, true);

    // Start 3 simultaneous demo orders
    const demoRes = await fetch(`${base}/api/demo/start`, { method: 'POST' }).then((r) => r.json());
    assert.equal(demoRes.count, 3);

    // Verify GET /api/orders returns all 3 active orders
    const orders = await fetch(`${base}/api/orders`).then((r) => r.json());
    assert.equal(orders.length, 3);
    assert.equal(orders.filter((o) => o.is_demo).length, 3);

    // Verify GET /api/stats has WIB today + status_breakdown
    const stats = await fetch(`${base}/api/stats`).then((r) => r.json());
    assert.equal(stats.active, 3);
    assert.ok(stats.today && /^\d{4}-\d{2}-\d{2}$/.test(stats.today));
    assert.equal(stats.status_breakdown.ontheway, 2);
    assert.equal(stats.status_breakdown.prepare, 1);

    // Verify unified SSE /api/stream sends initial snapshot event cleanly
    const sseCtrl = new AbortController();
    const sseRes = await fetch(`${base}/api/stream`, { signal: sseCtrl.signal });
    assert.equal(sseRes.status, 200);
    assert.ok(sseRes.headers.get('content-type').includes('text/event-stream'));
    const reader = sseRes.body.getReader();
    const { value } = await reader.read();
    const chunk = new TextDecoder().decode(value);
    assert.ok(chunk.includes('event: snapshot'));
    assert.ok(chunk.includes('Sate Taichan Senayan'));
    sseCtrl.abort();

    // Clear demo
    const cleared = await fetch(`${base}/api/demo/clear`, { method: 'POST' }).then((r) => r.json());
    assert.equal(cleared.cleared, 3);
    assert.equal(getStats().total, 0);
  } finally {
    clearDemo();
    server.close();
  }
});
