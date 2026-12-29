'use strict';
// Postdagi oddiy emojilarni kanal egasi tanlagan premium emojilarga almashtirish.
// Bir emojining bir nechta varianti bo'lsa, ro'yxatda birinchi turgani ishlatiladi.
const LIST = `
🎥 5323293753560017721|🏛 5199576112497206084|⤵️ 4956250306619900649|⤴️ 4958916051086607043
👛 4958516984200299105|🗓 4956478914844164841|📸 4956533284835164839|💠 4956268787864175398
📊 4958733609465807498|📝 4956214946154152674|➕ 4958980449826243126|✅ 4956541415208256289
🗒 4956555829118501608|⏰ 4958806774233694832|🧾 4956389635358982826|📥 4956702064164995809
✒️ 4956408168142864996|🖼 4956318888657683127|🏘 4956674657978679938|♥️ 4956417745919935053
👨‍👦‍👦 4958646292780680055|⚜️ 4956486400972161903|😫 4956581903864956194|😏 4958883104392480147
😕 4958692841636233767|❕ 4956562374648660535|🔑 4956640049132208666|📑 4956630170707428209
🗺 4956277210295042899|🔰 4956295300697293452|📬 4956358024399684277|📃 4956582792923185690
📈 4956702923158454923|🌛 4958687859474170980|🖥 4958926071245308565|❓ 4956402829498516096
🏷 4956570187194172009|👨‍💼 4956767175869203119|🔊 4958933334035006150|❌ 4956479975701086972
⬇️ 4956534006389670565|⬅️ 4956425790393680550|➡️ 4956495609382044954|⬆️ 4956759621021729323
🔗 4956559346696716889|❗️ 4958564705581925939|💡 4956627713986134809`;

// Ro'yxatda yo'q emojilar uchun ma'nosi yaqin muqobil: chapdagisi ro'yxatdagi emoji
const SIMILAR = `
♥️ ❤️ 💘 💝 💌 💖 💗 💓 💞 💕 🩷 🧡 💛 💚 💙 💜 🖤 🤍 🤎 🩵 🩶 ❣️ 😍 🥰 😘
❗️ 🔥 💥 ⚡️ 🌩 ☄️ ‼️ ⚠️ 🚨
✅ ✔️ ☑️ 👍 👌 🆗 👏 💪 🤝 🙌 🫡
❌ ✖️ ❎ ⛔️ 🚫 🛑
⚜️ 💫 ⭐️ 🌟 ✨ 🎉 🎊 🎁 🏆 🥇 🥈 🥉 🏅 🎖 👑
😏 🙂 😀 😃 😄 😁 😆 😊 ☺️ 😇 🤗 🤩 😂 🤣 😅 🥳 😎 😉 😜
😕 😟 🙁 ☹️ 🤔 😐 😔 😞
😫 😭 😢 😩 😡
❓ ❔ ⁉️
💡 🔆 ☀️ 🌞 🔦
🌛 🌙 🌜
📈 🚀 📉 💹
🎥 📹 🎬 📽
📸 📷
🖼 🎨 🌅
🖥 💻 📱 ⌨️ 📺
🗓 📆 📅
⏰ ⌚️ ⏱ ⏳ ⌛️ 🕐
📑 📚 📖 📕 📗 📘 📙 🗂 📁 📂
🏛 🎓 🏫 👨‍🎓 👩‍🎓 🏢 🏦 🏤 🕌
🏘 🏠 🏡
🗺 📍 🌍 🌎 🌏 🌐
📝 ✍️ ✏️
✒️ 🖊 🖋
🗒 📄 📋 📜
📬 📩 ✉️ 📧 📨 📫
🔊 📢 📣 🔔 🔉
🔑 🔐 🔒 🗝
👛 💰 💵 💳 💸
🏷 📌 🔖 👕 👔 👚
🔗 📎 🖇
👨‍💼 👤 👩‍💼 🧑‍💼 💼 🧳
👨‍👦‍👦 👥 👪 👨‍👩‍👧‍👦 👨‍👩‍👦
💠 🔵 💎 🔷 🔹 🔘 🟦
⤴️ ♻️ 🔄 🔁
➡️ 👉 ▶️
⬅️ 👈 ◀️
⬇️ 👇 🔽
⬆️ 👆 ☝️ 🔼`;

const bare = (s) => s.replace(/[\uFE0F\u{1F3FB}-\u{1F3FF}]/gu, '');
const IDS = new Map(LIST.split(/[|\n]/).filter(Boolean).map((r) => r.split(' ')).map(([e, id]) => [bare(e), id]));
const ALL = new Map(IDS);
for (const row of SIMILAR.split('\n').filter(Boolean)) {
  const [to, ...from] = row.split(' ').map(bare);
  for (const e of from) if (!ALL.has(e)) ALL.set(e, IDS.get(to));
}
// Uzunlari oldin: 👨‍👦‍👦 ichidagi 👨 alohida olinmasin; ZWJ bilan davom etsa, bu boshqa emoji
const FIND = new RegExp(`(?<!\\u200d)(?:${[...ALL.keys()].sort((a, b) => b.length - a.length)
  .map((e) => [...e].map((ch) => `${ch}\\uFE0F?`).join('')).join('|')})[\\u{1F3FB}-\\u{1F3FF}]?(?![\\u200d\\u{1F3FB}-\\u{1F3FF}\\uFE0F])`, 'gu');
const MAX = 100; // Telegram bitta xabarda shundan ortig'ini ko'rsatmaydi

/** Matndagi emojilar uchun custom_emoji belgilari; `taken` - foydalanuvchi o'zi qo'ygan premium emojilar. */
function premiumEntities(text, entities = [], taken = []) {
  const busy = [...taken, ...entities.filter((e) => ['code', 'pre'].includes(e.type))];
  const out = [...taken];
  for (const m of (text || '').matchAll(FIND)) {
    if (out.length >= MAX) break;
    const offset = m.index, length = m[0].length;
    if (busy.some((e) => e.offset < offset + length && offset < e.offset + e.length)) continue;
    out.push({ type: 'custom_emoji', offset, length, custom_emoji_id: ALL.get(bare(m[0])) });
  }
  return out;
}
const hasPremium = (m) => !!m && [...(m.entities || []), ...(m.caption_entities || [])].some((e) => e.type === 'custom_emoji');

/** Matnni solishtirish uchun kalit: emoji va bo'shliqlarsiz (Telegram emojini almashtirib yuborishi mumkin). */
const textKey = (s) => (s || '').replace(/[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\uFE0F\u200D]/gu, '').replace(/\s+/g, ' ').trim();

module.exports = { textKey, ALL_IDS: ALL, premiumEntities, hasPremium, EMOJI_IDS: IDS, bare };
