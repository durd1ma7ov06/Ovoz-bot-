'use strict';
// Konkurs: har bir ishtirokchi kanalda alohida like post bo'ladi, eng ko'p like yig'ganlar g'olib.
// Bu sinf VoteBot uchun asos: this.q, this.api, this.show va boshqalar bot.js da.

const { hasPremium } = require('./emoji');
const { UiPart } = require('./ui');
const { heading } = require('./text');
const PUBLISH_MS = 3000; // Telegram bitta kanalga daqiqasiga ~20 ta postga ruxsat beradi
const VIEW_MS = 4000;
const MAX_ITEMS = 100;
const PAGE = 10;
const place = (n) => ({ 1: '🥇', 2: '🥈', 3: '🥉' }[n] || `${n}.`);
const btn = (text, callback_data) => ({ text, callback_data });

class ContestPart extends UiPart {
  contest(id) { return this.q('SELECT * FROM contests WHERE id=?').get(id); }
  contestOf(postId) {
    return this.q('SELECT c.* FROM contests c JOIN contest_posts cp ON cp.contest_id=c.id WHERE cp.post_id=?').get(postId);
  }

  /** Reyting: teng ovoz olganlar bir xil o'rinda turadi. */
  ranking(cid) {
    const rows = this.q(`SELECT p.id, p.title, p.status, p.chat_id, p.message_id, p.removed,
      (SELECT COALESCE(SUM(n),0) FROM tally t WHERE t.post_id=p.id) AS n
      FROM posts p JOIN contest_posts cp ON cp.post_id=p.id
      WHERE cp.contest_id=? AND p.status IN ('active','closing','closed') ORDER BY n DESC, p.id`).all(cid);
    rows.forEach((r, i) => { r.rank = i && rows[i - 1].n === r.n ? rows[i - 1].rank : i + 1; });
    return rows;
  }

  drafts(cid, uid) {
    return this.q(`SELECT p.id, p.title FROM posts p JOIN contest_posts cp ON cp.post_id=p.id
      WHERE cp.contest_id=? AND p.owner_id=? AND p.status='draft' ORDER BY p.id`).all(cid, uid);
  }
  queuedCount(cid) {
    return this.q(`SELECT COUNT(*) AS n FROM posts p JOIN contest_posts cp ON cp.post_id=p.id
      WHERE cp.contest_id=? AND p.status='queued'`).get(cid).n;
  }

  /** Hali kanalga joylanmagan ishtirokchilarning asl xabarlari: ularni o'chirib bo'lmaydi. */
  pendingSources(uid) {
    const w = this.wizards.get(uid);
    const cid = w && w.step === 'g_items' ? w.contestId : 0;
    return this.q(`SELECT cp.source_msg AS m FROM contest_posts cp JOIN posts p ON p.id=cp.post_id
      WHERE p.owner_id=? AND (p.status='queued' OR (p.status='draft' AND cp.contest_id=?))`).all(uid, cid).map((r) => r.m);
  }

  // ---------- ekranlar ----------
  screen(uid, cb, text, rows) {
    const kb = { inline_keyboard: rows };
    return cb ? this.show(cb, text, kb) : this.send(uid, text, kb);
  }

  contestList(uid, cb) {
    const w = this.wizards.get(uid);
    if (w && w.step.startsWith('g_')) this.wizards.delete(uid);
    const list = this.q(`SELECT * FROM contests WHERE status NOT IN ('draft','deleted')
      AND chat_id NOT IN (SELECT chat_id FROM removed_channels) ORDER BY id DESC LIMIT 20`).all();
    return this.screen(uid, cb, '🏆 Konkurslar\n\nHar bir ishtirokchi kanalga alohida like post bo‘lib chiqadi. Eng ko‘p like yig‘gan g‘olib bo‘ladi.' +
      (list.length ? '\n\nKonkursni tanlang 👇' : ''), [
      ...list.map((c) => [btn(`${c.status === 'closed' ? '🔒' : '🟢'} ${c.title} · ${this.channel(c.chat_id).title}`, `g:v:${c.id}`)]),
      [btn('➕ Yangi konkurs', 'g:new')]]);
  }

