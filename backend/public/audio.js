(() => {
  let session = null, generation = 0, player = null, objectUrl = null;
  const el = (tag, text) => { const n = document.createElement(tag); if (text != null) n.textContent = text; return n; };
  const release = () => { if (player) { player.pause(); player.removeAttribute('src'); player.load(); } player = null; if (objectUrl) URL.revokeObjectURL(objectUrl); objectUrl = null; };
  function mount(container, recording) {
    container.replaceChildren();
    if (!recording?.audioRecordingId && !recording?.id) { container.append(el('p','Áudio não disponível')); return; }
    const message = el('p'); container.append(el('h3','Áudio original'), message);
    const draw = r => {
      message.textContent = r.deletedAt ? `Áudio removido por política de retenção em: ${new Date(r.deletedAt).toLocaleString('pt-BR')}`
        : `Duração: ${r.durationMs == null ? 'Não disponível' : (r.durationMs/1000).toFixed(1) + ' s'} · Tamanho: ${(r.sizeBytes/1024/1024).toFixed(2)} MB · Formato: ${r.mimeType} · Status: ${r.status} · Retenção até: ${r.retentionUntil ? new Date(r.retentionUntil).toLocaleString('pt-BR') : 'Sem exclusão automática'}`;
    };
    draw(recording);
    const button = el('button','Reproduzir'); button.type = 'button'; button.className = 'quiet-button'; button.disabled = !!recording.deletedAt;
    container.append(button);
    button.onclick = async () => {
      if (!session) { message.textContent = 'Entre com sua conta ADMIN na seção Usuários / Médicos para reproduzir.'; return; }
      const revision = generation, id = recording.audioRecordingId || recording.id; button.disabled = true;
      try {
        const { recording: fresh } = await session.json(`/admin/recordings/${id}`);
        if (revision !== generation || !container.isConnected) return; draw(fresh);
        if (fresh.deletedAt || fresh.status === 'DELETING') return;
        const blob = await session.blob(`/admin/recordings/${id}/audio`);
        if (revision !== generation || !container.isConnected) return;
        release(); container.querySelector('audio')?.remove();
        player = el('audio'); player.controls = true; player.preload = 'metadata'; objectUrl = URL.createObjectURL(blob); player.src = objectUrl;
        container.append(player); await player.play().catch(() => { message.textContent += ' · Clique no player para iniciar.'; });
      } catch (e) { if (revision === generation) message.textContent = e.message; }
      finally { button.disabled = !!recording.deletedAt; }
    };
  }
  globalThis.EdenAdminAudio = {
    connect(value) { release(); session = value; generation++; window.dispatchEvent(new Event('eden-admin-session')); },
    disconnect() { release(); session = null; generation++; document.getElementById('audio-library')?.replaceChildren(); window.dispatchEvent(new Event('eden-admin-session')); },
    authenticated: () => !!session, hasPlayer: () => !!player, release, mount,
    json: path => session.json(path),
    async library(container) {
      if (!session) return; const revision = generation;
      const { recordings } = await session.json('/admin/recordings'); if (revision !== generation) return;
      container.replaceChildren();
      if (!recordings.length) container.append(el('p','Nenhum áudio recebido.'));
      for (const recording of recordings) {
        const card = el('details'), summary = el('summary', `${recording.doctor?.name || recording.doctorUserId} · ${new Date(recording.createdAt).toLocaleString('pt-BR')} · ${recording.recordingId}`), body = el('div');
        card.append(summary, body); mount(body, recording); container.append(card);
      }
    },
  };
  window.addEventListener('pagehide', release);
})();
