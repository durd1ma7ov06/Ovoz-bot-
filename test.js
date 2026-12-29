'use strict';
// Ishga tushirish: node --test --test-force-exit test.js   (Telegram o'rniga soxta API ishlatiladi)
const test = require('node:test');
const assert = require('node:assert');
const { VoteBot, ApiError } = require('./bot');
const openDb = require('./db-node');

const CH = -1001234567890;
const ADMIN = 1;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function setup() {
  const calls = [];
  const chat = new Set(); // shaxsiy yozishmada ko'rinib turgan xabarlar
  const deleted = [];
  const members = new Map([[ADMIN, { status: 'creator' }], [99, { status: 'administrator', can_post_messages: true }]]);
  let mid = 100;
  const api = async (method, p = {}) => {
    if (method === 'deleteMessages') {
      if (p.chat_id === CH) {
        if (bot.noDelete) throw new ApiError(400, "Bad Request: message can't be deleted");
        calls.push({ method, ...p });
        return true;
      }
      for (const id of p.message_ids) { chat.delete(id); deleted.push(id); }
      return true;
    }
    if (p.chat_id === CH && /switch_inline/.test(JSON.stringify(p.reply_markup || {}))) throw new ApiError(400, "Bad Request: can't use switch_inline_query button in a channel chat");
    calls.push({ method, ...p });
    if (method === 'copyMessage' && bot.failCopy) throw new ApiError(400, bot.failCopy);
    if (method === 'copyMessage' && p.chat_id === CH && deleted.includes(p.message_id)) throw new ApiError(400, 'message to copy not found');
    if (method === 'getChatMember') {
      if (bot.subs && bot.subs[p.chat_id]) {
        const s = bot.subs[p.chat_id];
        if (s === 'yopiq') throw new ApiError(400, 'Bad Request: member list is inaccessible');
        return { status: p.user_id === 99 ? 'administrator' : s.has(p.user_id) ? 'member' : 'left' };
      }
      const m = members.get(p.user_id);
      if (m === 'error') throw new ApiError(500, 'Internal');
      if (!m) throw new ApiError(400, 'Bad Request: PARTICIPANT_ID_INVALID');
      return m;
    }
    if (method === 'editMessageText' && p.chat_id === CH && bot.photoPost) throw new ApiError(400, 'Bad Request: there is no text in the message to edit');
    if (method === 'deleteMessage' && bot.noDelete) throw new ApiError(400, "Bad Request: message can't be deleted");
    if (method === 'editMessageReplyMarkup' && bot.noEdit) throw new ApiError(400, "Bad Request: message can't be edited");
    if (method === 'getChat') {
      const c = (bot.chats || {})[p.chat_id];
      if (!c) throw new ApiError(400, 'Bad Request: chat not found');
      return c;
    }
    if (method === 'createChatInviteLink') return { invite_link: 'https://t.me/+taklif' };
    if (method === 'getChatMemberCount') return 1234;
    if (method === 'getMe') return { id: 99, supports_inline_queries: !!bot.testInline };
    if (method === 'getUpdates') { await wait(20); return []; }
    if (['copyMessage', 'sendMessage', 'sendPhoto'].includes(method)) {
      if (p.chat_id === ADMIN) chat.add(mid + 1);
      const kept = bot.ownerPremium && (p.chat_id !== CH || bot.fragment);
      return { message_id: ++mid, entities: kept ? p.entities : [], caption_entities: kept ? p.caption_entities : [] };
    }
    return true;
  };
  const bot = new VoteBot({ api, db: openDb(':memory:'), me: { id: 99, username: 'test_bot' }, mainAdmin: ADMIN, renderInterval: 10, auditDelay: 0, publishInterval: 0, viewInterval: 0, shareInterval: 0 });
  bot.start();
  bot.saveChannel({ id: CH, title: 'Kanal', username: 'kanal' });
  let n = 0;
  const msg = (uid, text, extra) => (uid === ADMIN && chat.add(n + 1), bot).enqueue({ message: { message_id: ++n, from: { id: uid }, chat: { id: uid, type: 'private' }, text, ...extra } });
  const click = async (uid, data) => {
    await bot.enqueue({ callback_query: { id: String(++n), from: { id: uid }, data } });
    return calls.filter((c) => c.method === 'answerCallbackQuery').at(-1);
  };
  const publish = async (kind, secure = 0, mode = 0) => {
    await msg(ADMIN, '➕ Yangi post');
    await click(ADMIN, `w:ch:${CH}`);
    await click(ADMIN, `w:kind:${kind}`);
    await msg(ADMIN, 'Eng zo‘r kim?');
    if (kind === 'vote') await msg(ADMIN, 'Ali\nVali');
    await click(ADMIN, `w:sec:${secure}`);
    await click(ADMIN, `w:mode:${mode}`);
    await click(ADMIN, 'w:pub:1');
    const p = bot.q('SELECT * FROM posts ORDER BY id DESC LIMIT 1').get();
    assert.equal(p.status, 'active');
    return { id: p.id, opts: bot.results(p.id).options.map((o) => o.id) };
  };
  return { chat, bot, calls, members, msg, click, publish };
}

test('obunasiz ovoz berib bo‘lmaydi, obunachi bir marta beradi', async () => {
  const { bot, calls, members, click, publish } = setup();
  const { id, opts } = await publish('vote');
  assert.match((await click(5, `v:${id}:${opts[0]}`)).text, /obuna bo/);
  assert.equal(bot.results(id).total, 0);
  members.set(5, { status: 'left' });
  await click(5, `v:${id}:${opts[0]}`);
  assert.equal(bot.results(id).total, 0);
  members.set(5, { status: 'member' });
  assert.match((await click(5, `v:${id}:${opts[0]}`)).text, /qabul qilindi/);
  assert.match((await click(5, `v:${id}:${opts[1]}`)).text, /allaqachon/);
  await Promise.all(Array.from({ length: 20 }, () => click(5, `v:${id}:${opts[0]}`)));
  assert.deepEqual(bot.results(id).options.map((o) => o.n), [1, 0]);
  await wait(50);
  const edit = calls.filter((c) => c.method === 'editMessageReplyMarkup').at(-1);
  assert.match(edit.reply_markup.inline_keyboard[0][0].text, /^Ali — 1$/);
  await bot.stop();
});

test('tekshiruv xato bersa ovoz qabul qilinmaydi', async () => {
  const { bot, members, click, publish } = setup();
  const { id, opts } = await publish('vote');
  members.set(5, 'error');
  assert.match((await click(5, `v:${id}:${opts[0]}`)).text, /tekshirib bo/);
  assert.equal(bot.results(id).total, 0);
  await bot.stop();
});

test('kanaldan chiqsa ovoz bekor bo‘ladi', async () => {
  const { bot, members, click, publish } = setup();
  const { id, opts } = await publish('vote');
  members.set(5, { status: 'member' });
  await click(5, `v:${id}:${opts[0]}`);
  await bot.enqueue({ chat_member: { chat: { id: CH }, from: { id: 5 }, new_chat_member: { status: 'left', user: { id: 5 } } } });
  assert.equal(bot.results(id).total, 0);
  assert.equal(bot.post(id).removed, 1);
  await bot.stop();
});

test('like: qayta bosilsa qaytarib olinadi, 👍 dan 👎 ga o‘tadi', async () => {
  const { bot, members, click, publish } = setup();
  members.set(5, { status: 'member' });
  const { id, opts } = await publish('updown');
  await click(5, `v:${id}:${opts[0]}`);
  await click(5, `v:${id}:${opts[1]}`);
  assert.deepEqual(bot.results(id).options.map((o) => o.n), [0, 1]);
  await click(5, `v:${id}:${opts[1]}`);
  assert.equal(bot.results(id).total, 0);
  await bot.stop();
});

