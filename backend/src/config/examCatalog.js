// Catálogo determinístico: aliases são frases inteiras, nunca aproximações fuzzy.
// Adicione nomes do PACS/Eden na lista aliases do contexto canônico correspondente.
// O backend usa este módulo diretamente. Regenere o bundle da extensão com npm --prefix backend run build:extension.
export const EXAM_CATALOG = [
  {
    id: "mama",
    label: "Mama",
    aliases: [
      "ultrassonografia de mama",
      "ultrassonografia das mamas",
      "ultrassonografia mamária",
      "ultrassonografia mamaria",
      "ultrassom de mama",
      "ultrassom das mamas",
      "ultrassom mamário",
      "ultrassom mamario",
      "ecografia mamária",
      "ecografia mamaria",
      "us de mama",
      "us das mamas",
      "us mama",
      "us mamas",
      "usg de mama",
      "usg das mamas",
      "usg mama",
      "usg mamas",
      "usg mamária",
      "usg mamaria",
      "mama bilateral",
      "mamas bilateral",
      "mamas",
      "mama",
      "mamaria",
      "mamária",
      "second look",
      "second look mamario",
    ],
  },
  {
    id: "axilas",
    label: "Axilas",
    aliases: ["axilas", "axila", "axilar", "ultrassonografia de axilas", "ultrassom de axilas", "ecografia de axilas"],
  },
  {
    id: "tireoide",
    label: "Tireoide",
    aliases: [
      "ultrassonografia da tireoide com doppler",
      "ultrassonografia da tireóide com doppler",
      "ultrassonografia de tireoide com doppler",
      "ultrassonografia de tireóide com doppler",
      "ultrassonografia da tireoide",
      "ultrassonografia da tireóide",
      "ultrassonografia de tireoide",
      "ultrassonografia de tireóide",
      "ultrassonografia tireoide",
      "ultrassonografia tireóide",
      "ultrassom da tireoide",
      "ultrassom da tireóide",
      "ultrassom de tireoide",
      "ultrassom de tireóide",
      "ultrassom tireoide",
      "ultrassom tireóide",
      "ecografia da tireoide",
      "ecografia da tireóide",
      "ecografia de tireoide",
      "ecografia de tireóide",
      "us tireoide",
      "us tireóide",
      "usg tireoide",
      "usg tireóide",
      "doppler de tireoide",
      "doppler de tireóide",
      "doppler da tireoide",
      "doppler da tireóide",
      "tireoide com doppler",
      "tireóide com doppler",
      "tireoide",
      "tireóide",
    ],
  },
  {
    id: "transvaginal",
    label: "Transvaginal",
    aliases: [
      "ultrassonografia pélvica transvaginal",
      "ultrassonografia pelvica transvaginal",
      "ultrassonografia transvaginal",
      "ultrassom pélvico transvaginal",
      "ultrassom pelvico transvaginal",
      "ultrassom transvaginal",
      "ecografia pélvica transvaginal",
      "ecografia pelvica transvaginal",
      "ecografia transvaginal",
      "us transvaginal",
      "usg transvaginal",
      "us pélvica transvaginal",
      "us pelvica transvaginal",
      "usg pélvica transvaginal",
      "usg pelvica transvaginal",
      "pelve transvaginal",
      "pélvica transvaginal",
      "pelvica transvaginal",
      "transvaginal",
    ],
  },
  {
    id: "abdome",
    label: "Abdome",
    aliases: [
      "ultrassonografia de abdome total",
      "ultrassonografia do abdome total",
      "ultrassonografia de abdômen total",
      "ultrassonografia do abdômen total",
      "ultrassonografia abdominal total",
      "ultrassonografia de abdome superior",
      "ultrassonografia do abdome superior",
      "ultrassom de abdome total",
      "ultrassom do abdome total",
      "ultrassom de abdômen total",
      "ultrassom do abdômen total",
      "ultrassom abdominal total",
      "ultrassom de abdome superior",
      "ultrassom do abdome superior",
      "ecografia de abdome total",
      "ecografia do abdome total",
      "ecografia abdominal",
      "us abdome total",
      "us abdomen total",
      "usg abdome total",
      "usg abdomen total",
      "us abdome",
      "us abdomen",
      "usg abdome",
      "usg abdomen",
      "abdome total",
      "abdômen total",
      "abdomen total",
      "abdome superior",
      "abdômen superior",
      "abdomen superior",
      "abdome",
      "abdômen",
      "abdomen",
    ],
  },
  {
    id: "articulacao",
    label: "Articulação",
    aliases: ["articulação", "articulações", "punho", "cotovelo", "joelho", "ombro", "tornozelo"],
  },
];

