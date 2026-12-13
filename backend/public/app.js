// Sessão, navegação e moldura da aplicação. As páginas ficam em pages.js e os componentes em ui.js.
(() => {
  const { el, icon, button, link, field, submit, empty, loading, avatar, roleName } = EdenUI;
  const root = document.getElementById('root');
  let token = sessionStorage.getItem('eden.web.session'), user, revision = 0;

  /* Sessão */
  function clearSession() {
    token = null;
    user = null;
    revision++;
    sessionStorage.removeItem('eden.web.session');
    EdenUI.closeDrawer();
    EdenAdminAudio.disconnect();
  }
  function endSession(message) { clearSession(); login(message); }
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
    if (response.status === 401 && current) endSession('Sua sessão expirou. Entre novamente.');
    if (!response.ok || !result.success) throw Error(result.error?.message || result.error || `Operação indisponível (${response.status}).`);
    return result.data;
  }
  async function identify() {
    user = (await fetchData('/auth/me')).user;
    EdenAdminAudio.connect({ json: fetchData, blob: path => fetchData(path, 'GET', undefined, true) });
    render();
  }

  /* Entrada */
  function brand() {
    return el('div.brand', el('img', { src: '/admin/clinic-logo.png', alt: 'Clínica da Mama', width: 300, height: 170 }), el('strong', 'Eden Voice'));
  }
  // Uma fala que se organiza em linhas de texto: a ideia do produto em uma figura.
  function voiceFigure() {
    const heights = [8, 14, 26, 18, 42, 64, 38, 88, 120, 74, 138, 168, 112, 150, 96, 128, 70, 104, 58, 82, 44, 60, 30, 40, 22, 14];
    const bars = heights.map((height, index) => `<rect x="${index * 17}" y="${100 - height / 2}" width="7" height="${height}" rx="3.5"${index === 11 ? ' class="peak"' : ''}/>`).join('');
    const figure = el('div.voice-figure', { 'aria-hidden': 'true' });
    figure.innerHTML = `<svg viewBox="0 0 442 200">${bars}</svg>`;
    return figure;
  }
  function login(message = '') {
    const form = el('form.form');
    const id = field(form, 'Login', 'login', { required: true, autocomplete: 'username' });
    const password = field(form, 'Senha', 'password', { required: true, type: 'password', autocomplete: 'current-password' });
    submit(form, 'Entrar', async () => {
      const secret = password.value;
      const result = await fetchData('/auth/login', 'POST', { login: id.value, password: secret });
      password.value = '';
      token = result.token;
      sessionStorage.setItem('eden.web.session', token);
      await identify();
    });
    root.replaceChildren(el('main.login',
      el('section.login-story', voiceFigure(), el('h2', 'Da fala ao laudo, com as suas frases.'), el('p', 'Ditado por voz integrado ao Eden para a equipe da Clínica da Mama.')),
      el('section.login-card', brand(), el('h1', 'Entrar'), el('p', { role: message ? 'alert' : null, class: message ? 'notice' : null }, message || 'Use a mesma conta da extensão.'), form)));
    document.title = 'Entrar · Eden Voice';
    id.focus();
  }

  /* Rotas: [rótulo, rota, ícone, descrição, grupo] */
  const adminMenu = [
    ['Início', '', 'home', 'O movimento do ditado hoje na clínica'],
    ['BI operacional', '/bi', 'chart', 'Volume, falhas e tempo de processamento por médico e exame'],
    ['Usuários', '/users', 'users', 'Contas, perfis de acesso e sessões', 'Equipe'],
    ['Médicos', '/doctors', 'doctor', 'Frases, vocabulário e perfil de IA de cada profissional'],
    ['Frases médicas', '/commands', 'phrases', 'O que cada médico fala e o texto que entra no laudo', 'Configuração clínica'],
    ['Prompts de IA', '/prompts', 'spark', 'Versões dos prompts de transcrição e do filtro clínico'],
    ['Transcrições', '/transcriptions', 'document', 'Cada ditado, da fala original ao texto inserido', 'Acompanhamento'],
    ['Gravações', '/recordings', 'wave', 'Áudios preservados no servidor e prazo de retenção'],
    ['Auditoria', '/audit', 'shield', 'Quem fez o quê, e quando'],
    ['Configurações', '/settings', 'settings', 'Estado dos serviços do Eden Voice'],
  ];
  const doctorMenu = [
    ['Meu painel', '', 'home', 'Suas frases e seus ditados recentes'],
    ['Minhas frases', '/my/commands', 'phrases', 'O que você fala e o texto que entra no laudo'],
    ['Histórico', '/history', 'document', 'Seus ditados recentes, da fala ao texto inserido'],
    ['Meu perfil', '/profile', 'user', 'Os dados da sua conta'],
  ];
  const DOCTOR_ROUTE = /^\/doctors(?:\/[\da-f-]+(?:\/(?:commands|ai-profile|vocabulary|history|transcriptions))?)?$/;
  async function renderPage(page, path, context) {
    const admin = user.role === 'ADMIN';
    const routes = admin ? {
      '': EdenPages.adminHome, '/bi': target => EdenOperationalBi.mount(target, fetchData), '/users': EdenPages.users, '/commands': EdenPages.commandsByDoctor,
      '/prompts': EdenPages.ai, '/transcriptions': EdenPages.logs, '/recordings': EdenPages.recordings, '/audit': EdenPages.audit, '/settings': EdenPages.settings,
    } : { '': EdenPages.doctorHome, '/my/commands': EdenPages.commands, '/history': EdenPages.logs, '/profile': EdenPages.profile };
    if (Object.hasOwn(routes, path)) await routes[path](page, context);
    else if (admin && DOCTOR_ROUTE.test(path)) {
      const [, , id, tab] = path.split('/');
      await EdenPages.doctors(page, context, id, tab);
    } else page.append(empty('Página indisponível', 'Ela não existe ou não está liberada para esta conta.', link('Voltar ao início', '/app', { className: 'btn btn-primary' }), 'alert'));
  }

  /* Moldura */
  function sidebar(menu, path) {
    const nav = el('nav', { 'aria-label': 'Navegação principal' });
    for (const [label, route, glyph, , group] of menu) {
      if (group) nav.append(el('span.nav-group', group));
      const item = link(label, '/app' + route, { glyph });
      if (route === '/doctors' && path.startsWith('/doctors/')) item.setAttribute('aria-current', 'location');
      nav.append(item);
    }
    const toggle = el('button.btn.btn-icon.menu-toggle', { type: 'button', 'aria-label': 'Abrir menu', 'aria-expanded': 'false' }, icon('menu'));
    const node = el('aside.sidebar', el('div.sidebar-top', brand(), toggle), nav, el('footer', avatar(user.name), el('div', el('strong', user.name), el('small', roleName(user.role))),
      button('Sair', async () => { try { await fetchData('/auth/logout', 'POST'); } finally { endSession(); } }, { style: 'ghost', glyph: 'logout' })));
    toggle.onclick = () => {
      const open = node.classList.toggle('open');
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', open ? 'Fechar menu' : 'Abrir menu');
      toggle.replaceChildren(icon(open ? 'close' : 'menu'));
    };
    return node;
  }
  function greeting() {
    const hour = new Date().getHours();
    return `${hour < 12 ? 'Bom dia' : hour < 18 ? 'Boa tarde' : 'Boa noite'}, ${user.name}`;
  }
  function render() {
    if (!user) return;
    const current = ++revision;
    EdenUI.closeDrawer();
    EdenAdminAudio.release();
    const menu = user.role === 'ADMIN' ? adminMenu : doctorMenu;
    const path = location.pathname.slice(4).replace(/\/$/, '');
    const entry = menu.find(([, route]) => route === path) || menu.find(([, route]) => route && path.startsWith(route + '/'));
    const heading = el('div.heading'), tools = el('div.header-actions'), page = el('section.app-page');
    const setTitle = (title, text, parent) => {
      heading.replaceChildren(...[parent && el('nav.breadcrumb', { 'aria-label': 'Você está em' }, el('a', { href: parent[1] }, `← ${parent[0]}`)), el('h1', title), text && el('p', text)].filter(Boolean));
      document.title = `${title} · Eden Voice`;
    };
    setTitle(path === '' ? greeting() : entry?.[0] || 'Eden Voice', entry?.[3]);
    root.replaceChildren(el('div.app-shell', sidebar(menu, path), el('main.app-content', el('header.app-header', heading, tools), page)));
    const wait = loading();
    page.append(wait);
    const isCurrent = () => current === revision && !!user;
    const context = { user, request: fetchData, reload: render, identify, endSession, isCurrent, setTitle, setActions: (...nodes) => tools.replaceChildren(...nodes) };
    const fill = el('div.stack');
    void renderPage(fill, path, context).catch(error => {
      if (isCurrent()) fill.replaceChildren(empty('Não foi possível carregar', error.message, button('Tentar novamente', render), 'alert'));
    }).finally(() => wait.remove());
    page.append(fill);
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
  identify().catch(error => endSession(error.message === 'Autenticação necessária.' ? '' : error.message));
})();
