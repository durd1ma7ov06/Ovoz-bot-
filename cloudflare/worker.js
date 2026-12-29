// Cloudflare varianti: Telegram webhook -> Worker -> bitta Durable Object (SQLite bazasi bilan).
import { DurableObject } from 'cloudflare:workers';
import botModule from '../bot.js';

import emojiModule from '../emoji.js';

const { VoteBot, createApi, isMember } = botModule;
const { EMOJI_IDS, bare } = emojiModule;
const STORES = ['wizards', 'captchas', 'blocked', 'trash', 'anchors'];
const RENDER_MS = 3000; // bitta kanalda ikki tahrir orasidagi vaqt (Telegram: daqiqasiga ~20 ta)
const QUICK_MS = 300; // kanal tinch turgan bo'lsa, son deyarli darhol yangilanadi
/** Kanaldagi ovoz tugmasi: shaxsiy yozishma holatiga tegmaydi, eng qisqa yo'ldan o'tadi. */
const isVote = (u) => !!u.callback_query && /^v:/.test(u.callback_query.data || '') && u.callback_query.message?.chat?.type === 'channel';
const LAYOUT = '8';

/** Bepul tarif kuniga 5 mln qator o'qish va 100 ming yozishga ruxsat beradi: sarf shu yerda sanaladi. */
function wrapSql(sql) {
  const use = { since: Date.now(), read: 0, written: 0, top: new Map() };
  const count = (text, c) => {
    use.read += c.rowsRead;
    use.written += c.rowsWritten;
    const t = use.top.get(text) || [0, 0, 0];
    use.top.set(text, [t[0] + 1, t[1] + c.rowsRead, t[2] + c.rowsWritten]);
  };
  return {
    use,
    exec: (text) => { sql.exec(text); },
    q: (text) => ({
      get: (...a) => { const c = sql.exec(text, ...a); const r = c.toArray(); count(text, c); return r[0]; },
      all: (...a) => { const c = sql.exec(text, ...a); const r = c.toArray(); count(text, c); return r; },
      run: (...a) => {
        const c = sql.exec(text, ...a);
        c.toArray();
        count(text, c);
        return { changes: c.rowsWritten };
      },
    }),
    close() {},
  };
}

/** Obyekt xotirasi istalgan payt tozalanishi mumkin, shuning uchun holat bazada, taymer o'rnida alarm. */
class CloudBot extends VoteBot {
  constructor(opts) {
    super(opts);
    this.storage = opts.storage;
    this.watchMs = opts.watchMs;
    this.running = true;
    this.lastEdit = new Map();
    this.touched = new Set(); // xabar boshqa foydalanuvchiga yuborilgan bo'lsa (masalan, yangi admin)
    this.db.exec(`CREATE TABLE IF NOT EXISTS state(store TEXT, user_id INTEGER, json TEXT, PRIMARY KEY(store, user_id));
      CREATE TABLE IF NOT EXISTS dirty(post_id INTEGER PRIMARY KEY, due INTEGER NOT NULL);`);
    // Botga ilgari yozganlar holat jadvalidan ma'lum: ular ham statistikaga bir marta qo'shiladi
    if (!this.q("SELECT 1 FROM meta WHERE k='people_state'").get()) {
      this.q('INSERT OR IGNORE INTO users SELECT DISTINCT user_id, 0, 0, NULL FROM state').run();
      this.q("INSERT INTO meta VALUES('people_state','1')").run();
    }
    for (const r of this.q('SELECT * FROM state').all()) this[r.store].set(r.user_id, JSON.parse(r.json));
  }

  async handle(u) {
    if (isVote(u)) {
      await this.dispatch(u);
      return this.plan();
    }
    try {
      await super.handle(u);
    } finally {
      const from = (u.message || u.callback_query || u.my_chat_member || {}).from;
      if (from) this.persist(from.id);
      for (const id of this.touched) this.persist(id);
      this.touched.clear();
      await this.plan();
    }
  }