  contestText(c, live) {
    const rows = this.ranking(c.id);
    const queued = this.queuedCount(c.id);
    const total = rows.reduce((s, r) => s + r.n, 0);
    const win = (r) => r.n > 0 && r.rank <= c.winners;
    const state = { active: '🟢 Faol', closing: '⏳ Yakuniy tekshiruv', closed: '🔒 Yakunlangan' }[c.status];
    const out = [`🏆 ${c.title}`, `📢 ${this.channel(c.chat_id).title}`, state,
      `🗳 ${c.single ? 'Har kim 1 ta ishtirokchiga like beradi' : 'Har kim istagancha ishtirokchiga like beradi'}`, this.modeLine(this.contestLinked(c.id)), this.requiredLine('c', c.id), ''];
    if (queued) out.push(`⏳ Kanalga joylanmoqda, ${queued} ta qoldi`, '');
    const waiting = c.status === 'active' ? this.waiting(c.id) : [];
    if (waiting.length) {
      out.push(`👉 NAVBAT SIZDA: ${waiting.length} ta postni kanalga o‘zingiz yuboring`, `✨ ${waiting.slice(0, 10).map((p) => p.title).join(', ')}${waiting.length > 10 ? '…' : ''}`,
        '', this.howTo(c.chat_id), ...(waiting.length > 1 ? ['Hammasini birdan belgilab yuborsa ham bo‘ladi.'] : []), '');
    }
    const line = (r) => `${place(r.rank)} ${r.title} — ${r.n} ❤️`;
    if (c.status === 'closed') {
      const winners = rows.filter(win).slice(0, 30);
      const rest = rows.filter((r) => !win(r));
      out.push(winners.length ? '🎉 G‘OLIBLAR' : 'Hech kim like yig‘madi.');
      for (const r of winners) out.push(line(r), this.link(r));
      if (winners.length > c.winners) out.push('', '⚖️ Teng ovoz sababli g‘oliblar soni belgilanganidan ko‘p.');
      const max = winners.length > 10 ? 5 : 20; // xabar 4096 belgidan oshmasin
      if (rest.length) out.push('', 'Qolganlar:', ...rest.slice(0, max).map(line));
      if (rest.length > max) out.push(`… yana ${rest.length - max} ta`);
    } else {
      out.push(`📊 Reyting (g‘oliblar soni: ${c.winners})`);
      rows.slice(0, 30).forEach((r, i) => {
        if (i && win(rows[i - 1]) && !win(r)) out.push('— — —');
        out.push(line(r));
      });
      if (rows.length > 30) out.push(`… yana ${rows.length - 30} ta`);
    }
    out.push('', `👥 Ishtirokchilar: ${rows.length}`, `❤️ Jami: ${total}`,
      `🚫 Obunadan chiqib bekor bo‘lgan: ${rows.reduce((s, r) => s + r.removed, 0)}`);
    if (live && c.status !== 'closed') out.push(`🔴 Jonli · ${this.clock()}`);
    return out.join('\n');
  }

  contestKeyboard(c) {
    const rows = [[btn('📋 Ishtirokchilar', `g:p:${c.id}:0`)]];
    if (c.status === 'active' && this.waiting(c.id).length) {
      rows.push([btn('🚀 Kutilayotganlarni bot joylasin', `g:plain:${c.id}`)], [btn('❌ Kutilayotganlarni bekor qilish', `g:drop:${c.id}`)]);
    }
    if (c.status === 'active') {
      rows[0].push(btn('➕ Qo‘shish', `g:add:${c.id}`));
      rows.push([this.requiredButton('c', c.id)], [btn(this.toggleText(this.contestLinked(c.id)), `g:l:${c.id}`)],
        [btn('🔒 Yakunlash va g‘oliblarni aniqlash', `g:x:${c.id}`)]);
    }
    if (c.status !== 'closing') rows.push([btn('🗑 Konkursni o‘chirish', `g:d:${c.id}`)]);
    rows.push([btn('⬅️ Konkurslar', 'g:list')]);
    return rows;
  }

