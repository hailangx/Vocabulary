let voiceName = '';
let speechRate = 1.0;

async function exportVocabulary() {
  try {
    const state = await VocabularyStore.loadState();
    const payload = VocabularyStore.stateToPayload(state);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'vocabulary-sync.json';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 0);
  } catch (error) {
    alert('Failed to export vocabulary: ' + (error?.message || 'Unknown error'));
  }
}

function importVocabulary(file) {
  const reader = new FileReader();
  reader.onload = async event => {
    try {
      const text = event.target?.result;
      const payload = JSON.parse(text);
      await VocabularyStore.importData(payload);
      await refreshVocabulary();
    } catch (err) {
      alert('Failed to import: ' + (err?.message || 'Invalid file'));
    }
  };
  reader.readAsText(file);
}

function renderList(entries) {
  const list = document.getElementById('list');
  if (!list) return;
  list.innerHTML = '';
  if (entries.length === 0) {
    const empty = document.createElement('li');
    empty.textContent = 'No vocabulary saved yet.';
    list.appendChild(empty);
    return;
  }

  entries.forEach(entry => {
    const li = document.createElement('li');
    li.dataset.id = entry.id;

    const span = document.createElement('span');
    span.textContent = entry.text;
    span.className = 'word';
    li.appendChild(span);

    const pronounceBtn = document.createElement('button');
    pronounceBtn.textContent = '🔊';
    pronounceBtn.title = 'Pronounce';
    pronounceBtn.addEventListener('click', () => {
      chrome.tts.speak(entry.text, {
        lang: 'en-US',
        voiceName: voiceName || undefined,
        rate: speechRate,
      });
    });
    li.appendChild(pronounceBtn);

    const editBtn = document.createElement('button');
    editBtn.textContent = '✏️';
    editBtn.title = 'Edit';
    editBtn.addEventListener('click', async () => {
      const updated = prompt('Edit word', entry.text);
      if (updated == null) return;
      const trimmed = updated.trim();
      if (!trimmed) return;
      const result = await VocabularyStore.updateWord(entry.id, trimmed);
      if (result.status === 'duplicate') {
        alert('That word already exists in your list.');
        return;
      }
      await refreshVocabulary();
    });
    li.appendChild(editBtn);

    const removeBtn = document.createElement('button');
    removeBtn.textContent = '🗑️';
    removeBtn.title = 'Remove';
    removeBtn.addEventListener('click', async () => {
      await VocabularyStore.removeWord(entry.id);
      await refreshVocabulary();
    });
    li.appendChild(removeBtn);

    list.appendChild(li);
  });
}

async function refreshVocabulary() {
  const entries = await VocabularyStore.getActiveEntries();
  renderList(entries);
}

function setupTabs() {
  document.getElementById('tab-vocab').addEventListener('click', () => showSection('vocab'));
  document.getElementById('tab-dict').addEventListener('click', () => showSection('dict'));
}

function showSection(section) {
  document.getElementById('vocab-section').hidden = section !== 'vocab';
  document.getElementById('dict-section').hidden = section !== 'dict';
  document.getElementById('tab-vocab').classList.toggle('active', section === 'vocab');
  document.getElementById('tab-dict').classList.toggle('active', section === 'dict');
}

function initSettings() {
  const voiceSelect = document.getElementById('voice-select');
  const rateSlider = document.getElementById('speech-rate');
  const rateLabel = document.getElementById('rate-label');

  chrome.tts.getVoices(voices => {
    voices.forEach(v => {
      const opt = document.createElement('option');
      opt.value = v.voiceName;
      opt.textContent = `${v.voiceName} (${v.lang})`;
      voiceSelect.appendChild(opt);
    });

    chrome.storage.local.get({ voiceName: '', speechRate: 1.0 }, data => {
      voiceName = data.voiceName;
      speechRate = data.speechRate;
      if (voiceName) voiceSelect.value = voiceName;
      rateSlider.value = speechRate;
      rateLabel.textContent = speechRate.toFixed(1);
    });
  });

  voiceSelect.addEventListener('change', () => {
    voiceName = voiceSelect.value;
    chrome.storage.local.set({ voiceName });
  });

  rateSlider.addEventListener('input', () => {
    speechRate = parseFloat(rateSlider.value);
    rateLabel.textContent = speechRate.toFixed(1);
    chrome.storage.local.set({ speechRate });
  });
}

