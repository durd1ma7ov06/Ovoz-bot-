'use strict';
// Eski baza ochilguncha postlardagi sonlarni jonli yuritadi: postdagi tayyor sonlar + yangi ovozlar (jonli.json).
// Qoidalar bot bilan bir xil: faqat obunachi, har postga bir marta, kanaldan chiqsa ovoz bekor.
// Avval (eski bazada) ovoz berganlar bu yerda noma'lum, shuning uchun son vaqtinchalik: ko'chgach aniq son chiqadi.
const { isMember } = require('./bot');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const inside = (m) => ['creator', 'administrator', 'member'].includes(m.status) || (m.status === 'restricted' && m.is_member);
const NO_ACCESS = /member list is inaccessible|chat not found|CHAT_ADMIN_REQUIRED|CHANNEL_PRIVATE|bot was kicked|bot is not a member/i;

class Live {
  constructor({ cfg, db, api, edit, log, editMs = 4000, checkMs = 500, onCount = () => {}, needs = () => [] }) {
    Object.assign(this, { cfg, db, api, edit, log, editMs, checkMs, onCount, needs, told: new Set(), ready: false, time: 0 });
    this.posts = new Map(cfg.posts.map((p) => [p.post, p]));
    this.main = cfg.posts[0];
    this.presses = new Map(); // «post:odam» -> shu postga bosishlari
    this.member = new Map(); // «kanal:odam» -> obunachimi
    this.flow = new Map(); // kanal -> { in, out }
    this.writers = new Set();
    this.blocked = new Set();
    this.dropped = 0;
    this.shown = new Map();
    this.drawn = new Map();
    db.exec('CREATE TABLE IF NOT EXISTS member(uid INTEGER PRIMARY KEY, ok INTEGER NOT NULL)');
    db.exec('CREATE TABLE IF NOT EXISTS member2(chat INTEGER NOT NULL, uid INTEGER NOT NULL, ok INTEGER NOT NULL, PRIMARY KEY(chat, uid))');
    db.q('INSERT OR IGNORE INTO member2 SELECT ?, uid, ok FROM member').run(this.main.chat_id);
    db.exec('DELETE FROM member');
    for (const r of db.q('SELECT * FROM member2').all()) this.member.set(`${r.chat}:${r.uid}`, !!r.ok);
    this.skipped = new Set(db.q('SELECT id FROM skip').all().map((r) => r.id));
    for (const r of db.q('SELECT json FROM u ORDER BY id').all()) this.ingest(JSON.parse(r.json), true);
  }

  /** Jonli postlardan biriga berilgan ovozmi: { id, uid, post, opt } yoki null. */
  press(u) {
    const m = u.message;
    const cb = u.callback_query;
    const x = m && m.chat.type === 'private' ? /^\/start b_(\d+)_(\d+)$/.exec(m.text || '') : cb && /^(?:v|b):(\d+):(\d+)$/.exec(cb.data || '');
    const p = x && this.posts.get(Number(x[1]));
    if (!p || !p.options.some((o) => o.id === Number(x[2]))) return null;
    return { id: u.update_id, uid: (m || cb).from.id, post: p.post, opt: Number(x[2]) };
  }
  list(post, uid) { return this.presses.get(`${post}:${uid}`) || []; }
  ingest(u, old = false) {
    const m = u.message;
    this.time = Math.max(this.time, m?.date || u.chat_member?.date || 0);
    if (m && m.chat.type === 'private') this.writers.add(m.from.id);
    if (u.my_chat_member?.chat.type === 'private') {
      const { chat, new_chat_member: s } = u.my_chat_member;
      if (s.status === 'kicked') this.blocked.add(chat.id);
      else this.blocked.delete(chat.id);
    }
    const p = this.press(u);
    if (p) {
      if (this.skipped.has(p.id)) return;
      const key = `${p.post}:${p.uid}`;
      if (!this.presses.has(key)) this.presses.set(key, []);
      this.presses.get(key).push({ ...p, t: this.time });
      return;
    }
    const ev = u.chat_member;
    if (!ev) return;
    const chat = ev.chat.id;
    const { id: uid } = ev.new_chat_member.user;
    const ok = inside(ev.new_chat_member);
    if (ev.old_chat_member && inside(ev.old_chat_member) !== ok) {
      const f = this.flow.get(chat) || { in: 0, out: 0 };
      f[ok ? 'in' : 'out']++;
      this.flow.set(chat, f);
    }
    if (!ok) this.leave(chat, uid);
    if (this.cfg.posts.some((x) => x.chat_id === chat) && (!old || !this.member.has(`${chat}:${uid}`))) this.setMember(chat, uid, ok);
  }
  /** Kanaldan chiqdi: shu kanal postlaridagi (yoki uni talab qilgan postlardagi) ovozi bekor. */
  leave(chat, uid) {
    for (const p of this.cfg.posts) {
      const list = this.list(p.post, uid);
      if (!list.length) continue;
      if (p.chat_id === chat) {
        this.presses.delete(`${p.post}:${uid}`);
        this.dropped++;
        continue;
      }
      const r = this.needs(p.post).find((x) => x.chat_id === chat);
      const gone = r ? list.filter((x) => x.t >= r.from) : [];
      for (const x of gone) this.skip(x);
      if (gone.length) this.dropped++;
    }
  }
  /** Bu bosish ko'chgandan keyin ham hisoblanmaydi. */
  skip(p) {
    this.skipped.add(p.id);
    this.db.q('INSERT OR IGNORE INTO skip VALUES(?)').run(p.id);
    this.presses.set(`${p.post}:${p.uid}`, this.list(p.post, p.uid).filter((x) => x.id !== p.id));
  }
  setMember(chat, uid, ok) {
    this.member.set(`${chat}:${uid}`, ok);
    this.db.q('INSERT OR REPLACE INTO member2 VALUES(?,?,?)').run(chat, uid, ok ? 1 : 0);
  }
  async check(chat, uid) {
    const ok = await isMember(this.api, chat, uid);
    this.setMember(chat, uid, ok);
    return ok;
  }

