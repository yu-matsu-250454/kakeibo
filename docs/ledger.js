import {scheduledDate} from './calendar.js?v=7';

const defaultCards = ['1', '2', '3', '4', '5'];

function allCardIds(ledger) {
  const added = [...ledger.values.keys()]
    .filter(key => key.startsWith('card:'))
    .map(key => key.slice(5))
    .filter(id => !defaultCards.includes(id))
    .sort();
  return [...defaultCards, ...added];
}

export function isCardDeleted(ledger, id) {
  return ledger.values.get('deleted-card:' + id) === true;
}

export function cardIds(ledger) {
  return allCardIds(ledger).filter(id => !isCardDeleted(ledger, id));
}

export function deletedCardIds(ledger) {
  return allCardIds(ledger).filter(id => isCardDeleted(ledger, id));
}

export const monthNow = () => {
  const now = new Date();
  return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
};

export function shiftMonth(month, distance) {
  const [year, index] = month.split('-').map(Number);
  const offset = year * 12 + index - 1 + distance;
  return Math.floor(offset / 12) + '-' + String(offset % 12 + 1).padStart(2, '0');
}

export const validMonth = value => /^20\d\d-(0[1-9]|1[0-2])$/.test(value);
export const yen = value => Number.isSafeInteger(value) && Math.abs(value) <= 999999999999;
export const salaryStart = '2027-02';

export function schedule(start, amount, count) {
  if (!validMonth(start) || !yen(amount) || !Number.isInteger(count) || count < 1 || count > 120) {
    throw new Error('支払い月、金額、回数を確認してください。');
  }
  return Array.from({length: count}, (_, i) => ({month: shiftMonth(start, i), amount}));
}

export function emptyLedger() {
  return {values: new Map(), heads: new Map(), conflicts: [], ids: new Set()};
}

export function change(ledger, updates) {
  return {
    id: crypto.randomUUID(),
    time: new Date().toISOString(),
    entries: updates.map(([key, value]) => ({key, value, parents: ledger.heads.get(key) || []}))
  };
}

// 各項目の変更履歴から、後続の変更に置き換えられていない候補を求める。
export function merge(events) {
  const ledger = emptyLedger();
  const versions = new Map();
  const replaced = new Map();
  for (const event of events) {
    if (ledger.ids.has(event.id)) continue;
    ledger.ids.add(event.id);
    for (const entry of event.entries) {
      const {key, parents, value} = entry;
      if (!versions.has(key)) {
        versions.set(key, new Map());
        replaced.set(key, new Set());
      }
      const history = versions.get(key);
      if (history.has(event.id)) throw new Error('同じ項目が重複しています。');
      history.set(event.id, {id: event.id, time: event.time, value});
      for (const parent of parents) replaced.get(key).add(parent);
    }
  }
  for (const [key, history] of versions) {
    const previous = replaced.get(key);
    if ([...previous].some(id => !history.has(id))) {
      throw new Error('同期に必要なファイルが揃っていません。再読み込みしてください。');
    }
    const current = [...history.values()].filter(item => !previous.has(item.id));
    if (!current.length) throw new Error('変更履歴を確認してください。');
    current.sort((a, b) => a.id.localeCompare(b.id));
    ledger.heads.set(key, current.map(item => item.id));
    const choices = [...new Map(current.map(item => [JSON.stringify(item.value), item])).values()];
    if (choices.length > 1) ledger.conflicts.push({key, choices});
    ledger.values.set(key, choices[0].value);
  }
  return ledger;
}

export function cardName(ledger, card) {
  return ledger.values.get('card:' + card) || 'カード ' + card;
}

export function paymentDay(ledger, card) {
  const day = ledger.values.get('payment-day:' + card);
  return Number.isInteger(day) && day >= 1 && day <= 31 ? day : null;
}

export function paymentHoliday(ledger, card) {
  return ledger.values.get('payment-holiday:' + card) || '';
}

export function withdrawalDate(ledger, card, month) {
  const bill = ledger.values.get('bill:' + card + ':' + month);
  if (bill?.paid && bill.date) return bill.date;
  if (bill?.paid && bill.day) return scheduledDate(month, bill.day);
  return scheduledDate(month, paymentDay(ledger, card), paymentHoliday(ledger, card));
}

const dayOf = date => date ? Number(date.slice(8)) : null;

export function withdrawalDay(ledger, card, month) {
  return dayOf(withdrawalDate(ledger, card, month));
}

export function purchases(ledger, card) {
  return [...ledger.values].filter(([key, value]) => key.startsWith('purchase:') && value?.card === card);
}

export function recurringRules(ledger) {
  return [...ledger.values].filter(([key, value]) =>
    key.startsWith('recurring:') && value && !isCardDeleted(ledger, value.card));
}

