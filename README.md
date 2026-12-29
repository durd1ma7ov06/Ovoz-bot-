# Ovoz bot (@Ovozli_postbot): to'liq hujjat

Telegram kanallari uchun like va ovoz berish boti. Admin botda post tayyorlaydi, bot uni kanalga tugmalar bilan joylaydi. Faqat obunachilar, har kim bir marta ovoz beradi.

- **Til:** JavaScript (Node.js, CommonJS). Oddiy serverda **npm paket kerak emas**.
- **Baza:** SQLite (Node ichidagi `node:sqlite`), bitta fayl: `data/bot.db`.
- **Aloqa:** Telegram Bot API, long polling (`getUpdates`). Domen, SSL va ochiq port kerak emas.

---

## 1. Hozirgi holat (2026-12-29)

| Narsa | Holati |
|---|---|
| Cloudflare'dagi bot | To'xtatilgan (`PAUSED`), Telegramdan uzilgan |
| Ma'lumotlar | Yagona to'liq nusxasi Cloudflare bazasida. Bepul tarifning kunlik chegarasi tugagani uchun vaqtincha yopiq |
| Oxirgi ko'rilgan sonlar | 46 post, 2001 ovoz, 1767 odam |
| Kutayotgan ovozlar | Telegram navbatida (2000 dan ortiq xabar). Telegram ularni **ko'pi bilan 24 soat** saqlaydi |

**Shoshilinch:** yangi server 2026-12-30 kuni peshingacha (Toshkent vaqti) yoqilsa, navbatdagi ovozlar yo'qolmaydi. Baza taxminan 05:00 da (00:00 UTC) ochiladi yoki hisob egasi Workers Paid tarifiga o'tsa, tezroq ochiladi.

**Ko'chirish tugaguncha qilmang:** Cloudflare'dagi `ovoz-bot` ni o'chirmang; tokenni boshqa dasturda ishlatmang (navbatni o'sha dastur olib qo'yadi).

---

## 2. Serverga o'rnatish

Kerak: doim yoqiq Linux server (1 GB xotira yetadi), **Docker** yoki **Node.js 24** (kamida 22.13).

1. Papkani `/opt/ovoz-bot` ga joylang.
2. `.env` da `BOT_TOKEN` to'ldirilganini tekshiring.
3. Ishga tushiring:

**Docker bilan**
```bash
cd /opt/ovoz-bot
docker compose up -d --build
docker compose logs -f
```

**Dockersiz (systemd)**
```bash
cp /opt/ovoz-bot/ovoz-bot.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now ovoz-bot
journalctl -u ovoz-bot -f
```

### Birinchi ishga tushganda nima bo'ladi
**Kutish rejimi:** Cloudflare bazasi ochilguncha bot ovozlarni `data/kutish.db` ga yig'ib turadi (Telegram navbati ham shu yerga tushadi). Bu faylni **o'chirmang**: ko'chgach ovozlar shundan hisoblanadi, uzilsa qolgan joyidan davom etadi. Eskirgan admin tugmalari (o'chirish, yakunlash) bajarilmaydi.

