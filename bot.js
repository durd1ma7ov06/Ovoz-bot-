'use strict';
// Kanal uchun like / ovoz berish boti: umumiy mantiq (kompyuterda ham, Cloudflare'da ham ishlaydi).

const { PREMIUM_SCHEMA } = require('./premium');
const { SHARE_SCHEMA, OTHER_MS, shorten } = require('./share');
const { LINKED_SCHEMA } = require('./linked');
const { REQUIRED_SCHEMA } = require('./required');
const { PeoplePart, PEOPLE_SCHEMA } = require('./people');
const { tagOnly, heading } = require('./text');
const { CONTEST_SCHEMA, PUBLISH_MS, VIEW_MS } = require('./contest');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Obunachimi. Cloudflare'da buni Worker'ning o'zi ham chaqiradi (Telegramga yaqin joyda, parallel). */
async function isMember(api, chat_id, user_id) {
  try {
    return inChannel(await api('getChatMember', { chat_id, user_id }));
  } catch (e) {
    if (/PARTICIPANT_ID_INVALID|user not found|member not found/i.test(e.message)) return false;
    throw e;
  }
}

class ApiError extends Error {
  constructor(code, description) {
    super(description);
    this.code = code;
  }
}

/** Telegram Bot API mijozi. Qisqa limitni kutadi, uzunida darhol xato qaytaradi: aks holda butun bot osilib qoladi. */
function createApi(token, base = 'https://api.telegram.org', onLimit = () => {}, maxWait = 2500) {
  return async function api(method, params = {}, signal) {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(`${base}/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
        signal: signal || AbortSignal.timeout(20000),
      });
      const data = await res.json();
      if (data.ok) return data.result;
      if (data.error_code === 429) {
        const wait = ((data.parameters && data.parameters.retry_after) || 1) * 1000 + 200;
        if (wait <= maxWait && attempt < 2) {
          await sleep(wait);
          continue;
        }
        onLimit(wait, method);
      }
      throw new ApiError(data.error_code, data.description || 'Telegram xatosi');
    }
  };
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS channels(
  chat_id INTEGER PRIMARY KEY, title TEXT, username TEXT, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS posts(
  id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL, message_id INTEGER,
  owner_id INTEGER NOT NULL, kind TEXT NOT NULL, title TEXT, secure INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft', ends_at INTEGER, created_at INTEGER NOT NULL,
  removed INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS options(
  id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER NOT NULL, label TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS votes(
  post_id INTEGER NOT NULL, user_id INTEGER NOT NULL, option_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL, PRIMARY KEY(post_id, user_id));
CREATE INDEX IF NOT EXISTS votes_by_user ON votes(user_id);
CREATE TABLE IF NOT EXISTS admins(user_id INTEGER PRIMARY KEY, name TEXT, added_by INTEGER, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS removed_channels(chat_id INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS verified(user_id INTEGER PRIMARY KEY, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS options_by_post ON options(post_id);
CREATE INDEX IF NOT EXISTS posts_by_status ON posts(status);
CREATE INDEX IF NOT EXISTS posts_by_end ON posts(ends_at) WHERE ends_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS tally(post_id INTEGER NOT NULL, option_id INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY(post_id, option_id)) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS vote_add AFTER INSERT ON votes BEGIN
  INSERT INTO tally VALUES(NEW.post_id, NEW.option_id, 1) ON CONFLICT(post_id, option_id) DO UPDATE SET n=n+1;
END;
CREATE TRIGGER IF NOT EXISTS vote_del AFTER DELETE ON votes BEGIN
  UPDATE tally SET n=n-1 WHERE post_id=OLD.post_id AND option_id=OLD.option_id;
END;
CREATE TRIGGER IF NOT EXISTS vote_move AFTER UPDATE OF option_id ON votes WHEN OLD.option_id<>NEW.option_id BEGIN
  UPDATE tally SET n=n-1 WHERE post_id=OLD.post_id AND option_id=OLD.option_id;
  INSERT INTO tally VALUES(NEW.post_id, NEW.option_id, 1) ON CONFLICT(post_id, option_id) DO UPDATE SET n=n+1;
END;
`;

const MAIN_ADMIN = 906787629; // asosiy admin: uni botdan hech kim chiqara olmaydi
const MENU = { NEW: '➕ Yangi post', POSTS: '📝 Postlar', CONTEST: '🏆 Konkurslar', STATS: '📊 Statistika', ADMINS: '👥 Adminlar' };
const MENU_KB = {
  keyboard: [[{ text: MENU.NEW, style: 'primary' }], [{ text: MENU.POSTS }, { text: MENU.CONTEST }], [{ text: MENU.STATS }, { text: MENU.ADMINS }]],
  resize_keyboard: true, is_persistent: true,
};
// Premium ikonkali tugma bosilganda matn emojisiz keladi; «🏆 Konkurs» - eski menyu
const MENU_OF = new Map([['🏆 Konkurs', MENU.CONTEST], ...Object.values(MENU).flatMap((t) => [[t, t], [t.slice(t.indexOf(' ') + 1), t]])]);
const CONTENT = ['text', 'photo', 'video', 'animation', 'audio', 'document', 'voice'];
const MEDIA = ['animation', 'photo', 'video', 'audio', 'document'];
const PAGE = 10;
const EMOJI = [['🍎', 'olma'], ['🚗', 'mashina'], ['🐱', 'mushuk'], ['⚽', 'to‘p'], ['🌙', 'oy'],
  ['🔑', 'kalit'], ['📚', 'kitob'], ['🌹', 'gul'], ['✈️', 'samolyot'], ['⏰', 'soat']];

const inChannel = (m) =>
  ['creator', 'administrator', 'member'].includes(m.status) || (m.status === 'restricted' && m.is_member);
const fmtDate = (ms) => {
  // Server UTC vaqtida ishlaydi, shuning uchun Toshkent vaqtiga (UTC+5) o'tkaziladi
  const d = new Date(ms + 5 * 3600e3).toISOString();
  return `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)} ${d.slice(11, 16)}`;
};
const shuffle = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

class VoteBot extends PeoplePart {
  constructor({ api, db, me, mainAdmin = MAIN_ADMIN, log = () => {}, renderInterval = 3000, auditDelay = 50, auditBatch = Infinity,
    publishInterval = PUBLISH_MS, viewInterval = VIEW_MS, shareInterval = OTHER_MS }) {
    super();
    Object.assign(this, { api, db, me, mainAdmin, log, renderInterval, auditDelay, auditBatch, publishInterval, viewInterval, shareInterval });
    this.db.exec(SCHEMA + CONTEST_SCHEMA + PREMIUM_SCHEMA + SHARE_SCHEMA + LINKED_SCHEMA + REQUIRED_SCHEMA + PEOPLE_SCHEMA);
    this.initTally();
    this.initPeople();
    this.fixTitles();
    this.wizards = new Map(); // user_id -> post tayyorlash holati
    this.captchas = new Map();
    this.blocked = new Map();
    this.trash = new Map(); // user_id -> keyingi qadamda o'chiriladigan xabarlar
    this.anchors = new Map(); // user_id -> pastki menyuni ushlab turgan xabar
    this.queues = new Map();
    this.renders = new Map();
    this.lastRender = new Map();
    this.auditing = new Set();
    this.running = false;
    this.error = null;
  }

  // ---------- baza ----------
  q(sql) { return this.db.q(sql); }
  post(id) { return this.q('SELECT * FROM posts WHERE id=?').get(id); }
  channel(id) { return this.q('SELECT * FROM channels WHERE chat_id=?').get(id); }
  results(id) {
    const options = this.q(`SELECT o.id, o.label, COALESCE(t.n,0) AS n FROM options o
      LEFT JOIN tally t ON t.post_id=o.post_id AND t.option_id=o.id
      WHERE o.post_id=? ORDER BY o.id`).all(id);
    return { options, total: options.reduce((s, o) => s + o.n, 0) };
  }

  /** Ovozlar soni alohida jadvalda (triggerlar yuritadi): har safar hamma ovozni qayta sanash bepul chegarani tugatardi. */
  initTally() {
    if (this.q("SELECT 1 FROM meta WHERE k='tally'").get()) return;
    this.q('DELETE FROM tally').run();
    this.q('INSERT INTO tally SELECT post_id, option_id, COUNT(*) FROM votes GROUP BY post_id, option_id').run();
    this.q("INSERT INTO meta VALUES('tally','1')").run();
  }

  /** Nomi faqat heshteg bo'lib qolgan ishtirokchilar reytingda bir xil ko'rinardi: nom matndan olinadi (bir marta). */
  fixTitles() {
    if (this.q("SELECT 1 FROM meta WHERE k='titles'").get()) return;
    for (const p of this.q('SELECT p.id, p.title, c.json FROM posts p JOIN contest_posts cp ON cp.post_id=p.id JOIN content c ON c.post_id=p.id').all()) {
      const name = tagOnly(p.title || '') && heading(JSON.parse(p.json).text);
      if (name) this.q('UPDATE posts SET title=? WHERE id=?').run(name, p.id);
    }
    this.q("INSERT INTO meta VALUES('titles','1')").run();
  }

  // ---------- ishga tushirish ----------
  start() {
    this.running = true;
    this.abort = new AbortController();
    this.timer = setInterval(() => this.tick(), 5000);
    // Bot o'chiq turganda o'zgargan bo'lishi mumkin bo'lgan postlarni yangilash
    for (const p of this.q("SELECT id FROM posts WHERE status='active'").all()) this.scheduleRender(p.id);
    this.loop = this.poll();
  }

  async stop() {
    this.running = false;
    clearInterval(this.timer);
    for (const t of this.renders.values()) clearTimeout(t);
    this.renders.clear();
    if (this.abort) this.abort.abort();
    await this.loop;
    await Promise.allSettled([...this.queues.values()]);
    while (this.auditing.size) await sleep(50);
    this.db.close();
  }

  async poll() {
    const saved = this.q("SELECT v FROM meta WHERE k='offset'").get();
    let offset = saved ? Number(saved.v) : 0;
    while (this.running) {
      try {
        const updates = await this.api('getUpdates', {
          offset, timeout: 25,
          allowed_updates: ['message', 'callback_query', 'my_chat_member', 'chat_member', 'channel_post'],
        }, AbortSignal.any([this.abort.signal, AbortSignal.timeout(40000)]));
        this.error = null;
        for (const u of updates) {
          // Uzilishdan keyin minglab xabar yig'iladi: birdaniga ishlansa, Telegram limiti sabab ovozlar yo'qoladi
          while (this.queues.size >= 30 && this.running) await Promise.race(this.queues.values());
          offset = u.update_id + 1;
          this.enqueue(u);
        }
        if (updates.length) this.q("INSERT OR REPLACE INTO meta VALUES('offset',?)").run(String(offset));
      } catch (e) {
        if (!this.running) break;
        if (e.code === 401) this.error = 'Token noto‘g‘ri yoki bekor qilingan.';
        else if (e.code === 409) this.error = 'Bu bot boshqa joyda ham ishlab turibdi. O‘sha nusxasini to‘xtating.';
        else this.error = 'Telegram bilan aloqa yo‘q, qayta ulanmoqda…';
        this.log(this.error);
        await sleep(3000);
      }
    }
  }

  /** Bir foydalanuvchining amallari navbat bilan, turli foydalanuvchilarniki parallel bajariladi. */
  enqueue(u) {
    const body = u.message || u.callback_query || u.my_chat_member || u.chat_member || {};
    const subject = u.chat_member ? u.chat_member.new_chat_member.user : body.from;
    const key = subject ? subject.id : 0;
    const job = (this.queues.get(key) || Promise.resolve())
      .then(() => this.handle(u))
      .catch((e) => this.log(`Xato: ${e.message}`));
    this.queues.set(key, job);
    job.then(() => { if (this.queues.get(key) === job) this.queues.delete(key); });
    return job;
  }

  async handle(u) {
    const msg = u.message && u.message.chat.type === 'private' ? u.message : null;
    const cbMsg = u.callback_query && u.callback_query.message;
    const uid = (msg || u.callback_query || u.my_chat_member || {}).from?.id;
    if (!uid) return this.dispatch(u);
    const old = new Set(this.trash.get(uid));
    const menu = this.anchors.get(uid);
    if (menu) old.add(menu);
    if (msg) old.add(msg.message_id);
    if (cbMsg && cbMsg.chat.id === uid) old.add(cbMsg.message_id);
    this.trash.set(uid, []);
    try {
      await this.dispatch(u);
    } finally {
      await this.cleanup(uid, old, menu);
    }
  }

  /** Bot yangi javob bergan bo'lsa, undan oldingi xabarlar o'chiriladi. */
  async cleanup(uid, old, menu) {
    const fresh = this.trash.get(uid) || [];
    for (const id of fresh) old.delete(id);
    old.delete(this.anchors.get(uid));
    const w = this.wizards.get(uid) || {};
    // Post joylanmaguncha uning asl xabari kerak; xato yozilgan variantlar ham tuzatish uchun qoladi
    const pending = this.pendingSources(uid);
    const keep = [...old].filter((id) => id === w.messageId || id === w.retryId || pending.includes(id));
    const answered = fresh.length > 0 || this.anchors.get(uid) !== menu;
    const next = [...(answered ? keep : old), ...fresh];
    if (next.length) this.trash.set(uid, next);
    else this.trash.delete(uid);
    if (!answered) return;
    const ids = [...old].filter((id) => !keep.includes(id)).slice(-100);
    if (ids.length) await this.api('deleteMessages', { chat_id: uid, message_ids: ids }).catch(() => {});
  }

  track(uid, id) {
    this.trash.set(uid, [...(this.trash.get(uid) || []), id]);
  }

  async dispatch(u) {
    if (u.channel_post) return this.onChannelPost(u.channel_post);
    if (u.my_chat_member) return this.onBotStatus(u.my_chat_member);
    if (u.chat_member) return this.onMemberStatus(u.chat_member);
    if (u.callback_query) return this.onCallback(u.callback_query);
    if (u.message && u.message.chat.type === 'private') return this.onMessage(u.message);
  }

  async send(chat_id, text, reply_markup) {
    const m = await this.ui('sendMessage', { chat_id, text, reply_markup, link_preview_options: { is_disabled: true } });
    this.unwatch(chat_id);
    if (reply_markup === MENU_KB) {
      // Menyuli xabar o'chsa, pastki tugmalar ham yo'qoladi. Shuning uchun faqat yangisi kelganda o'chiriladi
      this.anchors.set(chat_id, m.message_id);
    } else this.track(chat_id, m.message_id);
    return m;
  }

  // ---------- kanal ----------
  saveChannel(chat) {
    this.q('DELETE FROM removed_channels WHERE chat_id=?').run(chat.id);
    this.q(`INSERT INTO channels VALUES(?,?,?,1) ON CONFLICT(chat_id)
      DO UPDATE SET title=excluded.title, username=excluded.username, active=1`)
      .run(chat.id, chat.title || '', chat.username || null);
  }

  async onBotStatus(ev) {
    if (ev.chat.type === 'private') return this.onUserStatus(ev);
    if (ev.chat.type !== 'channel') return;
    const m = ev.new_chat_member;
    const byAdmin = this.isAdmin(ev.from.id);
    if (m.status === 'administrator') this.q('UPDATE subs SET broken=0 WHERE chat_id=? AND broken=1').run(ev.chat.id);
    else if (this.q("SELECT 1 FROM required r LEFT JOIN posts p ON r.scope='p' AND p.id=r.ref LEFT JOIN contests c ON r.scope='c' AND c.id=r.ref WHERE r.chat_id=? AND 'active' IN (p.status, c.status)").get(ev.chat.id)) await this.subBroken(ev.chat.id);
    const w = this.wizards.get(ev.from.id);
    if (byAdmin && w && w.step === 'req' && m.status === 'administrator') return this.addRequired(ev.from.id, w.scope, w.ref, ev.chat.id);
    if (m.status === 'administrator' && m.can_post_messages) {
      if (!byAdmin && !this.channel(ev.chat.id)?.active) return; // begona yoki botdan o'chirilgan kanal
      this.saveChannel(ev.chat);
      this.log(`Kanal ulandi: ${ev.chat.title}`);
      if (byAdmin) await this.connected(ev.from.id, ev.chat).catch(() => {});
    } else {
      this.q('UPDATE channels SET active=0 WHERE chat_id=?').run(ev.chat.id);
      this.log(`Botning kanaldagi adminlik huquqi yo‘q: ${ev.chat.title}`);
    }
  }

  /** Obunachi kanaldan chiqsa, faol postlardagi ovozi darhol bekor qilinadi. */
  onMemberStatus(ev) {
    const now = inChannel(ev.new_chat_member);
    if (ev.old_chat_member && inChannel(ev.old_chat_member) !== now) this.countFlow(ev.chat.id, now);
    if (now) return;
    const uid = ev.new_chat_member.user.id;
    const rows = this.q(`SELECT v.post_id FROM votes v JOIN posts p ON p.id=v.post_id
      LEFT JOIN contest_posts cp ON cp.post_id=p.id
      WHERE v.user_id=? AND p.status='active' AND (p.chat_id=? OR EXISTS(SELECT 1 FROM required r WHERE r.chat_id=? AND r.at<=v.created_at
        AND ((cp.post_id IS NULL AND r.scope='p' AND r.ref=p.id) OR (r.scope='c' AND r.ref=cp.contest_id))))`).all(uid, ev.chat.id, ev.chat.id);
    for (const { post_id } of rows) this.dropVote(post_id, uid);
    if (rows.length) this.log(`Kanaldan chiqqan obunachining ${rows.length} ta ovozi bekor qilindi`);
  }

  dropVote(postId, uid) {
    const r = this.q('DELETE FROM votes WHERE post_id=? AND user_id=?').run(postId, uid);
    if (r.changes) this.q('UPDATE posts SET removed=removed+1 WHERE id=?').run(postId);
    this.scheduleRender(postId);
  }

  isMember(chatId, userId) { return isMember(this.api, chatId, userId); }

  /** Kanal post tayyorlash paytida ulangan bo'lsa, post o'sha kanal uchun davom etadi. */
  async connected(uid, chat) {
    const w = this.wizards.get(uid);
    if (w && w.step === 'channel') {
      this.wizards.delete(uid);
      if (w.forPost) return this.pickChannel(uid, chat.id);
    }
    return this.send(uid, `✅ «${chat.title}» kanali ulandi. Endi «${MENU.NEW}» tugmasini bosing.`, MENU_KB);
  }

  askChannel(uid, forPost) {
    this.wizards.set(uid, { step: 'channel', forPost });
    return this.send(uid, 'Pastdagi tugma orqali kanalni tanlang va botni admin qiling.\n\n' +
      'Bot allaqachon admin bo‘lsa, kanalning @username nomini yozing yoki kanaldan bitta postni shu yerga forward qiling.',
    { inline_keyboard: [[{ text: '📢 Kanalni tanlash', url: `https://t.me/${this.me.username}?startchannel&admin=post_messages+edit_messages+delete_messages` }]] });
  }

  async connectChannel(msg, ref) {
    const uid = msg.from.id;
    try {
      const chat = await this.api('getChat', { chat_id: ref });
      if (chat.type !== 'channel') return this.send(uid, 'Bu kanal emas.');
      const bot = await this.api('getChatMember', { chat_id: chat.id, user_id: this.me.id });
      if (bot.status !== 'administrator' || !bot.can_post_messages) throw new Error('not admin');
      this.saveChannel(chat);
      return this.connected(uid, chat);
    } catch {
      return this.send(uid, '❌ Kanal topilmadi yoki bot unda admin emas. Botga «Post joylash» huquqini bering va qayta yuboring.');
    }
  }

  // ---------- shaxsiy yozishmalar ----------
  async onMessage(msg) {
    const uid = msg.from.id;
    const text = msg.text || '';
    this.seen(uid);
    const verify = text.match(/^\/start v_(\d+)$/);
    if (verify) return this.sendCaptcha(uid, Number(verify[1]));
    const vote = text.match(/^\/start b_(\d+)_(\d+)$/);
    if (vote) return this.voteInBot(msg.from, Number(vote[1]), Number(vote[2]));
    if (!this.isAdmin(uid)) {
      return this.send(uid, `Bu botni faqat adminlar boshqaradi. Ovoz berish uchun kanaldagi post tugmasini bosing.\n\nSizning ID: ${uid}`);
    }

    if (/^\/(start|help|bekor)\b/.test(text)) {
      this.wizards.delete(uid);
      return this.send(uid, text.startsWith('/bekor') ? 'Bekor qilindi.' :
        'Assalomu alaykum! 👋\nKanalingizga like va ovoz berish tugmali post joylayman.\n\n' +
        `${MENU.NEW} — post tayyorlab, kanalga joylash\n${MENU.POSTS} — natija, tahrirlash, majburiy obuna, o‘chirish\n${MENU.CONTEST} — ishtirokchilar, reyting va g‘oliblar\n${MENU.STATS} — botdagi odamlar, ovozlar, kanallar\n${MENU.ADMINS} — admin qo‘shish va chiqarish\n\n` +
        '🔰 Faqat obunachilar ovoz beradi, har kim bir marta. Kanaldan chiqqanning ovozi bekor bo‘ladi.', MENU_KB);
    }
    if (text === '📢 Kanal qo‘shish') { // eski menyu tugmasi
      return this.send(uid, `Menyu yangilandi. Kanal endi «${MENU.NEW}» ichida ulanadi.`, MENU_KB);
    }
    switch (msg.forward_origin ? undefined : MENU_OF.get(text)) {
      case MENU.NEW: return this.beginPost(uid);
      case MENU.CONTEST: return this.contestList(uid);
      case MENU.ADMINS: return this.adminList(uid);
      case MENU.POSTS: return this.postList(uid, 0);
      case MENU.STATS: return this.stats(uid);
    }

    const w = this.wizards.get(uid);
    if (!w) return this.send(uid, 'Quyidagi tugmalardan birini tanlang.', MENU_KB);

    if (w.step === 'channel') {
      const origin = msg.forward_origin;
      if (origin && origin.type === 'channel') return this.connectChannel(msg, origin.chat.id);
      const name = text.match(/^(?:https?:\/\/t\.me\/|@)([A-Za-z]\w{3,31})\/?$/);
      if (name) return this.connectChannel(msg, '@' + name[1]);
      return this.send(uid, 'Kanalning @username nomini yozing yoki undan post forward qiling.');
    }
    if (w.step === 'content') {
      if (msg.media_group_id) {
        if (w.album !== msg.media_group_id) {
          w.album = msg.media_group_id;
          return this.send(uid, 'Albomga tugma qo‘yib bo‘lmaydi (Telegram cheklovi). Bitta rasm yoki video yuboring.');
        }
        return;
      }
      if (!CONTENT.some((k) => msg[k])) return this.send(uid, 'Matn, rasm, video yoki fayl yuboring.');
      w.messageId = msg.message_id;
      w.premium = this.premiumText(msg);
      w.content = this.contentOf(msg);
      w.title = (msg.text || msg.caption || 'Media post').replace(/\s+/g, ' ').slice(0, 60);
      if (w.kind === 'vote') {
        w.step = 'options';
        return this.send(uid, 'Ovoz berish variantlarini yozing, har birini yangi qatordan.\n\nMasalan:\nAli\nVali\nG‘ani\n\nUzunligi cheklanmagan: uzun variantlarning to‘liq nomi postda raqamlangan ro‘yxat bo‘lib chiqadi.');
      }
      return this.askSecure(uid, w);
    }
    if (w.step.startsWith('g_')) return this.contestMessage(uid, w, msg);
    if (w.step === 'req') return this.requiredMessage(uid, w, msg);
    if (w.step === 'admin') return this.addAdmin(uid, w, msg);
    if (w.step === 'edit') return this.applyEdit(uid, w, msg);
    if (w.step === 'options' || w.step === 'editopts') {
      const labels = text.split('\n').map((s) => s.trim()).filter(Boolean);
      const unique = new Set(labels.map((s) => s.toLowerCase()));
      w.retryId = msg.message_id;
      if (labels.length < 2 || labels.length > 20) return this.send(uid, 'Variantlar soni 2 tadan 20 tagacha bo‘lishi kerak.');
      if (unique.size !== labels.length) return this.send(uid, 'Bir xil variantlar bor. Qayta yozing.');
      if (w.step === 'editopts') return this.applyOptions(uid, w.editId, labels);
      w.labels = labels;
      w.retryId = null;
      return this.askSecure(uid, w);
    }
    return this.send(uid, 'Yuqoridagi tugmalardan birini bosing yoki /bekor deb yozing.');
  }

  beginPost(uid, cb) {
    const all = this.q('SELECT * FROM channels WHERE active=1').all();
    if (!all.length) return this.askChannel(uid, true);
    this.wizards.set(uid, { step: 'pick' });
    const text = 'Bu post qaysi kanal uchun?';
    const kb = {
      inline_keyboard: [...all.map((c) => [{ text: c.title, callback_data: `w:ch:${c.chat_id}` }]),
        [{ text: '➕ Boshqa kanal ulash', callback_data: 'w:ch:new' }],
        [{ text: '🗑 Kanalni o‘chirish', callback_data: 'k:list' }]],
    };
    return cb ? this.show(cb, text, kb) : this.send(uid, text, kb);
  }

  /** Kanal botdan yashiriladi; kanaldagi postlar va ovozlar joyida qoladi, qayta ulansa tiklanadi. */
  async channelCallback(cb, action, chatId) {
    const uid = cb.from.id;
    const c = this.channel(chatId);
    if (action === 'rm' && c && c.active) {
      await this.answer(cb);
      return this.show(cb, `🗑 «${c.title}» kanali botdan o‘chirilsinmi?\n\n` +
        'Kanal va uning postlari botdan yo‘qoladi. Kanaldagi postlar o‘chmaydi, ularda ovoz berish davom etadi. Kanalni qayta ulasangiz, statistikasi ham qaytadi.',
      { inline_keyboard: [[{ text: 'Ha, o‘chirish', callback_data: `k:rmy:${chatId}` }], [{ text: '⬅️ Orqaga', callback_data: 'k:list' }]] });
    }
    if (action === 'rmy' && c && c.active) {
      this.q('UPDATE channels SET active=0 WHERE chat_id=?').run(chatId);
      this.q('INSERT OR IGNORE INTO removed_channels VALUES(?)').run(chatId);
      this.log(`Kanal botdan o‘chirildi: ${c.title}`);
      await this.answer(cb, '✅ Kanal o‘chirildi');
    } else await this.answer(cb);
    if (action === 'new') return this.askChannel(uid, false);
    const all = this.q('SELECT * FROM channels WHERE active=1').all();
    if (action === 'back' || !all.length) return this.beginPost(uid, cb);
    return this.show(cb, 'Qaysi kanalni botdan o‘chiramiz?', { inline_keyboard: [
      ...all.map((ch) => [{ text: `❌ ${ch.title}`, callback_data: `k:rm:${ch.chat_id}` }]),
      [{ text: '📢 Kanal qo‘shish', callback_data: 'k:new' }],
      [{ text: '➕ Yangi post', callback_data: 'k:back' }, { text: '📊 Statistika', callback_data: 'u:' }]] });
  }

  pickChannel(uid, chatId) {
    this.wizards.set(uid, { step: 'kind', chatId });
    return this.send(uid, `Kanal: ${this.channel(chatId).title}\nPost turini tanlang:`, {
      inline_keyboard: [
        [{ text: '❤️ Like', callback_data: 'w:kind:like' }, { text: '👍 / 👎', callback_data: 'w:kind:updown' }],
        [{ text: '🗳 Ovoz berish (variantlar bilan)', callback_data: 'w:kind:vote' }],
      ],
    });
  }

  askSecure(uid, w) {
    w.step = 'secure';
    return this.send(uid, 'Nakrutkadan himoya darajasi:\n\n' +
      '🛡 Kuchli — obuna + birinchi marta botda «odam ekanini» tekshirish\n🔓 Oddiy — faqat obuna tekshiriladi', {
      inline_keyboard: [[{ text: '🛡 Kuchli', callback_data: 'w:sec:1' }, { text: '🔓 Oddiy', callback_data: 'w:sec:0' }]],
    });
  }

  async wizardCallback(cb, parts) {
    const uid = cb.from.id;
    const w = this.wizards.get(uid);
    const [, step, value] = parts;
    const expected = { ch: 'pick', kind: 'kind', sec: 'secure', mode: 'mode', pub: 'preview' }[step];
    if (!w || w.step !== expected) return this.answer(cb, 'Bu tugma eskirgan. Qaytadan boshlang.', true);
    await this.answer(cb);

    if (step === 'ch') {
      if (value === 'new') return this.askChannel(uid, true);
      if (!this.channel(Number(value))?.active) return this.send(uid, 'Bu kanalda botning adminlik huquqi yo‘q.');
      return this.pickChannel(uid, Number(value));
    }
    if (step === 'kind') {
      w.kind = value;
      w.step = 'content';
      return this.send(uid, 'Endi postning o‘zini yuboring: matn, rasm yoki video (izohi bilan).');
    }
    if (step === 'sec') {
      w.secure = Number(value);
      w.step = 'mode';
      return this.send(uid, this.modeText(), { inline_keyboard: this.modeRow('w:mode') });
    }
    if (step === 'mode') {
      w.step = 'preview';
      const labels = { like: ['❤️'], updown: ['👍', '👎'], vote: w.labels }[w.kind];
      w.postId = Number(this.q(`INSERT INTO posts(chat_id,owner_id,kind,title,secure,created_at)
        VALUES(?,?,?,?,?,?) RETURNING id`).get(w.chatId, uid, w.kind, w.title, w.secure, Date.now()).id);
      for (const l of labels) this.q('INSERT INTO options(post_id,label) VALUES(?,?)').run(w.postId, l);
      this.saveContent(w.postId, w.content);
      this.setLinked(w.postId, value === '1');
      if (!this.channelPremium() && await this.startOwn(uid, this.post(w.postId), w.messageId, w.premium)) return;
      this.updateListed(this.post(w.postId));
      const preview = await this.sendPost(uid, this.post(w.postId), uid, w.messageId);
      this.track(uid, preview.message_id);
      return this.send(uid, '👆 Post kanalda shunday ko‘rinadi. Joylaymizmi?', {
        inline_keyboard: [[{ text: '✅ Kanalga joylash', callback_data: 'w:pub:1' }, { text: '❌ Bekor', callback_data: 'w:pub:0' }]],
      });
    }
    if (step === 'pub') {
      if (value === '0') {
        this.wizards.delete(uid);
        return this.send(uid, 'Bekor qilindi.', MENU_KB);
      }
      if (!this.channel(w.chatId)?.active) {
        this.wizards.delete(uid);
        return this.send(uid, 'Bu kanal botdan o‘chirilgan. Qaytadan kanal tanlang.', MENU_KB);
      }
      let sent;
      try {
        sent = await this.sendPost(w.chatId, this.post(w.postId), uid, w.messageId);
      } catch (e) {
        return this.send(uid, `❌ Joylab bo‘lmadi: ${e.message}`, {
          inline_keyboard: [[{ text: '🔄 Qayta urinish', callback_data: 'w:pub:1' }, { text: '❌ Bekor', callback_data: 'w:pub:0' }]],
        });
      }
      this.wizards.delete(uid);
      this.q("UPDATE posts SET status='active', message_id=? WHERE id=?").run(sent.message_id, w.postId);
      this.log(`Post joylandi: ${w.title}`);
      return this.send(uid, `✅ Joylandi: ${this.link(this.post(w.postId))}\nNatijalar va tahrirlash: «${MENU.POSTS}»`, MENU_KB);
    }
  }

  // ---------- captcha ----------
  sendCaptcha(uid, postId, optionId) {
    const p = this.post(postId);
    if (!p || p.status !== 'active') return this.send(uid, 'Bu ovoz berish yakunlangan yoki topilmadi.');
    if (this.isVerified(uid)) return this.captchaDone(uid, p, optionId);
    if ((this.blocked.get(uid) || 0) > Date.now()) return this.send(uid, '⛔ Ko‘p xato qilindi. 10 daqiqadan keyin urinib ko‘ring.');
    const set = shuffle(EMOJI).slice(0, 6);
    const answer = Math.floor(Math.random() * set.length);
    const prev = this.captchas.get(uid);
    const nonce = Math.random().toString(36).slice(2, 8);
    this.captchas.set(uid, { nonce, answer, postId, optionId, fails: prev ? prev.fails : 0 });
    const b = set.map(([e], i) => ({ text: e, callback_data: `c:${nonce}:${i}` }));
    return this.send(uid, `🛡 Odam ekaningizni tasdiqlang.\n\nQuyidagilardan «${set[answer][1]}» rasmini bosing:`,
      { inline_keyboard: [b.slice(0, 3), b.slice(3)] });
  }

  isVerified(uid) { return !!this.q('SELECT 1 FROM verified WHERE user_id=?').get(uid); }

  captchaDone(uid, p, optionId) {
    if (optionId) return this.voteInBot({ id: uid }, p.id, optionId);
    return this.send(uid, '✅ Tasdiqlandi! Endi kanalga qaytib ovozingizni bering.',
      { inline_keyboard: [[{ text: '🗳 Postga qaytish', url: this.link(p) }]] });
  }

  async captchaCallback(cb, [, nonce, idx]) {
    const uid = cb.from.id;
    const c = this.captchas.get(uid);
    if (!c || c.nonce !== nonce) return this.answer(cb, 'Bu tekshiruv eskirgan.');
    if (Number(idx) === c.answer) {
      this.captchas.delete(uid);
      this.q('INSERT OR IGNORE INTO verified VALUES(?,?)').run(uid, Date.now());
      await this.answer(cb, '✅ To‘g‘ri');
      return this.captchaDone(uid, this.post(c.postId), c.optionId);
    }
    c.nonce = null; // bitta savolga bitta urinish
    await this.answer(cb, '❌ Noto‘g‘ri');
    if (++c.fails >= 3) {
      this.captchas.delete(uid);
      this.blocked.set(uid, Date.now() + 600e3);
    }
    return this.sendCaptcha(uid, c.postId, c.optionId);
  }

  // ---------- tugmalar ----------
  answer(cb, text, alert = false, url) {
    if (cb.viaBot) { // ovoz bot ichida berilyapti: javob xabar bo'lib chiqadi
      cb.result = { ...cb.result, text, url };
      return;
    }
    const reply = { callback_query_id: cb.id, text: text && [...text].slice(0, 190).join(''), show_alert: alert, url };
    if (cb.direct) { // javob webhook javobining o'zida ketadi: Telegramga alohida murojaat kerak emas
      cb.direct.reply ??= reply;
      return;
    }
    return this.api('answerCallbackQuery', reply).catch(() => {});
  }

  async onCallback(cb) {
    const parts = (cb.data || '').split(':');
    if (!['v', 'c', 'b', 'bu'].includes(parts[0]) && !this.isAdmin(cb.from.id)) return this.answer(cb, '⛔ Ruxsat yo‘q.', true);
    switch (parts[0]) {
      case 'v': return this.onVote(cb, Number(parts[1]), Number(parts[2]));
      case 's':
        await this.answer(cb);
        return this.postList(cb.from.id, Number(parts[1]), cb);
      case 'u':
        await this.answer(cb);
        return this.stats(cb.from.id, cb);
      case 'r': return this.requiredCallback(cb, parts);
      case 'p': return this.premiumCallback(cb, parts[1], Number(parts[2]));
      case 'g': return this.contestCallback(cb, parts);
      case 'k': return this.channelCallback(cb, parts[1], Number(parts[2]));
      case 'a': return this.adminCallback(cb, parts[1], Number(parts[2]));
      case 'w': return this.wizardCallback(cb, parts);
      case 'b': case 'bu':
        await this.answer(cb);
        return this.voteInBot(cb.from, Number(parts[1]), Number(parts[2]), parts[0] === 'bu', cb);
      case 'c': return this.captchaCallback(cb, parts);
      case 'm': case 'x': case 'xx': case 'e': case 'et': case 'eo': case 'l': case 'd': case 'dd':
        return this.manage(cb, parts[0], Number(parts[1]));
      default: return this.answer(cb);
    }
  }

  isOpen(p) { return p.status === 'active' && (!p.ends_at || p.ends_at > Date.now()); }

  async onVote(cb, postId, optionId) {
    const uid = cb.from.id;
    let p = this.post(postId);
    if (!p) return this.answer(cb, 'Post topilmadi.');
    this.rememberShare(cb, postId);
    if (['queued', 'waiting'].includes(p.status)) return this.answer(cb, 'Bir soniya kutib, qayta bosing.');
    if (p.status === 'draft') return this.answer(cb, 'Bu namuna. Ovoz berish kanalda ishlaydi.');
    if (!this.isOpen(p)) return this.answer(cb, '🔒 Ovoz berish yakunlangan.', true);
    if (cb.from.is_bot) return this.answer(cb);

    let member, missing;
    try {
      [member, missing] = await Promise.all([
        cb.pre && cb.pre.chat === p.chat_id ? cb.pre.member : this.isMember(p.chat_id, uid), this.missingSubs(postId, uid)]);
    } catch (e) {
      this.log(`Obunani tekshirib bo‘lmadi: ${e.message}`);
      return this.answer(cb, 'Obunani tekshirib bo‘lmadi. Birozdan keyin qayta urinib ko‘ring.', true);
    }
    if (missing.length) {
      // Kanaldagi ogohlantirishda havola bosilmaydi, shuning uchun bot ochilib, kanallar tugma bo'lib chiqadi
      if (!cb.viaBot) return this.answer(cb, undefined, false, `https://t.me/${this.me.username}?start=b_${postId}_${optionId}`);
      cb.result = { needMember: true, missing, mainOk: member };
      return this.answer(cb, '❗️ Ovoz berish uchun quyidagi kanallarga obuna bo‘ling, keyin «Obuna bo‘ldim» tugmasini bosing.');
    }
    if (!member) cb.result = { needMember: true };
    if (!member) return this.answer(cb, `❗️ Ovoz berish uchun avval ${this.channel(p.chat_id)?.username ? '@' + this.channel(p.chat_id).username : 'kanal'}ga obuna bo‘ling, keyin qayta bosing.`, true);
    if (p.secure && !this.isVerified(uid)) {
      return this.answer(cb, undefined, false, `https://t.me/${this.me.username}?start=v_${postId}`);
    }

    // Tekshiruv vaqtida post yopilgan bo'lishi mumkin
    p = this.post(postId);
    if (!this.isOpen(p)) return this.answer(cb, '🔒 Ovoz berish yakunlangan.', true);
    const opt = this.q('SELECT * FROM options WHERE id=? AND post_id=?').get(optionId, postId);
    if (!opt) return this.answer(cb, 'Variant topilmadi.');

    const old = this.q('SELECT option_id FROM votes WHERE post_id=? AND user_id=?').get(postId, uid);
    let reply;
    if (!old) {
      const other = this.otherChoice(postId, uid);
      if (other) {
        return this.answer(cb, `Siz «${other.title}» ga like bergansiz.\nBoshqasini tanlash uchun avval o‘sha postdagi ❤️ ni qayta bosib, likeni qaytarib oling.`, true);
      }
      this.q('INSERT INTO votes VALUES(?,?,?,?)').run(postId, uid, optionId, Date.now());
      reply = p.kind === 'vote' ? `✅ Ovozingiz qabul qilindi: ${shorten(opt.label, 120)}` : `✅ Ovozingiz qabul qilindi! ${opt.label}`;
    } else if (p.kind === 'vote') {
      const mine = this.q('SELECT label FROM options WHERE id=?').get(old.option_id);
      return this.answer(cb, `Siz allaqachon ovoz bergansiz: ${shorten(mine.label, 100)}\nHar kim faqat bir marta ovoz beradi.`, true);
    } else if (old.option_id === optionId && cb.viaBot && !cb.undo) {
      cb.result = { canUndo: true }; // START qayta bosilsa like bexosdan qaytib ketmasin
      return this.answer(cb, `✅ Siz bu postga allaqachon ovoz bergansiz ${opt.label}\nOvozingiz hisobda turibdi, qayta bosish shart emas.`);
    } else if (old.option_id === optionId && this.catchingUp && this.catchingUp()) {
      // Uzilishdan keyin eski bosishlar ketma-ket keladi: javob kutib qayta-qayta bosganning ovozi o'chib qolmasin
      return this.answer(cb, `✅ Ovozingiz qabul qilingan ${opt.label}`);
    } else if (old.option_id === optionId) {
      this.q('DELETE FROM votes WHERE post_id=? AND user_id=?').run(postId, uid);
      reply = '↩️ Ovozingiz qaytarib olindi.';
    } else {
      this.q('UPDATE votes SET option_id=?, created_at=? WHERE post_id=? AND user_id=?').run(optionId, Date.now(), postId, uid);
      reply = `✅ Ovozingiz o‘zgartirildi: ${opt.label}`;
    }
    this.scheduleRender(postId);
    return this.answer(cb, reply);
  }

  // ---------- post ko'rinishi ----------
  link(p) {
    const c = this.channel(p.chat_id);
    const base = c && c.username ? c.username : 'c/' + String(p.chat_id).replace(/^-100/, '');
    return `https://t.me/${base}/${p.message_id}`;
  }

  keyboard(p) {
    const { options } = this.results(p.id);
    const closed = p.status === 'closed';
    const max = Math.max(...options.map((o) => o.n));
    const buttons = options.map((o, i) => {
      let text = `${o.label} ${o.n}`;
      const won = p.kind === 'like' && this.winnerPlace(p);
      if (won) text = `🏆 ${won}-o‘rin · ${text}`;
      if (p.kind === 'vote') {
        text = this.optionText(p, o, i, closed && o.n && o.n === max ? '🏆 ' : '');
      }
      return this.voteButton(p, o, text);
    });
    const rows = p.kind === 'vote' ? buttons.map((b) => [b]) : [buttons];
    return { inline_keyboard: rows };
  }

  /** Telegram limiti sababli bitta post renderInterval dan tez yangilanmaydi. */
  scheduleRender(postId) {
    this.touchViews(postId);
    this.touchShares(postId);
    if (this.renders.has(postId) || !this.running) return;
    const wait = Math.max(0, (this.lastRender.get(postId) || 0) + this.renderInterval - Date.now());
    this.renders.set(postId, setTimeout(() => {
      this.renders.delete(postId);
      this.lastRender.set(postId, Date.now());
      this.render(postId).catch((e) => {
        this.log(`Postni yangilab bo‘lmadi: ${e.message}`);
        if (e.code === 429) this.scheduleRender(postId);
      });
    }, wait));
  }

  async render(postId) {
    const p = this.post(postId);
    if (!p || !p.message_id || p.status === 'deleted') return;
    try {
      await (this.renderApi || this.api)('editMessageReplyMarkup', { chat_id: p.chat_id, message_id: p.message_id, reply_markup: this.keyboard(p) });
    } catch (e) {
      if (/not modified/i.test(e.message)) return;
      if (/message to edit not found|MESSAGE_ID_INVALID/i.test(e.message)) {
        this.q("UPDATE posts SET status='deleted' WHERE id=?").run(postId);
        return this.log(`Post kanaldan o‘chirilgan: ${p.title}`);
      }
      throw e;
    }
  }

  // ---------- yakunlash ----------
  clock() { return fmtDate(Date.now()).slice(-5); }
  date(ms) { return fmtDate(ms).slice(0, 10); }
  isContent(msg) { return CONTENT.some((k) => msg[k]); }

  tick() {
    this.publishQueued().catch((e) => this.log(`Joylashda xato: ${e.message}`));
    this.refreshShares().catch((e) => this.log(`Nusxa yangilanmadi: ${e.message}`));
    this.refreshViews().catch((e) => this.log(`Ekran yangilanmadi: ${e.message}`));
    this.q("UPDATE posts SET status='closing' WHERE status='active' AND ends_at IS NOT NULL AND ends_at<=?").run(Date.now());
    for (const { id } of this.q("SELECT id FROM posts WHERE status='closing'").all()) {
      this.finish(id).catch((e) => this.log(`Yakunlashda xato: ${e.message}`));
    }
  }

  /** Yakuniy tekshiruv: har bir ovoz egasining obunasi qayta tekshiriladi. */
  async finish(id) {
    if (this.auditing.has(id)) return;
    this.auditing.add(id);
    try {
      const p = this.post(id);
      // Qayerga kelgani bazada saqlanadi: uzilib qolsa, o'sha joydan davom etadi
      const key = `audit:${id}`;
      const saved = this.q('SELECT v FROM meta WHERE k=?').get(key);
      const pos = saved ? JSON.parse(saved.v) : { last: 0, unchecked: 0 };
      let left = this.auditBatch;
      const subs = this.requiredOf(id);
      for (const { user_id, created_at } of this.q('SELECT user_id, created_at FROM votes WHERE post_id=? AND user_id>? ORDER BY user_id').all(id, pos.last)) {
        const need = subs.filter((s) => s.at <= created_at && !s.broken); // talabdan oldin berilgan ovozga tegilmaydi
        if (!this.running || left <= 0) return;
        left -= 1 + need.length;
        try {
          const ok = await Promise.all([this.isMember(p.chat_id, user_id), ...need.map((s) => this.inSub(s, user_id, id))]);
          if (ok.includes(false)) this.dropVote(id, user_id);
        } catch (e) {
          if (e.code === 429) throw e; // limit tugagach shu joydan davom etadi
          pos.unchecked++;
        }
        pos.last = user_id;
        this.q('INSERT OR REPLACE INTO meta VALUES(?,?)').run(key, JSON.stringify(pos));
        await sleep(this.auditDelay);
      }
      const { unchecked } = pos;
      this.q('DELETE FROM meta WHERE k=?').run(key);
      this.q("UPDATE posts SET status='closed' WHERE id=?").run(id);
      const contest = this.contestOf(id);
      if (contest) {
        if (unchecked) this.q('UPDATE contests SET unchecked=unchecked+? WHERE id=?').run(unchecked, contest.id);
        this.touchViews(id);
        return await this.finalizeContest(contest.id);
      }
      this.touchShares(id);
      await this.render(id).catch((e) => this.log(`Postni yangilab bo‘lmadi: ${e.message}`));
      this.log(`Ovoz berish yakunlandi: ${p.title}`);
      // Yakuniy natija o'chirilmaydi, shuning uchun send() orqali emas
      await this.ui('sendMessage', {
        chat_id: this.isAdmin(p.owner_id) ? p.owner_id : this.mainAdmin,
        text: this.summary(id) + (unchecked ? `\n⚠️ ${unchecked} ta ovozning obunasini qayta tekshirib bo‘lmadi.` : ''),
      }).catch(() => {});
    } finally {
      this.auditing.delete(id);
    }
  }

  // ---------- adminlar ----------
  isAdmin(uid) {
    return uid === this.mainAdmin || !!this.q('SELECT 1 FROM admins WHERE user_id=?').get(uid);
  }

  adminList(uid, cb) {
    const w = this.wizards.get(uid);
    if (w && w.step === 'admin') this.wizards.delete(uid);
    const rows = this.q('SELECT * FROM admins ORDER BY at').all();
    const text = ['👥 Adminlar', '', `👑 Asosiy admin — ${this.mainAdmin}`,
      ...rows.map((a, i) => `${i + 1}. ${a.name || 'Ismsiz'} — ${a.user_id}`), '',
      'Adminlar botni to‘liq boshqaradi: post joylash, tahrirlash, o‘chirish, admin qo‘shish va chiqarish.'].join('\n');
    const kb = { inline_keyboard: [
      ...rows.map((a) => [{ text: `❌ ${a.name || a.user_id} ni chiqarish`, callback_data: `a:rm:${a.user_id}` }]),
      [{ text: '➕ Admin qo‘shish', callback_data: 'a:add' }]] };
    return cb ? this.show(cb, text, kb) : this.send(uid, text, kb);
  }

  async adminCallback(cb, action, target) {
    const uid = cb.from.id;
    if (action === 'add') {
      await this.answer(cb);
      this.wizards.set(uid, { step: 'admin' });
      return this.show(cb, 'Yangi adminning ID raqamini yozing yoki uning biror xabarini shu yerga forward qiling.\n\n' +
        'U avval botga /start yozsin: bot unga ID raqamini ko‘rsatadi.', { inline_keyboard: [[{ text: '⬅️ Orqaga', callback_data: 'a:list' }]] });
    }
    if (action === 'rm' || action === 'rmy') {
      if (target === this.mainAdmin) return this.answer(cb, '👑 Asosiy adminni chiqarib bo‘lmaydi.', true);
      const a = this.q('SELECT * FROM admins WHERE user_id=?').get(target);
      if (a && action === 'rm') {
        await this.answer(cb);
        return this.show(cb, `«${a.name || target}» (${target}) adminlikdan chiqarilsinmi?`, { inline_keyboard: [
          [{ text: 'Ha, chiqarish', callback_data: `a:rmy:${target}` }], [{ text: '⬅️ Orqaga', callback_data: 'a:list' }]] });
      }
      if (a) {
        this.q('DELETE FROM admins WHERE user_id=?').run(target);
        this.log(`Admin chiqarildi: ${target}`);
        await this.answer(cb, '✅ Chiqarildi');
        await this.api('sendMessage', { chat_id: target, text: 'Siz bot adminligidan chiqarildingiz.', reply_markup: { remove_keyboard: true } })
          .catch(() => {});
        if (target === uid) return;
        return this.adminList(uid, cb);
      }
    }
    await this.answer(cb);
    return this.adminList(uid, cb);
  }

  async addAdmin(uid, w, msg) {
    const back = { inline_keyboard: [[{ text: '⬅️ Orqaga', callback_data: 'a:list' }]] };
    const origin = msg.forward_origin;
    let user = null;
    if (origin && origin.type === 'user') user = origin.sender_user;
    else if (origin) return this.send(uid, 'Bu xabardan egasining ID raqami ko‘rinmaydi (maxfiylik sozlamasi). ID raqamini yozing.', back);
    else if (msg.contact && msg.contact.user_id) user = { ...msg.contact, id: msg.contact.user_id };
    else if (/^\d{5,15}$/.test((msg.text || '').trim())) user = { id: Number(msg.text.trim()) };
    if (!user || user.is_bot) return this.send(uid, 'ID faqat raqamlardan iborat bo‘ladi, masalan: 123456789', back);
    if (this.isAdmin(user.id)) return this.send(uid, 'Bu odam allaqachon admin.', back);
    const info = user.first_name ? user : await this.api('getChat', { chat_id: user.id }).catch(() => ({}));
    const name = [info.first_name, info.last_name].filter(Boolean).join(' ').slice(0, 40) || null;
    this.q('INSERT OR REPLACE INTO admins VALUES(?,?,?,?)').run(user.id, name, uid, Date.now());
    this.wizards.delete(uid);
    this.log(`Admin qo‘shildi: ${user.id}`);
    const told = await this.send(user.id, '✅ Siz bu botga admin qilindingiz. Quyidagi menyudan foydalaning.', MENU_KB).catch(() => null);
    return this.send(uid, `✅ ${name || user.id} admin qilindi.` + (told ? '' : '\n\nU hali botni ochmagan. Botga /start yozsa, menyu chiqadi.'), back);
  }

  // ---------- boshqarish ----------
  /** Oxirgi 24 soatdagi ovozlar: jonli ekranda har safar qayta sanalmaydi (daqiqada bir marta). */
  dayVotes(id, total) {
    const old = this.days?.get(id);
    if (old && Date.now() - old.at < 60e3) return Math.max(0, Math.min(total, old.n + total - old.total));
    const { n } = this.q('SELECT COUNT(*) AS n FROM votes WHERE post_id=? AND created_at>?').get(id, Date.now() - 864e5);
    (this.days ||= new Map()).set(id, { at: Date.now(), n, total });
    return n;
  }
  summary(id) {
    const p = this.post(id);
    const { options, total } = this.results(id);
    const state = { active: '🟢 Faol', closing: '⏳ Yakuniy tekshiruv', closed: '🔒 Yakunlangan', deleted: '🗑 Kanaldan o‘chirilgan' }[p.status];
    const day = this.dayVotes(id, total);
    return `📊 ${p.title}\n📢 ${this.channel(p.chat_id).title}\n${state}\n\n` +
      [...options].sort((a, b) => b.n - a.n)
        .map((o, i) => {
          const pct = total ? Math.round((o.n * 100) / total) : 0;
          const bar = '▓'.repeat(Math.round(pct / 10)).padEnd(10, '░');
          return `${i + 1}. ${shorten(o.label, 110)}\n${bar} ${o.n} ta · ${pct}%`;
        }).join('\n') +
      `\n\nJami: ${total}\nOxirgi 24 soatda: ${day}\nObunadan chiqib bekor bo‘lgan: ${p.removed}` +
      `\nJoylangan: ${fmtDate(p.created_at)}\n${this.modeLine(this.isLinked(id))}\n${this.requiredLine(...this.scopeOf(id))}` +
      (p.status === 'active' && p.ends_at ? `\nTugashi: ${fmtDate(p.ends_at)}` : '') + `\n${this.link(p)}`;
  }

  /** Yangi xabar yubormasdan, bosilgan xabarning o'zini almashtiradi. */
  async show(cb, text, reply_markup) {
    if (!cb.message) return this.send(cb.from.id, text, reply_markup);
    this.unwatch(cb.from.id);
    try {
      await this.ui('editMessageText', { chat_id: cb.message.chat.id, message_id: cb.message.message_id, text, reply_markup, link_preview_options: { is_disabled: true } });
    } catch (e) {
      if (!/not modified/i.test(e.message)) return this.send(cb.from.id, text, reply_markup);
    }
    this.track(cb.from.id, cb.message.message_id);
    return { message_id: cb.message.message_id };
  }

  /** Postlar ro'yxati: tanlansa natija va boshqaruv ochiladi. */
  postList(uid, page, cb) {
    const mine = "p.status NOT IN ('draft','deleted','waiting') AND p.chat_id NOT IN (SELECT chat_id FROM removed_channels) AND p.id NOT IN (SELECT post_id FROM contest_posts)";
    const channels = this.q(`SELECT c.title, COUNT(*) AS posts, SUM(p.status='active') AS active,
      SUM((SELECT COALESCE(SUM(n),0) FROM tally t WHERE t.post_id=p.id)) AS votes
      FROM posts p JOIN channels c ON c.chat_id=p.chat_id WHERE ${mine}
      GROUP BY c.chat_id ORDER BY MAX(p.id) DESC`).all();
    if (!channels.length) {
      return this.screen(uid, cb, '📝 Postlar\n\nHali post yo‘q.', [[{ text: '➕ Yangi post', callback_data: 'k:back' }]]);
    }
    const sum = (k) => channels.reduce((s, c) => s + c[k], 0);
    const total = sum('posts');
    const last = Math.ceil(total / PAGE) - 1;
    const at = Math.min(Math.max(Number.isInteger(page) ? page : 0, 0), last);
    const posts = this.q(`SELECT p.id, p.title, p.status, c.title AS channel, (SELECT COALESCE(SUM(n),0) FROM tally t WHERE t.post_id=p.id) AS n
      FROM posts p JOIN channels c ON c.chat_id=p.chat_id WHERE ${mine} ORDER BY p.id DESC LIMIT ? OFFSET ?`).all(PAGE, at * PAGE);
    const text = [
      `📝 Postlar: ${total}`, '',
      `🟢 Faol: ${sum('active')} · 🔒 Yakunlangan: ${total - sum('active')}`,
      `🗳 Jami ovozlar: ${sum('votes')}`, '',
      'Natija va sozlamalar uchun postni tanlang 👇' + (last ? ` (${at + 1}/${last + 1})` : ''),
    ].join('\n');
    const cutText = (s, n) => ([...s].length > n ? [...s].slice(0, n - 1).join('') + '…' : s);
    const rows = posts.map((p) => [{
      text: `${p.status === 'active' ? '🟢' : '🔒'} ${cutText(p.title, 24)} · ${p.n} ta · ${cutText(p.channel, 18)}`, callback_data: `m:${p.id}`,
    }]);
    const nav = [];
    if (at > 0) nav.push({ text: '⬅️', callback_data: `s:${at - 1}` });
    nav.push({ text: '🔄 Yangilash', callback_data: `s:${at}` });
    if (at < last) nav.push({ text: '➡️', callback_data: `s:${at + 1}` });
    const kb = { inline_keyboard: [...rows, nav, [{ text: '➕ Yangi post', callback_data: 'k:back' }, { text: '📊 Statistika', callback_data: 'u:' }]] };
    return cb ? this.show(cb, text, kb) : this.send(uid, text, kb);
  }

  postKeyboard(p) {
    const { id } = p;
    const contest = this.contestOf(id);
    const edit = { text: '✏️ Tahrirlash', callback_data: `e:${id}` };
    const del = { text: '🗑 O‘chirish', callback_data: `d:${id}` };
    const rows = [];
    if (p.status === 'active') {
      rows.push([{ text: '🔄 Yangilash', callback_data: `m:${id}` }, edit], [this.requiredButton(...this.scopeOf(id))]);
      if (!contest) rows.push([{ text: this.toggleText(this.isLinked(id)), callback_data: `l:${id}` }]);
      rows.push(contest ? [del] : [{ text: '🔒 Yakunlash', callback_data: `x:${id}` }, del]);
    } else rows.push([edit, del]);
    rows.push([{ text: '⬅️ Orqaga', callback_data: contest ? `g:p:${contest.id}:0` : 's:0' }]);
    return { inline_keyboard: rows };
  }

  // ---------- tahrirlash ----------
  editable(id) {
    const p = this.post(id);
    return p && ['active', 'closed'].includes(p.status) ? p : null;
  }

  edited(uid, id) {
    this.wizards.delete(uid);
    const p = this.post(id);
    return this.send(uid, `✅ Kanalda ham o‘zgardi.\n\n${this.summary(id)}`, this.postKeyboard(p));
  }

  /** Rasmli postda matn izohda turadi, qaysi biri ekanini Telegram javobidan bilamiz. */
  async editText(base, text, entities) {
    try {
      await this.api('editMessageText', { ...base, text, entities });
    } catch (e) {
      if (!/no text in the message/i.test(e.message)) throw e;
      await this.api('editMessageCaption', { ...base, caption: text, caption_entities: entities });
    }
  }

  async applyEdit(uid, w, msg) {
    const p = this.editable(w.editId);
    if (!p) {
      this.wizards.delete(uid);
      return this.send(uid, '⛔ Bu postni tahrirlab bo‘lmaydi.');
    }
    w.retryId = msg.message_id;
    const cancel = { inline_keyboard: [[{ text: '❌ Bekor', callback_data: `m:${p.id}` }]] };
    const type = MEDIA.find((k) => msg[k]);
    if (msg.media_group_id || (!type && !msg.text)) return this.send(uid, 'Matn yoki bitta rasm, video, fayl yuboring.', cancel);
    if (this.premiumText(msg) && this.premium(p.id)?.channel_msg && !this.channelPremium()) {
      return this.send(uid, '✨ Yangi matnda premium emoji bor, bot orqali tahrirlansa u oddiy emojiga aylanadi. Bunday postni kanalning o‘zida tahrirlang yoki premium emojisiz yuboring.', cancel);
    }
    const old = this.content(p.id);
    const next = this.contentOf(msg);
    this.saveContent(p.id, type || !old ? next : { ...old, text: next.text, entities: next.entities, custom: next.custom });
    const c = this.updateListed(p);
    const text = this.bodyText(p, c);
    const entities = (this.channelPremium() && this.richEntities(c, text)) || c.entities;
    const base = { chat_id: p.chat_id, message_id: p.message_id, reply_markup: this.keyboard(p) };
    try {
      if (type) {
        await this.api('editMessageMedia', { ...base, media: { type, media: c.file, caption: text, caption_entities: entities } });
      } else {
        await this.editText(base, text, entities);
      }
    } catch (e) {
      if (!/not modified/i.test(e.message)) {
        if (old) this.saveContent(p.id, old);
        else this.q('DELETE FROM content WHERE post_id=?').run(p.id);
        return this.send(uid, `❌ Tahrirlab bo‘lmadi: ${e.message}`, cancel);
      }
    }
    const words = msg.text || msg.caption;
    const title = !words ? p.title : this.contestOf(p.id)
      ? heading(words) || p.title
      : words.replace(/\s+/g, ' ').slice(0, 60);
    this.q('UPDATE posts SET title=? WHERE id=?').run(title, p.id);
    this.scheduleRender(p.id); // tahrir paytida kelgan ovozlar ham ko'rinsin
    return this.edited(uid, p.id);
  }

  async applyOptions(uid, id, labels) {
    const p = this.editable(id);
    if (!p || p.kind !== 'vote' || this.results(id).total) {
      this.wizards.delete(uid);
      return this.send(uid, '⛔ Variantlarni o‘zgartirib bo‘lmaydi: ovoz berish boshlangan yoki post topilmadi.');
    }
    if (this.premium(id)?.channel_msg && this.content(id)?.listed) {
      this.wizards.delete(uid);
      return this.send(uid, '⛔ Bu premium postning matnida variantlar ro‘yxati bor, bot uni o‘zgartirsa emojilar oddiy bo‘lib qoladi. Postni o‘chirib, qaytadan joylang.');
    }
    this.q('DELETE FROM options WHERE post_id=?').run(id);
    for (const l of labels) this.q('INSERT INTO options(post_id,label) VALUES(?,?)').run(id, l);
    const old = this.content(id);
    const own = this.premium(id)?.channel_msg; // admin o'zi yuborgan premium postning matniga tegilmaydi
    if (old && !own) {
      const c = this.updateListed(p);
      if (old.listed || c.listed) {
        await this.editText({ chat_id: p.chat_id, message_id: p.message_id, reply_markup: this.keyboard(p) }, this.bodyText(p, c), c.entities)
          .catch((e) => this.log(`Ro‘yxat yangilanmadi: ${e.message}`));
      }
    }
    this.scheduleRender(id);
    return this.edited(uid, id);
  }

  async manage(cb, action, id) {
    const uid = cb.from.id;
    const p = this.post(id);
    if (!p) return this.answer(cb, 'Post topilmadi.', true);
    if (p.status === 'deleted') {
      await this.answer(cb, 'Bu post o‘chirilgan.');
      return this.postList(uid, 0, cb);
    }
    if (action !== 'm') {
      if (p.status === 'closing') return this.answer(cb, 'Yakuniy tekshiruv ketyapti, biroz kuting.', true);
      if (action[0] === 'x' && this.contestOf(id)) return this.answer(cb, 'Konkursni butunicha yakunlang.', true);
      if (action[0] === 'x' && p.status !== 'active') return this.answer(cb, 'Allaqachon yakunlangan.', true);
    }
    await this.answer(cb);
    if (action === 'l') {
      this.setLinked(id, !this.isLinked(id));
      this.scheduleRender(id);
    }
    if (action === 'm' || action === 'l') {
      const w = this.wizards.get(uid);
      if (w && w.editId) this.wizards.delete(uid);
      const m = await this.show(cb, this.summary(id), this.postKeyboard(p));
      if (p.status === 'active') this.watch(uid, 'post', id, m);
      return;
    }
    const back = { text: '⬅️ Orqaga', callback_data: `m:${id}` };
    if (action === 'e' && p.kind === 'vote') {
      return this.show(cb, 'Nimani tahrirlaymiz?', { inline_keyboard: [
        [{ text: '📝 Matn / rasm', callback_data: `et:${id}` }, { text: '🗳 Variantlar', callback_data: `eo:${id}` }], [back]] });
    }
    if (action === 'e' || action === 'et') {
      this.wizards.set(uid, { step: 'edit', editId: id });
      return this.show(cb, '📝 Yangi matnni yuboring, kanaldagi post darhol o‘zgaradi.\n\n' +
        'Rasm yoki videoni almashtirish uchun yangisini izohi bilan yuboring. Ovozlar saqlanib qoladi.', { inline_keyboard: [[back]] });
    }
    if (action === 'eo') {
      const { options, total } = this.results(id);
      if (total) {
        return this.show(cb, `Bu postda allaqachon ${total} ta ovoz bor. Ovozlar boshqa nomga o‘tib ketmasligi uchun variantlarni endi o‘zgartirib bo‘lmaydi.`, { inline_keyboard: [[back]] });
      }
      this.wizards.set(uid, { step: 'editopts', editId: id });
      return this.show(cb, `Yangi variantlarni yozing, har birini yangi qatordan.\n\nHozirgisi:\n${options.map((o) => o.label).join('\n').slice(0, 3500)}`, { inline_keyboard: [[back]] });
    }
    if (action === 'd') {
      return this.show(cb, `🗑 «${p.title}» posti kanaldan ham, statistikadan ham o‘chiriladi. Qaytarib bo‘lmaydi.`,
        { inline_keyboard: [[{ text: 'Ha, o‘chirish', callback_data: `dd:${id}` }], [back]] });
    }
    if (action === 'dd') {
      try {
        await this.api('deleteMessage', { chat_id: p.chat_id, message_id: p.message_id });
      } catch (e) {
        if (!/message to delete not found/i.test(e.message)) {
          return this.show(cb, '❌ Kanaldan o‘chirib bo‘lmadi. Telegram 48 soatdan eski postni o‘chirish uchun botdan ' +
            '«Xabarlarni o‘chirish» huquqini talab qiladi. Kanal sozlamalarida botga shu huquqni bering va qayta urining.',
          { inline_keyboard: [[{ text: '🔄 Qayta urinish', callback_data: `dd:${id}` }], [back]] });
        }
      }
      this.q("UPDATE posts SET status='deleted' WHERE id=?").run(id);
      this.log(`Post o‘chirildi: ${p.title}`);
      const contest = this.contestOf(id);
      if (contest) {
        if (contest.status === 'closed') this.renderContest(contest.id);
        return this.participants(uid, contest.id, 0, cb);
      }
      return this.postList(uid, 0, cb);
    }
    if (action === 'x') {
      return this.show(cb, `🔒 «${p.title}» uchun ovoz berishni yakunlaymizmi? Qayta ochib bo‘lmaydi.`,
        { inline_keyboard: [[{ text: 'Ha, yakunlash', callback_data: `xx:${id}` }], [back]] });
    }
    this.q("UPDATE posts SET status='closing' WHERE id=? AND status='active'").run(id);
    this.tick();
    return this.send(uid, '⏳ Yopildi. Ovozlar oxirgi marta tekshirilmoqda, natijani yuboraman.');
  }

  /** Boshqaruv oynasi uchun holat. */
  snapshot() {
    return {
      channels: this.q('SELECT title, username FROM channels WHERE active=1').all(),
      posts: this.q("SELECT * FROM posts WHERE status<>'draft' ORDER BY id DESC LIMIT 20").all().map((p) => ({
        id: p.id, title: p.title, status: p.status, removed: p.removed, link: this.link(p),
        endsAt: p.ends_at, ...this.results(p.id),
      })),
    };
  }
}

module.exports = { VoteBot, createApi, ApiError, isMember };