  async contestView(uid, cid, cb) {
    const c = this.contest(cid);
    if (!c || ['draft', 'deleted'].includes(c.status)) return this.contestList(uid, cb);
    const w = this.wizards.get(uid);
    if (w && (w.step.startsWith('g_') || w.editId)) this.wizards.delete(uid);
    if (this.waiting(cid).length) await this.checkEditRight(c.chat_id);
    const m = await this.screen(uid, cb, this.contestText(c, true), this.contestKeyboard(c));
    if (c.status !== 'closed') this.watch(uid, 'contest', cid, m);
  }

  // ---------- jonli ekran ----------
  /** Ochiq turgan reyting yoki post ekrani yangi ovoz kelganda o'zi yangilanadi. */
  watch(uid, type, ref, m) {
    if (m && m.message_id) this.q('INSERT OR REPLACE INTO views VALUES(?,?,?,?,NULL)').run(uid, m.message_id, type, ref);
  }
  unwatch(uid) { this.q('DELETE FROM views WHERE user_id=?').run(uid); }

  touchViews(postId) {
    const c = this.contestOf(postId);
    this.q(`UPDATE views SET due=? WHERE due IS NULL AND ((type='post' AND ref=?) OR (type='contest' AND ref=?))`)
      .run(Date.now() + this.viewInterval, postId, c ? c.id : 0);
  }

  async refreshViews() {
    for (const v of this.q('SELECT * FROM views WHERE due IS NOT NULL AND due<=? ORDER BY due LIMIT 10').all(Date.now())) {
      this.q('UPDATE views SET due=NULL WHERE user_id=?').run(v.user_id);
      const item = v.type === 'contest' ? this.contest(v.ref) : this.post(v.ref);
      if (!item || item.status === 'deleted' || !this.isAdmin(v.user_id)) {
        this.unwatch(v.user_id);
        continue;
      }
      const contest = v.type === 'contest';
      await this.ui('editMessageText', {
        chat_id: v.user_id, message_id: v.message_id,
        text: contest ? this.contestText(item, true) : this.summary(item.id),
        reply_markup: contest ? { inline_keyboard: this.contestKeyboard(item) } : this.postKeyboard(item),
        link_preview_options: { is_disabled: true },
      }).catch((e) => { if (!/not modified/i.test(e.message)) this.unwatch(v.user_id); });
    }
  }

