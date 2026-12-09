const elements = {
  account: document.querySelector('#account'),
  mobileAccount: document.querySelector('#mobile-account'),
  mobileScan: document.querySelector('#mobile-scan'),
  connect: document.querySelector('#connect'),
  connectHiDrive: document.querySelector('#connect-hidrive'),
  scanDocument: document.querySelector('#scan-document'),
  emptyConnect: document.querySelector('#empty-connect'),
  emptyHiDrive: document.querySelector('#empty-hidrive'),
  refreshFiles: document.querySelector('#refresh-files'),
  documentList: document.querySelector('#document-list'),
  emptyState: document.querySelector('#empty-state'),
  chatView: document.querySelector('#chat-view'),
  messages: document.querySelector('#messages'),
  form: document.querySelector('#chat-form'),
  question: document.querySelector('#question'),
  send: document.querySelector('#send'),
  dialog: document.querySelector('#sync-dialog'),
  dialogTitle: document.querySelector('#dialog-title'),
  driveFiles: document.querySelector('#drive-files'),
  fileSearch: document.querySelector('#file-search'),
  syncSelected: document.querySelector('#sync-selected'),
  indexStatus: document.querySelector('#index-status'),
  scanDialog: document.querySelector('#scan-dialog'),
  scanPages: document.querySelector('#scan-pages'),
  analyzeScan: document.querySelector('#analyze-scan'),
  scanResult: document.querySelector('#scan-result'),
  scanFolder: document.querySelector('#scan-folder'),
  scanFilename: document.querySelector('#scan-filename'),
  scanReason: document.querySelector('#scan-reason'),
  scanText: document.querySelector('#scan-text'),
  saveScan: document.querySelector('#save-scan'),
  toast: document.querySelector('#toast'),
};

let connected = false;
let hidriveConfigured = false;
let activeConnector = 'google';
let driveFiles = [];
let driveFolders = [];
let currentHiDrivePath = '';
let parentHiDrivePath = null;
let pendingScanId = null;
const selectedFileIds = new Map();
let toastTimer;

async function api(path, options) {
  const response = await fetch(path, {
    ...options,
    headers: options?.body ? { 'content-type': 'application/json', ...options.headers } : options?.headers,
  });
  if (response.status === 204) return null;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
  return body;
}

function notify(message, error = false) {
  clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.toggle('error', error);
  elements.toast.hidden = false;
  toastTimer = setTimeout(() => { elements.toast.hidden = true; }, 5000);
}

function setAccount(email) {
  elements.account.replaceChildren();
  elements.mobileAccount.textContent = email || 'Private session';
  elements.account.classList.add('visible');
  const avatar = document.createElement('span');
  avatar.className = 'account-avatar';
  avatar.textContent = (email || 'P')[0].toUpperCase();
  const label = document.createElement('span');
  label.className = 'account-email';
  label.textContent = email || 'Private session';
  const logout = document.createElement('button');
  logout.className = 'logout';
  logout.textContent = 'Sign out';
  logout.addEventListener('click', async () => {
    await api('/auth/logout', { method: 'POST' });
    window.location.reload();
  });
  elements.account.append(avatar, label, logout);
}

function renderDocuments(documents) {
  elements.documentList.replaceChildren();
  for (const document of documents) {
    const row = globalThis.document.createElement('div');
    row.className = 'document';
    const icon = globalThis.document.createElement('span');
    icon.className = 'document-icon';
    icon.textContent = '▤';
    const name = globalThis.document.createElement('span');
    name.className = 'document-name';
    name.textContent = document.name;
    name.title = `${document.name} · ${document.chunks} sections`;
    const remove = globalThis.document.createElement('button');
    remove.className = 'document-remove';
    remove.textContent = '×';
    remove.title = `Remove ${document.name}`;
    remove.addEventListener('click', async () => {
      try {
        await api(`/api/documents/${encodeURIComponent(document.id)}`, { method: 'DELETE' });
        await loadSession();
      } catch (error) {
        notify(error.message, true);
      }
    });
    row.append(icon, name, remove);
    elements.documentList.append(row);
  }
}

