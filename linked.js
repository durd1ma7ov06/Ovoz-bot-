'use strict';
// Forward'da ham qoladigan tugmalar. Telegram forward paytida faqat havolali tugmalarni saqlaydi,
// shuning uchun bu rejimda tugma botga olib boradi va ovoz bot ichida hisoblanadi.
const { SharePart } = require('./share');
const { opening } = require('./text');

const btn = (text, callback_data) => ({ text, callback_data });
const MODE_TEXT = 'Tugma qanday ishlasin?\n\n' +
  '⚡ Bir bosishda — ovoz kanalning o‘zida darhol tushadi. Post forward qilinsa, tugmalar yo‘qoladi.\n\n' +
  '🔗 Forward’da ham qoladi — tugma bosilganda bot ochiladi va ovoz o‘sha yerda tushadi. Birinchi marta START ham bosiladi.';

class LinkedPart extends SharePart {
  isLinked(postId) { return !!this.q('SELECT 1 FROM linked WHERE post_id=?').get(postId); }
  setLinked(postId, on) {
    this.q(on ? 'INSERT OR IGNORE INTO linked VALUES(?)' : 'DELETE FROM linked WHERE post_id=?').run(postId);
  }
  contestLinked(cid) { return !!this.q('SELECT 1 FROM meta WHERE k=?').get(`linked:${cid}`); }
  setContestLinked(cid, on) {
    this.q(on ? "INSERT OR REPLACE INTO meta VALUES(?,'1')" : 'DELETE FROM meta WHERE k=?').run(`linked:${cid}`);
    for (const { post_id } of this.q('SELECT post_id FROM contest_posts WHERE contest_id=?').all(cid)) this.setLinked(post_id, on);
  }

  modeText() { return MODE_TEXT; }
  modeRow(prefix) { return [[btn('⚡ Bir bosishda', `${prefix}:0`)], [btn('🔗 Forward’da ham qoladi', `${prefix}:1`)]]; }
  modeLine(on) { return on ? '🔗 Tugmalar forward’da ham qoladi' : '⚡ Tugmalar bir bosishda ishlaydi (forward’da qolmaydi)'; }
  toggleText(on) { return on ? '⚡ Bir bosishli tugmaga qaytarish' : '🔗 Forward’da qoladigan qilish'; }

  voteButton(p, o, text) {
    return this.isLinked(p.id)
      ? { text, url: `https://t.me/${this.me.username}?start=b_${p.id}_${o.id}` }
      : { text, callback_data: `v:${p.id}:${o.id}` };
  }

  /** Bot ichida ovoz berish: qoidalar kanaldagi tugma bilan bir xil (onVote). */
  async voteInBot(from, postId, optionId, undo = false, press = null) {
    const uid = from.id;
    const cb = { from, viaBot: true, undo };
    await this.onVote(cb, postId, optionId);
    const r = cb.result || {};
    if (r.url) return this.sendCaptcha(uid, postId, optionId);
    const p = this.post(postId);
    const rows = [];
    for (const s of r.missing || []) rows.push([{ text: `📢 ${s.title}`, url: s.username ? `https://t.me/${s.username}` : s.link }]);
    if (r.needMember) rows.push([btn('✅ Obuna bo‘ldim, ovoz berish', `b:${postId}:${optionId}`)]);
    if (r.canUndo) rows.push([btn('↩️ Qaytarib olish', `bu:${postId}:${optionId}`)]);
    if (p && p.message_id && p.status !== 'deleted' && !(r.needMember && r.mainOk)) {
      rows.unshift([{ text: r.needMember ? '📢 Kanalga o‘tish' : '📢 Postni ochish', url: this.link(p) }]);
    }
    const about = p && p.status !== 'deleted' ? `\n\n📝 ${opening(this.content(p.id)?.text) || p.title}` : '';
    const text = `${press && r.needMember ? '❌ Hali hammasiga obuna bo‘lmadingiz.\n\n' : ''}${r.text || 'Post topilmadi.'}${about}`;
    const kb = { inline_keyboard: rows };
    return press ? this.show(press, text, kb) : this.send(uid, text, kb);
  }
}

const LINKED_SCHEMA = 'CREATE TABLE IF NOT EXISTS linked(post_id INTEGER PRIMARY KEY);\n';
module.exports = { LinkedPart, LINKED_SCHEMA };
