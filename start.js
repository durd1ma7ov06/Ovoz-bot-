'use strict';
// Oddiy serverda (VPS) ishga tushirish: node start.js
// Birinchi marta: ma'lumotni Cloudflare'dan oladi, u yerdagi botni to'xtatadi va shu yerda davom ettiradi.
const fs = require('node:fs');
const path = require('node:path');
const { VoteBot, createApi } = require('./bot');
const openDb = require('./db-node');
const { Waiting, replay } = require('./kutish');
const { makePanel, mergePanel } = require('./panel');
const { withWinners } = require('./natija');

const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB = path.join(DATA, 'bot.db');
const WAIT_DB = path.join(DATA, 'kutish.db');
const PANEL_DB = path.join(DATA, 'panel.db');
const LIVE = path.join(__dirname, 'jonli.json'); // ko'chguncha jonli yuritiladigan post (ixtiyoriy)
const API = process.env.TELEGRAM_API || undefined;
const RETRY = Number(process.env.RETRY_MS) || 60e3;
const RENDER_MS = 3000; // bitta kanalda ikki tahrir orasi (Telegram: daqiqasiga ~20 ta)
const QUICK_MS = 300;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (t) => console.log(new Date().toISOString().slice(0, 19).replace('T', ' '), t);

/** Tahrirlar kanal bo'yicha navbatlanadi, Telegram limitida fon ishlari kutib turadi. */
class ServerBot extends withWinners(VoteBot) {
  constructor(opts) {
    super(opts);
    this.dirty = new Map();
    this.lastEdit = new Map();
    this.pausedUntil = 0;
    this.catchUntil = 0;
  }
  /** Uzilishda yig'ilgan eski bosishlar kelayotgan payt: qayta-qayta bosganning ovozi o'chib qolmasin. */
  catchingUp() { return this.replaying || Date.now() < this.catchUntil; }
  /** Yig'ilgan ovozlarni hisoblashda vaqtinchalik xato ovozni yo'qotmasin: qayta uriniladi. */
  async isMember(chatId, userId) {
    for (let n = 1; ; n++) {
      try {
        return await super.isMember(chatId, userId);
      } catch (e) {
        if (!this.replaying || !this.running || n >= 6 || [400, 403].includes(e.code)) throw e;
        await wait(n * 2000);
      }
    }
  }
  /** Avval baza ochilguncha yig'ilgan xabarlar, keyin Telegramdagi yangilari. */
  async poll() {
    this.replaying = true;
    try {
      await replay(this, WAIT_DB, log);
      if (this.running) mergePanel(this, PANEL_DB, log, process.env.FIRST_ADMIN);
    } catch (e) {
      log(`Yig‘ilgan xabarlarni hisoblashda xato: ${e.message}`);
      setTimeout(() => process.exit(1), 5000); // systemd qayta yoqadi, qolgan joyidan davom etadi
      return;
    }
    this.replaying = false;
    return super.poll();
  }
  onLimit(ms, method) {
    log(`Telegram limiti: ${method}, ${Math.round(ms / 1000)} s`);
    if (/^(edit|copy|delete|getChatMember)/.test(method)) this.pausedUntil = Date.now() + Math.min(ms, 300e3);
  }
  scheduleRender(postId) {
    this.touchViews(postId);
    this.touchShares(postId);
    if (this.dirty.has(postId)) return;
    const chat = this.post(postId)?.chat_id;
    this.dirty.set(postId, { chat, due: Math.max(Date.now() + QUICK_MS, (this.lastEdit.get(chat) || 0) + RENDER_MS) });
  }
  tick() {
    if (this.pausedUntil <= Date.now()) super.tick();
  }
  renderDue() {
    const now = Date.now();
    if (this.pausedUntil > now || this.replaying) return; // yig'ilganlar hisoblanguncha postda chala son chiqmasin
    const busy = new Set();
    for (const [id, d] of [...this.dirty].sort((a, b) => a[1].due - b[1].due)) {
      if (d.due > now) break;
      if (busy.has(d.chat) || (this.lastEdit.get(d.chat) || 0) + RENDER_MS > now) continue;
      busy.add(d.chat);
      this.dirty.delete(id);
      this.lastEdit.set(d.chat, now);
      this.render(id).catch((e) => {
        log(`Postni yangilab bo‘lmadi: ${e.message}`);
        if (e.code === 429 || !e.code) this.scheduleRender(id);
      });
    }
  }
  start() {
    super.start();
    this.renderTimer = setInterval(() => this.renderDue(), 200);
  }
  stop() {
    clearInterval(this.renderTimer);
    return super.stop();
  }
}

