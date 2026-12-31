import {encodeEvent, decodeEvent} from './csv.js';

const api = 'https://www.googleapis.com/drive/v3/';
const uploadApi = 'https://www.googleapis.com/upload/drive/v3/';
const folderMime = 'application/vnd.google-apps.folder';
const tag = 'kakeibo-v1';

export class Drive {
  constructor(token) {
    this.token = token;
    this.cache = new Map();
    this.folder = null;
  }

  async request(path, options = {}, base = api) {
    const response = await fetch(base + path, {
      ...options,
      headers: {...options.headers, Authorization: 'Bearer ' + this.token},
      cache: 'no-store',
      signal: AbortSignal.timeout(25000)
    });
    if (response.status === 401) throw new Error('Google Driveの接続が切れました。再接続してください。');
    if (response.status === 403) throw new Error('Google Driveのアクセス権とAPI設定を確認してください。');
    if (response.status === 409) return null;
    if (!response.ok) throw new Error('Google Driveの通信に失敗しました（' + response.status + '）。');
    return response;
  }

  async list(query) {
    const files = [];
    let pageToken;
    do {
      const params = new URLSearchParams({
        q: 'trashed = false and ' + query, spaces: 'drive',
        fields: 'nextPageToken,incompleteSearch,files(id,version,parents)', pageSize: '100'
      });
      if (pageToken) params.set('pageToken', pageToken);
      const result = await (await this.request('files?' + params)).json();
      if (result.incompleteSearch) throw new Error('ファイルの検索が完了していません。');
      files.push(...result.files);
      pageToken = result.nextPageToken;
    } while (pageToken);
    return files;
  }

  async connect() {
    const about = await (await this.request('about?fields=user(permissionId)')).json();
    this.account = about.user.permissionId;
    const folders = await this.list("mimeType = '" + folderMime + "' and appProperties has { key='app' and value='" + tag + "' }");
    this.folder = folders.map(file => file.id).sort()[0] || null;
  }

  async ensureFolder() {
    if (this.folder) return;
    const metadata = {name: '家計簿', mimeType: folderMime, appProperties: {app: tag}};
    const result = await this.request('files?fields=id', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(metadata)
    });
    this.folder = (await result.json()).id;
  }

  async read() {
    // 初回接続が2台で重なり、専用フォルダが複数できても全履歴を読み込む。
    const files = await this.list("mimeType = 'text/csv' and appProperties has { key='app' and value='" + tag + "' }");
    const events = [];
    for (let index = 0; index < files.length; index += 6) {
      const batch = await Promise.all(files.slice(index, index + 6).map(async file => {
        const cached = this.cache.get(file.id);
        if (cached?.version === file.version) return cached.event;
        const response = await this.request('files/' + file.id + '?alt=media');
        const event = decodeEvent(await response.text());
        this.cache.set(file.id, {version: file.version, event});
        return event;
      }));
      events.push(...batch);
    }
    return events;
  }

  async save(event) {
    await this.ensureFolder();
    if (!event.fileId) {
      const ids = await (await this.request('files/generateIds?count=1&space=drive')).json();
      event.fileId = ids.ids[0];
    }
    const metadata = {
      id: event.fileId, name: event.time.slice(0, 10) + '-' + event.id + '.csv',
      mimeType: 'text/csv', parents: [this.folder], appProperties: {app: tag}
    };
    const boundary = 'kakeibo_' + crypto.randomUUID();
    const csv = encodeEvent(event);
    const body = [
      '--' + boundary, 'Content-Type: application/json; charset=UTF-8', '', JSON.stringify(metadata),
      '--' + boundary, 'Content-Type: text/csv; charset=UTF-8', '', csv, '--' + boundary + '--', ''
    ].join('\r\n');
    const result = await this.request('files?uploadType=multipart&fields=id,version', {
      method: 'POST', headers: {'Content-Type': 'multipart/related; boundary=' + boundary}, body
    }, uploadApi);
    if (!result) {
      const previous = await this.request('files/' + event.fileId + '?alt=media');
      if (await previous.text() !== csv) throw new Error('再送するファイルの内容が一致しません。');
      return;
    }
    const saved = await result.json();
    this.cache.set(saved.id, {version: saved.version, event});
  }
}
