'use strict';
// Majburiy obuna: postga (yoki butun konkursga) qo'shimcha kanallar biriktiriladi.
// Ovoz berish uchun postning o'z kanalidan tashqari shularga ham obuna bo'lish kerak.
const { LinkedPart } = require('./linked');

const MAX = 5;
const btn = (text, callback_data) => ({ text, callback_data });
// Bot kanalda admin emas: obunani hech kim uchun tekshirib bo'lmaydi
const NO_ACCESS = /member list is inaccessible|chat not found|CHAT_ADMIN_REQUIRED|CHANNEL_PRIVATE|bot was kicked|bot is not a member/i;

class RequiredPart extends LinkedPart {
  /** Post konkursda bo'lsa, kanallar butun konkursniki. */
  scopeOf(postId) {
    const c = this.contestOf(postId);
    return c ? ['c', c.id] : ['p', postId];
  }
  required(scope, ref) {
    return this.q(`SELECT s.*, r.at FROM required r JOIN subs s ON s.chat_id=r.chat_id
      WHERE r.scope=? AND r.ref=? ORDER BY r.rowid`).all(scope, ref);
  }
  requiredOf(postId) { return this.required(...this.scopeOf(postId)); }
  requiredLine(scope, ref) {
    const list = this.required(scope, ref);
    return `📌 Majburiy obuna: ${list.length ? list.map((s) => (s.username ? `@${s.username}` : s.title)).join(', ') : 'qo‘shimcha kanal yo‘q'}`;
  }
  requiredButton(scope, ref) {
    const n = this.required(scope, ref).length;
    return btn(`📌 Majburiy obuna${n ? ` (${n})` : ''}`, `r:v:${scope}:${ref}`);
  }

  /** Obuna bo'linmagan qo'shimcha kanallar. Vaqtinchalik xatoda istisno tashlaydi. */
  async missingSubs(postId, uid) {
    const list = this.requiredOf(postId);
    const ok = await Promise.all(list.map((s) => this.inSub(s, uid, postId)));
    return list.filter((_, i) => !ok[i]);
  }
  async inSub(s, uid, postId) {
    try {
      return await this.isMember(s.chat_id, uid);
    } catch (e) {
      if (!NO_ACCESS.test(e.message)) throw e;
      await this.subBroken(s.chat_id, postId); // ovoz berish butunlay to'xtab qolmasin
      return true;
    }
  }
  /** Bot kanaldan chiqarilgan: adminga bir marta xabar beriladi. */
  async subBroken(chatId, postId) {
    const s = this.q('SELECT * FROM subs WHERE chat_id=? AND broken=0').get(chatId);
    if (!s) return;
    this.q('UPDATE subs SET broken=1 WHERE chat_id=?').run(chatId);
    this.log(`Majburiy obuna kanali tekshirilmayapti: ${s.title}`);
    const p = postId && this.post(postId);
    const to = p && this.isAdmin(p.owner_id) ? p.owner_id : this.mainAdmin;
    await this.ui('sendMessage', { chat_id: to, text: `⚠️ «${s.title}» kanalida bot endi admin emas, shuning uchun unga obuna tekshirilmayapti. Botni qayta admin qiling yoki kanalni majburiy obunadan olib tashlang.` }).catch(() => {});
  }

  // ---------- boshqarish ----------
  /** Post yoki konkurs hali boshqarsa bo'ladigan holatdami. */
  target(scope, ref) {
    const x = scope === 'c' ? this.contest(ref) : scope === 'p' ? this.post(ref) : null;
    return x && x.status === 'active' ? x : null;
  }
  requiredScreen(uid, scope, ref, cb, note = '') {
    const w = this.wizards.get(uid);
    if (w && w.step === 'req') this.wizards.delete(uid);
    const t = this.target(scope, ref);
    const home = scope === 'c' ? `g:v:${ref}` : `m:${ref}`;
    if (!t) return this.screen(uid, cb, '⛔️ Ovoz berish yakunlangan, majburiy obunani o‘zgartirib bo‘lmaydi.', [[btn('⬅️ Orqaga', home)]]);
    const list = this.required(scope, ref);
    const on = new Set(list.map((s) => s.chat_id));
    // Botga ulangan boshqa kanallar bir bosishda qo'shiladi
    const more = this.q(`SELECT chat_id, title FROM channels WHERE active=1 AND chat_id<>?
      UNION SELECT chat_id, title FROM subs WHERE broken=0 AND chat_id<>? LIMIT 30`).all(t.chat_id, t.chat_id)
      .filter((c, i, a) => !on.has(c.chat_id) && a.findIndex((x) => x.chat_id === c.chat_id) === i).slice(0, 10);
    const text = [`${note}📌 Majburiy obuna — «${t.title}»`, '',
      'Ovoz berish uchun shu kanallarning hammasiga obuna bo‘lish kerak:', '',
      `📢 ${this.channel(t.chat_id).title} (post chiqqan kanal)`,
      ...list.map((s) => `📢 ${s.title}${s.broken ? ' — ⚠️ bot admin emas, tekshirilmayapti' : ''}`), '',
      '💡 Oldin berilgan ovozlar o‘zgarmaydi, talab yangi ovozlarga qo‘llanadi.'].join('\n');
    const full = list.length >= MAX;
    return this.screen(uid, cb, text, [
      ...list.map((s) => [btn(`❌ ${s.title} — olib tashlash`, `r:d:${scope}:${ref}:${s.chat_id}`)]),
      ...(full ? [] : more.map((c) => [btn(`➕ ${c.title}`, `r:a:${scope}:${ref}:${c.chat_id}`)])),
      ...(full ? [] : [[btn('🔗 Boshqa kanal qo‘shish', `r:n:${scope}:${ref}`)]]),
      [btn('⬅️ Orqaga', home)]]);
  }