`data/bot.db` bo'lmasa, `start.js`:
1. `MOVE_URL` ga `MOVE_KEY` bilan murojaat qilib, Cloudflare'dan hamma jadvalni oladi. Shu so'rov Cloudflare'dagi botni butunlay to'xtatadi.
2. Zaxira sifatida `data/cloudflare-nusxa.json` ga yozadi, so'ng `data/bot.db` ni yaratadi va qatorlar sonini solishtiradi.
3. `deleteWebhook` qiladi (navbat o'chmaydi) va ishlay boshlaydi.

| Jurnaldagi yozuv | Ma'nosi |
|---|---|
| `Cloudflare kunlik chegarasi hali ochilmagan… Kutilmoqda` | Xato emas. Har daqiqada qayta urinadi, o'chirmang |
| `Ma'lumot o'tkazildi: postlar N, ovozlar N…` | Baza ko'chdi. Ovozlar kamida 2001 bo'lishi kerak |
| `Bot ishga tushdi: @…` | Tayyor |
| `Ko'chirish kaliti qabul qilinmadi` | `.env` dagi `MOVE_KEY` noto'g'ri |
| `Telegram bu tokenni qabul qilmadi` | `BOT_TOKEN` noto'g'ri yoki bekor qilingan |

**Diqqat:** `MOVE_URL`/`MOVE_KEY` bo'lmasa, bot **bo'sh bazadan** boshlaydi: eski postlardagi tugmalar ishlamaydi va navbatdagi ovozlar yo'qoladi.

---

## 3. `.env` sozlamalari va kalitlar

| Nomi | Majburiy | Izoh |
|---|---|---|
| `BOT_TOKEN` | ha | @BotFather tokeni. Botni to'liq boshqaradi |
| `MAIN_ADMIN` | yo'q | Asosiy adminning Telegram ID'si. Uni botdan chiqarib bo'lmaydi. Standart: 906787629 |
| `FIRST_ADMIN`, `FIRST_ADMIN_NAME` | yo'q | Ko'chirish paytida bir marta admin qilib qo'shiladigan odam (ID va ismi) |
| `MOVE_URL` | ko'chirishda | Cloudflare'dagi eksport manzili |
| `MOVE_KEY` | ko'chirishda | Eksport kaliti (Cloudflare'da `EXPORT_KEY` nomi bilan turadi). Ko'chgandan keyin kerak emas |
| `DATA_DIR` | yo'q | Baza papkasi, standart `./data` |
| `RETRY_MS` | yo'q | Ko'chirishda qayta urinish oralig'i, standart 60000 |
| `TELEGRAM_API` | yo'q | Faqat sinov uchun soxta API manzili |

Faqat Cloudflare variantida: `EXPORT_KEY` (secret), `PAUSED`, `WATCH_MS`.

Boshqa tashqi xizmat yoki API kaliti ishlatilmaydi.

---

## 4. Fayllar

| Fayl | Vazifasi |
|---|---|
| `start.js` | **Serverda ishga tushirish nuqtasi.** Ko'chirish, `ServerBot` (tahrirlar navbati, limitda kutish) |
| `kutish.js` | Eski baza ochilguncha: kelgan xabarlarni `data/kutish.db` ga yozadi, ovoz berganlarga javob beradi; ko'chgach ularni tartib bilan hisoblaydi |
| `jonli.js`, `jonli.json` | Eski baza ochilguncha bitta postdagi sonlarni jonli yuritadi: `jonli.json` dagi eski sonlar + yangi ovozlar. Son vaqtinchalik, ko'chgach bazadagi aniq son chiqadi. `bot.db` paydo bo'lgach ishlatilmaydi |
| `panel.js` | Eski baza ochilguncha admin menyusi: vaqtinchalik `data/panel.db` da ishlaydi, yangi post va konkurslar 1000 dan raqamlanadi. Ko'chgach `mergePanel` ularni `bot.db` ga bir marta qo'shadi. `panel.db` ni o'chirmang |
| `natija.js` | G'oliblar oynasi, yakunlangach kanalda e'lon qilish (admin tasdiqlagandan keyin), konkurs nomi va g'oliblar sonini o'zgartirish. `start.js` da `VoteBot` ustiga qo'shiladi |
| `bot.js` | Asosiy sinf `VoteBot`: xabarlar, menyu, ovoz berish, captcha, adminlar, postni boshqarish, yakunlash; `createApi`, `isMember`; asosiy jadvallar |
| `people.js` | To'liq statistika: botga kirgan-chiqqanlar, kanal harakati |
| `required.js` | Qo'shimcha majburiy obuna kanallari |
| `linked.js` | Forward'da ham qoladigan havolali tugmalar, bot ichida ovoz berish |
| `share.js` | Post mazmunini saqlash va yuborish, uzun variantlar ro'yxati, tugma matnini qisqartirish |
| `premium.js` | Premium emojili namuna: admin forward qiladi, bot tugma qo'shadi |
| `contest.js` | Konkurslar: ishtirokchilar, reyting, g'oliblar, jonli ekran |
| `ui.js` | Bot menyusidagi premium ikonkalar va tugma ranglari |
| `emoji.js` | Premium emojilar ro'yxati (`LIST`) va o'xshashlari (`SIMILAR`) |
| `text.js` | Post matnidan sarlavha va boshlanishini olish (heshteglarsiz) |
| `db-node.js` | SQLite qobig'i |
| `test.js`, `test-natija.js` | 47 ta sinov (soxta Telegram bilan) |
| `cloudflare/` | Eski Cloudflare varianti: `worker.js`, `wrangler.jsonc`, `test-cloud.mjs` |
| `server.js`, `panel.html`, `BOSHLASH.bat`, `TOKEN_ULASH.bat` | Windows'dagi eski boshqaruv oynasi. Serverda kerak emas |

