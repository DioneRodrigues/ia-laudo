import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { SYSTEM_COMMANDS } from '../src/config/systemCommands.js';
import { createDatabase } from '../src/database/client.js';
import { audit, transaction } from '../src/services/authService.js';
import { EXAM_CATALOG } from '../src/config/examCatalog.js';
import { normalizeForMatch } from '../src/services/commandProcessor.js';

const contexts = new Set(EXAM_CATALOG.map(exam => exam.id));
const reserved = new Set(SYSTEM_COMMANDS.flatMap(command => command.aliases.map(normalizeForMatch)));

async function loadCatalog(doctorLogin) {
  if (!/^[a-z0-9_-]+$/.test(doctorLogin)) throw new Error('Login inválido.');
  const file = new URL(`../imports/medical-commands/${doctorLogin}.json`, import.meta.url);
  const catalog = JSON.parse(await readFile(file, 'utf8'));
  if (catalog.doctorLogin !== doctorLogin || typeof catalog.source !== 'string' || !catalog.source.trim()
    || (catalog.sourceDescription !== undefined && (typeof catalog.sourceDescription !== 'string' || !catalog.sourceDescription.trim()))
    || !Array.isArray(catalog.commands) || !catalog.commands.length) {
    throw new Error('Catálogo inválido ou login divergente.');
  }
  return catalog;
}

function prepareRecord(record) {
  const label = record?.label;
  const invalid = reason => ({ record, action: 'INVALID', reason });
  if (!contexts.has(record?.examContextId)
    || typeof label !== 'string' || !label.trim() || label.length > 200
    || typeof record.replacement !== 'string' || !record.replacement.trim() || record.replacement.length > 30000
    || !Array.isArray(record.aliases) || !record.aliases.length) {
    return invalid('Registro inválido no catálogo.');
  }
  if (record.issue) return invalid(record.issue);
  const aliases = new Map();
  for (const alias of record.aliases) {
    const normalizedAlias = typeof alias === 'string' && normalizeForMatch(alias);
    if (!normalizedAlias || alias.length > 300 || normalizedAlias.length > 300) {
      return invalid('Alias inválido.');
    }
    if (!aliases.has(normalizedAlias)) aliases.set(normalizedAlias, { alias, normalizedAlias });
  }
  return { record: { ...record, aliases: [...aliases.values()] } };
}

function markDuplicateMatches(plan) {
  const byAlias = new Map();
  const byExisting = new Map();
  for (const row of plan) {
    if (row.action === 'INVALID') continue;
    for (const { normalizedAlias } of row.record.aliases) {
      const key = `${row.record.examContextId}:${normalizedAlias}`;
      const rows = byAlias.get(key) ?? [];
      rows.push(row);
      byAlias.set(key, rows);
    }
    if (row.command) {
      const rows = byExisting.get(row.command.id) ?? [];
      rows.push(row);
      byExisting.set(row.command.id, rows);
    }
  }
  for (const [groups, reason] of [
    [byAlias, 'Alias repetido entre comandos do catálogo'],
    [byExisting, 'Um comando existente corresponde a várias frases do catálogo'],
  ]) {
    for (const rows of groups.values()) {
      if (rows.length < 2) continue;
      for (const row of rows) Object.assign(row, { action: 'CONFLICT', reason });
    }
  }
}

function planCommand(record, candidates, updateExisting) {
  const { examContextId, replacement, aliases } = record;
  const keys = new Set(aliases.map(alias => alias.normalizedAlias));
  const matching = candidates.filter(command => command.aliases.some(alias => keys.has(alias.normalizedAlias)));
  const existing = matching.filter(command => command.examContextId === examContextId);
  const globalOverlap = matching.some(command => command.examContextId === 'global' && command.active
    && command.aliases.some(alias => alias.active && keys.has(alias.normalizedAlias)));
  if (keys.intersection(reserved).size) return { action: 'CONFLICT', reason: 'Alias reservado pelo sistema' };
  if (globalOverlap) return { action: 'CONFLICT', reason: 'Alias já ativo em comando global da médica' };
  if (existing.length > 1) return { action: 'CONFLICT', reason: 'Aliases encontrados em vários comandos da médica' };
  const [command] = existing;
  if (!command) return { action: 'CREATE' };
  if (command.replacement === replacement) return { action: 'SKIPPED_EXISTING', command };
  if (!updateExisting) return { action: 'CONFLICT', command, reason: 'Replacement existente difere' };
  if (!command.aliases.some(alias => alias.normalizedAlias === aliases[0].normalizedAlias)) {
    return { action: 'CONFLICT', reason: 'Atualização exige correspondência com o alias principal' };
  }
  return { action: 'UPDATE', command };
}

function printPlan({ doctor, plan }, mode) {
  console.info(mode);
  console.info(`Médico localizado: ${doctor.name} | Login: ${doctor.login} | ID: ${doctor.id} | Role: ${doctor.role} | Active: ${doctor.active}`);
  console.table([...new Set(plan.map(row => row.record?.examContextId ?? '(inválido)'))].map(context => {
    const rows = plan.filter(row => (row.record?.examContextId ?? '(inválido)') === context);
    return {
      contexto: context,
      total: rows.length,
      novos: rows.filter(row => row.action === 'CREATE').length,
      existentes: rows.filter(row => row.action === 'UPDATE' || row.action === 'SKIPPED_EXISTING').length,
      ignorados: rows.filter(row => row.action === 'SKIPPED_EXISTING').length,
      atualizar: rows.filter(row => row.action === 'UPDATE').length,
      conflitos: rows.filter(row => row.action === 'CONFLICT').length,
      inválidos: rows.filter(row => row.action === 'INVALID').length,
    };
  }));
  for (const { action, record, reason } of plan) {
    console.info(`[${action}] ${record?.examContextId ?? '?'} / ${record?.label ?? '?'}${reason ? ` — ${reason}` : ''}`);
    for (const note of record?.notes ?? []) console.info(`  ${note}`);
  }
  console.info(`Total avaliado: ${plan.length}`);
}

