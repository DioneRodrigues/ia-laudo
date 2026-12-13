// Perfil de IA, vocabulário individual e versões de prompt.
(() => {
  const { el, button, field, submit, panel, empty, activeBadge, format } = EdenUI;

  async function profilePanel(container, { doctorId, request, isCurrent }) {
    const { profile } = await request(`/admin/users/${doctorId}/ai-profile`);
    if (!isCurrent()) return;
    const form = el('form.form');
    const context = field(form, 'Contexto de transcrição', 'context', { type: 'textarea', rows: 6, maxLength: 5000, value: profile.transcriptionContext, hint: 'Especialidade, tipos de exame e siglas do dia a dia.' });
    const speech = field(form, 'Padrões de fala / observações', 'speech', { type: 'textarea', rows: 6, maxLength: 5000, value: profile.speechNotes, hint: 'Ex.: em tireoide, usa LD para lobo direito.' });
    const active = field(form, 'Aplicar perfil', 'active', { type: 'checkbox', checked: profile.active });
    const message = el('p.success-message', { role: 'status' });
    submit(form, 'Salvar perfil de IA', async () => {
      message.textContent = '';
      await request(`/admin/users/${doctorId}/ai-profile`, 'PATCH', { transcriptionContext: context.value, speechNotes: speech.value, active: active.checked });
      if (isCurrent()) message.textContent = 'Perfil salvo.';
    }, message);
    container.append(panel('Perfil de IA', { text: 'Descreva somente hábitos do profissional. Não inclua pacientes, CPF ou prontuário. Estas informações não substituem as regras globais de segurança.', className: 'narrow' }, form));
  }

  async function vocabularyPanel(container, { doctorId, request, isCurrent }) {
    const load = async () => (await request(`/admin/users/${doctorId}/vocabulary`)).terms;
    let terms = await load(), editing = null;
    if (!isCurrent()) return;
    const form = el('form.form.inline-form'), list = el('ul.term-list'), error = el('p.error-message', { role: 'alert' });
    const input = field(form, 'Termo', 'term', { required: true, maxLength: 200, placeholder: 'Ex.: hipoecogênico' });
    const save = el('button.btn.btn-primary', { type: 'submit' }, 'Adicionar termo');
    const cancel = el('button.btn.btn-secondary', { type: 'button', hidden: true }, 'Cancelar edição');
    const edit = term => {
      editing = term;
      input.value = term?.term || '';
      save.textContent = term ? 'Salvar termo' : 'Adicionar termo';
      cancel.hidden = !term;
      input.focus();
    };
    cancel.onclick = () => edit(null);
    form.append(save, cancel);
    const draw = () => list.replaceChildren(...(terms.length ? terms.map(term => el('li',
      el('span.term', el('strong', term.term), el('span.sr-only', ' · '), activeBadge(term.active)),
      EdenUI.actions(button('Editar termo', () => edit(term), { style: 'ghost' }), button(term.active ? 'Inativar termo' : 'Ativar termo', async () => {
        await request(`/admin/vocabulary/${term.id}`, 'PATCH', { active: !term.active });
        await refresh();
      }, { style: 'ghost' })))) : [el('li', empty('Nenhum termo cadastrado', 'Inclua nomes e siglas que a transcrição costuma errar.', null, 'phrases'))]));
    async function refresh() {
      const next = await load();
      if (!isCurrent()) return;
      terms = next;
      draw();
    }
    form.onsubmit = async event => {
      event.preventDefault();
      save.disabled = true;
      error.textContent = '';
      try {
        await request(editing ? `/admin/vocabulary/${editing.id}` : `/admin/users/${doctorId}/vocabulary`, editing ? 'PATCH' : 'POST', { term: input.value });
        edit(null);
        await refresh();
      } catch (failure) { if (isCurrent()) error.textContent = failure.message; }
      finally { save.disabled = false; }
    };
    draw();
    container.append(panel('Vocabulário personalizado', { text: 'Termos difíceis, abreviações e expressões frequentes deste médico.', className: 'narrow' }, form, error, list));
  }

  async function promptsPanel(container, { request, isCurrent }) {
    const bar = el('div.filters'), status = el('div.prompt-active'), versions = el('div.version-list');
    const key = field(bar, 'Prompt', 'prompt', { choices: [['transcription.base', 'Transcrição'], ['clinical_filter.base', 'Filtro clínico']] });
    const draft = el('form.form', { hidden: true });
    const name = field(draft, 'Nome da nova versão', 'version-name', { required: true, maxLength: 200 });
    const content = field(draft, 'Conteúdo da nova versão', 'version-content', { type: 'textarea', rows: 14, maxLength: 30000, required: true });
    content.classList.add('code-input');
    let revision = 0, draftKey;
    const edit = version => {
      draftKey = key.value;
      name.value = version?.name || draftKey;
      content.value = version?.content || '';
      draftPanel.hidden = draft.hidden = false;
      draftPanel.scrollIntoView({ block: 'nearest' });
      content.focus();
    };
    const closeDraft = () => { draftPanel.hidden = draft.hidden = true; };
    submit(draft, 'Salvar nova versão (inativa)', async () => {
      await request(`/admin/prompts/${draftKey}/versions`, 'POST', { name: name.value, content: content.value });
      await load();
    }, el('button.btn.btn-secondary', { type: 'button', onclick: closeDraft }, 'Cancelar nova versão'));
    const draftPanel = panel('Rascunho', { text: 'A versão é salva inativa. Ative quando estiver pronta para uso.' }, draft);
    draftPanel.hidden = true;

    function versionCard(version, index) {
      const card = el('details.version', el('summary', `v${version.version} · ${version.active ? 'Ativa' : 'Inativa'}`));
      // A mais recente costuma ser o rascunho à espera de ativação.
      card.open = version.active || index === 0;
      const tools = EdenUI.actions(button('Nova versão baseada nesta', () => edit(version)));
      card.append(el('p.hint', `Criada em ${format.date(version.createdAt)} · Por: ${version.createdBy || 'Bootstrap'}`), el('pre', version.content), tools);
      if (!version.active) tools.append(button('Ativar versão', () => {
        card.querySelector('[role="alertdialog"]')?.remove();
        const notice = el('div.inline-confirm', { role: 'alertdialog', 'aria-label': 'Confirmar ativação' });
        notice.append(el('p', 'Esta alteração afetará as novas transcrições.'), EdenUI.actions(
          button('Ativar', async () => {
            await request(`/admin/prompts/${key.value}/versions/${version.version}/activate`, 'POST');
            await load();
          }, { style: 'primary' }), button('Cancelar', () => notice.remove())));
        card.append(notice);
      }));
      return card;
    }
    async function load() {
      const current = ++revision;
      const data = await request(`/admin/prompts/${key.value}/versions`);
      if (!isCurrent() || current !== revision) return;
      closeDraft();
      const active = data.versions.find(version => version.active);
      status.replaceChildren(el('p', active ? `Versão ativa: v${active.version} · Ativada em ${format.date(active.activatedAt)} · Por: ${active.activatedBy || 'Bootstrap'}`
        : 'Sem versão ativa. O sistema utiliza o prompt legado.'), button('Nova versão', () => edit(active), { style: 'primary', glyph: 'plus' }));
      versions.replaceChildren(...(data.versions.length ? data.versions.map(versionCard) : [empty('Nenhuma versão cadastrada', 'Crie a primeira versão para controlar este prompt pelo painel.', null, 'spark')]));
    }
    key.onchange = () => load().catch(error => EdenUI.toast(error.message));
    container.append(bar, status, draftPanel, versions);
    await load();
  }

  function render(container, options) {
    if (!options.doctorId) return promptsPanel(container, options);
    return options.view === 'vocabulary' ? vocabularyPanel(container, options) : profilePanel(container, options);
  }
  globalThis.EdenAdminAi = Object.freeze({ render });
})();
