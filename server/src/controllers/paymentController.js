const prisma = require('../config/prisma');

// ==================== TO'LOV XABARI (SMS + Telegram) ====================
const MONTHS_UZ = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
const fmt = (n) => String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const monthWord = (monthFor) => {
  const m = /^(\d{4})-(\d{2})$/.exec(monthFor || '');
  return m ? MONTHS_UZ[Number(m[2]) - 1] : null;
};

/** To'lov xabari matni: to'liq yoki qisman (qoldiq bilan) */
function paymentNoticeText({ studentName, monthFor, amount, paid, due }) {
  const oy = monthWord(monthFor);
  const oyText = oy ? `${oy} oyi` : 'oylik';
  if (due && paid < due) {
    return `Hurmatli ota-ona! Farzandingiz ${studentName} uchun ${oyText} to'lovining ${fmt(amount)} so'mi qabul qilindi. ` +
      `Qoldiq: ${fmt(due - paid)} so'm. ROBOSCHOOL`;
  }
  if (due && paid > amount) {
    return `Hurmatli ota-ona! Farzandingiz ${studentName} uchun ${oyText} to'lovining qolgan ${fmt(amount)} so'mi qabul qilindi. ` +
      `To'lov to'liq yopildi. Rahmat! ROBOSCHOOL`;
  }
  return `Hurmatli ota-ona! Farzandingiz ${studentName} uchun ${oyText} to'lovi ${fmt(amount)} so'm qabul qilindi. Rahmat! ROBOSCHOOL`;
}

/** Fon rejimida: SMS (asosiy raqamga) + Telegram (botga ulangan ota-onalarga). Xato bo'lsa to'lovga ta'sir qilmaydi. */
async function notifyPayment(payment, monthTotal) {
  const logger = require('../config/logger');
  try {
    const student = await prisma.student.findUnique({
      where: { id: payment.studentId },
      select: { fullName: true, parentPhone: true },
    });
    if (!student) return;

    // Shu oy uchun jami to'langan (bo'lib to'lashda qoldiqni ko'rsatish uchun)
    let paid = payment.amount;
    let due = monthTotal || null;
    if (payment.monthFor) {
      const monthPays = await prisma.payment.findMany({
        where: { studentId: payment.studentId, monthFor: payment.monthFor },
        select: { id: true, amount: true, createdAt: true },
      });
      paid = monthPays.reduce((s, p) => s + p.amount, 0);
      if (!due) due = monthState(monthPays, await loadMonthTotals()).due;
    }
    const text = paymentNoticeText({ studentName: student.fullName, monthFor: payment.monthFor, amount: payment.amount, paid, due });

    if (student.parentPhone) {
      const { sendSms } = require('../services/smsService');
      await sendSms(student.parentPhone, text);
    }

    // Telegram: telefon orqali ulangan ota-onalarga (bepul)
    try {
      const state = require('../parents-activity/state');
      if (state.bot) {
        const links = await prisma.$queryRaw`
          SELECT DISTINCT "telegram_id" FROM "parent_links" WHERE "student_id" = ${payment.studentId}`;
        for (const l of links) {
          await state.bot.sendMessage(String(l.telegram_id), `💳 ${text.replace(/ ROBOSCHOOL$/, '')}\n\n🤖 Roboschool o'quv markazi`)
            .catch(() => {});
        }
      }
    } catch (_) { /* Telegram ixtiyoriy */ }
  } catch (err) {
    logger.error("To'lov xabari yuborilmadi", { error: err.message });
  }
}

// ==================== BO'LIB TO'LASH ====================
// payments.month_total — shu oy uchun kelishilgan TO'LIQ summa (bo'lib to'langanda).
// Ustun schema.prisma ga qo'shilmagan: raw SQL orqali ishlatiladi. SQL ishga tushirilmagan
// bo'lsa ham CRM ishlayveradi (bo'lib to'lash shunchaki saqlanmaydi).

/** { paymentId: monthTotal } — faqat month_total kiritilgan to'lovlar */
async function loadMonthTotals() {
  try {
    const rows = await prisma.$queryRaw`
      SELECT "id", "month_total" FROM "payments" WHERE "month_total" IS NOT NULL`;
    const m = new Map();
    rows.forEach(r => m.set(r.id, Number(r.month_total)));
    return m;
  } catch (_) {
    return new Map();
  }
}