async function loadSession() {
  const session = await api('/api/session');
  connected = session.connected;
  hidriveConfigured = session.hidriveConfigured;
  setAccount(session.email);
  renderDocuments(session.documents);
  const indexedDocuments = session.index?.documentCount ?? 0;
  elements.emptyState.hidden = session.documents.length > 0 || indexedDocuments > 0;
  elements.chatView.hidden = session.documents.length === 0 && indexedDocuments === 0;
  renderIndexStatus(session.index);
  elements.question.disabled = !session.mistralConfigured;
  elements.send.disabled = !session.mistralConfigured;
  elements.question.placeholder = session.mistralConfigured
    ? 'Ask a question about your synced documents…'
    : 'Add MISTRAL_API_KEY to .env before chatting';
  elements.connect.textContent = connected ? 'Add Drive documents' : 'Connect Google Drive';
  elements.connect.hidden = !session.googleConfigured;
  elements.connectHiDrive.hidden = !hidriveConfigured;
  elements.scanDocument.hidden = !hidriveConfigured;
  elements.mobileScan.hidden = !hidriveConfigured;
  elements.emptyHiDrive.hidden = !hidriveConfigured;
  elements.emptyConnect.hidden = connected || !session.googleConfigured;
  elements.refreshFiles.hidden = !connected && !hidriveConfigured;
  if (connected && session.documents.length === 0) {
    elements.emptyConnect.textContent = 'Sync Drive documents';
    elements.emptyConnect.hidden = false;
  }
}

function renderIndexStatus(index) {
  if (!index) return;
  if (index.state === 'scanning') {
    elements.indexStatus.textContent = 'Scanning HiDrive…';
  } else if (index.state === 'indexing') {
    elements.indexStatus.textContent = `Indexing HiDrive ${index.completed}/${index.total}`;
  } else if (index.state === 'embedding') {
    elements.indexStatus.textContent = `Creating semantic index ${index.completed}/${index.total}`;
  } else if (index.state === 'error') {
    elements.indexStatus.textContent = 'HiDrive indexing paused';
  } else {
    elements.indexStatus.textContent = `${index.documentCount} HiDrive document${index.documentCount === 1 ? '' : 's'} indexed`;
  }
  if (index.documentCount > 0) {
    elements.emptyState.hidden = true;
    elements.chatView.hidden = false;
  }
}

function renderDriveFiles(query = '') {
  const normalized = query.trim().toLocaleLowerCase();
  elements.driveFiles.replaceChildren();
  if (activeConnector === 'hidrive') {
    const pathRow = globalThis.document.createElement('div');
    pathRow.className = 'browse-path';
    const pathLabel = globalThis.document.createElement('span');
    pathLabel.textContent = currentHiDrivePath;
    pathRow.append(pathLabel);
    if (parentHiDrivePath !== null) {
      const back = globalThis.document.createElement('button');
      back.className = 'secondary small';
      back.textContent = '← Up';
      back.addEventListener('click', () => loadPickerContents(parentHiDrivePath));
      pathRow.append(back);
    }
    elements.driveFiles.append(pathRow);
    for (const folder of driveFolders.filter((item) => item.name.toLocaleLowerCase().includes(normalized))) {
      const button = globalThis.document.createElement('button');
      button.className = 'file-option folder-option';
      button.type = 'button';
      button.innerHTML = '<strong aria-hidden="true">📁</strong>';
      const name = globalThis.document.createElement('span');
      name.textContent = folder.name;
      button.append(name);
      button.addEventListener('click', () => loadPickerContents(folder.sourcePath));
      elements.driveFiles.append(button);
    }
  }
  for (const file of driveFiles.filter((item) => item.name.toLocaleLowerCase().includes(normalized))) {
    const label = globalThis.document.createElement('label');
    label.className = 'file-option';
    const checkbox = globalThis.document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = file.id;
    checkbox.checked = selectedFileIds.has(file.id);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selectedFileIds.set(file.id, activeConnector);
      else selectedFileIds.delete(file.id);
    });
    const name = globalThis.document.createElement('span');
    name.textContent = file.name;
    name.title = file.name;
    label.append(checkbox, name);
    elements.driveFiles.append(label);
  }
  if (!driveFiles.some((item) => item.name.toLocaleLowerCase().includes(normalized))
    && !driveFolders.some((item) => item.name.toLocaleLowerCase().includes(normalized))) {
    const empty = globalThis.document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'No matching supported items found.';
    elements.driveFiles.append(empty);
  }
}