test('kuchli himoya: captchadan o‘tmaguncha ovoz yo‘q', async () => {
  const { bot, members, msg, click, publish } = setup();
  members.set(5, { status: 'member' });
  const { id, opts } = await publish('vote', 1);
  assert.match((await click(5, `v:${id}:${opts[0]}`)).url, /start=v_/);
  assert.equal(bot.results(id).total, 0);
  await msg(5, `/start v_${id}`);
  let c = bot.captchas.get(5);
  await click(5, `c:${c.nonce}:${(c.answer + 1) % 6}`);
  assert.equal(bot.isVerified(5), false);
  c = bot.captchas.get(5);
  await click(5, `c:${c.nonce}:${c.answer}`);
  await click(5, `v:${id}:${opts[0]}`);
  assert.equal(bot.results(id).total, 1);
  await bot.stop();
});

test('yakunlashda obuna qayta tekshiriladi va ovoz yopiladi', async () => {
  const { bot, members, click, publish } = setup();
  const { id, opts } = await publish('vote');
  for (const u of [5, 6, 7]) { members.set(u, { status: 'member' }); await click(u, `v:${id}:${opts[0]}`); }
  members.set(6, { status: 'left' });
  members.set(7, 'error');
  await click(ADMIN, `xx:${id}`);
  await wait(50);
  assert.equal(bot.post(id).status, 'closed');
  assert.equal(bot.results(id).total, 2);
  members.set(8, { status: 'member' });
  assert.match((await click(8, `v:${id}:${opts[0]}`)).text, /yakunlangan/);
  await bot.stop();
});

test('muddat tugaganda o‘zi yopiladi', async () => {
  const { bot, members, click, publish } = setup();
  const { id, opts } = await publish('vote');
  bot.q('UPDATE posts SET ends_at=? WHERE id=?').run(Date.now() - 1, id);
  members.set(5, { status: 'member' });
  assert.match((await click(5, `v:${id}:${opts[0]}`)).text, /yakunlangan/);
  bot.tick();
  await wait(50);
  assert.equal(bot.post(id).status, 'closed');
  await bot.stop();
});

test('begona odam post joylay olmaydi va boshqara olmaydi', async () => {
  const { bot, calls, members, msg, click, publish } = setup();
  const { id } = await publish('vote');
  members.set(5, { status: 'member' });
  await msg(5, '➕ Yangi post');
  assert.match(calls.at(-1).text, /faqat adminlar[^]*ID: 5/);
  assert.match((await click(5, `w:ch:${CH}`)).text, /Ruxsat yo/);
  assert.match((await click(5, 's:0')).text, /Ruxsat yo/);
  assert.match((await click(5, 'a:rmy:1')).text, /Ruxsat yo/);
  assert.equal(bot.wizards.has(5), false);
  await bot.enqueue({ my_chat_member: { chat: { id: -1005, type: 'channel', title: 'Begona' }, from: { id: 5 },
    new_chat_member: { status: 'administrator', can_post_messages: true } } });
  assert.equal(bot.channel(-1005), undefined);
  assert.match((await click(5, `xx:${id}`)).text, /Ruxsat yo/);
  assert.equal(bot.post(id).status, 'active');
  await bot.stop();
});

test('javob matni Telegramning 200 belgi chegarasiga sig‘adi', async () => {
  const { bot, members, click, publish } = setup();
  const { id, opts } = await publish('vote');
  bot.q('UPDATE options SET label=? WHERE id=?').run('A'.repeat(40), opts[0]);
  members.set(5, { status: 'member' });
  await click(5, `v:${id}:${opts[0]}`);
  assert.ok((await click(5, `v:${id}:${opts[1]}`)).text.length <= 200);
  await bot.stop();
});

test('har bir post o‘z kanaliga: tanlash so‘raladi, yangi kanal ulansa o‘sha bilan davom etadi', async () => {
  const { bot, calls, msg, click } = setup();
  await msg(ADMIN, '➕ Yangi post');
  assert.deepEqual(calls.at(-1).reply_markup.inline_keyboard.flat().map((b) => b.callback_data), [`w:ch:${CH}`, 'w:ch:new', 'k:list']);
  await click(ADMIN, 'w:ch:new');
  const CH2 = -1009999999999;
  await bot.enqueue({ my_chat_member: { chat: { id: CH2, type: 'channel', title: 'Ikkinchi' }, from: { id: ADMIN },
    new_chat_member: { status: 'administrator', can_post_messages: true } } });
  assert.deepEqual([bot.wizards.get(ADMIN).step, bot.wizards.get(ADMIN).chatId], ['kind', CH2]);
  await bot.stop();
});

test('statistika botda, kanaldagi postda qo‘shimcha tugma yo‘q', async () => {
  const { bot, calls, members, msg, click, publish } = setup();
  const { id, opts } = await publish('vote');
  members.set(5, { status: 'member' });
  await click(5, `v:${id}:${opts[0]}`);
  assert.equal(bot.keyboard(bot.post(id)).inline_keyboard.length, 2);
  await msg(ADMIN, '📝 Postlar');
  assert.match(calls.at(-1).text, /Postlar: 1\n[^]*Jami ovozlar: 1\n/);
  assert.equal(calls.at(-1).reply_markup.inline_keyboard[0][0].callback_data, `m:${id}`);
  await click(ADMIN, `m:${id}`);
  assert.match(calls.at(-1).text, /1\. Ali\n▓{10} 1 ta · 100%[^]*Jami: 1\nOxirgi 24 soatda: 1/);
  assert.match((await click(5, `m:${id}`)).text, /Ruxsat yo/);
  await bot.stop();
});

test('keraksiz xabarlar o‘chadi, menyu va post manbasi saqlanadi', async () => {
  const { bot, chat, calls, msg, click, publish } = setup();
  await msg(ADMIN, '/start');
  assert.equal(chat.size, 1); // faqat menyuli xabar
  const menu = bot.anchors.get(ADMIN);
  await msg(ADMIN, '📝 Postlar');
  assert.equal(chat.size, 2); // menyu + javob
  assert.equal(bot.anchors.get(ADMIN), menu);
  await msg(ADMIN, '📢 Kanal qo‘shish'); // eski tugma: yangi menyuli xabar eskisini almashtiradi
  assert.equal(chat.size, 1);
  assert.notEqual(bot.anchors.get(ADMIN), menu);
  await msg(ADMIN, '➕ Yangi post');
  await click(ADMIN, `w:ch:${CH}`);
  await click(ADMIN, 'w:kind:vote');
  assert.equal(chat.size, 2); // menyu + joriy savol
  await msg(ADMIN, 'Matn');
  assert.equal(chat.size, 3); // + post manbasi
  await msg(ADMIN, 'Bitta'); // xato: foydalanuvchi yozgani tuzatish uchun qoladi
  assert.equal(chat.size, 4);
  await msg(ADMIN, 'Ali\nVali');
  assert.equal(chat.size, 3);
  await click(ADMIN, 'w:sec:0'); await click(ADMIN, 'w:mode:0');
  assert.equal(chat.size, 4); // menyu, manba, namuna, tasdiqlash
  await click(ADMIN, 'w:pub:1');
  assert.match(calls.at(-1).text, /Joylandi/);
  assert.equal(chat.size, 1);
  const { id } = await publish('vote');
  await click(ADMIN, `xx:${id}`);
  await wait(50);
  const kept = chat.size;
  await msg(ADMIN, '/start');
  assert.equal(chat.size, kept - 1); // yakuniy natija qoladi, "Yopildi" xabari o'chadi
  await bot.stop();
});