/** Bir oy uchun to'lovlar → { paid, due|null } (due — oxirgi kiritilgan to'liq summa) */
function monthState(payments, totals) {
  const paid = payments.reduce((s, p) => s + p.amount, 0);
  let due = null;
  [...payments]
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
    .forEach(p => { if (totals.has(p.id)) due = totals.get(p.id); });
  return { paid, due };
}

exports.getAll = async (req, res, next) => {
  try {
    const payments = await prisma.payment.findMany({
      include: {
        student: {
          select: {
            id: true, fullName: true, groupId: true, parentPhone: true,
            group: {
              select: {
                id: true, name: true,
                course: { select: { id: true, name: true, icon: true, color: true } }
              }
            }
          }
        }
      },
      orderBy: { paymentDate: 'desc' },
    });
    const totals = await loadMonthTotals();
    res.json({
      success: true,
      data: payments.map(p => ({ ...p, monthTotal: totals.has(p.id) ? totals.get(p.id) : null })),
    });
  } catch (err) { next(err); }
};

exports.create = async (req, res, next) => {
  try {
    const { studentId, amount, paymentMethod, monthFor, note, monthTotal, notify } = req.body;
    if (!studentId || !amount) return res.status(400).json({ success: false, error: "O'quvchi va summa kerak" });

    const payment = await prisma.payment.create({
      data: {
        studentId,
        amount: Number(amount),
        paymentMethod: paymentMethod || 'CASH',
        monthFor: monthFor || null,
        note: note || null,
      },
    });

    // Bo'lib to'lash: shu oy uchun to'liq summa (to'lovdan katta bo'lsa yoki oldingi qism bo'lsa)
    const total = Number(monthTotal);
    if (Number.isFinite(total) && total > 0) {
      try {
        await prisma.$executeRaw`UPDATE "payments" SET "month_total" = ${Math.round(total)}::int WHERE "id" = ${payment.id}`;
        payment.monthTotal = Math.round(total);
      } catch (_) { /* ustun yo'q — bosqich13-migration.sql ishga tushirilmagan */ }
    }

    // Balansni yangilash
    await prisma.student.update({
      where: { id: studentId },
      data: { balance: { increment: Number(amount) } },
    });

    // Ota-onaga "to'lov qabul qilindi" xabari (javobni kutdirmaydi)
    if (notify !== false) {
      notifyPayment(payment, payment.monthTotal || null);
    }

    res.status(201).json({ success: true, data: payment });
  } catch (err) { next(err); }
};

exports.delete = async (req, res, next) => {
  try {
    const payment = await prisma.payment.findUnique({ where: { id: req.params.id } });
    if (!payment) return res.status(404).json({ success: false, error: "To'lov topilmadi" });

    // Balansdan qaytarish
    await prisma.student.update({
      where: { id: payment.studentId },
      data: { balance: { decrement: payment.amount } },
    });

    await prisma.payment.delete({ where: { id: req.params.id } });
    res.json({ success: true, message: "To'lov o'chirildi" });
  } catch (err) { next(err); }
};

exports.getStats = async (req, res, next) => {
  try {
    const now = new Date();
    const thisMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const monthStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

    const [totalRevenue, monthlyRevenue, allActive] = await Promise.all([
      prisma.payment.aggregate({ _sum: { amount: true } }),
      prisma.payment.aggregate({
        _sum: { amount: true },
        where: { paymentDate: { gte: thisMonthStart } }
      }),
      prisma.student.findMany({
        where: { status: 'ACTIVE' },
        include: {
          group: { include: { course: true } },
          payments: { where: { monthFor: monthStr } }
        }
      }),
    ]);
    const totals = await loadMonthTotals();

    // Qarzdorlar: bu oy umuman to'lamaganlar + bo'lib to'lab, qoldig'i borlar
    const debtors = [];
    allActive.forEach(s => {
      const price = s.group?.course?.price || 400000;
      if (s.payments.length === 0) {
        debtors.push({ ...s, balance: -price, paidAmount: 0, payments: undefined });
        return;
      }
      const { paid, due } = monthState(s.payments, totals);
      if (due !== null && paid < due) {
        debtors.push({ ...s, balance: -(due - paid), paidAmount: paid, monthTotal: due, partial: true, payments: undefined });
      }
    });

    res.json({
      success: true,
      data: {
        totalRevenue: totalRevenue._sum.amount || 0,
        monthlyRevenue: monthlyRevenue._sum.amount || 0,
        totalDebt: debtors.reduce((s, d) => s + Math.abs(d.balance), 0),
        debtors,
      },
    });
  } catch (err) { next(err); }
};
