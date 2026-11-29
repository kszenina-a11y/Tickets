// Telegram-бот по запросу: «проверь билеты», «проверь 31 декабря» и т.п.
// Обычно сообщения принимает Cloudflare Worker (cloudflare/worker.js): он сразу отвечает «Принял»
// и запускает bot.yml с запросами в JOBS, а здесь выполняется только `node bot.js run`.
// Запасной режим без Worker'а (если webhook бота не подключён):
//   node bot.js poll — забирает новые сообщения, отвечает на простые, проверки складывает в jobs.json
//   node bot.js run  — открывает виджет Афиши и отвечает на проверки
// Отвечает только владельцу (TG_CHAT_ID); сообщения от других людей игнорируются.
const fs = require('fs');
const { api, send, CHAT_ID, hasToken } = require('./telegram');

const JOBS_FILE = __dirname + '/jobs.json';
// Сеанс, на который настроено push-уведомление (как в .github/workflows/watch.yml)
const WATCH = { date: process.env.WATCH_DATE || '2027-01-01', from: process.env.WATCH_FROM || '15:00', to: process.env.WATCH_TO || '20:00', seats: Number(process.env.WATCH_SEATS || 3) };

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
// Год не указан → ближайшая такая дата, начиная с сегодняшней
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

// Разбор текста сообщения → { kind: 'watch' | 'date' | 'help' | 'unknown', date? }
function parse(text) {
  const s = (text || '').toLowerCase().replace(/ё/g, 'е').replace(/@\w+/g, '').trim();
  const norm = t => t.toLowerCase().replace(/ё/g, 'е').trim();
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

// Кнопки под полем ввода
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

async function poll() {
  if (!hasToken || !CHAT_ID) { console.log('Нужны секреты TG_TOKEN (или BOTTG) и TG_CHAT_ID'); process.exit(1); }
  const u = await api('getUpdates', { timeout: 0, allowed_updates: ['message'] });
  if (!u.ok) { console.log('Telegram ошибка:', u.description); process.exit(1); }
  const updates = u.result || [];
  if (updates.length) await api('getUpdates', { offset: updates[updates.length - 1].update_id + 1, timeout: 0 }); // подтверждаем, чтобы не обработать повторно
  const jobs = [];
  for (const up of updates) {
    const msg = up.message;
    if (!msg?.text || String(msg.chat.id) !== CHAT_ID) continue; // чужие сообщения игнорируем
    const cmd = parse(msg.text);
    console.log('Сообщение:', JSON.stringify(msg.text), '→', JSON.stringify(cmd));
    if (cmd.kind === 'help') await send(HELP, KEYBOARD);
    else if (cmd.kind === 'askdate') await send('На какую дату проверить? Напишите, например: 31.12, 5 января или 2027-01-03.', KEYBOARD);
    else if (cmd.kind === 'unknown') await send('Не понял 🙈 Нажмите кнопку внизу или напишите дату, например 31.12. «Помощь» — список команд.', KEYBOARD);
    else {
      const what = cmd.kind === 'watch' ? `ваш сеанс ${humanDate(WATCH.date)}` : humanDate(cmd.date);
      const key = cmd.kind === 'watch' ? 'watch' : cmd.date;
      if (jobs.some(j => (j.kind === 'watch' ? 'watch' : j.date) === key)) continue; // одинаковые запросы проверяем один раз
      await send(`🔎 Проверяю ${what}, это займёт около минуты…`, KEYBOARD);
      jobs.push(cmd);
    }
  }
  fs.writeFileSync(JOBS_FILE, JSON.stringify(jobs));
  console.log(`Новых сообщений: ${updates.length}, проверок: ${jobs.length}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `has_jobs=${jobs.length > 0}\n`);
}

function formatSession(s) {
  return `${s.time.slice(11, 16)}–${(s.endTime || '').slice(11, 16)}: ${s.seats ? s.seats + ' мест' : 'мест нет'}, от ${s.minPrice} ₽`;
}

function dayNote(day, lastCalendarDate) {
  if (day.status === 'absent') return `Этой даты ещё нет в календаре Афиши — продажа не открыта.${lastCalendarDate ? ` Сейчас календарь доходит до ${humanDate(lastCalendarDate)}.` : ''}`;
  if (day.status === 'closed') return 'Дата в календаре неактивна: билетов нет или продажа ещё не открыта.';
  if (!day.sessions.length) return 'Сеансов на эту дату не нашлось.';
  return null;
}

// Проверки приходят из Cloudflare Worker (переменная JOBS) или из jobs.json (режим poll).
function loadJobs() {
  let raw = process.env.JOBS;
  if (!raw && fs.existsSync(JOBS_FILE)) raw = fs.readFileSync(JOBS_FILE, 'utf8');
  let list = [];
  try { list = JSON.parse(raw || '[]'); } catch { console.log('Не удалось разобрать JOBS'); }
  // Пропускаем только известные виды запросов
  return (Array.isArray(list) ? list : []).filter(j =>
    j && (j.kind === 'watch' || (j.kind === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(j.date)))).slice(0, 5);
}

async function run() {
  if (process.env.SEND_MENU === 'true') await send(HELP, KEYBOARD);
  const jobs = loadJobs();
  if (!jobs.length) { console.log('Проверок нет'); return; }
  const { fetchDays, WIDGET_URL } = require('./afisha');
  const dates = [...new Set(jobs.map(j => j.kind === 'watch' ? WATCH.date : j.date))];
  let result;
  try { result = await fetchDays(dates); }
  catch (e) { await send(`😕 Не получилось открыть расписание Афиши: ${e.message.split('\n')[0]}. Попробуйте позже.`); process.exit(1); }
  const { days, lastCalendarDate } = result;
  for (const j of jobs) {
    if (j.kind === 'watch') {
      const day = days[WATCH.date];
      const fit = day.sessions.filter(s => { const t = s.time.slice(11, 16); return t >= WATCH.from && t <= WATCH.to; });
      const good = fit.filter(s => s.seats >= WATCH.seats);
      let text = `🎟 Ваш сеанс: ${humanDate(WATCH.date)}, начало ${WATCH.from}–${WATCH.to}, нужно ${WATCH.seats} места\n\n`;
      const note = dayNote(day, lastCalendarDate);
      if (note) text += `❌ ${note}`;
      else if (!fit.length) text += `❌ Сеансов с началом ${WATCH.from}–${WATCH.to} нет. Все сеансы дня:\n${day.sessions.map(formatSession).join('\n')}`;
      else text += `${good.length ? '✅ Можно покупать!' : '❌ Пока не хватает мест.'}\n${fit.map(formatSession).join('\n')}${good.length ? `\n\n${WIDGET_URL}` : ''}`;
      await send(text);
    } else {
      const day = days[j.date];
      const note = dayNote(day, lastCalendarDate);
      const free = day.sessions.filter(s => s.seats > 0);
      const text = `📅 ${humanDate(j.date)}\n\n` + (note ? `❌ ${note}` : `${day.sessions.map(formatSession).join('\n')}${free.length ? `\n\n${WIDGET_URL}` : ''}`);
      await send(text);
    }
  }
}

if (require.main === module) {
  const mode = process.argv[2];
  (mode === 'poll' ? poll() : mode === 'run' ? run() : Promise.reject(new Error('Использование: node bot.js poll|run')))
    .catch(e => { console.log('Ошибка:', e.message); process.exit(1); });
}
module.exports = { parse, humanDate };
