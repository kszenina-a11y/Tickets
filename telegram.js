// Отправка сообщений в Telegram. Без TG_TOKEN сообщения печатаются в консоль.
const raw = process.env.TG_TOKEN || '';
// Токен мог быть вставлен с пробелами, словом bot или целым адресом — берём только сам токен.
const TOKEN = (raw.match(/\d{6,}:[A-Za-z0-9_-]{30,}/) || [raw.trim()])[0];
const CHAT_ID = (process.env.TG_CHAT_ID || '').trim();

async function api(method, body) {
  if (!TOKEN) return { ok: false, description: 'TG_TOKEN не задан' };
  const res = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}),
  });
  return res.json();
}

async function send(text, extra = {}, chatId = CHAT_ID) {
  console.log('→ Telegram:\n' + text);
  if (!TOKEN || !chatId) return;
  const r = await api('sendMessage', { chat_id: chatId, text, disable_web_page_preview: true, ...extra });
  if (!r.ok) console.log('Telegram ошибка:', r.description);
}

module.exports = { api, send, CHAT_ID, hasToken: !!TOKEN };