  persist(uid) {
    const admin = this.isAdmin(uid);
    for (const s of STORES) {
      if (!admin && (s === 'trash' || s === 'anchors')) continue; // ovoz beruvchilarda faqat tozalash uchun: xotira yetarli
      const value = this[s].get(uid);
      const old = this.q('SELECT json FROM state WHERE store=? AND user_id=?').get(s, uid);
      if (value === undefined) {
        if (old) this.q('DELETE FROM state WHERE store=? AND user_id=?').run(s, uid);
      } else if (!old || old.json !== JSON.stringify(value)) {
        this.q('INSERT OR REPLACE INTO state VALUES(?,?,?)').run(s, uid, JSON.stringify(value));
      }
    }
  }

  async send(chatId, text, markup) {
    const m = await super.send(chatId, text, markup);
    this.touched.add(chatId);
    return m;
  }

  scheduleRender(postId) {
    this.touchViews(postId);
    this.touchShares(postId);
    this.q('INSERT OR IGNORE INTO dirty VALUES(?,?)').run(postId, Math.max(Date.now() + QUICK_MS, (this.lastEdit.get(this.post(postId)?.chat_id) || 0) + RENDER_MS));
  }

  tick() {} // yakunlash alarm orqali bajariladi

  /** Telegram limiti: fon ishlari (yangilash, tekshirish) shu vaqtgacha to'xtaydi, ovoz berish davom etadi. */
  pausedUntil() {
    const r = this.q("SELECT v FROM meta WHERE k='pause'").get();
    return r ? Number(r.v) : 0;
  }
  onLimit(ms, method) {
    this.log(`Telegram limiti: ${method}, ${Math.round(ms / 1000)} s`);
    if (!/^(edit|copy|delete|getChatMember)/.test(method)) return;
    this.q("INSERT OR REPLACE INTO meta VALUES('pause',?)").run(String(Date.now() + Math.min(ms, 300e3)));
  }

  catchingUp() { return Date.now() < Number(this.q("SELECT v FROM meta WHERE k='catchup'").get()?.v || 0); }

  nextWatch() {
    const r = this.q("SELECT v FROM meta WHERE k='next_watch'").get();
    return r ? Number(r.v) : this.setWatch();
  }
  setWatch() {
    const at = Date.now() + this.watchMs;
    this.q("INSERT OR REPLACE INTO meta VALUES('next_watch',?)").run(String(at));
    return at;
  }

  async plan() {
    // Cloudflare SQLite'da UNION soni cheklangan, shuning uchun har biri alohida so'raladi
    const times = [
      'SELECT MIN(due) AS t FROM dirty',
      'SELECT MIN(due) AS t FROM views',
      'SELECT MIN(due) AS t FROM shares WHERE due IS NOT NULL',
      "SELECT MIN(ends_at) AS t FROM posts WHERE status='active' AND ends_at IS NOT NULL",
    ].map((sql) => this.q(sql).get().t).filter((x) => x !== null);
    if (this.q("SELECT 1 FROM posts WHERE status='closing' LIMIT 1").get()) times.push(0);
    if (this.q("SELECT 1 FROM posts WHERE status='queued' LIMIT 1").get()) times.push(this.publishDue());
    times.push(this.nextWatch());
    const t = Math.min(...times);
    const at = Math.max(t, Date.now() + 200, this.pausedUntil());
    const current = await this.storage.getAlarm();
    if (current === null || current > at) await this.storage.setAlarm(at);
  }

  /** Bepul tarifda bir chaqiruvda 50 ta tashqi so'rov mumkin, shuning uchun ish bo'laklab bajariladi. */
  async onAlarm() {
    const now = Date.now();
    this.q("UPDATE posts SET status='closing' WHERE status='active' AND ends_at IS NOT NULL AND ends_at<=?").run(now);
    if (this.pausedUntil() > now) return this.plan();
    await Promise.all([this.renderDue(now), this.refreshViews(), this.refreshShares()]);
    if (this.pausedUntil() > now) return this.plan();
    await this.publishQueued().catch((e) => this.log(`Joylashda xato: ${e.message}`));
    const closing = this.q("SELECT id FROM posts WHERE status='closing' ORDER BY id LIMIT 1").get();
    if (closing) await this.finish(closing.id).catch((e) => this.log(`Yakunlashda xato: ${e.message}`));
    await this.plan();
  }

