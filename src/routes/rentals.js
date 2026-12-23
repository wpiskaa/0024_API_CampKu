const express = require('express');
const { pool, withTransaction } = require('../db');
const { HttpError, asyncHandler, toInt, likePattern } = require('../utils/http');
const { authenticate, adminOnly } = require('../middleware/auth');
const { photoUpload, removeFile } = require('../middleware/upload');
const {
  todayStr, addDaysStr, rentalDays, validateDates, calcTotal, calcLateFee, decorateRental,
} = require('../utils/rental');

const router = express.Router();
router.use(authenticate);

const SELECT = `SELECT r.id, r.customer_id, c.name AS customer_name, c.phone AS customer_phone,
                       r.equipment_id, e.name AS equipment_name, e.daily_price,
                       e.photo_path AS equipment_photo,
                       r.processed_by, u.name AS processed_by_name,
                       r.quantity, r.rent_date, r.due_date, r.return_date,
                       r.total_price, r.discount_percent, r.bonus_days, r.late_fee, r.status,
                       r.booking_verified, r.pickup_photo_path, r.return_photo_path
                  FROM rentals r
                  JOIN customers c ON c.id = r.customer_id
                  JOIN equipments e ON e.id = r.equipment_id
             LEFT JOIN users u ON u.id = r.processed_by`;

const STATUSES = ['dipesan', 'disewa', 'dikembalikan'];

/** Mengambil sewa; penyewa hanya boleh melihat miliknya sendiri. */
async function findOr404(id, user, conn = pool, options = {}) {
  const [rows] = await conn.query(`${SELECT} WHERE r.id = ?`, [id]);
  const row = rows[0];
  if (!row) throw new HttpError(404, 'Penyewaan tidak ditemukan');
  if (user && user.role !== 'admin') {
    const [own] = await conn.query('SELECT 1 FROM customers WHERE id = ? AND user_id = ?', [row.customer_id, user.id]);
    if (!own.length) throw new HttpError(403, 'Anda hanya dapat melihat penyewaan milik Anda sendiri');
  }
  const hideUnverifiedCode = Boolean(user && user.role === 'admin' && !options.revealCode);
  return decorateRental(row, { hideUnverifiedCode });
}

/** Validasi input form sewa (FR-13) dan hitung biaya (FR-09). */
async function parseRental(req) {
  const b = req.body;
  const equipmentId = toInt(b.equipment_id);
  const quantity = toInt(b.quantity);
  if (equipmentId === null || equipmentId <= 0) throw new HttpError(400, 'Alat wajib dipilih');
  if (quantity === null || quantity < 1) throw new HttpError(400, 'Jumlah minimal 1');
  validateDates(b.rent_date, b.due_date);

  // Admin memilih pelanggan; penyewa otomatis untuk dirinya sendiri
  let customerId;
  if (req.user.role === 'admin') {
    customerId = toInt(b.customer_id);
    if (customerId === null || customerId <= 0) throw new HttpError(400, 'Pelanggan wajib dipilih');
    const [c] = await pool.query('SELECT id FROM customers WHERE id = ?', [customerId]);
    if (!c.length) throw new HttpError(400, 'Pelanggan tidak ditemukan');
  } else {
    const [c] = await pool.query('SELECT id FROM customers WHERE user_id = ?', [req.user.id]);
    if (c.length) {
      customerId = c[0].id;
    } else {
      const [u] = await pool.query('SELECT name FROM users WHERE id = ?', [req.user.id]);
      const [ins] = await pool.query('INSERT INTO customers (user_id, name, phone) VALUES (?, ?, ?)', [
        req.user.id, u[0] ? u[0].name : 'Penyewa', '-',
      ]);
      customerId = ins.insertId;
    }
  }

  const [eq] = await pool.query('SELECT id, name, daily_price, stock FROM equipments WHERE id = ?', [equipmentId]);
  if (!eq.length) throw new HttpError(400, 'Alat tidak ditemukan');
  if (quantity > eq[0].stock) {
    throw new HttpError(400, `Stok ${eq[0].name} tidak cukup (tersedia ${eq[0].stock})`);
  }

  const baseTotal = calcTotal(b.rent_date, b.due_date, eq[0].daily_price, quantity);
  if (baseTotal > 2_000_000_000) {
    throw new HttpError(400, 'Total biaya sewa melebihi batas maksimum yang diizinkan');
  }
  let finalDueDate = b.due_date;
  let bonusDays = 0;
  let discountPercent = 0;
  if (req.user.role === 'admin') {
    if (Boolean(b.bonus_day)) {
      if (rentalDays(b.rent_date, b.due_date) < 2) {
        throw new HttpError(400, 'Promo bonus +1 hari hanya berlaku untuk sewa minimal 2 hari');
      }
      finalDueDate = addDaysStr(b.due_date, 1);
      bonusDays = 1;
    }
    if (b.discount_percent !== undefined && b.discount_percent !== null && b.discount_percent !== '') {
      const dp = toInt(b.discount_percent);
      if (dp === null || dp < 0 || dp > 100) {
        throw new HttpError(400, 'Diskon harus berupa angka antara 0 sampai 100%');
      }
      discountPercent = dp;
    }
  }
  const discountAmount = Math.round((baseTotal * discountPercent) / 100);
  const finalTotal = Math.max(0, baseTotal - discountAmount);

  return {
    customerId, equipmentId, quantity,
    rentDate: b.rent_date, dueDate: finalDueDate,
    total: finalTotal, discountPercent, bonusDays,
  };
}

