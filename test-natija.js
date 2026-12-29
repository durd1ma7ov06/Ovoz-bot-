'use strict';
// G'oliblar, e'lon qilish va konkurs tahriri sinovlari (soxta Telegram bilan).
const test = require('node:test');
const assert = require('node:assert');
const { VoteBot } = require('./bot');
const { withWinners } = require('./natija');
const openDb = require('./db-node');

const CH = -1001234567890;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function setup() {
  const calls = [];
  let mid = 100;
  let n = 0;
  const api = async (method, p = {}) => {
    calls.push({ method, ...p });
    if (method === 'getChatMember') return { status: p.user_id === 99 ? 'administrator' : 'member', can_post_messages: true, can_edit_messages: true };
    if (method === 'getUpdates') { await wait(20); return []; }
    if (['copyMessage', 'sendMessage'].includes(method)) return { message_id: ++mid };
    return true;
  };
  const Bot = withWinners(VoteBot);
  const bot = new Bot({ api, db: openDb(':memory:'), me: { id: 99, username: 'test_bot' }, mainAdmin: 1, renderInterval: 10, auditDelay: 0, publishInterval: 0, viewInterval: 0, shareInterval: 0 });
  bot.start();
  bot.saveChannel({ id: CH, title: 'Kanal', username: 'kanal' });
  bot.q('INSERT INTO admins VALUES(2,?,1,0)').run('Ikkinchi');
  const msg = (uid, text) => bot.enqueue({ message: { message_id: ++n, from: { id: uid }, chat: { id: uid, type: 'private' }, text } });
  const click = async (uid, data) => {
    await bot.enqueue({ callback_query: { id: String(++n), from: { id: uid }, data, message: { message_id: 50, chat: { id: uid, type: 'private' } } } });
    return calls.filter((c) => c.method === 'answerCallbackQuery').at(-1);
  };
  const screen = () => calls.filter((c) => ['editMessageText', 'sendMessage'].includes(c.method) && c.chat_id !== CH).at(-1);
  const inChannel = () => calls.filter((c) => c.method === 'sendMessage' && c.chat_id === CH);
  const datas = (s) => s.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
  const until = async (f) => { for (let i = 0; i < 100 && !f(); i++) await wait(20); assert(f()); };
  return { bot, calls, msg, click, screen, inChannel, datas, until };
}

test('post: g‘oliblar, yakunlash, faqat tasdiqdan keyin kanalda e’lon', async () => {
  const { bot, calls, msg, click, screen, inChannel, datas, until } = setup();
  await msg(2, 'Yangi post');
  for (const d of [`w:ch:${CH}`, 'w:kind:vote']) await click(2, d);
  await msg(2, 'Eng yaxshi fakultet');
  await msg(2, 'A\nB\nC\nD');
  for (const d of ['w:sec:0', 'w:mode:0', 'w:pub:1']) await click(2, d);
  const [a, b, c] = bot.results(1).options.map((o) => o.id);
  for (const [uid, o] of [[11, b], [12, b], [13, b], [14, a], [15, c]]) await click(uid, `v:1:${o}`);
  await click(2, 'm:1');
  assert(['e:1', 'r:v:p:1', 'n:p:1', 'x:1', 'd:1'].every((d) => datas(screen()).includes(d)), 'hamma tugma bor');
  await click(2, 'n:p:1');
  assert.match(screen().text, /🥇 B — 3 ta ovoz \(60%\)\n🥈 A — 1 ta ovoz \(20%\)\n🥈 C — 1/);
  assert.match(screen().text, /davom etyapti/);
  assert.match((await click(2, 'n:pa:1')).text, /Avval ovoz berishni yakunlang/);
  assert.match((await click(77, 'n:py:1')).text, /Ruxsat yo‘q/);
  await click(2, 'x:1');
  await click(2, 'xx:1');
  bot.tick();
  await until(() => bot.post(1).status === 'closed' && calls.some((c) => c.chat_id === 2 && /e’lon qilamizmi/.test(c.text || '')));
  assert.equal(inChannel().length, 0, 'o‘zicha e’lon qilmaydi');
  await click(2, 'n:pa:1');
  assert.match(screen().text, /Kanalda shunday chiqadi[\s\S]*G‘OLIBLAR ANIQLANDI/);
  assert.equal(inChannel().length, 0);
  await Promise.all([click(2, 'n:py:1'), click(1, 'n:py:1')]);
  assert.equal(inChannel().length, 1, 'ikki admin birdan bossa ham bitta e’lon');
  assert.match(inChannel()[0].text, /🥇 B — 3 ta ovoz[\s\S]*Jami ovozlar: 5/);
  assert.equal(inChannel()[0].reply_parameters.message_id, bot.post(1).message_id);
  await click(2, 'n:pa:1');
  assert.match(screen().text, /allaqachon e’lon qilingan/);
  await bot.stop();
});

