'use strict';

function intOr(name, def) {
  const v = parseInt(process.env[name], 10);
  return Number.isFinite(v) ? v : def;
}

function strOr(name, def) {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : def;
}

function parseGroupIds(raw) {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const config = {
  // Admin — CRM'ning mavjud env nomidan foydalanadi
  adminChatId: strOr('TELEGRAM_ADMIN_CHAT_ID', '319288673'),

  // Faqat shu guruhlarda ishlash (chat_id lar, vergul bilan). Bo'sh — hamma guruh.
  allowedGroupChatIds: parseGroupIds(process.env.PARENTS_ALLOWED_GROUP_IDS || ''),

  // Tekshiriladigan kanallar
  channelChinoz: strOr('CHANNEL_ROBOSCHOOL_CHINOZ', '@roboschool_chinoz'),
  channelMarket: strOr('CHANNEL_ROBOSCHOOL_MARKET', '@roboschool_market'),

  // Ball tizimi
  activeRewardPoints: intOr('PARENTS_ACTIVE_POINTS', 2),
  // Haftada kamida shuncha faollik (xabar + izoh + reaksiya) — aktiv hisoblanadi
  minMessagesForActive: intOr('PARENTS_MIN_MESSAGES', 5),
  inactivityDays: intOr('PARENTS_INACTIVITY_DAYS', 7),

  // Avtomatik bog'lash: bitta qidiruvda nechtagacha o'quvchi bog'lansin
  autoLinkMaxStudents: intOr('PARENTS_AUTOLINK_MAX', 3),

  // Bir odamga eslatma qayta yubormaslik oralig'i (kun)
  // (haftalik ish aniq 7 kunda takrorlangani uchun 6 kun — aks holda keyingi dushanba ham "yaqinda" deb o'tkazib yuboriladi)
  reminderCooldownDays: intOr('PARENTS_REMINDER_COOLDOWN_DAYS', 6),
  // Bitta guruhga bir martada eng ko'pi bilan nechta eslatma (spam bo'lmasligi uchun)
  // Eslatma faqat telefon orqali ulangan ota-onalarga (o'quvchilar ulanmagan — ularga bormaydi).
  // 1 qilinsa — guruhda yozgan ulanmaganlarga ham (o'quvchilarga ham ketib qolishi mumkin)
  reminderIncludeUnlinked: strOr('PARENTS_REMIND_UNLINKED', '0') === '1',
  reminderMaxPerGroup: intOr('PARENTS_REMINDER_MAX_PER_GROUP', 40),

  // Telegram Mini App (shaxsiy kabinet) manzili — https bo'lishi shart.
  // MINI_APP_URL berilmasa, CLIENT_URL + "/cabinet" ishlatiladi.
  miniAppUrl: (() => {
    const explicit = strOr('MINI_APP_URL', '');
    if (explicit) return explicit;
    const client = strOr('CLIENT_URL', '');
    return client ? `${client.replace(/\/+$/, '')}/cabinet` : '';
  })(),

  // Guruhga yutuq e'loni: shu balldan katta/teng yutuqlar e'lon qilinadi
  announceMinPoints: intOr('ANNOUNCE_MIN_POINTS', 5),
  // 'all' — e'lon BARCHA ota-onalar guruhlariga (motivatsiya uchun)
  // 'group' — faqat o'quvchining /guruh_ulash qilingan guruhiga
  announceScope: strOr('ANNOUNCE_SCOPE', 'all') === 'group' ? 'group' : 'all',
  announceCron: strOr('ANNOUNCE_CRON', '* * * * *'), // har daqiqada tekshiradi
  // 5+ ball e'loni Roboschool kanaliga ham chiqsinmi (o'chirish: ANNOUNCE_TO_CHANNEL=0)
  announceToChannel: strOr('ANNOUNCE_TO_CHANNEL', '1') !== '0',

  // Tug'ilgan kun tabrigi (guruhlar + kanal). Har soatning 30-daqiqasida, 08:30–19:30 Toshkent
  // (server o'chib-yonsa yoki sana kun o'rtasida kiritilsa ham o'sha kuni chiqadi; takrorlanmaydi)
  birthdayCron: strOr('BIRTHDAY_CRON', '30 3-14 * * *'),
  birthdayEnabled: strOr('BIRTHDAY_ENABLED', '1') !== '0',

  // TOP-N oylik chegirma
  topCount: intOr('TOP_DISCOUNT_COUNT', 5),
  topDiscountPercent: intOr('TOP_DISCOUNT_PERCENT', 40),
  // G'olib keyingi oy reytingda "dam oladi" (true). O'chirish uchun: TOP_REST_WINNERS=0
  topRestWinners: strOr('TOP_REST_WINNERS', '1') !== '0',
  // Tabriknoma yuboriladigan kanal (bot kanalda ADMIN bo'lishi shart). O'chirish: CONGRATS_CHANNEL=off
  congratsChannel: (() => {
    const v = strOr('CONGRATS_CHANNEL', '');
    if (v.toLowerCase() === 'off') return '';
    return v || strOr('CHANNEL_ROBOSCHOOL_CHINOZ', '@roboschool_chinoz');
  })(),

  // Cron (Railway serveri UTC). Toshkent = UTC+5.
  // Dushanba 09:00 Toshkent = 04:00 UTC — faollarga tashakkur + ball
  weeklyCron: strOr('PARENTS_WEEKLY_CRON', '0 4 * * 1'),
  // Dushanba 08:00 Toshkent = 03:00 UTC — nofaollarga eslatma
  reminderCron: strOr('PARENTS_REMINDER_CRON', '0 3 * * 1'),
  // Har kuni 20:00 Toshkent = 15:00 UTC
  dailySubscriptionCron: strOr('PARENTS_SUBS_CRON', '0 15 * * *'),
  // Har oyning 1-sanasi 10:00 Toshkent = 05:00 UTC
  monthlyTopCron: strOr('TOP_DISCOUNT_CRON', '0 5 1 * *'),
};

module.exports = config;
