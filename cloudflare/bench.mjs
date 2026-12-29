// Tezlik o'lchovi: node bench.mjs — 150 kishi birdan ovoz beradi, soxta Telegram har so'rovga 150 ms kechikadi.
import http from 'node:http';
import { spawn, execSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const CH = -1001234567890, ORIGIN = 'http://127.0.0.1:8797', N = 150;
let secret, mid = 100, uid = 0, slow = 0; const answered = new Map(); let kb;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
http.createServer((req, res) => { let s = ''; req.on('data', (c) => s += c); req.on('end', async () => {
  const m = req.url.split('/').pop(), p = JSON.parse(s || '{}'); let result = true;
  if (slow) await wait(slow);
  if (m === 'getMe') result = { id: 99, username: 'b' };
  if (m === 'getWebhookInfo') result = { url: '', pending_update_count: 0 };
  if (m === 'setWebhook') secret = p.secret_token;
  if (m === 'getChatMember') result = { status: 'member', can_post_messages: true };
  if (m === 'copyMessage') { if (p.chat_id === CH) kb = p.reply_markup; result = { message_id: ++mid }; }
  if (m === 'sendMessage') result = { message_id: ++mid };
  if (m === 'answerCallbackQuery') answered.set(p.callback_query_id, Date.now());
  res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ ok: true, result })); }); }).listen(8796, '127.0.0.1');
const dev = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--ip', '127.0.0.1', '--port', '8797', '--inspector-port', '9333', '--persist-to', mkdtempSync(path.join(tmpdir(), 'bench-')),
  '--var', 'BOT_TOKEN:99:testtesttesttesttesttesttesttesttest', '--var', 'MAIN_ADMIN:1', '--var', 'TELEGRAM_API:http://127.0.0.1:8796'], { stdio: 'ignore' });
const push = async (u) => { const r = await fetch(ORIGIN + '/telegram', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': secret }, body: JSON.stringify({ update_id: ++uid, ...u }) });
  const t = await r.text(); if (t) { const b = JSON.parse(t); if (b.method === 'answerCallbackQuery') answered.set(b.callback_query_id, Date.now()); } };
const msg = (id, text) => push({ message: { message_id: ++mid, from: { id }, chat: { id, type: 'private' }, text } });
const click = (id, data, qid = 'q' + ++uid, chat = { id, type: 'private' }) => push({ callback_query: { id: qid, from: { id }, data, message: { message_id: ++mid, chat } } });
let code = 0;
try {
  for (let i = 0; i < 200; i++) { if (await fetch(ORIGIN + '/').then((r) => r.ok).catch(() => false)) break; await wait(200); }
  await push({ my_chat_member: { chat: { id: CH, type: 'channel', title: 'K', username: 'k' }, from: { id: 1 }, new_chat_member: { status: 'administrator', can_post_messages: true } } });
  await msg(1, '➕ Yangi post'); await click(1, `w:ch:${CH}`); await click(1, 'w:kind:vote'); await msg(1, 'Savol'); await msg(1, 'A\nB');
  await click(1, 'w:sec:0'); await click(1, 'w:mode:0'); await click(1, 'w:pub:1');
  const data = kb.inline_keyboard[0][0].callback_data;
  slow = 150;
  const run = async (n, base) => { const t = []; await Promise.all(Array.from({ length: n }, async (_, i) => { const id = `${base}${i}`, s = Date.now(); await click(base * 1000 + i, data, id, { id: CH, type: 'channel' }); t.push((answered.get(id) || Date.now()) - s); })); t.sort((a, b) => a - b); return `o'rtacha ${t[t.length >> 1]} ms, eng sekin ${t.at(-1)} ms`; };
  const b0 = Date.now(); await Promise.all(Array.from({ length: N }, () => fetch(ORIGIN + '/yoq').then((r) => r.text()))); console.log('muhitning o‘zi (150 bo‘sh so‘rov):', Date.now() - b0, 'ms');
  console.log('1 kishi:', await run(1, 5)); console.log(`${N} kishi birdan:`, await run(N, 6));
} catch (e) { code = 1; console.error(e); }
try { execSync(`taskkill /pid ${dev.pid} /T /F`, { stdio: 'ignore' }); } catch {}
process.exit(code);