Sinflar zanjiri:
```
UiPart → ContestPart → PremiumPart → SharePart → LinkedPart → RequiredPart → PeoplePart → VoteBot → ServerBot
ui.js    contest.js    premium.js    share.js    linked.js    required.js    people.js    bot.js    start.js
```
Hammasi bitta obyekt: istalgan fayldagi metod `this.` orqali boshqasidan chaqiriladi.

---

## 5. Imkoniyatlar

**Admin menyusi:** Yangi post, Postlar, Konkurslar, Statistika, Adminlar.

- **Yangi post:** kanal → tur (❤️ / 👍👎 / variantli) → mazmun → himoya → tugma turi → namuna → joylash.
- **Himoya:** «Oddiy» faqat obunani, «Kuchli» obuna va bir martalik captchani tekshiradi.
- **Tugma turi:** «Bir bosishda» (callback) yoki «Forward'da ham qoladi» (bot havolasi).
- **Post boshqaruvi:** natija, tahrirlash, majburiy obuna, yakunlash, o'chirish (kanaldan ham).
- **Konkurs:** har ishtirokchi alohida ❤️ post (100 tagacha), 1–30 g'olib, «faqat bittasiga» yoki «istaganiga» like, jonli reyting.
- **Majburiy obuna:** postga yoki butun konkursga 5 tagacha qo'shimcha kanal. Bot o'sha kanalda admin bo'lishi shart.
- **Statistika:** botdagilar, chiqib ketganlar, ovozlar, kanallar bo'yicha 7 kunlik harakat.
- **Adminlar:** ID yoki forward orqali qo'shiladi, barchasi teng huquqli.

**Ovoz qoidalari (`bot.js` → `onVote`)**
1. Post faol bo'lishi kerak.
2. Obuna `getChatMember` bilan tekshiriladi (kanal va majburiy kanallar). Tekshirib bo'lmasa, ovoz **qabul qilinmaydi**.
3. Himoya «Kuchli» bo'lsa, captchadan o'tgan bo'lishi kerak.
4. Variantli ovozni o'zgartirib bo'lmaydi. Like qayta bosilsa qaytarib olinadi, 👍/👎 almashtiriladi.
5. Kanaldan chiqqan odamning faol postlardagi ovozi darhol bekor bo'ladi (`chat_member`).
6. Yakunlashda hamma ovoz egasining obunasi qayta tekshiriladi.
7. Majburiy kanal qo'shilishidan oldin berilgan ovozlarga yangi talab qo'llanmaydi.
8. Uzilishdan keyingi 15 daqiqada like qaytarib olinmaydi (`catchingUp`): javob kutib qayta-qayta bosganlarning ovozi o'chib qolmasin.

---

## 6. Ma'lumotlar bazasi

Vaqtlar millisekundda (UTC), ekranda Toshkent vaqti (UTC+5).