  // ---------- tayyorlash ----------
  async contestCallback(cb, [, action, a, b]) {
    const uid = cb.from.id;
    const w = this.wizards.get(uid);
    const step = { ch: 'g_ch', win: 'g_win', one: 'g_one', sec: 'g_sec', mode: 'g_mode', pub: 'g_items', pubp: 'g_items', pub1: 'g_items', undo: 'g_items', cancel: 'g_items' }[action];
    if (step && (!w || w.step !== step)) return this.answer(cb, 'Bu tugma eskirgan. Qaytadan boshlang.', true);
    await this.answer(cb);
    const cancel = [btn('❌ Bekor', 'g:list')];

    switch (action) {
      case 'new': {
        const list = this.q('SELECT * FROM channels WHERE active=1').all();
        if (!list.length) return this.askChannel(uid, false);
        this.wizards.set(uid, { step: 'g_ch' });
        return this.screen(uid, cb, 'Konkurs qaysi kanalda o‘tadi?', [...list.map((c) => [btn(c.title, `g:ch:${c.chat_id}`)]), cancel]);
      }
      case 'ch':
        if (!this.channel(Number(a))?.active) return this.contestList(uid, cb);
        this.wizards.set(uid, { step: 'g_title', chatId: Number(a) });
        return this.screen(uid, cb, 'Konkurs nomini yozing. Masalan: Eng yaxshi rasm', [cancel]);
      case 'win': return this.setWinners(uid, w, Number(a), cb);
      case 'one':
        w.single = Number(a);
        w.step = 'g_sec';
        return this.screen(uid, cb, 'Nakrutkadan himoya darajasi:\n\n🛡 Kuchli — obuna + birinchi marta botda «odam ekanini» tekshirish\n🔓 Oddiy — faqat obuna tekshiriladi',
          [[btn('🛡 Kuchli', 'g:sec:1'), btn('🔓 Oddiy', 'g:sec:0')], cancel]);
      case 'sec':
        w.secure = Number(a);
        w.step = 'g_mode';
        return this.screen(uid, cb, this.modeText(), [...this.modeRow('g:mode'), cancel]);
      case 'l': {
        const c = this.contest(Number(a));
        if (c && c.status === 'active') {
          this.setContestLinked(c.id, !this.contestLinked(c.id));
          this.renderContest(c.id);
        }
        return this.contestView(uid, Number(a), cb);
      }
      case 'mode': {
        const { id } = this.q(`INSERT INTO contests(chat_id,owner_id,title,winners,single,secure,status,created_at)
          VALUES(?,?,?,?,?,?,'draft',?) RETURNING id`).get(w.chatId, uid, w.title, w.winners, w.single, w.secure, Date.now());
        this.setContestLinked(id, a === '1');
        return this.collect(uid, id, cb);
      }
      case 'add': {
        const c = this.contest(Number(a));
        if (!c || c.status !== 'active') return this.contestView(uid, Number(a), cb);
        return this.collect(uid, c.id, cb);
      }
      case 'undo': {
        const last = this.drafts(w.contestId, uid).at(-1);
        if (last) this.dropDraft(last.id);
        return this.itemsScreen(uid, w.contestId, cb);
      }
      case 'cancel':
        this.clearDrafts(w.contestId, uid);
        this.wizards.delete(uid);
        this.q("DELETE FROM contests WHERE id=? AND status='draft'").run(w.contestId);
        return this.contestList(uid, cb);
      case 'pubp': return this.publishContest(uid, w.contestId, cb, true);
      case 'pub': case 'pub1': return this.publishContest(uid, w.contestId, cb);
      case 'plain': case 'drop':
        for (const p of this.waiting(Number(a))) this.q('UPDATE posts SET status=? WHERE id=?').run(action === 'plain' ? 'queued' : 'deleted', p.id);
        this.tick();
        return this.contestView(uid, Number(a), cb);
      case 'retry': return this.retryPost(uid, Number(a), cb);
      case 'v': return this.contestView(uid, Number(a), cb);
      case 'p': return this.participants(uid, Number(a), Number(b) || 0, cb);
      case 'd': case 'dc': case 'db': return this.deleteContest(uid, Number(a), action, cb);
      case 'x': case 'xx': return this.closeContest(uid, Number(a), action === 'xx', cb);
      default: return this.contestList(uid, cb);
    }
  }

  setWinners(uid, w, n, cb) {
    w.winners = n;
    w.step = 'g_one';
    return this.screen(uid, cb, 'Bitta odam nechta ishtirokchiga like bera oladi?', [
      [btn('1️⃣ Faqat bittasiga', 'g:one:1')], [btn('❤️ Istaganlarining hammasiga', 'g:one:0')], [btn('❌ Bekor', 'g:list')]]);
  }

  contestMessage(uid, w, msg) {
    const text = (msg.text || '').trim();
    if (w.step === 'g_title') {
      if (!text) return this.send(uid, 'Konkurs nomini matn qilib yozing.');
      w.title = text.replace(/\s+/g, ' ').slice(0, 60);
      w.step = 'g_win';
      return this.screen(uid, null, 'G‘oliblar nechta bo‘ladi? Tanlang yoki raqam yozing (1–30).', [
        [1, 3, 5, 10].map((n) => btn(String(n), `g:win:${n}`)), [btn('❌ Bekor', 'g:list')]]);
    }
    if (w.step === 'g_win') {
      const n = /^\d{1,2}$/.test(text) ? Number(text) : 0;
      if (n < 1 || n > 30) return this.send(uid, '1 dan 30 gacha raqam yozing.');
      return this.setWinners(uid, w, n, null);
    }
    if (w.step === 'g_items') return this.addItem(uid, w, msg);
    return this.send(uid, 'Yuqoridagi tugmalardan birini bosing yoki /bekor deb yozing.');
  }

