// SQLite database layer using Node.js built-in node:sqlite (zero dependencies).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export function resolveDbPath() {
  if (process.env.GARP_DB_PATH) {
    const p = process.env.GARP_DB_PATH;
    if (p !== ':memory:') {
      mkdirSync(path.dirname(path.resolve(p)), { recursive: true });
    }
    return p;
  }
  const dataDir = process.env.GARP_DATA_DIR || path.resolve(process.cwd(), 'data');
  mkdirSync(dataDir, { recursive: true });
  return path.join(dataDir, 'garp.db');
}

export const DB_PATH = resolveDbPath();
export const db = new DatabaseSync(DB_PATH);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS orders (
  id                    TEXT PRIMARY KEY,
  share_id              TEXT UNIQUE,
  short_code            TEXT,
  booking_code          TEXT,
  merchant              TEXT,
  status                TEXT NOT NULL DEFAULT 'prepare',
  status_message        TEXT,
  eta_seconds           INTEGER,
  initial_eta_seconds   INTEGER,
  driver_name           TEXT,
  driver_vehicle        TEXT,
  driver_plate          TEXT,
  driver_rating         REAL,
  driver_photo          TEXT,
  driver_lat            REAL,
  driver_lng            REAL,
  pickup_lat            REAL,
  pickup_lng            REAL,
  dest_lat              REAL,
  dest_lng              REAL,
  dest_text             TEXT,
  route                 TEXT,
  traffic               TEXT,
  multi_stop            INTEGER NOT NULL DEFAULT 0,
  link                  TEXT NOT NULL,
  error                 TEXT,
  poll_failures         INTEGER NOT NULL DEFAULT 0,
  total_price           INTEGER,
  is_demo               INTEGER NOT NULL DEFAULT 0,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  complete_time         TEXT,
  dropoff_time          TEXT,
  driver_arrival_time   TEXT
);

CREATE TABLE IF NOT EXISTS events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id    TEXT NOT NULL,
  ts          TEXT NOT NULL,
  kind        TEXT NOT NULL,
  text        TEXT NOT NULL,
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_share_id ON orders(share_id);
CREATE INDEX IF NOT EXISTS idx_events_order_id ON events(order_id, id DESC);
`);
