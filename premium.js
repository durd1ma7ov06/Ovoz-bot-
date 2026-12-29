'use strict';
// Premium emoji: bot o'zi joylasa, Telegram ularni oddiyga aylantiradi (Fragment username bo'lmasa).
// Admin botning tayyor namunasini kanalga forward qilsa saqlanadi, bot esa o'sha postga tugmalarni qo'shadi.
const { ContestPart } = require('./contest');
const { hasPremium, textKey } = require('./emoji');

const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
const btn = (text, callback_data) => ({ text, callback_data });
const HOW = '1. Yuqoridagi postni bosib, «Forward» (Переслать) ni tanlang.\n' +
  '2. Kanalni tanlang va yuborishdan oldin «Yuboruvchi ismini yashirish» (Скрыть имя отправителя) ni yoqing.\n' +
  '3. Yuboring. Matnni o‘zgartirmang: bot postni shu matn bo‘yicha taniydi va ❤️ tugmasini bir necha soniyada o‘zi qo‘shadi.';
const NO_RIGHT = '⚠️ Botda «Xabarlarni tahrirlash» (Изменение сообщений) huquqi yo‘q. Avval uni kanal sozlamalari → Administratorlar → bot ichida yoqing.';

class PremiumPart extends ContestPart {
  /** Xabarda premium emoji bo'lsa uning matnini, bo'lmasa null qaytaradi. */
  premiumText(msg) {
    const e = [...(msg.entities || []), ...(msg.caption_entities || [])];
    return e.some((x) => x.type === 'custom_emoji') ? clean(msg.text || msg.caption) : null;
  }
  markPremium(postId, sourceMsg, text) {
    if (text) this.q('INSERT OR REPLACE INTO premium VALUES(?,?,?,NULL)').run(postId, sourceMsg, text);
  }
  premium(postId) { return this.q('SELECT * FROM premium WHERE post_id=?').get(postId); }

  howTo(chatId) {
    const r = this.q('SELECT v FROM meta WHERE k=?').get(`noedit:${chatId}`);
    return r ? `${HOW}\n\n${NO_RIGHT}` : HOW;
  }

  /** Bot kanaldagi begona postni tahrirlay oladimi: ogohlantirish faqat huquq haqiqatan yo'q bo'lsa chiqadi. */
  async checkEditRight(chatId) {
    const m = await this.api('getChatMember', { chat_id: chatId, user_id: this.me.id }).catch(() => null);
    if (m && !m.can_edit_messages) this.q('INSERT OR REPLACE INTO meta VALUES(?,?)').run(`noedit:${chatId}`, '1');
    else this.q('DELETE FROM meta WHERE k=?').run(`noedit:${chatId}`);
  }

  waiting(cid) {
    return this.q(`SELECT p.* FROM posts p JOIN contest_posts cp ON cp.post_id=p.id
      WHERE cp.contest_id=? AND p.status='waiting' ORDER BY p.id`).all(cid);
  }

  pendingSources(uid) {
    return [...super.pendingSources(uid), ...this.q(`SELECT x.source_msg AS m FROM premium x JOIN posts p ON p.id=x.post_id
      WHERE p.owner_id=? AND p.status='waiting'`).all(uid).map((r) => r.m)];
  }

  /**
   * Tayyor namuna: forward qilinsa premium emojilar saqlanadi, tugma bosilsa bot o'zi oddiy emoji bilan joylaydi.
   * false: postda premium qilinadigan emoji yo'q yoki bot egasida Premium yo'q, post odatdagidek joylanadi.
   */
  async startOwn(uid, p, sourceMsg, ownText) {
    this.updateListed(p);
    const rich = await this.sendRich(uid, p, this.keyboard(p), true);
    if (hasPremium(rich)) {
      this.track(uid, rich.message_id);
      this.markPremium(p.id, rich.message_id, clean(this.bodyText(p, this.content(p.id))));
    } else {
      if (rich) await this.api('deleteMessages', { chat_id: uid, message_ids: [rich.message_id] }).catch(() => {});
      if (!ownText) return false;
      this.updateListed(p, false); // matnni admin o'zi yuboradi, ro'yxat qo'shilmaydi
      this.markPremium(p.id, sourceMsg, ownText);
    }
    this.wizards.delete(uid);
    this.q("UPDATE posts SET status='waiting' WHERE id=?").run(p.id);
    await this.checkEditRight(p.chat_id);
    await this.send(uid, `👆 Post namunasi. «${this.channel(p.chat_id).title}» kanaliga joylaymizmi?\n\n✨ PREMIUM EMOJI BILAN — o‘zingiz forward qilasiz:\n${this.howTo(p.chat_id)}\n\n🙂 ODDIY EMOJI BILAN — pastdagi tugmani bosing, bot o‘zi joylaydi.`,
      { inline_keyboard: [[btn('🙂 Bot joylasin (oddiy emoji)', `p:plain:${p.id}`)], [btn('❌ Bekor', `p:no:${p.id}`)]] });
    return true;
  }

