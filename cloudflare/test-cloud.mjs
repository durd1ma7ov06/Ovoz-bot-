// Ishga tushirish: node test-cloud.mjs  (lokal Workers muhiti + soxta Telegram)
import http from 'node:http';
import assert from 'node:assert';
import { spawn, execSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CH = -1001234567890, ORIGIN = 'http://127.0.0.1:8799';
const calls = [], members = new Map([[1, 'creator'], [99, 'administrator']]);
const inbox = []; let polled = 0;
let mid = 100, secret, uid = 0, floodUntil = 0, pending = 0, hookUrl = '';
const mock = http.createServer((req, res) => {
  if (req.url.endsWith('/getUpdates')) {
    polled++;
    const result = inbox.splice(0);
    return setTimeout(() => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ ok: true, result })); }, 100);
  }
  let s = ''; req.on('data', (c) => s += c); req.on('end', () => {
    const method = req.url.split('/').pop(), p = JSON.parse(s || '{}');
    calls.push({ method, ...p });
    if (p.chat_id === CH && /switch_inline/.test(JSON.stringify(p.reply_markup || {}))) {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: can't use switch_inline_query button in a channel chat" }));
    }
    if (method === 'editMessageReplyMarkup' && Date.now() < floodUntil) {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ ok: false, error_code: 429, description: 'Too Many Requests: retry after 5', parameters: { retry_after: 5 } }));
    }
    let result = true;
    if (method === 'getMe') result = { id: 99, username: 'test_bot', supports_inline_queries: true };
    if (method === 'getWebhookInfo') result = { url: hookUrl, pending_update_count: pending };
    if (method === 'deleteWebhook') hookUrl = '';
    if (method === 'setWebhook') { secret = p.secret_token; hookUrl = p.url; }
    if (method === 'getChatMember') result = { status: members.get(p.user_id) || 'left', can_post_messages: true };
    if (method === 'copyMessage' || method === 'sendMessage') result = { message_id: ++mid, entities: p.chat_id === CH ? [] : p.entities };
    res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ ok: true, result }));
  });
}).listen(8798, '127.0.0.1');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms, what) => { for (const t = Date.now(); Date.now() - t < ms; await wait(200)) { const v = await f(); if (v) return v; } throw new Error('Kutilgan natija kelmadi: ' + what); };
const dir = mkdtempSync(path.join(tmpdir(), 'ovoz-'));
const dev = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--ip', '127.0.0.1', '--port', '8799', '--persist-to', dir,
  '--var', 'BOT_TOKEN:99:testtesttesttesttesttesttesttesttest', '--var', 'MAIN_ADMIN:1', '--var', 'EXPORT_KEY:kalit', '--var', 'PAUSED:', '--var', 'WATCH_MS:2500', '--var', 'TELEGRAM_API:http://127.0.0.1:8798'], { stdio: ['ignore', 'pipe', 'pipe'] });
