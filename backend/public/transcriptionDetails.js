// Detalhe de um ditado: primeiro o resultado, depois o caminho percorrido e, por fim, os dados técnicos.
(() => {
  const { el, icon, format, badge, statusBadge } = EdenUI;
  const MISSING = 'Não disponível';
  const STAGES = { capture: 'Áudio capturado', storage: 'Áudio persistido', audio_storage: 'Áudio preservado no servidor', audio_validation: 'Validação do áudio', transcription: 'Transcrição', clinical_filter: 'Filtro clínico', measurements: 'Medidas processadas', commands: 'Comandos processados', insertion: 'Texto inserido no Eden', 'eden-editor': 'Inserção no Eden', eden_submission: 'Envio do relatório no Eden', context: 'Contexto do exame', 'command-processing': 'Comandos médicos' };
  const DIAGNOSIS = { ok: 'Áudio válido', silent: 'Nenhuma fala detectada', track_muted: 'Microfone sem áudio', track_ended: 'Microfone desconectado', too_short: 'Áudio muito curto', empty_blob: 'Gravação vazia', decode_failed: 'Análise local indisponível', unknown: MISSING };
  const AXES = { longitudinal: 'Longitudinal', anteroposterior: 'Ântero-posterior', transverse: 'Transversal' };
  const STRUCTURES = { utero: 'Útero', ovario_direito: 'Ovário direito', ovario_esquerdo: 'Ovário esquerdo', endometrio: 'Endométrio',
    lesao: 'Lesão', nodulo: 'Nódulo', colecao: 'Coleção', figado: 'Fígado', baco: 'Baço', coledoco: 'Colédoco' };
  const yesNo = value => value == null ? MISSING : value ? 'Sim' : 'Não';
  const decimal = value => typeof value === 'number' ? value.toLocaleString('pt-BR', { maximumFractionDigits: 3 }) : MISSING;

  const section = (title, ...content) => el('section.detail-section', el('h3', title), ...content);
  const facts = entries => el('dl.facts', entries.flatMap(([label, value]) => [el('dt', label), el('dd', value ?? MISSING)]));
  const technical = (title, data) => el('details', el('summary', title), el('pre', JSON.stringify(data, null, 2)));
  const muted = text => el('p.hint', text);

  // Destaca no texto original as expressões reconhecidas, na ordem em que foram detectadas.
  function highlighted(text, commands = []) {
    const target = el('p.clinical-text'), source = String(text || '');
    if (!source) return muted('Nenhum texto recebido da transcrição.');
    let cursor = 0;
    for (const command of commands) {
      const detected = String(command.detectedText || ''), start = detected ? source.indexOf(detected, cursor) : -1;
      if (start < 0) continue;
      const label = command.label || 'Comando médico';
      target.append(source.slice(cursor, start), el('mark', { title: label }, detected), el('span.command-label', ` → ${label}`));
      cursor = start + detected.length;
    }
    target.append(source.slice(cursor));
    return target;
  }

  function failure(error) {
    const friendly = globalThis.EdenVoice.getUserFriendlyError(error);
    return el('div.error-box', { role: 'alert' }, icon('alert'), el('div',
      el('strong', error.code ? friendly.title : 'Falha no processamento'),
      el('p', error.userMessage || error.message || friendly.message),
      el('p.hint', `Etapa: ${STAGES[error.stage] || error.stage || MISSING} · Código: ${error.code || MISSING}`),
      error.technical && technical('Detalhes técnicos do erro', error.technical)));
  }
  function steps(checkpoints = []) {
    if (!checkpoints.length) return el('ol.steps', el('li', MISSING));
    return el('ol.steps', checkpoints.map(point => {
      const tone = point.status === 'success' ? 'success' : point.status === 'failed' ? 'error' : 'pending';
      return el('li', { 'data-tone': tone }, icon(tone === 'success' ? 'check' : tone === 'error' ? 'close' : 'dash'),
        el('span', STAGES[point.stage] || point.stage, el('span.sr-only', tone === 'success' ? ' concluída' : tone === 'error' ? ' falhou' : ' sem confirmação')),
        el('small', [point.attempt && `tentativa ${point.attempt}`, point.code].filter(Boolean).join(' · ')));
    }));
  }
  function measurement(item) {
    const values = item.values || (item.value != null ? [item.value] : []);
    const unit = item.unit || '';
    return el('article.record', el('div.record-head', el('strong.capitalize', STRUCTURES[item.structure] || item.structure?.replaceAll('_', ' ') || 'Estrutura não identificada'), el('span.figures', `${values.map(decimal).join(' × ')} ${unit}`)),
      item.axes && Object.keys(item.axes).length > 0 && el('p.hint', Object.entries(item.axes).map(([axis, value]) => `${AXES[axis] || axis}: ${decimal(value)} ${unit}`).join(' · ')),
      Number.isFinite(item.volume) ? el('p', `Volume: ${decimal(item.volume)} ${item.volumeUnit || 'cm³'}`) :
        item.volumeApplicable === false ? muted('Volume: Não aplicável') : muted(`Volume: Não calculado. Motivo: ${item.calculation?.reason || MISSING}`),
      item.volumeSource && el('p.hint', `Origem: ${item.volumeSource === 'physician_dictated' ? 'Informado pelo médico' : 'Calculado'}`),
      technical('Detalhes matemáticos', item.calculation || item));
  }
  function medicalCommand(command) {
    const executed = command.executed ?? command.execute;
    return el('li.record', el('div.record-head', el('strong', command.label || command.id), command.negated ? badge('Negado', 'pending') : executed == null ? null : badge(executed ? 'Aplicado' : 'Não aplicado', executed ? 'success' : 'neutral')),
      el('p.hint', `Detectado: “${command.detectedText || ''}” · Expressão cadastrada: “${command.alias || ''}”`),
      el('p.replacement', command.replacement || ''),
      el('details', el('summary', 'Identificação'), facts([['ID', command.medicalCommandId || command.id], ['Médico proprietário', command.doctorUserId || 'Legado'], ['Contexto da frase', command.examContextId], ['Negado', yesNo(command.negated)], ['Executado', yesNo(executed)]])));
  }
  function clinicalFilter(log) {
    if (!log.clinicalFilter && !log.filterDetails) return null;
    const mode = log.clinicalFilter?.mode || log.filterDetails?.mode;
    const segments = log.filterDetails?.segments || log.clinicalFilter?.segments || [];
    const included = segment => segment.includeInReport ?? segment.include;
    return section('Filtro clínico',
      el('p', `Modo: ${mode === 'ai' ? 'IA (ai)' : mode === 'deterministic_fallback' ? 'Fallback determinístico (deterministic_fallback)' : MISSING}`),
      log.clinicalFilter?.fallbackReason && el('p', `Motivo: ${log.clinicalFilter.fallbackReason}`),
      muted(`Incluídos: ${segments.filter(included).length} · Ignorados: ${segments.filter(segment => included(segment) === false).length}`),
      segments.length > 0 && el('ul.segments', segments.map(segment => el('li', { 'data-included': String(!!included(segment)) },
        el('span.segment-tag', included(segment) ? 'INCLUÍDO' : 'IGNORADO'), el('span.clinical-text', segment.text || 'Texto não disponível'), el('small', segment.reason || segment.intent || MISSING)))));
  }
  function aiConfiguration(ai) {
    const version = (entry, fallback) => `${entry?.promptVersion ? `v${entry.promptVersion}` : fallback} · Fonte: ${entry?.promptSource || MISSING}`;
    return section('Configurações de IA utilizadas',
      facts([['Perfil do médico', ai ? ai.doctorProfileApplied ? 'Aplicado' : 'Não aplicado' : MISSING], ['Prompt de transcrição', version(ai?.transcription, 'Legado')], ['Prompt do filtro', version(ai?.clinicalFilter, 'Legado ou não utilizado')],
        ['Vocabulário', ai?.vocabularyCount == null ? MISSING : `${ai.vocabularyCount} termos`], ['Frases disponíveis', ai?.medicalCommandsAvailable ?? MISSING]]),
      ai?.degradation?.length > 0 && el('p.error-message', `Contexto degradado: ${ai.degradation.join(', ')}`),
      technical('Detalhes técnicos da IA', ai || {}));
  }
  function audioDiagnostics(audio) {
    const { diagnostics } = audio || {};
    return section('Diagnóstico de áudio', el('p', DIAGNOSIS[diagnostics?.status] || MISSING), technical('Detalhes técnicos do áudio', {
      durationMs: audio?.durationMs ?? (audio?.durationSeconds != null ? audio.durationSeconds * 1000 : null), sizeBytes: audio?.sizeBytes, mimeType: audio?.mimeType,
      validationDecision: diagnostics?.validationDecision || diagnostics?.code || diagnostics?.status, validationReason: diagnostics?.validationReason,
      enabled: diagnostics?.track?.enabled, muted: diagnostics?.track?.muted, readyState: diagnostics?.track?.readyState, rms: diagnostics?.signal?.rms, peak: diagnostics?.signal?.peak,
    }));
  }

  function examIdentity(log) {
    const processing = log.processing || {};
    const fallback = log.error?.technical;
    const result = processing.identityResult || (fallback?.reason === 'EXAM_IDENTITY_UNAVAILABLE'
      ? { status: 'UNAVAILABLE', reason: fallback.reason, contextCheck: fallback.contextCheck } : null);
    const snapshot = (title, value) => el('div', el('h4', title), value ? facts([
      ['Paciente (ID)', value.identity?.patientId], ['Accession number', value.identity?.accessionNumber],
      ['Study Instance UID', value.identity?.studyInstanceUID], ['Study ID', value.identity?.studyId],
      ['Exame (ID)', value.identity?.examId], ['Exame', value.examName],
      ['Código do procedimento', value.clinical?.procedureCode], ['Código do exame', value.clinical?.examCode],
      ['Capturado em', value.capturedAt ? format.fullDate(value.capturedAt) : MISSING],
      ['Fonte', value.source], ['Motivo da captura', value.captureReason],
      ['Enriquecimento PACS', value.enrichmentStatus], ['Motivo do enriquecimento', value.enrichmentReason],
    ]) : muted('Nenhuma captura de identidade registrada para esta etapa.'));
    return section('Identidade do exame',
      snapshot('Identidade original', log.examSnapshot),
      log.identityAtStop && snapshot('Identidade ao finalizar a gravação', log.identityAtStop),
      snapshot('Identidade atual', processing.identityCurrent || processing.finalExamSnapshot),
      facts([['Resultado', result?.status || 'Sem validação registrada'], ['Motivo', result?.reason],
        ['Etapa', result?.contextCheck], ['Capturas na etapa', result?.attempts],
        ['Identificadores usados', result?.matchedBy?.join(', ') || null], ['Identificadores divergentes', result?.mismatchedBy?.join(', ') || null],
        ['Campos ausentes', result?.missingFields?.join(', ') || null], ['Força da evidência', result?.confidence],
        ['Mudança detectada durante a operação', log.examIdentityInvalidation?.navigationReason || log.examIdentityInvalidation?.reason]]),
      processing.identityCurrent?.fields && Object.keys(processing.identityCurrent.fields).length > 0 && technical('Evidência por campo',
        Object.fromEntries(Object.entries(processing.identityCurrent.fields).map(([key, field]) => [key,
          { ...field, usedForMatch: Boolean(result?.matchedBy?.includes(key)) }]))),
      processing.identityEvents?.length > 0 && technical('Eventos de identidade', processing.identityEvents));
  }

  function renderDetails(container, log) {
    EdenAdminAudio.release();
    const commands = log.commands || [];
    const candidates = (log.commandCandidates || []).filter(candidate => !commands.some(command => command.id === candidate.id && command.detectedText === candidate.detectedText));
    const medical = [...commands, ...candidates], system = log.systemCommands || [], measures = log.measurements || [];
    const context = log.processing?.contextTrace || log.exam?.contextTrace;
    const inserted = log.insertion?.success === true && (log.insertion.insertedAt ||
      log.processing?.checkpoints?.some(point => point.stage === 'insertion' && point.status === 'success'));
    const audio = el('section.detail-section');
    EdenAdminAudio.mount(audio, log.serverAudio);
    container.replaceChildren(...[
      el('div.detail-head', el('div', el('h2', log.patient?.name || 'Paciente não identificado'), el('p', log.exam?.name || 'Exame não identificado'), el('p.hint', format.fullDate(log.timestamp))), statusBadge(log.status)),
      log.error && failure(log.error),
      !log.exam?.contextId && el('p.warning-box', 'Exame não identificado. Comandos médicos específicos desabilitados.'),
      section(inserted ? 'Texto final inserido no Eden' : 'Texto final preparado',
        log.finalText ? el('p.clinical-text.final-text', log.finalText) : muted('Nenhum texto preparado.')),
      examIdentity(log),
      section('Resolução do contexto', context ? facts([
        ['Nome do exame', context.originalName], ['Fonte principal', context.mainSource],
        ['Candidatos encontrados', context.candidateContexts?.join(', ') || null], ['Contextos resolvidos', context.resolvedContexts?.join(' + ') || null], ['Aliases', context.matchedAliases?.join(', ') || null],
        ['Evidência clínica', context.clinicalEvidence?.candidate], ['Resultado', [context.status, context.candidate].filter(Boolean).join(' · ')],
        ['Motivo', context.decisionReason], ['Conflito', context.conflictingSources?.join(', ') || null],
      ]) : muted('Este registro não contém o trace do resolvedor.'), context && technical('Trace do resolvedor', context)),
      section('Transcrição original', highlighted(log.transcription?.originalText, commands)),
      section('Comandos identificados', medical.length ? el('ul.record-list', medical.map(medicalCommand)) : muted('Nenhum comando médico identificado.')),
      section('Comandos do sistema', system.length ? el('div.record-list', system.map(command => el('article.record', el('strong', command.label || command.id),
        el('p.hint', `Expressão detectada: "${command.detectedText}"`), el('p.hint', `Ação: ${command.action}`), el('p.hint', `Executado: ${command.executed ? 'Sim' : 'Não'}`)))) : muted('Nenhum comando do sistema identificado.')),
      section('Medidas e cálculo de volume', measures.length ? el('div.record-list', measures.map(measurement)) : muted('Nenhuma medida identificada.'),
        log.filterDetails?.measurementEvents?.length > 0 && technical('Eventos de medidas', log.filterDetails.measurementEvents)),
      audio,
      section('Etapas do processamento', steps(log.processing?.checkpoints)),
      log.attempts?.length > 0 && section('Histórico de tentativas', el('div.record-list', log.attempts.map(attempt =>
        el('article.record', el('strong', `Tentativa ${attempt.attempt}`), attempt.error && el('p', attempt.error.code),
          steps(attempt.checkpoints),
          technical('Auditoria da tentativa', { timestamp: attempt.timestamp, origem: attempt.trigger, retryDecision: attempt.retryDecision,
            retryReason: attempt.retryReason, sha256: attempt.sha256, resposta: attempt.error?.technical }))))),
      clinicalFilter(log),
      section('Atendimento e processamento', facts([
        ['Médico', log.doctorName || log.user?.name || 'Não identificado'], ['Login', log.doctorLogin || 'Não identificado'],
        ['Sexo e idade', [log.patient?.gender, log.patient?.age].filter(Boolean).join(', ') || log.patient?.patientInfoRaw || '—'],
        ['Contexto do exame', `${log.exam?.contextLabel || 'Não identificado'} · ${log.exam?.resolution === 'manual' ? 'Manual' : 'Automático'}`],
        ['Duração do áudio', format.duration(log.audio?.durationSeconds)], ['Tamanho', format.size(log.audio?.sizeBytes)],
        ['Tempo de transcrição', log.transcription?.durationMs ? `${format.number(log.transcription.durationMs / 1000)} s` : MISSING],
        ['Tentativas de processamento', log.processing?.attemptCount], ['Validações de identidade', log.processing?.identityValidationCount],
        ['Capturas de identidade nessas validações', log.processing?.identityCaptureCount],
        ['Processamento', log.processing?.identityPhase === 'awaiting_revalidation' ? 'Concluído' : null],
        ['Inserção', inserted ? 'Concluída' : log.processing?.identityPhase === 'awaiting_revalidation' ? 'Aguardando validação de identidade' : null],
        ['Última tentativa de processamento', log.processing?.lastAttemptAt ? format.fullDate(log.processing.lastAttemptAt) : MISSING],
        ['Reprocessamento', log.error?.code === 'TRANSCRIPTION_EMPTY' ? 'Gravar novamente' : log.processing?.retryDecision || (log.processing?.autoRetryable ? 'Pendente no dispositivo de origem' : MISSING)], ['Recording ID', log.recordingId && el('code', log.recordingId)],
      ])),
      aiConfiguration(log.aiConfiguration),
      audioDiagnostics(log.audio),
    ].filter(Boolean));
  }
  globalThis.EdenTranscriptionDetails = renderDetails;
})();