  async premiumCallback(cb, action, id) {
    const uid = cb.from.id;
    const p = this.post(id);
    const x = this.premium(id);
    if (!p || !x || p.status !== 'waiting') return this.answer(cb, 'Bu tugma eskirgan.', true);
    await this.answer(cb);
    if (action === 'try') return this.attach(p, x.channel_msg);
    if (action === 'no') {
      this.q("UPDATE posts SET status='deleted' WHERE id=?").run(id);
      return this.show(cb, 'Bekor qilindi.');
    }
    if (action === 'plain') {
      try {
        this.updateListed(p);
        const sent = await this.sendPost(p.chat_id, p, p.owner_id, x.source_msg);
        this.q("UPDATE posts SET status='active', message_id=? WHERE id=?").run(sent.message_id, id);
        return this.show(cb, `✅ Joylandi: ${this.link(this.post(id))}`);
      } catch (e) {
        return this.show(cb, `❌ Joylab bo‘lmadi: ${e.message}`,
          { inline_keyboard: [[btn('🔄 Qayta urinish', `p:plain:${id}`)], [btn('❌ Bekor', `p:no:${id}`)]] });
      }
    }
  }

  /** Kanalga chiqqan post kutilayotganlardan biriga mos kelsa, unga tugmalar qo'shiladi. */
  onChannelPost(msg) {
    const text = clean(msg.text || msg.caption);
    if (!text) return;
    const rows = this.q(`SELECT p.*, x.text AS expected FROM posts p JOIN premium x ON x.post_id=p.id
      WHERE p.chat_id=? AND p.status='waiting' AND x.channel_msg IS NULL ORDER BY p.id`).all(msg.chat.id);
    const p = rows.find((r) => r.expected === text) || rows.find((r) => textKey(text) && textKey(r.expected) === textKey(text));
    if (!p) return this.unmatched(msg);
    const problem = msg.media_group_id ? 'Albomga tugma qo‘yib bo‘lmaydi, rasmni bittadan yuboring.'
      : msg.forward_origin ? 'Post «Forwarded from» yozuvi bilan chiqdi, unga tugma qo‘yib bo‘lmaydi. Uni kanaldan o‘chirib, yuboruvchi ismini yashirgan holda qayta yuboring.' : null;
    if (problem) return this.send(p.owner_id, `❌ «${p.title}»: ${problem}`);
    this.q('UPDATE premium SET channel_msg=? WHERE post_id=?').run(msg.message_id, p.id);
    const kept = hasPremium(msg);
    this.log(`Forward qilingan postda premium emoji: ${kept ? 'bor' : 'yo‘q'}`);
    return this.attach(p, msg.message_id, !kept);
  }

  /** Kutilayotgan post bor, lekin kanalga matni boshqacha premium post chiqdi: jim qolmasdan aytamiz. */
  unmatched(msg) {
    if (!this.premiumText(msg)) return;
    const p = this.q("SELECT * FROM posts WHERE chat_id=? AND status='waiting' ORDER BY id LIMIT 1").get(msg.chat.id);
    if (!p) return;
    return this.send(p.owner_id, `ℹ️ Kanalga yangi post chiqdi, lekin matni kutilayotgan «${p.title}» postiga mos kelmadi, shuning uchun tugma qo‘shilmadi. Botga yuborgan xabaringizni o‘zgartirmasdan forward qiling.`);
  }

  async attach(p, messageId, lost = false) {
    try {
      await this.api('editMessageReplyMarkup', { chat_id: p.chat_id, message_id: messageId, reply_markup: this.keyboard(p) });
    } catch (e) {
      if (!/not modified/i.test(e.message)) {
        this.log(`Tugma qo‘shilmadi: ${e.message}`);
        if (/not found|MESSAGE_ID_INVALID/i.test(e.message)) { // post kanaldan o'chirilgan: qayta yuborish mumkin
          this.q('UPDATE premium SET channel_msg=NULL WHERE post_id=?').run(p.id);
          return this.send(p.owner_id, `❌ «${p.title}» posti kanalda topilmadi. Uni qayta yuboring.`);
        }
        return this.send(p.owner_id, `❌ «${p.title}» postiga tugma qo‘shib bo‘lmadi.\n\nKanal sozlamalari → Administratorlar → bot: ` +
          '«Xabarlarni tahrirlash» (Изменение сообщений) huquqini yoqing va qayta urining.', { inline_keyboard: [[btn('🔄 Qayta urinish', `p:try:${p.id}`)]] });
      }
    }
    this.q("UPDATE posts SET status='active', message_id=? WHERE id=?").run(messageId, p.id);
    this.log(`Premium postga tugma qo‘shildi: ${p.title}`);
    this.touchViews(p.id);
    await this.api('deleteMessages', { chat_id: p.owner_id, message_ids: [this.premium(p.id).source_msg] }).catch(() => {});
    if (!this.contestOf(p.id)) return this.send(p.owner_id, `✅ Tugmalar qo‘shildi: ${this.link(this.post(p.id))}${lost ? '\n\n⚠️ Lekin emojilar oddiy bo‘lib tushdi: forward qilgan akkauntda Telegram Premium yo‘q.' : ''}`);
  }
}

const PREMIUM_SCHEMA = `
CREATE TABLE IF NOT EXISTS premium(post_id INTEGER PRIMARY KEY, source_msg INTEGER NOT NULL, text TEXT NOT NULL, channel_msg INTEGER);
`;

module.exports = { PremiumPart, PREMIUM_SCHEMA };
