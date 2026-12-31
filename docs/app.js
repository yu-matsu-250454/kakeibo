import {cardIds, deletedCardIds, isCardDeleted, monthNow, shiftMonth, schedule, change, merge, cardName,
  purchases, payments, bankEntry, balance, projectedSummary, validMonth, yen, recurringRules, bankPayments,
  paymentDay, paymentHoliday, withdrawalDate, salaryStart, incomeRules, incomeForMonth, appliesToMonth,
  balanceTimeline, cashBalance, cashEntry, cashTransactions, cashDelta} from './ledger.js?v=9';
import {readStatement} from './csv.js';
import {Drive} from './drive.js';

const $ = id => document.getElementById(id);
const main = $('main');
const form = $('form');
const dialog = $('dialog');
const fields = $('fields');
const money = value => value === null ? '未入力' : value.toLocaleString('ja-JP') + '円';
const period = value => value.slice(0, 4) + '年' + Number(value.slice(5)) + '月';
const dayLabel = day => day == null ? '未設定' : day === 31 ? '月末' : day + '日';
const dateLabel = date => date ? Number(date.slice(5, 7)) + '月' + Number(date.slice(8)) + '日' : '未設定';
const holidayOptions = [['', '変更なし'], ['previous', '前営業日'], ['next', '翌営業日']];
const holidayLabel = value => holidayOptions.find(([key]) => key === value)?.[1] || '変更なし';
const esc = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const btn = (action, text, value = '', style = '') =>
  '<button type="button" class="' + style + '" data-action="' + action + '" data-value="' + esc(value) + '">' + text + '</button>';
const field = (name, title, value = '', type = 'number', extra = '', required = true) =>
  '<label>' + title + '<input ' + (required ? 'required ' : '') + 'type="' + type + '" name="' + name + '" value="' + esc(value) + '" ' + extra + '></label>';
const amount = (name, title, value = '', min = 0) => field(name, title, value, 'number',
  'inputmode="numeric" step="1" min="' + min + '" max="999999999999"');
const label = card => esc(cardName(ledger, card));
const paymentSource = card => card === 'bank' ? '銀行口座' : label(card);
const cashTypes = {spend: '現金支出', receive: '現金収入', withdraw: '銀行から引き出し', deposit: '銀行へ預け入れ'};
const cashLabel = item => cashTypes[item.type] + (item.title ? '・' + item.title : '');
const clientKey = 'kakeibo.client.' + location.pathname;
let drive, ledger, month = monthNow(), selected, onSubmit, busy = false, pending, warning, timer;
let messageTimer, account, authClient;
let history = [];

function notify(message) {
  clearTimeout(messageTimer);
  $('status').textContent = message;
  messageTimer = setTimeout(() => $('status').textContent = '', 4000);
}

function setup(message = '') {
  const configured = localStorage.getItem(clientKey) || '';
  $('tools').innerHTML = '';
  main.innerHTML = '<section class="welcome"><h1>家計簿を開く</h1>' +
    '<p>Google Driveに保存した家計簿を、スマホとPCで共有します。</p>' +
    (message ? '<p class="negative">' + esc(message) + '</p>' : '') +
    (configured ? btn('connect', 'Googleアカウントで接続', '', 'primary') : '') +
    '<details ' + (configured ? '' : 'open') + '><summary>初回の接続設定</summary>' +
    '<p>Google Cloudで作成したウェブ用のOAuthクライアントIDを入力してください。設定はこのブラウザに保存されます。</p>' +
    field('clientId', 'クライアントID', configured, 'text', 'id="clientId" autocomplete="off" placeholder="…apps.googleusercontent.com"') +
    btn('configure', '設定を保存', '', 'primary') + '</details></section>';
}

function connect() {
  const clientId = localStorage.getItem(clientKey);
  if (!window.google?.accounts?.oauth2) {
    notify('Googleの認証を読み込んでいます。もう一度お試しください。');
    return;
  }
  authClient = google.accounts.oauth2.initTokenClient({
    client_id: clientId,
    scope: 'https://www.googleapis.com/auth/drive.file',
    callback: async response => {
      if (response.error) return notify('Google Driveへのアクセスを許可してください。');
      try {
        const next = new Drive(response.access_token);
        await next.connect();
        if (!next.account || (account && next.account !== account)) throw new Error('同じGoogleアカウントで再接続してください。');
        account = next.account;
        drive = next;
        await refresh(true);
        clearInterval(timer);
        timer = setInterval(() => {
          if (!document.hidden && !dialog.open && !busy && !pending) refresh();
        }, 45000);
      } catch (error) {
        if (ledger) notify(error.message);
        else setup(error.message);
      }
    },
    error_callback: () => notify('認証画面を開けませんでした。ポップアップを許可して再試行してください。')
  });
  authClient.requestAccessToken({prompt: account ? '' : 'select_account'});
}

function disconnect() {
  clearInterval(timer);
  if (drive?.token) google.accounts.oauth2.revoke(drive.token, () => {});
  drive = ledger = account = warning = selected = pending = undefined;
  history = [];
  dialog.close();
  fields.replaceChildren();
  setup();
}

function lock(value) {
  busy = value;
  for (const button of document.querySelectorAll('button')) button.disabled = value;
}

async function refresh(show = false) {
  if (!drive || busy || dialog.open) return;
  lock(true);
  try {
    const next = await drive.read();
    const seen = new Set(next.map(event => event.id));
    if (history.some(event => !seen.has(event.id))) {
      throw new Error('保存した変更がまだ表示されていません。再読み込みしてください。');
    }
    ledger = merge(next);
    history = next;
    warning = '';
    if (show) notify('Google Driveと同期しました');
  } catch (error) {
    warning = error.message;
    if (!ledger) throw error;
  } finally {
    lock(false);
    if (ledger) render();
  }
}

async function save(updates) {
  const event = pending || change(ledger, updates);
  pending = event;
  try {
    await drive.save(event);
    history.push(event);
    ledger = merge(history);
    pending = undefined;
    warning = '';
    dialog.close();
    notify('保存しました');
  } catch (error) {
    warning = error.message;
    dialog.close();
  }
}

function modal(title, html, submit, action = '保存する') {
  $('title').textContent = title;
  fields.oninput = fields.onchange = null;
  fields.innerHTML = html;
  $('error').textContent = '';
  $('submit').textContent = action;
  onSubmit = submit;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}

async function submitAction(action) {
  if (busy) return;
  $('error').textContent = '';
  lock(true);
  try {
    await action();
  } catch (error) {
    $('error').textContent = error.message;
  } finally {
    lock(false);
    if (!dialog.open) {
      render();
      if (!pending) refresh();
    }
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  return submitAction(() => onSubmit(new FormData(form)));
});

