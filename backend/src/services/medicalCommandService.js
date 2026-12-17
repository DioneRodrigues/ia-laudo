import { audit, fail, invalid, textField, transaction, validateBody } from './authService.js';
import { normalizeForMatch, getMedicalCommandCatalog } from './commandProcessor.js';
import { EXAM_CATALOG } from '../config/examCatalog.js';
import { SYSTEM_COMMANDS } from '../config/systemCommands.js';
const contexts = new Set([...EXAM_CATALOG.map(e => e.id), 'global']);
const reserved = new Set(SYSTEM_COMMANDS.flatMap(c => c.aliases.map(normalizeForMatch)));
const include = { aliases: { where: { active: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } };
export function commandId(id) {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) invalid();
  return id;
}
export const commandDTO = c => ({ ...c, aliases: c.aliases.map(a => a.alias), exams: [c.examContextId],
  category: EXAM_CATALOG.find(e => e.id === c.examContextId)?.label || 'Global' });
function attributes(body, creating) {
  validateBody(body, ['label', 'replacement', 'examContextId', 'aliases', 'active'], creating ? ['label', 'replacement', 'examContextId', 'aliases'] : []);
  if (!Object.keys(body).length) invalid();
  const data = {};
  if (body.label !== undefined) data.label = textField(body.label);
  if (body.replacement !== undefined) {
    if (typeof body.replacement !== 'string' || !body.replacement.trim() || body.replacement.length > 30000) invalid();
    data.replacement = body.replacement; // Preserve every newline, accent and placeholder.
  }
  if (body.examContextId !== undefined) {
    if (!contexts.has(body.examContextId)) invalid();
    data.examContextId = body.examContextId;
  }
  if (body.active !== undefined) {
    if (typeof body.active !== 'boolean') invalid();
    data.active = body.active;
  }
  let aliases;
  if (body.aliases !== undefined) {
    if (!Array.isArray(body.aliases) || !body.aliases.length || body.aliases.length > 100) invalid();
    aliases = body.aliases.map(alias => {
      alias = textField(alias, 300);
      const normalizedAlias = normalizeForMatch(alias);
      if (!normalizedAlias || reserved.has(normalizedAlias)) invalid();
      return { alias, normalizedAlias };
    });
    if (new Set(aliases.map(a => a.normalizedAlias)).size !== aliases.length) fail('ALIAS_CONFLICT', 'Expressões duplicadas após normalização.', 409);
  }
  return { data, aliases };
}
export function createMedicalCommandService(database) {
  const available = () => { if (!database) fail('DATABASE_NOT_CONFIGURED', 'Banco de dados indisponível.', 503); };
  async function owner(tx, id, writing = false) {
    const user = await tx.user.findUnique({ where: { id: commandId(id) } });
    if (!user || user.role !== 'DOCTOR' || writing && !user.active) fail('DOCTOR_NOT_FOUND', 'Médico não encontrado ou indisponível.', 404);
  }
  async function getRecord(tx, id, doctorUserId) {
    const command = await tx.medicalCommand.findFirst({ where: { id: commandId(id), ...(doctorUserId ? { doctorUserId } : {}) }, include });
    if (!command) fail('MEDICAL_COMMAND_NOT_FOUND', 'Comando não encontrado.', 404);
    return command;
  }
  return {
    async list(doctorUserId, includeInactive = false) {
      available(); await owner(database, doctorUserId);
      return (await database.medicalCommand.findMany({ where: { doctorUserId, ...(!includeInactive ? { active: true } : {}) }, include, orderBy: [{ label: 'asc' }, { id: 'asc' }] })).map(commandDTO);
    },
    async get(id, doctorUserId) { available(); return commandDTO(await getRecord(database, id, doctorUserId)); },
    async save({ id, doctorUserId, body, actorUserId }) {
      available(); const { data, aliases } = attributes(body, !id);
      // Serializable predicate reads prevent concurrent aliases from bypassing uniqueness.
      // Retry uses the same transaction helper as existing session/user mutations.
      return transaction(database, async tx => {
        const previous = id ? await getRecord(tx, id, doctorUserId) : null;
        const ownerId = previous?.doctorUserId || doctorUserId;
        await owner(tx, ownerId, true);
        const next = { active: true, ...previous, ...data };
        const nextAliases = aliases || previous.aliases;
        if (next.active) {
          const conflict = await tx.medicalCommand.findFirst({ where: {
            doctorUserId: ownerId, active: true, ...(id ? { id: { not: id } } : {}),
            // Global commands run in every exam; reject ambiguous global/exam overlaps too.
            ...(next.examContextId === 'global' ? {} : { examContextId: { in: [next.examContextId, 'global'] } }),
            aliases: { some: { active: true, normalizedAlias: { in: nextAliases.map(a => a.normalizedAlias) } } },
          } });
          if (conflict) fail('ALIAS_CONFLICT', 'Uma expressão já pertence a um comando ativo neste contexto.', 409);
        }
        const command = id ? await tx.medicalCommand.update({ where: { id }, data: { ...data, updatedBy: actorUserId } })
          : await tx.medicalCommand.create({ data: { ...data, doctorUserId: ownerId, createdBy: actorUserId, updatedBy: actorUserId } });
        if (aliases) {
          await tx.medicalCommandAlias.deleteMany({ where: { medicalCommandId: command.id } });
          await tx.medicalCommandAlias.createMany({ data: aliases.map(a => ({ ...a, medicalCommandId: command.id })) });
        }
        const before = new Set(previous?.aliases.map(a => a.normalizedAlias) || []);
        const after = new Set(nextAliases.map(a => a.normalizedAlias));
        const metadata = { doctorUserId: ownerId, fields: Object.keys(body),
          aliasesAdded: [...after].filter(a => !before.has(a)).length, aliasesRemoved: [...before].filter(a => !after.has(a)).length };
        await audit(tx, actorUserId, id ? 'MEDICAL_COMMAND_UPDATED' : 'MEDICAL_COMMAND_CREATED', 'MedicalCommand', command.id, metadata);
        if (previous && previous.active !== next.active) await audit(tx, actorUserId,
          next.active ? 'MEDICAL_COMMAND_ACTIVATED' : 'MEDICAL_COMMAND_DISABLED', 'MedicalCommand', command.id, { doctorUserId: ownerId });
        return commandDTO(await getRecord(tx, command.id, ownerId));
      });
    },
    async remove(id, actorUserId) {
      available();
      return transaction(database, async tx => {
        const command = await getRecord(tx, id);
        await tx.medicalCommand.delete({ where: { id: command.id } });
        await audit(tx, actorUserId, 'MEDICAL_COMMAND_DELETED', 'MedicalCommand', command.id, { doctorUserId: command.doctorUserId });
      });
    },
    async history(id) {
      available(); await getRecord(database, id);
      return database.auditEvent.findMany({ where: { entityType: 'MedicalCommand', entityId: id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 200 });
    },
  };
}
export function createCommandRuntime(database, source = process.env.MEDICAL_COMMAND_SOURCE || 'legacy') {
  if (!['legacy', 'database'].includes(source)) throw new Error('MEDICAL_COMMAND_SOURCE_INVALID');
  const service = createMedicalCommandService(database);
  return { source,
    async validateUsage(request, pipeline) {
      if (!pipeline || !request.user) return pipeline;
      const usages = [...(Array.isArray(pipeline.commands) ? pipeline.commands : []),
        ...(Array.isArray(pipeline.filterDetails?.commandCandidates) ? pipeline.filterDetails.commandCandidates : [])];
      if (usages.length > 1000) invalid();
      const records = new Map();
      for (const usage of usages) {
        if (!usage || typeof usage !== 'object') invalid();
        if (usage.medicalCommandId) {
          const id = commandId(usage.medicalCommandId);
          if (!records.has(id)) records.set(id, await service.get(id, request.user.id));
          usage.id = id;
          usage.examContextId = records.get(id).examContextId;
        }
        usage.doctorUserId = request.user.id;
      }
      return pipeline;
    }, async load(request) {
    if (source === 'legacy') return getMedicalCommandCatalog();
    if (!request.user) fail('AUTH_REQUIRED', 'Autenticação necessária.', 401);
    if (request.user.role !== 'DOCTOR') return [];
    return service.list(request.user.id);
  } };
}
