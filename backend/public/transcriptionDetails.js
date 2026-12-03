(() => {
  const statusName = { success: 'Sucesso', error: 'Erro', transcribing: 'Transcrevendo', processing: 'Processando', inserting: 'Inserindo' };
  const node = (tag, className, text) => {
    const result = document.createElement(tag);
    if (className) result.className = className;
    if (text !== undefined && text !== null) result.textContent = String(text);
    return result;
  };
  const localDate = (timestamp, options) => {
    const date = new Date(timestamp);
    return Number.isNaN(date.valueOf()) ? '—' : new Intl.DateTimeFormat('pt-BR', options).format(date);
  };
  const duration = (seconds = 0) => {
    const total = Math.max(0, Math.floor(seconds));
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  };
  const statusClass = (status) => status === 'success' ? 'success' : status === 'error' ? 'error' : 'pending';
  const appendHighlighted = (target, text, commands = []) => {
    const source = String(text || '');
    const matches = [];
    let cursor = 0;
    for (const command of commands) {
      const detected = String(command.detectedText || '');
      const index = detected ? source.indexOf(detected, cursor) : -1;
      if (index < 0) continue;
      matches.push({ start: index, end: index + detected.length, command });
      cursor = index + detected.length;
    }
    cursor = 0;
    for (const match of matches) {
      target.append(document.createTextNode(source.slice(cursor, match.start)));
      const mark = node('mark', 'command-highlight', source.slice(match.start, match.end));
      mark.title = match.command.label || 'Comando médico';
      target.append(mark, node('span', 'command-label', ` → ${match.command.label || 'Comando médico'}`));
      cursor = match.end;
    }
    target.append(document.createTextNode(source.slice(cursor)));
  };

  function renderDetails(panel, log) {
    EdenAdminAudio.release();
    panel.replaceChildren();
    const heading = node('div', 'detail-head');
    const title = node('div');
    title.append(node('div', 'eyebrow', `${localDate(log.timestamp, { day: '2-digit', month: 'long', year: 'numeric' })} · ${localDate(log.timestamp, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })}`));
    title.append(node('h2', '', log.patient?.name || 'Paciente não identificado'));
    title.append(node('p', '', log.exam?.name || 'Exame não identificado'));
    heading.append(title, node('span', `status ${statusClass(log.status)}`, statusName[log.status] || 'Desconhecido'));
    panel.append(heading);
    const metadata = node('div', 'detail-grid');
    const fields = [
      ['Status', statusName[log.status] || 'Não disponível'],
      ['Médico', log.user?.name || 'Não disponível'],
      ['Tentativas', log.processing?.attemptCount ?? 'Não disponível'],
      ['Última tentativa', log.processing?.lastAttemptAt ? localDate(log.processing.lastAttemptAt) : 'Não disponível'],
      ['Recording ID', log.recordingId || 'Não disponível'],
      ['Reprocessamento', log.processing?.autoRetryable ? 'Pendente de reprocessamento no dispositivo de origem' : 'Não disponível'],
      ['Médico', log.doctorName || 'Não identificado'],
      ['Login', log.doctorLogin || 'Não identificado'],
      ['Sexo/idade', [log.patient?.gender, log.patient?.age].filter(Boolean).join(', ') || log.patient?.patientInfoRaw || '—'],
      ['Contexto', log.exam?.contextLabel || '⚠ Não identificado'],
      ['Resolução', log.exam?.resolution === 'manual' ? 'Manual' : 'Automática'],
      ['Comandos', String(log.commands?.length || 0)],
      ['Áudio', duration(log.audio?.durationSeconds)],
      ['Tamanho', `${((log.audio?.sizeBytes || 0) / 1024 / 1024).toFixed(2)} MB`],
      ['Transcrição', `${((log.transcription?.durationMs || 0) / 1000).toFixed(1)}s`],
    ];
    for (const [label, value] of fields) {
      const field = node('div', 'detail-field'); field.append(node('span', '', label), node('strong', '', value)); metadata.append(field);
    }
    panel.append(metadata);
    const serverAudio = node('section', 'detail-section'); EdenAdminAudio.mount(serverAudio, log.serverAudio); panel.append(serverAudio);
    const ai = log.aiConfiguration;
    const aiSection = node('div');
    aiSection.append(node('p', '', `Perfil IA: ${ai ? ai.doctorProfileApplied ? 'Aplicado' : 'Não aplicado' : 'Não disponível'}`),
      node('p', '', `Prompt de transcrição: ${ai?.transcription?.promptVersion ? `v${ai.transcription.promptVersion}` : 'Legado / Não disponível'} · Fonte: ${ai?.transcription?.promptSource || 'Não disponível'}`),
      node('p', '', `Prompt do filtro: ${ai?.clinicalFilter?.promptVersion ? `v${ai.clinicalFilter.promptVersion}` : 'Legado / Não utilizado'} · Fonte: ${ai?.clinicalFilter?.promptSource || 'Não disponível'}`),
      node('p', '', `Vocabulário individual: ${ai?.vocabularyCount ?? 'Não disponível'} termos · Medical Commands disponíveis: ${ai?.medicalCommandsAvailable ?? 'Não disponível'}`));
    if (ai?.degradation?.length) aiSection.append(node('p', 'error', `Contexto degradado: ${ai.degradation.join(', ')}`));
    const aiTechnical = node('details'); aiTechnical.append(node('summary', '', 'Detalhes técnicos da IA'), node('pre', '', JSON.stringify(ai || {}, null, 2)));
    aiSection.append(aiTechnical); panel.append(section('Configurações de IA utilizadas', aiSection));
    if (!log.exam?.contextId) panel.append(node('p', 'error', '⚠ Exame não identificado. Comandos médicos específicos desabilitados.'));
    const diagnostics = log.audio?.diagnostics;
    const diagnosisNames = { ok: 'Áudio válido', silent: 'Nenhuma fala detectada', track_muted: 'Microfone sem áudio', track_ended: 'Microfone desconectado', too_short: 'Áudio muito curto', empty_blob: 'Gravação vazia', decode_failed: 'Análise local indisponível', unknown: 'Não disponível' };
    const diagnosticPanel = node('div');
    diagnosticPanel.append(node('p', '', diagnosisNames[diagnostics?.status] || 'Não disponível'));
    const technical = node('details'); technical.append(node('summary', '', 'Detalhes técnicos do áudio'));
    technical.append(node('pre', '', JSON.stringify({ durationMs: log.audio?.durationMs ?? (log.audio?.durationSeconds != null ? log.audio.durationSeconds * 1000 : null), sizeBytes: log.audio?.sizeBytes, mimeType: log.audio?.mimeType,
      enabled: diagnostics?.track?.enabled, muted: diagnostics?.track?.muted, readyState: diagnostics?.track?.readyState,
      rms: diagnostics?.signal?.rms, peak: diagnostics?.signal?.peak }, null, 2)));
    diagnosticPanel.append(technical); panel.append(section('Diagnóstico de áudio', diagnosticPanel));
    if (log.clinicalFilter || log.filterDetails) {
      const filter = node('div');
      const mode = log.clinicalFilter?.mode || log.filterDetails?.mode;
      filter.append(node('p', '', `Modo: ${mode === 'ai' ? 'IA (ai)' : mode === 'deterministic_fallback' ? 'Fallback determinístico (deterministic_fallback)' : 'Não disponível'}`));
      if (log.clinicalFilter?.fallbackReason) filter.append(node('p', '', `Motivo: ${log.clinicalFilter.fallbackReason}`));
      const segments = log.filterDetails?.segments || log.clinicalFilter?.segments || [];
      filter.append(node('p', '', `Incluídos: ${segments.filter(s => s.includeInReport ?? s.include).length} · Ignorados: ${segments.filter(s => (s.includeInReport ?? s.include) === false).length}`));
      for (const include of [true, false]) {
        const group = node('div');
        for (const segment of segments.filter(s => (s.includeInReport ?? s.include) === include)) group.append(node('p', 'clinical-text', `${include ? 'INCLUÍDO' : 'IGNORADO'} · ${segment.text || 'Texto não disponível'} · Motivo: ${segment.reason || segment.intent || 'Não disponível'}`));
        filter.append(section(include ? 'Trechos considerados para o laudo' : 'Trechos ignorados', group));
      }
      panel.append(section('Filtro clínico', filter));
    }
    const measures = node('div');
    const decimal = n => typeof n === 'number' ? n.toLocaleString('pt-BR', { maximumFractionDigits: 3 }) : 'Não disponível';
    for (const measurement of log.measurements || []) {
      const item = node('article', 'command-card');
      item.append(node('strong', '', measurement.structure?.replaceAll('_', ' ') || 'Estrutura não identificada'));
      item.append(node('p', '', `${(measurement.values || (measurement.value != null ? [measurement.value] : [])).map(decimal).join(' × ')} ${measurement.unit || ''}`));
      const axes = { longitudinal: 'Longitudinal', anteroposterior: 'Ântero-posterior', transverse: 'Transversal' };
      for (const [axis, value] of Object.entries(measurement.axes || {})) item.append(node('p', '', `${axes[axis] || axis}: ${decimal(value)} ${measurement.unit || ''}`));
      item.append(node('p', '', Number.isFinite(measurement.volume) ? `Volume: ${decimal(measurement.volume)} ${measurement.volumeUnit || 'cm³'}` : `Volume: Não calculado. Motivo: ${measurement.calculation?.reason || 'Não disponível'}`));
      const calculation = node('details'); calculation.append(node('summary', '', 'Detalhes matemáticos'), node('pre', '', JSON.stringify(measurement.calculation || measurement, null, 2))); item.append(calculation); measures.append(item);
    }
    if (!measures.childElementCount) measures.append(node('p', '', 'Não disponível'));
    panel.append(section('Medidas identificadas e cálculo de volume', measures));
    const checkpoints = node('ol');
    const stageNames = { capture: 'Áudio capturado', storage: 'Áudio persistido', audio_storage: 'Áudio preservado no servidor', audio_validation: 'Validação do áudio', transcription: 'Transcrição', clinical_filter: 'Filtro clínico', measurements: 'Medidas processadas', commands: 'Comandos processados', insertion: 'Texto inserido no Eden', 'eden-editor': 'Inserção no Eden', eden_submission: 'Envio do relatório no Eden', context: 'Contexto do exame', 'command-processing': 'Comandos médicos' };
    for (const checkpoint of log.processing?.checkpoints || []) checkpoints.append(node('li', '', `${checkpoint.status === 'success' ? '✓' : checkpoint.status === 'failed' ? '✕' : '—'} ${stageNames[checkpoint.stage] || checkpoint.stage} · tentativa ${checkpoint.attempt ?? '—'}${checkpoint.code ? ` · ${checkpoint.code}` : ''}`));
    if (!checkpoints.childElementCount) checkpoints.append(node('li', '', 'Não disponível'));
    panel.append(section('Etapas do processamento', checkpoints));
    const original = node('p', 'clinical-text'); appendHighlighted(original, log.transcription?.originalText, log.commands);
    panel.append(section('Transcrição original', original));
    const commandList = node('ol', 'command-list');
    const visibleCommands = [...(log.commands || []), ...(log.commandCandidates || []).filter(candidate => !(log.commands || []).some(command => command.id === candidate.id && command.detectedText === candidate.detectedText))];
    for (const command of visibleCommands) {
      const item = node('li', 'command-card');
      item.append(node('strong', '', command.label || command.id));
      item.append(node('p', '', `Detectado: “${command.detectedText || ''}”`));
      item.append(node('p', '', `ID: ${command.medicalCommandId || command.id || 'Não disponível'} · Médico proprietário: ${command.doctorUserId || 'Legado'} · Negado: ${command.negated == null ? 'Não disponível' : command.negated ? 'Sim' : 'Não'} · Executado: ${(command.executed ?? command.execute) == null ? 'Não disponível' : (command.executed ?? command.execute) ? 'Sim' : 'Não'}`));
      item.append(node('p', '', `Alias: “${command.alias || ''}”`));
      item.append(node('p', 'replacement', command.replacement || ''));
      commandList.append(item);
    }
    if (!commandList.childElementCount) commandList.append(node('li', 'command-card', 'Nenhum comando médico identificado.'));
    panel.append(section('Comandos identificados', commandList));
    const systemCommandList = node('div');
    for (const command of log.systemCommands || []) {
      const item = node('article', 'command-card');
      item.append(node('strong', '', command.label || command.id),
        node('p', '', `Expressão detectada: "${command.detectedText}"`),
        node('p', '', `Ação: ${command.action}`),
        node('p', '', `Executado: ${command.executed ? 'Sim' : 'Não'}`));
      systemCommandList.append(item);
    }
    if (!systemCommandList.childElementCount) systemCommandList.append(node('p', '', 'Nenhum comando do sistema identificado.'));
    panel.append(section('Comandos do sistema', systemCommandList));
    panel.append(section('Texto final inserido no Eden', node('p', 'clinical-text', log.finalText || '')));
    if (log.error) {
      const error = node('div', 'error-box');
      const friendly = globalThis.EdenVoice.getUserFriendlyError(log.error);
      error.append(node('strong', '', log.error.code ? friendly.title : 'Falha no processamento'), node('p', '', log.error.userMessage || log.error.message || friendly.message), node('p', '', `Etapa: ${stageNames[log.error.stage] || log.error.stage || 'Não disponível'} · Código: ${log.error.code || 'Não disponível'}`));
      if (log.error.technical) error.append(node('pre', '', JSON.stringify(log.error.technical, null, 2)));
      panel.append(error);
    }
  }
  function section(title, content) {
    const result = node('section', 'detail-section'); result.append(node('h3', '', title), content); return result;
  }
  globalThis.EdenTranscriptionDetails = renderDetails;
})();