test('tahrirlash kanalda ham o‘zgaradi, ovozlar saqlanadi', async () => {
  const { bot, calls, members, msg, click, publish } = setup();
  const { id, opts } = await publish('vote');
  const inCh = (m) => calls.findLast((c) => c.method === m && c.chat_id === CH);
  await click(ADMIN, `eo:${id}`);
  await msg(ADMIN, 'Bir\nIkki\nUch');
  assert.deepEqual(bot.results(id).options.map((o) => o.label), ['Bir', 'Ikki', 'Uch']);
  members.set(5, { status: 'member' });
  await click(5, `v:${id}:${opts[0]}`); // eski tugma endi ishlamaydi
  assert.equal(bot.results(id).total, 0);
  await click(5, `v:${id}:${bot.results(id).options[0].id}`);
  await click(ADMIN, `eo:${id}`);
  assert.match(calls.at(-1).text, /1 ta ovoz bor/);
  await click(ADMIN, `et:${id}`);
  await msg(ADMIN, 'Yangi matn', { entities: [{ type: 'bold', offset: 0, length: 5 }] });
  assert.equal(inCh('editMessageText').text, 'Yangi matn');
  assert.equal(inCh('editMessageText').entities.length, 1);
  assert.equal(inCh('editMessageText').reply_markup.inline_keyboard.length, 3);
  assert.equal(bot.post(id).title, 'Yangi matn');
  assert.equal(bot.results(id).total, 1);
  bot.photoPost = true;
  await click(ADMIN, `et:${id}`);
  await msg(ADMIN, 'Izoh');
  assert.equal(inCh('editMessageCaption').caption, 'Izoh');
  await click(ADMIN, `et:${id}`);
  await msg(ADMIN, undefined, { photo: [{ file_id: 'a' }, { file_id: 'b' }], caption: 'Rasm' });
  assert.equal(inCh('editMessageMedia').media.media, 'b');
  await bot.stop();
});

test('o‘chirish: kanaldan ham o‘chadi; Telegram rad etsa post saqlanadi; begona o‘chira olmaydi', async () => {
  const { bot, calls, msg, click, publish } = setup();
  const { id } = await publish('vote');
  assert.match((await click(5, `dd:${id}`)).text, /Ruxsat yo/);
  bot.noDelete = true;
  await click(ADMIN, `dd:${id}`);
  assert.equal(bot.post(id).status, 'active');
  assert.match(calls.at(-1).text, /bo‘lmadi/);
  bot.noDelete = false;
  await click(ADMIN, `dd:${id}`);
  assert.equal(calls.findLast((c) => c.method === 'deleteMessage').chat_id, CH);
  assert.equal(bot.post(id).status, 'deleted');
  await msg(ADMIN, '📝 Postlar');
  assert.match(calls.at(-1).text, /Hali post yo/);
  await bot.stop();
});

test('statistika sahifalanadi', async () => {
  const { bot, calls, click, publish } = setup();
  for (let i = 0; i < 12; i++) await publish('like');
  await click(ADMIN, 's:1');
  const kb = calls.at(-1).reply_markup.inline_keyboard;
  assert.equal(kb.length, 4); // 2 ta post + navigatsiya + kanalni o'chirish
  assert.match(calls.at(-1).text, /\(2\/2\)/);
  await click(ADMIN, 's:all'); // eski tugma ham buzilmaydi
  assert.equal(calls.at(-1).reply_markup.inline_keyboard.length, 12);
  await bot.stop();
});

test('adminlar: qo‘shish, to‘liq huquq, chiqarish; asosiy admin himoyalangan', async () => {
  const { bot, calls, msg, click, publish } = setup();
  const { id } = await publish('vote');
  await click(ADMIN, 'a:add');
  await msg(ADMIN, 'abc');
  assert.match(calls.at(-1).text, /faqat raqam/);
  await msg(ADMIN, '55555');
  assert.equal(bot.isAdmin(55555), true);
  assert.ok(calls.some((c) => c.chat_id === 55555 && /admin qilindingiz/.test(c.text)));
  await msg(55555, '📝 Postlar'); // boshqa admin postini ko'radi va boshqaradi
  assert.match(calls.at(-1).text, /Postlar: 1/);
  await click(55555, `et:${id}`);
  await msg(55555, 'Admin tahriri');
  assert.equal(bot.post(id).title, 'Admin tahriri');
  await click(55555, 'a:add');
  await msg(55555, undefined, { forward_origin: { type: 'user', sender_user: { id: 66666, first_name: 'Ali' } } });
  assert.equal(bot.isAdmin(66666), true);
  for (const a of ['rm', 'rmy']) assert.match((await click(55555, `a:${a}:${ADMIN}`)).text, /Asosiy adminni/);
  assert.equal(bot.isAdmin(ADMIN), true);
  await click(ADMIN, 'a:rm:55555');
  assert.equal(bot.isAdmin(55555), true); // tasdiqlanmaguncha qoladi
  await click(ADMIN, 'a:rmy:55555');
  assert.match((await click(55555, `dd:${id}`)).text, /Ruxsat yo/);
  assert.equal(bot.post(id).status, 'active');
  await bot.stop();
});

test('asosiy admin ID to‘g‘ri', () => {
  const bot = new VoteBot({ api: async () => true, db: openDb(':memory:'), me: {} });
  assert.equal(bot.isAdmin(906787629), true);
  assert.equal(bot.isAdmin(906787628), false);
});

test('kanalni botdan o‘chirish: postlari ishlayveradi, qayta ulash mumkin', async () => {
  const { bot, calls, members, msg, click, publish } = setup();
  const { id, opts } = await publish('vote');
  assert.match((await click(5, `k:rmy:${CH}`)).text, /Ruxsat yo/);
  await msg(ADMIN, '➕ Yangi post');
  await click(ADMIN, 'k:list');
  await click(ADMIN, `k:rm:${CH}`);
  assert.equal(bot.channel(CH).active, 1);
  await click(ADMIN, `k:rmy:${CH}`);
  assert.equal(bot.channel(CH).active, 0);
  assert.match(calls.at(-1).text, /kanalni tanlang/); // kanal qolmadi -> ulash so'raladi
  await msg(ADMIN, '📝 Postlar');
  assert.match(calls.at(-1).text, /Hali post yo/);
  members.set(5, { status: 'member' });
  await click(5, `v:${id}:${opts[0]}`);
  assert.equal(bot.results(id).total, 1);
  const status = (from) => bot.enqueue({ my_chat_member: { chat: { id: CH, type: 'channel', title: 'Kanal' }, from: { id: from },
    new_chat_member: { status: 'administrator', can_post_messages: true } } });
  await status(5);
  assert.equal(bot.channel(CH).active, 0); // begona odam qayta ulay olmaydi
  await status(ADMIN);
  assert.equal(bot.channel(CH).active, 1);
  await msg(ADMIN, '📝 Postlar');
  assert.match(calls.at(-1).text, /Jami ovozlar: 1/); // qayta ulansa statistika qaytadi
  await bot.stop();
});

