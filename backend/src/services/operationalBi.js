import { EXAM_CATALOG, resolveExamMetadata } from '../config/examCatalog.js';

const dayMs = 86400000;
const timezone = 'America/Sao_Paulo';
const calendar = new Intl.DateTimeFormat('sv-SE', {
  timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
});
const dayKey = date => calendar.format(date);
const dayStart = day => new Date(day + 'T00:00:00-03:00').getTime();
const patientKey = name => name?.trim().replace(/\s+/g, ' ').normalize('NFC').toLocaleLowerCase('pt-BR');
const positive = value => Number.isFinite(value) && value > 0 ? value : null;
const examLabels = new Map(EXAM_CATALOG.map(({ id, label }) => [id, label]));

function summarize(rows) {
  const processing = rows.filter(row => row.status === 'success' && row.processingMs !== null)
    .map(row => row.processingMs).sort((a, b) => a - b);
  const percentile = p => processing[Math.ceil(processing.length * p) - 1] ?? null;
  const patients = rows.map(row => row.patient).filter(Boolean);
  const audio = rows.filter(row => row.audioMs !== null);
  return {
    total: rows.length,
    completed: rows.filter(row => row.status === 'success').length,
    errors: rows.filter(row => row.status === 'error').length,
    pending: rows.filter(row => row.status === 'pending').length,
    unknown: rows.filter(row => row.status === 'unknown').length,
    audioMs: audio.reduce((sum, row) => sum + row.audioMs, 0),
    audioSamples: audio.length,
    processingSamples: processing.length,
    medianMs: percentile(.5),
    p90Ms: percentile(.9),
    patients: new Set(patients).size,
    patientSamples: patients.length,
  };
}

function group(rows, field) {
  const groups = new Map();
  for (const row of rows) {
    const dimension = row[field];
    if (!groups.has(dimension.id)) groups.set(dimension.id, { ...dimension, rows: [] });
    groups.get(dimension.id).rows.push(row);
  }
  return [...groups.values()].map(({ rows, ...dimension }) => ({ ...dimension, ...summarize(rows) }))
    .sort((a, b) => b.total - a.total || a.label.localeCompare(b.label, 'pt-BR'));
}

const storedStatus = { PROCESSED: 'success', FAILED: 'error', RECEIVED: 'pending', STORED: 'pending', PROCESSING: 'pending' };
const liveStatus = { success: 'success', error: 'error', processing: 'pending', transcribing: 'pending' };

export async function loadOperationalBi(database, store, { days, doctor, exam, now = new Date() }) {
  const today = dayStart(dayKey(now));
  const start = today - (days - 1) * dayMs;
  const comparisonStart = start - days * dayMs;
  const comparisonEnd = +now - days * dayMs;
  const recordings = await database.audioRecording.findMany({
    where: { createdAt: { gte: new Date(comparisonStart), lte: now } },
    select: {
      recordingId: true, doctorUserId: true, doctor: { select: { name: true } },
      createdAt: true, examName: true, examContextId: true, durationMs: true, status: true,
    },
  });
  const live = new Map();
  for (const log of store.list()) {
    const key = log.recordingId ? `${log.doctorUserId}:${log.recordingId}` : log.id;
    if (!live.has(key)) live.set(key, log);
  }
  function normalize(recording, log) {
    const examName = recording?.examName || log?.exam?.name;
    const resolved = resolveExamMetadata(examName);
    const context = recording?.examContextId || log?.exam?.contextId || resolved.contextId;
    return {
      date: +(recording?.createdAt ?? new Date(log.timestamp)),
      doctor: { id: recording?.doctorUserId || log?.doctorUserId || 'unknown', label: recording?.doctor?.name || log?.doctorName || 'Sem médico identificado' },
      exam: { id: context || 'unknown', label: examLabels.get(context) || 'Sem exame identificado' },
      audioMs: positive(recording?.durationMs) ?? positive(log?.audio?.durationSeconds * 1000),
      processingMs: positive(log?.transcription?.durationMs),
      status: liveStatus[log?.status] ?? storedStatus[recording?.status] ?? 'unknown',
      patient: patientKey(log?.patient?.name),
    };
  }
  const rows = recordings.map(recording => {
    const key = `${recording.doctorUserId}:${recording.recordingId}`;
    const row = normalize(recording, live.get(key));
    live.delete(key);
    return row;
  });
  for (const log of live.values()) rows.push(normalize(null, log));
  const withinHistory = rows.filter(row => row.date >= comparisonStart && row.date <= +now);
  const selected = withinHistory.filter(row => (!doctor || row.doctor.id === doctor) && (!exam || row.exam.id === exam));
  const current = selected.filter(row => row.date >= start);
  const previous = selected.filter(row => row.date < comparisonEnd);
  const daily = Array.from({ length: days }, (_, i) => ({ date: dayKey(new Date(start + i * dayMs)), total: 0, errors: 0 }));
  const hourMs = 3600000;
  const hourly = days === 1 ? Array.from({ length: Math.floor((+now - today) / hourMs) + 1 },
    (_, hour) => ({ hour, total: 0, errors: 0 })) : [];
  for (const row of current) {
    const bucket = daily[Math.floor((row.date - start) / dayMs)];
    bucket.total++;
    if (row.status === 'error') bucket.errors++;
    if (hourly.length) {
      const hour = hourly[Math.floor((row.date - start) / hourMs)];
      hour.total++;
      if (row.status === 'error') hour.errors++;
    }
  }

  return {
    timezone, updatedAt: now.toISOString(), start: dayKey(new Date(start)), end: dayKey(now),
    previousStart: dayKey(new Date(comparisonStart)), previousEnd: dayKey(new Date(comparisonEnd)),
    summary: summarize(current), previous: summarize(previous), daily, hourly,
    doctors: group(current, 'doctor'), exams: group(current, 'exam'),
    filters: {
      doctors: group(withinHistory, 'doctor').map(({ id, label }) => ({ id, label })),
      exams: group(withinHistory, 'exam').map(({ id, label }) => ({ id, label })),
    },
  };
}
