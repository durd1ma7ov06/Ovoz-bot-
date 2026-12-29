'use strict';
// Post matnidan odam taniydigan qismini olish: faqat heshteglardan iborat qatorlar tashlab ketiladi.
const tagOnly = (line) => /#/.test(line) && !/[\p{L}\p{N}]/u.test(line.replace(/[#@][\p{L}\p{N}_ʻʼ‘’'`]+/gu, ''));
const cut = (s, n) => ([...s].length > n ? [...s].slice(0, n - 1).join('').trimEnd() + '…' : s);
const lines = (text) => (text || '').split('\n').map((s) => s.trim()).filter((s) => /[\p{L}\p{N}]/u.test(s) && !tagOnly(s));
/** Birinchi mazmunli qator (konkurs reytingidagi nom). */
const heading = (text, n = 40) => cut(lines(text)[0] || '', n);
/** Postning boshlanishi: ko'pi bilan 3 qator. */
const opening = (text, n = 220) => cut(lines(text).slice(0, 3).join('\n'), n);
module.exports = { tagOnly, heading, opening };
