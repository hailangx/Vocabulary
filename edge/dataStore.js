const VocabularyStore = (() => {
  const STORAGE_KEY = 'vocabularyState';
  const LEGACY_KEY = 'vocabulary';
  const SCHEMA_VERSION = 2;

  function now() {
    return Date.now();
  }

  function clone(obj) {
    return obj ? JSON.parse(JSON.stringify(obj)) : obj;
  }

  function createEmptyState() {
    return {
      schemaVersion: SCHEMA_VERSION,
      entries: {},
      lastSyncedAt: null,
      pendingSync: false,
      updatedAt: now()
    };
  }

  function normalizeState(raw) {
    if (!raw || typeof raw !== 'object') {
      return createEmptyState();
    }
    const state = createEmptyState();
    if (raw.entries && typeof raw.entries === 'object') {
      Object.keys(raw.entries).forEach(id => {
        const entry = raw.entries[id];
        if (!entry || typeof entry !== 'object') return;
        const text = typeof entry.text === 'string' ? entry.text.trim() : '';
        if (!text) return;
        const updatedAt = typeof entry.updatedAt === 'number' ? entry.updatedAt : now();
        const createdAt = typeof entry.createdAt === 'number' ? entry.createdAt : updatedAt;
        state.entries[id] = {
          id,
          text,
          normalized: typeof entry.normalized === 'string' ? entry.normalized : text.toLowerCase(),
          createdAt,
          updatedAt,
          deleted: Boolean(entry.deleted)
        };
      });
    }
    state.lastSyncedAt = typeof raw.lastSyncedAt === 'number' ? raw.lastSyncedAt : null;
    state.pendingSync = Boolean(raw.pendingSync);
    state.updatedAt = typeof raw.updatedAt === 'number' ? raw.updatedAt : now();
    state.schemaVersion = SCHEMA_VERSION;
    return state;
  }

  function generateId() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
      return crypto.randomUUID();
    }
    return `word-${now()}-${Math.random().toString(16).slice(2)}`;
  }

  function storageGet(keys) {
    return new Promise(resolve => {
      chrome.storage.local.get(keys, result => resolve(result));
    });
  }

  function storageSet(items) {
    return new Promise(resolve => {
      chrome.storage.local.set(items, () => resolve());
    });
  }

  function storageRemove(keys) {
    return new Promise(resolve => {
      chrome.storage.local.remove(keys, () => resolve());
    });
  }

  function notifyUpdate() {
    try {
      chrome.runtime?.sendMessage?.({ type: 'vocabulary-updated' });
    } catch (_) {
      /* ignore */
    }
  }

  async function loadState() {
    const data = await storageGet({ [STORAGE_KEY]: null, [LEGACY_KEY]: null });
    let state = data[STORAGE_KEY];
    if (!state) {
      const legacy = Array.isArray(data[LEGACY_KEY]) ? data[LEGACY_KEY] : [];
      state = migrateLegacy(legacy);
      await storageSet({ [STORAGE_KEY]: state });
      if (data[LEGACY_KEY] !== null && data[LEGACY_KEY] !== undefined) {
        await storageRemove(LEGACY_KEY);
      }
    }
    return normalizeState(state);
  }

  function migrateLegacy(legacyList) {
    const state = createEmptyState();
    legacyList.forEach((word, index) => {
      if (typeof word !== 'string') return;
      const text = word.trim();
      if (!text) return;
      const normalized = text.toLowerCase();
      const existing = Object.values(state.entries).find(entry => entry.normalized === normalized && !entry.deleted);
      if (existing) return;
      const id = generateId();
      const ts = now() + index;
      state.entries[id] = {
        id,
        text,
        normalized,
        createdAt: ts,
        updatedAt: ts,
        deleted: false
      };
    });
    state.updatedAt = now();
    state.pendingSync = true;
    return state;
  }

  function sortEntries(entries) {
    return entries.sort((a, b) => a.createdAt - b.createdAt);
  }

  async function saveState(state, options = {}) {
    const next = normalizeState(state);
    next.updatedAt = now();
    if (options.markDirty !== false) {
      next.pendingSync = true;
    }
    if (typeof options.lastSyncedAt === 'number') {
      next.lastSyncedAt = options.lastSyncedAt;
    }
    if (options.markDirty === false && options.setPendingSync === false) {
      next.pendingSync = false;
    }
    await storageSet({ [STORAGE_KEY]: next });
    if (options.broadcast !== false) {
      notifyUpdate();
    }
    return next;
  }

  async function overwriteState(state, options = {}) {
    const next = normalizeState(state);
    if (typeof options.lastSyncedAt === 'number') {
      next.lastSyncedAt = options.lastSyncedAt;
    }
    if (options.markDirty === false) {
      next.pendingSync = Boolean(options.pendingSync);
    }
    await storageSet({ [STORAGE_KEY]: next });
    if (options.broadcast !== false) {
      notifyUpdate();
    }
    return next;
  }

  function getActiveEntriesFromState(state) {
    return sortEntries(Object.values(state.entries).filter(entry => !entry.deleted));
  }

  async function getActiveEntries() {
    const state = await loadState();
    return getActiveEntriesFromState(state);
  }

  async function getWordList() {
    const entries = await getActiveEntries();
    return entries.map(entry => entry.text);
  }

  async function addWord(text) {
    const trimmed = typeof text === 'string' ? text.trim() : '';
    if (!trimmed) {
      return { status: 'empty' };
    }
    const state = await loadState();
    const normalized = trimmed.toLowerCase();
    const exists = Object.values(state.entries).find(entry => !entry.deleted && entry.normalized === normalized);
    if (exists) {
      return { status: 'duplicate', entry: exists };
    }
    const ts = now();
    const entry = {
      id: generateId(),
      text: trimmed,
      normalized,
      createdAt: ts,
      updatedAt: ts,
      deleted: false
    };
    state.entries[entry.id] = entry;
    state.pendingSync = true;
    const next = await saveState(state);
    return { status: 'added', entry, state: next };
  }

  async function updateWord(id, newText) {
    const trimmed = typeof newText === 'string' ? newText.trim() : '';
    if (!trimmed) {
      return { status: 'empty' };
    }
    const state = await loadState();
    const entry = state.entries[id];
    if (!entry || entry.deleted) {
      return { status: 'missing' };
    }
    const normalized = trimmed.toLowerCase();
    const other = Object.values(state.entries).find(item => item.id !== id && !item.deleted && item.normalized === normalized);
    if (other) {
      return { status: 'duplicate', entry: other };
    }
    entry.text = trimmed;
    entry.normalized = normalized;
    entry.updatedAt = now();
    state.entries[id] = entry;
    state.pendingSync = true;
    const next = await saveState(state);
    return { status: 'updated', entry, state: next };
  }

  async function removeWord(id) {
    const state = await loadState();
    const entry = state.entries[id];
    if (!entry) {
      return { status: 'missing' };
    }
    if (entry.deleted) {
      return { status: 'already-deleted' };
    }
    entry.deleted = true;
    entry.updatedAt = now();
    state.entries[id] = entry;
    state.pendingSync = true;
    const next = await saveState(state);
    return { status: 'deleted', entry, state: next };
  }

  function stateToPayload(state) {
    const normalizedState = normalizeState(state);
    return {
      schemaVersion: SCHEMA_VERSION,
      exportedAt: now(),
      lastSyncedAt: normalizedState.lastSyncedAt || null,
      pendingSync: normalizedState.pendingSync,
      entries: Object.values(normalizedState.entries)
    };
  }

  function payloadToState(payload) {
    if (!payload) return createEmptyState();
    if (Array.isArray(payload)) {
      return migrateLegacy(payload);
    }
    if (typeof payload !== 'object' || !Array.isArray(payload.entries)) {
      return createEmptyState();
    }
    const state = createEmptyState();
    payload.entries.forEach(item => {
      if (!item || typeof item !== 'object') return;
      const text = typeof item.text === 'string' ? item.text.trim() : '';
      if (!text) return;
      const id = item.id || generateId();
      const updatedAt = typeof item.updatedAt === 'number' ? item.updatedAt : now();
      const createdAt = typeof item.createdAt === 'number' ? item.createdAt : updatedAt;
      const normalized = typeof item.normalized === 'string' ? item.normalized : text.toLowerCase();
      const existing = Object.values(state.entries).find(entry => entry.normalized === normalized && !entry.deleted);
      if (existing && existing.updatedAt >= updatedAt) {
        return;
      }
      if (existing && existing.updatedAt < updatedAt) {
        delete state.entries[existing.id];
      }
      state.entries[id] = {
        id,
        text,
        normalized,
        createdAt,
        updatedAt,
        deleted: Boolean(item.deleted)
      };
    });
    state.pendingSync = Boolean(payload.pendingSync);
    state.lastSyncedAt = typeof payload.lastSyncedAt === 'number' ? payload.lastSyncedAt : null;
    return state;
  }

  function mergeStates(localState, remoteState) {
    const local = normalizeState(localState);
    const remote = normalizeState(remoteState);
    const merged = createEmptyState();
    const ids = new Set([...Object.keys(local.entries), ...Object.keys(remote.entries)]);
    ids.forEach(id => {
      const localEntry = local.entries[id];
      const remoteEntry = remote.entries[id];
      if (localEntry && remoteEntry) {
        merged.entries[id] = localEntry.updatedAt >= remoteEntry.updatedAt ? clone(localEntry) : clone(remoteEntry);
      } else if (localEntry) {
        merged.entries[id] = clone(localEntry);
      } else if (remoteEntry) {
        merged.entries[id] = clone(remoteEntry);
      }
    });
    merged.pendingSync = Boolean(local.pendingSync || remote.pendingSync);
    merged.lastSyncedAt = Math.max(local.lastSyncedAt || 0, remote.lastSyncedAt || 0) || null;
    merged.updatedAt = now();
    return merged;
  }

  async function importData(payload) {
    const state = await loadState();
    const incomingState = payloadToState(payload);
    const merged = mergeStates(state, incomingState);
    merged.pendingSync = true;
    return saveState(merged);
  }

  return {
    loadState,
    getActiveEntries,
    getWordList,
    addWord,
    updateWord,
    removeWord,
    stateToPayload,
    payloadToState,
    mergeStates,
    importData,
    saveState,
    overwriteState,
    createEmptyState,
    getActiveEntriesFromState
  };
})();