export function appliesToMonth(rule, month) {
  if (month < rule.start || (rule.end && month > rule.end)) return false;
  if (rule.interval === 'once') return month === rule.start;
  return rule.interval === 'monthly' || month.slice(5) === rule.start.slice(5);
}

export function incomeRules(ledger) {
  return [...ledger.values].filter(([key, value]) => key.startsWith('income:') && value);
}

export function incomeForMonth(ledger, month) {
  const items = new Map();
  for (const [key, rule] of incomeRules(ledger)) {
    if (rule.kind === 'salary' && month < salaryStart) continue;
    if (!appliesToMonth(rule, month)) continue;
    const id = key.slice('income:'.length);
    const date = scheduledDate(month, rule.day, rule.holiday);
    items.set(id, {id, month, title: rule.title, kind: rule.kind, amount: rule.amount,
      date, day: dayOf(date), received: false});
  }
  // 入金済みの金額は、定期収入の変更や削除後もその月の記録として保持する。
  for (const [key, value] of ledger.values) {
    if (!key.startsWith('receipt:') || !key.endsWith(':' + month) || !value?.received) continue;
    const id = key.split(':')[1];
    const date = value.date ?? scheduledDate(month, value.day) ?? items.get(id)?.date ?? null;
    items.set(id, {...value, id, month, date, day: dayOf(date)});
  }
  return [...items.values()];
}

// 口座引き落としは定期支払いごとに独立した請求として記録する。
export function bankPayments(ledger, month) {
  const items = new Map();
  for (const [key, rule] of recurringRules(ledger)) {
    if (rule.card !== 'bank' || !appliesToMonth(rule, month)) continue;
    const id = 'bank-' + key.slice('recurring:'.length);
    const date = scheduledDate(month, rule.day, rule.holiday);
    items.set(id, {id, month, title: rule.title, amount: rule.amount, date, day: dayOf(date), paid: false});
  }
  for (const [key, bill] of ledger.values) {
    if (!key.startsWith('bill:bank-') || !key.endsWith(':' + month) || !bill.paid) continue;
    const id = key.split(':')[1];
    const date = bill.date ?? scheduledDate(month, bill.day) ?? items.get(id)?.date ?? null;
    items.set(id, {...bill, id, month, date, day: dayOf(date)});
  }
  return [...items.values()];
}

export function payments(ledger, card, ...requestedMonths) {
  if (isCardDeleted(ledger, card)) return [];
  const months = new Map();
  const add = (month, amount) => months.set(month, (months.get(month) || 0) + amount);
  for (const [key, value] of ledger.values) {
    if (key.startsWith('initial:' + card + ':')) add(key.split(':')[2], value);
    if (key.startsWith('bill:' + card + ':')) add(key.split(':')[2], 0);
  }
  for (const [, purchase] of purchases(ledger, card)) {
    for (const row of purchase.rows) add(row.month, row.amount);
  }
  for (const month of requestedMonths) {
    if (month && !months.has(month)) add(month, 0);
  }
  const rules = recurringRules(ledger).filter(([, rule]) => rule.card === card);
  return [...months].sort(([a], [b]) => a.localeCompare(b)).map(([month, installments]) => {
    const recurring = rules.reduce((sum, [, rule]) => sum + (appliesToMonth(rule, month) ? rule.amount : 0), 0);
    return {month, installments, recurring, planned: installments + recurring,
      bill: ledger.values.get('bill:' + card + ':' + month)};
  });
}

// 旧版で登録された現金取引は、残高を再入力するまで引き続き反映する。
function cashTransactions(ledger) {
  return [...ledger.values].filter(([key, item]) => key.startsWith('cash-move:') && item);
}

function cashDelta(item) {
  return item.type === 'spend' || item.type === 'deposit' ? -item.amount : item.amount;
}

function bankDelta(key, entry) {
  if (key.startsWith('bill:') && entry?.paid) return -entry.amount;
  if (key.startsWith('receipt:') && entry?.received) return entry.amount;
  if (key.startsWith('cash-move:') && (entry?.type === 'withdraw' || entry?.type === 'deposit')) {
    return -cashDelta(entry);
  }
  return null;
}

// 手入力した残高の時点で反映済みの取引を記録し、後から二重に加減しない。
export function cashEntry(ledger, amount) {
  return {amount, included: cashTransactions(ledger).map(([key]) => key).sort()};
}

export function cashBalance(ledger) {
  const cash = ledger.values.get('cash');
  if (!cash) return null;
  const included = new Set(cash.included);
  return cashTransactions(ledger).reduce((total, [key, item]) =>
    included.has(key) ? total : total + cashDelta(item), cash.amount);
}