dialog.addEventListener('cancel', event => {
  if (busy) event.preventDefault();
});

function describe(key, value) {
  if (key === 'bank') return '銀行残高 ' + money(value.amount);
  if (key === 'cash') return '手持ち現金 ' + money(value.amount);
  if (key.startsWith('cash-move:')) return value ? dateLabel(value.date) + '・' + cashLabel(value) +
    '・' + money(value.amount) + (value.reflected ? '・銀行残高に反映済み' : '') : '削除';
  if (key.startsWith('income:')) return value ? value.title + '・' + money(value.amount) +
    '・' + period(value.start) + '・入金日 ' + dayLabel(value.day) + '・' + holidayLabel(value.holiday) : '削除';
  if (key.startsWith('receipt:')) return value.title + '・' + money(value.amount) +
    (value.received ? '・入金済み' : '・入金予定');
  if (key.startsWith('payment-day:')) return '支払日 ' + dayLabel(value);
  if (key.startsWith('payment-holiday:')) return '休業日の扱い ' + holidayLabel(value);
  if (key.startsWith('deleted-card:')) return value ? '削除する' : '復元する';
  if (key.startsWith('recurring:')) return value ? value.title + '・' + money(value.amount) +
    '・' + period(value.start) + 'から' + (value.end ? period(value.end) + 'まで' : '') +
    '・支払日 ' + dayLabel(value.day) + '・' + holidayLabel(value.holiday) : '削除';
  if (key.startsWith('bill:')) return money(value.amount) +
    (value.paid ? value.reflected ? '・支払い済み（銀行残高に反映済み）' : '・支払い済み' : '・未払い');
  if (key.startsWith('initial:')) return money(value);
  if (key.startsWith('purchase:')) return value ? value.title + ' ' + value.rows.map(row => period(row.month) + ' ' + money(row.amount)).join('、') : '削除';
  return String(value);
}

function conflictDialog(index) {
  const {key, choices} = ledger.conflicts[index];
  const html = choices.map((item, i) => '<label class="check"><input type="radio" name="choice" value="' + i +
    '" required><span>' + esc(describe(key, item.value)) + '<br><small>' +
    esc(new Date(item.time).toLocaleString('ja-JP')) + '</small></span></label>').join('');
  modal('採用する変更を選択', html, data => save([[key, choices[Number(data.get('choice'))].value]]), 'この変更を採用');
}

function render() {
  if (!ledger) return;
  $('tools').innerHTML = btn('sync', '同期') + btn('settings', '設定') + btn('disconnect', 'ログアウト', '', 'plain');
  if (!navigator.onLine || warning || pending) {
    main.innerHTML = '<section class="notice"><h2>同期を確認してください</h2><p>' +
      esc(!navigator.onLine ? 'インターネットに接続してください。' : warning) + '</p><div class="actions">' +
      btn('connect', '再接続') + (pending ? btn('retry', '保存を再試行') : btn('sync', '再読み込み')) + '</div></section>';
    return;
  }
  if (ledger.conflicts.length) {
    main.innerHTML = '<section class="notice"><h2>同じ項目に異なる変更があります</h2>' +
      ledger.conflicts.map(({key, choices}, i) => {
        const [type, card, date] = key.split(':');
        const title = type === 'bank' ? '銀行残高' : type === 'purchase' ? '支払い予定' :
          type === 'cash' || type === 'cash-move' ? '手持ち現金' :
          type === 'income' || type === 'receipt' ? '収入' + (date ? '・' + period(date) : '') :
          type === 'recurring' || card.startsWith('bank-') ? '定期支払い' :
          label(card) + (date ? '・' + period(date) : '');
        return '<div class="row"><div><strong>' + title + '</strong><p>' +
          choices.map(item => esc(describe(key, item.value))).join(' / ') + '</p></div>' +
          btn('resolve', '確認する', i) + '</div>';
      }).join('') + '</section>';
    return;
  }
  if (selected && isCardDeleted(ledger, selected)) selected = undefined;
  main.innerHTML = selected ? details() : home();
}

function paymentAmount(bill, amount) {
  const title = bill ? '請求総額' : '支払い予定（暫定）';
  return '<small>' + title + '</small><strong>' + money(amount) + '</strong>';
}

function balancePanel(info, currentMonth) {
  if (month < currentMonth) return '';
  const now = month === currentMonth;
  const forecast = info.forecast === null ? '—' : money(info.forecast);
  const title = now ? '今月の引き落とし後の見込み額' : Number(month.slice(5)) + '月末の見込み残高';
  const note = info.bank === null ? '銀行残高を入力してください' : !now ?
    period(currentMonth) + 'からの入金予定と未払い分を反映' :
    info.missing ? info.missing + '社の請求総額が未入力です' :
    info.rows.length ? '全社の請求額を反映済み' : '銀行口座の支払い予定を反映済み';
  return '<section class="hero"><div><h1>' + title +
    (info.missing || info.provisional ? '<span class="badge">暫定</span>' : '') + '</h1><div class="forecast ' +
    (info.forecast < 0 ? 'negative' : '') + '">' + forecast + '</div><small>' + note + '</small></div>' +
    '<div><div class="money-row"><span>現在の銀行残高</span><strong>' + money(info.bank) + '</strong>' +
    (now ? btn('bank', '入力') : '') + '</div><div class="money-row"><span>この月の入金予定</span><strong>' +
    money(info.incoming) + '</strong></div><div class="money-row"><span>この月の未払い請求・予定</span><strong>' +
    money(info.due) + '</strong></div></div></section>';
}

function timelinePanel(info, currentMonth) {
  const {opening, entries} = balanceTimeline(ledger, info);
  if (!entries.length) return '';
  const past = month < currentMonth;
  const estimated = month !== currentMonth || entries.some(entry => entry.settled);
  const start = past ? '過去の月は入出金の記録を表示します。' : opening === null ?
    '銀行残高を入力すると、取引後の残高を表示します。' :
    '月初残高' + (estimated ? '（推定）' : '') + ' ' + money(opening);
  const rows = entries.map(entry => {
    const date = entry.day === null ? '未設定' : entry.day + '日';
    const amount = (entry.delta > 0 ? '+' : '') + money(entry.delta);
    const after = entry.balance === null ? '' : '<span class="after' + (entry.balance < 0 ? ' negative' : '') +
      '"><small>残高 </small>' + money(entry.balance) + '</span>';
    const source = entry.source && entry.source !== month ? Number(entry.source.slice(5)) + '月分・' : '';
    return '<li><span class="date">' + date + '</span><span class="item">' + esc(entry.title) +
      '<small>' + source + entry.status + '</small></span><strong class="' + (entry.delta > 0 ? 'incoming' : '') +
      '">' + amount + '</strong>' + after + '</li>';
  }).join('');
  const note = entries.some(entry => entry.day === null) ? '<p class="muted">日付未設定の取引は最後に反映します。</p>' : '';
  return '<section class="panel timeline"><h2>残高の推移</h2><p class="muted">' + start +
    '</p><ol>' + rows + '</ol>' + note + '</section>';
}

