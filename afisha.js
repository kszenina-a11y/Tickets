// Чтение расписания катка «Лужники» из публичного виджета Афиши.
// Страница открывается в headless-браузере как у обычного посетителя; нужные даты
// нажимаются в календаре, а расписание берётся из ответов, которые загружает сама страница.
const { chromium } = require('playwright');

const WIDGET_URL = 'https://www.afisha.ru/w/places/55725807/e6fbf30e-3a0f-46df-87e6-c88bccee27d0/https%3A%2F%2Fwww.luzhniki.ru%2Fobjects%2Fmultimedijnyj-katok-v-luzhnikah%2F?embedType=redirect';

// dates: массив 'YYYY-MM-DD' или null (все активные даты календаря).
// Возвращает { days: { date: { status: 'open'|'closed'|'absent', sessions } }, lastCalendarDate }
//   open   — дата активна, sessions — сеансы (time, endTime, minPrice, seats)
//   closed — дата есть в календаре, но неактивна: билетов нет или продажа не открыта
//   absent — даты ещё нет в календаре
async function fetchDays(dates) {
  const fs = require('fs');
  const chrome = process.env.CHROME_PATH;
  // Готовый Chrome, если он есть (на машинах GitHub), иначе браузер Playwright
  const browser = await chromium.launch(chrome && fs.existsSync(chrome) ? { executablePath: chrome } : {});
  const page = await browser.newPage();
  const loaded = {};
  page.on('response', async r => {
    if (!r.url().includes('/api/v21/places/') || !r.url().includes('/schedule')) return;
    try {
      const d = await r.json();
      const date = d.filters?.find(f => f.name === 'ondate')?.options.find(o => o.isSelected)?.value;
      if (!date) return;
      loaded[date] = (d.creationSchedules || []).flatMap(c => c.sessions.map(s => ({
        time: s.time, endTime: s.endTime, minPrice: s.minPrice,
        seats: s.hasAvailablePlaces ? (s.availablePlacesCount ?? 0) : 0,
      })));
    } catch {}
  });
  const days = {};
  let lastCalendarDate = null;
  try {
    // Картинки, шрифты и сторонние счётчики не нужны — не загружаем их
    await page.route('**/*', route => {
      const req = route.request();
      const host = new URL(req.url()).hostname;
      if (['image', 'font', 'media'].includes(req.resourceType()) || !/(^|\.)afisha\.ru$/.test(host)) return route.abort();
      return route.continue();
    });
    const firstSchedule = page.waitForResponse(r => r.url().includes('/schedule'), { timeout: 45000 });
    await page.goto(WIDGET_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await firstSchedule;
    await page.waitForSelector('button[data-value]', { timeout: 30000 });
    const buttons = await page.$$eval('button[data-value]', bs => bs.map(b => ({ date: b.dataset.value, disabled: b.disabled })));
    lastCalendarDate = buttons.map(b => b.date).sort().pop() || null;
    const targets = dates || buttons.filter(b => !b.disabled).map(b => b.date);
    for (const date of targets) {
      const b = buttons.find(x => x.date === date);
      if (!b) { days[date] = { status: 'absent', sessions: [] }; continue; }
      if (b.disabled) { days[date] = { status: 'closed', sessions: [] }; continue; }
      if (!loaded[date]) {
        const resp = page.waitForResponse(r => r.url().includes('/schedule') && r.url().includes(date), { timeout: 20000 }).catch(() => null);
        await page.locator(`button[data-value="${date}"]`).evaluate(el => el.click());
        await resp;
        await page.waitForTimeout(500);
      }
      days[date] = { status: 'open', sessions: loaded[date] || [] };
    }
  } finally { await browser.close(); }
  return { days, lastCalendarDate };
}

module.exports = { fetchDays, WIDGET_URL };
