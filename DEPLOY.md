# Panduan Deployment GARP v2 (`garpy`)

GARP v2 berjalan di **Node.js ≥ 22.5** tanpa `npm install` (zero dependencies: `node:http` + `node:sqlite`), menyimpan data di satu file SQLite (`data/garp.db` mode WAL), dan mendorong update live via **Server-Sent Events (`GET /api/stream`)**.

---

## Opsi 1 — Docker Compose (Paling Disarankan untuk VPS / Home Server)

Pastikan Docker & Docker Compose sudah terpasang.

```bash
git clone https://github.com/kaylaradf/garpy.git
cd garpy
docker compose up -d --build
```

Cek log & status:
```bash
docker compose logs -f
curl http://localhost:3000/health
```

- Data SQLite tersimpan persisten di Docker volume `garp-data` (`/data/garp.db`).
- Ganti port host lewat env: `PORT=8080 docker compose up -d --build`.

---

## Opsi 2 — Bare Node.js + `systemd` (Ubuntu / Debian VPS)

1. Pasang Node.js 22+ (misal via NodeSource atau nvm):
   ```bash
   node -v   # pastikan >= v22.5.0
   ```
2. Clone & jalankan uji cepat:
   ```bash
   git clone https://github.com/kaylaradf/garpy.git /opt/garpy
   cd /opt/garpy
   npm test
   ```
3. Buat file service `/etc/systemd/system/garpy.service`:
   ```ini
   [Unit]
   Description=GARP v2 GrabFood Live Order Tracker
   After=network.target

   [Service]
   Type=simple
   User=www-data
   WorkingDirectory=/opt/garpy
   Environment=HOST=127.0.0.1
   Environment=PORT=3000
   Environment=GARP_DATA_DIR=/opt/garpy/data
   Environment=GARP_POLL_MS=5000
   ExecStart=/usr/bin/node /opt/garpy/server.mjs
   Restart=always
   RestartSec=3

   [Install]
   WantedBy=multi-user.target
   ```
4. Aktifkan service:
   ```bash
   sudo mkdir -p /opt/garpy/data && sudo chown -R www-data:www-data /opt/garpy/data
   sudo systemctl daemon-reload
   sudo systemctl enable --now garpy
   sudo systemctl status garpy
   ```

---

## Opsi 3 — Reverse Proxy HTTPS (Wajib untuk SSE Real-Time!)

Karena `/api/stream` menggunakan **Server-Sent Events (SSE)**, matikan buffering pada reverse proxy agar update posisi driver langsung masuk tanpa delay.

### A. Caddy (HTTPS otomatis paling simpel)
```caddyfile
track.domainkamu.com {
    reverse_proxy 127.0.0.1:3000 {
        flush_interval -1
    }
}
```

### B. Nginx
```nginx
server {
    listen 443 ssl http2;
    server_name track.domainkamu.com;

    location /api/stream {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_cache off;
        chunked_transfer_encoding off;
        proxy_read_timeout 86400s;
    }

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

### C. Cloudflare Tunnel (`cloudflared`) — Tanpa Buka Port VPS
```bash
cloudflared tunnel --url http://127.0.0.1:3000
```
> **Keamanan:** API GARP tidak memakai login bawaan. Jika dipublikasikan ke internet, lindungi domain dengan **Cloudflare Access** (OTP email/Google) atau Basic Auth di Caddy/Nginx.

---

## Opsi 4 — PaaS (Railway / Render / Fly.io)

1. Sambungkan repo GitHub `garpy` ke Railway / Render.
2. Pilih builder **Dockerfile** (otomatis terdeteksi dari `Dockerfile`).
3. Tambahkan **Persistent Volume** mount ke `/data` agar `garp.db` tidak hilang saat redeploy.
4. Set environment variable (opsional):
   - `GARP_DATA_DIR=/data`
   - `GARP_POLL_MS=5000`
   - `PORT` (biasanya otomatis di-inject oleh PaaS — `server.mjs` sudah membaca `process.env.PORT`).

---

## Build & Hubungkan Aplikasi Android (`android/`)

### Opsi A — Download Langsung dari GitHub Actions (Tanpa Android Studio)
1. Buka tab **Actions** → workflow **Build Android APK** di repo `kaylaradf/garpy`.
2. Klik run terbaru (atau klik **Run workflow** untuk trigger manual).
3. Download artifact **`garp-debug-apk`** lalu install `app-debug.apk` di HP Android kamu.

### Opsi B — Build Lokal
1. Buka folder `android/` di **Android Studio** (JDK 17, Android SDK 35).
2. Atau build lewat Gradle:
   ```bash
   cd android
   gradle assembleDebug
   ```
   Hasil APK: `android/app/build/outputs/apk/debug/app-debug.apk`.

### Konfigurasi di HP
- Buka GARP → ketuk ikon **Settings (⚙)** di kanan atas → masukkan URL server deployment kamu (misal `https://track.domainkamu.com` atau `http://192.168.1.10:3000` untuk LAN).
- Dari aplikasi GrabFood, ketuk **Share** → pilih **GARP** agar link order langsung masuk dan mulai dipantau!
