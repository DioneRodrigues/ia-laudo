(() => {
  const root = document.getElementById('root');
  let token = sessionStorage.getItem('eden.web.session'), user, revision = 0, toastTimer;
  const el = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const date = value => value ? new Date(value).toLocaleString('pt-BR') : '—';
  const mb = bytes => `${((bytes || 0) / 1048576).toFixed(2)} MB`;
  const toast = message => {
    const node = document.getElementById('toast');
    node.textContent = message;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { node.textContent = ''; }, 4500);
  };
  function clearSession() {
    token = null;
    user = null;
    revision++;
    sessionStorage.removeItem('eden.web.session');
    EdenAdminAudio.disconnect();
  }
  async function fetchData(path, method = 'GET', body, blob = false) {
    const current = token;
    const response = await fetch(path, {
      method, cache: 'no-store', credentials: 'omit',
      headers: { ...(current ? { Authorization: `Bearer ${current}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (current !== token) throw Error('A sessão mudou.');
    if (blob && response.ok) return response.blob();
    const result = await response.json().catch(() => ({}));
    if (response.status === 401 && current) {
      clearSession();
      login('Sua sessão expirou. Entre novamente.');
    }
    if (!response.ok || !result.success) throw Error(result.error?.message || result.error || `Operação indisponível (${response.status}).`);
    return result.data;
  }
  const action = (label, fn, style = 'quiet-button') => {
    const button = el('button', label, style);
    button.type = 'button';
    button.onclick = async () => {
      button.disabled = true;
      try { await fn(); } catch (error) { toast(error.message); }
      finally { button.disabled = false; }
    };
    return button;
  };
  const link = (label, path) => {
    const node = el('a', label);
    node.href = path;
    if (location.pathname === path) node.setAttribute('aria-current', 'page');
    return node;
  };
  function field(form, label, name, options = {}) {
    const wrapper = el('label', label, options.type === 'checkbox' ? 'check-field' : 'form-field');
    const input = el(options.choices ? 'select' : 'input');
    if (options.choices) for (const value of options.choices) input.append(el('option', value));
    else input.type = options.type || 'text';
    input.name = name;
    input.required = !!options.required;
    input.value = options.value ?? '';
    input.checked = !!options.checked;
    if (options.autocomplete) input.autocomplete = options.autocomplete;
    wrapper.append(input);
    form.append(wrapper);
    return input;
  }
  function submit(form, label, fn) {
    const button = el('button', label, 'primary-button');
    const error = el('p', '', 'error-message');
    error.setAttribute('role', 'alert');
    form.append(button, error);
    form.onsubmit = async event => {
      event.preventDefault();
      button.disabled = true;
      button.textContent = 'Aguarde…';
      error.textContent = '';
      try { await fn(); } catch (failure) { error.textContent = failure.message; }
      finally { button.disabled = false; button.textContent = label; }
    };
  }
  async function identify() {
    user = (await fetchData('/auth/me')).user;
    EdenAdminAudio.connect({ json: fetchData, blob: path => fetchData(path, 'GET', undefined, true) });
    render();
  }
  function login(message = '') {
    const card = el('main', null, 'login-card');
    card.append(brand(), el('h1', 'Entrar'), el('p', message || 'Use sua conta Eden Voice.'));
    const form = el('form');
    const id = field(form, 'Login', 'login', { required: true, autocomplete: 'username' });
    const password = field(form, 'Senha', 'password', { required: true, type: 'password', autocomplete: 'current-password' });
    submit(form, 'Entrar', async () => {
      const result = await fetchData('/auth/login', 'POST', { login: id.value, password: password.value });
      password.value = '';
      token = result.token;
      sessionStorage.setItem('eden.web.session', token);
      await identify();
    });
    card.append(form);
    root.replaceChildren(card);
  }
  function brand() {
    const node = el('div', null, 'brand');
    const logo = el('img');
    logo.src = '/admin/clinic-logo.png';
    logo.alt = 'Clínica da Mama';
    node.append(logo, el('strong', 'Eden Voice'));
    return node;
  }
  function table(parent, columns, rows, empty = 'Nenhum registro encontrado.') {
    if (!rows.length) { parent.append(el('p', empty, 'empty-state')); return; }
    const wrapper = el('div', null, 'table-scroll'), table = el('table'), head = el('thead'), body = el('tbody');
    const labels = el('tr');
    for (const column of columns) labels.append(el('th', column));
    head.append(labels);
    for (const row of rows) {
      const tr = el('tr');
      for (const value of row) {
        const cell = el('td');
        cell.append(value instanceof Node ? value : String(value ?? '—'));
        tr.append(cell);
      }
      body.append(tr);
    }
    table.append(head, body);
    wrapper.append(table);
    parent.append(wrapper);
  }
  function actions(...buttons) {
    const row = el('div', null, 'action-row');
    row.append(...buttons);
    return row;
  }
  async function allUsers() {
    const users = [];
    for (let page = 1; ; page++) {
      const result = await fetchData(`/admin/users?page=${page}&limit=100`);
      users.push(...result.users);
      if (result.users.length < 100) return users;
    }
  }
  function dialog(title, build) {
    const modal = el('dialog');
    const form = el('form', null, 'platform-form');
    const heading = el('h2', title);
    heading.id = 'dialog-title';
    modal.setAttribute('aria-labelledby', heading.id);
    const toolbar = actions(heading, action('Fechar', () => modal.close()));
    toolbar.classList.add('dialog-header');
    modal.append(toolbar, form);
    modal.onclose = () => modal.remove();
    build(form, () => modal.close());
    root.append(modal);
    modal.showModal();
  }
  async function usersPage(page) {
    const rows = await allUsers();
    const base = '/admin/users';
    function edit(row) {
      dialog(row ? 'Editar usuário' : 'Novo usuário', (form, close) => {
        const name = field(form, 'Nome', 'name', { value: row?.name, required: true });
        const login = row ? null : field(form, 'Login', 'login', { required: true });
        const role = field(form, 'Perfil', 'role', { choices: ['DOCTOR', 'ADMIN'], value: row?.role || 'DOCTOR' });
        const password = row ? null : field(form, 'Senha inicial', 'password', { type: 'password', required: true, autocomplete: 'new-password' });
        if (password) password.minLength = 6;
        const active = field(form, 'Ativo', 'active', { type: 'checkbox', checked: row?.active ?? true });
        submit(form, row ? 'Salvar usuário' : 'Criar usuário', async () => {
          if (row?.active && !active.checked && !confirm('Inativar este usuário e revogar suas sessões?')) return;
          await fetchData(row ? `${base}/${row.id}` : base, row ? 'PATCH' : 'POST',
            { name: name.value, role: role.value, active: active.checked, ...(row ? {} : { login: login.value, password: password.value }) });
          close();
          toast(row ? 'Usuário atualizado.' : 'Usuário criado.');
          if (row?.id === user.id) await identify();
          else render();
        });
      });
    }
    function reset(row) {
      dialog('Redefinir senha', (form, close) => {
        const password = field(form, 'Nova senha', 'password', { type: 'password', required: true, autocomplete: 'new-password' });
        password.minLength = 6;
        submit(form, 'Redefinir senha', async () => {
          if (!confirm(`Redefinir a senha de ${row.name} e encerrar suas sessões?`)) return;
          await fetchData(`${base}/${row.id}/reset-password`, 'POST', { password: password.value });
          close();
          toast('Senha redefinida.');
        });
      });
    }
    page.append(action('+ Novo usuário', () => edit(), 'primary-button'));
    table(page, ['Nome', 'Login', 'Perfil', 'Status', 'Último acesso', 'Ações'], rows.map(row => [
      row.name, row.login, row.role, row.active ? 'Ativo' : 'Inativo', date(row.lastLoginAt),
      actions(action('Editar', () => edit(row)), action('Redefinir senha', () => reset(row)), action('Revogar sessões', async () => {
        if (!confirm(`Revogar as sessões de ${row.name}?`)) return;
        await fetchData(`${base}/${row.id}/revoke-sessions`, 'POST');
        toast('Sessões revogadas.');
        if (row.id === user.id) { clearSession(); login(); }
      })),
    ]));
  }
  async function commandsPage(page, doctorId) {
    const base = doctorId ? `/admin/users/${doctorId}/medical-commands` : '/me/medical-commands';
    const { commands } = await fetchData(doctorId ? base : base + '?includeInactive=true');
    EdenVoice.MedicalCommandCatalog.render(page, {
      commands, expanded: true,
      onDelete: user.role === 'ADMIN' && doctorId ? async command => {
        await fetchData(`/admin/medical-commands/${command.id}`, 'DELETE');
        toast('Comando excluído.');
      } : undefined,
      onSave: async (command, body) => {
        await fetchData(command.id ? `${doctorId ? '/admin/medical-commands' : base}/${command.id}` : base,
          command.id ? 'PATCH' : 'POST', body);
        toast('Frase salva.');
        await commandsPage(page, doctorId);
      },
    });
  }
  async function doctorsPage(page, id, tab) {
    if (!id) {
      const doctors = (await allUsers()).filter(row => row.role === 'DOCTOR');
      table(page, ['Nome', 'Login', 'Status', 'Frases', 'Vocabulário', 'Último acesso'], doctors.map(row => [
        link(row.name, '/app/doctors/' + row.id), row.login, row.active ? 'Ativo' : 'Inativo', row._count.medicalCommands, row._count.vocabularyTerms, date(row.lastLoginAt),
      ]), 'Nenhum médico cadastrado. Crie um usuário com perfil DOCTOR.');
      page.append(link('Gerenciar usuários', '/app/users'));
      return;
    }
    const { user: doctor } = await fetchData('/admin/users/' + id);
    if (doctor.role !== 'DOCTOR') throw Error('Usuário sem perfil médico.');
    page.append(el('h2', doctor.name));
    const tabs = [['Visão geral', ''], ['Frases', '/commands'], ['Perfil IA', '/ai-profile'], ['Vocabulário', '/vocabulary'], ['Histórico', '/history'], ['Transcrições', '/transcriptions']];
    const navigation = actions(...tabs.map(([name, path]) => link(name, '/app/doctors/' + id + path)));
    navigation.classList.add('doctor-tabs');
    page.append(navigation);
    const panel = el('section');
    page.append(panel);
    if (tab === 'commands') await commandsPage(panel, id);
    else if (tab === 'ai-profile' || tab === 'vocabulary') await aiPage(panel, id, tab);
    else if (tab === 'history' || tab === 'transcriptions') await logsPage(panel, id);
    else {
      const [commands, vocabulary] = await Promise.all([
        fetchData(`/admin/users/${id}/medical-commands`), fetchData(`/admin/users/${id}/vocabulary`),
      ]);
      panel.append(el('p', `${doctor.login} · ${doctor.active ? 'Ativo' : 'Inativo'}`),
        el('p', `${commands.commands.length} frases · ${vocabulary.terms.length} termos`));
    }
  }
  const aiPage = (page, doctorId, tab) => {
    const current = revision;
    return EdenAdminAi.render(page, {
      doctorId, view: tab === 'vocabulary' ? 'Vocabulário personalizado' : 'Perfil de IA',
      isCurrent: () => current === revision && !!user,
      request: async (path, method, body) => {
        if (current !== revision) throw Error('A página mudou.');
        const data = await fetchData(path, method, body);
        if (method && method !== 'GET') toast('Alteração salva.');
        return data;
      },
    });
  };
  function filters(parent, definitions, draw) {
    const form = el('form', null, 'filters');
    for (const [name, label, type] of definitions) field(form, label, name, { type });
    const run = () => draw(Object.fromEntries(new FormData(form)));
    form.onsubmit = event => { event.preventDefault(); run(); };
    form.append(el('button', 'Filtrar', 'quiet-button'));
    parent.append(form);
    run();
  }
  const matches = (value, query) => String(value ?? '').toLocaleLowerCase('pt-BR').includes(query.toLocaleLowerCase('pt-BR'));
  const day = (timestamp, value) => !value || new Date(timestamp).toLocaleDateString('sv-SE') === value;
  async function logsPage(page, doctorId) {
    const admin = user.role === 'ADMIN';
    const { logs } = await fetchData(admin ? '/admin/transcription-logs' : '/me/transcription-logs');
    const list = el('div'), detail = el('section', null, 'detail-panel');
    detail.hidden = true;
    filters(page, [['date','Data','date'], ['doctor','Médico'], ['patient','Paciente'], ['exam','Exame'], ['status','Status']], filter => {
      list.replaceChildren();
      detail.hidden = true;
      detail.replaceChildren();
      EdenAdminAudio.release();
      const rows = logs.filter(row => (!doctorId || row.doctorUserId === doctorId) && day(row.timestamp, filter.date)
        && matches(row.doctorName, filter.doctor) && matches(row.patient?.name, filter.patient)
        && matches(row.exam?.name, filter.exam) && matches(row.status, filter.status));
      table(list, ['Data/hora','Médico','Paciente','Exame','Status','Duração','Ações'], rows.map(row => [
        date(row.timestamp), row.doctorName, row.patient?.name, row.exam?.name, row.status,
        row.audio?.durationSeconds != null ? row.audio.durationSeconds + ' s' : null,
        action('Detalhes', () => {
          detail.hidden = false;
          EdenTranscriptionDetails(detail, admin ? row : { ...row, serverAudio: undefined });
          detail.scrollIntoView({ block: 'nearest' });
        }),
      ]));
    });
    page.append(list, detail);
  }
  async function recordingsPage(page) {
    const recordings = [];
    for (let index = 1; ; index++) {
      const result = await fetchData('/admin/recordings?page=' + index);
      recordings.push(...result.recordings);
      if (result.recordings.length < 50) break;
    }
    const { logs } = await fetchData('/admin/transcription-logs');
    const byId = new Map(logs.map(row => [row.recordingId, row]));
    const list = el('div'), player = el('section', null, 'detail-panel');
    player.hidden = true;
    filters(page, [['date','Data','date'], ['doctor','Médico'], ['status','Status'], ['retention','Retenção até','date']], filter => {
      list.replaceChildren();
      EdenAdminAudio.release();
      player.hidden = true;
      const rows = recordings.filter(row => day(row.createdAt, filter.date) && matches(row.doctor?.name, filter.doctor)
        && matches(row.status, filter.status) && (!filter.retention || row.retentionUntil && day(row.retentionUntil, filter.retention)));
      table(list, ['Data','Médico','Paciente','Exame','Duração','Tamanho','Status','Retenção','Ações'], rows.map(row => [
        date(row.createdAt), row.doctor?.name, byId.get(row.recordingId)?.patient?.name, row.exam?.name,
        row.durationMs == null ? null : (row.durationMs / 1000).toFixed(1) + ' s', mb(row.sizeBytes), row.status, date(row.retentionUntil),
        action('Abrir gravação', () => {
          EdenAdminAudio.release();
          player.hidden = false;
          EdenAdminAudio.mount(player, row);
          player.scrollIntoView({ block: 'nearest' });
        }),
      ]));
    });
    page.append(list, player);
  }
  function auditPage(page) {
    const list = el('div');
    let requestId = 0;
    async function load(filter, number) {
      const current = ++requestId;
      list.replaceChildren(el('p', 'Carregando…'));
      try {
        const { events, more } = await fetchData('/admin/audit?' + new URLSearchParams({ ...filter, page: number }));
        if (current !== requestId) return;
        list.replaceChildren();
        table(list, ['Data/hora','Usuário','Ação','Entidade','Detalhes'], events.map(row => [
          date(row.createdAt), row.actor?.login || 'Sistema', row.action, [row.entityType, row.entityId].filter(Boolean).join(' · '),
          el('pre', JSON.stringify(row.metadata, null, 2)),
        ]));
        list.append(actions(...[
          number > 1 && action('Anterior', () => load(filter, number - 1)),
          more && action('Próxima', () => load(filter, number + 1)),
        ].filter(Boolean)));
      } catch (error) { if (current === requestId) list.replaceChildren(el('p', error.message, 'error-message')); }
    }
    filters(page, [['date','Data (UTC)','date'], ['user','Login'], ['action','Ação'], ['entity','Entidade']], filter => void load(filter, 1));
    page.append(list);
  }
  const adminMenu = [
    ['Dashboard',''], ['BI operacional','/bi'], ['Usuários','/users'], ['Médicos','/doctors'], ['Medical Commands','/commands'],
    ['Prompts de IA','/prompts'], ['Transcrições','/transcriptions'], ['Gravações','/recordings'],
    ['Auditoria','/audit'], ['Configurações','/settings'],
  ];
  const doctorMenu = [['Meu painel',''], ['Minhas frases','/my/commands'], ['Histórico','/history'], ['Meu perfil','/profile']];
  async function renderPage(page, path, admin) {
    if (path === '' && admin) {
      const stats = await fetchData('/admin/dashboard'), cards = el('div', null, 'metric-grid');
      for (const [label, value] of [
        ['Usuários ativos', stats.users], ['Médicos ativos', stats.doctors], ['Transcrições recentes de hoje', stats.transcriptions],
        ['Erros recentes de hoje', stats.errors], ['Gravações armazenadas', stats.recordings], ['Uso de storage', mb(stats.bytes)],
      ]) {
        const card = el('article');
        card.append(el('span', label), el('strong', value));
        cards.append(card);
      }
      page.append(cards);
    } else if (admin && path === '/bi') {
      await EdenOperationalBi.mount(page, fetchData);
    } else if (path === '' || path === '/profile' && !admin) {
      page.append(el('p', user.name), el('p', user.login));
      if (!path) page.append(link('Editar minhas frases', '/app/my/commands'));
    } else if (!admin && path === '/my/commands') await commandsPage(page);
    else if (!admin && path === '/history') await logsPage(page);
    else if (admin && path === '/users') await usersPage(page);
    else if (admin && /^\/doctors(?:\/[\da-f-]+(?:\/(?:commands|ai-profile|vocabulary|history|transcriptions))?)?$/.test(path)) {
      const [, , id, tab] = path.split('/');
      await doctorsPage(page, id, tab);
    } else if (admin && path === '/commands') {
      const doctors = (await allUsers()).filter(row => row.role === 'DOCTOR');
      if (!doctors.length) { page.append(link('Cadastre um médico em Usuários', '/app/users')); return; }
      const label = el('label', 'Médico'), select = el('select'), panel = el('section');
      for (const row of doctors) { const option = el('option', row.name); option.value = row.id; select.append(option); }
      label.append(select);
      page.append(label, panel);
      select.onchange = async () => {
        select.disabled = true;
        try { await commandsPage(panel, select.value); } catch (error) { toast(error.message); }
        finally { select.disabled = false; }
      };
      await commandsPage(panel, select.value);
    } else if (admin && path === '/prompts') await aiPage(page);
    else if (admin && path === '/transcriptions') await logsPage(page);
    else if (admin && path === '/recordings') await recordingsPage(page);
    else if (admin && path === '/audit') auditPage(page);
    else if (admin && path === '/settings') {
      table(page, ['Serviço','Estado'], await Promise.all([
        ['/health/database','Banco de dados'], ['/health/audio-storage','Armazenamento de áudio'],
      ].map(async ([url, label]) => {
        const data = await fetch(url, { cache: 'no-store' }).then(response => response.json());
        return [label, data.audioStorage?.status || data.database?.status || data.status || (data.success ? 'Disponível' : 'Indisponível')];
      })));
    } else page.append(el('p', 'Página indisponível para esta conta.'), link('Voltar ao início', '/app'));
  }
  function render() {
    if (!user) return;
    const current = ++revision;
    EdenAdminAudio.release();
    const admin = user.role === 'ADMIN', menu = admin ? adminMenu : doctorMenu;
    const path = location.pathname.slice(4).replace(/\/$/, '');
    const title = menu.find(([, route]) => route === path)?.[0] || (admin && path.startsWith('/doctors/') ? 'Médicos' : 'Eden Voice');
    const shell = el('div', null, 'app-shell'), sidebar = el('aside', null, 'sidebar'), nav = el('nav');
    sidebar.append(brand());
    nav.setAttribute('aria-label', 'Navegação principal');
    for (const [label, route] of menu) {
      const group = admin ? { '/users': 'Equipe', '/commands': 'Configuração clínica', '/transcriptions': 'Acompanhamento' }[route] : null;
      if (group) nav.append(el('span', group, 'nav-group'));
      const item = link(label, '/app' + route);
      if (route === '/doctors' && path.startsWith('/doctors/')) item.setAttribute('aria-current', 'location');
      nav.append(item);
    }
    const account = el('footer');
    account.append(el('strong', user.name), el('small', user.role === 'ADMIN' ? 'Administrador' : 'Médico'), action('Sair', async () => {
      try { await fetchData('/auth/logout', 'POST'); } finally { clearSession(); login(); }
    }));
    sidebar.append(nav, account);
    const main = el('main', null, 'app-content'), header = el('header', null, 'app-header'), page = el('section', null, 'app-page');
    header.append(el('h1', title));
    main.append(header, page);
    shell.append(sidebar, main);
    root.replaceChildren(shell);
    const loading = el('p', 'Carregando…', 'loading');
    page.append(loading);
    void renderPage(page, path, admin).catch(error => {
      if (current === revision) page.replaceChildren(el('p', error.message, 'error-message'), action('Tentar novamente', render));
    }).finally(() => loading.remove());
  }
  addEventListener('popstate', () => user ? render() : login());
  document.addEventListener('click', event => {
    const anchor = event.target.closest('a[href^="/app"]');
    if (!anchor || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    history.pushState({}, '', anchor.href);
    render();
    window.scrollTo(0, 0);
  });
  identify().catch(error => {
    clearSession();
    login(error.message === 'Autenticação necessária.' ? '' : error.message);
  });
})();
