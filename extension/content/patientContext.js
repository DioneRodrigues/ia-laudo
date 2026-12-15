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

  // The PACS worklist opens /viewer/<StudyWorklistType.id>; the viewer and
  // report route use that persisted resource key (see docs/EXAM_IDENTITY.md).
  const verifiedRouteId = snapshot => {
    const routeId = stableId(snapshot?.routeStudyId);
    return routeId && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(routeId)
      && routeId.toLowerCase() === stableId(snapshot.identity?.studyId)?.toLowerCase() ? routeId.toLowerCase() : null;
  };
  const hasPatientExamPair = identity => Boolean(stableId(identity?.patientId) && examKeys.some(key => stableId(identity[key])));
  EV.hasStrongExamIdentity = snapshot => Boolean(verifiedRouteId(snapshot) || hasPatientExamPair(snapshot?.identity));

  async function loadStudy(studyId) {
    try {
      const operationName = 'getStudyOverlayData';
      const response = await fetch('https://api.evacenter.com/graphql/', {
        method: 'POST', credentials: 'include', redirect: 'error', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        signal: AbortSignal.timeout(1500),
        body: JSON.stringify({ operationName, variables: { id: studyId },
          query: 'query getStudyOverlayData($id: UUID) { study(id: $id) { id dicomDescription patient { id } } }' }),
      });
      if (!response.ok) return { reason: 'PACS_HTTP_ERROR', status: response.status };
      const result = await response.json();
      if (result?.errors?.length) return { reason: 'PACS_GRAPHQL_ERROR' };
      const study = result?.data?.study;
      if (!study) return { reason: 'PACS_STUDY_MISSING' };
      if (typeof study.id !== 'string' || study.id.toLowerCase() !== studyId) return { reason: 'PACS_STUDY_ID_CONFLICT' };
      return { study: { studyId, patientId: stableId(study.patient?.id),
        description: typeof study.dicomDescription === 'string' ? study.dicomDescription.slice(0, 500) : '' } };
    } catch (error) {
      return { reason: /^(?:Abort|Timeout)Error$/.test(error.name) ? 'PACS_LOOKUP_TIMEOUT' : 'PACS_LOOKUP_FAILED' };
    }
  }

  const fieldEvidence = snapshot => Object.fromEntries(identityKeys.map(key => {
    const present = Boolean(stableId(snapshot.identity?.[key]));
    const route = key === 'studyId' && Boolean(verifiedRouteId(snapshot));
    const source = route ? 'viewer_route' : key === 'patientId' && snapshot.source === 'pacs_study'
      ? 'pacs_study' : 'structured_dom';
    return [key, { present, source: present ? source : undefined, strength: route ? 'strong' : 'supporting', stable: route }];
  }));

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
      capturedAt: new Date().toISOString(), source: routeId ? 'viewer_route' : 'structured_dom',
    };
    if (conflict || (study?.patientId && domPatient && study.patientId !== domPatient)) {
      const conflicting = { ...snapshot, identity: {}, captureReason: 'CONFLICTING_IDENTITY_SOURCES' };
      return { ...conflicting, fields: fieldEvidence(conflicting) };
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
    if (!EV.hasStrongExamIdentity(snapshot)) snapshot.captureReason = 'INSUFFICIENT_STRUCTURED_IDENTITY';
    if (!Object.values(identity).some(Boolean)) snapshot.source = 'unavailable';
    snapshot.fields = fieldEvidence(snapshot);
    snapshot.examContextId = EV.resolveExamContext?.(snapshot.examName, clinical)?.id ?? null;
    return snapshot;
  };

  EV.captureExamSnapshot = async ({ enrich = false } = {}) => {
    const before = EV.getExamSnapshot();
    const studyId = before.routeStudyId;
    if (!studyId || !enrich || before.captureReason === 'CONFLICTING_IDENTITY_SOURCES') {
      return { ...before, enrichmentStatus: 'not_requested' };
    }
    const lookup = await loadStudy(studyId);
    const after = EV.getExamSnapshot(lookup.study);
    if (after.routeStudyId !== studyId) return { ...after, enrichmentStatus: 'discarded_route_changed' };
    if (lookup.reason === 'PACS_STUDY_ID_CONFLICT') {
      const conflicting = { ...after, identity: {}, captureReason: 'CONFLICTING_IDENTITY_SOURCES',
        enrichmentStatus: 'PACS_STUDY_LOOKUP_UNAVAILABLE', enrichmentReason: lookup.reason };
      return { ...conflicting, fields: fieldEvidence(conflicting) };
    }
    return { ...after, enrichmentStatus: lookup.study ? 'available' : 'PACS_STUDY_LOOKUP_UNAVAILABLE',
      enrichmentReason: lookup.reason, enrichmentHttpStatus: lookup.status };
  };

  EV.compareExamIdentity = (original, active) => {
    const saved = original?.identity, current = active?.identity;
    const patient = stableId(saved?.patientId), currentPatient = stableId(current?.patientId);
    const route = verifiedRouteId(original), currentRoute = verifiedRouteId(active);
    const patientPair = Boolean(patient && patient === currentPatient);
    const sameRoute = Boolean(route && route === currentRoute);
    const comparable = examKeys.filter(key => key === 'studyId' && route && currentRoute
      || (patientPair || sameRoute) && stableId(saved[key]) && stableId(current[key]));
    const getValue = (identity, key, verified) => key === 'studyId' && route && currentRoute ? verified : stableId(identity[key]);
    const different = comparable.filter(key => getValue(saved, key, route) !== getValue(current, key, currentRoute));
    const missingFields = identityKeys.filter(key => !stableId(saved?.[key]) || !stableId(current?.[key]));
    const evidence = (status, reason, matchedBy = [], mismatchedBy = []) => ({
      status, reason, field: mismatchedBy[0] || matchedBy[0], matchedBy, mismatchedBy, missingFields,
      confidence: status === 'UNAVAILABLE' ? 'insufficient' : route && currentRoute ? 'strong' : 'structured_pair',
    });
    if (patient && currentPatient && patient !== currentPatient) {
      return evidence('MISMATCH', 'MISMATCH_PATIENT', [], ['patientId', ...different]);
    }
    if (different.length) return evidence('MISMATCH', 'MISMATCH_EXAM', [], different);
    if (comparable.length) {
      return evidence('MATCH', 'STRUCTURED_IDENTITY_MATCH', route && currentRoute ? ['studyId'] : comparable);
    }
    return evidence('UNAVAILABLE', !EV.hasStrongExamIdentity(original) ? 'ORIGINAL_IDENTITY_INSUFFICIENT'
      : !EV.hasStrongExamIdentity(active) ? 'CURRENT_IDENTITY_INSUFFICIENT' : 'NO_SHARED_EXAM_IDENTIFIER');
  };

  EV.observeExamIdentity = (original, current) => {
    const comparison = EV.compareExamIdentity(original, current);
    if (comparison.status === 'MISMATCH') return comparison;
    // A route change still invalidates an operation if another source temporarily conflicts.
    if (original?.routeStudyId && current?.routeStudyId && original.routeStudyId !== current.routeStudyId) {
      return { ...comparison, status: 'MISMATCH', reason: 'MISMATCH_EXAM', field: 'studyId',
        matchedBy: [], mismatchedBy: ['studyId'], confidence: 'strong' };
    }
    return comparison;
  };

  async function captureWithRetry(evaluate, limit = 3, options) {
    let snapshot, result, retryReason;
    for (let attempt = 1; attempt <= limit; attempt++) {
      snapshot = await EV.captureExamSnapshot(options).catch(() => ({ capturedAt: new Date().toISOString(), source: 'unavailable', captureReason: 'IDENTITY_CAPTURE_FAILED' }));
      result = evaluate(snapshot);
      if (result.status !== 'UNAVAILABLE' || attempt === limit) {
        return { snapshot, result, attempts: attempt, retryReason };
      }
      retryReason = snapshot.captureReason || result.reason;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  }
  EV.captureInitialExamIdentity = async () => (await captureWithRetry(snapshot => ({
    status: EV.hasStrongExamIdentity(snapshot) ? 'MATCH' : 'UNAVAILABLE',
  }), 3, { enrich: true })).snapshot;
  EV.confirmExamIdentity = original => captureWithRetry(snapshot => EV.observeExamIdentity(original, snapshot),
    EV.hasStrongExamIdentity(original) ? 3 : 1);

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
