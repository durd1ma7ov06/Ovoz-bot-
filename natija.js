'use strict';
// G'oliblar: post va konkurs natijasini ko'rish, yakunlangach kanalda e'lon qilish, konkurs nomi va g'oliblar sonini o'zgartirish.
// Kanalga faqat admin namunani ko'rib, «Ha, kanalga joylash» ni bossa chiqadi.
const { shorten } = require('./share');

const btn = (text, callback_data) => ({ text, callback_data });
const medal = (n) => ({ 1: '🥇', 2: '🥈', 3: '🥉' }[n] || `${n}.`);
const TOP = 3;

const withWinners = (Base) => class extends Base {
  // ---------- hisob ----------
  /** Variantli postning reytingi: teng ovoz olganlar bir xil o'rinda. */
  leaders(id) {
    const { options, total } = this.results(id);
    const rows = [...options].sort((a, b) => b.n - a.n || a.id - b.id);
    rows.forEach((r, i) => { r.rank = i && rows[i - 1].n === r.n ? rows[i - 1].rank : i + 1; });
    return { rows, total };
  }
  postWinners(p) {
    const { rows, total } = this.leaders(p.id);
    const top = rows.filter((r) => r.n > 0 && r.rank <= TOP);
    return { total, lines: top.map((r) => `${medal(r.rank)} ${shorten(r.label, 110)} — ${r.n} ta ovoz (${Math.round((r.n * 100) / total)}%)`) };
  }
  contestWinners(c) {
    const rows = this.ranking(c.id);
    const top = rows.filter((r) => r.n > 0 && r.rank <= c.winners).slice(0, 30);
    return { total: rows.reduce((s, r) => s + r.n, 0), lines: top.flatMap((r) => [`${medal(r.rank)} ${r.title} — ${r.n} ❤️`, this.link(r)]) };
  }
  /** Kanalga chiqadigan matn. */
  announcement(type, x) {
    const w = type === 'p' ? this.postWinners(x) : this.contestWinners(x);
    if (!w.lines.length) return null;
    return `🏆 G‘OLIBLAR ANIQLANDI!\n\n${x.title}\n\n${w.lines.join('\n')}\n\n🗳 Jami ovozlar: ${w.total}\n\nIshtirok etgan va ovoz bergan barchaga rahmat! 🎉`;
  }
  announced(type, id) { return Number(this.q('SELECT v FROM meta WHERE k=?').get(`won:${type}:${id}`)?.v || 0); }

  // ---------- tugmalar ----------
  postKeyboard(p) {
    const kb = super.postKeyboard(p);
    if (p.kind !== 'vote' || this.contestOf(p.id)) return kb;
    const rows = [...kb.inline_keyboard];
    rows.splice(-1, 0, [btn('🏆 G‘oliblar', `n:p:${p.id}`), ...(p.status === 'closed' ? [btn('📢 E’lon qilish', `n:pa:${p.id}`)] : [])]);
    return { inline_keyboard: rows };
  }
  contestKeyboard(c) {
    const rows = [...super.contestKeyboard(c)];
    const add = c.status === 'closed' ? [[btn('📢 G‘oliblarni e’lon qilish', `n:ca:${c.id}`)]]
      : c.status === 'active' ? [[btn('✏️ Tahrirlash (nomi, g‘oliblar soni)', `n:ce:${c.id}`)]] : [];
    rows.splice(1, 0, ...add);
    return rows;
  }

  async onCallback(cb) {
    const [code, action, ref] = (cb.data || '').split(':');
    if (code !== 'n') return super.onCallback(cb);
    if (!this.isAdmin(cb.from.id)) return this.answer(cb, '⛔ Ruxsat yo‘q.', true);
    return this.winnersCallback(cb, action, Number(ref));
  }
  async winnersCallback(cb, action, id) {
    const uid = cb.from.id;
    const type = action[0];
    const x = type === 'p' ? this.post(id) : this.contest(id);
    if (!x || x.status === 'deleted') return this.answer(cb, 'Topilmadi.', true);
    const back = [btn('⬅️ Orqaga', type === 'p' ? `m:${id}` : `g:v:${id}`)];
    if (action === 'p') {
      await this.answer(cb);
      const { lines, total } = this.postWinners(x);
      const open = x.status !== 'closed';
      return this.screen(uid, cb, `🏆 G‘oliblar — ${x.title}\n\n${lines.join('\n') || 'Hali ovoz yo‘q.'}\n\n🗳 Jami: ${total}` +
        (open ? '\n\n⏳ Ovoz berish davom etyapti, bu hozirgi yetakchilar. E’lon qilish uchun avval postni yakunlang.' : ''),
      [[open ? btn('🔄 Yangilash', `n:p:${id}`) : btn('📢 Kanalda e’lon qilish', `n:pa:${id}`)], ...(x.status === 'active' ? [[btn('🔒 Yakunlash', `x:${id}`)]] : []), back]);
    }
    if (action === 'ce') {
      await this.answer(cb);
      return this.screen(uid, cb, `✏️ «${x.title}» konkursi\n\nNimani o‘zgartiramiz?`, [[btn('📝 Nomi', `n:ct:${id}`), btn('🏆 G‘oliblar soni', `n:cw:${id}`)], back]);
    }
    if (action === 'ct' || action === 'cw') {
      if (x.status !== 'active') return this.answer(cb, 'Konkurs yakunlangan.', true);
      await this.answer(cb);
      this.wizards.set(uid, { step: action === 'ct' ? 'g_etitle' : 'g_ewin', contestId: id });
      return this.screen(uid, cb, action === 'ct' ? '📝 Konkursning yangi nomini yozing.' : '🏆 G‘oliblar nechta bo‘ladi? 1 dan 30 gacha raqam yozing.', [back]);
    }
    if (!['pa', 'py', 'ca', 'cy'].includes(action)) return this.answer(cb);
    if (x.status !== 'closed') return this.answer(cb, 'Avval ovoz berishni yakunlang, keyin g‘oliblarni e’lon qilasiz.', true);
    const text = this.announcement(type, x);
    if (!text) return this.answer(cb, 'Hech kim ovoz yig‘magan, e’lon qiladigan g‘olib yo‘q.', true);
    const done = this.announced(type, id);
    const url = (m) => this.link({ chat_id: x.chat_id, message_id: m });
    if (action[1] === 'a') {
      await this.answer(cb);
      return this.screen(uid, cb, `👇 Kanalda shunday chiqadi («${this.channel(x.chat_id)?.title || ''}»):\n\n${text}${done ? `\n\n⚠️ G‘oliblar allaqachon e’lon qilingan: ${url(done)}` : ''}`,
        [[btn(done ? 'Ha, yana joylash' : 'Ha, kanalga joylash', `n:${type}y:${id}`)], back]);
    }
    const busy = `${type}:${id}`;
    this.announcing ||= new Set();
    if (this.announcing.has(busy)) return this.answer(cb, 'Joylanmoqda, kuting.');
    this.announcing.add(busy);
    try {
      await this.answer(cb);
      const sent = await this.api('sendMessage', { chat_id: x.chat_id, text, link_preview_options: { is_disabled: true },
        reply_parameters: type === 'p' ? { message_id: x.message_id, allow_sending_without_reply: true } : undefined });
      this.q('INSERT OR REPLACE INTO meta VALUES(?,?)').run(`won:${type}:${id}`, String(sent.message_id));
      this.log(`G‘oliblar e’lon qilindi: ${x.title}`);
      return this.screen(uid, cb, `✅ G‘oliblar kanalda e’lon qilindi: ${url(sent.message_id)}`, [back]);
    } catch (e) {
      return this.screen(uid, cb, `❌ E’lon qilib bo‘lmadi: ${e.message}`, [[btn('🔄 Qayta urinish', `n:${type}a:${id}`)], back]);
    } finally {
      this.announcing.delete(busy);
    }
  }

  // ---------- konkursni tahrirlash ----------
  contestMessage(uid, w, msg) {
    if (!['g_etitle', 'g_ewin'].includes(w.step)) return super.contestMessage(uid, w, msg);
    const text = (msg.text || '').trim();
    const id = w.contestId;
    const field = w.step === 'g_etitle' ? 'title' : 'winners';
    const value = field === 'title' ? text.replace(/\s+/g, ' ').slice(0, 60) : /^\d{1,2}$/.test(text) ? Number(text) : 0;
    if (!value || value > 30 && field === 'winners') return this.send(uid, field === 'title' ? 'Konkurs nomini matn qilib yozing.' : '1 dan 30 gacha raqam yozing.');
    this.wizards.delete(uid);
    this.setContest(id, field, value);
    this.log(`Konkurs tahrirlandi: ${field} = ${value}`);
    return this.contestView(uid, id, null);
  }
  setContest(id, field, value) { this.q(`UPDATE contests SET ${field === 'title' ? 'title' : 'winners'}=? WHERE id=?`).run(value, id); }

  // ---------- yakunlangach e'lon qilishni taklif qilish ----------
  offerWinners(uid, type, x) {
    if (!uid || !this.isAdmin(uid) || !this.announcement(type, x)) return;
    return this.ui('sendMessage', { chat_id: uid, text: `🏆 «${x.title}» yakunlandi. G‘oliblarni kanalda e’lon qilamizmi?`,
      reply_markup: { inline_keyboard: [[btn('📢 Namunani ko‘rish', `n:${type}a:${x.id}`)]] } }).catch(() => {});
  }
  async finish(id) {
    const was = this.post(id)?.status;
    await super.finish(id);
    const p = this.post(id);
    if (was === 'closing' && p.status === 'closed' && p.kind === 'vote' && !this.contestOf(id)) await this.offerWinners(this.isAdmin(p.owner_id) ? p.owner_id : this.mainAdmin, 'p', p);
  }
  async finalizeContest(cid) {
    const was = this.contest(cid).status;
    await super.finalizeContest(cid);
    const c = this.contest(cid);
    if (was === 'closing' && c.status === 'closed') await this.offerWinners(c.closed_by || c.owner_id, 'c', c);
  }
};

module.exports = { withWinners };