  // ---------- majburiy obuna ----------
  /** Obuna bo'linmagan kanallar: avval postning o'z kanali, keyin majburiylari. */
  async missing(p, uid) {
    const own = async () => (this.member.get(`${p.chat_id}:${uid}`) || await this.check(p.chat_id, uid) ? null : { title: p.channel || `@${p.username}`, url: this.url(p) });
    const extra = async (r) => {
      try {
        return await isMember(this.api, r.chat_id, uid) ? null : { title: r.title, url: r.url };
      } catch (e) {
        if (!NO_ACCESS.test(e.message)) throw e;
        if (!this.told.has(r.chat_id)) this.log(`Majburiy kanal tekshirilmayapti, bot admin emas: ${r.title}`);
        this.told.add(r.chat_id); // ovoz berish to'xtab qolmasin; bot admin qilinsa, talab o'zi ishga tushadi
        return null;
      }
    };
    return (await Promise.all([own(), ...this.needs(p.post).map(extra)])).filter(Boolean);
  }
  needSub(list, callback_data, label) {
    const many = list.length > 1;
    const text = many ? '❗️ Ovoz berish uchun avval shu kanallarning hammasiga obuna bo‘ling 👇\n\nKeyin shu yerga qaytib, «Obuna bo‘ldim» tugmasini bosing.'
      : `❗️ Ovoz berish uchun avval «${list[0].title}» kanaliga obuna bo‘ling.\n\n1. Kanal tugmasini bosib, obuna bo‘ling.\n2. Shu yerga qaytib, «Obuna bo‘ldim» tugmasini bosing.`;
    return { ok: false, text: `${text}${label ? `\n\nTanlovingiz: ${label}` : ''}`,
      rows: [...list.map((x) => [{ text: `📢 ${x.title}`, url: x.url }]), [{ text: label ? '✅ Obuna bo‘ldim, ovoz berish' : '✅ Obuna bo‘ldim', callback_data }]] };
  }

  // ---------- ovoz ----------
  name(p, opt) {
    const o = p.options.find((x) => x.id === opt);
    return p.kind === 'vote' ? o.text : `${o.text} ${p.title}`;
  }
  open(p) { return [{ text: '📢 Postni ochish', url: this.url(p) }]; }
  already(p, opt) { return { ok: true, rows: [this.open(p)], text: `✅ Siz allaqachon ovoz bergansiz: ${this.name(p, opt)}\n${p.kind === 'vote' ? 'Har kim faqat bir marta ovoz beradi.' : 'Ovozingiz hisobda turibdi, qayta bosish shart emas.'}` }; }
  /** Yangi bosish: obuna darhol tekshiriladi. Qaytadi: javob matni va tugmalari. */
  async vote(x) {
    const p = this.posts.get(x.post);
    const first = this.list(x.post, x.uid)[0];
    if (first && first.id !== x.id && this.member.get(`${p.chat_id}:${x.uid}`)) return this.already(p, first.opt);
    const list = await this.missing(p, x.uid);
    if (list.length) {
      for (const y of [x, ...this.list(x.post, x.uid)]) this.skip(y); // odam obuna bo'lib, qaytadan tanlaydi
      return this.needSub(list, `b:${x.post}:${x.opt}`, this.name(p, x.opt));
    }
    const mine = this.list(x.post, x.uid)[0];
    if (mine && mine.id !== x.id) return this.already(p, mine.opt);
    return { ok: true, rows: [this.open(p)], text: `✅ Ovozingiz qabul qilindi: ${this.name(p, x.opt)}` };
  }
  /** /start: obuna bo'lmaganga obuna, obunachiga variantlar, ovoz berganga o'z tanlovi. */
  async home(uid) {
    const p = this.main;
    const mine = this.list(p.post, uid)[0];
    if (mine && this.member.get(`${p.chat_id}:${uid}`)) return this.already(p, mine.opt);
    const list = await this.missing(p, uid);
    if (list.length) return this.needSub(list, `j:${p.post}`);
    if (mine) return this.already(p, mine.opt);
    return { ok: true, text: `🗳 ${p.title}\n\nQaysi birini qo‘llab-quvvatlaysiz? Pastdan tanlang 👇\n\nHar kim bir marta ovoz beradi. Avval ovoz bergan bo‘lsangiz, ovozingiz hisobda turibdi, qayta bosish shart emas.`,
      rows: [...p.options.map((o) => [{ text: o.text, callback_data: `b:${p.post}:${o.id}` }]), this.open(p)] };
  }
  url(p) { return `https://t.me/${p.username}/${p.message_id}`; }

