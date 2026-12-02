(() => {
  const get = id => document.getElementById(id);
  let token = null, version = 0;
  const error = e => { get('command-error').textContent = e.message; };
  const clear = () => { token = null; globalThis.EdenAdminAudio?.disconnect(); version++; get('command-workspace').hidden = true; get('command-login').hidden = false; get('command-catalog').replaceChildren(); get('ai-settings').replaceChildren(); get('command-doctor').replaceChildren(); };
  async function request(path, method = 'GET', body) {
    const response = await fetch(path, { method, cache: 'no-store', credentials: 'omit', headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const data = await response.json();
    if (!response.ok) { if (response.status === 401) clear(); throw new Error(data.error?.message || 'Não foi possível concluir a operação.'); }
    return data.data;
  }
  async function show() {
    const id = get('command-doctor').value, revision = ++version;
    get('command-catalog').replaceChildren(); get('ai-settings').replaceChildren();
    if (!id) { await EdenAdminAi.render(get('ai-settings'), { doctorId: null, request, isCurrent: () => revision === version && !!token }); return; }
    const { commands } = await request(`/admin/users/${id}/medical-commands`);
    if (revision !== version || !token) return;
    EdenVoice.MedicalCommandCatalog.render(get('command-catalog'), { commands,
      onSave: async (command, body) => {
        if (revision !== version || !token) throw new Error('Seleção ou sessão alterada.');
        await request(command.id ? `/admin/medical-commands/${command.id}` : `/admin/users/${id}/medical-commands`, command.id ? 'PATCH' : 'POST', body);
        if (revision === version) await show();
      },
      onAudit: async command => (await request(`/admin/medical-commands/${command.id}/audit`)).events,
    });
    get('command-catalog').querySelector('h2').textContent = 'Comandos médicos';
    await EdenAdminAi.render(get('ai-settings'), { doctorId: id, request, isCurrent: () => revision === version && !!token });
  }
  get('command-login').onsubmit = async event => {
    event.preventDefault(); get('command-error').textContent = '';
    const form = event.currentTarget, button = form.querySelector('button'); button.disabled = true;
    try {
      const data = await request('/auth/login', 'POST', { login: form.elements.login.value, password: form.elements.password.value });
      token = data.token; form.elements.password.value = '';
      if (data.user.role !== 'ADMIN') { await request('/auth/logout', 'POST'); clear(); throw new Error('Acesso exclusivo para ADMIN.'); }
      EdenAdminAudio.connect({ json: path => request(path), blob: async path => {
        const current = token;
        const response = await fetch(path, { headers: { Authorization: `Bearer ${current}` }, cache: 'no-store', credentials: 'omit' });
        if (current !== token) throw new Error('A sessão mudou.');
        if (!response.ok) { const data = await response.json().catch(() => ({})); if (response.status === 401) clear(); throw new Error(data.error?.message || 'Áudio indisponível.'); }
        const blob = await response.blob(); if (current !== token) throw new Error('A sessão mudou.'); return blob;
      } });
      const users = [];
      for (let page = 1; ; page++) { const data = await request(`/admin/users?page=${page}&limit=100`); users.push(...data.users); if (data.users.length < 100) break; }
      for (const user of users.filter(u => u.role === 'DOCTOR')) {
        const option = document.createElement('option'); option.value = user.id; option.textContent = `${user.name} (${user.login})${user.active ? '' : ' · Inativo'}`; get('command-doctor').append(option);
      }
      form.hidden = true; get('command-workspace').hidden = false; await show();
    } catch (e) { error(e); } finally { button.disabled = false; }
  };
  get('audio-library-refresh').onclick = () => EdenAdminAudio.library(get('audio-library')).catch(error);
  get('command-doctor').onchange = () => void show().catch(error);
  get('command-logout').onclick = async () => { const pending = request('/auth/logout', 'POST'); clear(); try { await pending; } catch (e) { error(e); } };
})();