  async renderDue(now) {
    for (let n = 0; n < 8 && this.pausedUntil() <= now; n++) {
      const d = this.q('SELECT d.post_id, p.chat_id FROM dirty d LEFT JOIN posts p ON p.id=d.post_id WHERE d.due<=? ORDER BY d.due LIMIT 1').get(now);
      if (!d) break;
      this.q('DELETE FROM dirty WHERE post_id=?').run(d.post_id);
      // Telegram bitta kanalda daqiqasiga ~20 ta tahrirga ruxsat beradi: kanaldagi boshqa postlar navbat kutadi
      this.q('UPDATE dirty SET due=? WHERE due<? AND post_id IN (SELECT id FROM posts WHERE chat_id=?)').run(now + RENDER_MS, now + RENDER_MS, d.chat_id);
      this.lastEdit.set(d.chat_id, now);
      await this.render(d.post_id).catch((e) => {
        this.log(`Postni yangilab bo‘lmadi: ${e.message}`);
        if (e.code === 429 || !e.code) this.scheduleRender(d.post_id);
      });
    }
  }
}

export class BotObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = wrapSql(ctx.storage.sql);
    try {
      this.sql.exec('CREATE TABLE IF NOT EXISTS config(k TEXT PRIMARY KEY, v TEXT)');
    } catch (e) { console.log(`Baza: ${e.message}`); } // yozish chegarasi tugagan bo'lsa ham eksport ishlasin
  }

  config(k) {
    const r = this.sql.q('SELECT v FROM config WHERE k=?').get(k);
    return r && r.v;
  }
  setConfig(k, v) { this.sql.q('INSERT OR REPLACE INTO config VALUES(?,?)').run(k, v); }

  bot() {
    this.ready ??= this.create().catch((e) => { this.ready = null; throw e; });
    return this.ready;
  }

  async create() {
    const token = (this.env.BOT_TOKEN || '').trim();
    if (!token) throw new Error('BOT_TOKEN kiritilmagan');
    const client = (maxWait) => createApi(token, this.env.TELEGRAM_API || undefined, (ms, method) => this.live?.onLimit(ms, method), maxWait);
    const timed = (call) => async (method, params, signal) => {
      const t = Date.now();
      try {
        return await call(method, params, signal);
      } finally {
        if (Date.now() - t > 1500) console.log(`Telegram sekin: ${method} ${Date.now() - t} ms`);
      }
    };
    const api = timed(client());
    let me = JSON.parse(this.config('me') || 'null');
    if (!me || String(me.id) !== token.split(':')[0]) {
      const r = await api('getMe');
      me = { id: r.id, username: r.username };
      this.setConfig('me', JSON.stringify(me));
    }
    const bot = this.live = new CloudBot({ watchMs: Number(this.env.WATCH_MS) || 120e3, api, me, mainAdmin: Number(this.env.MAIN_ADMIN) || undefined, db: this.sql, storage: this.ctx.storage, log: (t) => { console.log(t); this.recent = [...(this.recent || []), t].slice(-15); }, auditDelay: 0, auditBatch: 15 });
    // Sonlarni yangilash limitda kutib turmaydi: navbatga qaytadi, qolgan ishlar davom etadi
    const edits = timed(client(0));
    bot.renderApi = (method, params) => edits(method, params, AbortSignal.timeout(8000));
    // Tugmalar ko'rinishi o'zgarganda kanaldagi faol postlar bir marta yangilanadi
    if (this.config('layout') !== LAYOUT) {
      for (const p of bot.q("SELECT id FROM posts WHERE status='active'").all()) bot.scheduleRender(p.id);
      this.setConfig('layout', LAYOUT);
      await bot.plan();
    }
    return bot;
  }

  /** Webhookni shu manzilga ulaydi. Qayta chaqirilsa zarari yo'q. */
  async setup(origin) {
    if (this.config('moved')) throw new Error('Bot boshqa serverga ko‘chirilgan');
    const bot = await this.bot();
    const url = `${origin}/telegram`;
    const hook = `${bot.me.id} ${url} v7`; // allowed_updates o'zgarsa, raqam oshiriladi
    let secret = this.config('secret');
    if (!secret) {
      secret = crypto.randomUUID().replaceAll('-', '');
      this.setConfig('secret', secret);
    }
    const connect = () => bot.api('setWebhook', {
      url, secret_token: secret, max_connections: 100,
      allowed_updates: ['message', 'callback_query', 'my_chat_member', 'chat_member', 'channel_post'],
    });
    if (this.config('hook') !== hook) {
      await connect();
      this.setConfig('hook', hook);
      this.setConfig('origin', origin);
    }
    if (Date.now() - Number(this.config('checked') || 0) > 60e3) { // ulanish holati jurnalga (maxfiy ma'lumotsiz)
      this.setConfig('checked', String(Date.now()));
      const [i, trace] = await Promise.all([bot.api('getWebhookInfo').catch(() => null),
        this.env.TELEGRAM_API ? '' : fetch('https://www.cloudflare.com/cdn-cgi/trace').then((r) => r.text()).catch(() => '')]);
      console.log(`Baza joyi: ${trace.match(/colo=(\w+)/)?.[1] || '-'} | postlar ${bot.q('SELECT COUNT(*) AS n FROM posts').get().n} | ovozlar ${bot.q('SELECT COUNT(*) AS n FROM votes').get().n} | botdagilar ${bot.q('SELECT COUNT(*) AS n FROM users').get().n} | ikonkalar: ${bot.uiPremium()}`);
      await this.checkEmoji(bot).catch((e) => console.log(`Emoji tekshiruvi: ${e.message}`));
      if (i && i.url !== url) {
        console.log(`Ulanish tashqaridan ${i.url ? 'boshqa manzilga o‘zgartirilgan: ' + new URL(i.url).host : 'uzilgan'}, tiklanmoqda`);
        await connect();
      }
      if (i) console.log(`Webhook: ${(i.allowed_updates || []).join(',')} | navbatda ${i.pending_update_count} | xato: ${i.last_error_message || 'yo‘q'} ${i.last_error_date ? new Date(i.last_error_date * 1000).toISOString() : ''} | ip ${i.ip_address} | max ${i.max_connections} | manzil mos: ${i.url === url} | sync ${i.last_synchronization_error_date || '-'}`);
    }
    return bot.me.username;
  }

  /** Ro'yxatdagi emoji ID'lari Telegramda haqiqatan bormi (jurnal uchun). */
  async checkEmoji(bot) {
    const want = [...EMOJI_IDS];
    const got = await bot.api('getCustomEmojiStickers', { custom_emoji_ids: want.map(([, id]) => id) });
    if (!Array.isArray(got)) return;
    const by = new Map(got.map((s) => [s.custom_emoji_id, bare(s.emoji || '')]));
    this.setConfig('emoji', `Emojilar: ${by.size}/${want.length} topildi | yo‘q: ${want.filter(([, id]) => !by.has(id)).map(([e]) => e).join(' ') || '-'} | asosiy emojisi boshqa: ${want.filter(([e, id]) => by.has(id) && by.get(id) !== e).map(([e, id]) => e + '=' + by.get(id)).join(' ') || '-'}`);
  }

  /** Boshqa serverga ko'chirish: hamma ma'lumot (maxfiy sozlamalarsiz). `stop` bo'lsa bu yerdagi bot butunlay to'xtaydi. */
  async dump(stop) {
    if (stop) {
      this.setConfig('moved', '1');
      await this.ctx.storage.deleteAlarm();
      await createApi(this.env.BOT_TOKEN.trim(), this.env.TELEGRAM_API || undefined)('deleteWebhook');
      await new Promise((r) => setTimeout(r, 1500)); // boshlangan ovozlar tugasin
    }
    const all = (q) => this.ctx.storage.sql.exec(q).toArray();
    const skip = ['config', 'state', 'dirty', 'views', 'tally'];
    const tables = {};
    for (const { name } of all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf%' ESCAPE '\\'")) {
      if (!skip.includes(name)) tables[name] = all(`SELECT * FROM "${name}"`);
    }
    return JSON.stringify({ at: Date.now(), stopped: !!stop, tables });
  }

  secret() { return this.config('secret'); }

  /** Qisqa holat (faqat jurnal uchun): bazadagi sonlar va oxirgi xabarlar. */
  async health() {
    const bot = await this.bot();
    const n = (sql) => bot.q(sql).get().n;
    return JSON.stringify({ postlar: n('SELECT COUNT(*) AS n FROM posts'), ovozlar: n('SELECT COUNT(*) AS n FROM votes'),
      songgiOvoz: new Date(n('SELECT MAX(created_at) AS n FROM votes') || 0).toISOString(), odamlar: n('SELECT COUNT(*) AS n FROM users'),
      chiqqan: n('SELECT COUNT(*) AS n FROM users WHERE left_at IS NOT NULL'), harakat: n('SELECT COALESCE(SUM(joined+gone),0) AS n FROM flow'),
      heshtegNom: n("SELECT COUNT(*) AS n FROM posts p JOIN contest_posts cp ON cp.post_id=p.id WHERE p.title LIKE '#%'"), konkursPost: n('SELECT COUNT(*) AS n FROM contest_posts'), navbatda: n('SELECT COUNT(*) AS n FROM dirty'), emoji: this.config('emoji'), pauza: Math.max(0, bot.pausedUntil() - Date.now()), ikonka: bot.uiPremium(), sarf: { daqiqa: Math.round((Date.now() - this.sql.use.since) / 6e3) / 10, oqish: this.sql.use.read, yozish: this.sql.use.written,
        eng: [...this.sql.use.top].sort((a, b) => b[1][1] + b[1][2] * 50 - a[1][1] - a[1][2] * 50).slice(0, 6).map(([t, x]) => `${x.join('/')} ${t.replace(/\s+/g, ' ').slice(0, 70)}`) }, jurnal: this.recent || [] });
  }

  /** Nazoratchi (ichki taymer): Telegram xabarlarni yetkazmay qo'ysa, ulanishni qayta o'rnatadi. */
  async watch(minPending = 15) {
    const bot = await this.bot();
    await bot.plan(); // fon ishlari to'xtab qolgan bo'lsa davom etsin
    const i = await bot.api('getWebhookInfo');
    const last = Number(this.config('last_update') || 0);
    const quiet = Date.now() - last > bot.watchMs / 2;
    const origin = this.config('origin');
    const cut = !!origin && i.url !== `${origin}/telegram`; // shu token bilan boshqa dastur ulanishni uzgan
    if (!cut && (i.pending_update_count < minPending || !quiet)) return false;
    if (cut) console.log(`Ulanish tashqaridan ${i.url ? 'boshqa manzilga o‘zgartirilgan: ' + new URL(i.url).host : 'uzilgan'}, tiklanmoqda`);
    console.log(`Nazoratchi: navbatda ${i.pending_update_count} ta xabar qolib ketgan, ulanish yangilanmoqda. ${i.last_error_message || ''}`);
    if (!origin) return false;
    this.setConfig('hook', '');
    await this.setup(origin);
    return true;
  }

  /** `pre`: Worker oldindan tekshirgan obuna. Qaytadi: false yoki { reply } (callback javobi). */
  async update(secret, u, pre) {
    if (!secret || secret !== this.config('secret') || this.config('moved')) return false;
    const cb = isVote(u) ? u.callback_query : null;
    if (cb) Object.assign(cb, { pre, direct: {} });
    const bot = await this.bot();
    // Bitta sekin xabar Telegram navbatini to'xtatib qo'ymasin: 8 soniyadan keyin qabul qilindi deymiz
    const started = Date.now();
    const last = Number(this.config('last_update') || 0);
    if (last && started - last > 10 * 60e3) bot.q("INSERT OR REPLACE INTO meta VALUES('catchup',?)").run(String(started + 15 * 60e3));
    if (started - last > Math.min(10e3, bot.watchMs / 2.5)) this.setConfig('last_update', String(started));
    const job = bot.enqueue(u);
    this.ctx.waitUntil(job);
    await Promise.race([job, new Promise((r) => setTimeout(r, 8000))]);
    if (Date.now() - started > 4000) console.log(`Sekin xabar: ${Object.keys(u).filter((k) => k !== 'update_id')}, ${Date.now() - started} ms`);
    const reply = cb && cb.direct.reply;
    if (cb) cb.direct = null; // javob kechiksa, oddiy yo'l bilan ketadi
    return { reply };
  }

  async alarm() {
    if (this.env.PAUSED || this.config('moved')) return;
    const bot = await this.bot();
    if (bot.nextWatch() <= Date.now()) {
      bot.setWatch();
      this.ctx.waitUntil(this.watch().catch((e) => console.log(`Nazoratchi: ${e.message}`)));
    }
    await bot.onAlarm();
  }
}