function home() {
  const currentMonth = monthNow();
  const info = projectedSummary(ledger, month, currentMonth);
  const now = month === currentMonth;
  const rows = info.rows.map(({card, bill, amount, unpaid, date}) =>
    '<button type="button" class="card-row" data-action="detail" data-value="' + card + '">' +
    '<span><strong>' + label(card) + '</strong><small>' +
    (date === null ? '支払日未設定' : '引き落とし ' + dateLabel(date)) + '</small></span>' +
    '<span>' + paymentAmount(bill, amount) + '</span>' +
    '<span><small>分割・ボーナス残高</small>' + money(unpaid) + '</span>' +
    '<span><span class="badge ' + (bill?.paid ? '' : 'pending') + '">' +
    (bill?.paid ? '支払い済み' : bill ? '未払い' : '請求額未入力') + '</span></span><span class="chevron">›</span></button>'
  ).join('');
  return '<div class="toolbar"><div class="month">' + btn('prev', '‹', '', 'arrow') +
    '<strong>' + period(month) + '</strong>' + btn('next', '›', '', 'arrow') + '</div>' +
    (!now ? btn('today', '今月に戻る') : info.rows.length ? btn('purchase', '＋ 支払い予定', '', 'primary') :
      btn('settings', 'カードを追加', '', 'primary')) + '</div>' +
    balancePanel(info, currentMonth) + cashPanel() + timelinePanel(info, currentMonth) + incomePanel(info.income) +
    '<div class="section-head row"><h2>カード別の支払い</h2>' +
    (info.rows.length ? btn('initial', '初期設定', '', 'plain') : '') +
    '</div><section class="card-list">' + (rows || '<p class="panel">設定からカードを追加または復元できます。</p>') +
    '</section>' + bankPaymentList(info.direct);
}

function cashPanel() {
  const cash = cashBalance(ledger);
  const rows = cashTransactions(ledger)
    .filter(([, item]) => item.date.startsWith(month + '-'))
    .sort(([, a], [, b]) => b.date.localeCompare(a.date))
    .map(([key, item]) => {
      const delta = cashDelta(item);
      return '<div class="row"><div><small>' + dateLabel(item.date) + '</small><br>' +
        esc(cashLabel(item)) + '</div><strong>' + (delta > 0 ? '+' : '') + money(delta) +
        '</strong>' + btn('cash-remove', '取消', key) + '</div>';
    }).join('');
  const records = rows ? '<details><summary>' + Number(month.slice(5)) + '月の現金取引</summary>' + rows + '</details>' : '';
  return '<section class="panel cash-panel"><div class="row"><h2>手持ち現金</h2><strong class="' +
    (cash < 0 ? 'negative' : '') + '">' + money(cash) + '</strong><div class="actions">' +
    btn('cash', cash === null ? '残高を入力' : '残高を更新') +
    (cash === null ? '' : btn('cash-add', '＋ 現金取引', '', 'primary')) + '</div></div>' + records + '</section>';
}

function incomePanel(items) {
  const total = items.reduce((sum, item) => sum + item.amount, 0);
  const rows = items.map(item => {
    const key = 'income:' + item.id;
    const kind = item.kind === 'temporary' ? '臨時収入' : '定期収入';
    const status = item.received ? '入金済み' : '入金予定';
    const edit = ledger.values.get(key) ? btn('income-edit', '編集', key) : '';
    const action = btn(item.received ? 'income-undo' : 'income-receive',
      item.received ? '入金を取消' : '入金済みにする', item.month + ':' + item.id);
    return '<div class="row income-row"><div><strong>' + esc(item.title) + '</strong><br><small>' +
      kind + '・入金日 ' + dateLabel(item.date) + '・' + status + '</small></div><strong>' + money(item.amount) + '</strong>' +
      '<div class="actions">' + edit + action + '</div></div>';
  }).join('');
  return '<div class="section-head row"><h2>収入' + (items.length ? ' ' + money(total) : '') + '</h2>' +
    '<div class="actions">' + btn('income-regular', '＋ 定期収入') + btn('income-once', '＋ 臨時収入') +
    '</div></div>' + (rows ? '<section class="panel">' + rows + '</section>' : '');
}

function bankPaymentList(items) {
  if (!items.length) return '';
  const list = items.map(item => '<div class="row"><div><strong>' + esc(item.title) +
    '</strong><br><small>支払日 ' + dateLabel(item.date) + '・' + (item.paid ? '支払い済み' : '支払い予定') + '</small></div><strong>' +
    money(item.amount) + '</strong>' + btn(item.paid ? 'bank-undo' : 'bank-paid',
      item.paid ? '支払いを取消' : '支払い済みにする', item.month + ':' + item.id) + '</div>').join('');
  return '<section class="panel"><h2>銀行口座の定期支払い</h2>' + list + '</section>';
}

function details() {
  const all = payments(ledger, selected, month);
  const rows = all.map(({month: date, planned, installments, recurring, bill}) => {
    const withdrawal = withdrawalDate(ledger, selected, date);
    return '<div class="row"><div><strong>' + period(date) + '分</strong> ' +
    (withdrawal ? '<br><small>引き落とし ' + dateLabel(withdrawal) + '</small>' : '') +
    (bill?.paid ? '<span class="badge">支払い済み</span>' : '') +
    (bill ? '<br><small>分割・ボーナス ' + money(installments) + '</small>' : '<br><small>請求額未入力</small>') +
    (recurring ? '<br><small>定期支払い ' + money(recurring) + '</small>' : '') +
    '</div><div class="payment-amount">' + paymentAmount(bill, bill?.amount ?? planned) + '</div>' +
    '<div class="actions">' + (bill?.paid ? btn('undo', '支払いを取消', date) :
      btn('bill', bill ? '修正' : '請求を入力', date) + (bill ? btn('paid', '支払い済みにする', date, 'primary') : '')) +
    '</div></div>';
  }).join('');
  const list = purchases(ledger, selected).map(([key, p]) =>
    '<div class="row"><div><strong>' + esc(p.title) + '</strong><br><small>' +
    period(p.rows[0].month) + 'から ' + p.rows.length + '回・合計 ' + money(p.rows.reduce((sum, row) => sum + row.amount, 0)) +
    '</small></div>' + btn('purchase', '修正', key) + '</div>').join('');
  const rules = recurringRules(ledger).filter(([, rule]) => rule.card === selected);
  return '<div class="toolbar">' + btn('back', '‹ 一覧へ', '', 'plain') + btn('purchase', '＋ 支払い予定', '', 'primary') +
    '</div><div class="section-head row"><h1>' + label(selected) + '</h1>' + btn('rename', 'カード設定') + '</div>' +
    '<section class="panel"><h2>月別の請求と予定</h2>' + rows + '</section>' +
    '<section class="panel"><div class="row"><h2>定期支払い</h2>' + btn('recurring', '＋ 追加') +
    '</div>' + recurringList(rules) + '</section>' +
    (list ? '<section class="panel"><h2>登録した買い物</h2>' + list + '</section>' : '') +
    '<div class="section-head">' + btn('initial', '初期設定の支払い予定を確認') + '</div>';
}

