// 内閣府の祝日一覧と祝日法に基づく、2000〜2099年の銀行営業日。
// https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html
const holidays = new Map();
const dayMs = 86400000;

function holidaysForYear(year) {
  if (holidays.has(year)) return holidays.get(year);
  const days = new Set();
  const add = (month, day) => days.add(Date.UTC(year, month - 1, day));
  const monday = (month, week) => {
    const weekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    add(month, 1 + (8 - weekday) % 7 + 7 * (week - 1));
  };
  add(1, 1);
  monday(1, 2);
  add(2, 11);
  if (year >= 2020) add(2, 23);
  // 2000〜2099年の春分・秋分の近似式。将来分は官報での確定前の推定日。
  const offset = 0.242194 * (year - 2000) - Math.floor((year - 2000) / 4);
  add(3, Math.floor(20.69115 + offset));
  add(4, 29);
  add(5, 3);
  add(5, 5);
  if (year >= 2007) add(5, 4);
  if (year === 2020 || year === 2021) {
    add(7, year === 2020 ? 23 : 22);
    add(7, year === 2020 ? 24 : 23);
    add(8, year === 2020 ? 10 : 8);
  } else {
    if (year < 2003) add(7, 20);
    else monday(7, 3);
    if (year >= 2016) add(8, 11);
    monday(10, 2);
  }
  if (year < 2003) add(9, 15);
  else monday(9, 3);
  add(9, Math.floor(23.09 + offset));
  add(11, 3);
  add(11, 23);
  if (year < 2019) add(12, 23);
  if (year === 2019) {
    add(5, 1);
    add(10, 22);
  }
  // 祝日に挟まれた休日と、日曜日の祝日の振替休日。
  const national = [...days];
  for (const date of national) {
    if (days.has(date + 2 * dayMs)) days.add(date + dayMs);
  }
  for (const date of national) {
    if (new Date(date).getUTCDay() !== 0) continue;
    let substitute = date + dayMs;
    while (year >= 2007 && days.has(substitute)) substitute += dayMs;
    days.add(substitute);
  }
  add(12, 31);
  add(1, 2);
  add(1, 3);
  holidays.set(year, days);
  return days;
}

function businessDay(time) {
  const date = new Date(time);
  const weekday = date.getUTCDay();
  return weekday !== 0 && weekday !== 6 && !holidaysForYear(date.getUTCFullYear()).has(time);
}

export function scheduledDate(month, day, holiday) {
  if (!Number.isInteger(day) || day < 1 || day > 31) return null;
  const [year, index] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, index, 0)).getUTCDate();
  let time = Date.UTC(year, index - 1, Math.min(day, last));
  if (holiday === 'previous' || holiday === 'next') {
    const step = holiday === 'previous' ? -dayMs : dayMs;
    while (!businessDay(time)) time += step;
  }
  return new Date(time).toISOString().slice(0, 10);
}
