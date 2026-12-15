// Kit de interface do painel. Textos vindos da API entram sempre como nós de texto;
// somente os traçados constantes de ICONS são inseridos como marcação.
(() => {
  const ICONS = {
    home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z"/>',
    chart: '<path d="M4 4v16h16"/><path d="M8 16v-4M13 16V7M18 16v-6"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14a6.5 6.5 0 0 1 3.5 6"/>',
    doctor: '<path d="M6 3v5a5 5 0 0 0 10 0V3M4 3h3M15 3h3M11 13v2a5 5 0 0 0 10 0v-2"/><circle cx="21" cy="11" r="1.5"/>',
    phrases: '<path d="M4 5h16v11H9l-5 4Z"/><path d="M8 9h8M8 12h5"/>',
    spark: '<path d="M11 3 13 9l6 2-6 2-2 6-2-6-6-2 6-2ZM19 3v4M17 5h4"/>',
    document: '<path d="M14 3H6v18h12V7Z"/><path d="M14 3v4h4M9 12h6M9 16h4"/>',
    wave: '<path d="M3 10v4M7 7v10M11 4v16M15 8v8M19 6v12"/>',
    shield: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6Z"/><path d="m9 12 2 2 4-4"/>',
    settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    logout: '<path d="M10 4H5v16h5M15 8l4 4-4 4M19 12H9"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    play: '<path d="m8 5 11 7-11 7Z"/>',
    check: '<path d="m5 12 5 5L19 7"/>',
    dash: '<path d="M6 12h12"/>',
    alert: '<path d="M12 4 2.5 20h19Z"/><path d="M12 10v4M12 17v.01"/>',
    inbox: '<path d="M4 13 6 5h12l2 8v6H4Z"/><path d="M4 13h5l1 2h4l1-2h5"/>',
    refresh: '<path d="M20 5v5h-5M4 19v-5h5"/><path d="M19 10a7.5 7.5 0 0 0-13-2.5M5 14a7.5 7.5 0 0 0 13 2.5"/>',
  };

  // el('tag.classe', { atributos }, ...filhos). Filhos nulos são ignorados.
  function el(selector, ...children) {
    const [tag, ...classes] = selector.split('.');
    const node = document.createElement(tag || 'div');
    if (classes.length) node.className = classes.join(' ');
    const first = children[0];
    if (first && typeof first === 'object' && !(first instanceof Node) && !Array.isArray(first)) {
      for (const [name, value] of Object.entries(children.shift())) {
        if (value == null || value === false) continue;
        if (name.startsWith('on')) node[name] = value;
        else node.setAttribute(name, value === true ? '' : value);
      }
    }
    for (const child of children.flat()) if (child != null && child !== false) node.append(child instanceof Node ? child : String(child));
    return node;
  }
  function icon(name) {
    const holder = el('span.icon', { 'aria-hidden': 'true' });
    holder.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ICONS.document}</svg>`;
    return holder;
  }

  const locale = 'pt-BR';
  const format = {
    date: value => value ? new Date(value).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' }) : '—',
    fullDate: value => value ? new Date(value).toLocaleString(locale) : '—',
    number: value => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value ?? 0),
    size: bytes => bytes < 1048576 ? `${format.number((bytes || 0) / 1024)} KB` : bytes >= 1073741824 ? `${format.number(bytes / 1073741824)} GB` : `${format.number((bytes || 0) / 1048576)} MB`,
    duration(seconds) {
      if (!Number.isFinite(seconds)) return '—';
      const total = Math.max(0, Math.round(seconds));
      return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
    },
    normalize: value => String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase(locale),
  };

  const STATUS = {
    success: ['Sucesso', 'success'], error: ['Erro', 'error'], transcribing: ['Transcrevendo', 'pending'],
    processing: ['Processando', 'pending'], inserting: ['Inserindo', 'pending'],
    RECEIVED: ['Recebida', 'pending'], STORED: ['Armazenada', 'neutral'], PROCESSING: ['Processando', 'pending'],
    PROCESSED: ['Processada', 'success'], FAILED: ['Falhou', 'error'], DELETING: ['Removendo', 'pending'], DELETED: ['Removida', 'neutral'],
  };
  const statusName = value => STATUS[value]?.[0] || value || 'Desconhecido';
  const badge = (text, tone = 'neutral') => el(`span.status.${tone}`, text);
  const statusBadge = value => badge(statusName(value), STATUS[value]?.[1]);
  const activeBadge = active => badge(active ? 'Ativo' : 'Inativo', active ? 'success' : 'neutral');
  const roleName = role => role === 'ADMIN' ? 'Administrador' : 'Médico';

  let toastTimer;
  function toast(message) {
    const node = document.getElementById('toast');
    node.textContent = message;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { node.textContent = ''; }, 4500);
  }

  // Desabilita durante a operação e informa a falha sem perder o contexto da tela.
  function button(label, run, { style = 'secondary', glyph, title } = {}) {
    const node = el(`button.btn.btn-${style}`, { type: 'button', title }, glyph && icon(glyph), el('span', label));
    node.onclick = async event => {
      node.disabled = true;
      try { await run(event); } catch (error) { toast(error.message); }
      finally { node.disabled = false; }
    };
    return node;
  }
  function link(label, path, { glyph, className = '' } = {}) {
    const node = el('a', { href: path }, glyph && icon(glyph), el('span', label));
    if (className) node.className = className;
    if (location.pathname === path) node.setAttribute('aria-current', 'page');
    return node;
  }

  let fieldId = 0;
  function field(form, label, name, options = {}) {
    const id = `field-${++fieldId}`, checkbox = options.type === 'checkbox';
    const input = el(options.choices ? 'select' : options.type === 'textarea' ? 'textarea' : 'input', { id, name });
    if (options.choices) input.append(...options.choices.map(choice => {
      const [value, text] = Array.isArray(choice) ? choice : [choice, choice];
      return new Option(text, value);
    }));
    else if (options.type !== 'textarea') input.type = options.type || 'text';
    input.required = !!options.required;
    if (checkbox) input.checked = !!options.checked;
    else if (options.value != null) input.value = options.value;
    for (const key of ['autocomplete', 'placeholder', 'minLength', 'maxLength', 'rows']) if (options[key] != null) input[key] = options[key];
    const caption = el('label', { for: id }, label);
    const wrapper = el(checkbox ? 'div.field.field-check' : 'div.field', ...(checkbox ? [input, caption] : [caption, input]));
    if (options.hint) {
      const hint = el('p.hint', { id: `${id}-hint` }, options.hint);
      input.setAttribute('aria-describedby', hint.id);
      wrapper.append(hint);
    }
    form.append(wrapper);
    return input;
  }
  function submit(form, label, run, ...extra) {
    const node = el('button.btn.btn-primary', { type: 'submit' }, label);
    const error = el('p.error-message', { role: 'alert' });
    form.append(error, el('div.form-actions', node, ...extra));
    form.onsubmit = async event => {
      event.preventDefault();
      node.disabled = true;
      node.textContent = 'Aguarde…';
      error.textContent = '';
      try { await run(); } catch (failure) { error.textContent = failure.message; }
      finally { node.disabled = false; node.textContent = label; }
    };
    return node;
  }

  function modal(title, build, { role } = {}) {
    const heading = el('h2', { id: `modal-${++fieldId}` }, title);
    const node = el('dialog.modal', { 'aria-labelledby': heading.id, role });
    const close = () => node.close();
    const dismiss = el('button.btn.btn-icon', { type: 'button', 'aria-label': 'Fechar', title: 'Fechar', onclick: close }, icon('close'));
    const form = el('form.form');
    node.append(el('header.modal-header', heading, dismiss), form);
    build(form, close);
    document.getElementById('root').append(node);
    node.addEventListener('close', () => node.remove());
    node.showModal();
    (form.querySelector('input, select, textarea') || form.querySelector('button'))?.focus();
    return node;
  }
  function confirmAction(message, { title = 'Confirmar ação', confirmLabel = 'Confirmar', danger = false } = {}) {
    return new Promise(resolve => {
      let accepted = false;
      const node = modal(title, (form, close) => {
        form.append(el('p', message), el('div.form-actions',
          el(`button.btn.${danger ? 'btn-danger' : 'btn-primary'}`, { type: 'submit' }, confirmLabel),
          el('button.btn.btn-secondary', { type: 'button', onclick: close }, 'Cancelar')));
        form.onsubmit = event => { event.preventDefault(); accepted = true; close(); };
      }, { role: 'alertdialog' });
      node.classList.add('modal-small');
      node.addEventListener('close', () => resolve(accepted));
    });
  }

  // Painel lateral não modal: a lista continua navegável enquanto o detalhe está aberto.
  let drawerClose = null;
  function openDrawer(label, build) {
    closeDrawer();
    const origin = document.activeElement;
    const body = el('div.drawer-body');
    const dismiss = el('button.btn.btn-icon', { type: 'button', 'aria-label': 'Fechar detalhes', title: 'Fechar (Esc)', onclick: () => closeDrawer() }, icon('close'));
    const node = el('aside.detail-panel', { 'aria-label': label, tabindex: '-1' }, el('header.drawer-header', el('strong', label), dismiss), body);
    const onKey = event => { if (event.key === 'Escape' && !document.querySelector('dialog[open]')) closeDrawer(); };
    document.addEventListener('keydown', onKey);
    drawerClose = () => {
      document.removeEventListener('keydown', onKey);
      EdenAdminAudio.release();
      node.remove();
      for (const row of document.querySelectorAll('tr[aria-selected]')) row.removeAttribute('aria-selected');
      if (origin?.isConnected) origin.focus({ preventScroll: true });
    };
    build(body);
    (document.querySelector('.app-shell') || document.body).append(node);
    node.focus({ preventScroll: true });
  }
  function closeDrawer() {
    const close = drawerClose;
    drawerClose = null;
    close?.();
  }

  const empty = (title, text, action, glyph = 'inbox') => el('div.empty-state', icon(glyph), el('strong', title), text && el('p', text), action);
  const loading = () => el('div.loading', { role: 'status' }, el('span.sr-only', 'Carregando…'), el('i'), el('i'), el('i'));
  const avatar = name => el('span.avatar', { 'aria-hidden': 'true' },
    String(name || '?').replace(/^dra?\.?\s+/i, '').split(/\s+/).filter(Boolean).map(part => part[0]).filter((_, i, all) => i === 0 || i === all.length - 1).join('').toUpperCase());
  const person = (name, detail) => el('span.person', avatar(name), el('span', el('strong', name || '—'), detail && el('small', detail)));

  function panel(title, { text, action, className } = {}, ...content) {
    const node = el('section.panel', title && el('header.panel-header', el('div', el('h2', title), text && el('p', text)), action), ...content);
    if (className) node.classList.add(className);
    return node;
  }
  function stat(label, value, detail, tone) {
    return el('article.stat', tone && { 'data-tone': tone }, el('span', label), el('strong', value), detail && el('small', detail));
  }

  // rows: itens; columns: [[título, item => célula]]. Renderiza em blocos para manter listas longas leves.
  function table(parent, columns, rows, { blank, onOpen, pageSize = 50 } = {}) {
    if (!rows.length) { parent.append(blank || empty('Nenhum registro encontrado', 'Ajuste os filtros ou tente novamente mais tarde.')); return; }
    const body = el('tbody');
    const more = el('button.btn.btn-secondary', { type: 'button' });
    let shown = 0;
    const draw = () => {
      for (const row of rows.slice(shown, shown + pageSize)) {
        const line = el('tr', columns.map(([title, cell]) => {
          const value = cell(row);
          return el('td', { 'data-label': title || null }, value ?? '—');
        }));
        if (onOpen) {
          line.className = 'clickable';
          line.onclick = event => {
            if (event.target.closest('a, summary, button:not([data-open])') || String(getSelection())) return;
            onOpen(row);
            line.setAttribute('aria-selected', 'true');
          };
        }
        body.append(line);
      }
      shown = Math.min(shown + pageSize, rows.length);
      more.hidden = shown >= rows.length;
      more.textContent = `Mostrar mais ${Math.min(pageSize, rows.length - shown)} de ${rows.length - shown}`;
    };
    more.onclick = draw;
    draw();
    parent.append(el('div.table-scroll', el('table', el('thead', el('tr', columns.map(([title]) => el('th', { scope: 'col' }, title || el('span.sr-only', 'Ações'))))), body)), more);
  }

  // Filtros aplicados a cada alteração; texto livre espera uma pausa na digitação.
  function filters(parent, definitions, draw, { delay = 0 } = {}) {
    const form = el('form.filters', { role: 'search' });
    const inputs = definitions.map(({ name, label, ...options }) => field(form, label, name, options));
    const clear = el('button.btn.btn-ghost', { type: 'button', hidden: true }, 'Limpar filtros');
    form.append(clear);
    let timer;
    const run = () => {
      clearTimeout(timer);
      clear.hidden = inputs.every(input => !input.value);
      draw(Object.fromEntries(new FormData(form)));
    };
    form.onsubmit = event => { event.preventDefault(); run(); };
    form.oninput = event => {
      clearTimeout(timer);
      timer = setTimeout(() => { if (form.isConnected) run(); }, ['text', 'search'].includes(event.target.type) ? Math.max(delay, 120) : 0);
    };
    clear.onclick = () => { form.reset(); for (const input of inputs) input.value = ''; run(); inputs[0].focus(); };
    parent.append(form);
    return run;
  }
  // Acionável por teclado; o clique sobe até a linha, que abre o detalhe e se marca como selecionada.
  const openButton = label => el('button.btn.btn-ghost', { type: 'button', 'data-open': true }, label);
  const actions = (...nodes) => el('div.action-row', ...nodes);

  globalThis.EdenUI = Object.freeze({
    el, icon, format, badge, statusBadge, statusName, activeBadge, roleName, toast, button, link, field, submit, modal, confirmAction,
    openDrawer, closeDrawer, empty, loading, avatar, person, panel, stat, table, filters, actions, openButton,
  });
})();
