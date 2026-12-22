'use strict';

/**
 * CRM frontend uchun chegirma API.
 * app.js da: app.use('/api/rewards', parentsActivity.rewardsRouter)
 *
 *   GET   /api/rewards/discounts?validMonth=YYYY-MM   — chegirma olganlar ro'yxati
 *   PATCH /api/rewards/discounts/:id                  — { applied: true|false }
 *   POST  /api/rewards/run                            — { period?: "YYYY-MM" } (faqat ADMIN)
 *   POST  /api/rewards/discounts/:id/congratulate     — { force?: true } guruhlar + kanalga tabriknoma
 *   POST  /api/rewards/congratulate-all               — { validMonth } hali tabriklanmaganlarning barchasi
 *   GET   /api/rewards/student-stats                  — har bir faol o'quvchi: jami/oylik/yillik ball va markaz bo'yicha o'rni
 */

const router = require('express').Router();
const { authenticate, authorize } = require('../middleware/auth');
const logger = require('../config/logger');
const top = require('./services/topReward');
const congrats = require('./services/congrats');
const { currentPeriod, isValidPeriod, periodRange } = require('./utils/time');
const prisma = require('../config/prisma');

router.use(authenticate);

// Har bir faol o'quvchining jami, oylik va yillik bali hamda markaz bo'yicha o'rni (Davomat sahifasi uchun)
router.get('/student-stats', async (req, res, next) => {
  try {
    const period = currentPeriod();
    const { start: monthStart, end: monthEnd } = periodRange(period);
    const yearStart = periodRange(`${period.slice(0, 4)}-01`).start;
    const rows = await prisma.$queryRaw`
      WITH pts AS (
        SELECT a."student_id",
          COALESCE(SUM(a."points") FILTER (WHERE a."created_at" >= (${monthStart.toISOString()}::timestamptz AT TIME ZONE 'UTC')
                                             AND a."created_at" <  (${monthEnd.toISOString()}::timestamptz AT TIME ZONE 'UTC')), 0) AS "m",
          COALESCE(SUM(a."points") FILTER (WHERE a."created_at" >= (${yearStart.toISOString()}::timestamptz AT TIME ZONE 'UTC')), 0) AS "y"
        FROM "achievements" a
        WHERE a."points" > 0
        GROUP BY a."student_id"
      )
      SELECT s."id" AS "studentId", s."total_points" AS "total",
             COALESCE(p."m", 0) AS "monthly", COALESCE(p."y", 0) AS "yearly"
      FROM "students" s
      LEFT JOIN pts p ON p."student_id" = s."id"
      WHERE s."status"::text = 'ACTIVE'
    `;
    const list = rows.map(r => ({ studentId: r.studentId, total: Number(r.total) || 0, monthly: Number(r.monthly) || 0, yearly: Number(r.yearly) || 0 }));
    // Teng ball — teng o'rin (1, 2, 2, 4 ...); 0 ball — o'rin yo'q
    const rank = (key) => {
      const sorted = [...list].filter(x => x[key] > 0).sort((a, b) => b[key] - a[key]);
      const m = new Map();
      sorted.forEach((x, i) => m.set(x.studentId, i > 0 && sorted[i - 1][key] === x[key] ? m.get(sorted[i - 1].studentId) : i + 1));
      return m;
    };
    const rt = rank('total'), rm = rank('monthly'), ry = rank('yearly');
    const data = {};
    list.forEach(x => {
      data[x.studentId] = { ...x, totalRank: rt.get(x.studentId) || null, monthlyRank: rm.get(x.studentId) || null, yearlyRank: ry.get(x.studentId) || null };
    });
    res.json({ success: true, data, period, totalStudents: list.length });
  } catch (err) { next(err); }
});

router.get('/discounts', async (req, res, next) => {
  try {
    const q = String(req.query.validMonth || '');
    const validMonth = isValidPeriod(q) ? q : currentPeriod();
    const data = await top.listDiscounts(validMonth);
    res.json({ success: true, data, validMonth });
  } catch (err) {
    // Jadval hali yaratilmagan bo'lsa ham Dashboard buzilmasin
    if (String(err.message).includes('monthly_discounts')) {
      logger.warn('[top5] monthly_discounts jadvali topilmadi — SQL ni ishga tushiring');
      return res.json({ success: true, data: [], validMonth: currentPeriod(), tableMissing: true });
    }
    next(err);
  }
});

router.patch('/discounts/:id', authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const ok = await top.setApplied(req.params.id, req.body?.applied !== false);
    if (!ok) return res.status(404).json({ success: false, error: 'Yozuv topilmadi' });
    res.json({ success: true });
  } catch (err) { next(err); }
});

function congratsError(err, res, next) {
  if (/congrat/.test(String(err.message))) {
    return res.status(400).json({
      success: false,
      error: "Tabriknoma ustunlari yo'q — bosqich9-migration.sql ni Neon'da ishga tushiring",
    });
  }
  return next(err);
}

router.post('/discounts/:id/congratulate', authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const r = await congrats.congratulate(req.params.id, { force: req.body?.force === true });
    if (r.notFound) return res.status(404).json({ success: false, error: r.error });
    if (r.alreadySent) return res.status(409).json({ success: false, error: r.error, alreadySent: true });
    if (!r.ok) return res.status(502).json({ success: false, error: r.error, data: r });
    res.json({ success: true, data: r });
  } catch (err) { congratsError(err, res, next); }
});

router.post('/congratulate-all', authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const q = String(req.body?.validMonth || '');
    const validMonth = isValidPeriod(q) ? q : currentPeriod();
    const r = await congrats.congratulateAll(validMonth);
    res.json({ success: true, data: r });
  } catch (err) { congratsError(err, res, next); }
});

router.post('/run', authorize('ADMIN'), async (req, res, next) => {
  try {
    const period = req.body?.period;
    if (period && !isValidPeriod(period)) {
      return res.status(400).json({ success: false, error: "Oy formati noto'g'ri (YYYY-MM)" });
    }
    const result = await top.runMonthlyTop(period);
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
});

module.exports = router;
