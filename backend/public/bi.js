(() => {
  const number = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });
  const clock = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', timeStyle: 'medium' });
  const n = value => number.format(value);
  const day = value => value.slice(5).split('-').reverse().join('/');
  const seconds = ms => ms === null ? '—' : n(ms / 1000) + ' s';
  const audio = ms => ms >= 3600000 ? n(ms / 3600000) + ' h' : ms >= 60000 ? n(ms / 60000) + ' min' : seconds(ms);
  const rate = row => row.completed + row.errors ? n(100 * row.errors / (row.completed + row.errors)) + '%' : '—';

  function el(tag, text, css) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (css) node.className = css;
    return node;
  }

  function selectField(bar, label, options) {
    const wrapper = el('div', null, 'bi-field');
    const caption = el('label', label);
    const select = el('select');
    select.id = 'bi-filter-' + bar.childElementCount;
    caption.htmlFor = select.id;
    setOptions(select, options);
    wrapper.append(caption, select);
    bar.append(wrapper);
    return select;
  }

  function setOptions(select, options) {
    const selected = select.value;
    const previousLabel = select.selectedOptions[0]?.textContent;
    if (selected && !options.some(([value]) => value === selected)) options.push([selected, previousLabel]);
    select.replaceChildren(...options.map(([value, label]) => new Option(label, value)));
    if (options.some(([value]) => value === selected)) select.value = selected;
  }

  function card(label, value, detail) {
    const node = el('article');
    node.append(el('span', label), el('strong', value), el('small', detail));
    return node;
  }

  function trend(data) {
    const box = el('section', null, 'bi-panel');
    box.append(el('h2', 'Como o volume mudou?'));
    const hourly = data.hourly.length > 0;
    const rows = hourly ? data.hourly : data.daily;
    const label = row => hourly ? String(row.hour).padStart(2, '0') + 'h' : day(row.date);
    const scale = Math.max(1, ...rows.map(row => row.total));
    const plot = el('ol', null, 'bi-trend');
    for (const [index, row] of rows.entries()) {
      const item = el('li');
      const bar = el('div', null, 'bi-trend-bar');
      const mark = el('div', null, 'bi-trend-mark');
      mark.style.height = 100 * row.total / scale + '%';
      const failures = el('div', null, 'bi-trend-errors');
      failures.style.height = (row.total ? 100 * row.errors / row.total : 0) + '%';
      mark.append(failures);
      bar.append(mark);
      const date = el('small', label(row));
      if (rows.length > 14 && index % 5 !== 0 && index !== rows.length - 1) date.className = 'bi-date-hidden';
      item.append(el('strong', rows.length <= 14 ? n(row.total) : null), bar, date);
      item.title = `${label(row)} · ${n(row.total)} registros · ${n(row.errors)} falhas`;
      item.setAttribute('aria-label', item.title);
      plot.append(item);
    }
    plot.classList.toggle('bi-trend-single', rows.length === 1);
    const legend = el('p', null, 'bi-legend');
    legend.append(el('span', 'Registros'), el('span', 'Falhas', 'bi-legend-error'));
    box.append(plot, legend);
    const details = el('details', null, 'bi-daily');
    details.append(el('summary', hourly ? 'Ver números por hora' : 'Ver números por dia'), dataTable(
      [hourly ? 'Hora' : 'Data', 'Registros', 'Falhas'], rows.map(row => [label(row), n(row.total), n(row.errors)]),
    ));
    box.append(details);
    return box;
  }

  function dataTable(labels, values) {
    const scroll = el('div', null, 'bi-table-scroll');
    const table = el('table');
    const header = table.createTHead().insertRow();
    for (const label of labels) {
      const cell = el('th', label);
      cell.scope = 'col';
      header.append(cell);
    }
    const body = table.createTBody();
    for (const row of values) {
      const tr = body.insertRow();
      for (const value of row) tr.insertCell().append(value);
    }
    scroll.append(table);
    return scroll;
  }

  function breakdown(title, label, rows, select, refresh) {
    const box = el('section', null, 'bi-panel');
    box.append(el('h2', title));
    if (!rows.length) {
      box.append(el('p', 'Sem registros para os filtros selecionados.'));
      return box;
    }
    const max = rows[0].total;
    box.append(dataTable([label, 'Volume', 'Áudio', 'Mediana', 'Falhas', 'Pacientes*'], rows.map(row => {
      const filter = el('button', row.label, 'bi-filter-link');
      filter.type = 'button';
      filter.setAttribute('aria-pressed', String(select.value === row.id));
      filter.onclick = () => {
        select.value = select.value === row.id ? '' : row.id;
        void refresh();
        select.focus();
      };
      const volume = el('div', null, 'bi-volume');
      const bar = el('progress');
      bar.max = max;
      bar.value = row.total;
      bar.setAttribute('aria-label', 'Registros de ' + row.label);
      volume.append(bar, el('span', n(row.total)));
      return [filter, volume, row.audioSamples ? audio(row.audioMs) : '—', seconds(row.medianMs),
        `${n(row.errors)} (${rate(row)})`, row.patientSamples ? n(row.patients) : '—'];
    })));
    return box;
  }

  function draw(content, data, doctor, exam, refresh) {
    const { summary: s, previous: p } = data;
    const different = s.total - p.total;
    const comparison = `${day(data.previousStart)} a ${day(data.previousEnd)}, até o mesmo horário`;
    const delta = different === 0 ? 'Mesmo volume' : `${n(Math.abs(different))} ${different > 0 ? 'a mais' : 'a menos'}`;
    const report = el('section', null, 'bi-overview');
    const lead = s.total
      ? `${n(s.total)} ${s.total === 1 ? 'registro' : 'registros'} de ditado no período`
      : 'Nenhum registro de ditado no período';
    report.append(el('h2', lead), el('p', `${delta} em relação a ${comparison}.`));
    const cards = el('div', null, 'metric-grid bi-metrics');
    cards.append(
      card('Concluídos', n(s.completed), `${n(s.pending)} em andamento · ${n(s.unknown)} sem desfecho disponível`),
      card('Taxa de falha', rate(s), `${n(s.errors)} falhas em ${n(s.completed + s.errors)} registros com desfecho`),
      card('Tempo de áudio', s.audioSamples ? audio(s.audioMs) : '—', `${n(s.audioSamples)} de ${n(s.total)} com duração`),
      card('Tempo de processamento', seconds(s.medianMs), `Mediana · P90 ${seconds(s.p90Ms)} · ${n(s.processingSamples)} medições`),
      card('Pacientes estimados*', s.patientSamples ? n(s.patients) : '—', `${n(s.patientSamples)} de ${n(s.total)} registros com identificação`),
    );
    report.append(cards);
    const mostFailures = data.exams.reduce((top, row) => row.errors > (top?.errors ?? 0) ? row : top, null);
    if (mostFailures && data.exams.length > 1) {
      report.append(el('p', `${mostFailures.label} concentra ${n(mostFailures.errors)} de ${n(s.errors)} falhas do período.`, 'bi-insight'));
    }
    const notes = el('p', '* Estimativa por nome distinto nos registros recentes. A mesma pessoa pode aparecer em vários recortes. A latência usa os ditados concluídos com medição disponível.', 'bi-note');
    const link = el('a', 'Investigar transcrições recentes');
    link.href = '/app/transcriptions';
    const graph = trend(data);
    graph.querySelector('details').open = content.querySelector('details')?.open ?? false;
    content.replaceChildren(report, graph, breakdown('Volume por médico', 'Médico', data.doctors, doctor, refresh),
      breakdown('Volume por tipo de exame', 'Exame', data.exams, exam, refresh), notes, link);
  }

  async function mount(page, fetchData) {
    const bar = el('div', null, 'bi-filters');
    const range = selectField(bar, 'Período', [['1', 'Hoje'], ['7', 'Últimos 7 dias'], ['14', 'Últimos 14 dias'], ['30', 'Últimos 30 dias']]);
    range.value = '7';
    const doctor = selectField(bar, 'Médico', [['', 'Todos']]);
    const exam = selectField(bar, 'Exame', [['', 'Todos']]);
    const update = el('button', 'Atualizar');
    update.type = 'button';
    bar.append(update);
    const status = el('p', 'Carregando indicadores…', 'bi-note');
    status.setAttribute('role', 'status');
    const content = el('div', null, 'bi-content');
    page.append(bar, status, content);
    let revision = 0;
    let timer;
    let lastUpdate;
    async function refresh() {
      clearTimeout(timer);
      const request = ++revision;
      update.disabled = true;
      const params = new URLSearchParams({ days: range.value, doctor: doctor.value, exam: exam.value });
      try {
        const data = await fetchData('/admin/bi?' + params);
        if (request !== revision || !page.isConnected) return;
        setOptions(doctor, [['', 'Todos'], ...data.filters.doctors.map(item => [item.id, item.label])]);
        setOptions(exam, [['', 'Todos'], ...data.filters.exams.map(item => [item.id, item.label])]);
        draw(content, data, doctor, exam, applyFilters);
        lastUpdate = clock.format(new Date(data.updatedAt));
        status.textContent = `${day(data.start)} a ${day(data.end)} · Brasília · Atualizado às ${lastUpdate} · Renovação a cada 15 s`;
      } catch (error) {
        if (request !== revision || !page.isConnected) return;
        status.textContent = lastUpdate ? `Atualização indisponível. Últimos dados das ${lastUpdate}.` : error.message;
      } finally {
        if (request === revision && page.isConnected) {
          update.disabled = false;
          timer = setTimeout(() => { if (page.isConnected) void refresh(); }, 15000);
        }
      }
    }
    function applyFilters() {
      content.replaceChildren();
      lastUpdate = null;
      status.textContent = 'Carregando indicadores…';
      void refresh();
    }
    for (const control of [range, doctor, exam]) control.onchange = applyFilters;
    update.onclick = refresh;
    await refresh();
  }
  globalThis.EdenOperationalBi = { mount };
})();