| Jadval | Ustunlar | Izoh |
|---|---|---|
| `posts` | id, chat_id, message_id, owner_id, kind, title, secure, status, ends_at, created_at, removed | `kind`: like / updown / vote. `removed`: bekor bo'lgan ovozlar |
| `options` | id, post_id, label | Tugma variantlari |
| `votes` | post_id, user_id, option_id, created_at | Kalit (post_id, user_id): bir kishi, bir ovoz |
| `tally` | post_id, option_id, n | Tayyor sonlar. **Triggerlar yuritadi, qo'lda yozmang** |
| `content` | post_id, json | Post matni, fayl ID'si, formatlash |
| `channels` | chat_id, title, username, active | Ulangan kanallar |
| `removed_channels` | chat_id | Botdan o'chirilgan kanallar |
| `contests` | id, chat_id, owner_id, title, winners, single, secure, status, created_at, closed_by, unchecked | |
| `contest_posts` | post_id, contest_id, source_msg | Ishtirokchi va konkurs bog'lanishi |
| `required` | scope, ref, chat_id, at | `scope`: p (post) / c (konkurs) |
| `subs` | chat_id, title, username, link, broken | Majburiy kanallar. `broken=1`: bot admin emas |
| `users` | user_id, first_at, last_at, left_at | Botga kirganlar. `left_at`: bloklagan vaqti, `first_at=0`: noma'lum |
| `flow` | chat_id, day, joined, gone | Kanalga kelgan-ketganlar, kunlik |
| `admins` | user_id, name, added_by, at | Asosiy admin bu yerda emas, `MAIN_ADMIN` da |
| `verified` | user_id, at | Captchadan o'tganlar |
| `linked` | post_id | Havolali tugmali postlar |
| `premium` | post_id, source_msg, text, channel_msg | Forward kutilayotgan premium postlar |
| `shares` | inline_id, post_id, due | Avval «Ulashish» bilan tarqalgan nusxalar |
| `views` | user_id, message_id, type, ref, due | Ochiq turgan jonli ekranlar |
| `meta` | k, v | Ichki belgilar (`offset`, `tally`, `ui_premium` va boshqalar) |

**Post holatlari:** `draft` → (`waiting` forward kutilmoqda | `queued` navbatda) → `active` → `closing` tekshiruv → `closed`. `deleted`: o'chirilgan yoki bekor qilingan.

Jadvallar `CREATE … IF NOT EXISTS` bilan yaratiladi. Yangi **ustun** kerak bo'lsa, `ALTER TABLE` ni o'zingiz bir martalik qilib yozing (namuna: `initTally`, `fixTitles`).

---

## 7. Tugma kodlari (`callback_data`)

| Kod | Vazifa |
|---|---|
| `v:post:variant` | Kanaldagi ovoz |
| `b:` / `bu:` | Bot ichida ovoz / qaytarib olish |
| `c:` | Captcha |
| `w:` | Yangi post bosqichlari |
| `m: e: et: eo: l: x: xx: d: dd:` | Post: ochish, tahrir, matn, variantlar, tugma turi, yakunlash (tasdiq), o'chirish (tasdiq) |
| `r:v` `r:a` `r:d` `r:n` | Majburiy obuna: ochish, qo'shish, olib tashlash, yangi kanal |
| `g:` | Konkurs |
| `p:` | Premium namuna |
| `n:` | G'oliblar: `n:p` ko'rish, `n:pa`/`n:ca` namuna, `n:py`/`n:cy` kanalga joylash, `n:ce` `n:ct` `n:cw` konkurs tahriri |
| `s:` `u:` `k:` `a:` | Postlar ro'yxati, statistika, kanallar, adminlar |

Havolalar: `/start b_<post>_<variant>` (ovoz), `/start v_<post>` (captcha).

`v`, `c`, `b`, `bu` dan boshqa hamma tugma faqat adminlarga ishlaydi (`onCallback`). Yangi tugma qo'shsangiz, shu himoyani saqlang.

**Yangi menyu tugmasi:** `bot.js` da `MENU` va `MENU_KB` ga qo'shing, `onMessage` dagi `switch` ga holat yozing. Premium ikonkali tugma matnni emojisiz yuboradi, buni `MENU_OF` hal qiladi.

---

## 8. Telegram qoidalari (kodda hisobga olingan)

- Botning kanaldagi huquqlari: xabar joylash, tahrirlash, o'chirish. Obunani tekshirish uchun admin bo'lishi shart.
- **Premium emoji:** bot ularni shaxsiy chatda faqat egasida Telegram Premium bo'lsa yubora oladi. Kanalga esa faqat Fragment'dan qo'shimcha username olgan bot yubora oladi. Shuning uchun premium postni admin o'zi, **«Скрыть имя отправителя»** bilan forward qiladi, bot tugmani qo'shadi.
- «Forwarded from» yozuvli postga va albomga bot tugma qo'sha olmaydi.
- Forward qilinganda tugmalar faqat hammasi havola bo'lsa saqlanadi.
- Bitta kanalda daqiqasiga taxminan 20 ta tahrir mumkin: son 3 soniyada bir yangilanadi (`RENDER_MS`).
- Bitta token faqat bitta joyda ishlaydi. Ikkinchi nusxa yoqilsa, 409 xato chiqadi.
- `allowed_updates` da `chat_member` bo'lishi shart, aks holda kanaldan chiqqanlar bilinmaydi.