const contestFlow = async (s, single, names) => {
  await s.msg(ADMIN, '🏆 Konkurs');
  await s.click(ADMIN, 'g:new');
  await s.click(ADMIN, `g:ch:${CH}`);
  await s.msg(ADMIN, 'Eng yaxshi rasm');
  await s.msg(ADMIN, '2');
  await s.click(ADMIN, `g:one:${single}`);
  await s.click(ADMIN, 'g:sec:0'); await s.click(ADMIN, 'g:mode:0');
  for (const n of names) await s.msg(ADMIN, undefined, { photo: [{ file_id: 'f' }], caption: n, media_group_id: 'albom' });
  await s.click(ADMIN, 'g:pub');
  for (let i = 0; i < names.length + 2; i++) { s.bot.tick(); await wait(5); }
  const cid = s.bot.q('SELECT MAX(id) AS id FROM contests').get().id;
  const items = s.bot.ranking(cid).sort((a, b) => a.id - b.id);
  assert.deepEqual(items.map((p) => p.status), names.map(() => 'active'));
  return { cid, items, like: (uid, i) => s.click(uid, `v:${items[i].id}:${s.bot.results(items[i].id).options[0].id}`) };
};

test('konkurs: alohida postlar, jonli reyting, yakunda g‘oliblar', async () => {
  const s = setup();
  const { bot, calls, members, msg, click, chat } = s;
  const { cid, items, like } = await contestFlow(s, 0, ['Ali\nToshkent', undefined, 'G‘ani', 'Olim']);
  assert.deepEqual(items.map((p) => p.title), ['Ali', '2-ishtirokchi', 'G‘ani', 'Olim']);
  assert.equal(calls.filter((c) => c.method === 'copyMessage' && c.chat_id === CH).length, 4);
  assert.ok(chat.size <= 2); // ishtirokchi xabarlari joylangach tozalandi
  for (const u of [5, 6, 7, 8]) members.set(u, { status: 'member' });
  for (const u of [5, 6, 7]) await like(u, 2);
  for (const u of [5, 6]) await like(u, 0);
  for (const u of [8]) await like(u, 1);
  bot.tick();
  await wait(20);
  const live = calls.findLast((c) => c.method === 'editMessageText' && c.chat_id === ADMIN); // tugma bosilmasdan yangilandi
  assert.match(live.text, /🥇 G‘ani — 3 ❤️\n🥈 Ali — 2 ❤️\n— — —\n🥉 2-ishtirokchi — 1/);
  await msg(ADMIN, '📝 Postlar');
  assert.match(calls.at(-1).text, /Hali post yo/); // konkurs postlari oddiy ro'yxatga aralashmaydi
  assert.equal(bot.q('SELECT COUNT(*) AS n FROM views').get().n, 0);
  assert.match((await click(ADMIN, `xx:${items[0].id}`)).text, /butunicha/);
  members.set(7, { status: 'left' });
  members.set(6, { status: 'left' });
  await click(ADMIN, `g:x:${cid}`);
  assert.equal(bot.contest(cid).status, 'active');
  await click(ADMIN, `g:xx:${cid}`);
  await wait(80);
  assert.equal(bot.contest(cid).status, 'closed');
  const finals = calls.filter((c) => c.method === 'sendMessage' && /G‘OLIBLAR/.test(c.text));
  assert.equal(finals.length, 1);
  assert.match(finals[0].text, /🥇 Ali — 1 ❤️\nhttps:[^]*🥇 2-ishtirokchi — 1[^]*🥇 G‘ani — 1[^]*Teng ovoz[^]*Qolganlar:\n4\. Olim — 0/);
  const button = (i) => bot.keyboard(bot.post(items[i].id)).inline_keyboard[0][0].text;
  assert.equal(button(0), '🏆 1-o‘rin · ❤️ 1');
  assert.equal(button(3), '❤️ 0');
  assert.match((await like(8, 3)).text, /yakunlangan/);
  await bot.stop();
});

test('konkurs: «faqat bittasiga» rejimida ikkinchi like o‘tmaydi', async () => {
  const s = setup();
  s.members.set(5, { status: 'member' });
  const { items, like } = await contestFlow(s, 1, ['Ali', 'Vali']);
  await like(5, 0);
  assert.match((await like(5, 1)).text, /«Ali» ga like bergansiz/);
  assert.equal(s.bot.results(items[1].id).total, 0);
  await like(5, 0); // qaytarib oldi
  await like(5, 1);
  assert.equal(s.bot.results(items[1].id).total, 1);
  await s.bot.stop();
});

test('konkurs: joylanguncha manba xabarlar saqlanadi, bekor qilish va begonalar', async () => {
  const s = setup();
  const { bot, msg, click, chat } = s;
  await click(ADMIN, 'g:new'); await click(ADMIN, `g:ch:${CH}`); await msg(ADMIN, 'Test');
  await click(ADMIN, 'g:win:3'); await click(ADMIN, 'g:one:0'); await click(ADMIN, 'g:sec:0'); await click(ADMIN, 'g:mode:0');
  await msg(ADMIN, 'Bir'); await msg(ADMIN, 'Ikki');
  assert.equal(chat.size, 3); // 2 ta manba + joriy ekran
  await click(ADMIN, 'g:undo');
  assert.deepEqual(bot.drafts(1, ADMIN).map((p) => p.title), ['Bir']);
  assert.match((await click(5, 'g:xx:1')).text, /Ruxsat yo/);
  await click(ADMIN, 'g:cancel');
  assert.equal(bot.contest(1), undefined);
  assert.equal(chat.size, 1);
  await bot.stop();
});

const PREMIUM = { entities: [{ type: 'custom_emoji', offset: 0, length: 2, custom_emoji_id: '1' }] };
const toChannel = (bot, message_id, text, extra) => bot.enqueue({ channel_post: { message_id, chat: { id: CH, type: 'channel' }, text, ...extra } });

test('premium emoji: admin o‘zi yuboradi, bot tugma qo‘shadi', async () => {
  const s = setup();
  const { bot, calls, members, msg, click, chat } = s;
  await msg(ADMIN, '➕ Yangi post'); await click(ADMIN, `w:ch:${CH}`); await click(ADMIN, 'w:kind:like');
  await msg(ADMIN, '🔥 Salom  dunyo', PREMIUM);
  await click(ADMIN, 'w:sec:0'); await click(ADMIN, 'w:mode:0');
  const p = bot.q('SELECT * FROM posts').get();
  assert.deepEqual(calls.at(-1).reply_markup.inline_keyboard.flat().map((b) => b.callback_data), [`p:plain:${p.id}`, `p:no:${p.id}`]);
  assert.match(bot.howTo(CH), /huquqi yo‘q/); // soxta botda can_edit_messages yo'q
  members.set(99, { status: 'administrator', can_post_messages: true, can_edit_messages: true });
  await bot.checkEditRight(CH);
  assert.doesNotMatch(bot.howTo(CH), /huquq/);
  assert.equal(calls.filter((c) => c.method === 'copyMessage' && c.chat_id === CH).length, 0);
  assert.ok(chat.has(bot.premium(p.id).source_msg)); // forward qilish uchun saqlanadi
  await toChannel(bot, 500, 'Boshqa post');
  assert.doesNotMatch(calls.at(-1).text || '', /mos kelmadi/);
  await toChannel(bot, 500, 'Boshqa premium', PREMIUM);
  assert.match(calls.at(-1).text, /mos kelmadi/);
  await toChannel(bot, 501, '🔥 Salom dunyo', { forward_origin: { type: 'user' } });
  assert.equal(bot.post(p.id).status, 'waiting');
  bot.noEdit = true;
  await toChannel(bot, 502, '🔥 Salom dunyo');
  assert.match(calls.at(-1).text, /Xabarlarni tahrirlash/);
  bot.noEdit = false;
  await click(ADMIN, `p:try:${p.id}`);
  assert.deepEqual([bot.post(p.id).status, bot.post(p.id).message_id], ['active', 502]);
  assert.equal(calls.findLast((c) => c.method === 'editMessageReplyMarkup').message_id, 502);
  members.set(5, { status: 'member' });
  await click(5, `v:${p.id}:${bot.results(p.id).options[0].id}`);
  assert.equal(bot.results(p.id).total, 1);
  await click(ADMIN, `et:${p.id}`);
  await msg(ADMIN, '🔥 yangi', PREMIUM);
  assert.match(calls.at(-1).text, /kanalning o‘zida/);
  await bot.stop();
});

