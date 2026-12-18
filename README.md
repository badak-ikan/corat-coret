# CoratCoret

Aplikasi web multiplayer real-time **gambar dan tebak** bergaya buku sketsa dengan kamera & mikrofon WebRTC, siap di-deploy ke **Netlify** (frontend), **Render / Railway** (backend Socket.IO), dan **Neon / Supabase** (PostgreSQL).

## Struktur Folder

- `db/` — Skema PostgreSQL (`schema.sql`) dan data kata bahasa Indonesia (`seed.sql`).
- `backend/` — Server Node.js, Express, Socket.IO, dan `pg` dengan dukungan SSL cloud PostgreSQL.
- `frontend/` — Aplikasi web statis (HTML, CSS, Tailwind CDN, Font Awesome, Socket.IO client, dan WebRTC mesh).

## Environment Variables (`backend/.env`)

| Variabel | Wajib | Keterangan |
| --- | --- | --- |
| `DATABASE_URL` | Ya | Connection string PostgreSQL dari Neon atau Supabase (gunakan `?sslmode=require` untuk cloud). |
| `PORT` | Tidak | Port HTTP/Socket.IO server (default `3001`; Render/Railway otomatis mengisi ini). |
| `ALLOWED_ORIGINS` | Ya | Daftar origin frontend yang diizinkan oleh CORS Express & Socket.IO, dipisahkan koma (mis. `http://localhost:5500,https://coratcoret.netlify.app`). |

## Menjalankan Secara Lokal

### 1. Siapkan Database PostgreSQL (Neon / Supabase / Lokal)

Jalankan skema dan seed secara berurutan:

```bash
psql "$DATABASE_URL" -f db/schema.sql
psql "$DATABASE_URL" -f db/seed.sql
```

*(Di Neon Console / Supabase SQL Editor, kamu juga dapat menyalin dan menjalankan isi `db/schema.sql` lalu `db/seed.sql`.)*

### 2. Jalankan Backend

```bash
cd backend
cp .env.example .env
# Edit .env dan isi DATABASE_URL serta ALLOWED_ORIGINS
npm install
npm start
```

Cek kesehatan server melalui browser atau curl:

- `http://localhost:3001/health`
- `http://localhost:3001/health?db=1`

### 3. Jalankan Frontend

Folder `frontend/` berisi file statis murni tanpa build step. Kamu bisa membukanya dengan static server apa pun, misalnya:

```bash
cd frontend
npx serve -l 5500 .
```

Lalu buka `http://localhost:5500` di browser (pastikan `http://localhost:5500` tercantum di `ALLOWED_ORIGINS` pada `backend/.env`).

## Panduan Deploy Singkat

1. **Database (Neon / Supabase):** Buat project PostgreSQL baru, lalu jalankan `db/schema.sql` dan `db/seed.sql`.
2. **Backend (Render / Railway):** Deploy folder `backend/`, atur `DATABASE_URL`, `ALLOWED_ORIGINS`, dan start command `npm start`.
3. **Frontend (Netlify):** Update `BACKEND_URL` di `frontend/config.js` ke URL backend Render/Railway kamu, lalu drag-and-drop atau hubungkan folder `frontend/` ke Netlify.
