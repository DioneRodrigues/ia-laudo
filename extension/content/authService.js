(() => {
  const EV = globalThis.EdenVoice;
  let snapshot = { state: 'initializing', user: null }, startup;
  const messages = {
    AUTH_INVALID_CREDENTIALS: 'Login ou senha inválidos.',
    AUTH_USER_DISABLED: 'Este usuário está inativo. Entre em contato com o administrador.',
    AUTH_SESSION_EXPIRED: 'Sua sessão expirou.',
    AUTH_SESSION_REVOKED: 'Sua sessão foi encerrada.',
    AUTH_REQUIRED: 'Entre novamente para continuar.',
    AUTH_RATE_LIMITED: 'Muitas tentativas. Aguarde um minuto e tente novamente.',
    NETWORK_ERROR: 'Não foi possível conectar ao serviço Eden Voice.',
    SERVICE_UNAVAILABLE: 'O serviço Eden Voice está indisponível. Tente novamente.',
    CONTEXT_INVALIDATED: 'A extensão foi atualizada. Recarregue a página; seu áudio salvo foi preservado.',
  };
  const apply = value => {
    snapshot = { state: value.state, user: value.user || null, code: value.code };
    window.dispatchEvent(new CustomEvent('eden-auth-changed', { detail: snapshot }));
    return snapshot;
  };
  const call = async (action, input = {}) => {
    try { return apply(await chrome.runtime.sendMessage({ type: 'eden-voice:auth', action, ...input })); }
    catch (error) { return apply({ state: 'error', user: null, code: /context invalidated/i.test(error.message) ? 'CONTEXT_INVALIDATED' : 'NETWORK_ERROR' }); }
  };
  chrome.runtime.onMessage.addListener(message => {
    if (message?.type === 'eden-voice:auth-state') apply(message.snapshot);
  });
  EV.Auth = {
    initialize: () => startup ||= call('validate'),
    validateSession: () => call('validate'),
    login: (login, password) => call('login', { login, password }),
    logout: () => call('logout'),
    getCurrentUser: () => snapshot.user,
    getState: () => snapshot,
    canUseDictation: (user = snapshot.user) => !!user && ['DOCTOR', 'ADMIN'].includes(user.role),
    canAccess: () => ['authenticated', 'offline'].includes(snapshot.state) && EV.Auth.canUseDictation(),
    message: code => messages[code] || 'Entre na sua conta para continuar.',
    require: code => apply({ state: 'unauthenticated', user: null, code }),
  };
  window.addEventListener('offline', () => { if (snapshot.user) apply({ ...snapshot, state: 'offline', code: 'NETWORK_ERROR' }); });
  window.addEventListener('online', () => { void EV.Auth.validateSession().then(state => {
    if (state.state === 'authenticated') void EV.RecordingProcessor?.processPendingRecordings();
  }); });
})();