test('premium emoji konkursda: aralash ishtirokchilar', async () => {
  const s = setup();
  const { bot, calls, msg, click } = s;
  await click(ADMIN, 'g:new'); await click(ADMIN, `g:ch:${CH}`); await msg(ADMIN, 'Test');
  await click(ADMIN, 'g:win:1'); await click(ADMIN, 'g:one:0'); await click(ADMIN, 'g:sec:0'); await click(ADMIN, 'g:mode:0');
  await msg(ADMIN, 'Oddiy'); await msg(ADMIN, '🔥 Ali', PREMIUM); await msg(ADMIN, '🔥 Vali', PREMIUM);
  await click(ADMIN, 'g:pubp');
  for (let i = 0; i < 4; i++) { bot.tick(); await wait(5); }
  assert.deepEqual(bot.ranking(1).map((r) => r.title), ['Oddiy']);
  await click(ADMIN, 'g:xx:1');
  assert.equal(bot.contest(1).status, 'active'); // kutilayotganlar bor
  await toChannel(bot, 601, '🔥 Vali');
  assert.deepEqual(bot.ranking(1).map((r) => r.title).sort(), ['Oddiy', '🔥 Vali']);
  await click(ADMIN, 'g:plain:1');
  for (let i = 0; i < 3; i++) { bot.tick(); await wait(5); }
  assert.equal(bot.ranking(1).length, 3);
  await bot.stop();
});

test('konkursni o‘chirish: kanal bilan, faqat botdan, huquq yetmasa saqlanadi', async () => {
  const s = setup();
  const { bot, calls, members, click } = s;
  members.set(5, { status: 'member' });
  const one = await contestFlow(s, 0, ['Ali', 'Vali']);
  assert.match((await click(5, `g:dc:${one.cid}`)).text, /Ruxsat yo/);
  await click(ADMIN, `g:d:${one.cid}`);
  assert.equal(bot.contest(one.cid).status, 'active'); // faqat so'radi
  bot.noDelete = true;
  await click(ADMIN, `g:dc:${one.cid}`);
  assert.match(calls.at(-1).text, /saqlanib qoldi/);
  assert.equal(bot.ranking(one.cid).length, 2);
  bot.noDelete = false;
  await click(ADMIN, `g:dc:${one.cid}`);
  const del = calls.findLast((c) => c.method === 'deleteMessages' && c.chat_id === CH);
  assert.deepEqual(del.message_ids, one.items.map((p) => p.message_id));
  assert.equal(bot.contest(one.cid).status, 'deleted');
  assert.ok(!JSON.stringify(calls.at(-1)).includes(`g:v:${one.cid}"`)); // ro'yxatda yo'q
  const two = await contestFlow(s, 0, ['Olim']);
  const n = calls.filter((c) => c.method === 'deleteMessages').length;
  await click(ADMIN, `g:db:${two.cid}`);
  assert.equal(calls.filter((c) => c.method === 'deleteMessages').length, n);
  assert.match((await two.like(5, 0)).text, /yakunlangan/);
  await bot.stop();
});

test('avval ulashilgan nusxalar yangilanadi, postda Ulashish tugmasi yo‘q', async () => {
  const { bot, calls, members, publish } = setup();
  const { id, opts } = await publish('vote');
  bot.q("INSERT OR REPLACE INTO meta VALUES('inline','1')").run();
  assert.equal(bot.keyboard(bot.post(id)).inline_keyboard.length, 2);
  members.set(5, { status: 'member' });
  await bot.enqueue({ callback_query: { id: 'z', from: { id: 5 }, inline_message_id: 'NUSXA', data: `v:${id}:${opts[0]}` } });
  await wait(20); bot.tick(); await wait(20);
  assert.match(calls.findLast((c) => c.inline_message_id === 'NUSXA').reply_markup.inline_keyboard[0][0].text, /^Ali — 1$/);
  await bot.stop();
});

test('uzun variantlar: matnda raqamli ro‘yxat, tugmada qisqa nom', async () => {
  const { bot, calls, members, msg, click } = setup();
  const A = 'Tarix va huquqshunoslik fakulteti talabalar kengashi jamoasi';
  const B = 'Filologiya';
  const make = async (content, extra) => {
    await msg(ADMIN, '➕ Yangi post'); await click(ADMIN, `w:ch:${CH}`); await click(ADMIN, 'w:kind:vote');
    await msg(ADMIN, content, extra);
    await msg(ADMIN, `${A}\n${B}`);
    await click(ADMIN, 'w:sec:0'); await click(ADMIN, 'w:mode:0');
    const preview = calls.findLast((c) => c.chat_id === ADMIN && c.reply_markup?.inline_keyboard?.[0][0].callback_data.startsWith('v:'));
    await click(ADMIN, 'w:pub:1');
    return { p: bot.q('SELECT * FROM posts ORDER BY id DESC LIMIT 1').get(), preview };
  };
  const { p, preview } = await make('Kim g‘olib?', { entities: [{ type: 'bold', offset: 0, length: 3 }] });
  const sent = calls.findLast((c) => c.chat_id === CH && c.method === 'sendMessage');
  assert.equal(sent.text, `Kim g‘olib?\n\n1️⃣ ${A}\n\n2️⃣ ${B}`);
  assert.equal(sent.entities.length, 1);
  assert.equal(preview.text, sent.text); // namuna kanaldagi bilan bir xil
  assert.deepEqual(sent.reply_markup.inline_keyboard.map((r) => r[0].text), ['1️⃣ Tarix va huquqshunoslik… — 0', '2️⃣ Filologiya — 0']);
  members.set(5, { status: 'member' });
  const long = 'Juda uzun nom '.repeat(30).trim();
  await click(ADMIN, `eo:${p.id}`);
  await msg(ADMIN, `${long}\nQisqa`);
  assert.ok(calls.findLast((c) => c.method === 'editMessageText' && c.chat_id === CH).text.includes(`1️⃣ ${long}`));
  assert.ok((await click(5, `v:${p.id}:${bot.results(p.id).options[0].id}`)).text.length <= 200);
  assert.ok((await click(5, `v:${p.id}:${bot.results(p.id).options[1].id}`)).text.length <= 200);
  await click(ADMIN, `et:${p.id}`); await msg(ADMIN, 'Yangi savol');
  assert.match(calls.findLast((c) => c.method === 'editMessageText' && c.chat_id === CH).text, /^Yangi savol\n\n1️⃣ Juda/);
  await make(undefined, { photo: [{ file_id: 'r' }], caption: 'Rasm' });
  assert.match(calls.findLast((c) => c.method === 'copyMessage' && c.chat_id === CH).caption, /^Rasm\n\n1️⃣ Tarix/);
  const full = await make(undefined, { photo: [{ file_id: 'r' }], caption: 'x'.repeat(1000) }); // izohga sig'maydi
  assert.equal(calls.findLast((c) => c.method === 'copyMessage' && c.chat_id === CH).caption, undefined);
  assert.match(bot.keyboard(full.p).inline_keyboard[0][0].text, /^Tarix va huquqshunoslik.*… — 0$/);
  await bot.stop();
});

