// Páginas do painel. Cada função recebe o contêiner e o contexto da sessão criado em app.js:
// { user, request(path, method, body), reload(), identify(), endSession(), isCurrent() }.
(() => {
  const UI = EdenUI;
  const { el, format, button, link, field, submit, modal, confirmAction, openDrawer, table, filters, panel, stat, empty, person, activeBadge, statusBadge, openButton, toast } = UI;
  const matches = (query, ...values) => values.some(value => format.normalize(value).includes(format.normalize(query)));
  const sameDay = (timestamp, value) => !value || !!timestamp && new Date(timestamp).toLocaleDateString('sv-SE') === value;
  const plural = (count, one, many) => `${format.number(count)} ${count === 1 ? one : many}`;

  async function allUsers({ request }) {
    const users = [];
    for (let page = 1; ; page++) {
      const result = await request(`/admin/users?page=${page}&limit=100`);
      users.push(...result.users);
      if (result.users.length < 100) return users;
    }
  }

  /* Início */
  const logColumns = admin => [
    ['Data', row => format.date(row.timestamp)],
    ['Paciente', row => el('strong', row.patient?.name || 'Não identificado')],
    ['Exame', row => row.exam?.name],
    ...(admin ? [['Médico', row => row.doctorName]] : []),
    ['Duração', row => format.duration(row.audio?.durationSeconds)],
    ['Status', row => statusBadge(row.status)],
    ['', () => openButton('Detalhes')],
  ];
  const openLog = admin => row => openDrawer('Detalhes do ditado', body => EdenTranscriptionDetails(body, admin ? row : { ...row, serverAudio: undefined }));

  async function adminHome(page, context) {
    const [stats, logs, bi] = await Promise.all([
      context.request('/admin/dashboard'),
      context.request('/admin/transcription-logs').then(data => data.logs, () => null),
      context.request('/admin/bi?days=7').catch(() => null),
    ]);
    if (!context.isCurrent()) return;
    page.append(el('div.stat-grid',
      stat('Transcrições hoje', format.number(stats.transcriptions), 'Registros recentes do servidor'),
      stat('Erros hoje', format.number(stats.errors), stats.errors ? 'Confira os registros com falha' : 'Nenhuma falha registrada', stats.errors ? 'error' : null),
      stat('Médicos ativos', format.number(stats.doctors), `${plural(stats.users, 'conta ativa', 'contas ativas')} no total`),
      stat('Gravações armazenadas', format.number(stats.recordings), `${format.size(stats.bytes)} em uso`)));
    const failures = (logs || []).filter(row => row.status === 'error').slice(0, 3);
    const attention = panel('Falhas recentes', { text: 'Ditados que não chegaram ao laudo' });
    if (!logs) attention.append(empty('Registros indisponíveis', 'Não foi possível consultar as transcrições agora.', null, 'alert'));
    else if (!failures.length) attention.append(empty('Tudo em ordem', 'Nenhuma falha nos registros recentes.', null, 'check'));
    else attention.append(el('ul.issue-list', failures.map(row => el('li', el('button', { type: 'button', onclick: () => openLog(true)(row) },
      el('strong', row.patient?.name || 'Paciente não identificado'),
      el('span', row.error?.code ? globalThis.EdenVoice.getUserFriendlyError(row.error).title : 'Falha no processamento'),
      el('small', `${row.doctorName || 'Sem médico'} · ${format.date(row.timestamp)}`))))));
    const volume = bi
      ? EdenOperationalBi.trend(bi, { title: 'Ditados nos últimos 7 dias', action: link('Abrir BI', '/app/bi', { className: 'text-link' }) })
      : panel('Ditados nos últimos 7 dias', {}, empty('Indicadores indisponíveis', 'O volume volta a aparecer quando o banco responder.', null, 'chart'));
    page.append(el('div.split', volume, attention));
    if (logs) {
      const recent = panel('Ditados recentes', { action: link('Ver todos', '/app/transcriptions', { className: 'text-link' }) });
      table(recent, logColumns(true), logs.slice(0, 8), { onOpen: openLog(true), blank: empty('Nenhum ditado ainda', 'Os registros aparecem aqui assim que um médico transcrever um áudio.', null, 'wave') });
      page.append(recent);
    }
  }
  async function doctorHome(page, context) {
    const [commands, logs] = await Promise.all([
      context.request('/me/medical-commands?includeInactive=true').then(data => data.commands),
      context.request('/me/transcription-logs').then(data => data.logs),
    ]);
    if (!context.isCurrent()) return;
    const active = commands.filter(command => command.active !== false).length;
    page.append(el('div.stat-grid',
      stat('Frases ativas', format.number(active), `${plural(commands.length, 'frase cadastrada', 'frases cadastradas')}`),
      stat('Ditados recentes', format.number(logs.length), 'Registros disponíveis no servidor'),
      stat('Com falha', format.number(logs.filter(row => row.status === 'error').length), 'Entre os ditados recentes')));
    const recent = panel('Últimos ditados', { text: 'Para ditar, abra um exame no Eden com a extensão ativa.' });
    table(recent, logColumns(false), logs.slice(0, 8), { onOpen: openLog(false), blank: empty('Nenhum ditado recente', 'Grave pela extensão dentro do Eden e o resultado aparece aqui.', null, 'wave') });
    page.append(recent);
  }
  function profile(page, { user }) {
    page.append(panel(null, { className: 'profile' }, person(user.name, UI.roleName(user.role)),
      el('dl.facts', el('dt', 'Login'), el('dd', user.login || '—'), el('dt', 'Perfil'), el('dd', UI.roleName(user.role))),
      el('p.hint', 'Para corrigir seu nome ou redefinir a senha, fale com a administração da clínica.')));
  }

  /* Usuários e médicos */
  async function users(page, context) {
    const rows = await allUsers(context);
    if (!context.isCurrent()) return;
    const edit = row => modal(row ? 'Editar usuário' : 'Novo usuário', (form, close) => {
      const name = field(form, 'Nome', 'name', { value: row?.name, required: true, placeholder: 'Como aparece para a equipe' });
      const login = row ? null : field(form, 'Login', 'login', { required: true, autocomplete: 'off' });
      const role = field(form, 'Perfil', 'role', { choices: [['DOCTOR', 'Médico'], ['ADMIN', 'Administrador']], value: row?.role || 'DOCTOR' });
      const password = row ? null : field(form, 'Senha inicial', 'password', { type: 'password', required: true, autocomplete: 'new-password', minLength: 6, hint: 'Mínimo de 6 caracteres.' });
      const active = field(form, 'Conta ativa', 'active', { type: 'checkbox', checked: row?.active ?? true });
      submit(form, row ? 'Salvar usuário' : 'Criar usuário', async () => {
        if (row?.active && !active.checked && !await confirmAction(`${row.name} perderá o acesso e as sessões abertas serão encerradas.`, { title: 'Inativar usuário?', confirmLabel: 'Inativar', danger: true })) return;
        await context.request(row ? `/admin/users/${row.id}` : '/admin/users', row ? 'PATCH' : 'POST',
          { name: name.value, role: role.value, active: active.checked, ...(row ? {} : { login: login.value, password: password.value }) });
        close();
        toast(row ? 'Usuário atualizado.' : 'Usuário criado.');
        if (row?.id === context.user.id) await context.identify();
        else context.reload();
      });
    });
    const reset = row => modal('Redefinir senha', (form, close) => {
      form.append(el('p', `As sessões abertas de ${row.name} serão encerradas.`));
      const password = field(form, 'Nova senha', 'password', { type: 'password', required: true, autocomplete: 'new-password', minLength: 6, hint: 'Mínimo de 6 caracteres.' });
      submit(form, 'Redefinir senha', async () => {
        await context.request(`/admin/users/${row.id}/reset-password`, 'POST', { password: password.value });
        close();
        toast('Senha redefinida.');
      });
    });
    const revoke = async row => {
      if (!await confirmAction(`${row.name} precisará entrar novamente em todos os dispositivos.`, { title: 'Revogar sessões?', confirmLabel: 'Revogar', danger: true })) return;
      await context.request(`/admin/users/${row.id}/revoke-sessions`, 'POST');
      toast('Sessões revogadas.');
      if (row.id === context.user.id) context.endSession();
    };
    context.setActions(button('Novo usuário', () => { edit(); }, { style: 'primary', glyph: 'plus' }));
    const list = el('div.list');
    const draw = filters(page, [
      { name: 'query', label: 'Buscar', type: 'search', placeholder: 'Nome ou login' },
      { name: 'role', label: 'Perfil', choices: [['', 'Todos'], ['DOCTOR', 'Médico'], ['ADMIN', 'Administrador']] },
      { name: 'active', label: 'Status', choices: [['', 'Todos'], ['true', 'Ativo'], ['false', 'Inativo']] },
    ], filter => {
      list.replaceChildren();
      table(list, [
        ['Usuário', row => person(row.name, row.login)],
        ['Perfil', row => UI.roleName(row.role)],
        ['Status', row => activeBadge(row.active)],
        ['Último acesso', row => row.lastLoginAt ? format.date(row.lastLoginAt) : 'Nunca acessou'],
        ['', row => UI.actions(button('Editar', () => { edit(row); }, { style: 'ghost' }), button('Redefinir senha', () => { reset(row); }, { style: 'ghost' }), button('Revogar sessões', () => revoke(row), { style: 'ghost' }))],
      ], rows.filter(row => matches(filter.query, row.name, row.login) && (!filter.role || row.role === filter.role) && (!filter.active || String(row.active) === filter.active)));
    });
    page.append(list);
    draw();
  }

  async function doctors(page, context, id, tab) {
    if (!id) {
      const rows = (await allUsers(context)).filter(row => row.role === 'DOCTOR');
      if (!context.isCurrent()) return;
      if (!rows.length) { page.append(empty('Nenhum médico cadastrado', 'Crie uma conta com perfil Médico para começar.', link('Cadastrar médico', '/app/users', { className: 'btn btn-primary' }), 'doctor')); return; }
      const list = el('div.list');
      const draw = filters(page, [{ name: 'query', label: 'Buscar', type: 'search', placeholder: 'Nome ou login' }], ({ query }) => {
        list.replaceChildren();
        table(list, [
          ['Médico', row => { const node = link(row.name, '/app/doctors/' + row.id, { className: 'row-link' }); node.replaceChildren(person(row.name, row.login)); return node; }],
          ['Status', row => activeBadge(row.active)],
          ['Frases', row => format.number(row._count.medicalCommands)],
          ['Vocabulário', row => format.number(row._count.vocabularyTerms)],
          ['Último acesso', row => row.lastLoginAt ? format.date(row.lastLoginAt) : 'Nunca acessou'],
        ], rows.filter(row => matches(query, row.name, row.login)));
      });
      page.append(list);
      draw();
      return;
    }
    const { user: doctor } = await context.request('/admin/users/' + id);
    if (doctor.role !== 'DOCTOR') throw Error('Usuário sem perfil médico.');
    if (!context.isCurrent()) return;
    context.setTitle(doctor.name, `${doctor.login} · ${doctor.active ? 'Conta ativa' : 'Conta inativa'}`, ['Médicos', '/app/doctors']);
    const base = '/app/doctors/' + id;
    const current = tab === 'transcriptions' ? 'history' : tab || '';
    page.append(el('nav.tabs', { 'aria-label': 'Seções do médico' }, [['Visão geral', ''], ['Frases', 'commands'], ['Perfil IA', 'ai-profile'], ['Vocabulário', 'vocabulary'], ['Histórico', 'history']].map(([name, route]) => {
      const item = link(name, route ? `${base}/${route}` : base);
      if (route === current) item.setAttribute('aria-current', 'page');
      return item;
    })));
    const content = el('div.stack');
    page.append(content);
    if (tab === 'commands') await commands(content, context, id);
    else if (tab === 'ai-profile' || tab === 'vocabulary') await ai(content, context, id, tab);
    else if (tab === 'history' || tab === 'transcriptions') await logs(content, context, id);
    else {
      const [catalog, vocabulary, aiProfile] = await Promise.all([
        context.request(`/admin/users/${id}/medical-commands`), context.request(`/admin/users/${id}/vocabulary`), context.request(`/admin/users/${id}/ai-profile`),
      ]);
      const activePhrases = catalog.commands.filter(command => command.active !== false).length;
      content.append(el('div.stat-grid',
        stat('Frases ativas', format.number(activePhrases), `${plural(catalog.commands.length, 'frase cadastrada', 'frases cadastradas')}`),
        stat('Termos de vocabulário', format.number(vocabulary.terms.filter(term => term.active).length), `${plural(vocabulary.terms.length, 'termo cadastrado', 'termos cadastrados')}`),
        stat('Perfil de IA', aiProfile.profile.active ? 'Aplicado' : 'Desligado', aiProfile.profile.active ? 'Usado como contexto nas transcrições' : 'Não interfere nas transcrições'),
        stat('Último acesso', doctor.lastLoginAt ? new Date(doctor.lastLoginAt).toLocaleDateString('pt-BR') : 'Nunca', doctor.lastLoginAt ? new Date(doctor.lastLoginAt).toLocaleTimeString('pt-BR', { timeStyle: 'short' }) : 'Ainda não entrou no sistema')));
    }
  }

  /* Frases */
  async function commands(page, context, doctorId) {
    const base = doctorId ? `/admin/users/${doctorId}/medical-commands` : '/me/medical-commands';
    const data = await context.request(doctorId ? base : base + '?includeInactive=true');
    if (!context.isCurrent()) return;
    EdenVoice.MedicalCommandCatalog.render(page, {
      commands: data.commands, expanded: true, confirmAction,
      onDelete: context.user.role === 'ADMIN' && doctorId ? async command => {
        await context.request(`/admin/medical-commands/${command.id}`, 'DELETE');
        toast('Comando excluído.');
      } : undefined,
      onSave: async (command, body) => {
        await context.request(command.id ? `${doctorId ? '/admin/medical-commands' : base}/${command.id}` : base, command.id ? 'PATCH' : 'POST', body);
        toast('Frase salva.');
        await commands(page, context, doctorId);
      },
    });
  }
  async function commandsByDoctor(page, context) {
    const rows = (await allUsers(context)).filter(row => row.role === 'DOCTOR');
    if (!context.isCurrent()) return;
    if (!rows.length) { page.append(empty('Nenhum médico cadastrado', 'As frases pertencem a cada médico. Crie a conta primeiro.', link('Cadastrar médico', '/app/users', { className: 'btn btn-primary' }), 'phrases')); return; }
    const bar = el('div.filters'), content = el('div.stack');
    const select = field(bar, 'Médico', 'doctor', { choices: rows.map(row => [row.id, row.active ? row.name : `${row.name} (inativo)`]), value: rows[0].id });
    page.append(bar, content);
    select.onchange = async () => {
      select.disabled = true;
      try { await commands(content, context, select.value); } catch (error) { toast(error.message); }
      finally { select.disabled = false; }
    };
    await commands(content, context, select.value);
  }

  /* Configuração de IA */
  const ai = (page, context, doctorId, tab) => EdenAdminAi.render(page, {
    doctorId, view: tab, isCurrent: context.isCurrent,
    request: async (path, method, body) => {
      if (!context.isCurrent()) throw Error('A página mudou.');
      const data = await context.request(path, method, body);
      if (method && method !== 'GET') toast('Alteração salva.');
      return data;
    },
  });

  /* Transcrições e gravações */
  async function logs(page, context, doctorId) {
    const admin = context.user.role === 'ADMIN';
    const { logs: all } = await context.request(admin ? '/admin/transcription-logs' : '/me/transcription-logs');
    if (!context.isCurrent()) return;
    const rows = all.filter(row => !doctorId || row.doctorUserId === doctorId);
    const names = [...new Set(rows.map(row => row.doctorName).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const list = el('div.list'), showDoctor = admin && !doctorId;
    const draw = filters(page, [
      { name: 'query', label: 'Buscar', type: 'search', placeholder: 'Paciente ou exame' },
      ...(showDoctor ? [{ name: 'doctor', label: 'Médico', choices: [['', 'Todos'], ...names] }] : []),
      { name: 'status', label: 'Status', choices: [['', 'Todos'], ['success', 'Sucesso'], ['error', 'Erro'], ['pending', 'Em andamento']] },
      { name: 'date', label: 'Data', type: 'date' },
    ], filter => {
      UI.closeDrawer();
      list.replaceChildren();
      const pending = status => !['success', 'error'].includes(status);
      table(list, logColumns(showDoctor), rows.filter(row => matches(filter.query, row.patient?.name, row.exam?.name)
        && (!filter.doctor || row.doctorName === filter.doctor) && sameDay(row.timestamp, filter.date)
        && (!filter.status || (filter.status === 'pending' ? pending(row.status) : row.status === filter.status))), {
        onOpen: openLog(admin),
        blank: rows.length ? undefined : empty('Nenhum ditado recente', 'O servidor mantém os registros mais recentes em memória; após um reinício, a lista recomeça.', null, 'wave'),
      });
    });
    page.append(list);
    draw();
  }
  async function recordings(page, context) {
    const rows = [];
    for (let index = 1; ; index++) {
      const result = await context.request('/admin/recordings?page=' + index);
      rows.push(...result.recordings);
      if (result.recordings.length < 50) break;
    }
    const { logs: recent } = await context.request('/admin/transcription-logs');
    if (!context.isCurrent()) return;
    const historyKey = row => `${row.doctorUserId}:${row.recordingId}`;
    const history = new Map(recent.map(row => [historyKey(row), row]));
    const patientName = row => row.patient?.name || history.get(historyKey(row))?.patient?.name;
    const examName = row => row.exam?.name || history.get(historyKey(row))?.exam?.name;
    const names = [...new Set(rows.map(row => row.doctor?.name).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const list = el('div.list');
    const draw = filters(page, [
      { name: 'query', label: 'Buscar', type: 'search', placeholder: 'Paciente ou exame' },
      { name: 'doctor', label: 'Médico', choices: [['', 'Todos'], ...names] },
      { name: 'status', label: 'Status', choices: [['', 'Todos'], ...[...new Set(rows.map(row => row.status))].map(status => [status, UI.statusName(status)])] },
      { name: 'date', label: 'Gravada em', type: 'date' },
      { name: 'retention', label: 'Retenção até', type: 'date' },
    ], filter => {
      UI.closeDrawer();
      list.replaceChildren();
      table(list, [
        ['Data', row => format.date(row.createdAt)],
        ['Paciente', row => el('span.two-line', el('strong', patientName(row) || 'Não disponível'), el('small', row.doctor?.name || 'Sem médico'))],
        ['Exame', examName],
        ['Duração', row => row.durationMs == null ? null : format.duration(row.durationMs / 1000)],
        ['Tamanho', row => format.size(row.sizeBytes)],
        ['Status', row => statusBadge(row.status)],
        ['Retenção', row => row.retentionUntil ? new Date(row.retentionUntil).toLocaleDateString('pt-BR') : 'Sem prazo'],
        ['', () => openButton('Abrir gravação')],
      ], rows.filter(row => matches(filter.query, patientName(row), examName(row)) && (!filter.doctor || row.doctor?.name === filter.doctor)
        && (!filter.status || row.status === filter.status) && sameDay(row.createdAt, filter.date) && sameDay(filter.retention ? row.retentionUntil : row.createdAt, filter.retention)), {
        onOpen: row => openDrawer('Gravação', body => {
          const audio = el('section');
          body.append(el('div.detail-head', el('div', el('h2', patientName(row) || row.doctor?.name || 'Gravação'), el('p', examName(row) || 'Exame não identificado')), statusBadge(row.status)), audio);
          EdenAdminAudio.mount(audio, row);
        }),
        blank: rows.length ? undefined : empty('Nenhuma gravação no servidor', 'Os áudios aparecem aqui quando o armazenamento no servidor está habilitado.', null, 'wave'),
      });
    });
    page.append(list);
    draw();
  }

  /* Auditoria */
  const AUDIT_ACTIONS = {
    AUTH_LOGIN_SUCCESS: 'Entrada no sistema', AUTH_LOGIN_FAILED: 'Falha de login', AUTH_LOGOUT: 'Saída do sistema',
    USER_CREATED: 'Usuário criado', USER_UPDATED: 'Usuário atualizado', PASSWORD_RESET: 'Senha redefinida', USER_SESSIONS_REVOKED: 'Sessões revogadas',
    MEDICAL_COMMAND_CREATED: 'Frase criada', MEDICAL_COMMAND_UPDATED: 'Frase atualizada', MEDICAL_COMMAND_ACTIVATED: 'Frase ativada', MEDICAL_COMMAND_DISABLED: 'Frase inativada', MEDICAL_COMMAND_DELETED: 'Frase excluída',
    DOCTOR_PROFILE_UPDATED: 'Perfil de IA atualizado', DOCTOR_VOCABULARY_CREATED: 'Termo criado', DOCTOR_VOCABULARY_UPDATED: 'Termo atualizado', DOCTOR_VOCABULARY_DISABLED: 'Termo inativado',
    PROMPT_VERSION_CREATED: 'Versão de prompt criada', PROMPT_VERSION_ACTIVATED: 'Versão de prompt ativada',
    ADMIN_AUDIO_ACCESSED: 'Áudio acessado', AUDIO_RECORDING_RECEIVED: 'Áudio recebido', AUDIO_RECORDING_STORED: 'Áudio armazenado', RECORDING_DELETED_RETENTION: 'Áudio removido por retenção', RECORDING_OWNERSHIP_CONFLICT: 'Conflito de propriedade do áudio',
  };
  function audit(page, context) {
    const list = el('div.list');
    let requestId = 0;
    async function load(filter, number) {
      const current = ++requestId;
      list.replaceChildren(UI.loading());
      try {
        const { events, more } = await context.request('/admin/audit?' + new URLSearchParams({ ...filter, page: number }));
        if (current !== requestId || !context.isCurrent()) return;
        list.replaceChildren();
        table(list, [
          ['Data', row => format.fullDate(row.createdAt)],
          ['Usuário', row => row.actor ? el('span.two-line', el('strong', row.actor.name || row.actor.login), el('small', row.actor.login)) : 'Sistema'],
          ['Ação', row => el('span.two-line', AUDIT_ACTIONS[row.action] && el('strong', AUDIT_ACTIONS[row.action]), el('code', row.action))],
          ['Entidade', row => el('span.two-line', el('span', row.entityType || '—'), row.entityId && el('code', row.entityId))],
          ['Dados', row => row.metadata && Object.keys(row.metadata).length ? el('details', el('summary', 'Ver dados'), el('pre', JSON.stringify(row.metadata, null, 2))) : '—'],
        ], events);
        if (number > 1 || more) list.append(el('nav.pagination', { 'aria-label': 'Páginas da auditoria' },
          number > 1 && button('Anterior', () => load(filter, number - 1)), el('span', `Página ${number}`), more && button('Próxima', () => load(filter, number + 1))));
      } catch (error) { if (current === requestId) list.replaceChildren(el('p.error-message', error.message)); }
    }
    const draw = filters(page, [
      { name: 'user', label: 'Login', type: 'search', placeholder: 'Quem executou' },
      { name: 'action', label: 'Ação', choices: [['', 'Todas'], ...Object.entries(AUDIT_ACTIONS)] },
      { name: 'entity', label: 'Entidade', type: 'search', placeholder: 'Ex.: User, MedicalCommand' },
      { name: 'date', label: 'Data (UTC)', type: 'date' },
    ], filter => void load(filter, 1), { delay: 350 });
    page.append(list);
    draw();
  }

  /* Configurações */
  async function settings(page, context) {
    const names = { ok: ['Disponível', 'success'], disabled: ['Desabilitado', 'neutral'], unavailable: ['Indisponível', 'error'] };
    const services = await Promise.all([
      ['/health/database', 'Banco de dados', 'Contas, frases, prompts e auditoria'], ['/health/audio-storage', 'Armazenamento de áudio', 'Preserva a gravação antes da transcrição'],
    ].map(async ([url, name, text]) => {
      const data = await fetch(url, { cache: 'no-store' }).then(response => response.json()).catch(() => ({}));
      const status = data.audioStorage?.status || data.database?.status || data.status;
      return [name, text, names[status] || [status || (data.success ? 'Disponível' : 'Indisponível'), data.success ? 'success' : 'error']];
    }));
    if (!context.isCurrent()) return;
    page.append(panel('Serviços', { text: 'Estado consultado ao abrir esta página', action: button('Verificar novamente', () => { context.reload(); }, { glyph: 'refresh' }) },
      el('ul.service-list', services.map(([name, text, [label, tone]]) => el('li', el('div', el('strong', name), el('p', text)), UI.badge(label, tone))))));
  }

  globalThis.EdenPages = Object.freeze({ adminHome, doctorHome, profile, users, doctors, commands, commandsByDoctor, ai, logs, recordings, audit, settings });
})();