function cashDialog() {
  modal('手持ち現金の入力', amount('cashBalance', '現在の手持ち現金（円）', cashBalance(ledger)) +
    '<p class="muted">登録済みの現金取引を含めた、今の手持ち金額を入力します。</p>',
    data => save([['cash', cashEntry(ledger, Number(data.get('cashBalance')))]]));
}

function cashTransactionDialog() {
  const now = new Date();
  const today = monthNow() + '-' + String(now.getDate()).padStart(2, '0');
  const options = Object.entries(cashTypes).map(([key, title]) =>
    '<option value="' + key + '">' + title + '</option>').join('');
  modal('現金取引を追加',
    '<label>種類<select name="type">' + options + '</select></label>' +
    field('date', '取引日', today, 'date', 'min="2000-01-01" max="' + today + '"') +
    amount('amount', '金額（円）', '', 1) +
    field('title', 'メモ（任意）', '', 'text', 'maxlength="50"', false) +
    '<label class="check" id="cashReflected"><input type="checkbox" name="reflected">銀行残高に反映済み</label>' +
    '<div class="money-row"><span>取引後の手持ち現金</span><strong id="cashAfter"></strong></div>' +
    '<div class="money-row" id="cashBank"><span>取引後の銀行残高</span><strong id="bankAfter"></strong></div>',
    async data => {
      const item = {type: data.get('type'), date: data.get('date'), amount: Number(data.get('amount')),
        title: data.get('title').trim(), reflected: data.has('reflected')};
      if (!yen(item.amount) || item.amount <= 0) throw new Error('金額を確認してください。');
      if (cashBalance(ledger) + cashDelta(item) < 0) throw new Error('手持ち現金が不足しています。残高を確認してください。');
      if (isTransfer() && balance(ledger) === null) throw new Error('先に銀行残高を入力してください。');
      await save([['cash-move:' + crypto.randomUUID(), item]]);
      if (!pending) month = item.date.slice(0, 7);
    });
  const isTransfer = () => ['withdraw', 'deposit'].includes(form.elements.type.value);
  const preview = () => {
    const transfer = isTransfer();
    $('cashReflected').hidden = $('cashBank').hidden = !transfer;
    form.elements.reflected.disabled = !transfer;
    const delta = cashDelta({type: form.elements.type.value, amount: Number(form.elements.amount.value)});
    const after = cashBalance(ledger) + delta;
    $('cashAfter').textContent = money(after);
    $('cashAfter').classList.toggle('negative', after < 0);
    const bank = balance(ledger);
    $('bankAfter').textContent = money(bank === null || form.elements.reflected.checked ? bank : bank - delta);
  };
  fields.oninput = preview;
  fields.onchange = preview;
  preview();
}

function removeCashTransaction(key) {
  const item = ledger.values.get(key);
  const included = item.reflected || ledger.values.get('cash').included.includes(key) ||
    ledger.values.get('bank')?.included.includes(key);
  const note = included ? '<p class="muted">手入力で反映済みの残高は、取消後に確認してください。</p>' : '';
  modal('現金取引を取り消す', '<p>' + dateLabel(item.date) + '・' + esc(cashLabel(item)) +
    '・' + money(item.amount) + '</p>' + note, () => save([[key, null]]), '取り消す');
}

function bankDialog() {
  modal('銀行残高の入力', amount('balance', '銀行で確認した現在の残高（円）', balance(ledger), -999999999999) +
    '<p class="muted">支払い済みの請求と入金済みの収入を反映した、現在の残高を入力してください。</p>',
    data => save([['bank', bankEntry(ledger, Number(data.get('balance')))]]));
}

function billDialog(date) {
  const key = 'bill:' + selected + ':' + date;
  const bill = ledger.values.get(key);
  const plan = payments(ledger, selected, date).find(row => row.month === date);
  modal(period(date) + 'の請求', '<p>' + label(selected) + '・支払い予定 ' + money(plan.planned) + '</p>' +
    amount('amount', '一括払いを含む請求総額（円）', bill?.amount) +
    '<p class="muted">請求がない月は0円を入力します。</p>',
    data => save([[key, {amount: Number(data.get('amount')), paid: false, reflected: false}]]));
}

function paymentDialog(date, undo, directId) {
  const key = 'bill:' + (directId || selected) + ':' + date;
  const bill = directId ? bankPayments(ledger, date).find(item => item.id === directId) : ledger.values.get(key);
  const bank = balance(ledger);
  const withdrawal = directId ? bill.date : withdrawalDate(ledger, selected, date);
  const intro = '<p>' + (directId ? esc(bill.title) : label(selected)) + '・' +
    (withdrawal ? dateLabel(withdrawal) : period(date)) + '・' + money(bill.amount) + '</p>';
  if (undo) {
    return modal('支払いを取り消す', intro + '<p class="muted">請求を未払いに戻します。銀行残高を手入力で更新した場合は、残高も確認してください。</p>',
      () => save([[key, {...bill, paid: false, reflected: false}]]), '取り消す');
  }
  if (bank === null) return bankDialog();
  confirmBankUpdate(key, {...bill, date: withdrawal}, intro, false);
}

function confirmBankUpdate(key, item, intro, incoming) {
  const bank = balance(ledger);
  const included = ledger.values.get('bank')?.included.includes(key);
  const action = incoming ? '入金済みにする' : '支払い済みにする';
  const amount = incoming ? item.amount : -item.amount;
  const update = incoming ? {received: true} : {paid: true};
  modal(action, intro +
    '<label class="check"><input type="checkbox" name="reflected">銀行残高に反映済み</label>' +
    '<p class="muted">' + (incoming ? '入金' : '引き落とし') + '後の銀行残高を入力済みの場合に選択してください。</p>' +
    '<div class="money-row"><span>処理後の銀行残高</span><strong id="after"></strong></div>',
    data => save([[key, {...item, ...update, reflected: data.has('reflected')}]]), action);
  const checkbox = form.elements.reflected;
  checkbox.checked = Boolean(included);
  checkbox.disabled = Boolean(included);
  const preview = () => $('after').textContent = money(checkbox.checked ? bank : bank + amount);
  checkbox.onchange = preview;
  preview();
}