test('joylanmay qolgan ishtirokchi qayta joylanadi, asl xabar yo‘q bo‘lsa nusxadan', async () => {
  const { bot, calls, msg, click } = setup();
  await click(ADMIN, 'g:new'); await click(ADMIN, `g:ch:${CH}`); await msg(ADMIN, 'Test');
  await click(ADMIN, 'g:win:1'); await click(ADMIN, 'g:one:0'); await click(ADMIN, 'g:sec:0'); await click(ADMIN, 'g:mode:0');
  await msg(ADMIN, undefined, { photo: [{ file_id: 'rasm' }], caption: 'Ali' });
  bot.failCopy = 'Bad Request: xato';
  await click(ADMIN, 'g:pub');
  await wait(20);
  const retry = calls.findLast((c) => /joylanmadi/.test(c.text)).reply_markup.inline_keyboard[0][0].callback_data;
  assert.match(retry, /^g:retry:/);
  bot.failCopy = 'Bad Request: message to copy not found';
  await click(ADMIN, retry);
  await wait(20);
  assert.equal(calls.findLast((c) => c.method === 'sendPhoto').photo, 'rasm');
  assert.equal(bot.ranking(1)[0].status, 'active');
  await click(ADMIN, retry); // takror bosilsa ikkinchi marta joylanmaydi
  await wait(20);
  assert.equal(calls.filter((c) => c.method === 'sendPhoto').length, 1);
  await bot.stop();
});

test('telefonda son doim ko‘rinadi', async () => {
  const { bot } = setup();
  const p = { id: 0 };
  const show = (label, n) => bot.optionText(p, { label, n }, 0, '');
  assert.equal(show('Psixologiya va san\'at fakulteti', 0), 'Psixologiya va san\'at fakulteti — 0');
  assert.equal(show('Tabiiy va qişloq xöjaligi fanlari fakulteti', 0), 'Tabiiy va qişloq xöjaligi… — 0');
  assert.equal(show('Intellektual ilmlar va texnologiyalar fakulteti', 125), 'Intellektual ilmlar va texnolog… — 125');
  for (const n of [0, 99, 1234, 99999]) assert.ok([...show('A'.repeat(200), n)].length <= 38);
  await bot.stop();
});

test('forward’da qoladigan tugma: ovoz bot ichida, qoidalar bir xil', async () => {
  const { bot, calls, members, msg, click, publish } = setup();
  const last = () => calls.findLast((c) => c.method === 'sendMessage');
  const { id, opts } = await publish('like', 0, 1);
  const kb = () => bot.keyboard(bot.post(id)).inline_keyboard.flat();
  assert.ok(kb().every((b) => b.url && !b.callback_data)); // bitta callback bo'lsa ham forward hammasini tashlab yuboradi
  const go = `/start ${kb()[0].url.split('start=')[1]}`;
  await msg(5, go);
  assert.match(last().text, /obuna bo/);
  assert.equal(last().reply_markup.inline_keyboard[1][0].callback_data, `b:${id}:${opts[0]}`);
  members.set(5, { status: 'member' });
  await click(5, `b:${id}:${opts[0]}`);
  assert.equal(bot.results(id).total, 1);
  await msg(5, go); // qayta START: like yo'qolmaydi
  assert.equal(bot.results(id).total, 1);
  assert.match(last().text, /allaqachon/);
  await click(5, `bu:${id}:${opts[0]}`);
  assert.equal(bot.results(id).total, 0);
  await click(ADMIN, `l:${id}`);
  assert.ok(kb().every((b) => b.callback_data));
  const v = await publish('vote', 1, 1); // kuchli himoya: captchadan so'ng ovoz o'zi tushadi
  await msg(5, `/start b_${v.id}_${v.opts[1]}`);
  assert.equal(bot.results(v.id).total, 0);
  const c = bot.captchas.get(5);
  await click(5, `c:${c.nonce}:${c.answer}`);
  assert.deepEqual(bot.results(v.id).options.map((o) => o.n), [0, 1]);
  await msg(5, `/start b_${v.id}_${v.opts[0]}`);
  assert.match(last().text, /allaqachon ovoz bergansiz: Vali/);
  assert.deepEqual(bot.results(v.id).options.map((o) => o.n), [0, 1]);
  await bot.stop();
});

test('konkursda forward rejimi hamma ishtirokchiga o‘tadi', async () => {
  const s = setup();
  const { cid, items } = await contestFlow(s, 0, ['Ali', 'Vali']);
  await s.click(ADMIN, `g:l:${cid}`);
  for (const p of items) assert.ok(s.bot.keyboard(s.bot.post(p.id)).inline_keyboard[0][0].url);
  await s.bot.stop();
});

const { premiumEntities, EMOJI_IDS, ALL_IDS } = require('./emoji');
test('emoji ro‘yxati: to‘g‘ri joyda, to‘g‘ri ID', () => {
  assert.ok([...EMOJI_IDS.values()].every((id) => /^\d{19}$/.test(id)));
  assert.equal(new Set(EMOJI_IDS.values()).size, EMOJI_IDS.size);
  const text = 'Salom 🔥 ❤ ❤️ 👨‍👦‍👦 👍🏽 🏃‍♀️ 🎥 1️⃣';
  const got = premiumEntities(text).map((e) => [text.slice(e.offset, e.offset + e.length), e.custom_emoji_id]);
  assert.deepEqual(got, [['🔥', '4958564705581925939'], ['❤', '4956417745919935053'], ['❤️', '4956417745919935053'],
    ['👨‍👦‍👦', '4958646292780680055'], ['👍🏽', '4956541415208256289'], ['🎥', '5323293753560017721']]);
  const own = [{ type: 'custom_emoji', offset: 0, length: 2, custom_emoji_id: '7' }];
  assert.deepEqual(premiumEntities('🔥', [], own), own); // admin o'zi qo'ygani o'zgarmaydi
  assert.deepEqual(premiumEntities('🔥', [{ type: 'code', offset: 0, length: 2 }]), []);
});

