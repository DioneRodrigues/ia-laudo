(() => {
  let session = null, generation = 0, player = null, objectUrl = null;
  const UI = EdenUI;
  const extensions = new Map([
    ['audio/webm', 'webm'], ['audio/ogg', 'ogg'], ['audio/wav', 'wav'],
    ['audio/x-wav', 'wav'], ['audio/mp4', 'mp4'], ['audio/mpeg', 'mp3'],
  ]);
  const unavailable = recording => recording.deletedAt || ['DELETING', 'DELETED'].includes(recording.status);

  function download(blob, recording) {
    const mimeType = (blob.type || recording.mimeType || '').split(';')[0].trim().toLowerCase();
    const extension = extensions.get(mimeType);
    const url = URL.createObjectURL(blob);
    const link = UI.el('a', { href: url, download: extension ? `gravacao.${extension}` : 'gravacao' });
    document.body.append(link);
    try {
      link.click();
    } finally {
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }
  const release = () => { if (player) { player.pause(); player.removeAttribute('src'); player.load(); } player = null; if (objectUrl) URL.revokeObjectURL(objectUrl); objectUrl = null; };
  function mount(container, recording) {
    container.replaceChildren(UI.el('h3', 'Áudio original'));
    if (!recording?.audioRecordingId && !recording?.id) { container.append(UI.el('p.hint', 'Áudio não disponível')); return; }
    const message = UI.el('p.hint', { role: 'status' }), facts = UI.el('dl.facts');
    const draw = r => {
      message.textContent = r.deletedAt ? `Áudio removido por política de retenção em: ${UI.format.fullDate(r.deletedAt)}` : '';
      facts.replaceChildren(...[
        ['Duração', r.durationMs == null ? 'Não disponível' : UI.format.duration(r.durationMs / 1000)], ['Tamanho', UI.format.size(r.sizeBytes)],
        ['Formato', r.mimeType || 'Não disponível'], ['Status', UI.statusName(r.status)],
        ['Retenção até', r.retentionUntil ? UI.format.fullDate(r.retentionUntil) : 'Sem exclusão automática'],
      ].flatMap(([label, value]) => [UI.el('dt', label), UI.el('dd', value)]));
    };
    let current = recording;
    draw(current);
    const button = UI.el('button.btn.btn-primary', { type: 'button' }, UI.icon('play'), UI.el('span', 'Reproduzir'));
    const downloadButton = UI.el('button.btn.btn-secondary', { type: 'button' }, 'Baixar áudio');
    const setDisabled = busy => {
      button.disabled = downloadButton.disabled = busy || Boolean(unavailable(current));
    };
    setDisabled(false);
    const stage = UI.el('div.player', UI.actions(button, downloadButton));
    container.append(stage, message, facts);
    const useAudio = async action => {
      if (!session) { message.textContent = 'Entre com uma conta ADMIN para acessar o áudio.'; return; }
      const revision = generation;
      const id = encodeURIComponent(recording.audioRecordingId || recording.id);
      const active = () => revision === generation && container.contains(stage) && container.isConnected;
      setDisabled(true);
      try {
        const { recording: fresh } = await session.json(`/admin/recordings/${id}`);
        if (!active()) return;
        current = fresh;
        draw(current);
        if (unavailable(current)) {
          if (!current.deletedAt) message.textContent = 'Áudio não disponível.';
          return;
        }
        const blob = await session.blob(`/admin/recordings/${id}/audio`);
        if (active()) await action(blob, current);
      } catch (e) { if (active()) message.textContent = e.message; }
      finally { setDisabled(false); }
    };
    downloadButton.onclick = () => useAudio(download);
    button.onclick = () => useAudio(async blob => {
      release();
      stage.querySelector('audio')?.remove();
      player = UI.el('audio', { 'aria-label': 'Áudio original do ditado' });
      player.controls = true;
      player.preload = 'metadata';
      objectUrl = URL.createObjectURL(blob);
      player.src = objectUrl;
      stage.prepend(player);
      button.hidden = true;
      await player.play().catch(() => { if (message.isConnected) message.textContent = 'Clique no player para iniciar.'; });
    });
  }
  globalThis.EdenAdminAudio = Object.freeze({
    connect(value) { release(); session = value; generation++; },
    disconnect() { release(); session = null; generation++; },
    release, mount,
  });
  window.addEventListener('pagehide', release);
})();
