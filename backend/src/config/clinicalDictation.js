export const normalizeClinical = (text) => String(text || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
export const PATIENT_MOVEMENT = /^(?:(?:abaixa|abaixe|levanta|levante) (?:esse |este |o |a )?(?:braco|mao)|(?:dobra|dobre) (?:esse |este |o )?joelho)\b/u;
export const DICTATION_PATTERNS = {
  instruction: /\b(respira|respire|prenda a respiracao|ench[ae](?: bem)? o peito|pode respirar|deite|vire|levante|(?:va|ir) ao banheiro|esvazie a bexiga|coloque (?:o pe|o calcanhar|um calcanhar)|pode se vestir)\b/,
  question: /^(voce|a senhora|o senhor|ja fez|teve|tem|alguma cirurgia|algum cancer|algum nodulo|sente dor|esta sentindo|usa medicamento)\b/,
  patient: /^(sim|nao[, ]|eu|ja fiz|fiz|tive|tenho|sinto|uso|minha|meu)\b/,
  conversation: /\b(senhora|senhor|voce|ta legal|tudo bem|obrigad[oa]|consulta|convenio|pagamento|recepcao|ano passado|eu|minha|meu|tenho|tive|fiz)\b/,
  report: /^(observa-se|presenca d[eo]|ausencia d[aeo]|paciente refere|sem vascularizacao|textura|ecogenicidade|contornos|limites|bi[ -]?rads|ti[ -]?rads|chammas|hemangioma|nodulo|cistos?|imagens anecoicas|conclusao|miometrio|endometrio|ovario|utero|rim|figado|vesicula|coledoco|pancreas|baco|aorta|medindo|mede)\b/,
  axes: /\b(longitudinal|antero[ -]?posterior|ap|transversal|transverso)\b/,
};
export const EXAM_REPORT_TERMS = {
  axilas: /^(?:(?:a|as) )?(?:axilas?|(?:regiao|cadeia) axilar|linfonodos?)(?:\b)/u,
  tireoide: /^istmo[,: ]+\d+(?:[.,]\d+)?[.!]?$/,
  abdome: /^(rim|figado|vesicula|coledoco|pancreas|baco|aorta)\b/,
  mama: /^(?:(?:a|as) )?(?:mamilo|retroareolar|mamas?|bi[ -]?rads|qse|qsi|qie|qii|quadrante|tecido mamario|(?:pequen[oa]s? )?(?:cistos?|nodulos?|lesoes?|lesao|imagem anecoica))\b/u,
  transvaginal: /^(endometrio|miometrio|ovar(?:io)?|utero|diu)\b/,
};
export const NEXT_EXAM = /^(?:(?:ai|agora)[, ]+)?proximo exame\b/u;

export const ECTOPIC_BREAST_REPORT = /^(?:um pouquinho de |pequena quantidade de )?tecido mamario ectopico\b/u;
