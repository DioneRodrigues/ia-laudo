// BI operacional: indicadores, tendência e recortes por médico e exame.
(() => {
  const { el, field, panel, stat, button, link, format, empty, loading } = EdenUI;
  const clock = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', timeStyle: 'short' });
  const n = format.number;
  const day = value => value.slice(5).split('-').reverse().join('/');
  const seconds = ms => ms === null ? '—' : `${n(ms / 1000)} s`;
  const audio = ms => ms >= 3600000 ? `${n(ms / 3600000)} h` : ms >= 60000 ? `${n(ms / 60000)} min` : seconds(ms);
  const rate = row => row.completed + row.errors ? `${n(100 * row.errors / (row.completed + row.errors))}%` : '—';

  function setOptions(select, options) {
    const selected = select.value, previous = select.selectedOptions[0]?.textContent;
    if (selected && !options.some(([value]) => value === selected)) options.push([selected, previous]);
    select.replaceChildren(...options.map(([value, label]) => new Option(label, value)));
    if (options.some(([value]) => value === selected)) select.value = selected;
  }
  function dataTable(labels, rows) {
    return el('div.table-scroll', el('table.numeric', el('thead', el('tr', labels.map(label => el('th', { scope: 'col' }, label)))),
      el('tbody', rows.map(row => el('tr', row.map((value, index) => el('td', { 'data-label': labels[index] }, value)))))));
  }
  // Escala com valores inteiros e redondos: contagens nunca têm fração.
  function ticks(maximum) {
    const raw = Math.max(1, maximum) / 4, power = 10 ** Math.floor(Math.log10(raw));
    const step = Math.max(1, [1, 2, 5, 10].map(value => value * power).find(value => value >= raw));
    return Array.from({ length: Math.ceil(Math.max(1, maximum) / step) + 1 }, (_, index) => index * step);
  }

  function trend(data, { title = 'Como o volume mudou?', action } = {}) {
    const hourly = data.hourly.length > 0, rows = hourly ? data.hourly : data.daily;
    const label = row => hourly ? `${String(row.hour).padStart(2, '0')}h` : day(row.date);
    const scale = ticks(Math.max(...rows.map(row => row.total))), top = scale.at(-1);
    const every = Math.ceil(rows.length / 8);
    const plot = el('ol.trend');
    rows.forEach((row, index) => {
      const summary = `${label(row)}: ${n(row.total)} ${row.total === 1 ? 'registro' : 'registros'}, ${n(row.errors)} ${row.errors === 1 ? 'falha' : 'falhas'}`;
      const healthy = el('span.trend-total'), failed = el('span.trend-errors');
      healthy.style.height = `${100 * (row.total - row.errors) / top}%`;
      failed.style.height = `${100 * row.errors / top}%`;
      healthy.hidden = row.total === row.errors;
      failed.hidden = !row.errors;
      plot.append(el('li', { 'aria-label': summary, tabindex: '0' }, el('span.trend-column', healthy, failed),
        el('small', { 'aria-hidden': 'true' }, (rows.length - 1 - index) % every === 0 ? label(row) : ''),
        el('span.trend-tip', { 'aria-hidden': 'true' }, el('strong', label(row)), el('span', `${n(row.total)} registros`), el('span', `${n(row.errors)} falhas`))));
    });
    const axis = el('div.trend-axis', { 'aria-hidden': 'true' }, scale.map(value => {
      const line = el('span', n(value));
      line.style.bottom = `${100 * value / top}%`;
      return line;
    }));
    return panel(title, { action, className: 'trend-panel' },
      el('p.legend', el('span.legend-total', 'Sem falha'), el('span.legend-errors', 'Falhas')), el('div.trend-plot', axis, plot),
      el('details', el('summary', hourly ? 'Ver números por hora' : 'Ver números por dia'), dataTable([hourly ? 'Hora' : 'Data', 'Registros', 'Falhas'], rows.map(row => [label(row), n(row.total), n(row.errors)]))));
  }

  function breakdown(title, label, rows, select, refresh) {
    if (!rows.length) return panel(title, {}, empty('Sem registros', 'Nenhum ditado para os filtros selecionados.', null, 'chart'));
    const maximum = rows[0].total;
    return panel(title, { text: 'Selecione um item para filtrar a página' }, dataTable([label, 'Registros', 'Áudio', 'Mediana', 'Falhas', 'Pacientes*'], rows.map(row => {
      const filter = el('button.text-link', { type: 'button', 'aria-pressed': String(select.value === row.id) }, row.label);
      filter.onclick = () => {
        select.value = select.value === row.id ? '' : row.id;
        void refresh();
        select.focus();
      };
      const bar = el('i');
      bar.style.width = `${100 * row.total / maximum}%`;
      return [filter, el('span.volume', el('span', { 'aria-hidden': 'true' }, bar), el('b', n(row.total))), row.audioSamples ? audio(row.audioMs) : '—', seconds(row.medianMs), `${n(row.errors)} (${rate(row)})`, row.patientSamples ? n(row.patients) : '—'];
    })));
  }

  function draw(content, data, doctor, exam, refresh) {
    const { summary: s, previous: p } = data, difference = s.total - p.total;
    const worst = data.exams.reduce((top, row) => row.errors > (top?.errors ?? 0) ? row : top, null);
    const overview = el('section.overview',
      el('h2', s.total ? `${n(s.total)} ${s.total === 1 ? 'registro' : 'registros'} de ditado no período` : 'Nenhum registro de ditado no período'),
      el('p', `${difference === 0 ? 'Mesmo volume' : `${n(Math.abs(difference))} ${difference > 0 ? 'a mais' : 'a menos'}`} em relação a ${day(data.previousStart)} a ${day(data.previousEnd)}, até o mesmo horário.`,
        worst && data.exams.length > 1 && ` ${worst.label} concentra ${n(worst.errors)} de ${n(s.errors)} falhas.`));
    const stats = el('div.stat-grid',
      stat('Concluídos', n(s.completed), `${n(s.pending)} em andamento · ${n(s.unknown)} sem desfecho`),
      stat('Taxa de falha', rate(s), `${n(s.errors)} em ${n(s.completed + s.errors)} com desfecho`, s.errors ? 'error' : null),
      stat('Tempo de áudio', s.audioSamples ? audio(s.audioMs) : '—', `${n(s.audioSamples)} de ${n(s.total)} com duração`),
      stat('Processamento', seconds(s.medianMs), `Mediana · P90 ${seconds(s.p90Ms)} · ${n(s.processingSamples)} medições`),
      stat('Pacientes*', s.patientSamples ? n(s.patients) : '—', `${n(s.patientSamples)} de ${n(s.total)} identificados`));
    const graph = trend(data);
    graph.querySelector('details').open = content.querySelector('.trend-panel details')?.open ?? false;
    content.replaceChildren(overview, stats, graph, breakdown('Por médico', 'Médico', data.doctors, doctor, refresh), breakdown('Por tipo de exame', 'Exame', data.exams, exam, refresh),
      el('p.hint', '* Estimativa por nome distinto nos registros recentes. A mesma pessoa pode aparecer em vários recortes. A latência usa os ditados concluídos com medição disponível.'),
      link('Investigar transcrições recentes', '/app/transcriptions', { className: 'text-link' }));
  }

  async function mount(page, fetchData) {
    const bar = el('div.filters');
    const range = field(bar, 'Período', 'days', { choices: [['1', 'Hoje'], ['7', 'Últimos 7 dias'], ['14', 'Últimos 14 dias'], ['30', 'Últimos 30 dias']], value: '7' });
    const doctor = field(bar, 'Médico', 'doctor', { choices: [['', 'Todos']] });
    const exam = field(bar, 'Exame', 'exam', { choices: [['', 'Todos']] });
    const update = button('Atualizar', () => refresh(), { glyph: 'refresh' });
    bar.append(update);
    const status = el('p.hint', { role: 'status' }, 'Carregando indicadores…'), content = el('div.stack');
    page.append(bar, status, content);
    let revision = 0, timer, lastUpdate;
    async function refresh() {
      clearTimeout(timer);
      const request = ++revision;
      const params = new URLSearchParams({ days: range.value, doctor: doctor.value, exam: exam.value });
      try {
        const data = await fetchData('/admin/bi?' + params);
        if (request !== revision || !page.isConnected) return;
        setOptions(doctor, [['', 'Todos'], ...data.filters.doctors.map(item => [item.id, item.label])]);
        setOptions(exam, [['', 'Todos'], ...data.filters.exams.map(item => [item.id, item.label])]);
        draw(content, data, doctor, exam, applyFilters);
        lastUpdate = clock.format(new Date(data.updatedAt));
        status.textContent = `${day(data.start)} a ${day(data.end)} · Horário de Brasília · Atualizado às ${lastUpdate}`;
      } catch (error) {
        if (request !== revision || !page.isConnected) return;
        if (!lastUpdate) content.replaceChildren();
        status.textContent = lastUpdate ? `Atualização indisponível. Últimos dados das ${lastUpdate}.` : error.message;
      } finally {
        if (request === revision && page.isConnected) timer = setTimeout(() => { if (page.isConnected) void refresh(); }, 15000);
      }
    }
    function applyFilters() {
      content.replaceChildren(loading());
      lastUpdate = null;
      status.textContent = 'Carregando indicadores…';
      return refresh();
    }
    for (const control of [range, doctor, exam]) control.onchange = applyFilters;
    await applyFilters();
  }
  globalThis.EdenOperationalBi = Object.freeze({ mount, trend });
})();
