const SyncManager = (() => {
  const STORAGE_KEY = 'syncSettings';
  const SYNC_FILE_NAME = 'VocabularySync.json';
  const GOOGLE_CLIENT_ID = 'REPLACE_WITH_GOOGLE_CLIENT_ID.apps.googleusercontent.com';
  const ONEDRIVE_CLIENT_ID = 'REPLACE_WITH_ONEDRIVE_CLIENT_ID';
  const GOOGLE_SCOPES = ['https://www.googleapis.com/auth/drive.appdata'];
  const ONEDRIVE_SCOPES = ['files.readwrite.appfolder', 'offline_access'];

  const PROVIDER_LABELS = {
    google: 'Google Drive',
    onedrive: 'OneDrive'
  };

  function storageGet(key) {
    return new Promise(resolve => {
      chrome.storage.local.get({ [key]: null }, result => resolve(result[key]));
    });
  }

  function storageSet(key, value) {
    return new Promise(resolve => {
      chrome.storage.local.set({ [key]: value }, () => resolve());
    });
  }

  async function loadSettings() {
    const settings = await storageGet(STORAGE_KEY);
    if (!settings || typeof settings !== 'object') {
      return { provider: null, lastSyncAt: null, google: {}, onedrive: {} };
    }
    return settings;
  }

  async function saveSettings(settings) {
    await storageSet(STORAGE_KEY, settings);
  }

  function isClientConfigured(provider) {
    if (provider === 'google') {
      return GOOGLE_CLIENT_ID && !GOOGLE_CLIENT_ID.startsWith('REPLACE_WITH');
    }
    if (provider === 'onedrive') {
      return ONEDRIVE_CLIENT_ID && !ONEDRIVE_CLIENT_ID.startsWith('REPLACE_WITH');
    }
    return false;
  }

  function buildAuthUrl(provider) {
    const redirectUri = chrome.identity.getRedirectURL(provider);
    if (provider === 'google') {
      const params = new URLSearchParams({
        client_id: GOOGLE_CLIENT_ID,
        response_type: 'token',
        redirect_uri: redirectUri,
        scope: GOOGLE_SCOPES.join(' '),
        include_granted_scopes: 'true',
        prompt: 'consent'
      });
      return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
    }
    if (provider === 'onedrive') {
      const params = new URLSearchParams({
        client_id: ONEDRIVE_CLIENT_ID,
        response_type: 'token',
        redirect_uri: redirectUri,
        scope: ONEDRIVE_SCOPES.join(' '),
        response_mode: 'fragment'
      });
      return `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?${params.toString()}`;
    }
    throw new Error('Unsupported provider');
  }

  function extractTokenFromUrl(redirectUrl) {
    if (!redirectUrl) return null;
    const hash = redirectUrl.split('#')[1] || '';
    const params = new URLSearchParams(hash);
    const accessToken = params.get('access_token');
    if (!accessToken) return null;
    const expiresIn = parseInt(params.get('expires_in') || '3600', 10);
    return {
      accessToken,
      expiresAt: Date.now() + expiresIn * 1000 - 60000 // subtract 1 minute safety window
    };
  }

  function launchAuthFlow(provider) {
    const url = buildAuthUrl(provider);
    return new Promise((resolve, reject) => {
      chrome.identity.launchWebAuthFlow({ url, interactive: true }, redirectUrl => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        const tokenInfo = extractTokenFromUrl(redirectUrl);
        if (!tokenInfo) {
          reject(new Error('Authorization failed or was cancelled.'));
          return;
        }
        resolve(tokenInfo);
      });
    });
  }

  async function ensureAccessToken(settings, provider) {
    const providerSettings = settings[provider] || {};
    if (providerSettings.accessToken && providerSettings.expiresAt && providerSettings.expiresAt > Date.now()) {
      return providerSettings.accessToken;
    }
    if (!isClientConfigured(provider)) {
      throw new Error(`${PROVIDER_LABELS[provider]} OAuth client is not configured.`);
    }
    const token = await launchAuthFlow(provider);
    settings[provider] = { ...providerSettings, ...token };
    await saveSettings(settings);
    return token.accessToken;
  }

  async function fetchGoogleFileId(accessToken, existingId) {
    if (existingId) {
      return existingId;
    }
    const listRes = await fetch('https://www.googleapis.com/drive/v3/files?pageSize=1&q=' + encodeURIComponent(`name='${SYNC_FILE_NAME}' and trashed=false`) + '&spaces=appDataFolder&fields=files(id,name)', {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!listRes.ok) {
      throw new Error('Failed to list Google Drive files.');
    }
    const listJson = await listRes.json();
    const file = listJson.files && listJson.files[0];
    return file ? file.id : null;
  }

  async function createGoogleFile(accessToken) {
    const metadata = { name: SYNC_FILE_NAME, parents: ['appDataFolder'] };
    const boundary = 'boundary-' + Math.random().toString(16).slice(2);
    const body = [`--${boundary}`, 'Content-Type: application/json; charset=UTF-8', '', JSON.stringify(metadata), `--${boundary}`, 'Content-Type: application/json; charset=UTF-8', '', JSON.stringify(VocabularyStore.stateToPayload(VocabularyStore.createEmptyState())), `--${boundary}--`, ''].join('\r\n');
    const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`
      },
      body
    });
    if (!res.ok) {
      throw new Error('Failed to create sync file in Google Drive.');
    }
    const data = await res.json();
    return data.id;
  }

  async function downloadFromGoogle(accessToken, fileId) {
    if (!fileId) return null;
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (res.status === 404) {
      return null;
    }
    if (!res.ok) {
      throw new Error('Failed to download data from Google Drive.');
    }
    const text = await res.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch (_) {
      return null;
    }
  }

  async function uploadToGoogle(accessToken, fileId, payload) {
    const res = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8'
      },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      throw new Error('Failed to upload data to Google Drive.');
    }
  }

  async function downloadFromOneDrive(accessToken) {
    const res = await fetch(`https://graph.microsoft.com/v1.0/me/drive/special/approot:/${SYNC_FILE_NAME}:/content`, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (res.status === 404) {
      return null;
    }
    if (!res.ok) {
      throw new Error('Failed to download data from OneDrive.');
    }
    const text = await res.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch (_) {
      return null;
    }
  }

  async function uploadToOneDrive(accessToken, payload) {
    const res = await fetch(`https://graph.microsoft.com/v1.0/me/drive/special/approot:/${SYNC_FILE_NAME}:/content`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8'
      },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      throw new Error('Failed to upload data to OneDrive.');
    }
  }

  async function connect(provider) {
    if (!['google', 'onedrive'].includes(provider)) {
      throw new Error('Unsupported provider.');
    }
    const settings = await loadSettings();
    const token = await ensureAccessToken(settings, provider);
    settings.provider = provider;
    await saveSettings(settings);
    return { provider, token };
  }

  async function disconnect() {
    await saveSettings({ provider: null, lastSyncAt: null, google: {}, onedrive: {} });
  }

  async function syncNow() {
    const settings = await loadSettings();
    if (!settings.provider) {
      throw new Error('No sync provider connected.');
    }
    const provider = settings.provider;
    const accessToken = await ensureAccessToken(settings, provider);
    let remotePayload = null;
    let fileId = null;
    if (provider === 'google') {
      fileId = await fetchGoogleFileId(accessToken, settings.google?.fileId);
      if (!fileId) {
        fileId = await createGoogleFile(accessToken);
      } else {
        remotePayload = await downloadFromGoogle(accessToken, fileId);
      }
    } else if (provider === 'onedrive') {
      remotePayload = await downloadFromOneDrive(accessToken);
    }

    const localState = await VocabularyStore.loadState();
    const remoteState = VocabularyStore.payloadToState(remotePayload);
    const mergedState = VocabularyStore.mergeStates(localState, remoteState);
    mergedState.pendingSync = false;
    const syncTimestamp = Date.now();
    mergedState.lastSyncedAt = syncTimestamp;
    await VocabularyStore.overwriteState(mergedState, {
      broadcast: true,
      markDirty: false,
      pendingSync: false,
      lastSyncedAt: syncTimestamp
    });
    const payload = VocabularyStore.stateToPayload(mergedState);
    payload.lastSyncedAt = syncTimestamp;

    if (provider === 'google') {
      await uploadToGoogle(accessToken, fileId, payload);
      settings.google = { ...settings.google, fileId };
    } else if (provider === 'onedrive') {
      await uploadToOneDrive(accessToken, payload);
    }
    settings.lastSyncAt = syncTimestamp;
    await saveSettings(settings);
    return { provider, lastSyncAt: syncTimestamp };
  }

  async function getStatus() {
    const settings = await loadSettings();
    const provider = settings.provider;
    return {
      provider,
      providerLabel: provider ? PROVIDER_LABELS[provider] : 'Not connected',
      lastSyncAt: settings.lastSyncAt || null,
      isClientConfigured: provider ? isClientConfigured(provider) : true,
      availableProviders: {
        google: { configured: isClientConfigured('google') },
        onedrive: { configured: isClientConfigured('onedrive') }
      }
    };
  }

  return {
    connect,
    disconnect,
    syncNow,
    getStatus,
    loadSettings,
    saveSettings,
    isClientConfigured: provider => isClientConfigured(provider)
  };
})();