// Daftar + cari (nama pelanggan / nama alat) + filter status (termasuk "terlambat")
router.get('/', asyncHandler(async (req, res) => {
  const where = [];
  const params = [];

  if (req.user.role !== 'admin') {
    where.push('c.user_id = ?');
    params.push(req.user.id);
  }
  const search = String(req.query.search || '').trim();
  if (search) {
    where.push("(c.name LIKE ? OR e.name LIKE ? OR CONCAT('CK-', REPLACE(r.rent_date, '-', ''), '-', LPAD(r.id, 4, '0')) LIKE ? OR CAST(r.id AS CHAR) = ?)");
    const numericId = search.replace(/^#/, '').replace(/^0+/, '') || search;
    params.push(likePattern(search), likePattern(search), likePattern(search), numericId);
  }
  const status = String(req.query.status || '').trim().toLowerCase();
  if (status === 'terlambat') {
    where.push("r.status = 'disewa' AND r.due_date < ?");
    params.push(todayStr());
  } else if (status) {
    if (!STATUSES.includes(status)) throw new HttpError(400, 'Status tidak valid');
    where.push('r.status = ?');
    params.push(status);
  }

  const sql = `${SELECT}${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY r.id DESC`;
  const [rows] = await pool.query(sql, params);
  const hideUnverifiedCode = req.user.role === 'admin';
  res.json(rows.map((row) => decorateRental(row, { hideUnverifiedCode })));
}));

// Cari / verifikasi penyewaan langsung berdasarkan Kode Booking (mis. CK-20261125-0005 atau 5)
router.get('/code/:code', asyncHandler(async (req, res) => {
  const raw = String(req.params.code || '').trim().toUpperCase();
  if (!raw) throw new HttpError(400, 'Kode booking wajib diisi');
  const match = raw.match(/(\d+)$/);
  if (!match) throw new HttpError(404, 'Format kode booking tidak dikenali');
  const id = toInt(match[1]);
  if (id === null || id <= 0) throw new HttpError(404, 'Kode booking tidak ditemukan');
  const rental = await findOr404(id, req.user, pool, { revealCode: true });
  if (raw.startsWith('CK-') && rental.booking_code !== raw) {
    throw new HttpError(404, 'Kode booking tidak cocok dengan data penyewaan');
  }
  res.json(rental);
}));

router.get('/:id', asyncHandler(async (req, res) => {
  res.json(await findOr404(toInt(req.params.id), req.user));
}));

// Buat penyewaan (Admin & Penyewa). Status awal selalu "dipesan".
// Input manual oleh Admin/Kasir otomatis booking_verified = 1; pesanan Penyewa dari app = 0 (wajib verifikasi QR/Kode Booking).
router.post('/', asyncHandler(async (req, res) => {
  const d = await parseRental(req);
  const isAdmin = req.user.role === 'admin';
  const processedBy = isAdmin ? req.user.id : null;
  const bookingVerified = isAdmin ? 1 : 0;
  const [r] = await pool.query(
    `INSERT INTO rentals (customer_id, equipment_id, processed_by, quantity, rent_date, due_date, total_price, discount_percent, bonus_days, status, booking_verified)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'dipesan', ?)`,
    [d.customerId, d.equipmentId, processedBy, d.quantity, d.rentDate, d.dueDate, d.total, d.discountPercent, d.bonusDays, bookingVerified]
  );
  res.status(201).json(await findOr404(r.insertId, req.user));
}));

// Ubah data penyewaan (Admin) - hanya selama masih "dipesan" agar stok tetap konsisten
router.put('/:id', adminOnly, asyncHandler(async (req, res) => {
  const id = toInt(req.params.id);
  const current = await findOr404(id, req.user);
  if (current.status !== 'dipesan') {
    throw new HttpError(400, 'Hanya penyewaan berstatus Dipesan yang dapat diubah');
  }
  const d = await parseRental(req);
  await pool.query(
    `UPDATE rentals SET customer_id = ?, equipment_id = ?, quantity = ?, rent_date = ?, due_date = ?,
            total_price = ?, discount_percent = ?, bonus_days = ? WHERE id = ?`,
    [d.customerId, d.equipmentId, d.quantity, d.rentDate, d.dueDate, d.total, d.discountPercent, d.bonusDays, id]
  );
  res.json(await findOr404(id, req.user));
}));

// FR-10, FR-11, FR-12: ubah status -> stok otomatis + hitung denda
router.patch('/:id/status', adminOnly, asyncHandler(async (req, res) => {
  const id = toInt(req.params.id);
  const next = String(req.body.status || '').toLowerCase();
  if (!['disewa', 'dikembalikan'].includes(next)) {
    throw new HttpError(400, 'Status harus "disewa" atau "dikembalikan"');
  }

  await withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT * FROM rentals WHERE id = ? FOR UPDATE', [id]);
    const rental = rows[0];
    if (!rental) throw new HttpError(404, 'Penyewaan tidak ditemukan');

    const [eqRows] = await conn.query('SELECT * FROM equipments WHERE id = ? FOR UPDATE', [rental.equipment_id]);
    const equipment = eqRows[0];

    if (next === 'disewa') {
      if (rental.status !== 'dipesan') throw new HttpError(400, 'Hanya penyewaan berstatus Dipesan yang dapat disewakan');
      if (!rental.booking_verified) {
        throw new HttpError(400, 'Wajib verifikasi QR / Kode Booking penyewa terlebih dahulu sebelum melanjutkan transaksi');
      }
      if (!rental.pickup_photo_path) {
        throw new HttpError(400, 'Wajib mengunggah foto kondisi alat sebelum disewa terlebih dahulu');
      }
      if (rental.quantity > equipment.stock) {
        throw new HttpError(400, `Stok ${equipment.name} tidak cukup (tersedia ${equipment.stock})`);
      }
      await conn.query('UPDATE equipments SET stock = stock - ? WHERE id = ?', [rental.quantity, equipment.id]);
      await conn.query("UPDATE rentals SET status = 'disewa', processed_by = ? WHERE id = ?", [req.user.id, id]);
    } else {
      if (rental.status !== 'disewa') throw new HttpError(400, 'Hanya penyewaan berstatus Disewa yang dapat dikembalikan');
      if (!rental.return_photo_path) {
        throw new HttpError(400, 'Wajib mengunggah foto kondisi alat setelah disewa (saat dikembalikan) terlebih dahulu');
      }
      const returnDate = todayStr();
      const lateFee = calcLateFee(rental.due_date, returnDate, equipment.daily_price, rental.quantity);
      await conn.query('UPDATE equipments SET stock = stock + ? WHERE id = ?', [rental.quantity, equipment.id]);
      await conn.query(
        "UPDATE rentals SET status = 'dikembalikan', return_date = ?, late_fee = ?, processed_by = ? WHERE id = ?",
        [returnDate, lateFee, req.user.id, id]
      );
    }
  });

  res.json(await findOr404(id, req.user));
}));

