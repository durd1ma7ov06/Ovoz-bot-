'use strict';
// Bot ichidagi xabar va tugmalarning ko'rinishi: ro'yxatdagi premium emojilar matnda ham, tugma ikonkasida ham chiqadi.
// Telegram buni bot egasida Premium bo'lsa shaxsiy yozishmada ruxsat beradi; bo'lmasa hammasi oddiy emoji bilan qoladi.
const { premiumEntities, hasPremium, ALL_IDS, EMOJI_IDS, bare } = require('./emoji');

// Faqat bot menyulari uchun: ro'yxatda yo'q belgilar o'rniga ma'nosi yaqini
const UI = { '🗑': '❌', '🗳': '📥', '🟢': '✅', '🔒': '🔑', '🛡': '🔰', '🔓': '🔑', '🔴': '❗️', '⚡️': '➡️', '🔥': '📈', '🙂': '👨‍💼', '🤖': '🖥', '↩️': '⤴️', '👥': '👨‍👦‍👦' };
const uiId = (e) => EMOJI_IDS.get(bare(UI[e] || UI[`${e}\uFE0F`] || '')) || ALL_IDS.get(bare(e));
const LEAD = /^(\p{Extended_Pictographic}\uFE0F?(?:\u200d\p{Extended_Pictographic}\uFE0F?)*)\s+(?=[\p{L}\p{N}«@])/u;
const EXTRA = new RegExp(Object.keys(UI).map((e) => `${bare(e)}\\uFE0F?`).join('|'), 'gu');
const MEDAL = /[🥇🥈🥉]/u; // o'rinlar bir-biridan farq qilib tursin

function uiEntities(text) {
  const extra = [...text.matchAll(EXTRA)].map((m) => ({ type: 'custom_emoji', offset: m.index, length: m[0].length, custom_emoji_id: uiId(bare(m[0])) }));
  return premiumEntities(text, [], extra.slice(0, 60)).filter((e) => !MEDAL.test(text.slice(e.offset, e.offset + e.length)));
}

const styleOf = (b) => {
  const d = b.callback_data || '';
  if (/^(dd|k:rmy|a:rmy|g:d[cb]):/.test(d)) return 'danger';
  if (/^(w:pub:1|g:pub|b:)/.test(d) || /^Ha, /.test(b.text)) return 'success';
  return undefined;
};
/** Tugma boshidagi emoji premium ikonkaga aylanadi. */
function uiButton(b, icons) {
  const out = { ...b };
  const style = b.style || styleOf(b);
  if (style) out.style = style;
  const m = icons && b.text.match(LEAD);
  const id = m && !MEDAL.test(m[1]) && uiId(m[1]);
  if (id) {
    out.icon_custom_emoji_id = id;
    out.text = b.text.slice(m[0].length);
  }
  return out;
}
function uiMarkup(markup, icons) {
  const key = markup && (markup.inline_keyboard ? 'inline_keyboard' : markup.keyboard ? 'keyboard' : null);
  return key ? { ...markup, [key]: markup[key].map((row) => row.map((b) => uiButton(b, icons))) } : markup;
}

class UiPart {
  uiPremium() { return this.q("SELECT v FROM meta WHERE k='ui_premium'").get()?.v !== '0'; }

  /** sendMessage / editMessageText: shaxsiy yozishmadagi bot xabari. */
  async ui(method, p) {
    const entities = uiEntities(p.text);
    const icons = this.uiPremium() && !this.iconsOff;
    const full = { ...p, reply_markup: uiMarkup(p.reply_markup, icons) };
    if (entities.length) full.entities = entities;
    let r;
    try {
      r = await this.api(method, full);
    } catch (e) {
      if (e.code !== 400 || /not modified|chat not found|to edit not found|MESSAGE_ID_INVALID|can't be edited/i.test(e.message)) throw e;
      this.log(`Bezakli xabar o‘tmadi: ${e.message}`);
      r = await this.api(method, p); // bezaksiz
      this.iconsOff = true;
      return r;
    }
    // Egasida Premium tugasa, Telegram emojini oddiyga aylantiradi: ikonkalar ham matnga qaytadi
    if (entities.length && r && r.message_id && hasPremium(r) !== this.uiPremium()) {
      this.q("INSERT OR REPLACE INTO meta VALUES('ui_premium',?)").run(hasPremium(r) ? '1' : '0');
    }
    return r;
  }
}

module.exports = { UiPart, uiEntities, uiMarkup };
