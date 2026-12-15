(() => {
  const EV = globalThis.EdenVoice ||= {};
  const empty = () => ({ patientName: null, gender: null, age: null, examName: null, patientInfoRaw: null });
  const clean = (value) => value?.replace(/\s+/gu, " ").replace(/[\s,;]+$/u, "").trim() || null;

  EV.getPatientContext = (root = document) => {
    const result = empty();
    try {
      const patientBlock = root.querySelector("#patient-info-minimize-tabs-section");
      if (patientBlock) {
        const paragraphs = patientBlock.querySelectorAll("p");
        result.patientName = clean(paragraphs[0]?.textContent);
        const raw = clean(paragraphs[1]?.textContent);
        if (raw) {
          const match = raw.match(/^(Masculino|Feminino|Não binário)\s*,?\s*(\d+\s*(?:anos?|meses?))$/iu);
          if (match) {
            result.gender = match[1][0].toLocaleUpperCase("pt-BR") + match[1].slice(1).toLocaleLowerCase("pt-BR");
            result.age = match[2].replace(/\s+/gu, " ");
          } else result.patientInfoRaw = raw;
        }
      }
      result.examName = clean(root.querySelector('[data-testid="study-reason-trigger"] p')?.textContent
        ?? root.querySelector('[data-testid="study-reason-trigger"]')?.textContent);
    } catch (error) {
      EV.Logger?.warn("Não foi possível ler os dados do paciente/exame", error);
    }
    return result;
  };

  const examKeys = ['studyInstanceUID', 'accessionNumber', 'studyId', 'examId'];
  const identityKeys = ['patientId', ...examKeys, 'procedureId'];
  const stableId = value => typeof value === 'string' && /^[\w.:-]{1,200}$/.test(value.trim()) ? value.trim() : null;
  const structuredFields = ['procedureCode', 'examCode', 'bodyPart', 'protocol', 'studyDescription', 'modality'];

  const routeStudyId = () => {
    const url = new URL(globalThis.location?.href || 'about:blank');
    if (url.origin !== 'https://pacs.evacenter.com') return null;
    return url.pathname.match(/^\/(?:viewer|reportfullscreen)\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/?$/i)?.[1].toLowerCase() || null;
  };

  async function loadStudy(studyId) {
    const operationName = 'getStudyOverlayData';
    const response = await fetch('https://api.evacenter.com/graphql/', {
      method: 'POST', credentials: 'include', redirect: 'error', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      signal: AbortSignal.timeout(1500),
      body: JSON.stringify({ operationName, variables: { id: studyId },
        query: 'query getStudyOverlayData($id: UUID) { study(id: $id) { id dicomDescription patient { id } } }' }),
    });
    if (!response.ok) return null;
    const result = await response.json();
    const study = result?.data?.study;
    const patientId = stableId(study?.patient?.id);
    if (result?.errors?.length || study?.id?.toLowerCase() !== studyId || !patientId) return null;
    return { studyId, patientId, description: typeof study.dicomDescription === 'string' ? study.dicomDescription.slice(0, 500) : '' };
  }

  EV.hasStrongExamIdentity = identity => Boolean(stableId(identity?.patientId) && examKeys.some(key => stableId(identity[key])));

  EV.getExamSnapshot = (verifiedStudy) => {
    const exam = document.querySelector('[data-testid="study-reason-trigger"]');
    const patient = document.querySelector('#patient-info-minimize-tabs-section');
    const routeId = routeStudyId();
    const scope = exam?.closest('[data-study-id], [data-exam-id]')
      || (routeId && document.querySelector(`[data-study-id="${routeId}"]`));
    const attributes = { ...scope?.dataset, ...exam?.dataset };
    attributes.studyInstanceUID ??= attributes.studyInstanceUid;
    const identity = Object.fromEntries(identityKeys.map(key => [key, stableId(attributes[key])]));
    const clinical = Object.fromEntries(structuredFields.map(key => [key, attributes[key]?.trim().slice(0, 500)]));
    const { patientName, examName } = EV.getPatientContext();
    const patientId = stableId(patient?.dataset.patientId);
    const domStudyId = identity.studyId?.toLowerCase();
    const study = verifiedStudy?.studyId === routeId ? verifiedStudy : null;
    const conflict = (identity.patientId && patientId && identity.patientId !== patientId)
      || (routeId && domStudyId && routeId !== domStudyId);
    const domPatient = identity.patientId || patientId;
    const snapshot = {
      identity, clinical, routeStudyId: routeId, patientName, examName,
      capturedAt: new Date().toISOString(), source: 'structured_dom',
    };
    if (conflict || (study && domPatient && study.patientId !== domPatient)) {
      return { ...snapshot, identity: {}, source: 'unavailable', captureReason: 'CONFLICTING_IDENTITY_SOURCES' };
    }
    if (routeId && !domStudyId) {
      // A detached header may still describe another study during a route transition.
      for (const key of ['accessionNumber', 'studyInstanceUID', 'examId', 'procedureId']) identity[key] = null;
    }
    identity.studyId = routeId || identity.studyId;
    // A patient read separately from the route can still belong to the previous screen.
    identity.patientId = study?.patientId || (!routeId || domStudyId === routeId ? domPatient : null);
    if (study) {
      clinical.studyDescription ||= study.description || undefined;
      snapshot.examName ||= clinical.studyDescription;
      snapshot.source = 'pacs_study';
    }
    if (!EV.hasStrongExamIdentity(identity)) {
      snapshot.source = 'unavailable';
      snapshot.captureReason = 'INSUFFICIENT_STRUCTURED_IDENTITY';
    }
    snapshot.examContextId = EV.resolveExamContext?.(snapshot.examName, clinical)?.id ?? null;
    return snapshot;
  };

  EV.captureExamSnapshot = async () => {
    const before = EV.getExamSnapshot();
    const studyId = before.routeStudyId;
    if (!studyId || EV.hasStrongExamIdentity(before.identity)) return before;
    const study = await loadStudy(studyId).catch(() => null);
    const after = EV.getExamSnapshot(study);
    if (after.routeStudyId !== studyId || EV.hasStrongExamIdentity(after.identity) || after.captureReason === 'CONFLICTING_IDENTITY_SOURCES') return after;
    return { ...after, captureReason: 'PACS_STUDY_LOOKUP_UNAVAILABLE' };
  };

  EV.compareExamIdentity = (saved, current) => {
    const patient = stableId(saved?.patientId);
    const currentPatient = stableId(current?.patientId);
    if (patient && currentPatient && patient !== currentPatient) {
      return { status: 'MISMATCH', reason: 'MISMATCH_PATIENT', field: 'patientId' };
    }
    if (patient && currentPatient) {
      const comparable = examKeys.filter(key => stableId(saved[key]) && stableId(current[key]));
      const different = comparable.find(key => stableId(saved[key]) !== stableId(current[key]));
      if (different) return { status: 'MISMATCH', reason: 'MISMATCH_EXAM', field: different };
      if (comparable.length) return { status: 'MATCH', reason: 'STRUCTURED_IDENTITY_MATCH', field: comparable[0] };
    }
    return { status: 'UNAVAILABLE', reason: !EV.hasStrongExamIdentity(saved) ? 'ORIGINAL_IDENTITY_INSUFFICIENT'
      : !EV.hasStrongExamIdentity(current) ? 'CURRENT_IDENTITY_INSUFFICIENT' : 'NO_SHARED_EXAM_IDENTIFIER' };
  };

  EV.observeExamIdentity = (original, current) => {
    const comparison = EV.compareExamIdentity(original?.identity, current?.identity);
    if (comparison.status === 'MISMATCH') return comparison;
    if (original?.routeStudyId && current?.routeStudyId && original.routeStudyId !== current.routeStudyId) {
      return { status: 'MISMATCH', reason: 'MISMATCH_EXAM', field: 'studyId' };
    }
    return comparison;
  };

  async function captureWithRetry(evaluate, limit = 3) {
    let snapshot, result, retryReason;
    for (let attempt = 1; attempt <= limit; attempt++) {
      snapshot = await EV.captureExamSnapshot().catch(() => ({ capturedAt: new Date().toISOString(), source: 'unavailable', captureReason: 'IDENTITY_CAPTURE_FAILED' }));
      result = evaluate(snapshot);
      if (result.status !== 'UNAVAILABLE' || attempt === limit) {
        return { snapshot, result, attempts: attempt, retryReason };
      }
      retryReason = snapshot.captureReason || result.reason;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  }
  EV.captureInitialExamIdentity = async () => (await captureWithRetry(snapshot => ({
    status: EV.hasStrongExamIdentity(snapshot.identity) ? 'MATCH' : 'UNAVAILABLE',
  }))).snapshot;
  EV.confirmExamIdentity = original => captureWithRetry(snapshot => EV.observeExamIdentity(original, snapshot),
    EV.hasStrongExamIdentity(original?.identity) ? 3 : 1);

  // Inspect synchronous DOM/route changes while capture or processing is active.
  EV.watchExamIdentity = (original, onChange) => {
    if (typeof document === 'undefined') return () => {};
    let stopped = false;
    const check = () => {
      if (stopped) return;
      const current = EV.getExamSnapshot();
      const result = EV.observeExamIdentity(original, current);
      if (result.status === 'MISMATCH') {
        stop();
        onChange(current, result);
      }
    };
    const observer = new MutationObserver(check);
    const interval = setInterval(check, 200);
    const stop = () => {
      stopped = true;
      observer.disconnect();
      clearInterval(interval);
      window.removeEventListener('popstate', check);
      window.removeEventListener('hashchange', check);
      globalThis.navigation?.removeEventListener('currententrychange', check);
    };
    observer.observe(document.documentElement, { childList: true, attributes: true, subtree: true,
      attributeFilter: ['data-patient-id', 'data-study-id', 'data-exam-id', 'data-accession-number', 'data-study-instance-uid'] });
    window.addEventListener('popstate', check);
    window.addEventListener('hashchange', check);
    globalThis.navigation?.addEventListener('currententrychange', check);
    check();
    return stop;
  };
})();