  // ---------- sonlar ----------
  counts() {
    const n = new Map();
    for (const p of this.cfg.posts) for (const o of p.options) n.set(o.id, o.n);
    const voters = new Set();
    const pressed = new Set();
    const outside = new Set();
    let added = 0;
    const by = new Map();
    for (const list of this.presses.values()) {
      if (!list.length) continue;
      const { post, uid, opt } = list[0];
      pressed.add(uid);
      const ok = this.member.get(`${this.posts.get(post).chat_id}:${uid}`);
      if (ok === false) outside.add(uid);
      if (!ok) continue;
      n.set(opt, n.get(opt) + 1);
      by.set(post, (by.get(post) || 0) + 1);
      voters.add(uid);
      added++;
    }
    return { n, by, added, voters: voters.size, pressed: pressed.size, outside: outside.size };
  }
  pending(max = 10) {
    const out = new Map();
    for (const [key, list] of this.presses) {
      if (!list.length) continue;
      const uid = list[0].uid;
      const chat = this.posts.get(list[0].post).chat_id;
      if (!this.member.has(`${chat}:${uid}`)) out.set(`${chat}:${uid}`, [chat, uid]);
      if (out.size >= max) break;
    }
    return [...out.values()];
  }
  keyboard(p, n) {
    return { inline_keyboard: p.options.map((o) => [{ text: p.kind === 'vote' ? `${o.text} — ${n.get(o.id)}` : `${o.text} ${n.get(o.id)}`, url: `https://t.me/${this.cfg.bot}?start=b_${p.post}_${o.id}` }]) };
  }

  start() {
    this.running = true;
    this.loop = Promise.all([this.checking(), this.drawing()]);
  }
  async stop() {
    this.running = false;
    await this.loop;
  }
  /** Navbatdan kelganlarning obunasi: sekundiga ~20 ta, xato bo'lsa keyinroq qayta. */
  async checking() {
    while (this.running) {
      const list = this.pending();
      if (!list.length) this.ready = true;
      const res = await Promise.allSettled(list.map(([chat, uid]) => this.check(chat, uid)));
      const bad = res.find((r) => r.status === 'rejected');
      if (bad) this.log(`Obuna tekshiruvi kechikdi: ${bad.reason.message}`);
      await sleep(bad ? this.checkMs * 4 : this.checkMs);
    }
  }
  /** Bitta kanalda editMs da bitta tahrir (Telegram: daqiqasiga ~20 ta). */
  async drawing() {
    let told = 0;
    let last = '';
    while (this.running) {
      await sleep(Math.min(1000, this.editMs));
      if (!this.ready) continue;
      const now = this.counts();
      const all = JSON.stringify([...now.n.values()]);
      if (all !== last) {
        last = all;
        this.onCount(now);
        if (Date.now() - told > 60e3) {
          told = Date.now();
          this.log(`Jonli sanoq${this.cfg.publish ? '' : ' (sinov, postga yozilmadi)'}: +${now.added} | ${this.main.options.map((o) => now.n.get(o.id)).join(' ')} | qolgan postlar ${this.cfg.posts.slice(1).reduce((s, p) => s + p.options.reduce((a, o) => a + now.n.get(o.id), 0), 0)}`);
        }
      }
      if (!this.cfg.publish) continue;
      const jobs = [];
      for (const chat of new Set(this.cfg.posts.map((p) => p.chat_id))) {
        if ((this.drawn.get(chat) || 0) + this.editMs > Date.now()) continue;
        const changed = this.cfg.posts.filter((p) => p.chat_id === chat && this.shown.get(p.post)?.key !== this.key(p, now.n));
        const p = changed.sort((a, b) => (this.shown.get(a.post)?.at || 0) - (this.shown.get(b.post)?.at || 0))[0];
        if (p) jobs.push(this.draw(p, now.n));
      }
      await Promise.all(jobs);
    }
  }
  key(p, n) { return p.options.map((o) => n.get(o.id)).join(); }
  async draw(p, n) {
    this.drawn.set(p.chat_id, Date.now());
    try {
      await this.edit('editMessageReplyMarkup', { chat_id: p.chat_id, message_id: p.message_id, reply_markup: this.keyboard(p, n) })
        .catch((e) => { if (!/not modified/i.test(e.message)) throw e; });
      this.shown.set(p.post, { key: this.key(p, n), at: Date.now() });
    } catch (e) {
      this.log(`Post yangilanmadi (${p.username}/${p.message_id}): ${e.message}`);
      this.shown.set(p.post, { key: null, at: Date.now() });
      this.drawn.set(p.chat_id, Date.now() + this.editMs * 3);
    }
  }
}

module.exports = { Live };