function receiptDialog(value, undo) {
  const [source, id] = value.split(':');
  const item = incomeForMonth(ledger, source).find(entry => entry.id === id);
  const key = 'receipt:' + id + ':' + source;
  const intro = '<p>' + esc(item.title) + '・' + (item.date ? dateLabel(item.date) : period(source)) + '・' + money(item.amount) + '</p>';
  if (undo) {
    return modal('入金を取り消す', intro + '<p class="muted">入金済みの記録を取り消します。手入力した銀行残高も確認してください。</p>',
      () => save([[key, {...item, received: false, reflected: false}]]), '取り消す');
  }
  if (balance(ledger) === null) return bankDialog();
  confirmBankUpdate(key, item, intro, true);
}

function incomeDialog(key, temporary = false) {
  const existing = ledger.values.get(key);
  const once = existing ? existing.kind === 'temporary' : temporary;
  const kind = existing?.kind || (once ? 'temporary' : 'salary');
  const title = (once ? '臨時収入' : '定期収入') + (existing ? 'を編集' : 'を追加');
  const start = existing?.start || (once ? month : salaryStart);
  const interval = once ? '' :
    '<label>種類<select name="kind"><option value="salary">給与</option><option value="regular">その他の定期収入</option></select></label>' +
    '<label>頻度<select name="interval"><option value="monthly">毎月</option><option value="annual">毎年</option></select></label>';
  const dates = field('start', once ? '入金月' : '開始月', start, 'month', 'min="2000-01" max="2099-12"') +
    (once ? '' : field('end', '終了月（任意）', existing?.end, 'month', 'min="2000-01" max="2099-12"', false));
  modal(title, interval + field('title', '収入名', existing?.title || (once ? '' : '給与'), 'text', 'maxlength="50"') +
    amount('amount', '入金額（円）', existing?.amount, 1) + dateFields('day', existing, '入金日') +
    '<div class="row">' + dates + '</div>' +
    (once ? '' : '<p class="muted" id="incomeHint"></p>') +
    (existing ? btn('remove-income', '収入を削除', key, 'plain negative') : ''), async data => {
    const rule = {
      kind: once ? 'temporary' : data.get('kind'),
      title: data.get('title').trim(),
      amount: Number(data.get('amount')),
      day: Number(data.get('day')) || null,
      holiday: data.get('dayHoliday'),
      start: data.get('start'),
      end: data.get('end') || '',
      interval: once ? 'once' : data.get('interval')
    };
    if (!rule.title) throw new Error('収入名を入力してください。');
    if (!yen(rule.amount) || rule.amount <= 0) throw new Error('入金額を確認してください。');
    if (!validMonth(rule.start) || (rule.end && (!validMonth(rule.end) || rule.end < rule.start))) {
      throw new Error('入金月と終了月を確認してください。');
    }
    if (rule.kind === 'salary' && rule.start < salaryStart) throw new Error('給与の開始月は2027年2月以降です。');
    const target = key || 'income:' + crypto.randomUUID();
    await save([[target, rule]]);
    if (!pending && (!existing || !appliesToMonth(rule, month))) {
      const first = incomeForMonth(ledger, rule.start).find(item => 'income:' + item.id === target);
      month = first?.date?.slice(0, 7) ?? rule.start;
    }
  });
  if (once) return;
  form.elements.kind.value = kind;
  form.elements.interval.value = existing?.interval || 'monthly';
  const update = () => {
    const salary = form.elements.kind.value === 'salary';
    form.elements.start.min = salary ? salaryStart : '2000-01';
    if (salary && form.elements.start.value < salaryStart) form.elements.start.value = salaryStart;
    $('incomeHint').textContent = (salary ? '給与は2027年2月以降に反映します。' : '') +
      '終了月を空欄にすると継続します。';
  };
  form.elements.kind.onchange = () => {
    const salary = form.elements.kind.value === 'salary';
    if (!existing && ['', '給与'].includes(form.elements.title.value)) form.elements.title.value = salary ? '給与' : '';
    if (!existing) form.elements.start.value = salary ? salaryStart : month;
    update();
  };
  update();
}

function paymentDayField(name, day, caption = '支払日') {
  const options = Array.from({length: 31}, (_, index) => {
    const value = index + 1;
    const title = dayLabel(value);
    return '<option value="' + value + '"' + (value === day ? ' selected' : '') + '>' + title + '</option>';
  });
  return '<label class="day-setting">' + caption + '<select name="' + name + '">' +
    '<option value="">未設定</option>' + options.join('') + '</select></label>';
}

function dateFields(name, rule, caption = '支払日') {
  const options = holidayOptions.map(([value, title]) => '<option value="' + value + '"' +
    (value === rule?.holiday ? ' selected' : '') + '>' + title + '</option>').join('');
  return '<div class="row date-settings">' + paymentDayField(name, rule?.day, caption) +
    '<label>休業日の扱い<select name="' + name + 'Holiday">' + options + '</select></label></div>';
}