/** Eksport qilingan jadvallarni yangi bazaga yozadi. Tugamaguncha bot.db paydo bo'lmaydi. */
function importData(dump, me) {
  const tmp = `${DB}.tmp`;
  for (const f of [tmp, `${tmp}-wal`, `${tmp}-shm`]) fs.rmSync(f, { force: true });
  const db = openDb(tmp);
  new VoteBot({ api: async () => null, db, me }); // jadvallarni yaratadi
  db.exec('BEGIN');
  const counts = {};
  for (const [name, rows] of Object.entries(dump.tables)) {
    if (!/^\w+$/.test(name) || !db.q('SELECT 1 FROM sqlite_master WHERE type=? AND name=?').get('table', name)) {
      log(`«${name}» jadvali o‘tkazilmadi (${rows.length} qator)`);
      continue;
    }
    db.exec(`DELETE FROM "${name}"`);
    for (const r of rows) {
      const cols = Object.keys(r).filter((c) => /^\w+$/.test(c));
      db.q(`INSERT INTO "${name}"(${cols.map((c) => `"${c}"`).join(',')}) VALUES(${cols.map(() => '?').join(',')})`).run(...cols.map((c) => r[c]));
    }
    counts[name] = rows.length;
    if (db.q(`SELECT COUNT(*) AS n FROM "${name}"`).get().n !== rows.length) throw new Error(`${name}: qatorlar soni mos kelmadi`);
  }
  // Ko‘chirishda bir marta qo‘shiladigan admin (.env: FIRST_ADMIN=ID)
  const first = Number(process.env.FIRST_ADMIN);
  if (first) db.q("INSERT OR IGNORE INTO admins VALUES(?,?,?,?)").run(first, process.env.FIRST_ADMIN_NAME || null, first, Date.now());
  db.exec("DELETE FROM meta WHERE k IN ('tally','offset','pause','next_watch')"); // sonlar qayta hisoblanadi
  db.exec('COMMIT');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  fs.renameSync(tmp, DB);
  log(`Ma’lumot o‘tkazildi: postlar ${counts.posts || 0}, ovozlar ${counts.votes || 0}, odamlar ${counts.users || 0}, konkurslar ${counts.contests || 0}`);
}

async function migrate(me) {
  const { MOVE_URL, MOVE_KEY } = process.env;
  if (!MOVE_URL || !MOVE_KEY) return log('MOVE_URL/MOVE_KEY yo‘q: bo‘sh bazadan boshlanadi.');
  for (;;) {
    let text;
    try {
      const res = await fetch(`${MOVE_URL}?stop=1`, { method: 'POST', headers: { 'x-key': MOVE_KEY }, signal: AbortSignal.timeout(60000) });
      text = await res.text();
      if (res.status === 404) text = 'Ko‘chirish kaliti qabul qilinmadi (.env dagi MOVE_KEY)';
      if (res.ok) {
        fs.writeFileSync(path.join(DATA, 'cloudflare-nusxa.json'), text, { mode: 0o600 }); // zaxira
        return importData(JSON.parse(text), me);
      }
    } catch (e) { text = e.message; }
    log(/free tier/i.test(text) ? 'Cloudflare kunlik chegarasi hali ochilmagan (odatda Toshkent vaqti bilan 05:00). Kutilmoqda…' : `Ma’lumotni olib bo‘lmadi: ${String(text).slice(0, 200)}. Qayta urinaman…`);
    await wait(RETRY);
  }
}

/** jonli.json dagi qo'shimcha tuzatish (bonus) bo'lsa, asosiy bazadagi tally ga bir marta qo'shadi. */
function applyJonliBonus(bot) {
  if (!fs.existsSync(LIVE) || bot.q("SELECT 1 FROM meta WHERE k='jonli_bonus_applied'").get()) return;
  const live = JSON.parse(fs.readFileSync(LIVE, 'utf8'));
  for (const p of live.posts || []) {
    for (const o of p.options || []) {
      const b = Number(o.bonus);
      if (Number.isFinite(b) && b !== 0) {
        bot.q('INSERT INTO tally VALUES(?,?,?) ON CONFLICT(post_id, option_id) DO UPDATE SET n=n+excluded.n').run(p.post, o.id, b);
        log(`Jonli bonus qo‘shildi: post ${p.post}, variant ${o.id} (+${b})`);
      }
    }
  }
  bot.q("INSERT OR REPLACE INTO meta VALUES('jonli_bonus_applied','1')").run();
}

