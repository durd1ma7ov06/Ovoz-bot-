'use strict';
// Eski baza ochilguncha adminlar menyusi: botning o'zi, lekin vaqtinchalik bazada (data/panel.db).
// Yangi post va konkurslar 1000 dan raqamlanadi, shuning uchun eski baza bilan to'qnashmaydi; ko'chgach mergePanel qo'shadi.
const fs = require('node:fs');
const openDb = require('./db-node');

const FROM = 1000;
const CONTEST = 900; // eski konkursning vaqtincha ko'rinishi (asl raqami ko'chgach ma'lum bo'ladi)
const fmt = (n) => String(n).replace(/\B(?=(\d{3})+$)/g, ' ');
const NOTE = '\n\n💡 Bot yangi serverga ko‘chmoqda. Boshqa adminlar va to‘liq sozlamalar taxminan 05:00 da qo‘shiladi, hozir yaratganlaringiz saqlanib qoladi.';
const WAIT = '⏳ Yakunlash va o‘chirish eski ovozlar ko‘chgach (taxminan 05:00) ochiladi. Hozir yakunlansa, natija noto‘g‘ri chiqadi.';
const btn = (text, callback_data) => ({ text, callback_data });

const makePanel = (ServerBot) => class PanelBot extends ServerBot {
  constructor(opts) {
    super(opts);
    this.live = null;
    this.cfg = opts.cfg;
    this.seed(opts.admins);
  }
  seed(admins) {
    const { cfg } = this;
    this.old = new Map(cfg.posts.map((p) => [p.post, p]));
    this.db.exec('BEGIN');
    for (const p of cfg.posts) {
      if (this.post(p.post)) continue;
      this.q("INSERT INTO posts(id,chat_id,message_id,owner_id,kind,title,secure,status,created_at) VALUES(?,?,?,?,?,?,0,'active',?)")
        .run(p.post, p.chat_id, p.message_id, this.mainAdmin, p.kind, p.title, Date.now());
      for (const o of p.options) {
        this.q('INSERT INTO options VALUES(?,?,?)').run(o.id, p.post, o.text);
        this.q('INSERT INTO tally VALUES(?,?,?)').run(p.post, o.id, o.n);
      }
      this.setLinked(p.post, true);
      if (p.contest) this.q('INSERT INTO contest_posts VALUES(?,?,0)').run(p.post, CONTEST);
    }
    const c = cfg.posts.find((p) => p.contest);
    if (c && !this.contest(CONTEST)) {
      this.q("INSERT INTO contests(id,chat_id,owner_id,title,winners,single,secure,status,created_at) VALUES(?,?,?,?,1,0,0,'active',?)")
        .run(CONTEST, c.chat_id, this.mainAdmin, c.contest, Date.now());
      this.setContestLinked(CONTEST, true);
    }
    if (!this.q("SELECT 1 FROM meta WHERE k='panel'").get()) {
      for (const a of admins) if (a.id !== this.mainAdmin) this.q('INSERT OR IGNORE INTO admins VALUES(?,?,?,?)').run(a.id, a.name, this.mainAdmin, Date.now());
      for (const [t, n] of [['posts', FROM - 1], ['options', FROM * 10 - 1], ['contests', FROM - 1]]) {
        this.db.exec(`DELETE FROM sqlite_sequence WHERE name='${t}'; INSERT INTO sqlite_sequence(name,seq) VALUES('${t}',${n})`);
      }
      this.q("INSERT INTO meta VALUES('panel','1')").run();
    }
    if (cfg.required && !this.q("SELECT 1 FROM meta WHERE k='panel_req'").get()) {
      for (const r of cfg.required) {
        this.q('INSERT OR IGNORE INTO subs VALUES(?,?,?,NULL,0)').run(r.chat_id, r.title, r.username);
        for (const id of r.posts) this.q('INSERT OR IGNORE INTO required VALUES(?,?,?,?)').run(...this.scopeOf(id), r.chat_id, r.from * 1000);
      }
      this.q("INSERT INTO meta VALUES('panel_req','1')").run();
    }
    this.db.exec('COMMIT');
  }
  /** Jonli sanoq uchun majburiy kanallar: admin menyuda o'zgartirsa, darhol kuchga kiradi. */
  needs(post) {
    return this.requiredOf(post).map((s) => ({ chat_id: s.chat_id, title: s.title, url: s.username ? `https://t.me/${s.username}` : s.link, from: Math.floor(s.at / 1000) }));
  }
  /** Bot admin bo'lgan ma'lum kanallar menyuda darhol chiqadi. */
  async addChannels() {
    for (const id of this.cfg.channels) {
      if (this.channel(id) || this.q('SELECT 1 FROM removed_channels WHERE chat_id=?').get(id)) continue;
      try {
        const [chat, me] = await Promise.all([this.api('getChat', { chat_id: id }), this.api('getChatMember', { chat_id: id, user_id: this.me.id })]);
        if (me.status === 'administrator' && me.can_post_messages) this.saveChannel(chat);
      } catch (e) { this.log(`Kanal olinmadi: ${e.message}`); }
    }
    for (const s of this.q('SELECT * FROM subs').all()) { // menyuda «bot admin emas» belgisi to'g'ri tursin
      const ok = await this.api('getChatMember', { chat_id: s.chat_id, user_id: this.me.id }).then((m) => m.status === 'administrator', (e) => (e.code === 400 || e.code === 403 ? false : !s.broken));
      this.q('UPDATE subs SET broken=? WHERE chat_id=?').run(ok ? 0 : 1, s.chat_id);
    }
  }

  /** Shu xabar bilan panel shug'ullanadimi (qolganlari jonli sanoqqa yoki kutish bazasiga). */
  wants(u) {
    const m = u.message;
    const cb = u.callback_query;
    if (!cb && !(m && m.chat.type === 'private')) return false;
    const x = cb ? /^(?:v|b|bu):(\d+):/.exec(cb.data || '') : /^\/start [bv]_(\d+)/.exec(m.text || '');
    if (x) return Number(x[1]) >= FROM;
    if (cb && /^c:/.test(cb.data || '')) return true;
    if (cb && /^j:/.test(cb.data || '')) return false;
    return this.isAdmin((m || cb).from.id);
  }
  /** Kanal voqealari: yangi kanal ulash, forward qilingan premium post, kanaldan chiqqanlar. */
  watches(u) { return !!u.channel_post || !!u.chat_member || (!!u.my_chat_member && u.my_chat_member.chat.type === 'channel'); }

  async poll() {} // xabarlarni kutish rejimi olib beradi
  sync(live) {
    this.live = live;
    for (const p of this.cfg.posts) {
      const now = new Map(this.results(p.post).options.map((o) => [o.id, o.n]));
      const changed = p.options.filter((o) => now.get(o.id) !== live.n.get(o.id));
      for (const o of changed) this.q('UPDATE tally SET n=? WHERE post_id=? AND option_id=?').run(live.n.get(o.id), p.post, o.id);
      if (changed.length) this.touchViews(p.post);
    }
  }

  // ---------- ko'chayotgan postlar: sonini jonli sanoq yuritadi ----------
  scheduleRender(id) { if (!this.old?.has(id)) super.scheduleRender(id); }
  async render(id) { if (!this.old.has(id)) return super.render(id); }
  summary(id) {
    if (!this.old.has(id)) return super.summary(id);
    const p = this.post(id);
    const { options, total } = this.results(id);
    return `📊 ${p.title}\n📢 ${this.channel(p.chat_id)?.title || ''}\n🟢 Faol\n\n${p.kind === 'vote' ? `${this.bars(options, total)}\n\nJami: ${total}` : `❤️ Jami: ${total}`}` +
      `\n18:14 dan beri qo‘shilgan: ${this.live?.by.get(id) || 0}\n${this.link(p)}\n\n💡 Son vaqtinchalik: baza ko‘chgach takror ovozlar chiqarib tashlanadi.`;
  }
  bars(options, total) {
    return [...options].sort((a, b) => b.n - a.n).map((o, i) => {
      const pct = total ? Math.round((o.n * 100) / total) : 0;
      return `${i + 1}. ${o.label}\n${'▓'.repeat(Math.round(pct / 10)).padEnd(10, '░')} ${o.n} ta · ${pct}%`;
    }).join('\n');
  }
  postKeyboard(p) {
    if (!this.old.has(p.id)) return super.postKeyboard(p);
    const { id } = p;
    const contest = this.contestOf(id);
    return { inline_keyboard: [[btn('🔄 Yangilash', `m:${id}`), btn('✏️ Tahrirlash', `e:${id}`)], [this.requiredButton(...this.scopeOf(id))],
      ...(contest ? [] : [[btn('🏆 G‘oliblar', `n:p:${id}`)], [btn('🔒 Yakunlash', `x:${id}`)]]),
      [btn('⬅️ Orqaga', contest ? `g:p:${CONTEST}:0` : 's:0')]] };
  }
  async manage(cb, action, id) {
    if (this.old.has(id) && !['m', 'e', 'et', 'eo'].includes(action)) return this.answer(cb, WAIT, true);
    return super.manage(cb, action, id);
  }
  async applyEdit(uid, w, msg) {
    if (this.old.has(w.editId) && this.premiumText(msg) && !this.channelPremium()) {
      w.retryId = msg.message_id;
      return this.send(uid, '✨ Yangi matnda premium emoji bor, bot orqali tahrirlansa u oddiy emojiga aylanadi. Bunday postni kanalning o‘zida tahrirlang yoki premium emojisiz yuboring.',
        { inline_keyboard: [[btn('❌ Bekor', `m:${w.editId}`)]] });
    }
    return super.applyEdit(uid, w, msg);
  }
  async contestCallback(cb, parts) {
    if (Number(parts[2]) === CONTEST && ['l', 'x', 'xx', 'd', 'dc', 'db'].includes(parts[1])) return this.answer(cb, WAIT, true);
    return super.contestCallback(cb, parts);
  }
  contestKeyboard(c) {
    if (c.id !== CONTEST) return super.contestKeyboard(c);
    return super.contestKeyboard(c).filter((row) => !/^g:[ld]:/.test(row[0].callback_data));
  }
  setContest(id, field, value) {
    super.setContest(id, field, value);
    if (id === CONTEST) this.q('INSERT OR REPLACE INTO meta VALUES(?,?)').run(`cedit:${field}`, String(value)); // ko'chgach asl konkursga o'tadi
  }
  contestText(c, live) {
    const text = super.contestText(c, live);
    if (c.id !== CONTEST) return text;
    // G'oliblar soni va like qoidasi eski bazada: noma'lum narsani ko'rsatmaymiz
    const known = this.q("SELECT 1 FROM meta WHERE k='cedit:winners'").get();
    return text.split('\n').filter((l) => !(known ? /^(🗳|🚫)/u : /^(🗳|— — —|🚫)/u).test(l)).join('\n').replace(known ? /$^/ : / \(g‘oliblar soni: \d+\)/, '') + '\n\n💡 Sonlar vaqtinchalik: baza ko‘chgach takror ovozlar chiqarib tashlanadi.';
  }

  // ---------- ekranlardagi izoh ----------
  noted(text) { return /^(📝 Postlar|🏆 Konkurslar|👥 Adminlar)/u.test(text) ? text + NOTE : text; }
  send(id, text, kb) { return super.send(id, this.noted(text), kb); }
  show(cb, text, kb) { return cb.message ? super.show(cb, this.noted(text), kb) : super.show(cb, text, kb); }

  /** Ko'rinishi avvalgidek: 18:13 dagi oxirgi statistika + shundan keyingi ovozlar. */
  async stats(uid, cb) {
    const { base } = this.cfg;
    const src = this.source;
    const l = this.live || { added: 0, voters: 0 };
    const one = (sql) => this.q(sql).get();
    const votes = one('SELECT COALESCE(SUM(n),0) AS n FROM tally').n + base.extra;
    const p = one("SELECT COALESCE(SUM(status IN ('active','closing','closed')),0) AS n, COALESCE(SUM(status='active'),0) AS active, COALESCE(SUM(removed),0) AS removed FROM posts");
    const c = one("SELECT COALESCE(SUM(status IN ('active','closing','closed')),0) AS n, COALESCE(SUM(status='active'),0) AS active FROM contests");
    const channels = this.q(`SELECT c.chat_id, c.title,
      (SELECT COUNT(*) FROM posts p WHERE p.chat_id=c.chat_id AND p.status IN ('active','closing','closed')) AS posts,
      (SELECT COALESCE(SUM(t.n),0) FROM posts p JOIN tally t ON t.post_id=p.id WHERE p.chat_id=c.chat_id) AS votes
      FROM channels c WHERE c.active=1 ORDER BY votes DESC LIMIT 15`).all();
    const sizes = await Promise.all(channels.map((x) => this.api('getChatMemberCount', { chat_id: x.chat_id }).catch(() => null)));
    const flow = (id) => {
      const [a, b] = base.flow[id] || [0, 0];
      const f = src?.flow.get(id) || { in: 0, out: 0 };
      return `+${fmt(a + f.in)} keldi, −${fmt(b + f.out)} ketdi`;
    };
    const text = ['📊 STATISTIKA', '',
      '👥 Botdagi odamlar',
      `✅ Hozir botda: ${fmt(base.here)}`,
      `❌ Chiqib ketgan: ${fmt(base.gone)} (bugun ${fmt(base.gone)})`,
      `📈 Jami kirgan: ${fmt(base.total)}`,
      `➕ Yangi: 24 soatda ${fmt(base.day)} · 7 kunda ${fmt(base.week)}`,
      `🔥 24 soatda faol: ${fmt(base.live)}`,
      `👉 18:14 dan beri yozgan: ${fmt(src?.writers.size || 0)} · to‘xtatgan: ${fmt(src?.blocked.size || 0)}`, '',
      '❤️ Ovozlar',
      `📥 Jami ovoz: ${fmt(votes)} · 18:14 dan beri +${fmt(votes - base.votes)}`,
      `🙂 Ovoz bergan odam: ${fmt(base.people)} · keyin yana ${fmt(l.voters)}`,
      `⛔️ Obunadan chiqib bekor bo‘lgan: ${fmt(base.removed + p.removed + (src?.dropped || 0))}`, '',
      `📝 Postlar: ${fmt(p.n)} (faol ${fmt(p.active)})`,
      `🏆 Konkurslar: ${fmt(c.n)} (faol ${fmt(c.active)})`,
      ...(channels.length ? ['', '📢 Kanallar'] : []),
      ...channels.flatMap((x, i) => [`📌 ${x.title}${typeof sizes[i] === 'number' ? ` — ${fmt(sizes[i])} obunachi` : ''}`,
        `     ${fmt(x.posts)} ta post · ${fmt(x.votes)} ta ovoz`, `     7 kunda: ${flow(x.chat_id)}`]),
      '', `⏰ Yangilandi: ${this.clock()}`,
      '💡 «Botdagi odamlar» 18:13 dagi holat. Yangi kelganlar baza ko‘chgach aniq qo‘shiladi.'].join('\n');
    return this.screen(uid, cb, text, [[btn('🔄 Yangilash', 'u:'), btn('📝 Postlar', 's:0')], [btn('🏆 Konkurslar', 'g:list'), btn('📢 Kanallar', 'k:list')]]);
  }
};

