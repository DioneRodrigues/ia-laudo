(() => {
  const EV = globalThis.EdenVoice ||= {};
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  };
  const value = (input) => input || "—";
  const duration = (seconds) => {
    const total = Math.max(0, Math.floor(seconds || 0));
    return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
  };
  const decimal = (number) => Number(number).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
  const describeMeasurement = (item) => {
    const values = item.values || (item.value != null ? [item.value] : []);
    const volume = Number.isFinite(item.volume) ? ` · volume ${decimal(item.volume)} ${item.volumeUnit || 'cm³'}` : '';
    return `${item.structure?.replaceAll('_', ' ') || 'Estrutura não identificada'}: ${values.map(decimal).join(' × ')} ${item.unit || ''}${volume}`.trim();
  };
  const section = (title, content) => {
    const wrapper = element("section", "ev-log-detail-section");
    wrapper.append(element("h4", "", title), content);
    return wrapper;
  };

  function appendHighlightedText(container, text, commands) {
    const source = String(text || "");
    let cursor = 0;
    const matches = [];
    for (const command of commands || []) {
      const detectedText = String(command?.detectedText || "");
      if (!detectedText) continue;
      const start = source.indexOf(detectedText, cursor);
      if (start < 0) continue;
      matches.push({ start, end: start + detectedText.length, command });
      cursor = start + detectedText.length;
    }
    matches.sort((a, b) => a.start - b.start);
    cursor = 0;
    for (const match of matches) {
      if (match.start < cursor) continue;
      container.append(document.createTextNode(source.slice(cursor, match.start)));
      const mark = element("mark", "eden-voice-command-highlight", source.slice(match.start, match.end));
      mark.title = String(match.command.label || "Comando médico");
      container.append(mark, element("span", "ev-command-label", ` → ${match.command.label || "Comando médico"}`));
      cursor = match.end;
    }
    container.append(document.createTextNode(source.slice(cursor)));
  }

  const players = new Map();
  const recordingViews = new WeakMap();
  const icons = {
    play: '<path d="m8 5 11 7-11 7Z"/>', pause: '<path d="M9 5v14M15 5v14"/>',
    retry: '<path d="M20 7v5h-5M4 17v-5h5M6 7a7 7 0 0 1 12-1l2 3M4 15l2 3a7 7 0 0 0 12-1"/>',
    trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/>',
  };
  function button(className, label, icon) {
    const node = element('button', `ev-recording-button ${className}`); node.type = 'button';
    setButton(node, label, icon); return node;
  }
  function setButton(node, label, icon) {
    // Only constant local SVG paths enter innerHTML; labels remain text nodes.
    node.replaceChildren();
    if (icons[icon]) {
      const glyph = element('span', 'ev-button-icon');
      glyph.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[icon]}</svg>`;
      node.append(glyph);
    }
    node.append(element('span', '', label));
  }
  function releasePlayers() {
    for (const player of [...players.values()]) player.dispose();
  }
  window.addEventListener('pagehide', releasePlayers);

  function createPlayer(id) {
    const listen = button('ev-recording-listen', 'Ouvir áudio', 'play');
    const panel = element('div', 'ev-audio-player'); panel.hidden = true;
    const heading = element('div', 'ev-audio-heading');
    const message = element('span', 'ev-audio-message'); message.setAttribute('role', 'status');
    const close = button('ev-audio-close', 'Fechar áudio');
    const playerURL = chrome.runtime.getURL(`storage/player.html?id=${encodeURIComponent(id)}`);
    const external = element('a', '', 'Abrir em nova aba'); external.href = playerURL; external.target = '_blank'; external.rel = 'noopener';
    heading.append(message, close, external);
    const frame = element('iframe', 'ev-audio-extension-player');
    frame.title = 'Player local protegido da extensão'; frame.allow = 'autoplay';
    panel.append(heading, frame);
    let timeout;
    const origin = new URL(chrome.runtime.getURL('')).origin;
    const receive = event => {
      if (event.source !== frame.contentWindow || event.origin !== origin || event.data?.type !== 'eden-audio-player') return;
      const labels = { ready: 'Áudio carregado. Use os controles para reproduzir.', playing: 'Reproduzindo áudio salvo', paused: 'Áudio pausado', ended: 'Reprodução concluída', error: 'Não foi possível reproduzir este áudio. O original continua salvo.' };
      if (!labels[event.data.state]) return;
      clearTimeout(timeout); message.textContent = labels[event.data.state];
      panel.classList.toggle('ev-audio-error', event.data.state === 'error');
    };
    function dispose() {
      clearTimeout(timeout); window.removeEventListener('message', receive);
      frame.removeAttribute('src'); panel.hidden = true; listen.hidden = false;
      panel.classList.remove('ev-audio-error'); players.delete(id);
    }
    const player = { dispose, listen, panel };
    close.onclick = dispose;
    listen.onclick = async () => {
      for (const [otherId, other] of players) if (otherId !== id) other.dispose();
      window.addEventListener('message', receive); players.set(id, player);
      clearTimeout(timeout); panel.hidden = false; listen.hidden = true;
      message.textContent = 'Abrindo o reprodutor local da extensão…';
      frame.src = playerURL;
      timeout = setTimeout(() => {
        message.textContent = 'O player não carregou. Use “Abrir em nova aba”. O áudio continua salvo.';
        panel.classList.add('ev-audio-error'); listen.hidden = false;
      }, 12000);
    };
    return player;
  }

  function createRecordingView(id) {
    let row, handlers, acting = false;
    const card = element('section', 'ev-history-card ev-recording-card'); card.dataset.recordingId = id;
    const header = element('div', 'ev-recording-header');
    const date = element('time', 'ev-recording-date'); const badge = element('span', 'ev-recording-status');
    header.append(date, badge);
    const patient = element('h3', 'ev-recording-patient'); const exam = element('p', 'ev-recording-exam');
    const metadata = element('p', 'ev-recording-meta'); const note = element('p', 'ev-recording-note');
    const error = element('p', 'ev-log-error'); const warning = element('p', 'ev-exam-warning');
    const actionError = element('p', 'ev-log-error'); actionError.hidden = true; actionError.setAttribute('role', 'alert');
    const actions = element('div', 'ev-recording-actions');
    const player = createPlayer(id);
    const retry = button('ev-recording-retry', 'Reprocessar', 'retry');
    const remove = button('ev-recording-delete', 'Excluir', 'trash');
    remove.title = 'Excluir permanentemente esta gravação local';
    actions.append(player.listen, retry, remove);
    const details = element('details', 'ev-recording-details'); details.append(element('summary', '', 'Detalhes'));
    const original = element('p', 'ev-log-original-text'); const processed = element('p', 'ev-log-final-text');
    const filtered = element('div', 'ev-log-final-text'); const ignored = element('div', 'ev-log-original-text');
    const systemCommands = element('pre', 'ev-log-system-commands');
    const measurements = element('pre', 'ev-log-measurements');
    const filterMode = element('p', 'ev-clinical-filter-mode');
    details.append(filterMode, section('Transcrição original', original), section('Trechos considerados para o laudo', filtered), section('Trechos ignorados', ignored), section('Comandos do sistema', systemCommands), section('Medidas', measurements), section('Texto processado', processed));
    card.append(header, patient, exam, metadata, note, error, warning, actions, actionError, player.panel, details);
    const busy = () => acting || EV.RecordingProcessor.processingIds.has(id) || ['uploading', 'processing', 'inserting'].includes(row.status);
    function update(next, callbacks) {
      row = next; handlers = callbacks;
      date.dateTime = row.createdAt; date.textContent = new Date(row.createdAt).toLocaleString('pt-BR');
      patient.textContent = value(row.patient?.name); exam.textContent = value(row.exam?.name);
      metadata.textContent = `${duration(row.audio?.durationSeconds)} de áudio · Processamento: ${row.processing?.attemptCount || 0} · Validação de identidade: ${row.processing?.identityValidationCount ?? '—'} · ${row.commands?.length || 0} ${(row.commands?.length || 0) === 1 ? 'comando' : 'comandos'}`;
      const isBusy = busy();
      badge.dataset.status = row.status === 'success' ? 'success' : isBusy ? 'processing' : row.status;
      badge.textContent = row.status === 'success' ? 'Processado' : isBusy ? 'Processando…' : row.status === 'auth_required' ? 'Aguardando login' : EV.canRevalidateRecording(row) ? 'Aguardando validação de identidade' : row.status === 'failed' ? 'Falha no processamento' : 'Pendente';
      const lastError = row.processing?.lastError;
      const effectiveError = lastError && EV.createProcessingError(lastError.stage, lastError);
      note.textContent = effectiveError?.code === 'TRANSCRIPTION_EMPTY' ? EV.getUserFriendlyError({ code: 'TRANSCRIPTION_EMPTY' }).message
        : row.processing?.autoAttempts >= EV.AUDIO_RETENTION.MAX_AUTO_RETRIES ? 'Áudio preservado. Limite automático atingido; reprocese quando desejar.'
          : 'Áudio salvo neste dispositivo.';
      error.hidden = !effectiveError; error.textContent = effectiveError?.code === 'TRANSCRIPTION_EMPTY' ? effectiveError.title : effectiveError?.message || '';
      warning.hidden = !!row.exam?.contextId; warning.textContent = 'Contexto: Não identificado. Comandos específicos desabilitados.';
      retry.hidden = row.status === 'success' || effectiveError?.code === 'TRANSCRIPTION_EMPTY' || effectiveError?.code?.startsWith('AUDIO_'); retry.disabled = isBusy; remove.disabled = isBusy;
      retry.setAttribute('aria-busy', String(isBusy)); setButton(retry, EV.canRevalidateRecording(row) ? (isBusy ? 'Verificando exame…' : 'Verificar exame novamente') : isBusy ? 'Reprocessando…' : row.status === 'auth_required' ? 'Processar gravação pendente' : 'Reprocessar', 'retry');
      original.replaceChildren(); appendHighlightedText(original, row.transcription?.originalText, row.commands);
      processed.textContent = row.transcription?.processedText || '';
      const describeSegment = (s) => `${s.text} — ${s.reason || s.intent}${s.commandCandidates?.length ? '\n' + s.commandCandidates.map((c) => `Comando candidato: ${c.id} · Negado: ${c.negated ? 'sim' : 'não'} · Protegido: ${c.negated ? 'não' : 'sim'}`).join('\n') : ''}`;
      filterMode.textContent = row.clinicalFilter?.mode === 'ai' ? 'Filtro clínico: IA' : row.clinicalFilter?.mode === 'deterministic_fallback' ? 'Filtro clínico: fallback determinístico' : '';
      if (row.clinicalFilter?.fallbackReason) filterMode.textContent += ` · Motivo: ${row.clinicalFilter.fallbackReason} · Status: ${row.clinicalFilter.aiStatus?.status ?? row.clinicalFilter.aiStatus?.state ?? 'desconhecido'} · Detalhe: ${row.clinicalFilter.aiStatus?.reason || 'não informado'}`;
      filtered.replaceChildren(...(row.filterDetails?.segments || []).filter((s) => s.includeInReport).map((s) => element('p', '', describeSegment(s))));
      if (!row.filterDetails?.segments) filtered.textContent = row.transcription?.filteredText ?? 'Filtro ainda não aplicado';
      ignored.replaceChildren(...(row.filterDetails?.segments || []).filter((s) => !s.includeInReport).map((s) => element('p', '', describeSegment(s))));
      systemCommands.textContent = (row.systemCommands || []).map(c => `${c.label || c.id}\nExpressão detectada: "${c.detectedText}"\nAção: ${c.action}\nExecutado: ${c.executed ? 'Sim' : 'Não'}`).join('\n\n') || 'Nenhum comando do sistema identificado.';
      measurements.textContent = (row.measurements || []).map(describeMeasurement).join('\n') || 'Nenhuma medida identificada.';
      if (row.insertion?.skipped) note.textContent = 'Nenhum trecho destinado ao laudo. Original preservado; nada inserido.';
    }
    async function run(action, deleting = false) {
      if (busy()) return;
      acting = true; actionError.hidden = true; update(row, handlers);
      if (deleting) setButton(remove, 'Excluindo…', 'trash');
      try { await action(id); }
      catch (failure) { actionError.textContent = failure.message; actionError.hidden = false; }
      finally { acting = false; setButton(remove, 'Excluir', 'trash'); update(row, handlers); }
    }
    retry.onclick = () => run(handlers.onRetry);
    remove.onclick = () => run(handlers.onDelete, true);
    return { card, update, dispose: player.dispose };
  }
  function renderRecordings(container, recordings, handlers) {
    let view = recordingViews.get(container);
    if (!view || !view.list.isConnected) {
      releasePlayers(); container.replaceChildren();
      const toolbar = element('div', 'ev-history-toolbar');
      const back = button('ev-history-back', 'Voltar ao ditado'); back.onclick = () => view.handlers.onBack();
      const title = element('h2', '', 'Gravações locais'); const count = element('span', 'ev-history-count');
      toolbar.append(back, title, count);
      const list = element('div', 'ev-history-list');
      const empty = element('p', 'ev-history-empty', 'Nenhum áudio salvo localmente.');
      container.append(toolbar, empty, list);
      view = { list, count, empty, cards: new Map(), handlers }; recordingViews.set(container, view);
    }
    view.handlers = handlers; view.count.textContent = String(recordings.length); view.empty.hidden = !!recordings.length;
    const ids = new Set(recordings.map((row) => row.id));
    for (const [id, entry] of view.cards) if (!ids.has(id)) { entry.dispose(); entry.card.remove(); view.cards.delete(id); }
    for (const [index, row] of recordings.entries()) {
      let entry = view.cards.get(row.id);
      if (!entry) { entry = createRecordingView(row.id); view.cards.set(row.id, entry); view.list.insertBefore(entry.card, view.list.children[index] || null); }
      entry.update(row, handlers);
    }
    // Existing media elements stay connected: checkpoint refreshes must not reset playback.
  }
  EV.Monitoring = Object.freeze({
    appendHighlightedText, releasePlayers, renderRecordings,
    render(container, logs, selectedId, { onSelect, onClear, onBack }) {
      container.replaceChildren();
      const toolbar = element("div", "ev-history-toolbar");
      const back = element("button", "ev-history-back", "Voltar");
      back.type = "button"; back.onclick = onBack;
      toolbar.append(back, element("h2", "", selectedId ? "Detalhes do ditado" : "Monitoramento"));
      if (!selectedId && logs.length) {
        const clear = element("button", "ev-history-clear", "Limpar histórico");
        clear.type = "button"; clear.onclick = onClear; toolbar.append(clear);
      }
      container.append(toolbar);
      if (selectedId) {
        const log = logs.find((item) => item.id === selectedId);
        if (!log) {
          container.append(element("p", "ev-history-empty", "Registro não encontrado."));
          return;
        }
        const details = element("div", "ev-history-details");
        const metadata = element("dl", "ev-log-metadata");
        const fields = [
          ["Paciente", log.patient?.name],
          ["Sexo/idade", [log.patient?.gender, log.patient?.age].filter(Boolean).join(", ") || log.patient?.patientInfoRaw],
          ["Exame", log.exam?.name],
          ["Contexto", log.exam?.contextLabel || "Não identificado"],
          ["Resolução", log.exam?.resolution === 'manual' ? 'Manual' : 'Automática'],
          ["Comandos", String(log.commands?.length || 0)], ["Data", log.date], ["Hora", log.time],
          ["Duração do áudio", duration(log.audio?.durationSeconds)],
          ["Tempo de transcrição", `${((log.transcription?.durationMs || 0) / 1000).toFixed(1)}s`],
          ["Status", log.status === "success" ? "Sucesso" : `Erro${log.error?.stage ? ` · ${log.error.stage}` : ""}`],
        ];
        for (const [term, text] of fields) {
          metadata.append(element("dt", "", term), element("dd", "", value(text)));
        }
        details.append(metadata);
        if (!log.exam?.contextId) details.append(element('p', 'ev-exam-warning', 'Exame não identificado. Comandos médicos específicos desabilitados.'));
        const original = element("p", "ev-log-original-text");
        appendHighlightedText(original, log.transcription?.originalText, log.commands);
        details.append(section("Transcrição original", original));
        const commands = element("ol", "ev-log-commands");
        for (const command of log.commands || []) {
          const item = element("li", "");
          item.append(element("strong", "", command.label || command.id));
          item.append(element("p", "", `Detectado: “${command.detectedText || ""}”`));
          item.append(element("p", "", `Alias: “${command.alias || ""}”`));
          item.append(element("p", "ev-log-replacement", command.replacement || ""));
          commands.append(item);
        }
        if (!commands.childElementCount) commands.append(element("li", "", "Nenhum comando identificado."));
        details.append(section("Comandos identificados", commands));
        details.append(section(log.insertion?.success === true ? "Texto final inserido no Eden" : "Texto final preparado", element("p", "ev-log-final-text", log.finalText || "")));
        if (log.error?.message) details.append(section("Erro", element("p", "ev-log-error", log.error.message)));
        container.append(details);
        return;
      }
      if (!logs.length) {
        container.append(element("p", "ev-history-empty", "As transcrições concluídas aparecerão aqui."));
        return;
      }
      const list = element("div", "ev-history-list");
      for (const log of logs) {
        const card = element("button", "ev-history-card");
        card.type = "button"; card.onclick = () => onSelect(log.id);
        card.append(element("strong", "", `${log.date || "—"} ${log.time || ""}`));
        card.append(element("span", "", value(log.patient?.name)));
        card.append(element("span", "", value(log.exam?.name)));
        card.append(element('span', log.exam?.contextId ? '' : 'ev-exam-warning', `Contexto: ${log.exam?.contextLabel || 'Não identificado'} · Resolução: ${log.exam?.resolution === 'manual' ? 'Manual' : 'Automática'}`));
        const status = ({ recording: "Gravando", transcribing: "Transcrevendo", processing: "Processando", inserting: "Inserindo", success: "Sucesso", error: "Erro" })[log.status] || "Registro";
        card.append(element("small", "", `${duration(log.audio?.durationSeconds)} · ${log.commands?.length || 0} comandos · ${status}`));
        list.append(card);
      }
      container.append(list);
    },
  });
})();