function setupDictionary() {
  const input = document.getElementById('lookup-input');
  const btn = document.getElementById('lookup-btn');
  const pronounceBtn = document.getElementById('lookup-pronounce');
  const defDiv = document.getElementById('definition');

  async function lookup() {
    const word = input.value.trim();
    if (!word) return;
    defDiv.textContent = 'Loading...';
    pronounceBtn.disabled = true;
    try {
      const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`);
      if (!res.ok) throw new Error('not found');
      const data = await res.json();
      const meaning = data[0]?.meanings?.[0]?.definitions?.[0]?.definition;
      defDiv.textContent = meaning || 'No definition found.';
      pronounceBtn.disabled = false;
      pronounceBtn.onclick = () =>
        chrome.tts.speak(word, {
          lang: 'en-US',
          voiceName: voiceName || undefined,
          rate: speechRate,
        });
    } catch (e) {
      defDiv.textContent = 'Definition not found.';
    }
  }

  btn.addEventListener('click', lookup);
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') lookup();
  });
}

function setupStudy() {
  const btn = document.getElementById('study-mode');
  btn.addEventListener('click', () => {
    chrome.tabs.create({
      url: chrome.runtime.getURL('study.html')
    });
  });
}

function formatSyncStatus(status) {
  if (!status.provider) {
    const configuredProviders = Object.entries(status.availableProviders)
      .filter(([, info]) => info.configured)
      .map(([key]) => ({ key, label: key === 'google' ? 'Google Drive' : 'OneDrive' }));
    if (configuredProviders.length === 0) {
      return 'Cloud sync unavailable. Configure OAuth client IDs in sync.js to enable.';
    }
    const providerNames = configuredProviders.map(p => p.label).join(' or ');
    return `Not connected. Connect to ${providerNames} to sync.`;
  }
  let text = `Connected to ${status.providerLabel}`;
  if (status.lastSyncAt) {
    const date = new Date(status.lastSyncAt);
    text += ` • Last sync ${date.toLocaleString()}`;
  }
  return text;
}

function setSyncButtonsDisabled(disabled) {
  ['connect-google', 'connect-onedrive', 'disconnect-sync', 'sync-now'].forEach(id => {
    const btn = document.getElementById(id);
    if (btn) btn.disabled = disabled;
  });
}

async function updateSyncStatus() {
  const statusContainer = document.getElementById('sync-status');
  if (!statusContainer) return;
  const status = await SyncManager.getStatus();
  statusContainer.textContent = formatSyncStatus(status);

  const googleBtn = document.getElementById('connect-google');
  const oneDriveBtn = document.getElementById('connect-onedrive');
  const disconnectBtn = document.getElementById('disconnect-sync');
  const syncNowBtn = document.getElementById('sync-now');

  if (googleBtn) {
    googleBtn.disabled = !status.availableProviders.google.configured || status.provider === 'google';
    googleBtn.title = status.availableProviders.google.configured ? '' : 'Set GOOGLE_CLIENT_ID in sync.js';
  }
  if (oneDriveBtn) {
    oneDriveBtn.disabled = !status.availableProviders.onedrive.configured || status.provider === 'onedrive';
    oneDriveBtn.title = status.availableProviders.onedrive.configured ? '' : 'Set ONEDRIVE_CLIENT_ID in sync.js';
  }
  if (disconnectBtn) {
    disconnectBtn.disabled = !status.provider;
  }
  if (syncNowBtn) {
    syncNowBtn.disabled = !status.provider || !status.availableProviders[status.provider]?.configured;
  }
}

async function connectProvider(provider) {
  try {
    setSyncButtonsDisabled(true);
    await SyncManager.connect(provider);
    await updateSyncStatus();
    const statusContainer = document.getElementById('sync-status');
    if (statusContainer) statusContainer.textContent = 'Syncing…';
    await SyncManager.syncNow();
  } catch (error) {
    alert(`Failed to connect: ${error?.message || 'Unknown error'}`);
  } finally {
    setSyncButtonsDisabled(false);
    await updateSyncStatus();
  }
}

async function disconnectProvider() {
  try {
    setSyncButtonsDisabled(true);
    await SyncManager.disconnect();
  } catch (error) {
    alert(`Failed to disconnect: ${error?.message || 'Unknown error'}`);
  } finally {
    setSyncButtonsDisabled(false);
    await updateSyncStatus();
  }
}

async function triggerSync() {
  try {
    setSyncButtonsDisabled(true);
    const statusContainer = document.getElementById('sync-status');
    if (statusContainer) statusContainer.textContent = 'Syncing…';
    await SyncManager.syncNow();
    await refreshVocabulary();
    await updateSyncStatus();
  } catch (error) {
    alert(`Sync failed: ${error?.message || 'Unknown error'}`);
  } finally {
    setSyncButtonsDisabled(false);
    await updateSyncStatus();
  }
}

function setupSyncControls() {
  const exportBtn = document.getElementById('export-vocab');
  const importBtn = document.getElementById('import-vocab');
  const importFile = document.getElementById('import-file');
  if (exportBtn) exportBtn.addEventListener('click', exportVocabulary);
  if (importBtn && importFile) {
    importBtn.addEventListener('click', () => importFile.click());
    importFile.addEventListener('change', () => {
      if (importFile.files && importFile.files[0]) {
        importVocabulary(importFile.files[0]);
        importFile.value = '';
      }
    });
  }

  const googleBtn = document.getElementById('connect-google');
  const oneDriveBtn = document.getElementById('connect-onedrive');
  const disconnectBtn = document.getElementById('disconnect-sync');
  const syncNowBtn = document.getElementById('sync-now');

  if (googleBtn) googleBtn.addEventListener('click', () => connectProvider('google'));
  if (oneDriveBtn) oneDriveBtn.addEventListener('click', () => connectProvider('onedrive'));
  if (disconnectBtn) disconnectBtn.addEventListener('click', disconnectProvider);
  if (syncNowBtn) syncNowBtn.addEventListener('click', triggerSync);
}

document.addEventListener('DOMContentLoaded', () => {
  initSettings();
  refreshVocabulary();
  setupTabs();
  setupDictionary();
  setupStudy();
  setupSyncControls();
  updateSyncStatus();
});

chrome.runtime.onMessage.addListener(msg => {
  if (msg.type === 'vocabulary-updated') {
    refreshVocabulary();
  }
});