async function loadPickerContents(path = '') {
  elements.refreshFiles.disabled = true;
  elements.driveFiles.textContent = activeConnector === 'hidrive' ? 'Loading folder…' : 'Loading Drive…';
  try {
    const endpoint = activeConnector === 'google'
      ? '/api/files'
      : `/api/hidrive/files${path ? `?path=${encodeURIComponent(path)}` : ''}`;
    const result = await api(endpoint);
    driveFiles = result.files;
    driveFolders = result.folders ?? [];
    currentHiDrivePath = result.path ?? '';
    parentHiDrivePath = result.parentPath ?? null;
    renderDriveFiles(elements.fileSearch.value);
  } catch (error) {
    notify(error.message, true);
  } finally {
    elements.refreshFiles.disabled = false;
  }
}

async function openDrivePicker(connector = 'google') {
  if (connector === 'google' && !connected) {
    window.location.assign('/auth/google');
    return;
  }
  activeConnector = connector;
  selectedFileIds.clear();
  elements.dialogTitle.textContent = connector === 'google' ? 'Sync from Google Drive' : 'Sync from HiDrive';
  elements.fileSearch.value = '';
  if (!elements.dialog.open) elements.dialog.showModal();
  await loadPickerContents();
}

function appendMessage(role, text, sources = []) {
  const wrapper = globalThis.document.createElement('article');
  wrapper.className = `message ${role}`;
  const content = globalThis.document.createElement('div');
  content.className = 'message-content';
  content.textContent = text;
  wrapper.append(content);
  if (sources.length) {
    const sourceList = globalThis.document.createElement('div');
    sourceList.className = 'sources';
    sources.forEach((source, index) => {
      const link = globalThis.document.createElement(source.webViewLink ? 'a' : 'span');
      link.className = 'source';
      if (source.webViewLink) {
        link.href = source.webViewLink;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
      link.textContent = `[${index + 1}] ${source.fileName}`;
      link.title = source.excerpt;
      sourceList.append(link);
    });
    wrapper.append(sourceList);
  }
  elements.messages.append(wrapper);
  elements.messages.scrollTop = elements.messages.scrollHeight;
  return wrapper;
}

elements.connect.addEventListener('click', () => openDrivePicker('google'));
elements.connectHiDrive.addEventListener('click', () => openDrivePicker('hidrive'));
function openScanDialog() {
  elements.scanResult.hidden = true;
  elements.scanPages.value = '';
  pendingScanId = null;
  elements.scanDialog.showModal();
}
elements.scanDocument.addEventListener('click', openScanDialog);
elements.mobileScan.addEventListener('click', openScanDialog);
elements.analyzeScan.addEventListener('click', async () => {
  if (!elements.scanPages.files.length) return notify('Choose or take at least one page.', true);
  const form = new FormData();
  for (const file of elements.scanPages.files) form.append('pages', file);
  elements.analyzeScan.disabled = true;
  elements.analyzeScan.textContent = 'Reading document…';
  try {
    const response = await fetch('/api/scan/analyze', { method: 'POST', body: form });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `Scan failed (${response.status})`);
    pendingScanId = result.id;
    elements.scanFolder.replaceChildren(...result.folders.map((folder) => {
      const option = document.createElement('option');
      option.value = folder;
      option.textContent = folder;
      return option;
    }));
    elements.scanFolder.value = result.suggestion.folder;
    elements.scanFilename.value = result.suggestion.fileName;
    elements.scanReason.textContent = result.suggestion.reason;
    elements.scanText.textContent = result.text || 'No text preview available.';
    elements.scanResult.hidden = false;
  } catch (error) {
    notify(error.message, true);
  } finally {
    elements.analyzeScan.disabled = false;
    elements.analyzeScan.textContent = 'Recognize and classify';
  }
});
elements.saveScan.addEventListener('click', async () => {
  if (!pendingScanId) return;
  elements.saveScan.disabled = true;
  elements.saveScan.textContent = 'Saving…';
  try {
    const result = await api('/api/scan/save', {
      method: 'POST',
      body: JSON.stringify({ id: pendingScanId, folder: elements.scanFolder.value, fileName: elements.scanFilename.value.trim() }),
    });
    elements.scanDialog.close();
    pendingScanId = null;
    notify(`Saved to HiDrive: ${result.path}`);
  } catch (error) {
    notify(error.message, true);
  } finally {
    elements.saveScan.disabled = false;
    elements.saveScan.textContent = 'Save to HiDrive';
  }
});
elements.emptyConnect.addEventListener('click', () => openDrivePicker('google'));
elements.emptyHiDrive.addEventListener('click', () => openDrivePicker('hidrive'));
elements.refreshFiles.addEventListener('click', () => {
  if (elements.dialog.open) loadPickerContents(activeConnector === 'hidrive' ? currentHiDrivePath : '');
  else openDrivePicker(activeConnector);
});
elements.fileSearch.addEventListener('input', (event) => renderDriveFiles(event.target.value));
elements.syncSelected.addEventListener('click', async () => {
  const selected = [...selectedFileIds.entries()]
    .filter(([, connector]) => connector === activeConnector)
    .map(([id]) => id);
  if (!selected.length) return notify('Select at least one file.', true);
  if (selected.length > 20) return notify('Select no more than 20 files.', true);
  elements.syncSelected.disabled = true;
  elements.syncSelected.textContent = 'Syncing…';
  try {
    const result = await api(activeConnector === 'google' ? '/api/documents/sync' : '/api/hidrive/documents/sync', {
      method: 'POST',
      body: JSON.stringify({ fileIds: selected }),
    });
    elements.dialog.close();
    await loadSession();
    if (result.errors.length) notify(`Synced ${result.indexed}; ${result.errors.join(' ')}`, true);
    else notify(`Synced ${result.indexed} document${result.indexed === 1 ? '' : 's'}.`);
  } catch (error) {
    notify(error.message, true);
  } finally {
    elements.syncSelected.disabled = false;
    elements.syncSelected.textContent = 'Sync selected';
  }
});

elements.form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const question = elements.question.value.trim();
  if (!question) return;
  appendMessage('user', question);
  elements.question.value = '';
  elements.question.style.height = 'auto';
  elements.send.disabled = true;
  const thinking = appendMessage('assistant', 'Searching your documents…');
  thinking.classList.add('thinking');
  try {
    const result = await api('/api/chat', {
      method: 'POST',
      body: JSON.stringify({ question }),
    });
    thinking.remove();
    appendMessage('assistant', result.answer, result.sources);
  } catch (error) {
    thinking.remove();
    appendMessage('assistant', `I couldn't answer that: ${error.message}`);
  } finally {
    elements.send.disabled = false;
    elements.question.focus();
  }
});

elements.question.addEventListener('input', () => {
  elements.question.style.height = 'auto';
  elements.question.style.height = `${Math.min(elements.question.scrollHeight, 150)}px`;
});

elements.question.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    elements.form.requestSubmit();
  }
});

loadSession().catch((error) => notify(error.message, true));
setInterval(async () => {
  if (!connected && !hidriveConfigured) return;
  try {
    const index = await api('/api/hidrive/index');
    renderIndexStatus(index);
  } catch {
    // The next interval retries without interrupting chat.
  }
}, 5_000).unref?.();
