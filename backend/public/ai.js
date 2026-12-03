(() => {
  const el = (tag, text) => { const n = document.createElement(tag); if (text != null) n.textContent = text; return n; };
  function button(title, action) { const n = el('button', title); n.type = 'button'; n.className = 'quiet-button'; n.onclick = action; return n; }
  function field(form, title, tag = 'input') { const label = el('label', title), input = el(tag); label.className = 'ev-command-field'; label.append(input); form.append(label); return input; }
  function section(parent, title) { const details = el('details'), summary = el('summary', title); details.className = 'ev-command-form'; details.open = true; details.append(summary); parent.append(details); return details; }
  function panel(parent, title) {
    const section = el('section');
    section.className = 'ev-command-form';
    section.append(el('h2', title));
    parent.append(section);
    return section;
  }
  async function render(container, { doctorId, request, isCurrent, view }) {
    const [profileData, vocabularyData] = doctorId ? await Promise.all([request(`/admin/users/${doctorId}/ai-profile`), request(`/admin/users/${doctorId}/vocabulary`)]) : [{ profile: { transcriptionContext: '', speechNotes: '', active: false } }, { terms: [] }];
    if (!isCurrent()) return;
    container.replaceChildren();
    const message = el('p'); message.setAttribute('role', 'alert'); container.append(message);
    const safe = fn => async event => {
      if (!isCurrent()) return;
      const target = event?.currentTarget; if (target?.tagName === 'BUTTON') target.disabled = true;
      message.textContent = '';
      try { await fn(event); } catch (e) { if (isCurrent()) message.textContent = e.message; }
      finally { if (target) target.disabled = false; }
    };
    const profileSection = panel(container, 'Perfil de IA'); profileSection.hidden = !doctorId;
    profileSection.append(el('p', 'Descreva somente hábitos do profissional. Não inclua pacientes, CPF ou prontuário. Estas informações não substituem as regras globais de segurança.'));
    const profileForm = el('form'); profileForm.className = 'ev-command-form';
    const context = field(profileForm, 'Contexto de transcrição', 'textarea'); context.rows = 6; context.maxLength = 5000;
    const speech = field(profileForm, 'Padrões de fala / observações', 'textarea'); speech.rows = 6; speech.maxLength = 5000;
    const active = field(profileForm, 'Aplicar perfil'); active.type = 'checkbox';
    const profile = profileData.profile; context.value = profile.transcriptionContext; speech.value = profile.speechNotes; active.checked = profile.active;
    const submit = el('button', 'Salvar perfil de IA'); submit.type = 'submit'; profileForm.append(submit);
    profileForm.onsubmit = safe(async event => { event.preventDefault(); submit.disabled = true;
      try { await request(`/admin/users/${doctorId}/ai-profile`, 'PATCH', { transcriptionContext: context.value, speechNotes: speech.value, active: active.checked }); if (isCurrent()) message.textContent = 'Perfil salvo.'; }
      finally { submit.disabled = false; }
    }); profileSection.append(profileForm);
    const vocabulary = panel(container, 'Vocabulário personalizado'); vocabulary.hidden = !doctorId;
    const terms = el('div'), editor = el('form'); editor.className = 'ev-command-form';
    const termInput = field(editor, 'Termo'); termInput.required = true; termInput.maxLength = 200;
    const saveTerm = el('button', 'Adicionar termo'); saveTerm.type = 'submit'; editor.append(saveTerm); let editing = null;
    editor.append(button('Cancelar edição', () => { editing = null; termInput.value = ''; saveTerm.textContent = 'Adicionar termo'; }));
    vocabulary.append(editor, terms);
    let list = vocabularyData.terms;
    const drawTerms = () => {
      terms.replaceChildren();
      for (const term of list) {
        const row = el('div'); row.className = 'ev-command-alias-row';
        row.append(el('span', `${term.term} · ${term.active ? 'Ativo' : 'Inativo'}`), button('Editar termo', () => { editing = term; termInput.value = term.term; saveTerm.textContent = 'Salvar termo'; termInput.focus(); }),
          button(term.active ? 'Inativar termo' : 'Ativar termo', safe(async () => {
            await request(`/admin/vocabulary/${term.id}`, 'PATCH', { active: !term.active }); await refreshTerms();
          }))); terms.append(row);
      }
    };
    async function refreshTerms() { const data = await request(`/admin/users/${doctorId}/vocabulary`); if (!isCurrent()) return; list = data.terms; drawTerms(); }
    editor.onsubmit = safe(async event => { event.preventDefault(); saveTerm.disabled = true;
      try { await request(editing ? `/admin/vocabulary/${editing.id}` : `/admin/users/${doctorId}/vocabulary`, editing ? 'PATCH' : 'POST', { term: termInput.value });
        editing = null; termInput.value = ''; saveTerm.textContent = 'Adicionar termo'; await refreshTerms();
      } finally { saveTerm.disabled = false; }
    }); drawTerms();
    if (doctorId) {
      for (const child of Array.from(container.children)) {
        if (child.tagName === 'SECTION') child.hidden = child.querySelector('h2').textContent !== view;
      }
      return;
    }
    const prompts = panel(container, 'Versões dos prompts');
    const keySelect = field(prompts, 'Prompt', 'select');
    for (const [key, label] of [['transcription.base', 'Transcrição'], ['clinical_filter.base', 'Filtro clínico']]) { const o = el('option', label); o.value = key; keySelect.append(o); }
    const listVersions = el('div'), draft = el('form'); draft.className = 'ev-command-form'; draft.hidden = true;
    const name = field(draft, 'Nome da nova versão'); name.required = true; name.maxLength = 200;
    const content = field(draft, 'Conteúdo da nova versão', 'textarea'); content.rows = 14; content.maxLength = 30000; content.required = true;
    const savePrompt = el('button', 'Salvar nova versão (inativa)'); savePrompt.type = 'submit'; draft.append(savePrompt, button('Cancelar nova versão', () => { draft.hidden = true; }));
    prompts.append(listVersions, draft);
    let versionRequest = 0, draftKey;
    async function loadVersions() {
      const revision = ++versionRequest, key = keySelect.value;
      const data = await request(`/admin/prompts/${key}/versions`);
      if (!isCurrent() || revision !== versionRequest) return;
      listVersions.replaceChildren(); draft.hidden = true;
      const edit = version => { draftKey = key; name.value = version?.name || key; content.value = version?.content || ''; draft.hidden = false; content.focus(); };
      const current = data.versions.find(v => v.active);
      listVersions.append(el('p', current ? `Versão ativa: v${current.version} · Ativada em: ${new Date(current.activatedAt).toLocaleString('pt-BR')} · Por: ${current.activatedBy || 'Bootstrap'}` : 'Sem versão ativa. Runtime utiliza fallback legado.'), button('Nova versão', () => edit(current)));
      for (const version of data.versions) {
        const row = section(listVersions, `v${version.version} · ${version.active ? 'Ativa' : 'Inativa'}`);
        row.append(el('p', `Criada em: ${new Date(version.createdAt).toLocaleString('pt-BR')} · Por: ${version.createdBy || 'Bootstrap'}`), el('pre', version.content), button('Nova versão baseada nesta', () => edit(version)));
        if (!version.active) row.append(button('Ativar versão', () => {
          const confirmation = el('div'); confirmation.setAttribute('role', 'alertdialog');
          confirmation.append(el('p', 'Esta alteração afetará as novas transcrições.'), button('Cancelar', () => confirmation.remove()),
            button('Ativar', safe(async () => { await request(`/admin/prompts/${key}/versions/${version.version}/activate`, 'POST'); await loadVersions(); })));
          row.append(confirmation);
        }));
      }
    }
    draft.onsubmit = safe(async event => { event.preventDefault(); savePrompt.disabled = true;
      try { await request(`/admin/prompts/${draftKey}/versions`, 'POST', { name: name.value, content: content.value }); await loadVersions(); }
      finally { savePrompt.disabled = false; }
    }); keySelect.onchange = safe(loadVersions); await loadVersions();
  }
  globalThis.EdenAdminAi = { render };
})();