const normalize = (value) =>
  String(value ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/\s+/gu, " ")
    .trim();

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const normalizeLabel = (value) => normalize(value.replace(/\p{Cf}/gu, "").replace(/[\p{Pd}()]+/gu, " ").replace(/[.!]+$/u, ""));
const COMPOSITE_EXAM_CONTEXTS = new Map(
  ['mamaria com axilas', 'mamária com axilas', 'mamas com axilas',
    'ultrassonografia mamaria com axilas', 'ultrassonografia mamária com axilas']
    .map(alias => [normalizeLabel(alias), ['mama', 'axilas']]),
);
const anatomy = { thyroid: 'tireoide', breast: 'mama', abdomen: 'abdome', scrotum: 'escroto' };
const catalogs = [...EXAM_CATALOG, { id: 'escroto', label: 'Escroto', aliases: ['escroto', 'escrotal'] }];

function resolveLabel(examName) {
  const originalName = typeof examName === "string" ? examName : "";
  const unknown = {
    id: null,
    label: null,
    matchedAlias: null,
    originalName,
  };

  const name = normalizeLabel(originalName);
  if (!name) return unknown;
  const contexts = COMPOSITE_EXAM_CONTEXTS.get(name);
  if (contexts) {
    return { id: contexts[0], label: contexts.map(id => EXAM_CATALOG.find(exam => exam.id === id).label).join(' + '),
      contexts: [...contexts], matchedAlias: name, originalName,
      matches: contexts.map(id => ({ id, matchedAlias: name })) };
  }
  if (/^estruturas superficiais axilas musculo ou tendao$/u.test(name)) {
    return { ...unknown, generic: true, candidates: ['axilas'],
      matches: [{ id: 'axilas', matchedAlias: 'axilas' }] };
  }
  if (/^(?:ultrassonografia|ultrassom|ecografia) (?:d[eo] )?(?:tendao|musculo)\b/u.test(name)) {
    return { ...unknown, id: 'unsupported', label: null, matchedAlias: null };
  }

  const matchName = Object.hasOwn(anatomy, name) ? anatomy[name] : name;
  const matches = catalogs.map((exam) => {
    const alias = exam.aliases
      .filter((candidate) =>
        new RegExp(
          `(?<![\\p{L}\\p{N}_])${escapeRegex(normalizeLabel(candidate))}(?![\\p{L}\\p{N}_])`,
          "u",
        ).test(matchName),
      )
      .sort((a, b) => normalizeLabel(b).length - normalizeLabel(a).length)[0];

    return alias
      ? {
          id: exam.id,
          label: exam.label,
          matchedAlias: alias,
          originalName,
        }
      : null;
  }).filter(Boolean);

  // Se o mesmo nome combinar com mais de uma especialidade, falha de forma segura.
  if (matches.length > 1 || (matches.length && /\bou\b/u.test(name.replace(/\bcom ou sem\b/gu, '')))) {
    return { ...unknown, ambiguous: true, generic: /\bou\b/u.test(name.replace(/\bcom ou sem\b/gu, '')), matches, candidates: matches.map(match => match.id) };
  }
  return matches[0] || unknown;
}

export function resolveDictatedExam(text) {
  const value = normalize(text);
  const thyroid = /\b(?:ti[ -]?rads|chammas)\b/u.test(value)
    && /\b(?:istmo|lobo direito|lobo esquerdo|tireoide)\b/u.test(value);
  const breast = /\bbi[ -]?rads\b/u.test(value)
    && /\b(?:mama[s]?|mamaria[s]?|retroareolar)\b/u.test(value);
  return thyroid === breast ? null : thyroid ? 'tireoide' : 'mama';
}

const structuredSources = ['procedureCode', 'examCode', 'bodyPart', 'protocol', 'modality', 'studyDescription'];

