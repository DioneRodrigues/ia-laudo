(() => {
  const EV = globalThis.EdenVoice;
  const log = (message) => {
    if (EV.Logger) EV.Logger.info(message);
    else console.info(`[Eden Voice] ${message}`);
  };
  const microphoneError = (error) => new Error({
    NotAllowedError: 'Acesso ao microfone recusado. Libere o microfone nas permissões deste site.',
    NotFoundError: 'Nenhuma entrada de áudio encontrada. Conecte um microfone.',
    NotReadableError: 'Não foi possível abrir o microfone. Verifique se outro aplicativo está usando o dispositivo.',
    SecurityError: 'O navegador bloqueou o microfone nesta página.',
  }[error.name] || 'Não foi possível iniciar a gravação. Verifique o microfone.');

  EV.AudioRecorder = class {
    constructor(onUnexpectedStop, onFinalized, onLevel = () => {}) {
      this.onFinalized = onFinalized;
      this.onLevel = onLevel;
      this.onUnexpectedStop = onUnexpectedStop;
      this.generation = 0;
      this.activeSince = null;
      this.recordedMs = 0;
    }
    durationSeconds() {
      return (this.recordedMs + (this.activeSince === null ? 0 : performance.now() - this.activeSince)) / 1000;
    }
    freezeDuration() {
      if (this.activeSince !== null) this.recordedMs += performance.now() - this.activeSince;
      this.activeSince = null;
    }
    pause() {
      if (this.recorder?.state !== 'recording') return;
      this.recorder.pause();
      this.freezeDuration();
      log('Gravação pausada');
    }
    resume() {
      if (this.recorder?.state !== 'paused') return;
      this.recorder.resume();
      this.activeSince = performance.now();
      log('Gravação retomada');
    }
    closeTracks() {
      this.freezeDuration();
      if (this.stream) {
        this.trackInfo = { ...EV.getMediaTrackInfo(this.stream.getAudioTracks()[0]), mutedAtStart: this.trackInfo?.mutedAtStart, everUnmuted: this.trackInfo?.everUnmuted };
        this.stopMonitor?.();
        this.stream.getTracks().forEach((track) => track.stop());
        this.stream = null;
        log('Microfone encerrado');
      }
    }
    async start(beforeStart) {
      if (!globalThis.MediaRecorder) throw new Error('Este navegador não oferece MediaRecorder. Use o Chrome atualizado.');
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microfone indisponível. Abra o PACS em HTTPS.');
      const generation = ++this.generation;
      log('Solicitando acesso ao microfone');
      let stream;
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
      catch (error) { throw microphoneError(error); }
      if (generation !== this.generation) {
        stream.getTracks().forEach((track) => track.stop());
        log('Microfone encerrado');
        throw new Error('A página mudou durante a solicitação do microfone.');
      }
      this.stream = stream;
      try { beforeStart?.(); }
      catch (error) { this.closeTracks(); throw error; }
      try {
        const track = stream.getAudioTracks()[0];
        this.trackInfo = { ...EV.getMediaTrackInfo(track), mutedAtStart: !!track?.muted || track?.enabled === false, everUnmuted: !track?.muted };
        if (!track || track.readyState === 'ended') throw Object.assign(new Error(EV.createProcessingError('capture', { code: 'AUDIO_TRACK_ENDED' }).message), { code: 'AUDIO_TRACK_ENDED' });
        if (track.muted || !track.enabled) this.onLevel({ muted: true });
        track.addEventListener('mute', () => this.onLevel({ muted: true }));
        track.addEventListener('unmute', () => { this.trackInfo.everUnmuted = true; });
        this.stopMonitor = EV.monitorMicrophone(stream, (level) => this.onLevel({ ...level, muted: track.muted || !track.enabled }), () => this.recorder?.state === 'recording');
        const preferred = 'audio/webm;codecs=opus';
        this.recorder = new MediaRecorder(stream, MediaRecorder.isTypeSupported(preferred) ? { mimeType: preferred } : {});
        const chunks = [];
        let bytes = 0;
        let failure;
        this.finished = new Promise((resolve, reject) => {
          this.recorder.ondataavailable = ({ data }) => {
            if (data.size) { chunks.push(data); bytes += data.size; }
            if (bytes > EV.CONFIG.MAX_AUDIO_BYTES && this.recorder.state !== 'inactive') {
              failure = new Error('Gravação excedeu 20 MB. Faça um ditado menor.');
              this.stop();
              this.onUnexpectedStop(failure);
            }
          };
          this.recorder.onerror = () => {
            failure = new Error('O navegador interrompeu a gravação. Grave novamente.');
            this.closeTracks();
            this.onUnexpectedStop(failure);
          };
          this.recorder.onstop = async () => {
            this.closeTracks();
            const blob = new Blob(chunks, { type: this.recorder.mimeType || chunks[0]?.type || 'audio/webm' });
            if (!blob.size) return reject(Object.assign(new Error(EV.createProcessingError('audio_validation', { code: 'AUDIO_EMPTY' }).message), { code: 'AUDIO_EMPTY' }));
            try { await this.onFinalized?.(blob, this.durationSeconds(), this.trackInfo); }
            catch (storageError) { return reject(storageError); }
            if (failure) return reject(failure);
            log(`Blob criado: ${(blob.size / 1024 / 1024).toFixed(2)} MB`);
            resolve(blob);
          };
        });
        // Pode haver cancelamento antes de o controlador aguardar stop().
        this.finished.catch(() => {});
        stream.getAudioTracks().forEach((track) => track.addEventListener('ended', () => {
          if (['recording', 'paused'].includes(this.recorder.state)) {
            failure = Object.assign(new Error(EV.createProcessingError('capture', { code: 'AUDIO_TRACK_ENDED' }).message), { code: 'AUDIO_TRACK_ENDED' });
            this.stop();
            this.onUnexpectedStop(failure);
          }
        }));
        // TODO Fase 2: persistir incrementalmente os chunks com start(1000).
        // V1: somente o Blob final é persistido antes da transmissão.
        this.recorder.start(1000);
        this.recordedMs = 0;
        this.activeSince = performance.now();
      } catch (error) { this.closeTracks(); throw error.code ? error : microphoneError(error); }
    }
    stop() {
      if (this.recorder?.state !== 'inactive' && this.recorder) this.recorder.stop();
      this.closeTracks();
      return this.finished;
    }
    dispose() {
      this.generation++;
      this.stop();
    }
  };
})();
