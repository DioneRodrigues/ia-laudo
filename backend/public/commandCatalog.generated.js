(() => {
  const EV = globalThis.EdenVoice ||= {};
  const el = (tag, className, text) => {
    const n = document.createElement(tag); if (className) n.className = className;
    if (text != null) n.textContent = text; return n;
  };
  const contexts = [['mama', 'Mama'], ['axilas', 'Axilas'], ['tireoide', 'Tireoide'], ['transvaginal', 'Transvaginal'], ['abdome', 'Abdome'], ['articulacao', 'Articulação'], ['global', 'Global (todos os exames)']];
  const contextName = command => command.category || contexts.find(([id]) => id === command.examContextId)?.[1].replace(/ \(.*/, '') || command.examContextId || 'Sem contexto';
  const searchable = value => String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR');
  const button = (text, action, className = '') => { const n = el('button', `ev-mask-retry ${className}`.trim(), text); n.type = 'button'; n.onclick = action; return n; };
  let fieldId = 0;

  // Compartilhado entre a extensão e o painel. `expanded` (painel) abre a edição em diálogo e mostra o texto inteiro;
  // `confirmAction` permite que o painel use sua própria confirmação no lugar da nativa.
  function render(container, { commands = [], loading = false, error = '', onRetry = () => {}, onSave, onDelete, onAudit, source, expanded = false, onOpenWeb,
    confirmAction = async message => globalThis.confirm(message) } = {}) {
    container.replaceChildren();
    const heading = el('div', 'ev-mask-page-heading');
    const title = el('div');
    title.append(el('h2', '', expanded ? 'Frases cadastradas' : 'Meus comandos'));
    const total = el('p', 'ev-mask-total');
    title.append(total);
    heading.append(title);
    container.append(heading);
    if (onOpenWeb) heading.append(button('Editar frases', onOpenWeb, 'ev-command-primary'));
    if (loading) { container.append(el('p', 'ev-mask-message', 'Carregando comandos…')); return; }
    if (error) { container.append(el('p', 'ev-mask-error', error), button('Tentar novamente', onRetry)); return; }
    if (source === 'legacy') container.append(el('p', 'ev-mask-message', 'O ditado está usando o catálogo legado. Seus comandos salvos serão usados quando o servidor ativar o catálogo pessoal.'));
    const message = el('p', 'ev-mask-error'); message.setAttribute('role', 'alert'); container.append(message);
    const editor = el('div', 'ev-command-editor'); container.append(editor);

    const edit = (command = {}) => {
      editor.replaceChildren();
      const form = el('form', 'ev-command-form');
      if (command.id) form.dataset.commandId = command.id;
      const field = (text, input) => {
        const wrapper = el('div', 'ev-command-field'), caption = el('label', '', text);
        input.id = `ev-command-field-${++fieldId}`; caption.htmlFor = input.id;
        wrapper.append(...(input.type === 'checkbox' ? [input, caption] : [caption, input])); form.append(wrapper); return input;
      };
      const formTitle = el('h3', '', command.id ? 'Editar frase' : 'Nova frase'); form.append(formTitle);
      const label = field('Nome', el('input')); label.value = command.label || ''; label.required = true; label.maxLength = 200;
      const exam = field('Contexto do exame', el('select'));
      for (const [value, text] of contexts) { const option = el('option', '', text); option.value = value; exam.append(option); }
      exam.value = command.examContextId || 'mama';
      const group = el('fieldset', 'ev-command-alias-group'), aliases = el('div', 'ev-command-aliases');
      group.append(el('legend', '', 'Expressões reconhecidas'), el('p', 'ev-command-hint', 'O que você fala para inserir o texto.'), aliases);
      function addAlias(value = '') {
        const row = el('div', 'ev-command-alias-row'), input = el('input');
        input.value = value; input.required = true; input.maxLength = 300; input.setAttribute('aria-label', 'Expressão reconhecida');
        row.append(input, button('Remover expressão', () => row.remove())); aliases.append(row);
        return input;
      }
      (command.aliases?.length ? command.aliases : ['']).forEach(value => addAlias(value));
      group.append(button('Adicionar expressão', () => addAlias().focus()));
      form.append(group);
      const replacement = field('Texto inserido', el('textarea')); replacement.rows = 9; replacement.required = true; replacement.maxLength = 30000; replacement.value = command.replacement || '';
      form.append(el('p', 'ev-command-hint', 'O texto entra no laudo exatamente como escrito, inclusive marcadores como @ e @@@.'));
      const checkbox = el('input'); checkbox.type = 'checkbox';
      const active = field('Ativo', checkbox); active.checked = command.active !== false;
      const submit = el('button', 'ev-mask-retry ev-command-primary', 'Salvar'); submit.type = 'submit';
      const localError = el('p', 'ev-mask-error'); localError.setAttribute('role', 'alert');
      const actions = el('div', 'ev-catalog-actions');
      actions.append(submit, button('Cancelar', () => editor.replaceChildren()));
      form.append(localError, actions);
      form.onsubmit = async event => {
        event.preventDefault(); submit.disabled = true; localError.textContent = '';
        try {
          if (command.active && !active.checked && !await confirmAction('Inativar esta frase?', { title: 'Inativar frase?', confirmLabel: 'Inativar' })) return;
          await onSave(command, { label: label.value, examContextId: exam.value, aliases: [...aliases.querySelectorAll('input')].map(n => n.value), replacement: replacement.value, active: active.checked });
        } catch (e) { localError.textContent = e.message; } finally { submit.disabled = false; }
      };
      if (expanded) {
        const dialog = el('dialog', 'ev-command-dialog');
        formTitle.id = `ev-command-title-${++fieldId}`; dialog.setAttribute('aria-labelledby', formTitle.id);
        dialog.onclose = () => dialog.remove();
        dialog.append(form); editor.append(dialog); dialog.showModal();
      } else { editor.append(form); editor.scrollIntoView({ block: 'nearest' }); }
      label.focus();
    };

    const toolbar = el('div', 'ev-mask-toolbar');
    const search = el('input', 'ev-mask-search'); search.type = 'search'; search.placeholder = 'Buscar por nome, expressão ou texto'; search.setAttribute('aria-label', 'Buscar comandos');
    toolbar.append(search);
    if (onSave) toolbar.append(button(expanded ? 'Nova frase' : 'Novo comando', () => edit(), expanded ? 'ev-command-primary' : ''));
    const empty = el('p', 'ev-mask-message', 'Nenhum comando cadastrado para este médico.');
    const filterBar = el('div', 'ev-mask-filters'); filterBar.setAttribute('role', 'group'); filterBar.setAttribute('aria-label', 'Filtrar por exame');
    const results = el('div', 'ev-mask-results');
    container.append(toolbar, filterBar, empty, results);
    let context = '';

    function spokenAliases(command) {
      const group = el('div', 'ev-spoken-command');
      const list = el('ul', 'ev-mask-alias-list');
      for (const alias of command.aliases) {
        const item = el('li'); item.append(el('span', 'ev-spoken-command-phrase', alias)); list.append(item);
      }
      group.append(el('p', 'ev-spoken-command-label', command.active === false ? 'Expressões (frase inativa)' : 'O que falar'), list);
      return group;
    }
    function cardActions(command, body) {
      const actions = el('div', 'ev-catalog-actions');
      if (onSave) {
        actions.append(button('Editar', () => edit(command)), button(command.active === false ? 'Ativar' : 'Inativar', async event => {
          const control = event.currentTarget;
          if (command.active !== false && !await confirmAction(`A frase “${command.label}” deixará de ser reconhecida no ditado.`, { title: 'Inativar frase?', confirmLabel: 'Inativar' })) return;
          control.disabled = true;
          try { await onSave(command, { active: command.active === false }); } catch (e) { message.textContent = e.message; control.disabled = false; }
        }));
      }
      if (onDelete && command.id) actions.append(button('Excluir', async event => {
        const control = event.currentTarget;
        if (!await confirmAction(`Excluir definitivamente o comando “${command.label}”?`, { title: 'Excluir frase?', confirmLabel: 'Excluir definitivamente', danger: true })) return;
        control.disabled = true;
        message.textContent = '';
        try {
          await onDelete(command);
          commands = commands.filter(entry => entry.id !== command.id);
          if (editor.querySelector('form')?.dataset.commandId === command.id) editor.replaceChildren();
          drawFilters();
          draw();
        } catch (e) { message.textContent = e.message; }
        finally { control.disabled = false; }
      }, 'ev-command-danger'));
      if (onAudit) actions.append(button('Ver auditoria', async () => {
        try {
          const events = await onAudit(command); const audit = el('div', 'ev-command-audit');
          for (const event of events) audit.append(el('p', '', `${new Date(event.createdAt).toLocaleString('pt-BR')} · ${event.action} · Ator: ${event.actorUserId || '—'} · ${JSON.stringify(event.metadata)}`));
          body.querySelector('.ev-command-audit')?.remove(); body.append(audit);
        } catch (e) { message.textContent = e.message; }
      }));
      return actions;
    }
    function createCard(command) {
      const card = el(expanded ? 'article' : 'details', 'ev-mask-card'), summary = el(expanded ? 'header' : 'summary', 'ev-mask-summary');
      if (command.active === false) card.dataset.inactive = 'true';
      const state = el('span', 'ev-mask-state', `${contextName(command)} · ${command.active === false ? 'Inativo' : 'Ativo'}`);
      summary.append(el('strong', '', command.label), state); card.append(summary);
      const body = el('div', 'ev-mask-card-body');
      if (command.aliases.length) body.append(spokenAliases(command));
      body.append(el('p', 'ev-spoken-command-label', 'Texto inserido'), el('pre', 'ev-mask-replacement', command.replacement));
      if (command.updatedAt) body.append(el('p', 'ev-command-hint', `Última alteração: ${new Date(command.updatedAt).toLocaleString('pt-BR')}`));
      const actions = cardActions(command, body);
      if (actions.childElementCount) body.append(actions);
      card.append(body);
      return card;
    }
    function drawFilters() {
      const names = [...new Set(commands.map(contextName))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
      if (!names.includes(context)) context = '';
      filterBar.hidden = names.length < 2;
      filterBar.replaceChildren(...['', ...names].map(name => {
        const chip = el('button', 'ev-mask-filter', name || 'Todos'); chip.type = 'button'; chip.setAttribute('aria-pressed', String(name === context));
        chip.onclick = () => { context = name; for (const other of filterBar.children) other.setAttribute('aria-pressed', String(other === chip)); draw(); };
        return chip;
      }));
    }
    function draw() {
      const query = searchable(search.value);
      const visible = commands.filter(command => (!context || contextName(command) === context) && searchable([command.label, ...command.aliases, command.replacement].join(' ')).includes(query));
      total.textContent = visible.length === commands.length ? `${commands.length} ${commands.length === 1 ? 'frase' : 'frases'}` : `${visible.length} de ${commands.length} frases`;
      empty.hidden = visible.length > 0;
      empty.textContent = commands.length ? 'Nenhuma frase corresponde à busca.' : 'Nenhum comando cadastrado para este médico.';
      toolbar.hidden = !commands.length && !onSave;
      results.replaceChildren(...visible.map(createCard));
    }
    search.oninput = draw; drawFilters(); draw();
  }
  EV.MedicalCommandCatalog = Object.freeze({ render });
})();
