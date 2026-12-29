'use strict';
// Statistika: botdagi odamlar, botni to'xtatganlar, kanallarga kelgan-ketganlar va ovozlar.
const { RequiredPart } = require('./required');

const DAY = 864e5;
const btn = (text, callback_data) => ({ text, callback_data });
const fmt = (n) => String(n).replace(/\B(?=(\d{3})+$)/g, ' ');
const today = () => Math.floor((Date.now() + 5 * 3600e3) / DAY); // Toshkent kuni

class PeoplePart extends RequiredPart {
  /** Hisob yuritilmagan paytdagilar: captchadan o'tganlar va adminlar bir marta qo'shiladi. */
  initPeople() {
    if (this.q("SELECT 1 FROM meta WHERE k='people_from'").get()) return;
    this.q('INSERT OR IGNORE INTO users SELECT user_id, at, at, NULL FROM verified').run();
    this.q('INSERT OR IGNORE INTO users SELECT user_id, 0, 0, NULL FROM admins').run();
    this.q("INSERT INTO meta VALUES('people_from',?)").run(String(Date.now()));
  }
  seen(uid) {
    const now = Date.now();
    const u = this.q('SELECT * FROM users WHERE user_id=?').get(uid);
    if (!u) this.q('INSERT INTO users VALUES(?,?,?,NULL)').run(uid, now, now);
    else if (u.left_at || now - u.last_at > 3600e3) this.q('UPDATE users SET last_at=?, left_at=NULL WHERE user_id=?').run(now, uid);
  }
  /** Foydalanuvchi botni to'xtatdi (blokladi) yoki qayta yoqdi. */
  onUserStatus(ev) {
    const uid = ev.chat.id;
    if (ev.new_chat_member.status !== 'kicked') return this.seen(uid);
    this.q('INSERT INTO users VALUES(?,0,0,?) ON CONFLICT(user_id) DO UPDATE SET left_at=excluded.left_at').run(uid, Date.now());
  }
  countFlow(chatId, joined) {
    this.q(`INSERT INTO flow VALUES(?,?,?,?) ON CONFLICT(chat_id, day)
      DO UPDATE SET joined=joined+excluded.joined, gone=gone+excluded.gone`).run(chatId, today(), joined ? 1 : 0, joined ? 0 : 1);
  }

  async stats(uid, cb) {
    const now = Date.now();
    const one = (sql, ...a) => this.q(sql).get(...a);
    const from = Number(one("SELECT v FROM meta WHERE k='people_from'").v);
    const u = one(`SELECT COUNT(*) AS total, COALESCE(SUM(left_at IS NULL),0) AS here, COALESCE(SUM(left_at IS NOT NULL),0) AS gone,
      COALESCE(SUM(left_at>?),0) AS goneDay, COALESCE(SUM(first_at>?),0) AS day, COALESCE(SUM(first_at>?),0) AS week, COALESCE(SUM(last_at>? AND left_at IS NULL),0) AS live FROM users`,
    now - DAY, now - DAY, now - 7 * DAY, now - DAY);
    const v = one('SELECT COUNT(*) AS n, COUNT(DISTINCT user_id) AS people, COALESCE(SUM(created_at>?),0) AS day FROM votes', now - DAY);
    const p = one(`SELECT COALESCE(SUM(status IN ('active','closing','closed')),0) AS n, COALESCE(SUM(status='active'),0) AS active, COALESCE(SUM(removed),0) AS removed FROM posts`);
    const c = one("SELECT COALESCE(SUM(status IN ('active','closing','closed')),0) AS n, COALESCE(SUM(status='active'),0) AS active FROM contests");
    const channels = this.q(`SELECT c.chat_id, c.title,
      (SELECT COUNT(*) FROM posts p WHERE p.chat_id=c.chat_id AND p.status IN ('active','closing','closed')) AS posts,
      (SELECT COALESCE(SUM(t.n),0) FROM posts p JOIN tally t ON t.post_id=p.id WHERE p.chat_id=c.chat_id) AS votes,
      (SELECT COALESCE(SUM(joined),0) FROM flow f WHERE f.chat_id=c.chat_id AND f.day>?) AS joined,
      (SELECT COALESCE(SUM(gone),0) FROM flow f WHERE f.chat_id=c.chat_id AND f.day>?) AS gone
      FROM channels c WHERE c.active=1 ORDER BY votes DESC LIMIT 15`).all(today() - 7, today() - 7);
    const sizes = await Promise.all(channels.map((x) => this.api('getChatMemberCount', { chat_id: x.chat_id }).catch(() => null)));
    const text = ['📊 STATISTIKA', '',
      '👥 Botdagi odamlar',
      `✅ Hozir botda: ${fmt(u.here)}`,
      `❌ Chiqib ketgan: ${fmt(u.gone)}${u.goneDay ? ` (bugun ${fmt(u.goneDay)})` : ''}`,
      `📈 Jami kirgan: ${fmt(u.total)}`,
      `➕ Yangi: 24 soatda ${fmt(u.day)} · 7 kunda ${fmt(u.week)}`,
      `🔥 24 soatda faol: ${fmt(u.live)}`, '',
      '❤️ Ovozlar',
      `📥 Jami ovoz: ${fmt(v.n)} · 24 soatda ${fmt(v.day)}`,
      `🙂 Ovoz bergan odam: ${fmt(v.people)}`,
      `⛔️ Obunadan chiqib bekor bo‘lgan: ${fmt(p.removed)}`, '',
      `📝 Postlar: ${fmt(p.n)} (faol ${fmt(p.active)})`,
      `🏆 Konkurslar: ${fmt(c.n)} (faol ${fmt(c.active)})`,
      ...(channels.length ? ['', '📢 Kanallar'] : []),
      ...channels.flatMap((x, i) => [`📌 ${x.title}${typeof sizes[i] === 'number' ? ` — ${fmt(sizes[i])} obunachi` : ''}`,
        `     ${fmt(x.posts)} ta post · ${fmt(x.votes)} ta ovoz`, `     7 kunda: +${fmt(x.joined)} keldi, −${fmt(x.gone)} ketdi`]),
      '', `⏰ Yangilandi: ${this.clock()}`,
      ...(now - from < 30 * DAY ? [`💡 Kirgan-chiqqanlar hisobi ${this.date(from)} dan beri yuritiladi.`] : [])].join('\n');
    return this.screen(uid, cb, text, [[btn('🔄 Yangilash', 'u:'), btn('📝 Postlar', 's:0')], [btn('🏆 Konkurslar', 'g:list'), btn('📢 Kanallar', 'k:list')]]);
  }
}

const PEOPLE_SCHEMA = `
CREATE TABLE IF NOT EXISTS users(user_id INTEGER PRIMARY KEY, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, left_at INTEGER);
CREATE TABLE IF NOT EXISTS flow(chat_id INTEGER NOT NULL, day INTEGER NOT NULL, joined INTEGER NOT NULL, gone INTEGER NOT NULL, PRIMARY KEY(chat_id, day));
`;
module.exports = { PeoplePart, PEOPLE_SCHEMA };