test('ro‘yxatda yo‘q emoji o‘xshashiga almashadi', () => {
  const { ALL_IDS, textKey } = require('./emoji');
  assert.ok([...ALL_IDS.values()].every(Boolean));
  const banned = /^(532[13]|533|534|544)/; // foydalanuvchi olib tashlagan ro'yxat
  assert.ok([...ALL_IDS.values()].every((x) => x === '5323293753560017721' || (/^\d{19}$/.test(x) && !banned.test(x))));
  const id = (t) => premiumEntities(t).map((e) => e.custom_emoji_id)[0];
  assert.equal(id('🎉'), EMOJI_IDS.get('⚜'));
  assert.equal(id('👏🏻'), EMOJI_IDS.get('✅'));
  assert.equal(id('👩‍💼'), EMOJI_IDS.get('👨‍💼'));
  assert.equal(id('🇺🇿 1️⃣'), undefined); // bayroq va raqamlar o'zgarmaydi
  assert.equal(textKey('🎉 Salom  dunyo'), textKey('💫 Salom dunyo'));
});
const newPost = async ({ msg, click }, text) => {
  await msg(ADMIN, '➕ Yangi post'); await click(ADMIN, `w:ch:${CH}`); await click(ADMIN, 'w:kind:like');
  await msg(ADMIN, text); await click(ADMIN, 'w:sec:0'); await click(ADMIN, 'w:mode:0');
};
const inChannel = (calls) => calls.filter((c) => c.chat_id === CH && ['sendMessage', 'copyMessage', 'sendPhoto'].includes(c.method));
test('emojili post: premium namuna, forward qilinsa tugma qo‘shiladi, tugma bosilsa bot o‘zi joylaydi', async () => {
  for (const way of ['forward', 'bot']) {
    const s = setup(); const { bot, calls, click, chat } = s;
    bot.ownerPremium = true;
    await newPost(s, 'Zo‘r post 🔥');
    const [sample, ask] = calls.filter((c) => c.method === 'sendMessage').slice(-2);
    assert.equal(sample.entities[0].custom_emoji_id, '4958564705581925939');
    assert.match(sample.reply_markup.inline_keyboard[0][0].text, /❤️/);
    assert.match(ask.text, /joylaymizmi/);
    assert.equal(inChannel(calls).length, 0); // ruxsatsiz joylanmaydi
    assert.ok(chat.has(bot.premium(1).source_msg));
    if (way === 'forward') {
      await bot.enqueue({ channel_post: { message_id: 700, chat: { id: CH, type: 'channel' }, text: 'Zo‘r post 🔥', entities: sample.entities } });
      assert.equal(bot.post(1).message_id, 700);
      assert.equal(inChannel(calls).length, 0);
      assert.equal(calls.findLast((c) => c.method === 'editMessageReplyMarkup').message_id, 700);
      assert.doesNotMatch(calls.at(-1).text, /Premium yo‘q/);
    } else {
      await click(ADMIN, 'p:plain:1');
      assert.equal(inChannel(calls).length, 1);
    }
    assert.equal(bot.post(1).status, 'active');
    await bot.stop();
  }
});
test('egasida Premium bo‘lmasa: oddiy namuna va bot joylaydi', async () => {
  const s = setup(); const { bot, calls, click } = s;
  await newPost(s, 'Post ✅');
  assert.deepEqual(calls.at(-1).reply_markup.inline_keyboard.flat().map((b) => b.callback_data), ['w:pub:1', 'w:pub:0']);
  await click(ADMIN, 'w:pub:1');
  assert.equal(bot.post(1).status, 'active');
  await bot.stop();
});
test('Fragment username olinsa, birinchi postdan keyin namuna ham premium bo‘ladi', async () => {
  const s = setup(); const { bot, calls, click } = s;
  bot.ownerPremium = bot.fragment = true;
  await newPost(s, 'Post ✅'); await click(ADMIN, 'p:plain:1');
  assert.equal(bot.channelPremium(), true);
  await newPost(s, 'Post ✅ 2');
  assert.ok(calls.findLast((c) => c.method === 'sendMessage' && c.text === 'Post ✅ 2').entities[0].custom_emoji_id);
  await bot.stop();
});
test('konkursda emojili ishtirokchini ham bot o‘zi joylaydi', async () => {
  const s = setup(); s.bot.ownerPremium = true;
  const { items } = await contestFlow(s, 0, ['Ali 🔥', 'Vali']);
  const sent = s.calls.find((c) => c.method === 'sendPhoto' && c.chat_id === CH);
  assert.equal(sent.caption_entities[0].custom_emoji_id, '4958564705581925939');
  assert.equal(items.length, 2);
  await s.bot.stop();
});
test('konkursda premium ishtirokchi forward bilan ham joylanadi', async () => {
  const s = setup(); const { bot, chat, click, msg } = s; bot.ownerPremium = true;
  for (const d of ['g:new', `g:ch:${CH}`]) await click(ADMIN, d);
  await msg(ADMIN, 'Rasm');
  for (const d of ['g:win:1', 'g:one:0', 'g:sec:0', 'g:mode:0']) await click(ADMIN, d);
  for (const caption of ['Ali 🔥', 'Vali']) await msg(ADMIN, undefined, { photo: [{ file_id: 'f' }], caption });
  await click(ADMIN, 'g:pubp');
  const [a, b] = bot.q('SELECT p.*, cp.source_msg FROM posts p JOIN contest_posts cp ON cp.post_id=p.id ORDER BY p.id').all();
  assert.equal(a.status, 'waiting');
  assert.ok(chat.has(a.source_msg));
  for (let k = 0; k < 4; k++) { bot.tick(); await wait(5); }
  assert.equal(bot.post(b.id).status, 'active');
  await bot.enqueue({ channel_post: { message_id: 800, chat: { id: CH, type: 'channel' }, caption: 'Ali 🔥', photo: [{ file_id: 'f' }] } });
  assert.equal(bot.post(a.id).message_id, 800);
  await bot.stop();
});

test('majburiy obuna: joylangan postga kanal qo‘shiladi, obunasiz ovoz o‘tmaydi', async () => {
  const { bot, calls, members, msg, click, publish } = setup();
  const S1 = -1007, S2 = -1008;
  bot.chats = { '@homiy': { id: S1, type: 'channel', title: 'Homiy', username: 'homiy' }, [S2]: { id: S2, type: 'channel', title: 'Yopiq' }, '@kanal': { id: CH, type: 'channel', title: 'Kanal' } };
  bot.subs = { [S1]: new Set(), [S2]: new Set() };
  for (const u of [4, 5, 6]) members.set(u, { status: 'member' });
  const { id, opts } = await publish('like');
  const v = `v:${id}:${opts[0]}`;
  await click(4, v); // talabdan oldingi ovoz
  await wait(5);
  assert.match((await click(5, `r:n:p:${id}`)).text, /Ruxsat yo/);
  await click(ADMIN, `m:${id}`);
  assert.ok(calls.at(-1).reply_markup.inline_keyboard.flat().some((b) => b.callback_data === `r:v:p:${id}`));
  await click(ADMIN, `r:n:p:${id}`);
  await msg(ADMIN, '@kanal');
  assert.match(calls.at(-1).text, /o‘z kanali/);
  await msg(ADMIN, '@homiy');
  assert.match(calls.at(-1).text, /Qo‘shildi[^]*📢 Homiy/);
  await click(ADMIN, `r:n:p:${id}`);
  await bot.enqueue({ my_chat_member: { chat: bot.chats[S2], from: { id: ADMIN }, new_chat_member: { status: 'administrator' } } });
  assert.deepEqual(bot.requiredOf(id).map((s) => s.title), ['Homiy', 'Yopiq']);
  assert.equal(bot.channel(S2), undefined); // post kanallariga aralashmaydi
  const { url } = await click(5, v);
  assert.match(url, /start=b_/);
  assert.equal(bot.results(id).total, 1);
  await msg(5, `/start ${url.split('start=')[1]}`);
  assert.deepEqual(calls.at(-1).reply_markup.inline_keyboard.flat().map((b) => b.url || b.callback_data),
    ['https://t.me/homiy', 'https://t.me/+taklif', `b:${id}:${opts[0]}`]);
  bot.subs[S1].add(5);
  await click(5, `b:${id}:${opts[0]}`);
  assert.match(calls.at(-1).text, /Hali hammasiga/);
  bot.subs[S2].add(5);
  await click(5, `b:${id}:${opts[0]}`);
  assert.equal(bot.results(id).total, 2);
  // homiydan chiqsa ovozi bekor, talabdan oldingi ovoz esa qoladi
  const left = (u) => bot.enqueue({ chat_member: { chat: { id: S1 }, from: { id: u }, old_chat_member: { status: 'member' }, new_chat_member: { status: 'left', user: { id: u } } } });
  await left(5); await left(4);
  assert.equal(bot.results(id).total, 1);
  // bot homiydan chiqarilsa ovoz berish to'xtamaydi, admin bir marta ogohlantiriladi
  bot.subs[S1] = 'yopiq';
  bot.subs[S2].add(6);
  await click(6, v);
  await click(6, v); await click(6, v);
  assert.equal(bot.results(id).total, 2);
  assert.equal(calls.filter((c) => /endi admin emas/.test(c.text)).length, 1);
  await click(ADMIN, `r:d:p:${id}:${S2}`);
  assert.equal(bot.requiredOf(id).length, 1);
  bot.subs[S2] = new Set();
  await click(ADMIN, `xx:${id}`);
  await wait(50);
  assert.equal(bot.results(id).total, 2); // yakuniy tekshiruv ham eskilarga tegmaydi
  await bot.stop();
});

