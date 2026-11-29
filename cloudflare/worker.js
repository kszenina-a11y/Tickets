// Cloudflare Worker — мгновенный приёмник сообщений для Telegram-бота «Билеты Лужники».
// Telegram сразу присылает сюда каждое сообщение (webhook). Worker в ту же секунду отвечает
// «Принял, проверяю…» и запускает проверку в GitHub Actions (bot.yml), а она присылает результат.
//
// Секреты Worker'а (Settings → Variables and Secrets):
//   TG_TOKEN   — токен бота от @BotFather
//   TG_CHAT_ID — ваш chat id (бот отвечает только вам)
//   GH_TOKEN   — ключ GitHub с правом Actions: Read and write на репозиторий Tickets
// После сохранения секретов откройте https://<адрес-worker'а>/setup — он подключит бота.

const REPO = 'kszenina-a11y/Tickets';
const WORKFLOW = 'bot.yml';
const WATCH = { date: '2027-01-01', from: '15:00', to: '20:00', seats: 3 }; // как в watch.yml

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const WEEKDAYS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const pad = n => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
function moscowToday() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date()).map(x => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day };
}
function addDays({ y, m, d }, n) { const t = new Date(Date.UTC(y, m - 1, d + n)); return iso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()); }
function validDate(y, m, d) { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCMonth() === m - 1 && t.getUTCDate() === d; }
function withYear(m, d) {
  const t = moscowToday();
  const y = (m < t.m || (m === t.m && d < t.d)) ? t.y + 1 : t.y;
  return validDate(y, m, d) ? iso(y, m, d) : null;
}
function humanDate(date) {
  const [y, m, d] = date.split('-').map(Number);
  const wd = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${d} ${MONTHS[m - 1]}${y !== moscowToday().y ? ' ' + y : ''} (${wd})`;
}
const shortDate = date => { const [y, m, d] = date.split('-').map(Number); return `${d}.${pad(m)}.${y}`; };

const BTN = {
  watch: `Проверь билеты на ${shortDate(WATCH.date)}`,
  today: 'Проверь на сегодня',
  tomorrow: 'Проверь на завтра',
  ask: 'Проверь на конкретную дату',
};
const KEYBOARD = { reply_markup: { keyboard: [[{ text: BTN.watch }], [{ text: BTN.today }, { text: BTN.tomorrow }], [{ text: BTN.ask }]], resize_keyboard: true, is_persistent: true } };

const HELP = `Я слежу за билетами на каток «Лужники».

Что я умею:
• «${BTN.watch}» — проверю ваш сеанс: начало ${WATCH.from}–${WATCH.to}, нужно от ${WATCH.seats} мест.
• «${BTN.today}» / «${BTN.tomorrow}» — покажу все сеансы на этот день.
• «${BTN.ask}» — спрошу дату. Можно и сразу написать её: «31.12», «5 января», «2026-12-31».

На каждый запрос сразу отвечу «Принял», а результат пришлю примерно через минуту.
Push-уведомление придёт само, когда на ваш сеанс появятся места.

Кнопки — под полем ввода. Если они скрыты, нажмите значок клавиатуры справа от поля.`;

// Разбор текста → { kind: 'watch' | 'date' | 'askdate' | 'help' | 'unknown', date? }
function parse(text) {
  const norm = t => t.toLowerCase().replace(/ё/g, 'е').trim();
  const s = norm(text || '').replace(/@\w+/g, '').trim();
  if (s === norm(BTN.watch)) return { kind: 'watch' };
  if (s === norm(BTN.ask)) return { kind: 'askdate' };
  if (!s || /^\/?(start|help|помощь|помоги|команды|привет|здравствуй|хай|hi|hello)(?![а-яa-z])/.test(s)) return { kind: 'help' };
  let m;
  if ((m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/))) return validDate(+m[1], +m[2], +m[3]) ? { kind: 'date', date: iso(+m[1], +m[2], +m[3]) } : { kind: 'unknown' };
  if ((m = s.match(/\b(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?\b/))) {
    const d = +m[1], mo = +m[2];
    let y = m[3] ? +m[3] : null; if (y && y < 100) y += 2000;
    const date = y ? (validDate(y, mo, d) ? iso(y, mo, d) : null) : withYear(mo, d);
    return date ? { kind: 'date', date } : { kind: 'unknown' };
  }
  if ((m = s.match(/\b(\d{1,2})\s+([а-я]+)(?:\s+(\d{4}))?/))) {
    const mo = MONTHS.findIndex(name => m[2].startsWith(name.slice(0, 3))) + 1;
    if (mo) {
      const d = +m[1], y = m[3] ? +m[3] : null;
      const date = y ? (validDate(y, mo, d) ? iso(y, mo, d) : null) : withYear(mo, d);
      return date ? { kind: 'date', date } : { kind: 'unknown' };
    }
  }
  if (/послезавтра/.test(s)) return { kind: 'date', date: addDays(moscowToday(), 2) };
  if (/завтра/.test(s)) return { kind: 'date', date: addDays(moscowToday(), 1) };
  if (/сегодня/.test(s)) return { kind: 'date', date: addDays(moscowToday(), 0) };
  if (/(провер|билет|статус|check)/.test(s)) return { kind: 'watch' };
  return { kind: 'unknown' };
}

// ——— Telegram и GitHub ———
const cleanToken = raw => ((raw || '').match(/\d{6,}:[A-Za-z0-9_-]{30,}/) || [(raw || '').trim()])[0];
async function tg(token, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}),
  });
  return r.json();
}
async function secretFor(token) { // секрет для проверки, что запрос пришёл от Telegram
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('luzhniki-webhook:' + token));
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 48);
}
function github(env, path, init = {}) {
  return fetch(`https://api.github.com/repos/${REPO}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${(env.GH_TOKEN || '').trim()}`, accept: 'application/vnd.github+json', 'user-agent': 'luzhniki-bot-worker', 'x-github-api-version': '2022-11-28', ...(init.headers || {}) },
  });
}
async function startCheck(env, jobs) {
  const r = await github(env, `/actions/workflows/${WORKFLOW}/dispatches`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ref: 'main', inputs: { jobs: JSON.stringify(jobs) } }),
  });
  return r.status === 204 ? null : `GitHub ответил ${r.status}: ${(await r.text()).slice(0, 200)}`;
}

