import { audit, fail, invalid, textField, transaction, validateBody } from './authService.js';
import { commandId } from './medicalCommandService.js';
import { normalizeForMatch } from './commandProcessor.js';
export function vocabularyLimit(env = process.env) {
  const value = Number(env.MAX_DOCTOR_VOCABULARY_TERMS ?? 300);
  if (!Number.isInteger(value) || value < 1 || value > 1000) throw new Error('MAX_DOCTOR_VOCABULARY_TERMS_INVALID');
  return value;
}
export function createDoctorAiProfileService(database, { maxTerms = vocabularyLimit() } = {}) {
  const available = () => { if (!database) fail('DATABASE_NOT_CONFIGURED', 'Banco indisponível.', 503); };
  async function owner(tx, id) {
    const user = await tx.user.findUnique({ where: { id: commandId(id) }, select: { id: true, role: true, name: true } });
    if (!user || user.role !== 'DOCTOR') fail('DOCTOR_NOT_FOUND', 'Médico não encontrado.', 404);
    return user;
  }
  return {
    async get(id) {
      available(); await owner(database, id);
      return await database.doctorProfile.findUnique({ where: { userId: id }, select: { userId: true, transcriptionContext: true, speechNotes: true, active: true, updatedAt: true, updatedBy: true } })
        || { userId: id, transcriptionContext: '', speechNotes: '', active: true, updatedAt: null };
    },
    async update(id, body, actor) {
      available(); validateBody(body, ['transcriptionContext', 'speechNotes', 'active'], []);
      if (!Object.keys(body).length) invalid();
      for (const key of ['transcriptionContext', 'speechNotes']) if (body[key] !== undefined && (typeof body[key] !== 'string' || body[key].length > 5000)) invalid();
      if (body.active !== undefined && typeof body.active !== 'boolean') invalid();
      return transaction(database, async tx => {
        const user = await owner(tx, id);
        const profile = await tx.doctorProfile.upsert({ where: { userId: id }, create: { userId: id, displayName: user.name, ...body, updatedBy: actor }, update: { ...body, updatedBy: actor } });
        await audit(tx, actor, 'DOCTOR_PROFILE_UPDATED', 'DoctorProfile', profile.id, { doctorUserId: id, fields: Object.keys(body) });
        return { userId: id, transcriptionContext: profile.transcriptionContext, speechNotes: profile.speechNotes, active: profile.active, updatedAt: profile.updatedAt, updatedBy: profile.updatedBy };
      });
    },
    async listVocabulary(id) { available(); await owner(database, id); return database.doctorVocabularyTerm.findMany({ where: { doctorUserId: id }, orderBy: [{ term: 'asc' }, { id: 'asc' }] }); },
    async saveVocabulary({ id, doctorUserId, body, actor }) {
      available(); validateBody(body, ['term', 'active'], id ? [] : ['term']); if (!Object.keys(body).length) invalid();
      const data = {};
      if (body.term !== undefined) { data.term = textField(body.term, 200); data.normalizedTerm = normalizeForMatch(data.term); if (!data.normalizedTerm) invalid(); }
      if (body.active !== undefined) { if (typeof body.active !== 'boolean') invalid(); data.active = body.active; }
      try {
        return await transaction(database, async tx => {
          const previous = id ? await tx.doctorVocabularyTerm.findUnique({ where: { id: commandId(id) } }) : null;
          if (id && !previous) fail('VOCABULARY_NOT_FOUND', 'Termo não encontrado.', 404);
          const ownerId = previous?.doctorUserId || doctorUserId; await owner(tx, ownerId);
          if ((data.active ?? previous?.active ?? true) && !previous?.active && await tx.doctorVocabularyTerm.count({ where: { doctorUserId: ownerId, active: true } }) >= maxTerms) fail('VOCABULARY_LIMIT', `Limite de ${maxTerms} termos ativos atingido.`, 409);
          const term = id ? await tx.doctorVocabularyTerm.update({ where: { id }, data: { ...data, updatedBy: actor } })
            : await tx.doctorVocabularyTerm.create({ data: { ...data, doctorUserId: ownerId, createdBy: actor, updatedBy: actor } });
          await audit(tx, actor, id ? 'DOCTOR_VOCABULARY_UPDATED' : 'DOCTOR_VOCABULARY_CREATED', 'DoctorVocabularyTerm', term.id, { doctorUserId: ownerId, fields: Object.keys(body) });
          if (previous?.active && !term.active) await audit(tx, actor, 'DOCTOR_VOCABULARY_DISABLED', 'DoctorVocabularyTerm', term.id, { doctorUserId: ownerId });
          return term;
        });
      } catch (e) { if (e.code === 'P2002') fail('VOCABULARY_CONFLICT', 'Termo já cadastrado para este médico (inclusive inativos).', 409); throw e; }
    },
    async loadContext(user, commands, enabled) {
      const empty = { doctorUserId: user?.id || null, applied: false, transcriptionContext: '', speechNotes: '', vocabulary: [], commandAliases: [], profileUpdatedAt: null, degradation: [] };
      if (!enabled || user?.role !== 'DOCTOR') return empty;
      try {
        available();
        // Profile and vocabulary share a database snapshot; loaded once per processing.
        const [profile, terms] = await database.$transaction([
          database.doctorProfile.findUnique({ where: { userId: user.id } }),
          database.doctorVocabularyTerm.findMany({ where: { doctorUserId: user.id, active: true }, orderBy: [{ normalizedTerm: 'asc' }, { id: 'asc' }], take: maxTerms + 1 }),
        ], { isolationLevel: 'RepeatableRead' });
        if (profile?.active === false) return empty;
        return { ...empty, applied: true, transcriptionContext: (profile?.transcriptionContext || '').slice(0, 5000), speechNotes: (profile?.speechNotes || '').slice(0, 5000),
          profileUpdatedAt: profile?.updatedAt?.toISOString() || null,
          vocabulary: terms.slice(0, maxTerms).map(t => t.term),
          commandAliases: [...new Set(commands.filter(c => c.doctorUserId === user.id && c.active !== false).flatMap(c => c.aliases))],
          degradation: terms.length > maxTerms ? ['VOCABULARY_TRUNCATED'] : [] };
      } catch { return { ...empty, degradation: ['DOCTOR_PROFILE_UNAVAILABLE'] }; }
    },
  };
}
