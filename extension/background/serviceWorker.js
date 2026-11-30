importScripts(...['content/config.js', 'content/logConfig.js', 'storage/audioStore.js', 'storage/logStore.js',
  'background/authStore.js', 'background/authenticatedFetch.js', 'background/authService.js', 'background/apiBridge.js'].map(path => chrome.runtime.getURL(path)));

const store = EdenAuthStore.create(chrome.storage.local);
const auth = EdenAuthService.create({ store, apiBaseUrl: EdenVoice.CONFIG.API_BASE_URL,
  broadcast: snapshot => { void chrome.runtime.sendMessage({ type: 'eden-voice:auth-state', snapshot }).catch(() => {}); void chrome.tabs.query({}).then(tabs => Promise.allSettled(tabs.map(tab =>
    chrome.tabs.sendMessage(tab.id, { type: 'eden-voice:auth-state', snapshot })))).catch(() => {}); },
});
const bridge = EdenVoiceApiBridge.createHandler({
  apiBaseUrl: EdenVoice.CONFIG.API_BASE_URL, extensionId: chrome.runtime.id,
  fetchImpl: auth.authenticatedFetch,
  getRecording: async id => {
    const user = await auth.getCurrentUser();
    const row = await EdenVoice.AudioStore.getRecording(id);
    return user && row?.ownerUserId === user.id ? row : null;
  },
});
const allowedSender = sender => sender?.id === chrome.runtime.id && (
  sender.url?.startsWith(chrome.runtime.getURL('storage/')) || (() => {
    try { return new URL(sender.url).origin === 'https://pacs.evacenter.com'; } catch { return false; }
  })());
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!['eden-voice:auth', 'eden-voice:logs', 'eden-voice:api-request', 'eden-voice:api-cancel'].includes(message?.type)) return false;
  if (!allowedSender(sender)) { sendResponse({ state: 'error', code: 'AUTH_FORBIDDEN' }); return false; }
  void (async () => {
    if (message.type === 'eden-voice:auth') {
      if (message.action === 'login') return auth.login(message.login, message.password);
      if (message.action === 'logout') return auth.logout();
      if (message.action === 'validate') return auth.validateSession();
      if (message.action === 'current') return { user: await auth.getCurrentUser() };
      return { state: 'error', code: 'AUTH_FORBIDDEN' };
    }
    if (message.type === 'eden-voice:logs') {
      const user = await auth.getCurrentUser();
      if (!user) return [];
      if (message.action === 'getLogs') return (await EdenVoice.LogStore.getLogs()).filter(row => row.ownerUserId === user.id);
      if (message.action === 'saveLog') return EdenVoice.LogStore.saveLog({ ...message.log, ownerUserId: user.id });
      if (message.action === 'clearLogs') {
        // Preserve records belonging to other accounts.
        const others = (await EdenVoice.LogStore.getLogs()).filter(row => row.ownerUserId !== user.id);
        await chrome.storage.local.set({ edenVoiceTranscriptionLogs: others }); return true;
      }
      return [];
    }
    if (message.type === 'eden-voice:api-request' && !await auth.getCurrentUser()) return { ok: false, status: 401, data: { success: false, error: { code: 'AUTH_REQUIRED' } } };
    return bridge.handle(message, sender);
  })().then(sendResponse, () => sendResponse({ state: 'error', ok: false, status: 0, code: 'NETWORK_ERROR' }));
  return true;
});

// One-use capability binds the private binary channel to the isolated content script.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!['eden-audio:issue', 'eden-audio:verify'].includes(message?.type) || sender.id !== chrome.runtime.id) return false;
  void (async () => {
    if (message.type === 'eden-audio:issue') {
      if (!sender.tab || new URL(sender.url).origin !== 'https://pacs.evacenter.com') return { error: 'Origem inválida' };
      const token = crypto.randomUUID();
      await chrome.storage.session.set({ [`audio-channel:${token}`]: { tabId: sender.tab.id, expires: Date.now() + 15000 } });
      return { token };
    }
    if (sender.url !== chrome.runtime.getURL('storage/broker.html')) return { error: 'Origem inválida' };
    const key = `audio-channel:${message.token}`;
    const entry = (await chrome.storage.session.get(key))[key];
    await chrome.storage.session.remove(key);
    return { valid: !!entry && entry.tabId === sender.tab?.id && entry.expires > Date.now() };
  })().then(sendResponse, () => sendResponse({ error: 'Canal local indisponível' }));
  return true;
});
