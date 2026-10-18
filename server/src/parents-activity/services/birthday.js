'use strict';

/**
 * TUG'ILGAN KUN tabrigi.
 *
 * Har kuni (08:30 dan boshlab) bugun tug'ilgan kuni bo'lgan FAOL o'quvchilar topiladi va
 * o'quvchi rasmi + tabrik matni:
 *   - barcha ota-onalar Telegram guruhlariga,
 *   - Roboschool kanaliga yuboriladi.
 * Bitta o'quvchi bir yilda faqat BIR MARTA tabriklanadi (birthday_announcements jadvali).
 * 29-fevralda tug'ilganlar kabisa bo'lmagan yili 28-fevralda tabriklanadi.
 */

const prisma = require('../../config/prisma');
const state = require('../state');
const config = require('../config');
const avatar = require('./avatar');
const announce = require('./announce');
const { escapeHtml } = require('./notification');

const TZ_OFFSET_MS = 5 * 60 * 60 * 1000; // Toshkent

/** Toshkent bo'yicha bugungi { year, month, day }. */
function todayTashkent(now = new Date()) {
  const t = new Date(now.getTime() + TZ_OFFSET_MS);
  return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() };
}

function isLeap(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/**
 * Tug'ilgan sanadan bugungi yosh.
 * CRM sanani UTC yarim tunda saqlaydi; Toshkent yarim tunida saqlangan bo'lsa ham
 * (+5 soat) to'g'ri kun chiqadi — SQL da ham xuddi shunday.
 */
function ageOn(birthDate, today) {
  const b = new Date(new Date(birthDate).getTime() + TZ_OFFSET_MS);
  let age = today.year - b.getUTCFullYear();
  const bm = b.getUTCMonth() + 1;
  const bd = b.getUTCDate();
  if (today.month < bm || (today.month === bm && today.day < bd)) age -= 1;
  return age;
}

/** Bugun tug'ilgan kuni bo'lgan faol o'quvchilar. */
async function findToday(now = new Date()) {
  const t = todayTashkent(now);
  // 28-fevral, kabisa bo'lmagan yil — 29-fevralda tug'ilganlar ham
  const includeFeb29 = t.month === 2 && t.day === 28 && !isLeap(t.year);
  const rows = await prisma.$queryRaw`
    SELECT s."id", s."full_name" AS "fullName", s."avatar", s."birth_date" AS "birthDate",
           g."name" AS "groupName"
    FROM "students" s
    LEFT JOIN "groups" g ON g."id" = s."group_id"
    WHERE s."status"::text = 'ACTIVE'
      AND s."birth_date" IS NOT NULL
      AND (
        (EXTRACT(MONTH FROM s."birth_date" + INTERVAL '5 hours') = ${t.month}::int AND EXTRACT(DAY FROM s."birth_date" + INTERVAL '5 hours') = ${t.day}::int)
        OR (${includeFeb29}::boolean AND EXTRACT(MONTH FROM s."birth_date" + INTERVAL '5 hours') = 2 AND EXTRACT(DAY FROM s."birth_date" + INTERVAL '5 hours') = 29)
      )
    ORDER BY s."full_name"
  `;
  return rows.map((r) => ({ ...r, age: ageOn(r.birthDate, t) }));
}

/** Keyingi N kundagi tug'ilgan kunlar (admin buyrug'i uchun). */
async function findUpcoming(days = 7, now = new Date()) {
  const list = [];
  for (let i = 0; i <= days; i += 1) {
    const d = new Date(now.getTime() + i * 24 * 60 * 60 * 1000);
    const t = todayTashkent(d);
    const found = await findToday(d);
    found.forEach((s) => list.push({ ...s, inDays: i, date: `${String(t.day).padStart(2, '0')}.${String(t.month).padStart(2, '0')}` }));
  }
  return list;
}

function yoshga(age) {
  return Number.isFinite(age) && age > 0 && age < 100 ? `${age} yoshga` : null;
}

/** Tabrik matni (rasm ostidagi caption, 1024 belgidan oshmaydi). */
function birthdayCaption(s) {
  const y = yoshga(s.age);
  const text =
    `🎂🎉 <b>TUG'ILGAN KUNING BILAN!</b> 🎉🎂\n\n` +
    `Bugun Roboschool o'quvchisi\n👤 <b>${escapeHtml(s.fullName)}</b>` +
    (s.groupName ? ` <i>(${escapeHtml(s.groupName)})</i>` : '') +
    (y ? `\n🎈 <b>${y}</b> to'ldi!` : ' tug\'ilgan kunini nishonlamoqda!') +
    `\n\n` +
    `🌟 Senga mustahkam sog'liq, quvonchli kunlar va bilim cho'qqilarini zabt etishni tilaymiz! ` +
    `Har bir yangi yosh — yangi robot, yangi loyiha va yangi g'alabalar bo'lsin! 🤖🚀\n\n` +
    `🎁 Roboschool jamoasi seni chin qalbdan tabriklaydi! 💐\n\n` +
    `👏 Siz ham tabriklab, reaksiya yoki izoh qoldiring!\n\n` +
    `<i>Roboschool o'quv markazi</i> 🤖📚`;
  return text.length <= 1024 ? text : text.slice(0, 1023);
}

function photoSource(av) {
  const fileId = avatar.fileIdOf(av);
  if (fileId) return fileId;
  if (/^https:\/\//i.test(av || '')) return av;
  return null;
}

async function sendTo(chatId, s, text) {
  const { bot, logger } = state;
  const photo = photoSource(s.avatar);
  if (photo) {
    try {
      return await bot.sendPhoto(chatId, photo, { caption: text, parse_mode: 'HTML' });
    } catch (err) {
      logger.warn('[birthday] rasm yuborilmadi, matn yuborilmoqda', { chatId, error: err.message });
    }
  }
  return bot.sendMessage(chatId, text, { parse_mode: 'HTML', disable_web_page_preview: true });
}

/** Bugungi tug'ilgan kunlarni e'lon qiladi (takrorlanmaydi). */
async function runBirthdays(now = new Date()) {
  const { bot, logger } = state;
  if (!bot) return { announced: 0, students: [] };

  const t = todayTashkent(now);
  const list = await findToday(now);
  const result = { announced: 0, students: [], groupsSent: 0, channelSent: 0, channelError: null };
  if (!list.length) return result;

  const chats = await announce.targetChats(null, { all: true });

  for (const s of list) {
    // Avval band qilamiz — shu yil uchun ikkinchi marta chiqmasin
    const claimed = await prisma.$queryRaw`
      INSERT INTO "birthday_announcements" ("student_id", "year")
      VALUES (${s.id}, ${t.year}::int)
      ON CONFLICT DO NOTHING RETURNING "student_id"
    `;
    if (!claimed.length) continue;

    const text = birthdayCaption(s);
    let sentAny = false;

    for (const chatId of chats) {
      try {
        const sent = await sendTo(chatId, s, text);
        // O'quvchi o'z tabrigiga reaksiya qo'ysa — ota-ona faolligi hisoblanmaydi
        await announce.rememberMessage(chatId, sent?.message_id, s.id);
        result.groupsSent += 1;
        sentAny = true;
      } catch (err) {
        logger.warn('[birthday] guruhga yuborilmadi', { chatId, error: err.message });
      }
      await new Promise((r) => setTimeout(r, 300));
    }

    if (config.congratsChannel) {
      try {
        await sendTo(config.congratsChannel, s, text);
        result.channelSent += 1;
        sentAny = true;
      } catch (err) {
        result.channelError = err.message;
        logger.warn('[birthday] kanalga yuborilmadi', { channel: config.congratsChannel, error: err.message });
      }
    }

    if (sentAny) {
      result.announced += 1;
      result.students.push(s.fullName);
    } else {
      // Hech qayerga ketmadi — keyingi urinishda qayta yuborilsin
      await prisma.$executeRaw`
        DELETE FROM "birthday_announcements" WHERE "student_id" = ${s.id} AND "year" = ${t.year}::int
      `;
    }
  }

  if (result.announced) {
    logger.info('[birthday] tabriklandi', result);
    try {
      await bot.sendMessage(
        String(config.adminChatId),
        `🎂 <b>Bugungi tug'ilgan kunlar tabriklandi:</b>\n` +
          result.students.map((n) => `• ${escapeHtml(n)}`).join('\n') +
          `\n\n✉️ Guruhlar: ${result.groupsSent} ta xabar` +
          (result.channelSent ? ' • kanal ✅' : '') +
          (result.channelError ? `\n⚠️ Kanalga yuborilmadi: ${escapeHtml(result.channelError)}` : ''),
        { parse_mode: 'HTML' }
      );
    } catch (_) { /* ignore */ }
  }
  return result;
}

module.exports = { runBirthdays, findToday, findUpcoming, birthdayCaption, ageOn, todayTashkent };
