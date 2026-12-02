(() => {
  const EV = globalThis.EdenVoice ||= {};
  let owner = null, generation = 0, cached = null;
  const current = () => EV.Auth?.getCurrentUser()?.id || null;
  function clear() { generation++; owner = current(); cached = null; }
  async function load() {
    const id = current();
    if (!id || !EV.Auth.canAccess()) throw new Error('Entre novamente para carregar seus comandos.');
    if (owner !== id) clear();
    const version = generation;
    const response = await EV.ApiClient.request({ path: '/medical-commands' });
    if (version !== generation || current() !== id || !EV.Auth.canAccess()) throw new Error('A sessão mudou. Carregue os comandos novamente.');
    if (!response.ok || !Array.isArray(response.data?.data?.commands)) {
      cached = null;
      throw new Error(response.data?.error?.message || response.error || 'Não foi possível carregar os comandos.');
    }
    const data = response.data.data;
    if (data.doctorUserId !== id || !['legacy', 'database'].includes(data.source)
      || data.source === 'database' && data.commands.some(c => c.doctorUserId !== id)) {
      cached = null; throw new Error('Catálogo incompatível com a sessão.');
    }
    cached = data;
    return data.commands;
  }
  async function request(path, method = 'GET', json) {
    const id = current(), version = generation;
    if (!id) throw new Error('Autenticação necessária.');
    const response = await EV.ApiClient.request({ path, method, json });
    if (id !== current() || version !== generation) throw new Error('A sessão mudou.');
    if (!response.ok) throw new Error(response.data?.error?.message || response.error || 'Não foi possível salvar.');
    return response.data.data;
  }
  window.addEventListener('eden-auth-changed', () => {
    if (current() !== owner || !EV.Auth.canAccess()) clear();
    if (EV.Auth.getState().state === 'authenticated' && !cached) void load().catch(() => {});
  });
  EV.PersonalCommands = { load, clear,
    snapshot: () => owner === current() && EV.Auth.canAccess() ? cached : null,
    list: async () => (await request('/me/medical-commands?includeInactive=true')).commands,
    async save(command, body) {
      await request(command?.id ? `/me/medical-commands/${command.id}` : '/me/medical-commands', command?.id ? 'PATCH' : 'POST', body);
      clear(); await load();
    },
  };
})();
