'use strict';

/**
 * OMMAVIY E'LON (/reklama) — bot foydalanuvchilarining barchasiga.
 *
 * Endi faqat matn emas, istalgan ko'rinishda:
 *   - matn (qalin, kursiv, havolalar saqlanadi)
 *   - rasm + izoh (caption)
 *   - video + izoh
 *   - albom (bir nechta rasm/video birga)
 *   - GIF, fayl, ovozli xabar, dumaloq video
 *
 * Qanday ishlaydi:
 *   1) Admin: /reklama
 *   2) E'lonni yuboradi (masalan, video + izoh)
 *   3) Bot oldindan ko'rsatadi: "✅ Yuborish" / "❌ Bekor qilish"
 *   4) "✅ Yuborish" — hammaga AYNAN shu ko'rinishda yuboriladi (copyMessage)
 *
 * E'lon kutilayotgan paytda admin yuborgan rasm "o'quvchi rasmi" deb saqlanmaydi
 * va matn "o'quvchi qidiruvi" deb tushunilmaydi (state.broadcast belgisi).
 */

const state = require('../state');
const config = require('../config');

const ALBUM_WAIT_MS = 1500;      // albomning barcha qismlari kelishini kutish
const EXPIRE_MS = 30 * 60 * 1000; // 30 daqiqada javob bo'lmasa — bekor
const PAUSE_MS = 60;              // ~16 xabar/soniya (Telegram limiti 30/s)

const albums = new Map(); // media_group_id -> { ids:[], timer }
let running = false;

function isAdmin(id) {
  return String(id) === String(config.adminChatId);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function kindOf(msg) {
  if (msg.photo) return '🖼 Rasm';
  if (msg.video) return '🎬 Video';
  if (msg.animation) return '🎞 GIF';
  if (msg.video_note) return '⭕ Dumaloq video';
  if (msg.voice) return '🎤 Ovozli xabar';
  if (msg.audio) return '🎵 Audio';
  if (msg.document) return '📎 Fayl';
  if (msg.text) return '📝 Matn';
  return null;
}

/** Bitta yoki albom (bir nechta) xabarni nusxalash — izoh, formatlash va media saqlanadi. */
async function copyTo(chatId, fromChatId, ids) {
  const { bot } = state;
  if (ids.length === 1) return bot.copyMessage(chatId, fromChatId, ids[0]);
  // node-telegram-bot-api 0.64 da copyMessages yo'q — to'g'ridan-to'g'ri API chaqiruvi
  return bot._request('copyMessages', {
    form: { chat_id: chatId, from_chat_id: fromChatId, message_ids: JSON.stringify(ids) },
  });
}

async function countUsers() {
  try { return await state.prisma.botUser.count(); } catch (_) { return 0; }
}

async function start(msg) {
  const { bot } = state;
  if (msg.chat.type !== 'private') return;
  if (!isAdmin(msg.from?.id)) {
    await bot.sendMessage(msg.chat.id, '⛔ Bu buyruq faqat admin uchun.');
    return;
  }
  if (running) {
    await bot.sendMessage(msg.chat.id, "⏳ Oldingi e'lon hali yuborilmoqda, tugashini kuting.");
    return;
  }
  const total = await countUsers();
  state.broadcast = { adminId: String(msg.from.id), chatId: msg.chat.id, stage: 'waiting', ids: [], at: Date.now() };
  await bot.sendMessage(
    msg.chat.id,
    `📢 <b>Ommaviy e'lon</b>\n\n👥 <b>${total}</b> ta bot foydalanuvchisiga yuboriladi.\n\n` +
      `E'lonni hozir yuboring — istalgan ko'rinishda:\n` +
      `• 📝 matn\n• 🖼 rasm + izoh\n• 🎬 video + izoh\n• 🖼🖼 albom (bir nechta rasm/video)\n• 🎞 GIF, 📎 fayl, 🎤 ovozli xabar\n\n` +
      `Yuborishdan oldin sizga ko'rsatiladi va tasdiqlaysiz.\n❌ Bekor qilish: /bekor`,
    { parse_mode: 'HTML' }
  );
}

async function cancel(msg) {
  if (msg.chat.type !== 'private' || !isAdmin(msg.from?.id)) return;
  if (!state.broadcast) return;
  state.broadcast = null;
  await state.bot.sendMessage(msg.chat.id, "❌ E'lon bekor qilindi.");
}

/** E'lon tayyor — admin'ga oldindan ko'rsatish va tasdiq so'rash */
async function preview(ids, label) {
  const { bot, logger } = state;
  const b = state.broadcast;
  if (!b) return;
  b.ids = ids;
  b.stage = 'confirm';
  b.at = Date.now();
  const total = await countUsers();
  try {
    await bot.sendMessage(b.chatId, '👀 <b>Foydalanuvchilar e\'lonni mana shunday ko\'radi:</b>', { parse_mode: 'HTML' });
    await copyTo(b.chatId, b.chatId, ids);
    await bot.sendMessage(
      b.chatId,
      `${label}${ids.length > 1 ? ` • ${ids.length} ta` : ''}\n👥 <b>${total}</b> ta foydalanuvchiga yuborilsinmi?\n\n` +
        `<i>Boshqa e'lon yubormoqchi bo'lsangiz — shunchaki yangisini yuboring.</i>`,
      {
        parse_mode: 'HTML',
        reply_markup: JSON.stringify({
          inline_keyboard: [[
            { text: '✅ Yuborish', callback_data: 'bc:send' },
            { text: '❌ Bekor qilish', callback_data: 'bc:cancel' },
          ]],
        }),
      }
    );
  } catch (err) {
    logger.error('[broadcast] preview xato', { error: err.message });
    await bot.sendMessage(b.chatId, `❌ Xato: ${err.message}`).catch(() => {});
  }
}

/** Admin e'lon kutilayotganda yuborgan har qanday xabar */
async function onMessage(msg) {
  const b = state.broadcast;
  if (!b || msg.chat.type !== 'private' || String(msg.from?.id) !== b.adminId) return;
  if (msg.text && msg.text.startsWith('/')) return; // buyruqlar alohida
  if (Date.now() - b.at > EXPIRE_MS) { state.broadcast = null; return; }
  const label = kindOf(msg);
  if (!label) return;

  // Albom: qismlar alohida-alohida keladi — yig'ib, bir martada ko'rsatamiz
  if (msg.media_group_id) {
    const key = msg.media_group_id;
    const a = albums.get(key) || { ids: [], timer: null };
    a.ids.push(msg.message_id);
    clearTimeout(a.timer);
    a.timer = setTimeout(() => {
      albums.delete(key);
      preview(a.ids.sort((x, y) => x - y), '🖼🎬 Albom');
    }, ALBUM_WAIT_MS);
    albums.set(key, a);
    return;
  }
  await preview([msg.message_id], label);
}

async function send(adminChatId, ids) {
  const { bot, prisma, logger } = state;
  running = true;
  let sent = 0, blocked = 0, failed = 0;
  try {
    const users = await prisma.botUser.findMany({ select: { chatId: true } });
    const progress = await bot.sendMessage(adminChatId, `📤 Yuborilmoqda... 0 / ${users.length}`);
    for (let i = 0; i < users.length; i += 1) {
      const chatId = users[i].chatId;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          await copyTo(chatId, adminChatId, ids);
          sent += 1;
          break;
        } catch (err) {
          const code = err.response?.body?.error_code || err.response?.statusCode;
          const retry = err.response?.body?.parameters?.retry_after;
          if (code === 429 && attempt === 0) { await sleep(((Number(retry) || 3) + 1) * 1000); continue; }
          if (code === 403 || /blocked|deactivated|chat not found/i.test(err.message)) blocked += 1;
          else { failed += 1; logger.warn('[broadcast] yuborilmadi', { chatId, error: err.message }); }
          break;
        }
      }
      if ((i + 1) % 50 === 0) {
        bot.editMessageText(`📤 Yuborilmoqda... ${i + 1} / ${users.length}`, {
          chat_id: adminChatId, message_id: progress.message_id,
        }).catch(() => {});
      }
      await sleep(PAUSE_MS);
    }
    await bot.sendMessage(
      adminChatId,
      `✅ <b>E'lon yuborildi!</b>\n\n📨 Yetkazildi: <b>${sent}</b>\n` +
        `🚫 Botni bloklagan: ${blocked}\n` + (failed ? `❌ Xato: ${failed}\n` : '') +
        `👥 Jami: ${users.length}`,
      { parse_mode: 'HTML' }
    );
    logger.info('[broadcast] yakunlandi', { sent, blocked, failed });
  } catch (err) {
    logger.error('[broadcast] xato', { error: err.message });
    await bot.sendMessage(adminChatId, `❌ Xato: ${err.message}`).catch(() => {});
  } finally {
    running = false;
  }
}

