# CampKu API - REST API Sistem Rental Alat Camping

Backend REST API untuk aplikasi Android **CampKu** (Sistem Rental Alat Camping) menggunakan **Node.js, Express 5, MySQL (InnoDB), bcrypt, JSON Web Token (JWT), dan Multer**.

- **Mobile Repository**: [`0024_CampKu`](https://github.com/wpiskaa/0024_CampKu)
- **API Repository**: [`0024_API_CampKu`](https://github.com/wpiskaa/0024_API_CampKu)
- **Dokumentasi OpenAPI / Swagger**: [`CampKu_OpenAPI_Swagger.yaml`](CampKu_OpenAPI_Swagger.yaml) (OpenAPI 3.0.3 — dapat dibuka di Swagger Editor atau diimpor ke Postman)

## Struktur Proyek

```
0024_API_CampKu/
├── sql/
│   └── schema.sql            Skema database MySQL (ERD 5 tabel)
├── src/
│   ├── app.js                Konfigurasi Express, CORS, static /uploads, & routing
│   ├── server.js             Entry point server (port 3000)
│   ├── db.js                 Koneksi pool MySQL & helper transaksi (withTransaction)
│   ├── init-db.js            Inisialisasi database, auto-migrasi, akun admin & data contoh
│   ├── middleware/
│   │   ├── auth.js           JWT access/refresh token, authenticate, adminOnly
│   │   ├── error.js          Global error handler ({ "message": "..." })
│   │   └── upload.js         Middleware multer (maks 5 MB, JPG/PNG/WEBP)
│   ├── routes/
│   │   ├── auth.js           Register, Login, Refresh (rotasi), Logout, Profil (GET/PUT /me)
│   │   ├── categories.js     CRUDS Kategori (urutan kategori Lainnya paling akhir)
│   │   ├── equipments.js     CRUDS Alat, 5 Alat Populer, & upload foto alat
│   │   ├── customers.js      CRUDS Pelanggan (khusus Admin)
│   │   ├── rentals.js        CRUDS Sewa, verifikasi QR/kode booking, stok atomik, diskon, bonus, foto & denda
│   │   ├── users.js          CRUDS Pengguna (khusus Admin)
│   │   ├── dashboard.js      Ringkasan Dashboard & Laporan Pendapatan 6 Bulan
│   │   └── notifications.js  Pusat Notifikasi In-App dinamis (Admin & Penyewa)
│   └── utils/
│       ├── http.js           HttpError, asyncHandler, validator input, likePattern
│       └── rental.js         Kalkulasi hari sewa, denda 1 hari penuh, formatBookingCode & anti-leak masking
├── test/
│   └── logic.test.js         Unit test logika biaya, denda, tanggal, terlambat & FR-16
├── uploads/equipments/       Gambar contoh alat camping bawaan
├── CampKu_OpenAPI_Swagger.yaml  Spesifikasi OpenAPI 3.0.3 (Swagger / Postman)
├── .env.example              Contoh konfigurasi environment
└── package.json
```

## Cara Menjalankan

Prasyarat: **Node.js 18+** dan **MySQL 5.7+ / MariaDB 10.4+** (Laragon atau XAMPP).

```bash
npm install
cp .env.example .env      # Windows: copy .env.example .env (sesuaikan DB_PASSWORD bila perlu)
npm run db:init           # membuat database campku, tabel, akun admin awal & data contoh
npm start                 # menjalankan server di http://localhost:3000
```

- **Akun admin awal** (dapat diubah di `.env`): `admin@campku.com` / `admin123`
- **Jalankan unit test**: `npm test` (7/7 tes lulus)

## Desain Database (ERD)

```mermaid
erDiagram
    categories ||--o{ equipments : "punya banyak"
    equipments ||--o{ rentals : "disewa"
    customers  ||--o{ rentals : "menyewa"
    users      ||--o{ rentals : "memproses (admin)"
    users      |o--o| customers : "akun penyewa"

    users { int id PK  string name  string email UK  string password_hash  enum role  string refresh_token  timestamp created_at }
    categories { int id PK  string name UK  string description }
    equipments { int id PK  int category_id FK  string name  int daily_price  int stock  text description  string photo_path }
    customers { int id PK  int user_id FK  string name  string phone  string address  string id_number }
    rentals { int id PK  int customer_id FK  int equipment_id FK  int processed_by FK  int quantity  date rent_date  date due_date  date return_date  int total_price  int discount_percent  int bonus_days  int late_fee  enum status  boolean booking_verified  string pickup_photo_path  string return_photo_path  timestamp created_at }
```

## Daftar Endpoint REST API

Semua endpoint selain `register`, `login`, dan `refresh` wajib menyertakan header `Authorization: Bearer <access token>`. Format error seragam: `{ "message": "..." }`.

| Method | Endpoint | Fungsi | Akses |
|---|---|---|---|
| POST | `/api/auth/register` | Daftar akun penyewa baru + auto-buat data pelanggan | Publik |
| POST | `/api/auth/login` | Login, mengembalikan access token (15m) & refresh token (7h) | Publik |
| POST | `/api/auth/refresh` | Tukar & rotasi refresh token baru (hash SHA-256) | Publik |
| POST | `/api/auth/logout` | Hapus refresh token di server | Login |
| GET | `/api/auth/me` | Data profil akun sendiri | Login |
| PUT | `/api/auth/me` | Ubah profil, kontak, alamat, identitas & password sendiri | Login |
| GET | `/api/equipments?search=&category_id=` | Daftar, cari, dan filter kategori alat | Login |
| GET | `/api/equipments/popular` | Daftar 5 alat paling sering disewa | Login |
| GET | `/api/equipments/:id` | Detail alat | Login |
| POST, PUT, DELETE | `/api/equipments(/:id)` | Tambah, ubah, hapus alat | Admin |
| POST | `/api/equipments/:id/photo` | Unggah foto alat (multipart field `photo`, maks 5 MB) | Admin |
| GET | `/api/categories?search=` | Daftar & cari kategori (`Lainnya` diurutkan terakhir) | Login |
| GET | `/api/categories/:id` | Detail kategori | Login |
| POST, PUT, DELETE | `/api/categories(/:id)` | Tambah, ubah, hapus kategori | Admin |
| GET | `/api/customers?search=` | Daftar & cari pelanggan (nama/HP) | Admin |
| GET | `/api/customers/:id` | Detail pelanggan | Admin |
| POST, PUT, DELETE | `/api/customers(/:id)` | Tambah, ubah, hapus pelanggan | Admin |
| GET | `/api/rentals?search=&status=` | Daftar sewa (Penyewa hanya miliknya; kode belum terverifikasi disamarkan untuk Admin) | Login |
| GET | `/api/rentals/code/:code` | Cari & validasi penyewaan berdasarkan Kode Booking (`CK-...`) | Login |
| GET | `/api/rentals/:id` | Detail sewa | Login |
| POST | `/api/rentals` | Buat penyewaan (`booking_verified = 1` jika Admin, `0` jika Penyewa) | Login |
| PUT | `/api/rentals/:id` | Ubah penyewaan (hanya status `dipesan`) | Admin |
| POST | `/api/rentals/:id/verify-booking` | Verifikasi wajib QR / Kode Booking oleh Kasir/Admin | Admin |
| PATCH | `/api/rentals/:id/status` | Ubah status (`disewa`/`dikembalikan`), stok atomik `FOR UPDATE`, & hitung denda | Admin |
| POST | `/api/rentals/:id/discount` | Terapkan diskon (`0–100%`) pada sewa | Admin |
| POST | `/api/rentals/:id/bonus-day` | Berikan bonus `+1` hari gratis (sewa min. 2 hari) | Admin |
| POST | `/api/rentals/:id/pickup-photo` | Unggah foto kondisi alat sebelum disewa (wajib `dipesan` & terverifikasi) | Admin |
| POST | `/api/rentals/:id/return-photo` | Unggah foto kondisi alat saat dikembalikan (wajib `disewa`) | Admin |
| DELETE | `/api/rentals/:id` | Hapus penyewaan (kembalikan stok otomatis jika `disewa`) | Admin |
| GET | `/api/users?search=` | Daftar & cari pengguna (nama/email) | Admin |
| GET | `/api/users/:id` | Detail pengguna | Admin |
| POST, PUT, DELETE | `/api/users(/:id)` | Tambah, ubah, hapus pengguna (proteksi akun sendiri) | Admin |
| GET | `/api/dashboard` | Ringkasan dashboard operasional | Admin |
| GET | `/api/dashboard/reports` | Laporan pendapatan, grafik 6 bulan & 5 alat paling menguntungkan | Admin |
| GET | `/api/notifications` | Notifikasi in-app dinamis untuk Admin & Penyewa | Login |

## Keamanan & Validasi

- Password di-hash menggunakan **bcrypt (cost 10)**; refresh token disimpan dalam bentuk hash **SHA-256** dan dirotasi setiap pemakaian serta dikosongkan saat logout atau ganti password.
- Seluruh endpoint dilindungi middleware `authenticate` (JWT) dan `adminOnly` (RBAC). Penyewa terisolasi hanya pada data penyewaannya sendiri.
- Perubahan stok berjalan dalam transaksi MySQL (`SELECT ... FOR UPDATE`) untuk mencegah race condition dan stok negatif.
- Seluruh query SQL memakai parameterized query (aman dari SQL injection).
- Kode booking (`CK-...`) disamarkan (`null`) pada daftar, detail, dan notifikasi Admin selama pesanan aplikasi belum diverifikasi.

## Progres Mingguan API (Pertemuan 9 – Pertemuan 16)

Berikut adalah linimasa pengembangan **CampKu REST API** berdasarkan riwayat Git commit:

### Pertemuan 9 — Setup Backend, Skema ERD & Autentikasi JWT
- **Inisialisasi Repo, Database & Express** (`1a5454b`, `185cf1e`, `7047a83`): Setup `.gitignore`, skema MySQL 5 tabel (`sql/schema.sql`), serta konfigurasi Express & koneksi pool MySQL (`db.js`).
- **Autentikasi JWT, RBAC & Seed Awal** (`f92577c`, `d209e1a`, `a9142de`, `75b989d`): Middleware JWT & otorisasi peran (`adminOnly`), endpoint Register/Login/Refresh Token (rotasi SHA-256), skrip `init-db.js`, serta routing utama `app.js` dan `server.js`.

### Pertemuan 10 — Fondasi Validasi & Kesiapan Integrasi Klien
- **Standardisasi Error & Sesi API** (`f92577c`, `d209e1a`, `75b989d`): Konsistensi respons `{ "message": "..." }`, mekanisme HTTP 401 untuk refresh token otomatis `AuthInterceptor`, dan dukungan koneksi lintas perangkat (Emulator, USB, LAN).

### Pertemuan 11 — Endpoint CRUDS Kategori, Alat & Upload Foto
- **CRUDS Kategori & Alat + Multer** (`c22729b`, `3a49a6f`): Implementasi endpoint CRUDS Kategori (`categories.js`), CRUDS Alat + 5 Alat Populer (`equipments.js`), serta middleware unggah foto `multer` (`uploads/equipments`, maks 5 MB, JPG/PNG/WEBP).

### Pertemuan 12 — Endpoint CRUDS Pelanggan & Pengguna (Admin)
- **CRUDS Pelanggan & Pengguna** (`f186500`, `93b2edd`): Implementasi endpoint CRUDS Pelanggan (`customers.js`) dan CRUDS Pengguna (`users.js`) khusus Admin dengan proteksi perubahan peran/penghapusan akun sendiri.

### Pertemuan 13 — Endpoint CRUDS Penyewaan, Stok Otomatis, Denda & Dashboard
- **Logika Sewa, Transaksi Stok & Unit Test** (`a22e29b`, `ca43cab`, `bc0e418`, `8934c5a`): Utilitas perhitungan biaya & denda (`utils/rental.js`), endpoint CRUDS Penyewaan dengan transaksi stok `FOR UPDATE` + foto pengembalian, endpoint Dashboard Admin (`dashboard.js`), serta unit test `test/logic.test.js`.

### Pertemuan 14 — Profil, Diskon, Bonus Hari, Foto Pickup & Denda 1 Hari Penuh
- **Peningkatan Profil, Promo & Tarif Denda** (`086c9cf`, `3a83412`, `91d50e8`, `7eeb255`): Endpoint ubah profil & password (`PUT /api/auth/me`), sistem Diskon `0–100%` (`POST /:id/discount`) & Bonus `+1 hari` (`POST /:id/bonus-day`), wajib foto kondisi sebelum disewa (`pickup-photo`), dan penyesuaian tarif denda keterlambatan menjadi 1 hari sewa penuh.

### Pertemuan 15 — Kode Booking QR, Laporan 6 Bulan, Notifikasi & Verifikasi Wajib
- **Booking Code, Laporan Pendapatan & Notifikasi** (`135d7b6`, `618e3c8`, `13b589f`): Endpoint pencarian kode booking (`GET /api/rentals/code/:code`), Laporan Pendapatan & grafik 6 bulan (`GET /api/dashboard/reports`), urutan kategori `Lainnya` di posisi akhir, dan Pusat Notifikasi In-App (`GET /api/notifications`).
- **Verifikasi Wajib QR & Penyamaran Kode** (`5f633c1`, `90e1d54`): Penambahan kolom `booking_verified`, endpoint `POST /api/rentals/:id/verify-booking` (verifikasi wajib pesanan aplikasi, input manual kasir otomatis terverifikasi), serta penyamaran `booking_code` untuk Admin sebelum verifikasi.

### Pertemuan 16 — Seed Kategori Lainnya, Audit Validasi & Pengujian E2E Penuh
- **Kategori Lainnya & Pengetatan Validasi Menyeluruh** (`d1292fb`, `3556869`): Penambahan otomatis kategori `Lainnya` pada `init-db.js`, penutupan kebocoran `booking_code` di `notifications.js`, guard status & verifikasi pada `pickup-photo`/`return-photo`, batas panjang `address ≤ 255`, reset `refresh_token` saat ganti password, batas aman harga/stok/total, unit test FR-16 (`7/7` lulus), serta pengujian live E2E penuh (`14/14` lulus).