test('konkurs: nomi va g‘oliblar soni o‘zgaradi, yakunda e’lon', async () => {
  const { bot, calls, msg, click, screen, inChannel, datas, until } = setup();
  await click(2, 'g:new');
  await click(2, `g:ch:${CH}`);
  await msg(2, 'Eski nom');
  for (const d of ['g:win:1', 'g:one:0', 'g:sec:0', 'g:mode:0']) await click(2, d);
  await msg(2, 'Ali');
  await msg(2, 'Vali');
  await click(2, 'g:pub');
  await until(() => { bot.tick(); return bot.ranking(1).length === 2; });
  await click(2, 'g:v:1');
  assert(['g:p:1:0', 'g:add:1', 'r:v:c:1', 'n:ce:1', 'g:x:1'].every((d) => datas(screen()).includes(d)), 'hamma tugma bor');
  await click(2, 'n:ct:1');
  await msg(2, 'Yangi nom');
  await click(2, 'n:cw:1');
  await msg(2, '50');
  assert.match(screen().text, /1 dan 30/);
  await msg(2, '2');
  assert.deepEqual([bot.contest(1).title, bot.contest(1).winners], ['Yangi nom', 2]);
  const [p1, p2] = bot.ranking(1);
  const opt = (p) => bot.results(p.id).options[0].id;
  for (const uid of [21, 22]) await click(uid, `v:${p1.id}:${opt(p1)}`);
  await click(23, `v:${p2.id}:${opt(p2)}`);
  await click(2, 'g:xx:1');
  await until(() => { bot.tick(); return bot.contest(1).status === 'closed' && calls.some((c) => c.chat_id === 2 && /e’lon qilamizmi/.test(c.text || '')); });
  await click(2, 'g:v:1');
  assert(datas(screen()).includes('n:ca:1'));
  await click(2, 'n:ca:1');
  await click(2, 'n:cy:1');
  assert.match(inChannel().at(-1).text, /Yangi nom[\s\S]*🥇 Ali — 2 ❤️\nhttps:\/\/t\.me\/kanal\/\d+\n🥈 Vali — 1 ❤️/);
  await bot.stop();
});

test('har bir admin kanal qo‘sha oladi, begona esa yo‘q', async () => {
  const { bot, click, screen, datas } = setup();
  await click(2, 'k:list');
  assert(datas(screen()).includes('k:new'));
  await click(2, 'k:new');
  assert.match(screen().text, /kanalni tanlang va botni admin qiling/);
  await bot.enqueue({ my_chat_member: { chat: { id: -1009, type: 'channel', title: 'Yangi kanal', username: 'yangi' }, from: { id: 2 }, new_chat_member: { status: 'administrator', can_post_messages: true } } });
  assert.equal(bot.channel(-1009).active, 1);
  await bot.enqueue({ my_chat_member: { chat: { id: -1010, type: 'channel', title: 'Begona' }, from: { id: 77 }, new_chat_member: { status: 'administrator', can_post_messages: true } } });
  assert.equal(bot.channel(-1010), undefined);
  assert.match((await click(77, 'k:new')).text, /Ruxsat yo‘q/);
  await bot.stop();
});
