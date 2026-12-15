(() => {
  const EV = globalThis.EdenVoice;
  const allowed = new Set(['beginRecording', 'saveRecording', 'getRecording', 'updateRecording', 'deleteRecording', 'getRecentRecordings', 'cleanupRecordings', 'recoverInterruptedRecordings', 'claim', 'release']);
  let connected = false;
  window.addEventListener('message', async (event) => {
    if (event.source !== parent || event.origin !== 'https://pacs.evacenter.com' || event.data?.type !== 'eden-audio-connect' || !event.ports[0]) return;
    if (connected) return;
    const authorization = await chrome.runtime.sendMessage({ type: 'eden-audio:verify', token: event.data.token });
    if (!authorization?.valid || connected) return;
    connected = true;
    const port = event.ports[0];
    const owners = new Set();
    const initial = await chrome.runtime.sendMessage({ type: 'eden-voice:auth', action: 'current' });
    if (initial?.user?.id) owners.add(initial.user.id);
    port.onmessage = async ({ data: { id, method, args } }) => {
      try {
        let result;
        if (method === 'api') result = await chrome.runtime.sendMessage(args[0]);
        else if (allowed.has(method)) {
          const current = await chrome.runtime.sendMessage({ type: 'eden-voice:auth', action: 'current' });
          const owner = current?.user?.id;
          if (owner) owners.add(owner);
          if (method === 'beginRecording') {
            if (!owner || owner !== args[0]?.ownerUserId) throw new Error('Autenticação necessária para iniciar esta gravação.');
          } else if (method === 'saveRecording') {
            // A capture begun before logout may still finish saving on this private channel.
            if (!owners.has(args[0]?.ownerUserId)) throw new Error('Autenticação necessária para salvar esta gravação.');
          } else if (['getRecording', 'deleteRecording', 'updateRecording'].includes(method)) {
            const row = await EV.AudioStore.getRecording(args[0]);
            const permitted = method === 'updateRecording' && !owner ? owners.has(row?.ownerUserId) : owner && row?.ownerUserId === owner;
            if (!permitted) throw new Error('Gravação indisponível para esta conta.');
            if (method === 'updateRecording') { delete args[1].ownerUserId; delete args[1].id; }
          }
          result = await EV.AudioStore[method](...args);
          if (method === 'getRecentRecordings') result = result.filter(row => owner && row.ownerUserId === owner && row.status !== 'recording');
        }
        else throw new Error('Operação não autorizada.');
        // Lists/checkpoint acknowledgements carry metadata only; playback loads a single Blob on demand.
        const metadata = (row) => { if (!row?.audio) return row; const { blob, ...audio } = row.audio; return { ...row, audio }; };
        if (method === 'getRecentRecordings') result = result.map(metadata);
        if (['saveRecording', 'updateRecording'].includes(method)) result = metadata(result);
        port.postMessage({ id, result });
      } catch (error) { port.postMessage({ id, error: { name: error.name, message: error.message } }); }
    };
    port.start(); port.postMessage({ ready: true });
  });
})();
