'use strict';
// Boshqaruv oynasi: faqat shu kompyuterda (127.0.0.1) ochiladi.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { VoteBot, createApi } = require('./bot');
const openDb = require('./db-node');

const PORT = Number(process.env.PORT) || 8765;
const URL_ = `http://127.0.0.1:${PORT}`;
const DATA = path.join(__dirname, 'data');
const TOKEN_FILE = path.join(DATA, 'token.txt');
fs.mkdirSync(DATA, { recursive: true });

let bot = null;
let busy = false;
let lastError = null;
const logs = [];
const log = (text) => {
  if (logs[0] && logs[0].text === text) logs[0].at = Date.now();
  else logs.unshift({ at: Date.now(), text });
  logs.length = Math.min(logs.length, 60);
  console.log(new Date().toLocaleTimeString(), text);
};

const savedToken = () => (fs.existsSync(TOKEN_FILE) ? fs.readFileSync(TOKEN_FILE, 'utf8').trim() : '');

async function startBot(token) {
  if (busy) throw new Error('Biroz kuting…');
  busy = true;
  lastError = null;
  try {
    if (!/^\d+:[\w-]{30,}$/.test(token)) throw new Error('Token ko‘rinishi noto‘g‘ri. @BotFather bergan tokenni to‘liq nusxalang.');
    const api = createApi(token);
    let me, hook;
    try {
      me = await api('getMe');
      hook = await api('getWebhookInfo');
    } catch (e) {
      throw new Error([401, 404].includes(e.code) ? 'Telegram bu tokenni qabul qilmadi.' : 'Telegramga ulanib bo‘lmadi. Internetni tekshiring.');
    }
    if (hook.url) throw new Error('Bu bot boshqa serverga (webhook) ulangan. @BotFather dan yangi bot ochib, uning tokenini kiriting.');
    if (bot) await bot.stop();
    bot = null;
    bot = new VoteBot({ api, me, db: openDb(path.join(DATA, `bot_${me.id}.db`)), log });
    bot.start();
    fs.writeFileSync(TOKEN_FILE, token, { mode: 0o600 });
    log(`Bot ishga tushdi: @${me.username}`);
  } catch (e) {
    lastError = e.message;
    throw e;
  } finally {
    busy = false;
  }
}

async function stopBot() {
  if (busy) throw new Error('Biroz kuting…');
  busy = true;
  try {
    const b = bot;
    bot = null;
    if (b) {
      await b.stop();
      log('Bot to‘xtatildi');
    }
  } finally {
    busy = false;
  }
}

function state() {
  return {
    running: !!bot,
    busy,
    hasToken: !!savedToken(),
    username: bot ? bot.me.username : null,
    error: bot ? bot.error : lastError,
    logs,
    ...(bot ? bot.snapshot() : { channels: [], posts: [] }),
  };
}

const readBody = (req) => new Promise((resolve, reject) => {
  let s = '';
  req.on('data', (c) => {
    s += c;
    if (s.length > 5000) req.destroy();
  });
  req.on('end', () => {
    try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(e); }
  });
  req.on('error', reject);
});

const server = http.createServer(async (req, res) => {
  const json = (code, data) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(data));
  };
  // Begona saytlar panelga so'rov yubora olmasin
  if (![`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(req.headers.host)) return json(403, { error: 'Taqiqlangan' });
  try {
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(fs.readFileSync(path.join(__dirname, 'panel.html')));
    }
    if (req.method === 'GET' && req.url === '/api/state') return json(200, state());
    if (req.method === 'POST') {
      if (req.headers['x-panel'] !== '1') return json(403, { error: 'Taqiqlangan' });
      const body = await readBody(req);
      if (req.url === '/api/start') await startBot(String(body.token || '').trim() || savedToken());
      else if (req.url === '/api/stop') await stopBot();
      else if (req.url === '/api/forget') {
        await stopBot();
        fs.rmSync(TOKEN_FILE, { force: true });
        lastError = null;
        log('Token o‘chirildi');
      } else return json(404, { error: 'Topilmadi' });
      return json(200, state());
    }
    json(404, { error: 'Topilmadi' });
  } catch (e) {
    json(400, { error: e.message });
  }
});

function openWindow() {
  if (process.argv.includes('--no-open')) return;
  spawn('explorer.exe', [URL_], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
}

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.log('Dastur allaqachon ishlab turibdi, oyna ochilmoqda.');
    openWindow();
    setTimeout(() => process.exit(0), 1000);
  } else throw e;
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Boshqaruv oynasi: ${URL_}`);
  openWindow();
  if (savedToken()) startBot(savedToken()).catch((e) => log(e.message));
});
