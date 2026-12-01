# GARP v2 — GrabFood Live Order Tracker

Rebuild penuh **GARP** dengan backend **Node.js ≥ 22.5 zero-dependency** (`node:http` + `node:sqlite`), **Unified SSE** anti-bocor untuk multi-order aktif bersamaan, UI/UX **Light & Dark Theme** yang clean (sinkron sampai MapLibre & Chart.js), serta client **Android Jetpack Compose** yang tersinkronisasi penuh.

## Fitur Utama

- **Integrasi Penuh GrabFood Share-My-Ride API (`src/grab.mjs`)**
  - Ekstraksi otomatis satu atau banyak URL dari teks share GrabFood lengkap.
  - Resolver 3-fallback (`GET` manual redirect → `GET` follow → `HEAD` manual) + cache `short_code → token` + hint merchant dari `og_description`.
  - Decoder polyline jalan aktual presisi **`1e6`** + segmen `traffic` (`0` lancar / `1` padat).
  - Deteksi kondisi terminal gabungan (`COMPLETED`, `completeFlag=1`, `"Thanks for ordering"`), filter reset GPS `(0, 0)`, dan deteksi double-order (`plannedSteps` → `multi_stop`).
- **Arsitektur Multi-Order Aktif Anti-Bug**
  - **1 Unified SSE Stream (`GET /api/stream`)** untuk semua order aktif + statistik sekaligus (mengatasi bug kebocoran `EventSource` dan card saling menimpa saat ganti-ganti order aktif).
  - **Concurrent Isolated Poller (`Promise.allSettled`)** per order dengan lock `inFlight` dan backoff `429` terpisah — 1 order yang error/lambat tidak memblokir order aktif lainnya.
  - Deduplikasi berdasarkan `link`, `share_id`, dan `orderId`.
- **UI/UX Clean + Light & Dark Theme**
  - Peta MapLibre multi-order: setiap order aktif punya warna identitas, marker driver bergerak bersamaan, pin resto & tujuan, dan switcher pill bar + tombol **Lihat semua**.
  - Tema **Light / Dark** tersimpan di `localStorage` dan sinkron otomatis ke style peta MapLibre & Chart.js.
  - Zona waktu **WIB (`Asia/Jakarta`)** akurat untuk semua jam masuk/selesai, statistik harian, dan grafik 30 hari.
  - **Simulasi 3 Order Aktif** bawaan (`POST /api/demo/start`) untuk langsung menguji skenario multi-order live di peta.
- **Android Jetpack Compose (`android/`)**
  - Tersinkronisasi dengan API v2 (`port 3000`), Light/Dark theme toggle, multi-order switcher + polyline canvas, analitik `status_breakdown` & top merchant, serta Android Share Intent (`Share via GARP`).

## Jalankan Lokal

```bash
# Node.js >= 22.5 (tanpa npm install)
node server.mjs
# http://localhost:3000
```

Jalankan unit & integration tests:

```bash
npm test
```

## Jalankan dengan Docker

```bash
docker compose up -d --build
```

## Endpoint API

| Method | Path | Keterangan |
|---|---|---|
| `GET` | `/health` | Health check |
| `GET` | `/api/orders` | Daftar semua pesanan (terbaru dulu) |
| `GET` | `/api/orders/:id` | Detail satu pesanan + log `events` |
| `POST` | `/api/orders` | Tambah 1 atau banyak link Grab (`{"link": "..."}`) |
| `POST` | `/api/orders/:id/refresh` | Poll ulang langsung satu pesanan |
| `DELETE` | `/api/orders/:id` | Hapus pesanan |
| `GET` | `/api/stats` | Statistik WIB (`today_count`, `daily`, `top_merchants`, `status_breakdown`, `avg_eta_seconds`) |
| `GET` | `/api/stream` | Unified SSE untuk semua pesanan & statistik |
| `GET` | `/api/orders/:id/stream` | SSE per-order (kompatibilitas) |
| `POST` | `/api/demo/start` | Mulai simulasi 3 order aktif bersamaan |
| `POST` | `/api/demo/clear` | Hapus semua order simulasi |