test('majburiy obuna butun konkursga ishlaydi', async () => {
  const s = setup();
  const { bot, members, click } = s;
  const { cid, items, like } = await contestFlow(s, 0, ['Ali', 'Vali']);
  bot.chats = { [-1007]: { id: -1007, type: 'channel', title: 'Homiy', username: 'homiy' } };
  bot.subs = { [-1007]: new Set([6]) };
  await click(ADMIN, `r:a:c:${cid}:-1007`);
  for (const u of [5, 6]) members.set(u, { status: 'member' });
  assert.match((await like(5, 1)).url, /start=b_/);
  await like(6, 1);
  assert.equal(bot.results(items[1].id).total, 1);
  await click(ADMIN, `g:xx:${cid}`);
  await wait(50);
  assert.equal(bot.results(items[1].id).total, 1);
  await bot.stop();
});

test('to‘liq statistika: botdagilar, chiqib ketganlar, kanal harakati', async () => {
  const { bot, calls, members, msg, click, publish } = setup();
  const { id, opts } = await publish('like');
  for (const u of [5, 6, 7]) await msg(u, '/start');
  const priv = (u, status) => bot.enqueue({ my_chat_member: { chat: { id: u, type: 'private' }, from: { id: u }, new_chat_member: { status } } });
  await priv(6, 'kicked'); await priv(7, 'kicked'); await priv(7, 'member');
  members.set(5, { status: 'member' });
  await click(5, `v:${id}:${opts[0]}`);
  const move = (u, a, b) => bot.enqueue({ chat_member: { chat: { id: CH }, from: { id: u }, old_chat_member: { status: a }, new_chat_member: { status: b, user: { id: u } } } });
  await move(8, 'left', 'member'); await move(9, 'left', 'member'); await move(9, 'member', 'left');
  await msg(ADMIN, '📊 Statistika');
  assert.match(calls.at(-1).text, /Hozir botda: 3\n❌ Chiqib ketgan: 1 \(bugun 1\)\n📈 Jami kirgan: 4\n[^]*Jami ovoz: 1[^]*Kanal — 1 234 obunachi\n +1 ta post · 1 ta ovoz\n +7 kunda: \+2 keldi, −1 ketdi/);
  assert.match((await click(5, 'u:')).text, /Ruxsat yo/);
  await bot.stop();
});

test('bot menyusida premium ikonkalar; Premium bo‘lmasa oddiy emoji', async () => {
  const { bot, calls, msg, click } = setup();
  bot.ownerPremium = true;
  await msg(ADMIN, '/start');
  const key = calls.at(-1).reply_markup.keyboard.flat();
  assert.deepEqual(key.map((b) => b.text), ['Yangi post', 'Postlar', 'Konkurslar', 'Statistika', 'Adminlar']);
  assert.ok(key.every((b) => /^\d{19}$/.test(b.icon_custom_emoji_id)));
  assert.ok(calls.at(-1).entities.length >= 6);
  await msg(ADMIN, 'Konkurslar'); // ikonkali tugma matnni emojisiz yuboradi
  assert.match(calls.at(-1).text, /^🏆 Konkurslar/);
  await click(ADMIN, 'k:list');
  bot.ownerPremium = false;
  await msg(ADMIN, 'Statistika');
  await msg(ADMIN, '/start');
  assert.equal(calls.at(-1).reply_markup.keyboard[0][0].text, '➕ Yangi post');
  await bot.stop();
});

test('konkursda bot ichidagi ovoz: qabul qilingani va postning boshidagi gapi yoziladi', async () => {
  const s = setup();
  const { bot, calls, members, msg, click } = s;
  const text = '#Tanlov | #1taşabbus\n\nMenejment fakulteti jamoasi\nLoyiha: Yashil shahar';
  const { cid, items } = await contestFlow(s, 0, [text, '#Tanlov | #1taşabbus\nIqtisod jamoasi']);
  assert.deepEqual(items.map((p) => p.title), ['Menejment fakulteti jamoasi', 'Iqtisod jamoasi']);
  await click(ADMIN, `g:l:${cid}`);
  members.set(5, { status: 'member' });
  const opt = bot.results(items[0].id).options[0].id;
  await msg(5, `/start b_${items[0].id}_${opt}`);
  assert.equal(calls.at(-1).text, '✅ Ovozingiz qabul qilindi! ❤️\n\n📝 Menejment fakulteti jamoasi\nLoyiha: Yashil shahar');
  await msg(5, `/start b_${items[0].id}_${opt}`);
  assert.match(calls.at(-1).text, /allaqachon ovoz bergansiz[^]*Menejment/);
  await click(5, `bu:${items[0].id}:${opt}`);
  assert.match(calls.at(-1).text, /qaytarib olindi/);
  bot.q('UPDATE posts SET title=? WHERE id=?').run('#Tanlov | #1taşabbus', items[1].id); // eski nomlar tuzaladi
  bot.q("DELETE FROM meta WHERE k='titles'").run();
  bot.fixTitles();
  assert.equal(bot.post(items[1].id).title, 'Iqtisod jamoasi');
  await bot.stop();
});

test('ovozlar soni jadvali haqiqiy ovozlar bilan doim mos', async () => {
  const { bot, members, click, publish } = setup();
  const { id, opts } = await publish('updown');
  for (let u = 10; u < 40; u++) members.set(u, { status: 'member' });
  for (let i = 0; i < 300; i++) await click(10 + (i * 7) % 30, `v:${id}:${opts[(i * 5 + (i >> 3)) % 2]}`);
  for (const u of [10, 11, 12]) bot.dropVote(id, u);
  const real = () => opts.map((o) => bot.q('SELECT COUNT(*) AS n FROM votes WHERE option_id=?').get(o).n);
  assert.ok(real()[0] + real()[1] > 0);
  assert.deepEqual(bot.results(id).options.map((o) => o.n), real());
  bot.q("DELETE FROM meta WHERE k='tally'").run(); // eski bazadan bir martalik ko'chirish
  bot.initTally();
  assert.deepEqual(bot.results(id).options.map((o) => o.n), real());
  await bot.stop();
});

test('katta navbat bo‘lib-bo‘lib ishlanadi, hech bir ovoz yo‘qolmaydi', async () => {
  const { bot, publish } = setup();
  const { id, opts } = await publish('like');
  const base = bot.api;
  let now = 0, max = 0, sent = false;
  bot.api = async (method, p) => {
    if (method === 'getUpdates' && !sent) {
      sent = true;
      return Array.from({ length: 300 }, (_, i) => ({ update_id: 1000 + i, callback_query: { id: String(i), from: { id: 5000 + i }, data: `v:${id}:${opts[0]}` } }));
    }
    if (method !== 'getChatMember') return base(method, p);
    max = Math.max(max, ++now);
    await wait(3);
    now--;
    return { status: 'member' };
  };
  for (let i = 0; i < 100 && bot.results(id).total < 300; i++) await wait(20);
  assert.equal(bot.results(id).total, 300);
  assert.ok(max > 1 && max <= 30, String(max));
  await bot.stop();
});