/** Panelda yaratilganlarni ko'chgan bazaga bir marta qo'shadi. */
function mergePanel(bot, file, log, first) {
  if (!fs.existsSync(file) || bot.q("SELECT 1 FROM meta WHERE k='panel_merged'").get()) return;
  bot.db.exec(`ATTACH '${file.replaceAll("'", "''")}' AS p`);
  try {
    bot.db.exec('BEGIN');
    const copy = (t, where = '1') => bot.db.exec(`INSERT OR IGNORE INTO main.${t} SELECT * FROM p.${t} WHERE ${where}`);
    copy('posts', `id>=${FROM}`);
    copy('contests', `id>=${FROM}`);
    // Vaqtinchalik konkurs raqami asl konkursnikiga almashadi
    const twin = bot.q(`SELECT post_id FROM p.contest_posts WHERE contest_id=${CONTEST} AND post_id<${FROM} LIMIT 1`).get();
    const real = twin && bot.contestOf(twin.post_id);
    if (twin && !real) copy('contests', `id=${CONTEST}`);
    if (real) bot.db.exec(`INSERT OR IGNORE INTO main.contest_posts SELECT post_id, ${real.id}, source_msg FROM p.contest_posts WHERE contest_id=${CONTEST} AND post_id>=${FROM}`);
    for (const t of ['options', 'votes', 'contest_posts', 'content', 'linked', 'premium', 'shares']) copy(t, `post_id>=${FROM}`); // tally ni triggerlar yuritadi
    copy('required', `ref>=${FROM}`);
    for (const t of ['subs', 'channels', 'admins', 'verified', 'users']) copy(t);
    // Eski postlarda panel orqali qilingan tahrirlar
    for (const r of bot.q(`SELECT c.post_id, c.json, x.title FROM p.content c JOIN p.posts x ON x.id=c.post_id WHERE c.post_id<${FROM}`).all()) {
      const now = JSON.parse(r.json);
      const old = bot.content(r.post_id);
      bot.saveContent(r.post_id, now.file || !old ? now : { ...old, text: now.text, entities: now.entities, custom: now.custom });
      bot.q('UPDATE posts SET title=? WHERE id=?').run(r.title, r.post_id);
    }
    if (real) for (const r of bot.q("SELECT k, v FROM p.meta WHERE k LIKE 'cedit:%'").all()) bot.setContest(real.id, r.k.slice(6), r.k === 'cedit:winners' ? Number(r.v) : r.v);
    copy('meta', "k LIKE 'won:%' OR k LIKE 'linked:%' OR k LIKE 'noedit:%' OR k LIKE 'audit:%' OR k='channel_premium'");
    bot.db.exec('UPDATE main.channels SET active=0 WHERE chat_id IN (SELECT chat_id FROM p.removed_channels)');
    copy('removed_channels');
    if (first) bot.db.exec(`DELETE FROM main.admins WHERE user_id=${Number(first)} AND user_id NOT IN (SELECT user_id FROM p.admins)`);
    // Majburiy obuna: talab ko'chgandan keyingi yangi ovozlarga qo'llanadi
    for (const r of bot.q(`SELECT scope, ref, chat_id FROM p.required WHERE ref<${FROM}`).all()) {
      const to = r.scope === 'p' ? bot.post(r.ref) && bot.scopeOf(r.ref) : real ? ['c', real.id] : twin && ['c', CONTEST];
      if (to) bot.q('INSERT OR IGNORE INTO required VALUES(?,?,?,?)').run(...to, r.chat_id, Date.now());
    }
    bot.db.exec("INSERT INTO main.meta VALUES('panel_merged','1')");
    bot.db.exec('COMMIT');
  } catch (e) {
    bot.db.exec('ROLLBACK');
    throw e;
  } finally {
    bot.db.exec('DETACH p');
  }
  log(`Admin panelda yaratilganlar qo‘shildi: ${bot.q('SELECT COUNT(*) AS n FROM posts WHERE id>=?').get(FROM).n} ta post`);
  for (const { id } of bot.q("SELECT id FROM posts WHERE id>=? AND status='active'").all(FROM)) bot.scheduleRender(id);
}

module.exports = { makePanel, mergePanel };