export function bankEntry(ledger, amount) {
  const included = [...ledger.values].filter(([key, value]) => bankDelta(key, value) !== null);
  return {amount, included: included.map(([key]) => key).sort()};
}

export function balance(ledger) {
  const bank = ledger.values.get('bank');
  if (!bank) return null;
  // 削除されたカードの支払い済み記録も、実際の引き落としとして残す。
  let amount = bank.amount;
  const included = new Set(bank.included);
  for (const [key, entry] of ledger.values) {
    if (!entry || entry.reflected || included.has(key)) continue;
    amount += bankDelta(key, entry) ?? 0;
  }
  return amount;
}

export function summary(ledger, month) {
  const bank = balance(ledger);
  const cash = cashBalance(ledger);
  // 請求月と実際の入出金月を区別し、月をまたぐ予定も移動先で一度だけ集計する。
  const months = [shiftMonth(month, -1), month, shiftMonth(month, 1)];
  const inMonth = item => (item.date?.slice(0, 7) ?? item.month) === month;
  const byDate = (a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999');
  const income = months.flatMap(date => incomeForMonth(ledger, date)).filter(inMonth).sort(byDate);
  const incoming = income.reduce((sum, item) => sum + (item.received ? 0 : item.amount), 0);
  const direct = months.flatMap(date => bankPayments(ledger, date)).filter(inMonth).sort(byDate);
  let due = direct.reduce((sum, item) => sum + (item.paid ? 0 : item.amount), 0);
  const charges = [];
  const rows = cardIds(ledger).map(card => {
    const all = payments(ledger, card, ...months);
    const unpaid = all.reduce((sum, row) => sum + (row.bill?.paid ? 0 : row.installments), 0);
    const bills = months.map(source => {
      const item = all.find(row => row.month === source);
      const date = withdrawalDate(ledger, card, source);
      return {...item, card, date, day: dayOf(date), amount: item.bill?.amount ?? item.planned};
    });
    charges.push(...bills.filter(inMonth));
    return {...bills[1], unpaid};
  });
  rows.sort(byDate);
  const missing = new Set(charges.filter(row => !row.bill).map(row => row.card)).size;
  for (const row of charges) if (!row.bill?.paid) due += row.amount;
  // 単月の収支には確定済みの入出金も含める。残高の繰り越しや手持ち現金は含めない。
  const total = items => items.reduce((sum, item) => sum + item.amount, 0);
  const incomeTotal = total(income);
  const expenseTotal = total(direct) + total(charges);
  const net = incomeTotal - expenseTotal;
  const forecast = bank === null ? null : bank + (cash ?? 0) + incoming - due;
  return {bank, cash, due, missing, rows, charges, direct, income, incoming, forecast,
    incomeTotal, expenseTotal, net};
}

// 現在の銀行残高と手持ち現金は一度だけ加え、将来月には各月の入出金差額を積み上げる。
export function projectedSummary(ledger, month, currentMonth) {
  const result = summary(ledger, month);
  if (month < currentMonth) return {...result, forecast: null};
  if (result.bank === null || month === currentMonth) return result;
  let forecast = result.forecast;
  let provisional = result.missing > 0;
  for (let cursor = currentMonth; cursor < month; cursor = shiftMonth(cursor, 1)) {
    const previous = summary(ledger, cursor);
    forecast += previous.incoming - previous.due;
    provisional ||= previous.missing > 0;
  }
  return {...result, forecast, provisional};
}

export function balanceTimeline(ledger, info) {
  const entries = [
    ...info.income.map(item => ({
      title: item.title, day: item.day, delta: item.amount, settled: item.received,
      status: item.received ? '入金済み' : '入金予定'
    })),
    ...info.direct.map(item => ({
      title: item.title, day: item.day, delta: -item.amount, settled: item.paid,
      status: item.paid ? '支払い済み' : '口座引き落とし'
    })),
    ...info.charges.filter(row => row.amount !== 0).map(row => ({
      title: cardName(ledger, row.card), day: row.day, delta: -row.amount, settled: row.bill?.paid,
      status: row.bill?.paid ? '支払い済み' : row.bill ? 'カード引き落とし' : 'カード引き落とし（暫定）',
      source: row.month
    }))
  ];
  // 同日は入金を先に表示し、日付が未設定の予定は末尾にまとめる。
  entries.sort((a, b) => (a.day ?? 32) - (b.day ?? 32));
  // 月末見込みから全取引を戻すと、入金・支払い済みの金額も一度だけ反映できる。
  const opening = info.forecast === null ? null : info.forecast - info.net;
  let running = opening;
  for (const entry of entries) {
    if (running !== null) running += entry.delta;
    entry.balance = running;
  }
  return {opening, entries};
}