async function onCallback(q) {
  const { bot } = state;
  if (!q.data || !q.data.startsWith('bc:')) return;
  const b = state.broadcast;
  if (!isAdmin(q.from?.id)) { await bot.answerCallbackQuery(q.id).catch(() => {}); return; }
  const msgOpts = { chat_id: q.message.chat.id, message_id: q.message.message_id };

  if (!b || b.stage !== 'confirm') {
    await bot.answerCallbackQuery(q.id, { text: "E'lon topilmadi — /reklama dan qayta boshlang" }).catch(() => {});
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, msgOpts).catch(() => {});
    return;
  }
  if (q.data === 'bc:cancel') {
    state.broadcast = null;
    await bot.answerCallbackQuery(q.id, { text: 'Bekor qilindi' }).catch(() => {});
    await bot.editMessageText("❌ E'lon bekor qilindi.", msgOpts).catch(() => {});
    return;
  }
  if (q.data === 'bc:send') {
    if (running) { await bot.answerCallbackQuery(q.id, { text: 'Yuborilmoqda...' }).catch(() => {}); return; }
    const ids = b.ids;
    const chatId = b.chatId;
    state.broadcast = null; // ikki marta bosilsa ham bir marta yuborilsin
    await bot.answerCallbackQuery(q.id, { text: 'Yuborish boshlandi' }).catch(() => {});
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, msgOpts).catch(() => {});
    send(chatId, ids);
  }
}

function register() {
  const { bot, logger } = state;
  bot.onText(/^\/reklama(?:@\w+)?$/, start);
  bot.onText(/^\/bekor(?:@\w+)?$/, cancel);
  bot.on('message', onMessage);
  bot.on('callback_query', onCallback);
  logger.info("[broadcast] /reklama — matn, rasm, video va albom e'lonlari yoqildi");
}

module.exports = { register, onMessage, onCallback, start, cancel };
