// Плановая проверка: присылает уведомление, когда на нужных сеансах появляются места.
//
// Настройки через переменные окружения:
//   DATES        даты через запятую, напр. "2027-01-01"; пусто = все активные даты календаря
//   TIME_FROM    самое раннее начало сеанса, "HH:MM" (необязательно)
//   TIME_TO      самое позднее начало сеанса, "HH:MM" (необязательно)
//   MIN_SEATS    сколько мест нужно (по умолчанию 1)
//   INTERVAL_MIN раз во сколько минут проверять; 0 = одна проверка и выход (для cron)
//   TG_TOKEN, TG_CHAT_ID  бот и чат в Telegram (без них уведомления печатаются в консоль)
//   STATE_FILE   где хранить прошлое состояние (по умолчанию ./state.json)
const fs = require('fs');
const { fetchDays, WIDGET_URL } = require('./afisha');
const { send } = require('./telegram');

const env = process.env;
const DATES = (env.DATES || '').split(',').map(s => s.trim()).filter(Boolean);
const TIME_FROM = env.TIME_FROM || '00:00';
const TIME_TO = env.TIME_TO || '23:59';
const MIN_SEATS = Number(env.MIN_SEATS || 1);
const INTERVAL_MIN = Number(env.INTERVAL_MIN ?? 10);
const STATE_FILE = env.STATE_FILE || __dirname + '/state.json';
const log = (...a) => console.log(new Date().toISOString(), ...a);

async function check() {
  const prev = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {};
  const { days } = await fetchDays(DATES.length ? DATES : null);
  const next = {}, alerts = [];
  for (const [date, day] of Object.entries(days)) {
    if (day.status === 'absent') log(`${date}: даты пока нет в календаре`);
    if (day.status === 'closed') log(`${date}: дата неактивна — билетов нет / продажа не открыта`);
    for (const s of day.sessions) {
      const hhmm = s.time.slice(11, 16);
      if (hhmm < TIME_FROM || hhmm > TIME_TO) continue;
      const ok = s.seats >= MIN_SEATS;
      next[s.time] = { seats: s.seats, ok };
      log(`${date} ${hhmm}  мест: ${s.seats}  от ${s.minPrice} ₽${ok ? '' : '  (мало/нет)'}`);
      if (ok && !prev[s.time]?.ok)
        alerts.push(`✅ ${date} ${hhmm}–${(s.endTime || '').slice(11, 16)}: ${s.seats} мест, от ${s.minPrice} ₽`);
    }
  }
  fs.writeFileSync(STATE_FILE, JSON.stringify(next, null, 1));
  if (alerts.length) await send(`Каток «Лужники» — появились билеты:\n${alerts.join('\n')}\n\n${WIDGET_URL}`);
  else log('Новых билетов нет');
}

(async () => {
  do {
    try { await check(); } catch (e) { log('Ошибка проверки:', e.message); process.exitCode = 1; }
    if (INTERVAL_MIN > 0) await new Promise(r => setTimeout(r, INTERVAL_MIN * 60000));
  } while (INTERVAL_MIN > 0);
})();
