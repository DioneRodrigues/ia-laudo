import { audit, fail, invalid, textField, transaction, validateBody } from './authService.js';
import { LEGACY_PROMPTS } from './promptService.js';
export const PROMPT_KEYS = ['transcription.base', 'clinical_filter.base'];
function keyCheck(key) { if (!PROMPT_KEYS.includes(key)) invalid(); }
export function createPromptTemplateService(database) {
  const available = () => { if (!database) fail('DATABASE_NOT_CONFIGURED', 'Banco indisponível.', 503); };
  async function activate(tx, key, version, actor) {
    const prompt = await tx.promptTemplate.findUnique({ where: { key_version: { key, version } } });
    if (!prompt) fail('PROMPT_NOT_FOUND', 'Versão não encontrada.', 404);
    await tx.promptTemplate.updateMany({ where: { key, active: true }, data: { active: false } });
    const result = await tx.promptTemplate.update({ where: { id: prompt.id }, data: { active: true, activatedAt: new Date(), activatedBy: actor } });
    await audit(tx, actor, 'PROMPT_VERSION_ACTIVATED', 'PromptTemplate', prompt.id, { key, version });
    return result;
  }
  return {
    async list() { available(); return database.promptTemplate.findMany({ where: { active: true }, orderBy: { key: 'asc' } }); },
    async versions(key) { available(); keyCheck(key); return database.promptTemplate.findMany({ where: { key }, orderBy: { version: 'desc' } }); },
    async get(key) { available(); keyCheck(key); return database.promptTemplate.findFirst({ where: { key, active: true } }); },
    async create(key, body, actor) {
      available(); keyCheck(key); validateBody(body, ['name', 'content']);
      const name = textField(body.name); if (typeof body.content !== 'string' || !body.content.trim() || body.content.length > 30000) invalid();
      try {
        return await transaction(database, async tx => {
          const previous = await tx.promptTemplate.findFirst({ where: { key }, orderBy: { version: 'desc' } });
          const result = await tx.promptTemplate.create({ data: { key, name, content: body.content, version: (previous?.version || 0) + 1, createdBy: actor } });
          await audit(tx, actor, 'PROMPT_VERSION_CREATED', 'PromptTemplate', result.id, { key, version: result.version });
          return result;
        });
      } catch (e) { if (e.code === 'P2002') fail('PROMPT_VERSION_CONFLICT', 'Outra versão foi criada. Atualize e tente novamente.', 409); throw e; }
    },
    async activate(key, value, actor) {
      available(); keyCheck(key); const version = Number(value); if (!Number.isSafeInteger(version) || version < 1) invalid();
      return transaction(database, tx => activate(tx, key, version, actor));
    },
    async bootstrap(actor = null) {
      available();
      return transaction(database, async tx => {
        const created = [];
        for (const key of PROMPT_KEYS) {
          if (await tx.promptTemplate.findFirst({ where: { key } })) continue;
          const result = await tx.promptTemplate.create({ data: { key, name: key === 'transcription.base' ? 'Transcrição' : 'Filtro clínico', version: 1, content: LEGACY_PROMPTS[key], createdBy: actor } });
          await audit(tx, actor, 'PROMPT_VERSION_CREATED', 'PromptTemplate', result.id, { key, version: 1, source: 'bootstrap' });
          await activate(tx, key, 1, actor); created.push(key);
        }
        return created;
      });
    },
  };
}