  collect(uid, cid, cb) {
    this.wizards.set(uid, { step: 'g_items', contestId: cid });
    this.clearDrafts(cid, uid); // oldin tashlab ketilgan qoralamalar
    return this.itemsScreen(uid, cid, cb);
  }

  itemsScreen(uid, cid, cb) {
    const items = this.drafts(cid, uid);
    const text = 'Ishtirokchilarni bittadan yuboring: rasm, video yoki matn. Izohning boshiga ismini yozing.\n' +
      'Har bir xabar kanalda alohida like post bo‘ladi. Bir nechta rasmni birdan yuborsangiz ham bo‘ladi.' +
      (items.length ? `\n\n✅ Tayyor: ${items.length} ta\n` + items.slice(-20).map((p) => `• ${p.title}`).join('\n') : '');
    const rows = items.length ? [[btn(`🚀 Kanalga joylash (${items.length})`, 'g:pub')],
      ...(items.some((p) => this.premium(p.id)) ? [[btn('✨ Premium emoji bilan (forward qilaman)', 'g:pubp')]] : []), [btn('↩️ Oxirgisini olib tashlash', 'g:undo')]] : [];
    return this.screen(uid, cb, text, [...rows, [btn('❌ Bekor', 'g:cancel')]]);
  }

  async addItem(uid, w, msg) {
    if (!this.isContent(msg)) return this.send(uid, 'Matn, rasm, video yoki fayl yuboring.');
    const c = this.contest(w.contestId);
    const count = this.q('SELECT COUNT(*) AS n FROM contest_posts WHERE contest_id=?').get(c.id).n;
    if (count >= MAX_ITEMS) return this.send(uid, `Bitta konkursda ko‘pi bilan ${MAX_ITEMS} ta ishtirokchi bo‘ladi.`);
    const title = heading(msg.text || msg.caption) || `${count + 1}-ishtirokchi`;
    const { id } = this.q(`INSERT INTO posts(chat_id,owner_id,kind,title,secure,created_at)
      VALUES(?,?,'like',?,?,?) RETURNING id`).get(c.chat_id, uid, title, c.secure, Date.now());
    this.q('INSERT INTO options(post_id,label) VALUES(?,?)').run(id, '❤️');
    this.q('INSERT INTO contest_posts VALUES(?,?,?)').run(id, c.id, msg.message_id);
    this.saveContent(id, this.contentOf(msg));
    this.setLinked(id, this.contestLinked(c.id));
    // Emojilari premium bo'lgan nusxa asl xabar o'rniga o'tadi: forward qilinsa premium saqlanadi
    const rich = this.channelPremium() ? null : await this.sendRich(uid, this.post(id), undefined, true);
    if (hasPremium(rich)) {
      this.track(uid, rich.message_id);
      this.q('UPDATE contest_posts SET source_msg=? WHERE post_id=?').run(rich.message_id, id);
      this.markPremium(id, rich.message_id, (msg.text || msg.caption).replace(/\s+/g, ' ').trim());
    } else {
      if (rich) await this.api('deleteMessages', { chat_id: uid, message_ids: [rich.message_id] }).catch(() => {});
      if (!this.channelPremium()) this.markPremium(id, msg.message_id, this.premiumText(msg));
    }
    return this.itemsScreen(uid, c.id, null);
  }