const page = (text, status = 200) => new Response(
  `<!DOCTYPE html><html lang="uz"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Ovoz boti</title>
<body style="font:18px/1.5 system-ui;max-width:560px;margin:15vh auto;padding:0 16px"><h1>Ovoz boti</h1><p>${text}</p>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });

let knownSecret; // har bir Worker nusxasi bir marta so'raydi
/** Obunani Worker'ning o'zi tekshiradi: ovozlar parallel ketadi, bitta obyektda navbat hosil bo'lmaydi. */
async function precheck(env, stub, secret, u) {
  if (!isVote(u) || !env.BOT_TOKEN) return undefined;
  const chat = u.callback_query.message.chat.id;
  const api = createApi(env.BOT_TOKEN.trim(), env.TELEGRAM_API || undefined);
  try {
    if (!secret || secret !== (knownSecret ||= await stub.secret())) return undefined;
    return { chat, member: await isMember((m, p) => api(m, p, AbortSignal.timeout(4000)), chat, u.callback_query.from.id) };
  } catch {
    return undefined; // obyekt o'zi qayta tekshiradi
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const stub = env.BOT.get(env.BOT.idFromName('main'));
    // To'xtatilgan (wrangler.jsonc: PAUSED): Telegram uziladi, baza va /export joyida qoladi, xabarlar Telegram navbatida kutadi
    if (env.PAUSED && url.pathname !== '/export') {
      if (url.pathname !== '/') return new Response(null, { status: 503 });
      try {
        const api = createApi(env.BOT_TOKEN.trim(), env.TELEGRAM_API || undefined);
        let i = await api('getWebhookInfo');
        if (i.url === `${url.origin}/telegram`) { // boshqa server ulagan bo'lsa tegilmaydi
          await api('deleteWebhook');
          i = await api('getWebhookInfo');
        }
        return page(`⏸ Bot bu yerda to‘xtatilgan. Telegram ulanishi: ${i.url ? 'boshqa serverda' : 'uzilgan'}, navbatda ${i.pending_update_count} ta xabar.`);
      } catch (e) {
        return page(`⏸ Bot bu yerda to‘xtatilgan, lekin Telegram javob bermadi: ${e.code || 'aloqa yo‘q'}`);
      }
    }
    if (req.method === 'POST' && url.pathname === '/telegram') {
      const secret = req.headers.get('x-telegram-bot-api-secret-token');
      const u = await req.json();
      const r = await stub.update(secret, u, await precheck(env, stub, secret, u));
      if (!r) return new Response(null, { status: 403 });
      return r.reply ? Response.json({ method: 'answerCallbackQuery', ...r.reply }) : new Response(null);
    }
    if (req.method === 'POST' && url.pathname === '/export') {
      if (!env.EXPORT_KEY || req.headers.get('x-key') !== env.EXPORT_KEY) return new Response('Topilmadi', { status: 404 });
      try {
        return new Response(await stub.dump(url.searchParams.has('stop')), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
      } catch (e) {
        return new Response(e.message, { status: 503 });
      }
    }
    if (req.method === 'GET' && url.pathname === '/') {
      try {
        const name = await stub.setup(url.origin);
      console.log(await stub.health().catch((e) => `Holat: ${e.message}`));
        return page(`✅ Bot ishlayapti: <a href="https://t.me/${name}">@${name}</a>`);
      } catch (e) {
        console.log(e.message);
        if (/ko‘chirilgan/.test(e.message)) return page('✅ Bot boshqa serverga ko‘chirilgan.');
        if (/free tier/i.test(e.message)) return page('⏳ Cloudflare bepul tarifining bugungi chegarasi tugadi. Toshkent vaqti bilan 05:00 da o‘zi davom etadi.', 503);
        return page(env.BOT_TOKEN ? '❌ Telegramga ulanib bo‘lmadi. Tokenni tekshiring.' : '⏳ BOT_TOKEN hali kiritilmagan.', 503);
      }
    }
    return new Response('Topilmadi', { status: 404 });
  },
};
