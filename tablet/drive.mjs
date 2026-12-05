import { validSnapshot } from './calendar.mjs';

export const driveScope = 'https://www.googleapis.com/auth/drive.appdata';
export const snapshotName = 'desktopagenda-tablet-v1.json';
const api = 'https://www.googleapis.com/drive/v3/';

export function validClientId(value) {
  return typeof value === 'string' && /^\d+-[a-z0-9_-]+\.apps\.googleusercontent\.com$/i.test(value);
}

export class DriveError extends Error {
  constructor(status) {
    super('Drive 요청 실패 (' + status + ')');
    this.status = status;
  }
}

export function createDriveReader(accessToken, fetcher = fetch) {
  async function get(path, query, signal) {
    const url = new URL(path, api);
    url.search = new URLSearchParams(query);
    const response = await fetcher(url, {
      method: 'GET', headers: { Authorization: 'Bearer ' + accessToken },
      cache: 'no-store', credentials: 'omit', signal,
    });
    if (!response.ok) throw new DriveError(response.status);
    return response.json();
  }

  return {
    async account(signal) {
      const { user } = await get('about', { fields: 'user(permissionId,displayName,emailAddress)' }, signal);
      if (typeof user?.permissionId !== 'string' || !user.permissionId) throw new Error('Google 계정을 확인할 수 없습니다.');
      return { id: user.permissionId, name: user.displayName ?? '', email: user.emailAddress ?? '' };
    },
    async latest(signal) {
      const candidates = [];
      const pages = new Set();
      let pageToken = '';
      do {
        if (pages.has(pageToken)) throw new Error('Drive 파일 목록을 끝까지 읽지 못했습니다.');
        pages.add(pageToken);
        const query = {
          spaces: 'appDataFolder',
          q: "trashed=false and appProperties has { key='desktopAgendaTablet' and value='v1' }",
          fields: 'nextPageToken,incompleteSearch,files(id,name,modifiedTime,size)',
          pageSize: '100',
          orderBy: 'modifiedTime desc',
        };
        if (pageToken) query.pageToken = pageToken;
        const page = await get('files', query, signal);
        if (page.incompleteSearch || !Array.isArray(page.files)) throw new Error('Drive 파일 목록을 끝까지 읽지 못했습니다.');
        candidates.push(...page.files.filter(file => file?.name === snapshotName
          && typeof file.id === 'string' && /^[\w-]+$/.test(file.id)));
        pageToken = page.nextPageToken || '';
      } while (pageToken);
      candidates.sort((a, b) => Date.parse(b.modifiedTime) - Date.parse(a.modifiedTime));

      let skipped = 0;
      for (const file of candidates) {
        try {
          const snapshot = await get('files/' + encodeURIComponent(file.id), { alt: 'media' }, signal);
          if (validSnapshot(snapshot)) return { snapshot, skipped };
        } catch (error) {
          if (!(error instanceof SyntaxError) && error.status !== 404) throw error;
        }
        skipped += 1;
      }
      return { snapshot: null, skipped };
    },
  };
}

function accountKey(clientId, accountId) {
  return clientId + '/' + accountId;
}