  dropDraft(id) {
    for (const t of ['options', 'contest_posts', 'premium', 'content', 'linked']) this.q(`DELETE FROM ${t} WHERE post_id=?`).run(id);
    this.q("DELETE FROM posts WHERE id=? AND status='draft'").run(id);
  }
  clearDrafts(cid, uid) { for (const p of this.drafts(cid, uid)) this.dropDraft(p.id); }

  publishContest(uid, cid, cb, forward = false) {
    const c = this.contest(cid);
    const items = this.drafts(cid, uid);
    if (!['draft', 'active'].includes(c.status) || !items.length) return this.contestView(uid, cid, cb);
    this.q("UPDATE contests SET status='active' WHERE id=?").run(cid);
    for (const p of items) this.q('UPDATE posts SET status=? WHERE id=?').run(forward && this.premium(p.id) ? 'waiting' : 'queued', p.id);
    this.wizards.delete(uid);
    this.log(`Konkurs: ${items.length} ta ishtirokchi joylanmoqda`);
    this.tick();
    return this.contestView(uid, cid, cb);
  }

  /** Navbatdagi bitta ishtirokchini kanalga joylaydi. */
  async publishQueued() {
    if (this.publishing) return;
    const p = this.q(`SELECT p.*, cp.source_msg, cp.contest_id FROM posts p JOIN contest_posts cp ON cp.post_id=p.id
      WHERE p.status='queued' ORDER BY p.id LIMIT 1`).get();
    if (!p || this.publishDue() > Date.now()) return;
    this.publishing = true;
    try {
      this.q("INSERT OR REPLACE INTO meta VALUES('pub_due',?)").run(String(Date.now() + this.publishInterval));
      let sent;
      try {
        sent = await this.sendRich(p.chat_id, p, this.keyboard(p)) || await this.api('copyMessage', {
          chat_id: p.chat_id, from_chat_id: p.owner_id, message_id: p.source_msg, reply_markup: this.keyboard(p),
        }).catch((e) => {
          if (/message to copy not found/i.test(e.message)) return this.sendContent(p, this.keyboard(p));
          throw e;
        });
      } catch (e) {
        if (![400, 403].includes(e.code)) throw e; // vaqtinchalik xato: keyingi safar qayta uriniladi
        this.q("UPDATE posts SET status='deleted' WHERE id=?").run(p.id);
        this.touchViews(p.id);
        await this.offerRetry(p, `❌ «${p.title}» kanalga joylanmadi: ${e.message}`);
        return;
      }
      this.q("UPDATE posts SET status='active', message_id=? WHERE id=?").run(sent.message_id, p.id);
      this.touchViews(p.id);
      await this.api('deleteMessages', { chat_id: p.owner_id, message_ids: [p.source_msg] }).catch(() => {});
    } finally {
      this.publishing = false;
    }
  }
  offerRetry(p, text) {
    return this.ui('sendMessage', { chat_id: p.owner_id, text, reply_markup: { inline_keyboard: [[btn('🔄 Qayta joylash', `g:retry:${p.id}`)]] } }).catch(() => {});
  }
  retryPost(uid, postId, cb) {
    const p = this.post(postId);
    const c = this.contestOf(postId);
    if (c && c.status === 'active' && p.status === 'deleted' && !p.message_id) {
      this.q("UPDATE posts SET status='queued' WHERE id=?").run(postId);
      this.tick();
    }
    return this.contestView(uid, c ? c.id : 0, cb);
  }
  publishDue() {
    const r = this.q("SELECT v FROM meta WHERE k='pub_due'").get();
    return r ? Number(r.v) : 0;
  }