function settings() {
  const ids = cardIds(ledger);
  const names = ids.map((id, index) => '<div class="row card-setting">' +
    field('card' + id, 'カード ' + (index + 1), cardName(ledger, id), 'text', 'maxlength="24"') +
    dateFields('day' + id, {day: paymentDay(ledger, id), holiday: paymentHoliday(ledger, id)}) +
    btn('delete-card', '削除', id, 'negative') + '</div>').join('');
  const deleted = deletedCardIds(ledger).map(id => '<div class="row deleted-card"><span>' +
    label(id) + '</span>' + btn('restore-card', '復元', id) + '</div>').join('');
  const incomes = incomeRules(ledger).map(([key, rule]) => '<div class="row recurring-row"><div><strong>' +
    esc(rule.title) + '</strong><br><small>' + (rule.interval === 'once' ? '臨時収入' :
      rule.interval === 'monthly' ? '毎月' : '毎年') + ' ' + money(rule.amount) + '・入金日 ' + dayLabel(rule.day) +
    '・' + holidayLabel(rule.holiday) + '<br>' +
    period(rule.start) + (rule.interval === 'once' ? '' : 'から' + (rule.end ? period(rule.end) + 'まで' : '')) +
    '</small></div>' + btn('income-edit', '編集', key) + '</div>').join('');
  modal('設定', '<h3>クレジットカード</h3>' +
    '<p class="muted">休業日は土日・祝日と12月31日〜1月3日です。該当日がない月は月末を基準にします。</p>' + names +
    '<div id="newCardFields"></div>' +
    btn('add-card', '＋ クレジットカードを追加') +
    (deleted ? '<h3>削除済みのカード</h3>' + deleted : '') +
    '<h3>定期支払い</h3>' + recurringList(recurringRules(ledger)) + btn('recurring', '＋ 定期支払いを追加') +
    '<h3>収入</h3>' + incomes + '<div class="actions">' + btn('income-regular', '＋ 定期収入') +
    btn('income-once', '＋ 臨時収入') + '</div>', data => {
    const updates = ids.map(id => ['card:' + id, data.get('card' + id).trim()])
      .filter(([key, value]) => value !== cardName(ledger, key.slice(5)));
    if (updates.some(([, value]) => !value)) throw new Error('カード名を入力してください。');
    for (const id of ids) {
      const day = Number(data.get('day' + id)) || null;
      if (day !== paymentDay(ledger, id)) updates.push(['payment-day:' + id, day]);
      const holiday = data.get('day' + id + 'Holiday');
      if (holiday !== paymentHoliday(ledger, id)) updates.push(['payment-holiday:' + id, holiday]);
    }
    const newDays = data.getAll('newDay');
    const newHolidays = data.getAll('newDayHoliday');
    for (const [index, name] of data.getAll('newCard').entries()) {
      if (!name.trim()) throw new Error('カード名を入力してください。');
      const id = crypto.randomUUID();
      updates.push(['card:' + id, name.trim()]);
      if (newDays[index]) updates.push(['payment-day:' + id, Number(newDays[index])]);
      if (newHolidays[index]) updates.push(['payment-holiday:' + id, newHolidays[index]]);
    }
    if (!updates.length) return dialog.close();
    return save(updates);
  });
}

function deleteCardDialog(id) {
  const rows = payments(ledger, id, month);
  const unpaid = rows.filter(row => !row.bill?.paid && (row.bill || row.installments));
  const recurring = recurringRules(ledger).filter(([, rule]) => rule.card === id);
  const affected = unpaid.length || recurring.length
    ? '<p class="notice">未払いの請求・分割払いなどの予定 ' + unpaid.length + 'か月分、定期支払い ' +
      recurring.length + '件が集計から外れます。</p>' : '';
  modal('クレジットカードを削除', '<p>「' + label(id) + '」をカード一覧から削除します。</p>' +
    affected + '<p class="muted">支払い済みの記録と銀行残高は保持されます。設定の「削除済みのカード」から復元できます。</p>' +
    btn('settings', 'キャンセル'), () => save([['deleted-card:' + id, true]]), '削除する');
}

function showNewCard() {
  const container = $('newCardFields');
  container.insertAdjacentHTML('beforeend', '<div class="row card-setting">' +
    field('newCard', '新しいカード名', '', 'text', 'maxlength="24"') +
    dateFields('newDay') + '</div>');
  container.lastElementChild.querySelector('input').focus();
}

function cardSelect(card, allowBank = false) {
  const options = cardIds(ledger).map(id =>
    '<option value="' + id + '"' + (card === id ? ' selected' : '') + '>' + label(id) + '</option>').join('') + '</select></label>';
  const bank = allowBank ? '<option value="bank"' + (card === 'bank' ? ' selected' : '') + '>銀行口座</option>' : '';
  return '<label>' + (allowBank ? '支払い元' : 'カード') + '<select name="card">' + bank + options;
}

function recurringList(rules) {
  return rules.map(([key, rule]) => '<div class="row recurring-row"><div><strong>' + esc(rule.title) +
    '</strong><br><small>' + paymentSource(rule.card) + '・' + (rule.interval === 'monthly' ? '毎月' : '毎年') +
    ' ' + money(rule.amount) + '・支払日 ' + dayLabel(rule.day) + '・' + holidayLabel(rule.holiday) + '<br>' +
    period(rule.start) + 'から' + (rule.end ? period(rule.end) + 'まで' : '') +
    '</small></div>' + btn('recurring', '編集', key) + '</div>').join('');
}

function recurringDialog(key) {
  const existing = ledger.values.get(key);
  const source = existing?.card || selected || cardIds(ledger)[0] || 'bank';
  const end = field('end', '終了月（任意）', existing?.end, 'month', 'min="2000-01" max="2099-12"', false);
  modal(existing ? '定期支払いを編集' : '定期支払いを追加',
    field('title', '支払い名', existing?.title, 'text', 'maxlength="50"') +
    cardSelect(source, true) +
    '<label>頻度<select name="interval"><option value="monthly">毎月</option><option value="annual">毎年</option></select></label>' +
    amount('amount', '1回の金額（円）', existing?.amount, 1) +
    dateFields('day', existing) +
    '<p class="muted">カード払いはカードの引き落とし日にまとめて残高へ反映します。</p>' +
    '<div class="row">' + field('start', '開始月', existing?.start || month, 'month', 'min="2000-01" max="2099-12"') +
    end + '</div><p class="muted">終了月を空欄にすると、支払いを継続します。</p>' +
    (existing ? btn('remove-recurring', '定期支払いを削除', key, 'plain negative') : ''), data => {
    const title = data.get('title').trim();
    const card = data.get('card');
    const interval = data.get('interval');
    const value = Number(data.get('amount'));
    const start = data.get('start');
    const end = data.get('end');
    if (!title) throw new Error('支払い名を入力してください。');
    if (!yen(value) || value <= 0) throw new Error('金額を確認してください。');
    if (!validMonth(start) || (end && (!validMonth(end) || end < start))) {
      throw new Error('終了月は開始月以降にしてください。');
    }
    const day = Number(data.get('day')) || null;
    const holiday = data.get('dayHoliday');
    return save([[key || 'recurring:' + crypto.randomUUID(), {title, card, interval, amount: value, day, holiday, start, end}]]);
  });
  form.elements.interval.value = existing?.interval || 'monthly';
}

