import {validMonth, yen} from './ledger.js';

export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false, closed = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (char === ',' || char === '\r' || char === '\n') {
      row.push(field);
      field = '';
      closed = false;
      if (char !== ',') {
        if (char === '\r' && text[i + 1] === '\n') i++;
        if (row.some(value => value.trim())) rows.push(row);
        row = [];
      }
    } else if (char === '"' && field === '' && !closed) {
      quoted = true;
    } else {
      if (closed || char === '"') throw new Error('CSVの引用符を確認してください。');
      field += char;
    }
  }
  if (quoted) throw new Error('CSVの引用符が閉じていません。');
  row.push(field);
  if (row.some(value => value.trim())) rows.push(row);
  return rows;
}

export function decodeCsv(bytes) {
  try {
    return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
  } catch {
    return new TextDecoder('shift_jis', {fatal: true}).decode(bytes);
  }
}

const normalize = text => text.normalize('NFKC').trim();
function amount(text) {
  const str = text.replace(/[,\s￥¥円]/g, '').replace(/^[△▲]/, '-');
  return /^-?\d+$/.test(str) && yen(Number(str)) ? Number(str) : null;
}

function monthFrom(text) {
  const parts = text.match(/(?:^|')(\d{2}|\d{4})[年/.-]\s*(\d{1,2})(?:月|$|[/-])/);
  if (!parts) return '';
  const month = (parts[1].length === 2 ? '20' : '') + parts[1] + '-' + parts[2].padStart(2, '0');
  return validMonth(month) ? month : '';
}

export function readStatement(bytes, fallbackMonth) {
  const rows = parseCsv(decodeCsv(bytes)).map(row => row.map(normalize));
  if (!rows.length) throw new Error('CSVが空です。');
  const header = rows[0];
  const enavi = header.includes('支払方法') && header.includes('当月請求額');
  const compact = rows.some(row => row.length === 7 && /^\d{2,4}[/.-]/.test(row[0]));
  const wide = rows.some(row => row.length === 13 && /^\d{2,4}[/.-]/.test(row[0]));
  if (!enavi && compact === wide) throw new Error('対応するカード明細の形式を確認できません。');
  const result = [];
  for (const [index, row] of rows.entries()) {
    if (enavi && !index) continue;
    if (!enavi && (!row[0] || row.length === 3)) continue;
    if (row.length !== (enavi ? header.length : compact ? 7 : 13)) {
      throw new Error('CSVの' + (index + 1) + '行目の列数を確認してください。');
    }
    const method = row[enavi ? header.indexOf('支払方法') : 3];
    const bonus = /^(ボ|ボーナス(?:一括|1回|2回)?(?:払い)?)$/.test(method);
    const split = /^分割(?:払い)?$/.test(method) || (compact && /^\d+$/.test(method) && Number(method) > 1);
    if (!bonus && !split) continue;
    const fraction = compact ? [row[4], method] : (row[4].match(/(\d+)\s*\/\s*(\d+)/) || []).slice(1);
    const [current, total] = fraction.map(Number);
    const count = bonus ? 1 : current > 0 && current <= total && total <= 120 ? total - current + 1 : null;
    const paymentPeriod = compact ? row[6] : enavi ? row[header.indexOf('支払月')] || '' : row[5];
    const month = monthFrom(paymentPeriod);
    const charge = amount(row[enavi ? header.indexOf('当月請求額') : compact ? 5 : 6]);
    const payment = !compact && !enavi ? amount(row[7]) : null;
    result.push({
      line: index + 1, date: row[0], title: row[1], kind: bonus ? 'ボーナス' : '分割',
      month: month || (split || wide ? fallbackMonth : ''), count, amount: payment ?? charge,
      alternative: payment !== null && payment !== charge ? charge : null,
      negative: charge < 0 || payment < 0, original: compact ? amount(row[2]) : null
    });
  }
  return result;
}

const columns = ['schema', 'change_id', 'saved_at', 'item', 'previous_ids', 'value'];
const quote = value => '"' + value.replaceAll('"', '""') + '"';

export function encodeEvent(event) {
  const rows = event.entries.map(({key, parents, value}) => [
    '1', event.id, event.time, key, parents.join(' '), JSON.stringify(value)
  ]);
  return [columns, ...rows].map(row => row.map(quote).join(',')).join('\r\n') + '\r\n';
}

export function decodeEvent(text) {
  const [header, ...rows] = parseCsv(text);
  if (!rows.length || header.join(',') !== columns.join(',')) throw new Error('家計簿のCSV形式が不正です。');
  const [, id, time] = rows[0];
  const entries = rows.map(row => {
    if (row.length !== columns.length || row[0] !== '1' || row[1] !== id || row[2] !== time) {
      throw new Error('変更履歴の内容を確認してください。');
    }
    return {key: row[3], parents: row[4] ? row[4].split(' ') : [], value: JSON.parse(row[5])};
  });
  return {id, time, entries};
}
