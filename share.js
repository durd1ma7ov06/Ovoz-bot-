'use strict';
// Post mazmuni: saqlash, uzun variantlarni raqamli ro'yxat qilib matnga qo'shish, qayta yuborish.
// Avval «Ulashish» orqali yuborilgan nusxalardagi sonlar ham shu yerda yangilanadi (yangilari yaratilmaydi).
const { PremiumPart } = require('./premium');
const { premiumEntities, hasPremium } = require('./emoji');

const TYPES = ['animation', 'photo', 'video', 'audio', 'document', 'voice'];
const OWN_MS = 3000; // bosilgan nusxa tez yangilanadi
const OTHER_MS = 15000; // qolgan nusxalar sekinroq (Telegram limiti)

const LONG = 30; // bundan uzun variant tugmaga sig'maydi, to'liq nomi matnga chiqadi
const KEYCAP = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];
const num = (i) => KEYCAP[i] || `${i + 1}.`;
/** Matnni so'z chegarasida qisqartiradi. */
const shorten = (s, n) => {
  const a = [...s];
  if (a.length <= n) return s;
  const part = a.slice(0, n - 1).join('');
  const space = part.lastIndexOf(' ');
  // So'z oxiriga yaqin bo'lsa butun so'zda, bo'lmasa so'z ichida kesiladi
  return (space >= part.length - 6 ? part.slice(0, space) : part).replace(/[\s,.;:–-]+$/, '') + '…';
};

class SharePart extends PremiumPart {
  content(postId) {
    const r = this.q('SELECT json FROM content WHERE post_id=?').get(postId);
    return r ? JSON.parse(r.json) : null;
  }

  // ---------- uzun variantlar ----------
  listText(p) {
    const labels = p.kind === 'vote' ? this.results(p.id).options.map((o) => o.label) : [];
    return labels.some((l) => [...l].length > LONG) ? labels.map((l, i) => `${num(i)} ${l}`).join('\n\n') : '';
  }
  /** Ro'yxat kerakmi va Telegram chegarasiga sig'adimi: natija saqlanadi, tugmalar shunga qarab chiziladi. */
  updateListed(p, allowed = true) {
    const c = this.content(p.id);
    if (!c) return null;
    const list = this.listText(p);
    c.listed = !!(allowed && list && c.text.length + list.length + 2 <= (c.type === 'text' ? 4096 : 1024));
    this.saveContent(p.id, c);
    return c;
  }
  bodyText(p, c) { return c.listed ? [c.text, this.listText(p)].filter(Boolean).join('\n\n') : c.text; }

  optionText(p, o, i, trophy) {
    const c = this.content(p.id);
    if (c && c.listed) return `${trophy}${num(i)} ${shorten(o.label, 25)} — ${o.n}`;
    // Telefonda tugmaga ~38 belgi sig'adi: son to'liq ko'rinishi uchun nom shunga qarab qisqaradi
    const room = 35 - Math.max(3, String(o.n).length) - [...trophy].length;
    return `${trophy}${shorten(o.label, room)} — ${o.n}`;
  }

  // ---------- premium emojilar ----------
  richEntities(c, text) {
    const extra = premiumEntities(text, c.entities, c.custom);
    return extra.length ? [...(c.entities || []), ...extra] : null;
  }
  /** Bot kanalga premium emoji yubora oladimi: birinchi muvaffaqiyatli urinishda aniqlanadi. */
  channelPremium() { return !!this.q("SELECT 1 FROM meta WHERE k='channel_premium'").get(); }

  /** Postni ro'yxatdagi premium emojilar bilan yuboradi. Emoji bo'lmasa null. */
  async sendRich(chatId, p, reply_markup, premium = chatId === p.chat_id || this.channelPremium()) {
    const c = this.content(p.id);
    if (!c) return null;
    const text = this.bodyText(p, c);
    let entities = this.richEntities(c, text);
    if (!entities) return null;
    if (!premium) entities = c.entities; // namuna kanalda chiqadigan ko'rinishda bo'lsin
    let sent;
    try {
      sent = c.type === 'text' ? await this.api('sendMessage', { chat_id: chatId, text, entities, reply_markup })
        : await this.api(`send${c.type[0].toUpperCase()}${c.type.slice(1)}`, {
          chat_id: chatId, [c.type]: c.file, caption: text, caption_entities: entities, reply_markup,
          has_spoiler: c.spoiler, show_caption_above_media: c.above });
    } catch (e) {
      if (e.code !== 400) throw e;
      this.log(`Premium emoji bilan yuborilmadi: ${e.message}`);
      return null;
    }
    if (chatId === p.chat_id && hasPremium(sent)) this.q("INSERT OR REPLACE INTO meta VALUES('channel_premium','1')").run();
    return sent;
  }

