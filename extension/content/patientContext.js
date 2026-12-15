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

  const identityFields = {
    patientId: 'PATIENT_CHANGED',
    accessionNumber: 'ACCESSION_CHANGED',
    studyInstanceUID: 'STUDY_CHANGED',
    studyId: 'STUDY_CHANGED',
    examId: 'EXAM_CHANGED',
    procedureId: 'EXAM_CHANGED',
  };
  const stableId = value => typeof value === 'string' && /^[\w.:-]{1,200}$/.test(value.trim()) ? value.trim() : null;
  const structuredFields = ['procedureCode', 'examCode', 'bodyPart', 'protocol', 'studyDescription', 'modality'];
  const examKeys = ['accessionNumber', 'studyInstanceUID', 'studyId', 'examId'];

  const routeStudyId = () => {
    const url = new URL(location.href);
    if (url.origin !== 'https://pacs.evacenter.com') return null;
    return url.pathname.match(/^\/(?:viewer|reportfullscreen)\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/?$/i)?.[1].toLowerCase() || null;
  };

  async function loadStudy(studyId) {
    const operationName = 'getStudyOverlayData';
    const response = await fetch('https://api.evacenter.com/graphql/', {
      method: 'POST', credentials: 'include', redirect: 'error', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ operationName, variables: { id: studyId },
        query: 'query getStudyOverlayData($id: UUID) { study(id: $id) { id dicomDescription patient { id } } }' }),
    });
    if (!response.ok) return null;
    const result = await response.json();
    const study = result?.data?.study;
    if (result?.errors?.length || study?.id?.toLowerCase() !== studyId || !stableId(study.patient?.id)) return null;
    return { studyId, patientId: study.patient.id, description: typeof study.dicomDescription === 'string' ? study.dicomDescription.slice(0, 500) : '' };
  }

  EV.getExamSnapshot = (verifiedStudy) => {
    const exam = document.querySelector('[data-testid="study-reason-trigger"]');
    const scope = exam?.closest('[data-study-id], [data-exam-id]') || exam;
    const patient = document.querySelector('#patient-info-minimize-tabs-section');
    const studyId = routeStudyId();
    const attributes = { ...scope?.dataset, ...exam?.dataset };
    attributes.studyInstanceUID ??= attributes.studyInstanceUid;
    const identity = Object.fromEntries(Object.keys(identityFields).map(key => [key, stableId(attributes[key])]));
    const patientId = stableId(patient?.dataset.patientId);
    if ((identity.patientId && patientId && identity.patientId !== patientId)
      || (studyId && identity.studyId && studyId !== identity.studyId.toLowerCase())) return { identity: {}, clinical: {} };
    const domStudyId = identity.studyId?.toLowerCase();
    identity.patientId ||= patientId;
    identity.studyId = studyId || identity.studyId;
    if (verifiedStudy && verifiedStudy.studyId === identity.studyId) {
      const verifiedPatient = stableId(verifiedStudy.patientId);
      if (!verifiedPatient || (identity.patientId && identity.patientId !== verifiedPatient)) return { identity: {}, clinical: {} };
      identity.patientId = verifiedPatient;
    }
    const clinical = Object.fromEntries(structuredFields.map(key => [key, attributes[key]?.trim().slice(0, 500)]));
    clinical.studyDescription ||= verifiedStudy && verifiedStudy.studyId === identity.studyId ? verifiedStudy.description : undefined;
    return { identity, clinical, domStudyId, examName: EV.getPatientContext().examName };
  };

  EV.captureExamSnapshot = async () => {
    const before = EV.getExamSnapshot();
    const studyId = routeStudyId();
    if (!studyId || before.identity.studyId !== studyId) return before;
    if (before.identity.patientId && before.identity.studyId === before.domStudyId) return before;
    const study = await loadStudy(studyId).catch(() => null);
    const after = EV.getExamSnapshot();
    if (!study || after.identity.studyId !== studyId) {
      return { ...after, identity: { ...after.identity, patientId: null } };
    }
    // Retain the verified patient binding only when it was needed for the live snapshot.
    return { ...EV.getExamSnapshot(study), verifiedStudy: study };
  };

  EV.compareExamIdentity = (saved, current) => {
    for (const [key, reason] of Object.entries(identityFields)) {
      if (saved?.[key] && current?.[key] && saved[key] !== current[key]) return reason;
    }
    if (!saved?.patientId || !current?.patientId || !examKeys.some(key => saved[key] && saved[key] === current[key])
      || Object.keys(identityFields).some(key => saved[key] && !current[key])) return 'EXAM_IDENTITY_UNAVAILABLE';
    return null;
  };
})();