function scheduleEditor(rows, title, onSave) {
  const html = rows.map((row, index) => '<div class="row">' +
    field('month' + index, '支払い月', row.month, 'month', 'min="2000-01" max="2099-12"') +
    amount('value' + index, '金額（円）', row.amount, -999999999999) + '</div>').join('');
  modal(title, '<div class="money-row"><span>支払い合計</span><strong id="total"></strong></div>' + html, data => {
    const values = rows.map((_, i) => ({month: data.get('month' + i), amount: Number(data.get('value' + i))}));
    if (values.some(row => !validMonth(row.month) || !yen(row.amount))) throw new Error('月と金額を確認してください。');
    if (new Set(values.map(row => row.month)).size !== values.length) throw new Error('同じ月が重複しています。');
    return onSave(values.sort((a, b) => a.month.localeCompare(b.month)));
  }, '確認して登録');
  const update = () => $('total').textContent = money(rows.reduce((sum, _, i) => sum + Number(form.elements['value' + i].value), 0));
  fields.oninput = update;
  update();
}

function purchaseDialog(key) {
  const previous = ledger.values.get(key);
  const type = previous?.kind || '分割';
  modal(previous ? '支払い予定の修正' : '支払い予定を追加',
    cardSelect(previous?.card || selected || cardIds(ledger)[0]) + field('name', '買い物の名称', previous?.title, 'text', 'maxlength="50"') +
    '<label>支払い方法<select name="kind"><option>分割</option><option>ボーナス</option></select></label>' +
    '<div class="row">' + field('start', '最初の支払い月', previous?.rows[0].month || month, 'month') +
    amount('monthly', '月額（円）', previous?.rows[0].amount, 1) + '</div>' +
    field('count', '支払い回数', previous?.rows.length || 1, 'number', 'min="1" max="120"') +
    (previous ? '<p class="muted">月ごとに調整した金額は、条件を変えなければ引き継ぎます。</p>' +
    btn('remove', 'この予定を削除', key, 'plain negative') : ''), data => {
    const card = data.get('card');
    const title = data.get('name').trim();
    const kind = data.get('kind');
    if (!title) throw new Error('買い物の名称を入力してください。');
    const count = kind === '分割' ? Number(data.get('count')) : 1;
    const monthly = Number(data.get('monthly'));
    const start = data.get('start');
    const unchanged = previous && previous.kind === kind && previous.rows[0].month === start &&
      previous.rows[0].amount === monthly && previous.rows.length === count;
    const rows = unchanged ? previous.rows : schedule(start, monthly, count);
    scheduleEditor(rows, '月別の予定を確認', values => {
      if (values.some(row => row.amount <= 0)) throw new Error('支払い額は1円以上にしてください。');
      return save([[key || 'purchase:' + crypto.randomUUID(), {card, title, kind, rows: values}]]);
    });
  }, '月別の予定を確認');
  form.elements.kind.value = type;
  const update = () => {
    const bonus = form.elements.kind.value === 'ボーナス';
    form.elements.count.disabled = bonus;
    form.elements.count.closest('label').hidden = bonus;
  };
  form.elements.kind.onchange = update;
  update();
}

function initialDialog() {
  const card = selected || cardIds(ledger)[0];
  modal('初期設定の支払い予定', cardSelect(card) +
    '<p class="muted">導入前の分割払い・ボーナス払いを登録します。毎月の請求は各カードの画面から入力します。</p>' +
    '<div id="initialRows"></div><div class="actions">' + btn('initial-add', '月を追加') +
    btn('import', 'CSVを取り込む') + '</div>', data => {
    const id = data.get('card');
    const rows = [...fields.querySelectorAll('[data-initial]')];
    const values = rows.map(row => ({month: row.querySelector('[type=month]').value,
      amount: Number(row.querySelector('[type=number]').value)}));
    if (values.some(row => !validMonth(row.month) || !yen(row.amount))) throw new Error('月と金額を確認してください。');
    if (new Set(values.map(row => row.month)).size !== values.length) throw new Error('同じ月が重複しています。');
    const updates = values.map(row => ['initial:' + id + ':' + row.month, row.amount])
      .filter(([key, value]) => value !== ledger.values.get(key));
    if (!updates.length) return dialog.close();
    return save(updates);
  });
  const show = () => {
    const id = form.elements.card.value;
    const rows = [...ledger.values].filter(([key]) => key.startsWith('initial:' + id + ':'))
      .sort(([a], [b]) => a.localeCompare(b));
    $('initialRows').replaceChildren();
    for (const [key, value] of rows) addInitial(key.split(':')[2], value);
    if (!rows.length) addInitial(month, 0);
    fields.querySelector('[data-action=import]').hidden = id === '5';
  };
  form.elements.card.onchange = show;
  show();
}

function addInitial(date, value) {
  $('initialRows').insertAdjacentHTML('beforeend', '<div class="row" data-initial>' +
    field('initialMonth', '支払い月', date, 'month', 'min="2000-01" max="2099-12"') +
    amount('initialAmount', '合計（円）', value, -999999999999) + '</div>');
}

function importDialog(card) {
  modal(cardName(ledger, card) + 'の初期設定', '<p class="muted">分割払いとボーナス払いだけを読み取ります。明細ファイルは端末内で処理します。</p>' +
    field('file', 'カード会社のCSV', '', 'file', 'accept=".csv,text/csv"') +
    field('start', '明細の支払い月', month, 'month'), async data => {
    const bytes = await data.get('file').arrayBuffer();
    const rows = readStatement(bytes, data.get('start'));
    if (!rows.length) throw new Error('分割払い・ボーナス払いの明細はありませんでした。');
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    const key = 'import:' + card + ':' + Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
    if (ledger.values.has(key)) throw new Error('このファイルはすでに登録されています。');
    reviewStatement(card, rows, key);
  }, '明細を確認');
}