  async requiredCallback(cb, [, action, scope, refText, chatText]) {
    const uid = cb.from.id;
    const ref = Number(refText);
    const chat = Number(chatText);
    await this.answer(cb);
    if (!this.target(scope, ref)) return this.requiredScreen(uid, scope, ref, cb);
    if (action === 'a') return this.addRequired(uid, scope, ref, chat, cb);
    if (action === 'd') this.q('DELETE FROM required WHERE scope=? AND ref=? AND chat_id=?').run(scope, ref, chat);
    if (action === 'n') {
      this.wizards.set(uid, { step: 'req', scope, ref });
      return this.screen(uid, cb, '🔗 Majburiy obuna uchun kanal qo‘shish\n\n' +
        '1. Pastdagi tugma orqali kanalni tanlab, botni admin qiling. Kanal boshqa odamniki bo‘lsa, egasi botni admin qilsin.\n' +
        `2. Bot allaqachon admin bo‘lsa, kanalning @username nomini yozing yoki undan bitta postni shu yerga forward qiling.\n\nBot nomi: @${this.me.username}`, [
        [{ text: '📢 Kanalni tanlash', url: `https://t.me/${this.me.username}?startchannel&admin=invite_users` }],
        [btn('⬅️ Orqaga', `r:v:${scope}:${ref}`)]]);
    }
    return this.requiredScreen(uid, scope, ref, cb);
  }

  requiredMessage(uid, w, msg) {
    const origin = msg.forward_origin;
    const name = (msg.text || '').trim().match(/^(?:(?:https?:\/\/)?t\.me\/|@)([A-Za-z]\w{3,31})\/?$/);
    const chat = origin && origin.type === 'channel' ? origin.chat.id : name ? `@${name[1]}` : null;
    if (!chat) return this.send(uid, 'Kanalning @username nomini yozing yoki undan post forward qiling.', { inline_keyboard: [[btn('⬅️ Orqaga', `r:v:${w.scope}:${w.ref}`)]] });
    return this.addRequired(uid, w.scope, w.ref, chat);
  }

  async addRequired(uid, scope, ref, chatRef, cb) {
    const t = this.target(scope, ref);
    if (!t) return this.requiredScreen(uid, scope, ref, cb);
    const fail = (text) => this.screen(uid, cb, `❌ ${text}`, [[btn('⬅️ Orqaga', `r:v:${scope}:${ref}`)]]);
    let chat;
    try {
      chat = await this.api('getChat', { chat_id: chatRef });
      if (chat.type !== 'channel') return fail('Bu kanal emas.');
      const me = await this.api('getChatMember', { chat_id: chat.id, user_id: this.me.id });
      if (me.status !== 'administrator') throw new Error('not admin');
    } catch {
      return fail('Kanal topilmadi yoki bot unda admin emas. Botni kanalga admin qiling va kanal nomini qayta yuboring.');
    }
    if (chat.id === t.chat_id) return fail('Bu postning o‘z kanali, unga obuna baribir tekshiriladi.');
    // Yopiq kanalga ovoz beruvchi kira olishi uchun taklif havolasi kerak
    const saved = this.q('SELECT link FROM subs WHERE chat_id=?').get(chat.id)?.link;
    const link = chat.username ? null : saved || chat.invite_link
      || (await this.api('createChatInviteLink', { chat_id: chat.id }).catch(() => null))?.invite_link;
    if (!chat.username && !link) return fail(`«${chat.title}» yopiq kanal. Botga «Foydalanuvchilarni taklif qilish» (Пригласительные ссылки) huquqini bering va qayta urining.`);
    this.q(`INSERT INTO subs VALUES(?,?,?,?,0) ON CONFLICT(chat_id)
      DO UPDATE SET title=excluded.title, username=excluded.username, link=excluded.link, broken=0`).run(chat.id, chat.title || 'Kanal', chat.username || null, link || null);
    if (this.required(scope, ref).length < MAX) this.q('INSERT OR IGNORE INTO required VALUES(?,?,?,?)').run(scope, ref, chat.id, Date.now());
    this.log(`Majburiy obuna qo‘shildi: ${chat.title}`);
    return this.requiredScreen(uid, scope, ref, cb, '✅ Qo‘shildi.\n\n');
  }
}

const REQUIRED_SCHEMA = `
CREATE TABLE IF NOT EXISTS subs(chat_id INTEGER PRIMARY KEY, title TEXT NOT NULL, username TEXT, link TEXT, broken INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS required(scope TEXT NOT NULL, ref INTEGER NOT NULL, chat_id INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(scope, ref, chat_id));
CREATE INDEX IF NOT EXISTS required_by_chat ON required(chat_id);
`;
module.exports = { RequiredPart, REQUIRED_SCHEMA };