// Verifikasi QR / Kode Booking oleh Kasir/Admin (memverifikasi seluruh barang penyewa pada tanggal sewa yang sama)
router.post('/:id/verify-booking', adminOnly, asyncHandler(async (req, res) => {
  const id = toInt(req.params.id);
  const current = await findOr404(id, req.user);
  if (current.status !== 'dipesan') {
    throw new HttpError(400, 'Hanya penyewaan berstatus Dipesan yang memerlukan verifikasi kode booking');
  }
  const rawCode = String(req.body.booking_code || '').trim().toUpperCase();
  if (!rawCode) {
    throw new HttpError(400, 'Kode booking wajib dimasukkan atau dipindai melalui QR');
  }

  // Cocokkan dengan salah satu kode booking milik pelanggan tersebut pada tanggal sewa yang sama
  const [sameDayRows] = await pool.query(
    `${SELECT} WHERE r.customer_id = ? AND r.rent_date = ? AND r.status = 'dipesan'`,
    [current.customer_id, current.rent_date]
  );
  const sameDay = sameDayRows.map(decorateRental);
  const matched = sameDay.some((r) =>
    r.booking_code === rawCode || String(r.id) === rawCode.replace(/^#/, '').replace(/^0+/, '')
  );
  if (!matched) {
    throw new HttpError(400, `Kode booking "${rawCode}" tidak cocok dengan pesanan ini`);
  }

  await pool.query(
    "UPDATE rentals SET booking_verified = 1, processed_by = COALESCE(processed_by, ?) WHERE customer_id = ? AND rent_date = ? AND status = 'dipesan'",
    [req.user.id, current.customer_id, current.rent_date]
  );
  res.json(await findOr404(id, req.user));
}));

// Promo Admin: sewa minimal 2 hari dapat bonus +1 hari gratis (tanpa menambah total_price)
router.post('/:id/bonus-day', adminOnly, asyncHandler(async (req, res) => {
  const id = toInt(req.params.id);
  const current = await findOr404(id, req.user);
  if (current.status === 'dikembalikan') {
    throw new HttpError(400, 'Penyewaan yang sudah dikembalikan tidak dapat diberi bonus hari');
  }
  if (current.days < 2) {
    throw new HttpError(400, 'Promo bonus +1 hari hanya berlaku untuk sewa minimal 2 hari');
  }
  if (current.bonus_days > 0) {
    throw new HttpError(400, 'Penyewaan ini sudah mendapatkan bonus +1 hari');
  }
  const newDueDate = addDaysStr(current.due_date, 1);
  await pool.query('UPDATE rentals SET due_date = ?, bonus_days = ?, processed_by = ? WHERE id = ?', [
    newDueDate, current.bonus_days + 1, req.user.id, id,
  ]);
  res.json(await findOr404(id, req.user));
}));

// Sistem Diskon Admin: menerapkan potongan diskon 0-100% pada total biaya sewa
router.post('/:id/discount', adminOnly, asyncHandler(async (req, res) => {
  const id = toInt(req.params.id);
  const current = await findOr404(id, req.user);
  if (current.status === 'dikembalikan') {
    throw new HttpError(400, 'Penyewaan yang sudah dikembalikan tidak dapat diberi diskon');
  }
  const dp = toInt(req.body.discount_percent);
  if (dp === null || dp < 0 || dp > 100) {
    throw new HttpError(400, 'Diskon harus berupa angka antara 0 sampai 100%');
  }
  const payableDays = Math.max(1, current.days - (current.bonus_days || 0));
  const baseTotal = payableDays * current.daily_price * current.quantity;
  const discountAmount = Math.round((baseTotal * dp) / 100);
  const newTotal = Math.max(0, baseTotal - discountAmount);
  await pool.query(
    'UPDATE rentals SET discount_percent = ?, total_price = ?, processed_by = ? WHERE id = ?',
    [dp, newTotal, req.user.id, id]
  );
  res.json(await findOr404(id, req.user));
}));

// Unggah foto kondisi sebelum disewa (Admin, hanya saat status Dipesan dan sudah terverifikasi)
router.post('/:id/pickup-photo', adminOnly, asyncHandler(async (req, res, next) => {
  req.rental = await findOr404(toInt(req.params.id), req.user);
  if (req.rental.status !== 'dipesan') {
    throw new HttpError(400, 'Foto kondisi sebelum disewa hanya dapat diunggah pada status Dipesan');
  }
  if (!req.rental.booking_verified) {
    throw new HttpError(400, 'Wajib verifikasi QR / Kode Booking penyewa terlebih dahulu sebelum mengunggah foto');
  }
  next();
}), photoUpload('pickups'), asyncHandler(async (req, res) => {
  const photoPath = `uploads/pickups/${req.file.filename}`;
  await pool.query('UPDATE rentals SET pickup_photo_path = ? WHERE id = ?', [photoPath, req.rental.id]);
  removeFile(req.rental.pickup_photo_path);
  res.json(await findOr404(req.rental.id, req.user));
}));

// Unggah foto kondisi saat dikembalikan (Admin, hanya saat status Disewa)
router.post('/:id/return-photo', adminOnly, asyncHandler(async (req, res, next) => {
  req.rental = await findOr404(toInt(req.params.id), req.user);
  if (req.rental.status !== 'disewa') {
    throw new HttpError(400, 'Foto kondisi pengembalian hanya dapat diunggah pada status Disewa');
  }
  next();
}), photoUpload('returns'), asyncHandler(async (req, res) => {
  const photoPath = `uploads/returns/${req.file.filename}`;
  await pool.query('UPDATE rentals SET return_photo_path = ? WHERE id = ?', [photoPath, req.rental.id]);
  removeFile(req.rental.return_photo_path);
  res.json(await findOr404(req.rental.id, req.user));
}));

// Hapus penyewaan (Admin). Bila masih "disewa", stok dikembalikan lebih dulu.
router.delete('/:id', adminOnly, asyncHandler(async (req, res) => {
  const id = toInt(req.params.id);
  let pickupPhoto = null;
  let returnPhoto = null;
  await withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT * FROM rentals WHERE id = ? FOR UPDATE', [id]);
    const rental = rows[0];
    if (!rental) throw new HttpError(404, 'Penyewaan tidak ditemukan');
    if (rental.status === 'disewa') {
      await conn.query('UPDATE equipments SET stock = stock + ? WHERE id = ?', [rental.quantity, rental.equipment_id]);
    }
    pickupPhoto = rental.pickup_photo_path;
    returnPhoto = rental.return_photo_path;
    await conn.query('DELETE FROM rentals WHERE id = ?', [id]);
  });
  removeFile(pickupPhoto);
  removeFile(returnPhoto);
  res.json({ message: 'Penyewaan dihapus' });
}));

module.exports = router;