function clinicalEvidence(dictation) {
  const text = normalize(typeof dictation === 'string' ? dictation : '');
  const patterns = {
    tireoide: { lobos: /\blobo (?:direito|esquerdo)\b/u, istmo: /\bistmo\b/u, tireoide: /\btireoide\b/u,
      tireoidite: /\btireoidite\b/u, classificacao: /\b(?:ti[ -]?rads|chammas)\b/u },
    axilas: { 'axila direita': /\baxila direita\b/u, 'axila esquerda': /\baxila esquerda\b/u,
      axilas: /\baxilas\b/u, 'linfonodos axilares': /\blinfonodos? (?:axilar(?:es)?|da axila)\b/u,
      'cadeia ou região axilar': /\b(?:cadeia|regiao) axilar\b/u },
    escroto: { testiculo: /\btesticul[oa]s?\b/u, epididimo: /\bepididimo\b/u, hidrocele: /\bhidrocele\b/u,
      varicocele: /\bvaricocele\b/u, cordao: /\bcordao espermatico\b/u },
  };
  const signals = Object.fromEntries(Object.entries(patterns).map(([id, rules]) =>
    [id, Object.keys(rules).filter(key => rules[key].test(text))]));
  const classified = resolveDictatedExam(dictation);
  const rivalAxillary = /\b(?:tendao|tendinea|supraespinal|manguito rotador|musculo)\b/u.test(text);
  const candidates = [...new Set([...Object.keys(signals).filter(id => id === 'axilas'
    ? !rivalAxillary && (signals[id].length >= 2 || signals[id].includes('linfonodos axilares'))
    : signals[id].length >= 2 && (id !== 'tireoide' || signals[id].some(signal => ['tireoide', 'tireoidite', 'classificacao'].includes(signal)))), ...(classified ? [classified] : [])])];
  // Even a single anatomical signal on the other side prevents fallback.
  const rival = candidates.length === 1 && Object.entries(signals).some(([id, hits]) => id !== candidates[0] && id !== 'axilas' && hits.length);
  return { candidate: candidates.length === 1 && !rival ? candidates[0] : null, candidates, signals };
}