async function handle(update, env, token) {
  const msg = update.message;
  const chatId = (env.TG_CHAT_ID || '').trim();
  if (!msg?.text || String(msg.chat.id) !== chatId) return; // отвечаем только владельцу
  const say = (text, extra = KEYBOARD) => tg(token, 'sendMessage', { chat_id: chatId, text, disable_web_page_preview: true, ...extra });
  const cmd = parse(msg.text);
  if (cmd.kind === 'help') return say(HELP);
  if (cmd.kind === 'askdate') return say('На какую дату проверить? Напишите, например: 31.12, 5 января или 2027-01-03.');
  if (cmd.kind === 'unknown') return say('Не понял 🙈 Нажмите кнопку внизу или напишите дату, например 31.12. «Помощь» — список команд.');
  const what = cmd.kind === 'watch' ? `ваш сеанс ${humanDate(WATCH.date)}` : humanDate(cmd.date);
  await say(`✅ Принял! Проверяю ${what}.\nЭто займёт около минуты — пришлю ответ, вам придёт уведомление.`);
  const err = await startCheck(env, [cmd]);
  if (err) await say(`😕 Не получилось запустить проверку. ${err}`);
}

async function setup(env, origin) {
  const lines = [];
  const token = cleanToken(env.TG_TOKEN);
  if (!token) lines.push('❌ Не задан секрет TG_TOKEN');
  if (!(env.TG_CHAT_ID || '').trim()) lines.push('❌ Не задан секрет TG_CHAT_ID');
  if (!(env.GH_TOKEN || '').trim()) lines.push('❌ Не задан секрет GH_TOKEN');
  if (token) {
    const me = await tg(token, 'getMe');
    if (!me.ok) lines.push(`❌ Токен бота не подошёл: ${me.description}`);
    else {
      const r = await tg(token, 'setWebhook', { url: `${origin}/telegram`, secret_token: await secretFor(token), allowed_updates: ['message'] });
      lines.push(r.ok ? `✅ Бот @${me.result.username} подключён к этому Worker'у` : `❌ Не удалось подключить бота: ${r.description}`);
    }
  }
  if ((env.GH_TOKEN || '').trim()) {
    const r = await github(env, `/actions/workflows/${WORKFLOW}`);
    lines.push(r.ok ? '✅ Ключ GitHub работает' : `❌ Ключ GitHub не подошёл (код ${r.status}). Проверьте, что выбран репозиторий Tickets и право Actions: Read and write`);
  }
  if (lines.every(l => l.startsWith('✅'))) lines.push('', 'Готово! Напишите боту «Помощь».');
  return new Response(lines.join('\n'), { headers: { 'content-type': 'text/plain; charset=utf-8' } });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const token = cleanToken(env.TG_TOKEN);
    if (request.method === 'GET' && url.pathname === '/setup') return setup(env, url.origin);
    if (request.method === 'POST' && url.pathname === '/telegram') {
      if (!token || request.headers.get('x-telegram-bot-api-secret-token') !== await secretFor(token)) return new Response('forbidden', { status: 403 });
      const update = await request.json().catch(() => ({}));
      ctx.waitUntil(handle(update, env, token).catch(e => console.log('Ошибка:', e.message)));
      return new Response('ok');
    }
    return new Response('Бот «Билеты Лужники» работает. Для подключения откройте /setup', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
  },
};

