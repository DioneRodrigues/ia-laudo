(() => {
  const EV = globalThis.EdenVoice;
  // Ícones vetoriais locais; os textos vindos do backend nunca entram em HTML.
  const paths = {
    mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/>',
    pause: '<path d="M9 5v14M15 5v14"/>',
    resume: '<path d="m8 4 12 8-12 8Z"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    send: '<path d="m22 2-7 20-4-9-9-4 20-7ZM22 2 11 13"/>',
    trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M9.9 5.2A10 10 0 0 1 12 5c6.4 0 10 7 10 7a18 18 0 0 1-3 3.8M6.2 6.3A17 17 0 0 0 2 12s3.6 7 10 7a10 10 0 0 0 5-1.3M9.9 9.9a3 3 0 0 0 4.2 4.2M3 3l18 18"/>',
    file: '<path d="M14 2H5v20h14V7l-5-5ZM14 2v6h5M8 12h8M8 16h6"/>',
  };
  const icon = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.mic}</svg>`;
  const WAVE_BARS = 48;
  // Onda decorativa da entrada: contorno de uma frase falada, em porcentagem da altura.
  const BRAND_WAVE = [10, 18, 34, 58, 42, 74, 96, 66, 48, 80, 56, 30, 44, 22, 12, 28, 52, 70, 46, 60, 36, 20, 26, 12];
  EV.createUI = (handlers) => {
    const root = document.createElement('section');
    root.id = 'eden-voice-transcriber-root';
    root.setAttribute('aria-label', 'Ditado médico da Clínica da Mama');
    root.innerHTML = `
      <button type="button" class="ev-reopen" hidden>${icon('mic')}<span>Abrir ditado da Mama</span></button>
      <div class="ev-panel">
        <header class="ev-header">
          <img class="ev-logo" alt="Clínica da Mama" width="300" height="170">
          <div class="ev-account" hidden><span class="ev-greeting"></span><strong class="ev-user-name"></strong></div>
          <button type="button" class="ev-logout" hidden>Sair</button>
          <button type="button" class="ev-close" aria-label="Fechar painel e acessar o editor Eden" title="Fechar e acessar o editor">${icon('close')}</button>
        </header>
        <p class="ev-offline" role="status" hidden>Sem conexão. Áudio será preservado localmente.</p>
        <section class="ev-auth-view">
          <div class="ev-auth-brand">
            <img class="ev-auth-logo" alt="Clínica da Mama" width="304" height="169">
            <p class="ev-auth-tagline">Seu laudo, na sua voz.</p>
            <div class="ev-auth-wave" aria-hidden="true">${BRAND_WAVE.map(height => `<i style="height:${height}%"></i>`).join('')}</div>
          </div>
          <div class="ev-auth-main">
            <h2 class="ev-auth-title">Eden Voice</h2>
            <p class="ev-auth-status" role="status">Carregando Eden Voice...</p>
            <p class="ev-auth-preserved" hidden>Seu áudio foi preservado. Entre novamente para continuar o processamento.</p>
            <form class="ev-login-form" hidden autocomplete="off">
              <label>Login<input class="ev-login" type="text" required maxlength="200" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
              <div class="ev-password-field">
                <label>Senha<input class="ev-password" type="password" required maxlength="1024" autocomplete="off"></label>
                <button type="button" class="ev-password-toggle"></button>
              </div>
              <button class="ev-primary ev-login-submit" type="submit">Entrar</button>
            </form>
            <button type="button" class="ev-secondary ev-auth-retry" hidden>Tentar conexão novamente</button>
          </div>
        </section>
        <div class="ev-clinical" hidden>
        <nav class="ev-tabs" role="tablist" aria-label="Seções do Eden Voice">
          <button type="button" class="ev-tab" role="tab" id="ev-tab-dictation" aria-controls="ev-view-dictation" aria-selected="true">Ditado</button>
          <button type="button" class="ev-tab" role="tab" id="ev-tab-masks" aria-controls="ev-view-masks" aria-selected="false">Meus comandos</button>
          <button type="button" class="ev-tab" role="tab" id="ev-tab-history" aria-controls="ev-view-history" aria-selected="false">Histórico</button>
        </nav>
        <button type="button" class="ev-pending" hidden></button>
        <section class="ev-history-view" id="ev-view-history" role="tabpanel" aria-labelledby="ev-tab-history" hidden aria-label="Histórico local de transcrições"><div class="ev-history-content"></div></section>
        <section class="ev-mask-view" id="ev-view-masks" role="tabpanel" aria-labelledby="ev-tab-masks" hidden aria-label="Meus comandos médicos"><div class="ev-mask-content"></div></section>
        <div class="ev-body" id="ev-view-dictation" role="tabpanel" aria-labelledby="ev-tab-dictation">
          <div class="ev-session">
            <div class="ev-state-icon" hidden></div>
            <div class="ev-session-copy"><div class="ev-status-row"><span class="ev-record-dot" aria-hidden="true"></span><h2 class="ev-status" role="status" aria-live="polite"></h2></div><p class="ev-hint"></p></div>
            <output class="ev-timer" aria-label="Tempo de gravação">00:00</output>
          </div>
          <div class="ev-processing" hidden>
            <div class="ev-processing-track" aria-hidden="true"></div>
            <p class="ev-processing-description"></p>
          </div>
          <div class="ev-capture">
            <div class="ev-wave" aria-hidden="true">${'<i></i>'.repeat(WAVE_BARS)}</div>
            <p class="ev-microphone-level" role="status" hidden></p>
          </div>
          <p class="ev-error" role="alert" hidden></p>
          <p class="ev-exam-warning" role="status" hidden></p>
          <iframe class="ev-local-player" title="Ouvir gravação salva" hidden></iframe><a class="ev-local-player-link" target="_blank" rel="noopener" hidden>Ouvir áudio em nova aba</a>
          <section class="ev-command-section" hidden aria-label="Comandos médicos expandidos">
            <p class="ev-medical-commands" role="status"></p>
            <ul class="ev-command-list"></ul>
          </section>
          <p class="ev-no-commands" hidden>Nenhum comando médico identificado neste ditado.</p>
          <div class="ev-recovery" hidden><label>Transcrição para cópia manual<textarea readonly rows="4"></textarea></label></div>
        </div>
        <div class="ev-bottom"><div class="ev-actions"></div><p class="ev-replace-note">Ao transcrever, o novo ditado substitui o texto do campo Eden.</p></div>
        </div>
      </div>`;
    const get = (selector) => root.querySelector(selector);
    const waveBars = [...root.querySelectorAll('.ev-wave i')];
    let waveLevels = [];
    // Cada barra é uma leitura do microfone; a mais recente entra pela direita.
    const drawWave = () => {
      const offset = WAVE_BARS - waveLevels.length;
      for (const [index, bar] of waveBars.entries()) bar.style.transform = `scaleY(${(waveLevels[index - offset] ?? 0.06).toFixed(3)})`;
    };
    const resetWave = () => { waveLevels = []; drawWave(); };
    resetWave();
    const logoURL = globalThis.chrome?.runtime?.getURL?.('assets/clinicadamama-logo.png');
    for (const logo of root.querySelectorAll('.ev-logo, .ev-auth-logo')) {
      if (logoURL) logo.src = logoURL;
      else logo.hidden = true;
    }
    let authAllowed = false, authBusy = false;
    let editor, saved, closed = false, frame, activeView = 'dictation', reservedHeight = 380;
    const resize = new ResizeObserver(() => schedulePosition());
    const restore = () => {
      resize.disconnect();
      if (!editor || !saved) return;
      for (const [name, value, priority] of saved.styles) {
        if (value) editor.style.setProperty(name, value, priority);
        else editor.style.removeProperty(name);
      }
      if (saved.tabindex === null) editor.removeAttribute('tabindex');
      else editor.setAttribute('tabindex', saved.tabindex);
      editor.removeAttribute('data-eden-voice-covered');
      saved = null;
    };
    const cover = () => {
      if (!editor || closed || saved) return;
      saved = {
        styles: ['min-height'].map((name) => [name, editor.style.getPropertyValue(name), editor.style.getPropertyPriority(name)]),
        tabindex: editor.getAttribute('tabindex'),
      };
      // Reserva espaço sem inserir nós no documento controlado pelo ProseMirror.
      editor.style.setProperty('min-height', `${reservedHeight}px`);
      editor.setAttribute('tabindex', '-1');
      editor.setAttribute('data-eden-voice-covered', 'true');
      resize.observe(editor);
    };
    const position = () => {
      frame = null;
      if (!editor?.isConnected || !editor.getClientRects().length) { root.hidden = true; return; }
      const rect = editor.getBoundingClientRect();
      root.hidden = rect.width <= 0 || rect.bottom <= 0 || rect.top >= window.innerHeight;
      if (root.hidden) return;
      const left = Math.max(0, rect.left);
      const width = Math.max(0, Math.min(rect.right, window.innerWidth) - left);
      const top = closed ? Math.max(4, rect.top - 40) : Math.max(0, rect.top);
      const height = Math.max(0, Math.min(rect.bottom, window.innerHeight) - top);
      const values = { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: closed ? '36px' : `${height}px` };
      for (const [name, value] of Object.entries(values)) if (root.style[name] !== value) root.style[name] = value;
      root.classList.toggle('ev-narrow', width < 400);
    };
    function schedulePosition() {
      if (!frame) frame = requestAnimationFrame(position);
    }
    const setClosed = (value) => {
      closed = value;
      root.classList.toggle('ev-closed', closed);
      get('.ev-panel').hidden = closed;
      get('.ev-reopen').hidden = !closed;
      if (closed) { restore(); if (editor) resize.observe(editor); editor?.focus({ preventScroll: true }); }
      else { cover(); get('.ev-close').focus({ preventScroll: true }); }
      position();
    };
    const showPassword = (visible) => {
      const toggle = get('.ev-password-toggle');
      get('.ev-password').type = visible ? 'text' : 'password';
      toggle.innerHTML = icon(visible ? 'eyeOff' : 'eye');
      toggle.title = visible ? 'Ocultar senha' : 'Mostrar senha';
      toggle.setAttribute('aria-label', toggle.title);
    };
    showPassword(false);
    get('.ev-password-toggle').onclick = () => {
      showPassword(get('.ev-password').type === 'password');
      get('.ev-password').focus({ preventScroll: true });
    };
    get('.ev-login-form').onsubmit = async event => {
      event.preventDefault();
      if (authBusy) return;
      authBusy = true;
      const button = get('.ev-login-submit'); button.disabled = true; button.textContent = 'Entrando...'; button.setAttribute('aria-busy', 'true');
      const password = get('.ev-password').value;
      get('.ev-password').value = ''; showPassword(false);
      try { await handlers.login(get('.ev-login').value, password); }
      finally { authBusy = false; button.disabled = false; button.textContent = 'Entrar'; button.removeAttribute('aria-busy'); get('.ev-password').value = ''; }
    };
    get('.ev-auth-retry').onclick = () => handlers.validateSession();
    get('.ev-logout').onclick = () => handlers.logout();
    get('.ev-pending').onclick = () => { void handlers.history(); };
    get('.ev-close').onclick = () => { void handlers.close(); };
    const activateView = (view) => {
      if (view !== 'history') EV.Monitoring?.releasePlayers();
      activeView = view;
      for (const tab of root.querySelectorAll('.ev-tab')) tab.setAttribute('aria-selected', String(tab.id === `ev-tab-${view}`));
      get('.ev-body').hidden = view !== 'dictation';
      get('.ev-bottom').hidden = view !== 'dictation';
      get('.ev-history-view').hidden = view !== 'history';
      get('.ev-mask-view').hidden = view !== 'masks';
      schedulePosition();
    };
    get('#ev-tab-dictation').onclick = () => { reservedHeight = 480; if (saved && editor) editor.style.minHeight = `${reservedHeight}px`; activateView('dictation'); };
    get('#ev-tab-history').onclick = () => { void handlers.history(); };
    get('#ev-tab-masks').onclick = () => { void handlers.commands(); };
    get('.ev-reopen').onclick = () => setClosed(false);
    window.addEventListener('resize', schedulePosition);
    window.addEventListener('scroll', schedulePosition, true);
    document.body.append(root);
    EV.Logger?.info('Interface criada');
    return {
      root,
      auth(snapshot, preserved = false) {
        authAllowed = ['authenticated', 'offline'].includes(snapshot.state) && EV.Auth.canUseDictation(snapshot.user);
        root.classList.toggle('ev-signed-out', !authAllowed);
        root.classList.toggle('ev-auth-loading', snapshot.state === 'initializing');
        get('.ev-auth-view').hidden = authAllowed;
        get('.ev-clinical').hidden = !authAllowed;
        get('.ev-account').hidden = !authAllowed;
        get('.ev-logout').hidden = !authAllowed;
        const name = authAllowed ? snapshot.user.name.trim() : '';
        const doctor = authAllowed && snapshot.user.role === 'DOCTOR';
        const titled = /^dr(?:a)?\.?(?:\s|$)/i.test(name);
        const greeting = doctor && /^dra\.?(?:\s|$)/i.test(name) ? 'Bem-vinda' : 'Bem-vindo';
        get('.ev-greeting').textContent = name ? `${greeting},` : '';
        get('.ev-user-name').textContent = name ? `${doctor && !titled ? 'Dr. ' : ''}${name}` : '';
        get('.ev-offline').hidden = snapshot.state !== 'offline';
        get('.ev-auth-status').textContent = snapshot.state === 'initializing' ? 'Carregando Eden Voice...'
          : snapshot.code ? EV.Auth.message(snapshot.code) : 'Acesse sua conta para continuar.';
        get('.ev-auth-status').classList.toggle('ev-auth-failed', snapshot.state !== 'initializing' && !!snapshot.code);
        get('.ev-login-form').hidden = snapshot.state !== 'unauthenticated';
        get('.ev-auth-retry').hidden = !['offline', 'error'].includes(snapshot.state);
        get('.ev-auth-preserved').hidden = !preserved || snapshot.state === 'initializing' || authAllowed;
        if (!authAllowed) {
          // O aviso de áudio preservado não pode empurrar o botão Entrar para fora da área visível.
          reservedHeight = preserved ? 550 : 480;
          if (saved && editor.style.minHeight !== `${reservedHeight}px`) editor.style.minHeight = `${reservedHeight}px`;
          get('.ev-password').value = ''; showPassword(false);
          get('textarea').value = '';
          get('.ev-command-list').replaceChildren();
          get('.ev-history-content').replaceChildren();
          get('.ev-mask-content').replaceChildren();
          get('.ev-local-player').removeAttribute('src');
          EV.Monitoring?.releasePlayers();
          activateView('dictation');
        }
        schedulePosition();
      },
      pending(count) { const badge = get('.ev-pending'); badge.hidden = !count; badge.textContent = count === 1 ? '1 gravação aguarda processamento. Ver no histórico' : `${count} gravações aguardam processamento. Ver no histórico`; },
      attach(target) {
        if (!root.isConnected) document.body?.append(root);
        if (target !== editor) {
          restore(); editor = target;
          if (editor) { cover(); resize.observe(editor); }
        }
        cover();
        position();
      },
      close: () => setClosed(true),
      open: () => { if (closed) setClosed(false); },
      showHistory() {
        reservedHeight = Math.min(Math.max(window.innerHeight - 24, 420), 760);
        if (saved && editor) editor.style.minHeight = `${reservedHeight}px`;
        activateView('history');
      },
      hideHistory() {
        reservedHeight = 480;
        if (saved && editor) editor.style.minHeight = `${reservedHeight}px`;
        activateView('dictation');
      },
      showCommands() {
        reservedHeight = Math.min(Math.max(window.innerHeight - 24, 420), 760);
        if (saved && editor) editor.style.minHeight = `${reservedHeight}px`;
        activateView('masks');
      },
      isHistoryVisible: () => activeView === 'history' && !closed,
      historyContent: () => get('.ev-history-content'),
      commandsContent: () => get('.ev-mask-content'),
      suspend() { EV.Monitoring?.releasePlayers(); restore(); root.hidden = true; },
      time(seconds) {
        const hours = Math.floor(seconds / 3600);
        get('.ev-timer').textContent = [...(hours ? [hours] : []), Math.floor(seconds / 60) % 60, seconds % 60]
          .map((n) => String(n).padStart(2, '0')).join(':');
      },
      microphoneLevel(level) {
        // Raiz quadrada aproxima a percepção de volume e evita que a fala baixa suma do desenho.
        waveLevels = [...waveLevels, Math.max(0.06, Math.min(1, Math.sqrt((level.muted ? 0 : level.rms || 0) * 6)))].slice(-WAVE_BARS);
        drawWave();
        get('.ev-microphone-level').classList.toggle('ev-microphone-alert', !!(level.muted || level.silent || level.unavailable));
        get('.ev-microphone-level').textContent = level.muted ? 'Microfone sem sinal de áudio. Verifique se está conectado, ativado e sem mudo.' : level.unavailable ? 'Medidor de áudio indisponível.' : level.silent ? 'Não estamos detectando som no microfone.' : 'Microfone ativo';
      },
      render({ state, progressStage, error = '', recordingId, errorCode, verifyExam, text = '', medicalCommandCount = 0, medicalCommands = [], exam }) {
        if (!authAllowed || activeView !== 'dictation') return;
        const unknownExam = exam?.resolution && !exam.contextId;
        // Dá espaço para ler expansões e avisos sem ocultar as ações; listas longas ainda rolam.
        reservedHeight = medicalCommandCount > 0 || text || error || state === 'ready' && unknownExam ? 480 : 380;
        if (saved && editor.style.minHeight !== `${reservedHeight}px`) editor.style.minHeight = `${reservedHeight}px`;
        const titles = { filtered: 'Nenhum trecho destinado ao laudo', idle: 'Pronto para gravar', requesting: 'Aguardando microfone…', recording: 'Gravando', paused: 'Gravação pausada', stopping: 'Finalizando…', ready: 'Gravação concluída', transcribing: 'Transcrevendo… Aguarde', success: 'Texto inserido no Eden', recovery: 'Transcrição recebida', error: 'Não foi possível concluir', submitting: 'Texto inserido. Enviando ao Eden…', sent: 'Comando enviado ao Eden' };
        const hints = { filtered: 'Nada foi inserido. A transcrição original está no histórico.', idle: 'Inicie o ditado e fale no seu ritmo.', requesting: 'Autorize o microfone para começar.', recording: 'Sua voz está sendo gravada pela extensão.', paused: 'A captura está pausada. Retome para continuar o mesmo ditado.', stopping: 'Preparando seu áudio.', ready: 'Ouça o áudio ou transcreva para continuar.', transcribing: 'Convertendo o áudio e expandindo os comandos médicos.', success: 'O campo Eden recebeu o novo ditado.', submitting: 'Aguardando o Eden receber o ditado.', sent: 'Confira o relatório gerado pelo Eden.', recovery: 'Confira o editor. O texto está disponível para cópia.', error: 'Confira a mensagem abaixo antes de tentar novamente.' };
        root.dataset.state = state;
        const stages = {
          preparing: ['Preparando gravação…', 'Conferindo o áudio salvo e a sessão.'],
          transcribing: ['Transcrevendo…', 'O servidor reconhece a fala, verifica comandos médicos e interpreta medidas.'],
          commands_lookup: ['Buscando comandos médicos…', 'Carregando as frases do seu catálogo.'],
          clinical_processing: ['Interpretando valores e comandos…', 'O texto está sendo preparado para o laudo.'],
          identity_revalidation: ['Verificando o exame aberto…', 'O texto preparado está salvo.'],
          inserting: ['Inserindo no Eden…', 'Aplicando o texto ao editor do exame atual.'],
          submitting: ['Texto inserido. Enviando ao Eden…', 'Aguardando o editor receber o comando.'],
          waiting: ['Acompanhando o processamento…', 'Outra aba está cuidando deste áudio. O resultado aparecerá aqui.'],
        };
        const progress = ['transcribing', 'submitting'].includes(state) ? stages[progressStage] || stages.preparing : null;
        const errorPresentation = errorCode && EV.getUserFriendlyError({ code: errorCode });
        get('.ev-status').textContent = progress?.[0] || (state === 'ready' && errorPresentation ? errorPresentation.title : titles[state]);
        get('.ev-hint').hidden = !!progress;
        get('.ev-hint').textContent = progress ? '' : state === 'ready' && errorPresentation ? '' : hints[state];
        get('.ev-processing').hidden = !progress;
        get('.ev-processing-description').textContent = progress?.[1] || '';
        const done = ['success', 'sent'].includes(state);
        get('.ev-state-icon').hidden = !done;
        get('.ev-state-icon').innerHTML = done ? icon('check') : '';
        get('.ev-timer').hidden = !['idle', 'requesting', 'recording', 'paused', 'stopping', 'ready'].includes(state);
        if (['idle', 'requesting'].includes(state)) resetWave();
        get('.ev-capture').hidden = !['idle', 'requesting', 'recording', 'paused', 'stopping'].includes(state);
        // TODO: seleção manual limitada à gravação exige transportar e validar o override
        // no backend; nunca reutilizar a seleção entre ditados ou inferir pela fala.
        get('.ev-exam-warning').hidden = !unknownExam;
        get('.ev-exam-warning').textContent = unknownExam
          ? `Exame não identificado. Nome: ${exam.name || 'não informado'}. Comandos médicos específicos não serão aplicados.` : '';
        get('.ev-command-section').hidden = medicalCommandCount === 0;
        get('.ev-medical-commands').textContent = medicalCommandCount === 1 ? '1 comando médico aplicado' : `${medicalCommandCount} comandos médicos aplicados`;
        const list = get('.ev-command-list');
        list.replaceChildren();
        for (const command of medicalCommands) {
          const item = document.createElement('li');
          const title = document.createElement('strong'); title.textContent = command.label;
          const alias = document.createElement('span'); alias.className = 'ev-alias'; alias.textContent = `Reconhecido: “${command.alias}”`;
          const phrase = document.createElement('p'); phrase.textContent = command.replacement;
          item.append(title, alias, phrase); list.append(item);
        }
        get('.ev-no-commands').hidden = medicalCommandCount > 0 || !['success', 'sent'].includes(state);
        get('.ev-error').textContent = error; get('.ev-error').hidden = !error;
        const audio = get('.ev-local-player'); audio.hidden = state !== 'ready' || !recordingId;
        const playerLink = get('.ev-local-player-link'); playerLink.hidden = audio.hidden;
        const playerURL = state === 'ready' && recordingId ? chrome.runtime.getURL(`storage/player.html?id=${encodeURIComponent(recordingId)}`) : null;
        if (playerURL) playerLink.href = playerURL; else playerLink.removeAttribute('href');
        if (audio.getAttribute('src') !== playerURL) { if (playerURL) audio.src = playerURL; else audio.removeAttribute('src'); }
        get('.ev-microphone-level').hidden = state !== 'recording';
        get('.ev-recovery').hidden = !text;
        get('textarea').value = text;
        get('.ev-replace-note').hidden = !['idle', 'ready'].includes(state);
        const actions = get('.ev-actions'); actions.replaceChildren();
        const buttons = {
          idle: [['Iniciar gravação', 'start', 'mic']], recording: [['Finalizar', 'stop', 'stop'], ['Pausar captura', 'pause', 'pause']],
          paused: [['Retomar captura', 'resume', 'resume'], ['Finalizar', 'stop', 'stop']],
          ready: errorPresentation?.primaryAction === 'record_again' ? [['Gravar novamente', 'recordAgain', 'mic'], ['Manter no histórico', 'reset', 'file']] : [[verifyExam ? 'Verificar exame novamente' : errorCode ? 'Tentar novamente' : 'Transcrever', 'transcribe', 'send'], ['Gravar novamente', 'reset', 'mic'], ['Manter no histórico', 'reset', 'file']],
          filtered: [['Novo ditado', 'reset', 'mic']], success: [['Novo ditado', 'reset', 'mic']], sent: [['Novo ditado', 'reset', 'mic']],
          recovery: [['Novo ditado', 'reset', 'mic']], error: [['Tentar novo ditado', 'reset', 'mic']],
        };
        for (const [index, [label, action, symbol]] of (buttons[state] || []).entries()) {
          const button = document.createElement('button');
          button.type = 'button'; button.className = index ? 'ev-secondary' : 'ev-primary';
          button.innerHTML = icon(symbol);
          const caption = document.createElement('span'); caption.textContent = label; button.append(caption);
          button.onclick = handlers[action]; actions.append(button);
        }
        get('.ev-bottom').hidden = !actions.childElementCount;
        schedulePosition();
      },
    };
  };
})();