  participants(uid, cid, page, cb) {
    const c = this.contest(cid);
    if (!c) return this.contestList(uid, cb);
    const all = this.ranking(cid);
    const last = Math.max(0, Math.ceil(all.length / PAGE) - 1);
    const at = Math.min(Math.max(page, 0), last);
    const nav = [];
    if (at > 0) nav.push(btn('⬅️', `g:p:${cid}:${at - 1}`));
    nav.push(btn('🏆 Reyting', `g:v:${cid}`));
    if (at < last) nav.push(btn('➡️', `g:p:${cid}:${at + 1}`));
    return this.screen(uid, cb, `📋 ${c.title}\n\nTahrirlash yoki o‘chirish uchun ishtirokchini tanlang${last ? ` (${at + 1}/${last + 1})` : ''}:`,
      [...all.slice(at * PAGE, (at + 1) * PAGE).map((r) => [btn(`${place(r.rank)} ${r.title} · ${r.n} ❤️`, `m:${r.id}`)]), nav]);
  }

  // ---------- ovoz berish qoidasi ----------
  /** "Faqat bittasiga" rejimida boshqa ishtirokchiga berilgan like. */
  otherChoice(postId, uid) {
    const c = this.contestOf(postId);
    if (!c || !c.single) return null;
    return this.q(`SELECT p.title FROM votes v JOIN contest_posts cp ON cp.post_id=v.post_id JOIN posts p ON p.id=v.post_id
      WHERE cp.contest_id=? AND v.user_id=? AND v.post_id<>? AND p.status<>'deleted'`).get(c.id, uid, postId) || null;
  }

  // ---------- o'chirish ----------
  async deleteContest(uid, cid, action, cb) {
    const c = this.contest(cid);
    if (!c || !['active', 'closed'].includes(c.status)) return this.contestView(uid, cid, cb);
    const back = [btn('⬅️ Orqaga', `g:v:${cid}`)];
    if (action === 'd') {
      return this.screen(uid, cb, `🗑 «${c.title}» konkursi o‘chirilsinmi? Likelar va natijalar ham yo‘qoladi, qaytarib bo‘lmaydi.\n\n` +
        'Faqat botdan o‘chirsangiz, postlar kanalda qoladi, lekin ularga like berib bo‘lmaydi.', [
        [btn('🗑 Kanaldagi postlari bilan', `g:dc:${cid}`)], [btn('🤖 Faqat botdan', `g:db:${cid}`)], back]);
    }
    if (this.publishing) return this.screen(uid, cb, '⏳ Hozir post joylanmoqda. Bir necha soniyadan keyin qayta urining.', [back]);
    // Navbatdagilar o'chirish paytida kanalga chiqib ketmasin
    const mine = 'id IN (SELECT post_id FROM contest_posts WHERE contest_id=?)';
    this.q(`UPDATE posts SET status='deleted' WHERE status IN ('queued','waiting','draft') AND ${mine}`).run(cid);
    if (action === 'dc') {
      const ids = this.q(`SELECT message_id AS m FROM posts WHERE status IN ('active','closed') AND message_id IS NOT NULL AND ${mine}`).all(cid).map((r) => r.m);
      try {
        for (let i = 0; i < ids.length; i += 100) {
          await this.api('deleteMessages', { chat_id: c.chat_id, message_ids: ids.slice(i, i + 100) });
        }
      } catch (e) {
        this.log(`Konkurs postlari o‘chmadi: ${e.message}`);
        return this.screen(uid, cb, '❌ Postlarni kanaldan o‘chirib bo‘lmadi, konkurs saqlanib qoldi.\n\n' +
          'Kanal sozlamalari → Administratorlar → bot: «Xabarlarni o‘chirish» (Удаление сообщений) huquqini yoqing va qayta urining.', [
          [btn('🔄 Qayta urinish', `g:dc:${cid}`)], [btn('🤖 Faqat botdan o‘chirish', `g:db:${cid}`)], back]);
      }
    }
    this.q(`UPDATE posts SET status='deleted' WHERE ${mine}`).run(cid);
    this.q("UPDATE contests SET status='deleted' WHERE id=?").run(cid);
    this.log(`Konkurs o‘chirildi: ${c.title}`);
    return this.contestList(uid, cb);
  }

