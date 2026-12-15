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

const normalizeLabel = (value) => normalize(value.replace(/\p{Pd}+/gu, " "));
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
    return { ...unknown, ambiguous: true, candidates: matches.map(match => match.id) };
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

export function resolveExamContext(examName, structured, dictation) {
  const label = resolveLabel(examName);
  const codes = ['procedureCode', 'examCode', 'bodyPart', 'protocol', 'studyDescription', 'modality'];
  const resolved = codes.map(key => resolveLabel(structured?.[key])).filter(item => item.id);
  const ids = new Set(resolved.map(item => item.id));
  if (ids.size > 1) return { ...label, id: null, label: null, matchedAlias: null, ambiguous: true, structuredConflict: true };
  if (ids.size === 1) return { ...resolved[0], originalName: label.originalName, source: 'structured' };
  if (label.ambiguous) {
    const inferred = resolveDictatedExam(dictation);
    if (inferred && label.candidates.includes(inferred)) {
      return { ...resolveLabel(inferred), originalName: label.originalName, source: 'dictation' };
    }
  }
  return label;
}

export function resolveExamMetadata(examName, context = resolveExamContext(examName)) {
  return {
    name: context.originalName,
    normalizedName: normalizeLabel(context.originalName),
    contextId: context.id,
    contextLabel: context.label,
    matchedAlias: context.matchedAlias,
    source: context.source || (context.id ? "exam_alias" : null),
    resolution: context.id ? "automatic" : "unresolved",
  };
}
