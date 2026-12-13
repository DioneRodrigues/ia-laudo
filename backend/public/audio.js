(() => {
  let session = null, generation = 0, player = null, objectUrl = null;
  const UI = EdenUI;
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
    draw(recording);
    const button = UI.el('button.btn.btn-primary', { type: 'button' }, UI.icon('play'), UI.el('span', 'Reproduzir'));
    button.disabled = !!recording.deletedAt;
    const stage = UI.el('div.player', button);
    container.append(stage, message, facts);
    button.onclick = async () => {
      if (!session) { message.textContent = 'Entre com uma conta ADMIN para reproduzir.'; return; }
      const revision = generation, id = recording.audioRecordingId || recording.id; button.disabled = true;
      try {
        const { recording: fresh } = await session.json(`/admin/recordings/${id}`);
        if (revision !== generation || !container.isConnected) return; draw(fresh);
        if (fresh.deletedAt || fresh.status === 'DELETING') return;
        const blob = await session.blob(`/admin/recordings/${id}/audio`);
        if (revision !== generation || !container.isConnected) return;
        release(); stage.querySelector('audio')?.remove();
        player = UI.el('audio', { 'aria-label': 'Áudio original do ditado' }); player.controls = true; player.preload = 'metadata'; objectUrl = URL.createObjectURL(blob); player.src = objectUrl;
        stage.append(player); button.hidden = true; await player.play().catch(() => { message.textContent = 'Clique no player para iniciar.'; });
      } catch (e) { if (revision === generation) message.textContent = e.message; }
      finally { button.disabled = !!recording.deletedAt; }
    };
  }
  globalThis.EdenAdminAudio = Object.freeze({
    connect(value) { release(); session = value; generation++; },
    disconnect() { release(); session = null; generation++; },
    release, mount,
  });
  window.addEventListener('pagehide', release);
})();