  // ---------- yakunlash ----------
  async closeContest(uid, cid, confirmed, cb) {
    const c = this.contest(cid);
    if (!c || c.status !== 'active') return this.contestView(uid, cid, cb);
    const back = [btn('⬅️ Orqaga', `g:v:${cid}`)];
    if (this.queuedCount(cid)) return this.screen(uid, cb, '⏳ Ishtirokchilar hali kanalga joylanmoqda. Tugagach yakunlang.', [back]);
    if (this.waiting(cid).length) return this.screen(uid, cb, '✨ Hali kanalga yuborilmagan premium postlar bor. Ularni yuboring yoki bekor qiling, keyin yakunlang.', [back]);
    if (!confirmed) {
      return this.screen(uid, cb, `🔒 «${c.title}» yakunlansinmi?\n\nLike berish to‘xtaydi, hamma likelar obuna bo‘yicha qayta tekshiriladi va g‘oliblar shu yerga yuboriladi. Qayta ochib bo‘lmaydi.`,
        [[btn('Ha, yakunlash', `g:xx:${cid}`)], back]);
    }
    this.q("UPDATE contests SET status='closing', closed_by=? WHERE id=?").run(uid, cid);
    this.q(`UPDATE posts SET status='closing' WHERE status='active' AND id IN (SELECT post_id FROM contest_posts WHERE contest_id=?)`).run(cid);
    await this.contestView(uid, cid, cb);
    this.tick();
    return this.finalizeContest(cid);
  }

  /** Hamma ishtirokchi tekshirilib bo'lgach g'oliblar e'lon qilinadi. */
  async finalizeContest(cid) {
    const c = this.contest(cid);
    if (c.status !== 'closing') return;
    const left = this.q(`SELECT COUNT(*) AS n FROM posts p JOIN contest_posts cp ON cp.post_id=p.id
      WHERE cp.contest_id=? AND p.status='closing'`).get(cid).n;
    if (left) return;
    this.q("UPDATE contests SET status='closed' WHERE id=?").run(cid);
    this.log(`Konkurs yakunlandi: ${c.title}`);
    this.renderContest(cid);
    const text = this.contestText(this.contest(cid), false) +
      (c.unchecked ? `\n⚠️ ${c.unchecked} ta likening obunasini qayta tekshirib bo‘lmadi.` : '');
    for (const chat_id of new Set([c.closed_by, c.owner_id, this.mainAdmin])) {
      if (!chat_id || !this.isAdmin(chat_id)) continue;
      // Yakuniy natija avtomatik o'chirilmaydi, shuning uchun send() orqali emas
      await this.ui('sendMessage', { chat_id, text, link_preview_options: { is_disabled: true } }).catch(() => {});
    }
  }

  renderContest(cid) { for (const r of this.ranking(cid)) this.scheduleRender(r.id); }

  /** Yakunlangan konkursda g'olib postining tugmasi belgilanadi. */
  winnerPlace(p) {
    const c = p.status === 'closed' && this.contestOf(p.id);
    if (!c || c.status !== 'closed') return 0;
    const r = this.ranking(c.id).find((x) => x.id === p.id);
    return r && r.n > 0 && r.rank <= c.winners ? r.rank : 0;
  }
}

const CONTEST_SCHEMA = `
CREATE TABLE IF NOT EXISTS contests(
  id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL, owner_id INTEGER NOT NULL, title TEXT NOT NULL,
  winners INTEGER NOT NULL, single INTEGER NOT NULL, secure INTEGER NOT NULL, status TEXT NOT NULL,
  created_at INTEGER NOT NULL, closed_by INTEGER, unchecked INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS contest_posts(post_id INTEGER PRIMARY KEY, contest_id INTEGER NOT NULL, source_msg INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS contest_posts_by_contest ON contest_posts(contest_id);
CREATE TABLE IF NOT EXISTS views(user_id INTEGER PRIMARY KEY, message_id INTEGER NOT NULL, type TEXT NOT NULL, ref INTEGER NOT NULL, due INTEGER);
`;

module.exports = { ContestPart, CONTEST_SCHEMA, PUBLISH_MS, VIEW_MS };