let out = ''; dev.stdout.on('data', (d) => out += d); dev.stderr.on('data', (d) => out += d);
const push = async (u, s = secret) => { const r = await fetch(ORIGIN + '/telegram', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': s }, body: JSON.stringify({ update_id: ++uid, ...u }) }); const t = await r.text(); if (t.startsWith('{')) calls.push(JSON.parse(t)); return r.status; };
const msg = (id, text) => push({ message: { message_id: ++mid, from: { id }, chat: { id, type: 'private' }, text } });
const click = async (id, data) => { assert.equal(await push({ callback_query: { id: 'q' + ++uid, from: { id }, data, ...(data.startsWith('v:') && { message: { message_id: 1, chat: { id: CH, type: 'channel' } } }) } }), 200); return calls.filter((c) => c.method === 'answerCallbackQuery').at(-1); };
let code = 0;
try {
  await until(() => fetch(ORIGIN + '/').then((r) => r.ok).catch(() => false), 40000, 'ishga tushish');
  assert.equal(calls.find((c) => c.method === 'setWebhook').url, ORIGIN + '/telegram');
  assert.equal(await push({}, 'begona'), 403);
  const hooks = () => calls.filter((c) => c.method === 'setWebhook').length;
  await wait(3500); assert.equal(hooks(), 1); // hammasi joyida: tegmaydi
  pending = 50; await until(() => hooks() === 2, 8000, 'qotgan navbatda qayta ulanish');
  pending = 0;
  hookUrl = ''; await until(() => hooks() === 3 && hookUrl, 8000, 'uzilgan ulanishni tiklash');
  await push({ my_chat_member: { chat: { id: CH, type: 'channel', title: 'Kanal', username: 'kanal' }, from: { id: 1 }, new_chat_member: { status: 'administrator', can_post_messages: true } } });
  await msg(1, '➕ Yangi post'); await click(1, `w:ch:${CH}`); await click(1, 'w:kind:vote'); await msg(1, 'Kim zo‘r?'); await msg(1, 'Ali\nVali');
  await wait(15000); // obyekt uxlab qolsa ham holat yo'qolmasligi kerak
  await click(1, 'w:sec:1'); await click(1, 'w:mode:0'); await click(1, 'w:pub:1');
  const kb = calls.findLast((c) => c.method === 'copyMessage' && c.chat_id === CH).reply_markup.inline_keyboard;
  const [a, b] = [kb[0][0].callback_data, kb[1][0].callback_data], post = a.split(':')[1];
  assert.match((await click(500, a)).text, /obuna bo/);
  const voters = Array.from({ length: 70 }, (_, i) => 7000000000 + i);
  for (const v of voters) members.set(v, 'member');
  assert.match((await click(voters[0], a)).url, /start=v_/);
  const EMOJI = { olma: '🍎', mashina: '🚗', mushuk: '🐱', 'to‘p': '⚽', oy: '🌙', kalit: '🔑', kitob: '📚', gul: '🌹', samolyot: '✈️', soat: '⏰' };
  await Promise.all(voters.map(async (v) => {
    await msg(v, `/start v_${post}`);
    const q = calls.findLast((c) => c.method === 'sendMessage' && c.chat_id === v);
    const want = EMOJI[q.text.match(/«(.+)»/)[1]];
    await click(v, q.reply_markup.inline_keyboard.flat().find((x) => x.text === want).callback_data);
    await click(v, a);
    await click(v, b); // ikkinchi ovoz o'tmasligi kerak
  }));
  const last = () => calls.findLast((c) => c.method === 'editMessageReplyMarkup')?.reply_markup.inline_keyboard;
  await until(() => last()?.[0][0].text.includes('Ali — 70') && last()[1][0].text.includes('— 0'), 15000, 'jonli yangilanish');
  floodUntil = Date.now() + 3000; // Telegram limiti paytida ham ovoz berish ishlashi, son keyin yangilanishi kerak
  await wait(3200 - 3000);
  await push({ chat_member: { chat: { id: CH }, from: { id: voters[0] }, new_chat_member: { status: 'left', user: { id: voters[0] } } } });
  await until(() => last()[0][0].text.includes('— 69'), 15000, 'chiqqan obunachi');
  for (const v of voters.slice(1, 6)) members.set(v, 'left');
  const t0 = Date.now();
  await click(voters[9], a);
  assert.ok(Date.now() - t0 < 1500, 'limit paytida bot osilib qoldi');
  await click(1, `xx:${post}`);
  await until(() => last()[0][0].text.includes('🏆 Ali — 64') && last().length === 2, 20000, 'yakuniy tekshiruv');
  assert.match(last()[0][0].text, /🏆/);
  await click(1, 'a:add'); await msg(1, '55555'); await msg(55555, '👥 Adminlar');
  assert.match(calls.findLast((c) => c.method === 'sendMessage' && c.chat_id === 55555).text, /Asosiy admin — 1/);
  await msg(1, '/start'); // inline yoqilganini aniqlaydi, keyingi postlarda Ulashish tugmasi bo'ladi
  await msg(1, '📝 Postlar');
  assert.match(calls.findLast((c) => c.method === 'sendMessage' && c.chat_id === 1).text, /Jami ovozlar: 64/);
  await msg(1, 'Statistika');
  assert.match(calls.findLast((c) => c.method === 'sendMessage' && c.chat_id === 1).text, /Hozir botda: 7\d[^]*Jami ovoz: 64/);
  await click(1, `et:${post}`); await msg(1, 'Yangi matn');
  assert.equal(calls.findLast((c) => c.method === 'editMessageText' && c.chat_id === CH).text, 'Yangi matn');
  await msg(1, '➕ Yangi post'); await click(1, `w:ch:${CH}`); await click(1, 'w:kind:like');
  await push({ message: { message_id: ++mid, from: { id: 1 }, chat: { id: 1, type: 'private' }, text: '🔥 Premium', entities: [{ type: 'custom_emoji', offset: 0, length: 2 }] } });
  await click(1, 'w:sec:0'); await click(1, 'w:mode:0');
  const inChannel = () => calls.find((c) => c.method === 'sendMessage' && c.chat_id === CH && c.text === '🔥 Premium');
  assert.ok(!inChannel()); // ruxsatsiz joylanmaydi
  await click(1, calls.findLast((c) => c.method === 'sendMessage' && c.chat_id === 1).reply_markup.inline_keyboard[0][0].callback_data);
  assert.equal(inChannel().entities[0].type, 'custom_emoji');
  await click(1, 'g:new'); await click(1, `g:ch:${CH}`); await msg(1, 'Konkurs'); await click(1, 'g:win:1'); await click(1, 'g:one:1'); await click(1, 'g:sec:0'); await click(1, 'g:mode:0');
  await msg(1, 'Ali'); await msg(1, 'Vali');
  const before = calls.filter((c) => c.method === 'copyMessage' && c.chat_id === CH).length;
  await click(1, 'g:pub');
  const sent = await until(() => { const l = calls.filter((c) => c.method === 'copyMessage' && c.chat_id === CH).slice(before); return l.length === 2 && l; }, 15000, 'konkurs postlari');
  await wait(300);
  const likes = sent.map((c) => c.reply_markup.inline_keyboard[0][0].callback_data);
  await Promise.all(voters.slice(10, 40).map((v, i) => click(v, likes[i < 20 ? 1 : 0])));
  await until(() => calls.findLast((c) => c.method === 'editMessageText' && c.chat_id === 1)?.text.includes('🥇 Vali — 20 ❤️'), 12000, 'jonli reyting');
  assert.ok(sent.every((c) => c.reply_markup.inline_keyboard.length === 1));
  const lp = likes[1].split(':')[1];
  await push({ callback_query: { id: 'sh', from: { id: voters[10] }, inline_message_id: 'NUSXA', data: likes[1] } }); // qaytarib oldi
  await push({ callback_query: { id: 'sh', from: { id: voters[10] }, inline_message_id: 'NUSXA', data: likes[1] } }); // qayta berdi
  await until(() => calls.findLast((c) => c.inline_message_id === 'NUSXA')?.reply_markup.inline_keyboard[0][0].text === '❤️ 20', 12000, 'ulashilgan nusxa');
  await click(1, 'g:l:1');
  const url = await until(() => calls.findLast((c) => c.method === 'editMessageReplyMarkup' && c.chat_id === CH && c.reply_markup.inline_keyboard[0][0].url?.includes(`b_${lp}_`))?.reply_markup.inline_keyboard[0][0].url, 12000, 'havolali tugma');
  await msg(voters[45], `/start ${url.split('start=')[1]}`); // forward qilingan postdan ovoz
  assert.match(calls.findLast((c) => c.method === 'sendMessage' && c.chat_id === voters[45]).text, /Vali/);
  await click(voters[45], `bu:${lp}:${likes[1].split(':')[2]}`); // qaytarib oldi
  await click(1, 'g:xx:1');
  await until(() => calls.some((c) => c.method === 'sendMessage' && /G‘OLIBLAR\n🥇 Vali — 20/.test(c.text)), 12000, 'g‘oliblar');
  await until(() => calls.some((c) => c.method === 'editMessageReplyMarkup' && /🏆 1-o‘rin · ❤️ 20/.test(c.reply_markup.inline_keyboard[0][0].text)), 10000, 'g‘olib belgisi');
  await click(1, 'g:dc:1');
  assert.equal(calls.findLast((c) => c.method === 'deleteMessages' && c.chat_id === CH).message_ids.length, 2);
  await click(1, `k:rmy:${CH}`); await msg(1, '➕ Yangi post');
  assert.match(calls.findLast((c) => c.method === 'sendMessage' && c.chat_id === 1).text, /kanalni tanlang/);
  await click(1, `dd:${post}`);
  assert.equal(calls.findLast((c) => c.method === 'deleteMessage').chat_id, CH);
  await fetch(ORIGIN + '/'); await wait(500);
  console.log('SARF', out.match(/"sarf":[^\n]*?\]/g)?.at(-1));
  // Boshqa serverga ko'chirish
  assert.equal((await fetch(ORIGIN + '/export', { method: 'POST', headers: { 'x-key': 'xato' } })).status, 404);
  const have = JSON.parse(await (await fetch(ORIGIN + '/export', { method: 'POST', headers: { 'x-key': 'kalit' } })).text());
  assert.ok(have.tables.votes.length > 80 && !have.tables.config);
  let log2 = '';
  const srv = spawn(process.execPath, ['--no-warnings', path.join(process.env.START_DIR || '..', 'start.js')], { env: { ...process.env, BOT_TOKEN: '99:testtesttesttesttesttesttesttesttest', MAIN_ADMIN: '1',
    TELEGRAM_API: 'http://127.0.0.1:8798', DATA_DIR: path.join(dir, 'server'), MOVE_URL: ORIGIN + '/export', MOVE_KEY: 'kalit', RETRY_MS: '500' } });
  srv.stdout.on('data', (d) => log2 += d); srv.stderr.on('data', (d) => log2 += d);
  try {
    await until(() => /Bot ishga tushdi/.test(log2), 15000, 'yangi server');
    assert.match(log2, new RegExp(`ovozlar ${have.tables.votes.length}, odamlar ${have.tables.users.length}`));
    inbox.push({ update_id: ++uid, message: { message_id: ++mid, from: { id: 1 }, chat: { id: 1, type: 'private' }, text: '📊 Statistika' } });
    await until(() => new RegExp(`Jami ovoz: ${have.tables.votes.length}\\b`).test(calls.findLast((c) => c.method === 'sendMessage' && c.chat_id === 1).text), 5000, 'yangi serverda statistika');
    await wait(4000); // eski nazoratchi ulanishni qaytarib olmasin
    assert.equal(hookUrl, '');
    assert.match(await (await fetch(ORIGIN + '/')).text(), /ko‘chirilgan/);
    assert.ok(polled > 10);
  } catch (e) { console.error(log2); throw e; } finally { srv.kill(); }
  console.log('Ko‘chirish o‘tdi');
  console.log('Hammasi o‘tdi: nazoratchi, Telegram limiti, forward rejimi, ulashish, premium emoji, konkurs, adminlar, statistika, tahrirlash, o‘chirish, webhook himoyasi, post, captcha, 70 parallel ovoz, takroriy ovoz, chiqib ketish, bo‘laklab yakunlash');
} catch (e) { code = 1; console.error(e, '\n--- wrangler\n', out.slice(-3000)); }
if (process.platform === 'win32') { try { execSync(`taskkill /pid ${dev.pid} /T /F`, { stdio: 'ignore' }); } catch {} } else dev.kill();
process.exit(code);
