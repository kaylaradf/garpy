// WIB (Asia/Jakarta, UTC+7) analytics computation for GARP.
import { db } from './db.mjs';

const ESTIMATE_PRICE = Number(process.env.GARP_ESTIMATE_PRICE) || 15000;
const ACTIVE_STATUSES = new Set(['prepare', 'allocated', 'ontheway']);
const COMPLETED_STATUSES = new Set(['completed', 'delivered']);
const CANCELLED_STATUSES = new Set(['cancelled', 'expired']);

const wibDateFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Jakarta',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Format an ISO timestamp or Date to YYYY-MM-DD in WIB (Asia/Jakarta). */
export function toWibYmd(input) {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return null;
  return wibDateFmt.format(d);
}

/** Return aggregate statistics in WIB timezone. */
export function getStats() {
  const rows = db.prepare(`
    SELECT status, eta_seconds, initial_eta_seconds, merchant, total_price, created_at
    FROM orders
  `).all();

  const today = toWibYmd(new Date());

  let total = rows.length;
  let active = 0;
  let completed = 0;
  let cancelled = 0;
  let valueSum = 0;
  const etaVals = [];
  const byMerchant = new Map();
  const daily = new Map();
  const statusBreakdown = {
    prepare: 0,
    allocated: 0,
    ontheway: 0,
    completed: 0,
    cancelled: 0,
    expired: 0,
  };

  for (const r of rows) {
    const st = r.status || 'prepare';
    if (st in statusBreakdown) statusBreakdown[st]++;

    if (ACTIVE_STATUSES.has(st)) active++;
    else if (COMPLETED_STATUSES.has(st)) completed++;
    else if (CANCELLED_STATUSES.has(st)) cancelled++;

    // Use initial_eta_seconds if recorded (more representative for completed orders whose final eta is 0)
    const etaForAvg = r.initial_eta_seconds > 0 ? r.initial_eta_seconds : (r.eta_seconds > 0 ? r.eta_seconds : null);
    if (etaForAvg != null) etaVals.push(etaForAvg);

    if (r.total_price != null) {
      valueSum += r.total_price;
    } else if (COMPLETED_STATUSES.has(st)) {
      valueSum += ESTIMATE_PRICE;
    }

    const merchant = (r.merchant || '').trim();
    if (merchant) {
      byMerchant.set(merchant, (byMerchant.get(merchant) || 0) + 1);
    }

    const dayKey = toWibYmd(r.created_at);
    if (dayKey) {
      daily.set(dayKey, (daily.get(dayKey) || 0) + 1);
    }
  }

  const topMerchants = [...byMerchant.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10)
    .map(([name, count]) => ({ name, count }));

  const avgEta = etaVals.length
    ? Math.round(etaVals.reduce((a, b) => a + b, 0) / etaVals.length)
    : null;

  const todayCount = daily.get(today) || 0;

  return {
    total,
    active,
    completed,
    cancelled,
    value: valueSum,
    daily: Object.fromEntries(daily.entries()),
    top_merchants: topMerchants,
    avg_eta_seconds: avgEta,
    today,
    today_count: todayCount,
    status_breakdown: statusBreakdown,
  };
}