export async function importMedicalCommands({ database, doctorLogin, commands, source, sourceDescription, execute, updateExisting }) {
  const records = commands.map(prepareRecord);
  const provenance = sourceDescription
    ? { source: 'doctor_manual_import', sourceDescription }
    : { source: 'doctor_document_import', sourceFile: source };
  const catalogContexts = [...new Set(records.flatMap(row => row.action === 'INVALID' ? [] : [row.record.examContextId]))];
  return transaction(database, async tx => {
    const users = await tx.user.findMany({
      where: { login: doctorLogin },
      select: { id: true, name: true, login: true, role: true, active: true },
    });
    if (users.length !== 1 || users[0].role !== 'DOCTOR' || !users[0].active) {
      throw new Error(`Importação abortada: esperado exatamente um usuário DOCTOR ativo com login ${doctorLogin}.`);
    }
    const [doctor] = users;
    const doctorUserId = doctor.id;
    const candidates = await tx.medicalCommand.findMany({
      where: { doctorUserId, examContextId: { in: [...catalogContexts, 'global'] } },
      include: { aliases: true },
    });
    const plan = records.map(row => row.action === 'INVALID'
      ? row
      : { ...row, ...planCommand(row.record, candidates, updateExisting) });
    markDuplicateMatches(plan);
    const result = { doctor, plan, created: 0, updated: 0 };
    if (!execute) return result;

    printPlan(result, 'EXECUTE — plano antes da gravação');
    if (plan.some(row => row.action === 'CONFLICT' || row.action === 'INVALID')) return result;
    for (const { record, action, command } of plan) {
      const { label, replacement, examContextId, aliases } = record;
      if (action === 'CREATE') {
        const created = await tx.medicalCommand.create({
          data: { doctorUserId, label, replacement, examContextId, active: true, aliases: { create: aliases } },
        });
        await audit(tx, null, 'MEDICAL_COMMAND_CREATED', 'MedicalCommand', created.id,
          { doctorUserId, ...provenance, examContextId, aliasesAdded: aliases.length });
        result.created++;
      } else if (action === 'UPDATE') {
        await tx.medicalCommand.update({
          where: { id: command.id, doctorUserId, examContextId },
          data: { replacement, updatedBy: null },
        });
        await audit(tx, null, 'MEDICAL_COMMAND_UPDATED', 'MedicalCommand', command.id,
          { doctorUserId, ...provenance, examContextId, fields: ['replacement'] });
        result.updated++;
      }
    }
    return result;
  }, { timeout: 60_000 });
}

async function printPostImport(database, doctorUserId, plan) {
  const groups = await database.medicalCommand.groupBy({
    by: ['examContextId', 'active'],
    where: { doctorUserId },
    _count: { _all: true },
    orderBy: { examContextId: 'asc' },
  });
  const report = new Map([...new Set(plan.map(row => row.record.examContextId))].map(contexto => [contexto, { contexto, quantidade: 0, ativos: 0 }]));
  for (const { examContextId: contexto, active, _count } of groups) {
    const row = report.get(contexto) ?? { contexto, quantidade: 0, ativos: 0 };
    row.quantidade += _count._all;
    if (active) row.ativos += _count._all;
    report.set(contexto, row);
  }
  console.table([...report.values()]);
}

async function main() {
  let database;
  try {
    const [doctorLogin = '', ...args] = process.argv.slice(2);
    const execute = args.includes('--execute');
    const dryRun = args.includes('--dry-run');
    if (execute === dryRun || new Set(args).size !== args.length
      || args.some(arg => !['--dry-run', '--execute', '--update-existing'].includes(arg))) {
      throw new Error('Use --dry-run ou --execute. --update-existing permite alterar o replacement de um comando identificado pelo alias principal.');
    }
    const catalog = await loadCatalog(doctorLogin);
    const updateExisting = args.includes('--update-existing');
    if (updateExisting && doctorLogin !== 'fernandar') {
      throw new Error('A opção --update-existing está disponível apenas no fluxo anterior da Fernanda.');
    }
    database = await createDatabase();
    if (!database) throw new Error('DATABASE_URL indisponível.');
    const result = await importMedicalCommands({ ...catalog, database, execute, updateExisting });
    if (dryRun) printPlan(result, 'DRY RUN');
    const conflicts = result.plan.filter(row => row.action === 'CONFLICT').length;
    const invalid = result.plan.filter(row => row.action === 'INVALID').length;
    const skipped = result.plan.filter(row => row.action === 'SKIPPED_EXISTING').length;
    console.info(`Criados: ${result.created} | Atualizados: ${result.updated} | Existentes ignorados: ${skipped} | Conflitos: ${conflicts} | Inválidos: ${invalid}`);
    console.info(`Auditoria: ${result.created} MEDICAL_COMMAND_CREATED, ${result.updated} MEDICAL_COMMAND_UPDATED`);
    if (conflicts || invalid) {
      console.error('Importação bloqueada por conflitos ou registros inválidos. Nenhuma gravação realizada.');
      process.exitCode = 1;
    } else if (execute) {
      await printPostImport(database, result.doctor.id, result.plan);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await database?.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