async function main() {
  const token = (process.env.BOT_TOKEN || '').trim();
  if (!/^\d+:[\w-]{20,}$/.test(token)) {
    log('.env faylida BOT_TOKEN= dan keyin @BotFather bergan tokenni yozing.');
    process.exit(1);
  }
  fs.mkdirSync(DATA, { recursive: true });
  let bot;
  const onLimit = (ms, m) => bot?.onLimit(ms, m);
  const api = createApi(token, API, onLimit, 40e3); // limitda kutadi: ovoz rad etilmasin
  let me;
  while (!me) {
    try { me = await api('getMe'); } catch (e) {
      if ([401, 404].includes(e.code)) { log('Telegram bu tokenni qabul qilmadi. .env dagi BOT_TOKEN ni tekshiring.'); process.exit(1); }
      log(`Telegramga ulanib bo‘lmadi: ${e.message}`);
      await wait(5000);
    }
  }
  if (!fs.existsSync(DB)) {
    await api('deleteWebhook'); // navbat o'chmaydi
    const live = fs.existsSync(LIVE) ? JSON.parse(fs.readFileSync(LIVE, 'utf8')) : null;
    let panel = null;
    if (live) {
      const first = Number(process.env.FIRST_ADMIN);
      panel = new (makePanel(ServerBot))({ api: createApi(token, API, (ms, m) => panel?.onLimit(ms, m)), me, db: openDb(PANEL_DB), log, mainAdmin: Number(process.env.MAIN_ADMIN) || undefined,
        cfg: live, admins: first ? [{ id: first, name: process.env.FIRST_ADMIN_NAME || null }] : [] });
      const quick = createApi(token, API, (ms, m) => panel.onLimit(ms, m), 0);
      panel.renderApi = (method, params) => quick(method, params, AbortSignal.timeout(8000));
      await panel.addChannels();
      panel.start();
      log(`Admin panel ochiq: kanallar ${panel.q('SELECT COUNT(*) AS n FROM channels WHERE active=1').get().n}, adminlar ${panel.q('SELECT COUNT(*) AS n FROM admins').get().n + 1}`);
    }
    const waiting = new Waiting({ file: WAIT_DB, api, reply: createApi(token, API, () => {}, 0), log,
      live, panel, liveOpts: { onCount: (c) => panel.sync(c), needs: (post) => panel.needs(post), ...(process.env.LIVE_MS && { editMs: Number(process.env.LIVE_MS), checkMs: 50 }) } });
    if (panel) panel.source = waiting.live;
    if (process.env.MOVE_URL && process.env.MOVE_KEY) waiting.start();
    await migrate(me);
    const offset = await waiting.stop();
    if (panel) await panel.stop();
    if (fs.existsSync(DB) && offset) {
      const db = openDb(DB);
      db.q("INSERT OR REPLACE INTO meta VALUES('offset',?)").run(String(offset)); // saqlanganlari ikkinchi marta kelmasin
      db.close();
    }
  }
  const hook = await api('getWebhookInfo');
  await api('deleteWebhook'); // navbatdagi xabarlar o'chmaydi
  // Yig'ilganlarga javoblar tovushsiz boradi: tunda minglab odamni uyg'otmasin
  const calm = (method, params, signal) => api(method, bot?.replaying && method === 'sendMessage' ? { ...params, disable_notification: true } : params, signal);
  bot = new ServerBot({ api: calm, me, db: openDb(DB), log, mainAdmin: Number(process.env.MAIN_ADMIN) || undefined });
  applyJonliBonus(bot);
  if (hook.pending_update_count > 20) bot.catchUntil = Date.now() + 15 * 60e3;
  const edits = createApi(token, API, onLimit, 0);
  bot.renderApi = (method, params) => edits(method, params, AbortSignal.timeout(8000));
  bot.start();
  log(`Bot ishga tushdi: @${me.username} | navbatda ${hook.pending_update_count || 0} | ovozlar ${bot.q('SELECT COUNT(*) AS n FROM votes').get().n}`);
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(0), 8000).unref();
    await bot.stop();
    log('Bot to‘xtatildi');
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
process.on('unhandledRejection', (e) => log(`Kutilmagan xato: ${e && e.message}`));
main().catch((e) => { log(e.message); process.exit(1); });
