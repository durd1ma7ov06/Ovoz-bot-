'use strict';
// Eski baza ochilguncha ishlaydigan rejim: Telegramdan kelgan hamma xabar diskka (data/kutish.db) yoziladi,
// ovoz berganlarga darhol javob beriladi. Baza ko'chgach, start.js ularni tartib bilan botdan o'tkazadi.
const fs = require('node:fs');
const openDb = require('./db-node');
const { Live } = require('./jonli');
const { uiEntities, uiMarkup } = require('./ui');

const SKIP = 'CREATE TABLE IF NOT EXISTS skip(id INTEGER PRIMARY KEY)'; // obunasi yo'q deb darhol rad etilgan bosishlar

const UPDATES = ['message', 'callback_query', 'my_chat_member', 'chat_member', 'channel_post'];
const VOTE = '✅ Ovozingiz qabul qilindi va saqlandi.\n\nBot yangi serverga ko‘chmoqda. Ko‘chish tugagach, obunangiz tekshiriladi, ovozingiz sanoqqa qo‘shiladi va sizga javob keladi. Kanaldan chiqib ketmang, qayta bosish shart emas.';
const VOTE_SHORT = '✅ Ovozingiz saqlandi. Bot yangi serverga ko‘chmoqda: ko‘chgach obuna tekshirilib, sanoqqa qo‘shiladi. Qayta bosish shart emas.';
const OTHER = '⏳ Bot yangi serverga ko‘chmoqda. Ovozlar qabul qilinyapti, boshqa bo‘limlar ko‘chish tugagach ishlaydi.';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Shaxsiy tugmalardan faqat ovoz berishga tegishlisi. Eskirgan admin tugmalari (o'chirish, yakunlash) keyin bajarilmaydi. */
const isVoterButton = (data) => /^(v|c|b|bu):/.test(data || '');

class Waiting {
  constructor({ file, api, reply, log, live, liveOpts, panel }) {
    Object.assign(this, { file, api, reply, log, panel, told: new Map(), jobs: new Set() });
    this.db = openDb(file);
    this.db.exec('PRAGMA synchronous = FULL');
    this.db.exec('CREATE TABLE IF NOT EXISTS u(id INTEGER PRIMARY KEY, json TEXT NOT NULL)');
    this.db.exec(SKIP);
    if (live) this.live = new Live({ cfg: live, db: this.db, api, edit: reply, log, ...liveOpts });
  }
  get offset() { return (this.db.q('SELECT MAX(id) AS m FROM u').get().m ?? -1) + 1; }
  get count() { return this.db.q('SELECT COUNT(*) AS n FROM u').get().n; }

  start() {
    this.running = true;
    this.abort = new AbortController();
    this.loop = this.poll();
    this.live?.start();
  }
  async stop() {
    this.running = false;
    this.abort?.abort();
    await this.loop;
    await this.live?.stop();
    await Promise.race([Promise.allSettled([...this.jobs]), sleep(5000)]);
    const { offset } = this;
    this.db.close();
    return offset;
  }

  async poll() {
    this.log(`Ovozlar diskka yig‘ilmoqda (saqlangani: ${this.count})`);
    let shown = Date.now();
    while (this.running) {
      try {
        const list = await this.api('getUpdates', { offset: this.offset, timeout: 25, allowed_updates: UPDATES },
          AbortSignal.any([this.abort.signal, AbortSignal.timeout(40000)]));
        if (!list.length) continue;
        // Avval diskka yoziladi. Telegram ularni faqat keyingi so'rovda o'chiradi
        this.db.exec('BEGIN');
        try {
          for (const u of list) this.db.q('INSERT OR IGNORE INTO u VALUES(?,?)').run(u.update_id, JSON.stringify(u));
          this.db.exec('COMMIT');
        } catch (e) {
          this.db.exec('ROLLBACK');
          throw e;
        }
        for (const u of list) this.live?.ingest(u);
        for (const u of list) this.answer(u);
        if (Date.now() - shown > 60e3) {
          shown = Date.now();
          this.log(`Diskka saqlangan xabarlar: ${this.count}`);
        }
      } catch (e) {
        if (!this.running) break;
        this.log(`Xabarlarni olib bo‘lmadi: ${e.message}`);
        await sleep(3000);
      }
    }
  }

  /** Faqat yangi bosishlarga javob: eski navbatdagilarga ko'chgandan keyin haqiqiy javob boradi. */
  answer(u) {
    const cb = u.callback_query;
    const m = u.message;
    if (this.jobs.size > 200) return;
    if (this.panel?.watches(u)) this.keep(this.panel.enqueue(u));
    if (this.panel?.wants(u)) {
      this.db.q('INSERT OR IGNORE INTO skip VALUES(?)').run(u.update_id); // panel bajardi, ko'chgach takrorlanmaydi
      this.keep(this.panel.enqueue(u));
      return;
    }
    let call;
    const p = this.live?.press(u);
    const now = m && m.chat.type === 'private' && Date.now() / 1000 - m.date < 90;
    if (p && (cb || now)) call = this.answerVote(p, cb);
    else if (this.live && (now || cb?.data === `j:${this.live.main.post}`)) call = this.answerHome(u);
    else if (cb) call = this.reply('answerCallbackQuery', { callback_query_id: cb.id, text: isVoterButton(cb.data) ? VOTE_SHORT : OTHER, show_alert: true });
    else if (m && m.chat.type === 'private' && Date.now() / 1000 - m.date < 90) {
      const key = `${m.chat.id} ${m.text}`;
      if (Date.now() - (this.told.get(key) || 0) < 60e3) return;
      if (this.told.size > 5000) this.told.clear();
      this.told.set(key, Date.now());
      call = this.reply('sendMessage', { chat_id: m.chat.id, text: /^\/start [bv]_/.test(m.text || '') ? VOTE : OTHER });
    }
    if (call) this.keep(call);
  }
  keep(call) {
    const job = call.catch(() => {}).then(() => this.jobs.delete(job));
    this.jobs.add(job);
  }

  /** Bot xabari: menyudagi kabi premium emoji va ikonkalar bilan, o'tmasa oddiy ko'rinishda. */
  async say(chat_id, r, message_id) {
    const plain = { chat_id, message_id, text: r.text, reply_markup: { inline_keyboard: r.rows }, link_preview_options: { is_disabled: true } };
    const method = message_id ? 'editMessageText' : 'sendMessage';
    if (!this.plainOnly) {
      try {
        return await this.reply(method, { ...plain, entities: uiEntities(r.text), reply_markup: uiMarkup(plain.reply_markup, true) });
      } catch (e) {
        if (e.code !== 400 || /not modified/i.test(e.message)) throw e;
        this.log(`Bezakli xabar o‘tmadi: ${e.message}`);
        this.plainOnly = true;
      }
    }
    return this.reply(method, plain);
  }
  /** Tugma shaxsiy yozishmada bosilgan bo'lsa, o'sha xabar natijaga almashadi. */
  async result(cb, uid, r) {
    if (!cb) return this.say(uid, r);
    const inBot = cb.message?.chat?.type === 'private';
    const text = !r.ok && inBot ? '❌ Hali hamma kanalga obuna bo‘lmadingiz. Xabarda qolgan kanallarga obuna bo‘lib, tugmani qayta bosing.' : [...r.text].slice(0, 190).join('');
    await this.reply('answerCallbackQuery', { callback_query_id: cb.id, text: r.ok && inBot ? undefined : text, show_alert: !(r.ok && inBot) }).catch(() => {});
    if (inBot) await this.say(uid, r, cb.message.message_id).catch((e) => { if (!/not modified/i.test(e.message)) return this.say(uid, r); });
  }
  often(key, ms) {
    if (Date.now() - (this.told.get(key) || 0) < ms) return true;
    if (this.told.size > 5000) this.told.clear();
    this.told.set(key, Date.now());
    return false;
  }

  /** Jonli postga ovoz: natija darhol aytiladi. Tekshirib bo'lmasa ham ovoz diskda turadi. */
  async answerVote(p, cb) {
    if (!cb && this.often(`ovoz ${p.uid}`, 2000)) return;
    const r = await this.live.vote(p).catch(() => ({ ok: true, text: cb ? VOTE_SHORT : VOTE, rows: [] }));
    await this.result(cb, p.uid, r);
  }
  /** /start va boshqa xabarlar. Javob berilgani ko'chgandan keyin takrorlanmaydi. */
  async answerHome(u) {
    const uid = (u.message || u.callback_query).from.id;
    if (u.message) this.db.q('INSERT OR IGNORE INTO skip VALUES(?)').run(u.update_id);
    if (u.message && this.often(`bosh ${uid}`, 2000)) return;
    const r = await this.live.home(uid).catch(() => ({ ok: true, text: OTHER, rows: [] }));
    await this.result(u.callback_query, uid, r);
  }
}

/** Yig'ilgan xabarlarni botdan o'tkazadi. Qayerga kelgani bazada turadi: uzilsa, o'sha joydan davom etadi. */
async function replay(bot, file, log, chunk = 30, pace = 1000) {
  if (!fs.existsSync(file)) return;
  const db = openDb(file);
  db.exec(SKIP);
  try {
    let at = Number(bot.q("SELECT v FROM meta WHERE k='replay'").get()?.v ?? -1);
    const left = db.q('SELECT COUNT(*) AS n FROM u WHERE id>?').get(at).n;
    if (!left) return;
    log(`Yig‘ilgan ${left} ta xabar hisoblanmoqda…`);
    let done = 0;
    while (bot.running) {
      const rows = db.q('SELECT id, json FROM u WHERE id>? AND id NOT IN (SELECT id FROM skip) ORDER BY id LIMIT ?').all(at, chunk);
      if (!rows.length) break;
      const next = sleep(pace); // Telegram sekundiga ~30 ta xabarga ruxsat beradi
      await Promise.all(rows.map((r) => JSON.parse(r.json))
        .filter((u) => !u.callback_query || isVoterButton(u.callback_query.data)).map((u) => bot.enqueue(u)));
      if (!bot.running) break; // to'xtatilgan: shu bo'lak keyingi safar qayta o'tadi
      at = rows.at(-1).id;
      bot.q("INSERT OR REPLACE INTO meta VALUES('replay',?)").run(String(at));
      done += rows.length;
      await next;
      if (done % (chunk * 20) === 0) log(`Hisoblandi: ${done}/${left}`);
    }
    if (bot.running) log(`Yig‘ilgan xabarlar hisoblab bo‘lindi: ${done}. Ovozlar: ${bot.q('SELECT COUNT(*) AS n FROM votes').get().n}`);
  } finally {
    db.close();
  }
}

module.exports = { Waiting, replay };