---

## 9. Premium emoji qo'shish

`emoji.js` → `LIST` ga `🔥 1234567890123456789` ko'rinishida qo'shing (ajratgich `|` yoki yangi qator). O'xshashlari `SIMILAR` da: qatordagi birinchi emoji `LIST` da bo'lishi shart. Faqat bot menyusi uchun almashtirishlar `ui.js` → `UI` da.

Bot egasi birinchi 37 talik ro'yxatni (ID'lari `5321`, `5323`, `534`, `544` bilan boshlanadi) olib tashlashni so'ragan, `5323293753560017721` (🎥) bundan mustasno. `test.js` buni tekshiradi.

---

## 10. Sinovlar

```bash
npm test                    # 47 ta sinov, bir necha soniya
```
Cloudflare va ko'chirishning to'liq sinovi (taxminan 1 daqiqa, haqiqiy Telegramga ulanmaydi):
```bash
cd cloudflare && npm install && node test-cloud.mjs
```
Har o'zgarishdan keyin sinovni yurgizing, so'ng `docker compose up -d --build` yoki `systemctl restart ovoz-bot`.

---

## 11. Zaxira nusxa

Hamma ma'lumot `data/bot.db` da. Bot ishlab turganda xavfsiz nusxa:
```bash
sqlite3 /opt/ovoz-bot/data/bot.db ".backup '/root/ovoz-$(date +%F).db'"
```
Bot to'xtatilgan bo'lsa, `data` papkasini nusxalash yetarli. Ishlab turganda faqat `bot.db` ni nusxalamang: oxirgi yozuvlar `bot.db-wal` da bo'ladi.

---

## 12. Muammolar

| Belgi | Yechim |
|---|---|
| 409 / «boshqa joyda ham ishlab turibdi» | Token boshqa joyda ham yoqilgan, o'shani to'xtating |
| Ovozda «Obunani tekshirib bo'lmadi» | Botni kanalda admin qiling |
| Tugma qo'shilmadi | Botga «Изменение сообщений» huquqini bering |
| Post o'chmadi | Botga «Удаление сообщений» huquqini bering |
| Jurnalda «Telegram limiti» | Vaqtinchalik, bot o'zi kutib davom etadi |

---

## 13. Ma'lum cheklovlar

- Haqiqiy ma'lumot bilan ko'chirish hali sinalmagan, faqat sinov ma'lumotida to'liq o'tgan.
- 29-dekabrda botning Telegram ulanishi noma'lum sabab bilan tashqaridan uzilgan edi. Token boshqa joyda ham ishlatilgan bo'lishi mumkin. **Ko'chirish tugab, navbat bo'shagach**, @BotFather → `/revoke` bilan tokenni yangilash va yangisini `.env` ga yozish tavsiya etiladi.
- Bot qayta yoqilsa, tugallanmagan post tayyorlash bosqichi va captcha savoli yo'qoladi (xotirada turadi). Postlar va ovozlar saqlanadi.
- Botdan chiqib ketganlar 2026-12-29 dan beri sanaladi.

---

## 14. Ko'chirish tugagach

1. Ovozlar soni va bir nechta post natijasini tekshiring.
2. `.env` dan `MOVE_URL` va `MOVE_KEY` ni o'chiring.
3. `data` papkasidan zaxira oling.
4. Bir necha kun muammosiz ishlagach, bot egasining roziligi bilan Cloudflare'dagi `ovoz-bot` ni o'chiring.
5. Tokenni yangilang.

**Xavfsizlik:** `.env` va `data/` ni GitHub'ga yuklamang (`.gitignore` da bor). `data/` da odamlarning Telegram ID'lari turadi.
