// Отслеживание билетов на каток «Лужники» через публичный виджет Афиши.
// Открывает страницу виджета в headless-браузере, по очереди нажимает нужные даты
// и читает расписание, которое страница загружает сама. Когда появляются места
// (или сеанс впервые появляется в продаже), шлёт уведомление в Telegram.
//
// Настройки через переменные окружения:
//   DATES        даты через запятую, напр. "2026-12-31,2027-01-02"; пусто = все даты в календаре
//   TIME_FROM    самое раннее начало сеанса, "HH:MM" (необязательно)
//   TIME_TO      самое позднее начало сеанса, "HH:MM" (необязательно)
//   MIN_SEATS    сколько мест нужно (по умолчанию 1)
//   INTERVAL_MIN раз во сколько минут проверять; 0 = одна проверка и выход (для cron)
//   TG_TOKEN, TG_CHAT_ID  бот и чат в Telegram (без них уведомления печатаются в консоль)
//   STATE_FILE   где хранить прошлое состояние (по умолчанию ./state.json)

const { chromium } = require('playwright');
const fs = require('fs');

const WIDGET_URL = 'https://www.afisha.ru/w/places/55725807/e6fbf30e-3a0f-46df-87e6-c88bccee27d0/https%3A%2F%2Fwww.luzhniki.ru%2Fobjects%2Fmultimedijnyj-katok-v-luzhnikah%2F?embedType=redirect';
const env = process.env;
// Токен мог быть вставлен с пробелами, словом bot или целым адресом — берём только сам токен.
if (env.TG_TOKEN) env.TG_TOKEN = (env.TG_TOKEN.match(/\d{6,}:[A-Za-z0-9_-]{30,}/) || [env.TG_TOKEN.trim()])[0];
if (env.TG_CHAT_ID) env.TG_CHAT_ID = env.TG_CHAT_ID.trim();
const DATES = (env.DATES || '').split(',').map(s => s.trim()).filter(Boolean);
const TIME_FROM = env.TIME_FROM || '00:00';
const TIME_TO = env.TIME_TO || '23:59';
const MIN_SEATS = Number(env.MIN_SEATS || 1);
const INTERVAL_MIN = Number(env.INTERVAL_MIN ?? 10);
const STATE_FILE = env.STATE_FILE || __dirname + '/state.json';

const log = (...a) => console.log(new Date().toISOString(), ...a);

async function fetchSessions() {
  const browser = await chromium.launch(env.CHROME_PATH ? { executablePath: env.CHROME_PATH } : {});
  const page = await browser.newPage();
  const byDate = {};          // date -> sessions[]
  let calendar = [];
  page.on('response', async r => {
    if (!r.url().includes('/api/v21/places/') || !r.url().includes('/schedule')) return;
    try {
      const d = await r.json();
      const sel = d.filters?.find(f => f.name === 'ondate');
      if (sel) calendar = sel.options.filter(o => !o.isDisabled).map(o => o.value);
      const date = sel?.options.find(o => o.isSelected)?.value;
      const sessions = (d.creationSchedules || []).flatMap(c => c.sessions.map(s => ({ ...s, title: c.creation.name, link: c.creation.siteLink })));
      if (date) byDate[date] = sessions;
    } catch (e) { log('Не удалось разобрать ответ:', e.message); }
  });
  try {
    await page.goto(WIDGET_URL, { waitUntil: 'networkidle', timeout: 60000 });
    const targets = DATES.length ? DATES : calendar;
    for (const date of targets) {
      if (byDate[date]) continue;
      const btn = page.locator(`button[data-value="${date}"]`);
      if (!(await btn.count())) { log(`${date}: даты пока нет в календаре`); byDate[date] = []; continue; }
      if (await btn.isDisabled()) { log(`${date}: дата неактивна — билетов нет / продажа не открыта`); byDate[date] = []; continue; }
      const resp = page.waitForResponse(r => r.url().includes('/schedule') && r.url().includes(date), { timeout: 20000 })
        .catch(() => log(`Нет ответа для ${date}`));
      await btn.evaluate(el => el.click()).catch(e => log(`Не удалось нажать ${date}: ${e.message.split('\n')[0]}`));
      await resp;
      await page.waitForTimeout(500);
    }
    if (DATES.length) for (const k of Object.keys(byDate)) if (!DATES.includes(k)) delete byDate[k];
  } finally { await browser.close(); }
  return byDate;
}

async function notify(text) {
  log('УВЕДОМЛЕНИЕ:\n' + text);
  if (!env.TG_TOKEN || !env.TG_CHAT_ID) return;
  const res = await fetch(`https://api.telegram.org/bot${env.TG_TOKEN}/sendMessage`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: env.TG_CHAT_ID, text, disable_web_page_preview: true }),
  });
  if (!res.ok) log('Telegram ошибка:', res.status, await res.text());
}

async function check() {
  const prev = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {};
  const byDate = await fetchSessions();
  const next = {}, alerts = [];
  for (const [date, sessions] of Object.entries(byDate)) {
    for (const s of sessions) {
      const hhmm = s.time.slice(11, 16);
      if (hhmm < TIME_FROM || hhmm > TIME_TO) continue;
      const seats = s.hasAvailablePlaces ? (s.availablePlacesCount ?? 0) : 0;
      const ok = seats >= MIN_SEATS;
      next[s.id] = { time: s.time, seats, ok };
      log(`${date} ${hhmm}  мест: ${seats}  от ${s.minPrice} ₽${ok ? '' : '  (нет)'}`);
      if (ok && !prev[s.id]?.ok)
        alerts.push(`✅ ${date} ${hhmm}–${(s.endTime || '').slice(11, 16)}: ${seats} мест, от ${s.minPrice} ₽`);
    }
  }
  fs.writeFileSync(STATE_FILE, JSON.stringify(next, null, 1));
  if (alerts.length) await notify(`Каток «Лужники» — появились билеты:\n${alerts.join('\n')}\n\n${WIDGET_URL}`);
  else log('Новых билетов нет');
}

(async () => {
  do {
    try { await check(); } catch (e) { log('Ошибка проверки:', e.message); }
    if (INTERVAL_MIN > 0) await new Promise(r => setTimeout(r, INTERVAL_MIN * 60000));
  } while (INTERVAL_MIN > 0);
})();
