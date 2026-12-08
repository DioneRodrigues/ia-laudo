(() => {
  const EV = globalThis.EdenVoice ||= {};
  const el = (tag, className, text) => {
    const n = document.createElement(tag); if (className) n.className = className;
    if (text != null) n.textContent = text; return n;
  };
  const contexts = [['mama', 'Mama'], ['tireoide', 'Tireoide'], ['transvaginal', 'Transvaginal'], ['abdome', 'Abdome'], ['global', 'Global (todos os exames)']];
  const button = (text, action) => { const n = el('button', 'ev-mask-retry', text); n.type = 'button'; n.onclick = action; return n; };
  function render(container, { commands = [], loading = false, error = '', onRetry = () => {}, onSave, onDelete, onAudit, source, expanded = false, onOpenWeb } = {}) {
    container.replaceChildren();
    const heading = el('div', 'ev-mask-page-heading');
    heading.append(el('h2', '', 'Meus comandos'));
    container.append(heading);
    if (onOpenWeb) {
      const openWeb = button('Editar frases', onOpenWeb);
      openWeb.classList.add('ev-command-primary');
      heading.append(openWeb);
    }
    if (loading) { container.append(el('p', '', 'Carregando comandos…')); return; }
    if (error) { container.append(el('p', 'ev-mask-error', error), button('Tentar novamente', onRetry)); return; }
    if (source === 'legacy') container.append(el('p', 'ev-mask-message', 'O ditado está usando o catálogo legado. Seus comandos salvos serão usados quando o servidor ativar o catálogo pessoal.'));
    const message = el('p', 'ev-mask-error'); message.setAttribute('role', 'alert'); container.append(message);
    const editor = el('div', 'ev-command-editor'); container.append(editor);
    const edit = (command = {}) => {
      editor.replaceChildren();
      const form = el('form', 'ev-command-form');
      if (command.id) form.dataset.commandId = command.id;
      const field = (title, input) => { const label = el('label', 'ev-command-field', title); label.append(input); form.append(label); return input; };
      const label = field('Nome', el('input')); label.value = command.label || ''; label.required = true; label.maxLength = 200;
      const exam = field('Contexto do exame', el('select'));
      for (const [value, title] of contexts) { const option = el('option', '', title); option.value = value; exam.append(option); }
      exam.value = command.examContextId || 'mama';
      const aliases = el('div', 'ev-command-aliases'); form.append(el('p', '', 'Expressões reconhecidas'), aliases);
      function addAlias(value = '') {
        const row = el('div', 'ev-command-alias-row'), input = el('input');
        input.value = value; input.required = true; input.maxLength = 300; input.setAttribute('aria-label', 'Expressão reconhecida');
        row.append(input, button('Remover expressão', () => row.remove())); aliases.append(row);
      }
      (command.aliases?.length ? command.aliases : ['']).forEach(addAlias);
      form.append(button('Adicionar expressão', () => addAlias()));
      const replacement = field('Texto inserido', el('textarea')); replacement.rows = 9; replacement.required = true; replacement.maxLength = 30000; replacement.value = command.replacement || '';
      const active = field('Ativo', el('input')); active.type = 'checkbox'; active.checked = command.active !== false;
      const submit = el('button', 'ev-mask-retry ev-command-primary', 'Salvar'); submit.type = 'submit';
      const localError = el('p', 'ev-mask-error'); localError.setAttribute('role', 'alert');
      const actions = el('div', 'ev-catalog-actions');
      actions.append(submit, button('Cancelar', () => editor.replaceChildren()));
      form.append(actions, localError);
      form.onsubmit = async event => {
        event.preventDefault(); submit.disabled = true; localError.textContent = '';
        try {
          if (command.active && !active.checked && !confirm('Inativar esta frase?')) return;
          await onSave(command, { label: label.value, examContextId: exam.value, aliases: [...aliases.querySelectorAll('input')].map(n => n.value), replacement: replacement.value, active: active.checked });
        } catch (e) { localError.textContent = e.message; } finally { submit.disabled = false; }
      };
      editor.append(form); label.focus();
    };
    if (onSave) container.insertBefore(button('Novo comando', () => edit()), editor);
    const empty = el('p', 'ev-mask-message', 'Nenhum comando cadastrado para este médico.');
    container.append(empty);
    const search = el('input', 'ev-mask-search'); search.type = 'search'; search.placeholder = 'Buscar por nome ou expressão'; search.setAttribute('aria-label', 'Buscar comandos'); container.append(search);
    const results = el('div', 'ev-mask-results'); container.append(results);
    const draw = () => {
      empty.hidden = commands.length > 0;
      results.replaceChildren();
      for (const command of commands.filter(c => [c.label, ...c.aliases].join(' ').toLocaleLowerCase('pt-BR').includes(search.value.toLocaleLowerCase('pt-BR')))) {
        const card = el(expanded ? 'article' : 'details', 'ev-mask-card'), summary = el(expanded ? 'header' : 'summary', 'ev-mask-summary');
        summary.append(el('strong', '', command.label), el('span', '', `${command.category || command.examContextId} · ${command.active === false ? 'Inativo' : 'Ativo'}`)); card.append(summary);
        const body = el('div', 'ev-mask-card-body');
        if (expanded) {
          body.append(el('p', '', `Expressões: ${command.aliases.join(' · ')}`));
        } else if (command.aliases.length) {
          const group = el('div', 'ev-spoken-command');
          const aliases = el('ul', 'ev-mask-alias-list');
          const help = el('span', 'ev-spoken-command-help', command.active === false
            ? 'Este comando está inativo. Ative-o para usar no ditado.'
            : 'Fale este comando durante o ditado para inserir a frase abaixo.');
          help.id = `ev-spoken-help-${results.childElementCount}`;
          for (const alias of command.aliases) {
            const item = el('li');
            const phrase = el('span', 'ev-spoken-command-phrase', alias);
            phrase.tabIndex = 0;
            phrase.setAttribute('aria-describedby', help.id);
            item.append(phrase);
            aliases.append(item);
          }
          group.append(el('p', 'ev-spoken-command-label', 'O que falar'), aliases, help);
          body.append(group, el('p', 'ev-spoken-command-label', 'Texto inserido'));
        }
        body.append(el('pre', 'ev-mask-replacement', command.replacement));
        if (command.updatedAt) body.append(el('p', '', `Última alteração: ${new Date(command.updatedAt).toLocaleString('pt-BR')}`));
        const actions = el('div', 'ev-catalog-actions');
        if (onSave) {
          actions.append(button('Editar', () => edit(command)), button(command.active ? 'Inativar' : 'Ativar', async event => {
            if (command.active && !confirm('Inativar esta frase?')) return;
            event.currentTarget.disabled = true;
            try { await onSave(command, { active: !command.active }); } catch (e) { message.textContent = e.message; event.target.disabled = false; }
          }));
        }
        if (onDelete && command.id) actions.append(button('Excluir', async event => {
          if (!confirm(`Excluir definitivamente o comando “${command.label}”?`)) return;
          const control = event.currentTarget;
          control.disabled = true;
          message.textContent = '';
          try {
            await onDelete(command);
            commands = commands.filter(entry => entry.id !== command.id);
            if (editor.firstElementChild?.dataset.commandId === command.id) editor.replaceChildren();
            draw();
          } catch (e) { message.textContent = e.message; }
          finally { control.disabled = false; }
        }));
        if (onAudit) actions.append(button('Ver auditoria', async () => {
          try {
            const events = await onAudit(command); const audit = el('div');
            for (const event of events) audit.append(el('p', '', `${new Date(event.createdAt).toLocaleString('pt-BR')} · ${event.action} · Ator: ${event.actorUserId || '—'} · ${JSON.stringify(event.metadata)}`));
            body.querySelector('.ev-command-audit')?.remove(); audit.className = 'ev-command-audit'; body.append(audit);
          } catch (e) { message.textContent = e.message; }
        }));
        if (actions.childElementCount) body.append(actions);
        card.append(body); results.append(card);
      }
    };
    search.oninput = draw; draw();
  }
  EV.MedicalCommandCatalog = Object.freeze({ render });
})();