function reviewStatement(card, rows, key) {
  const seen = new Set();
  const entries = rows.map((row, index) => {
    const fingerprint = JSON.stringify([row.date, row.title, row.amount]);
    const matches = purchases(ledger, card).filter(([, p]) =>
      p.rows.some(item => item.month === row.month && item.amount === row.amount));
    const duplicate = seen.has(fingerprint) || matches.length;
    seen.add(fingerprint);
    const choices = row.negative ? ['差し引く', '除外する'] : duplicate ? ['同じ取引としてまとめる', '別の取引として追加する'] : [];
    return '<fieldset><legend>' + row.line + '行目・' + row.kind + '</legend><strong>' + esc(row.title) +
      '</strong><p class="muted">利用日 ' + esc(row.date) + (row.original !== null ? '・利用額 ' + money(row.original) : '') +
      '</p>' + (matches.length ? '<p class="muted">登録済みの候補 ' + matches.map(([, p]) => esc(p.title)).join('、') + '</p>' : '') +
      (choices.length ? '<label>' + (row.negative ? 'マイナス金額の扱い' : '重複の候補') +
      '<select required name="choice' + index + '"><option value="">選択してください</option>' +
      choices.map((option, i) => '<option value="' + i + '">' + option + '</option>').join('') + '</select></label>' : '') +
      '<div class="row">' + field('month' + index, '支払い月', row.month, 'month') +
      amount('amount' + index, '月額（円）', row.amount, -999999999999) +
      field('count' + index, '残り回数', row.count, 'number', 'min="1" max="120"') + '</div></fieldset>';
  }).join('');
  modal('明細を確認', '<p class="muted">支払い月・月額・今月分を含めた残り回数を確認してください。</p>' + entries, data => {
    const months = new Map();
    rows.forEach((row, index) => {
      const choice = data.get('choice' + index);
      if (row.negative ? choice === '1' : choice === '0') return;
      const value = Number(data.get('amount' + index));
      const count = Number(data.get('count' + index));
      if (row.negative ? value >= 0 : value < 0) throw new Error('金額の符号を確認してください。');
      for (const item of schedule(data.get('month' + index), value, count)) {
        months.set(item.month, (months.get(item.month) || 0) + item.amount);
      }
    });
    if (!months.size) return dialog.close();
    const values = [...months].sort(([a], [b]) => a.localeCompare(b)).map(([month, amount]) => ({month, amount}));
    scheduleEditor(values, '初期設定の月別合計', items => comparePlans(card, items, key));
  }, '支払い予定を作成');
  fields.onchange = event => {
    if (!event.target.name.startsWith('choice')) return;
    const index = Number(event.target.name.slice(6));
    const skip = event.target.value === (rows[index].negative ? '1' : '0');
    for (const input of event.target.closest('fieldset').querySelectorAll('input')) input.disabled = skip;
  };
}

function comparePlans(card, rows, key) {
  const updates = [[key, true]];
  let html = '';
  for (const {month, amount} of rows) {
    const item = 'initial:' + card + ':' + month;
    const old = ledger.values.get(item);
    if (old !== undefined && old !== amount) {
      html += '<fieldset><legend>' + period(month) + '・差額 ' + money(amount - old) + '</legend>' +
        '<label class="check"><input type="radio" name="' + item + '" value="old" required>登録済み ' + money(old) + '</label>' +
        '<label class="check"><input type="radio" name="' + item + '" value="new" required>CSV ' + money(amount) + '</label></fieldset>';
    }
    if (old !== amount) updates.push([item, amount]);
  }
  if (!html) return save(updates);
  modal('採用する金額を選択', html, data => save(updates.filter(([item]) => data.get(item) !== 'old')), '登録する');
}

document.addEventListener('click', async event => {
  const button = event.target.closest('[data-action]');
  if (!button || busy) return;
  const {action, value} = button.dataset;
  if (action === 'configure') {
    const id = $('clientId').value.trim();
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id)) return notify('ウェブ用クライアントIDを確認してください。');
    localStorage.setItem(clientKey, id);
    setup();
    return;
  }
  if (action === 'connect') return connect();
  if (action === 'disconnect') return disconnect();
  if (action === 'close') return dialog.close();
  if (action === 'sync') return refresh(true);
  if (action === 'retry') return submitAction(() => save());
  if (!ledger || warning || pending || !navigator.onLine) return;
  if (action === 'resolve') return conflictDialog(Number(value));
  if (action === 'settings' || action === 'rename') return settings();
  if (action === 'add-card') return showNewCard();
  if (['recurring', 'delete-card', 'restore-card', 'income-regular', 'income-once', 'income-edit'].includes(action)) {
    if ($('newCardFields') && fields.querySelector('input:invalid, input[name="newCard"]')) {
      $('error').textContent = 'カード名を入力して保存してから、もう一度操作してください。';
      return;
    }
    if ($('newCardFields') && cardIds(ledger).some(id =>
      form.elements['card' + id].value !== cardName(ledger, id) ||
      form.elements['day' + id + 'Holiday'].value !== paymentHoliday(ledger, id) ||
      (Number(form.elements['day' + id].value) || null) !== paymentDay(ledger, id))) {
      $('error').textContent = 'カード設定の変更を先に保存してください。';
      return;
    }
    if (action === 'delete-card') return deleteCardDialog(value);
    if (action === 'restore-card') return submitAction(() => save([['deleted-card:' + value, false]]));
    if (action.startsWith('income-')) return incomeDialog(value, action === 'income-once');
    return recurringDialog(value);
  }
  if (action === 'income-receive' || action === 'income-undo') return receiptDialog(value, action === 'income-undo');
  if (action === 'remove-income') return modal('収入を削除',
    '<p>「' + esc(ledger.values.get(value).title) + '」の入金予定を削除します。入金済みの記録は残ります。</p>',
    () => save([[value, null]]), '削除する');
  if (action === 'remove-recurring') return modal('定期支払いを削除',
    '<p>' + esc(ledger.values.get(value).title) + 'の定期支払いを削除します。支払い済みの記録は残ります。</p>',
    () => save([[value, null]]), '削除する');
  if (action === 'bank-paid' || action === 'bank-undo') {
    const [source, id] = value.split(':');
    return paymentDialog(source, action === 'bank-undo', id);
  }
  if (action === 'bank') return bankDialog();
  if (action === 'cash') return cashDialog();
  if (action === 'cash-add') return cashTransactionDialog();
  if (action === 'cash-remove') return removeCashTransaction(value);
  if (action === 'bill') return billDialog(value);
  if (action === 'paid' || action === 'undo') return paymentDialog(value, action === 'undo');
  if (action === 'purchase') return purchaseDialog(value);
  if (action === 'remove') return modal('支払い予定を削除', '<p>この買い物の支払い予定を削除します。</p>',
    () => save([[value, null]]), '削除する');
  if (action === 'initial') return initialDialog();
  if (action === 'initial-add') {
    const dates = fields.querySelectorAll('input[type=month]');
    const last = dates[dates.length - 1].value;
    return addInitial(validMonth(last) ? shiftMonth(last, 1) : month, '');
  }
  if (action === 'import') return importDialog(form.elements.card.value);
  if (action === 'detail') selected = value;
  if (action === 'back') selected = undefined;
  if (action === 'today') month = monthNow();
  if (action === 'prev' || action === 'next') month = shiftMonth(month, action === 'prev' ? -1 : 1);
  render();
  window.scrollTo(0, 0);
});

window.addEventListener('offline', () => {
  if (dialog.open && !busy) dialog.close();
  render();
});
window.addEventListener('online', () => refresh());
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !pending) refresh();
});
setup();
const identity = document.createElement('script');
identity.src = 'https://accounts.google.com/gsi/client';
identity.async = true;
identity.onerror = () => notify('Googleの認証を読み込めません。接続を確認して再読み込みしてください。');
document.head.append(identity);
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => notify('アプリの登録に失敗しました。'));
}