  /** Postni (namuna yoki kanal uchun) yuboradi. */
  async sendPost(chatId, p, fromChat, messageId) {
    const reply_markup = this.keyboard(p);
    const rich = await this.sendRich(chatId, p, reply_markup);
    if (rich) return rich;
    const c = this.content(p.id);
    if (!c || !c.listed) return this.api('copyMessage', { chat_id: chatId, from_chat_id: fromChat, message_id: messageId, reply_markup });
    const text = this.bodyText(p, c);
    if (c.type === 'text') return this.api('sendMessage', { chat_id: chatId, text, entities: c.entities, reply_markup });
    return this.api('copyMessage', { chat_id: chatId, from_chat_id: fromChat, message_id: messageId, caption: text, caption_entities: c.entities, reply_markup });
  }

  /** Xabarning nusxasini yasash uchun kerakli qismi. */
  contentOf(msg) {
    const type = TYPES.find((k) => msg[k]);
    const file = type && (type === 'photo' ? msg.photo.at(-1) : msg[type]);
    return {
      type: type || 'text', file: file ? file.file_id : null, text: msg.text || msg.caption || '',
      entities: (msg.entities || msg.caption_entities || []).filter((e) => e.type !== 'custom_emoji'),
      custom: (msg.entities || msg.caption_entities || []).filter((e) => e.type === 'custom_emoji'),
      spoiler: msg.has_media_spoiler, above: msg.show_caption_above_media,
    };
  }
  saveContent(postId, content) {
    if (content) this.q('INSERT OR REPLACE INTO content VALUES(?,?)').run(postId, JSON.stringify(content));
  }

  /** Asl xabar o'chib ketgan bo'lsa, post saqlangan nusxadan yuboriladi. */
  async sendContent(p, reply_markup) {
    const saved = this.q('SELECT json FROM content WHERE post_id=?').get(p.id);
    if (!saved) throw Object.assign(new Error('asl xabar topilmadi, uni qayta yuboring'), { code: 400 });
    const c = JSON.parse(saved.json);
    if (c.type === 'text') return this.api('sendMessage', { chat_id: p.chat_id, text: c.text, entities: c.entities, reply_markup });
    return this.api(`send${c.type[0].toUpperCase()}${c.type.slice(1)}`,
      { chat_id: p.chat_id, [c.type]: c.file, caption: c.text, caption_entities: c.entities, reply_markup });
  }
  sharedKeyboard(p) {
    return { inline_keyboard: [...this.keyboard(p).inline_keyboard, [{ text: '📢 Kanaldagi post', url: this.link(p) }]] };
  }

  /** Nusxadagi tugma birinchi bosilganda nusxa ro'yxatga olinadi. */
  rememberShare(cb, postId) {
    if (!cb.inline_message_id) return;
    this.q('INSERT INTO shares VALUES(?,?,?) ON CONFLICT(inline_id) DO UPDATE SET due=excluded.due')
      .run(cb.inline_message_id, postId, Date.now() + Math.min(OWN_MS, this.shareInterval));
  }
  touchShares(postId) {
    this.q('UPDATE shares SET due=? WHERE post_id=? AND due IS NULL').run(Date.now() + this.shareInterval, postId);
  }

  async refreshShares() {
    for (const s of this.q('SELECT * FROM shares WHERE due IS NOT NULL AND due<=? ORDER BY due LIMIT 5').all(Date.now())) {
      this.q('UPDATE shares SET due=NULL WHERE inline_id=?').run(s.inline_id);
      const p = this.post(s.post_id);
      if (!p || p.status === 'deleted') {
        this.q('DELETE FROM shares WHERE inline_id=?').run(s.inline_id);
        continue;
      }
      await this.api('editMessageReplyMarkup', { inline_message_id: s.inline_id, reply_markup: this.sharedKeyboard(p) }).catch((e) => {
        if (e.code === 400 && !/not modified/i.test(e.message)) this.q('DELETE FROM shares WHERE inline_id=?').run(s.inline_id);
      });
    }
  }
}

const SHARE_SCHEMA = `
CREATE TABLE IF NOT EXISTS content(post_id INTEGER PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS shares(inline_id TEXT PRIMARY KEY, post_id INTEGER NOT NULL, due INTEGER);
CREATE INDEX IF NOT EXISTS shares_by_post ON shares(post_id);
CREATE INDEX IF NOT EXISTS shares_due ON shares(due) WHERE due IS NOT NULL;
`;

module.exports = { shorten, SharePart, SHARE_SCHEMA, OTHER_MS };