export function resolveExamContext(examName, structured, dictation, { routeStudyId } = {}) {
  const label = resolveLabel(examName);
  const sources = [...structuredSources, 'examName'].map((source, index) => {
    const raw = source === 'examName' ? examName : structured?.[source];
    const value = typeof raw === 'string' ? raw.slice(0, 1000) : '';
    const result = source === 'examName' ? label : resolveLabel(value);
    const matches = result.matches || (result.id ? [result] : []);
    return { source, value, normalizedValue: normalizeLabel(value), candidate: result.id,
      candidates: matches.map(item => item.id), matchedAliases: matches.map(item => item.matchedAlias),
      matchedRule: result.contexts ? 'composite_alias' : result.generic ? 'alternative_label' : matches.length ? 'catalog_alias' : null,
      priority: index + 1, generic: Boolean(result.generic), result };
  });
  const clinical = clinicalEvidence(dictation);
  const strong = sources.slice(0, -1).filter(entry => entry.candidate);
  const compositeLabel = label.contexts && strong.every(entry => entry.candidates.every(id => label.contexts.includes(id)));
  const structuredComposite = strong.find(entry => entry.result.contexts);
  const compatibleStructured = structuredComposite && strong.every(entry =>
    entry.candidates.every(id => structuredComposite.result.contexts.includes(id)));
  const conflict = !compositeLabel && !compatibleStructured && new Set(strong.map(entry => entry.candidate)).size > 1;
  const intrinsicAmbiguity = sources.some(entry => entry.result.ambiguous && !entry.generic);
  let selected = conflict ? null : compositeLabel ? sources.at(-1) : compatibleStructured ? structuredComposite : strong[0];
  let decisionReason = conflict ? 'CONFLICTING_STRUCTURED_SOURCES' : selected ? 'SPECIFIC_STRUCTURED_SOURCE' : 'INSUFFICIENT_EVIDENCE';
  if (!selected && !conflict && !intrinsicAmbiguity) {
    if (label.id) {
      selected = sources.at(-1);
      decisionReason = 'SPECIFIC_EXAM_LABEL';
    } else if (label.generic && label.candidates.includes(clinical.candidate)) {
      selected = { source: 'clinicalEvidence', result: resolveLabel(clinical.candidate) };
      decisionReason = 'CONSISTENT_CLINICAL_EVIDENCE';
    } else if (label.generic) decisionReason = 'GENERIC_LABEL_WITHOUT_SPECIFIC_EVIDENCE';
  }
  const ambiguous = conflict || (!selected && intrinsicAmbiguity);
  if (ambiguous && !conflict) decisionReason = 'MULTIPLE_CONTEXTS_IN_SPECIFIC_LABEL';
  const unsupported = ['escroto', 'unsupported'].includes(selected?.result.id);
  const status = ambiguous ? 'AMBIGUOUS' : unsupported ? 'UNSUPPORTED' : selected ? 'RESOLVED' : 'UNAVAILABLE';
  const contexts = unsupported || !selected ? [] : selected.result.contexts || [selected.result.id];
  if (contexts.length > 1) decisionReason = 'COMPOSITE_EXAM_CONTEXT';
  const compositeTrace = contexts.length > 1 ? { compositeMatch: true, primaryContext: contexts[0], resolvedContexts: contexts,
    matchedAlias: selected.result.matchedAlias } : {};
  const { originalName } = label;
  const candidateSources = sources.filter(entry => entry.candidates.length).map(({ source, candidates }) => ({ source, candidates }));
  if (clinical.candidates.length) candidateSources.push({ source: 'clinicalEvidence', candidates: clinical.candidates });
  const trace = {
    ...compositeTrace, originalName: originalName.slice(0, 1000), normalizedName: normalizeLabel(originalName).slice(0, 1000),
    ...(typeof routeStudyId === 'string' ? { routeStudyId: routeStudyId.slice(0, 200) } : {}),
    sources: sources.map(({ result, ...entry }) => entry), clinicalEvidence: clinical,
    mainSource: selected?.source, status, candidate: selected?.result.id, decisionReason, genericExamLabel: Boolean(label.generic),
    candidateContexts: [...new Set(candidateSources.flatMap(entry => entry.candidates))], candidateSources,
    conflictingSources: (conflict ? strong : ambiguous ? sources.filter(entry => entry.result.ambiguous && !entry.generic) : []).map(entry => entry.source),
    matchedAliases: [...new Set(sources.flatMap(entry => entry.matchedAliases).filter(Boolean))],
    events: ['EXAM_CONTEXT_RESOLUTION_STARTED', ...(candidateSources.length ? ['EXAM_CONTEXT_CANDIDATE'] : []),
      ...(sources.some(entry => entry.generic) ? ['EXAM_CONTEXT_GENERIC_LABEL'] : []), `EXAM_CONTEXT_${status}`],
  };
  return { ...(contexts.length > 1 ? { contexts } : {}), id: unsupported ? null : selected?.result.id ?? null, label: unsupported ? null : selected?.result.label ?? null,
    matchedAlias: selected?.result.matchedAlias ?? null, originalName, ambiguous, structuredConflict: conflict, trace,
    source: selected?.source === 'clinicalEvidence' ? 'dictation' : selected?.source === 'examName' ? undefined : selected ? 'structured' : undefined };
}

export function resolveExamMetadata(examName, context = resolveExamContext(examName)) {
  return {
    name: context.originalName,
    normalizedName: normalizeLabel(context.originalName),
    contextId: context.id,
    ...(context.contexts ? { contextIds: context.contexts } : {}),
    contextLabel: context.label,
    matchedAlias: context.matchedAlias,
    source: context.source || (context.id ? "exam_alias" : null),
    resolution: context.id ? "automatic" : "unresolved",
    contextTrace: context.trace,
  };
}


export const examContextIds = exam => exam?.contexts ?? (exam?.id ? [exam.id] : []);

export function applicableMedicalCommands(commands, exam) {
  const ids = examContextIds(exam);
  const rank = command => {
    const index = ids.findIndex(id => command.exams?.includes(id));
    return index < 0 ? ids.length : index;
  };
  const applicable = commands.filter(command => command.active !== false &&
    (command.exams?.includes('global') || ids.some(id => command.exams?.includes(id))));
  return ids.length > 1 ? applicable.sort((a, b) => rank(a) - rank(b) ||
    String(a.id).localeCompare(String(b.id))) : applicable;
}
