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
  let epoch = null;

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

  function hideAccount(message = '다른 창에서 Google 연결을 변경했습니다. 다시 연결해 주세요.') {
    reset();
    epoch = null;
    show({ phase: 'disconnected', account: null, snapshot: null, verifiedAt: null, message });
  }

  // A suspended tab can miss notifications. Check again on resume and before
  // each network refresh. Cached writes also check inside their own transaction.
  async function checkAccount() {
    const request = revision;
    if (epoch === null && state.phase !== 'connecting') return true;
    const current = await cacheTask(() => cache.current(epoch)).catch(() => null);
    if (request !== revision) return false;
    if (current === null) hideAccount('이 기기의 계정을 확인하지 못했습니다. 저장소 설정을 확인하고 다시 연결해 주세요.');
    else if (!current) hideAccount();
    return current;
  }
  cache.onChange(() => { void checkAccount(); });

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
    if (record.key !== accountKey(clientId, record.account?.id)) return;
    epoch = record.epoch;
    if (!await checkAccount() || request !== revision) return;
    show({
      phase: 'cached', account: record.account, snapshot: validSnapshot(record.snapshot) ? record.snapshot : null,
      verifiedAt: record.verifiedAt, message: '',
    });
  }

  function start() {
    const request = reset();
    show({ phase: 'connecting', account: null, snapshot: null, verifiedAt: null, message: '' });
    epoch = null;
    void cacheTask(async () => {
      const next = await cache.deactivate();
      if (request === revision) epoch = next;
    }).catch(() => failConnection(request, '이 기기의 계정 전환을 확인하지 못했습니다. 저장소 설정을 확인하세요.'));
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
      const activation = await cacheTask(() => isConnecting(request) ? cache.activate(key, epoch) : null);
      if (!isConnecting(request)) return;
      if (!activation) return hideAccount();
      const { record } = activation;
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

  async function refresh() {
    if (!await checkAccount()) return;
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
          return cache.write(record, epoch);
        }).catch(() => null);
        if (revision !== request) return;
        if (stored === false) return hideAccount();
        if (!stored && !await checkAccount()) return;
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
    show({ phase: 'disconnected', account: null, snapshot: null, verifiedAt: null, message: '' });
    try {
      await cacheTask(() => cache.clear(epoch));
      if (revision === request) epoch = null;
    } catch {
      if (revision === request) show({ message: '이 기기의 오프라인 사본을 지우지 못했습니다.' });
    }
  }

  return {
    restore, start, failConnection, isConnecting, authorize, refresh, checkAccount, disconnect,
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
  const epochKey = 'epoch';
  const notice = 'DesktopAgendaTablet.accountChange';
  let channel;
  try { channel = new BroadcastChannel(notice); } catch { /* Storage event fallback below. */ }

  function withEpoch(mode, operation) {
    return transaction(mode, (store, result) => {
      const request = store.get(epochKey);
      request.onsuccess = () => operation(store, result, request.result ?? 0);
    });
  }

  async function invalidate(clear, expected) {
    const next = await withEpoch('readwrite', (store, result, epoch) => {
      if (clear && expected !== null && expected !== epoch) return;
      if (clear) store.clear();
      else store.delete(activeKey);
      store.put(epoch + 1, epochKey);
      result(epoch + 1);
    });
    if (next !== null) {
      channel?.postMessage(next);
      try { localStorage.setItem(notice, String(next)); } catch { /* Resume also checks IndexedDB. */ }
    }
    return next;
  }

  return {
    onChange(listener) {
      if (channel) channel.onmessage = listener;
      else globalThis.addEventListener('storage', event => { if (event.key === notice) listener(); });
    },
    current: expected => withEpoch('readonly', (store, result, epoch) => result(expected === epoch)),
    last: () => withEpoch('readonly', (store, result, epoch) => {
      const request = store.get(activeKey);
      request.onsuccess = () => {
        if (!request.result) return;
        const active = store.get(request.result);
        active.onsuccess = () => {
          if (active.result?.key === request.result) result({ ...active.result, epoch });
        };
      };
    }),
    activate: (key, expected) => withEpoch('readwrite', (store, result, epoch) => {
      if (epoch !== expected) return;
      store.put(key, activeKey);
      const request = store.get(key);
      request.onsuccess = () => result({ record: request.result });
    }),
    deactivate: () => invalidate(false),
    clear: expected => invalidate(true, expected),
    write: (record, expected) => withEpoch('readwrite', (store, result, epoch) => {
      result(false);
      if (epoch !== expected) return;
      const request = store.get(activeKey);
      request.onsuccess = () => {
        if (request.result !== record.key) return;
        store.put(record, record.key);
        result(true);
      };
    }),
  };
}