export function createReaderSession({ cache, reader = createDriveReader, now = Date.now, onChange = () => {} }) {
  let revision = 0;
  let state = { phase: 'disconnected', account: null, snapshot: null, verifiedAt: null, message: '' };
  let connection = null;
  let active = null;
  let pending = null;
  let cacheQueue = Promise.resolve();
  let lastKnownKey = null;

  function show(changes) {
    state = { ...state, ...changes };
    onChange(state);
  }

  function cacheTask(operation) {
    const task = cacheQueue.then(operation);
    cacheQueue = task.catch(() => {});
    return task;
  }

  function reset() {
    revision += 1;
    active?.abort();
    active = null;
    connection = null;
    pending = null;
    return revision;
  }

  function failed(error) {
    if (error.status === 401) {
      connection = null;
      show({ phase: 'expired', message: 'Google 연결이 만료되었습니다.' });
      return;
    }
    show({ phase: 'error', message: error.status === 403
      ? 'Google Drive 접근 권한을 확인해 주세요.'
      : 'Drive 사본을 가져오지 못했습니다.' });
  }

  async function restore(clientId) {
    if (state.phase !== 'disconnected') return;
    const request = revision;
    const record = await cacheTask(() => cache.last()).catch(() => null);
    if (revision !== request || state.phase !== 'disconnected' || !record || record.clientId !== clientId) return;
    lastKnownKey = record.key;
    show({
      phase: 'cached', account: record.account, snapshot: validSnapshot(record.snapshot) ? record.snapshot : null,
      verifiedAt: record.verifiedAt, message: '',
    });
  }

  function start() {
    const request = reset();
    show({ phase: 'connecting', account: null, snapshot: null, verifiedAt: null, message: '' });
    void cacheTask(() => cache.deactivate()).catch(() => {});
    return request;
  }

  function failConnection(request, message) {
    if (!isConnecting(request)) return false;
    show({ phase: 'error', message });
    return true;
  }

  function isConnecting(request) {
    return revision === request && state.phase === 'connecting';
  }

  async function authorize(request, clientId, accessToken, seconds) {
    if (!isConnecting(request)) return;
    const controller = new AbortController();
    active = controller;
    try {
      const drive = reader(accessToken);
      const account = await drive.account(controller.signal);
      if (revision !== request) return;
      const key = accountKey(clientId, account.id);
      const record = await cacheTask(async () => {
        if (revision !== request) return null;
        const stored = await cache.read(key);
        if (revision !== request) return null;
        await cache.activate(key);
        return stored;
      }).catch(() => null);
      if (revision !== request) return;
      lastKnownKey = key;
      connection = { drive, key, clientId, expires: now() + Math.max(0, Number(seconds) || 0) * 1000 };
      show({
        phase: 'loading', account, snapshot: validSnapshot(record?.snapshot) ? record.snapshot : null,
        verifiedAt: record?.verifiedAt ?? null, message: '',
      });
      return refresh();
    } catch (error) {
      if (revision === request) failed(error);
    } finally {
      if (active === controller) active = null;
    }
  }

  function refresh() {
    if (!connection || pending) return pending;
    if (now() >= connection.expires) {
      connection = null;
      show({ phase: 'expired', message: 'Google 연결이 만료되었습니다.' });
      return;
    }
    const request = revision;
    const { drive, key, clientId } = connection;
    const controller = new AbortController();
    active = controller;
    show({ phase: 'loading', message: '' });
    pending = (async () => {
      await Promise.resolve();
      try {
        const { snapshot, skipped } = await drive.latest(controller.signal);
        if (revision !== request) return;
        if (!snapshot) {
          show({
            phase: state.snapshot ? 'stale' : 'empty',
            message: skipped ? 'Drive에서 읽을 수 있는 사본을 찾지 못했습니다.' : 'Drive에 PC 사본이 없습니다.',
          });
          return;
        }
        const verifiedAt = new Date(now()).toISOString();
        const record = { key, clientId, account: state.account, snapshot, verifiedAt };
        const stored = await cacheTask(async () => {
          if (revision !== request) return false;
          await cache.write(record);
          return true;
        }).catch(() => false);
        if (revision !== request) return;
        show({
          phase: skipped ? 'stale' : 'ready',
          snapshot: state.snapshot?.generation === snapshot.generation ? state.snapshot : snapshot, verifiedAt,
          message: [
            skipped ? '더 최근의 사본을 읽을 수 없어 이전 사본을 표시합니다.' : '',
            stored ? '' : '이 기기에 오프라인 사본을 보관하지 못했습니다.',
          ].filter(Boolean).join(' '),
        });
      } catch (error) {
        if (revision === request) failed(error);
      } finally {
        if (active === controller) {
          active = null;
          pending = null;
        }
      }
    })();
    return pending;
  }

  async function disconnect() {
    const request = reset();
    const key = lastKnownKey;
    lastKnownKey = null;
    show({ phase: 'disconnected', account: null, snapshot: null, verifiedAt: null, message: '' });
    try {
      await cacheTask(() => cache.clear(key));
    } catch {
      if (revision === request) show({ message: '이 기기의 오프라인 사본을 지우지 못했습니다.' });
    }
  }

  return {
    restore, start, failConnection, isConnecting, authorize, refresh, disconnect,
    get state() { return state; },
    get connected() { return connection !== null; },
  };
}

export function createSnapshotCache() {
  let opening;
  function database() {
    if (!opening) opening = new Promise((resolve, reject) => {
      const request = indexedDB.open('DesktopAgendaTablet', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('snapshot');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return opening;
  }
  async function transaction(mode, operation) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('snapshot', mode);
      let result = null;
      operation(tx.objectStore('snapshot'), value => { result = value; });
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error ?? new Error('로컬 사본에 접근하지 못했습니다.'));
    });
  }
  const activeKey = 'active';
  return {
    last: () => transaction('readonly', (store, result) => {
      const request = store.get(activeKey);
      request.onsuccess = () => {
        if (!request.result) return;
        const active = store.get(request.result);
        active.onsuccess = () => result(active.result);
      };
    }),
    read: key => transaction('readonly', (store, result) => {
      const request = store.get(key);
      request.onsuccess = () => result(request.result);
    }),
    activate: key => transaction('readwrite', store => store.put(key, activeKey)),
    deactivate: () => transaction('readwrite', store => store.delete(activeKey)),
    write: record => transaction('readwrite', store => {
      store.put(record, record.key);
      store.put(record.key, activeKey);
    }),
    clear: key => transaction('readwrite', store => {
      if (key) store.delete(key);
      const request = store.get(activeKey);
      request.onsuccess = () => {
        if (request.result) store.delete(request.result);
        store.delete(activeKey);
      };
    }),
  };
}
