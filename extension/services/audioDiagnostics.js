(() => {
  const EV = globalThis.EdenVoice ||= {};
  const config = EV.AUDIO_DIAGNOSTIC_CONFIG = Object.freeze({
    MIN_DURATION_MS: 500, MIN_BLOB_BYTES: 1000,
    SILENCE_RMS_THRESHOLD: 0.00001, SILENCE_PEAK_THRESHOLD: 0.0001,
    LOW_ENERGY_MAX_MS: 1500, LOW_ENERGY_RMS: 0.001, LOW_ENERGY_PEAK: 0.01,
    SILENCE_WARNING_MS: 5000, DECODE_TIMEOUT_MS: 8000,
  });
  EV.getMediaTrackInfo = (track) => {
    const settings = track?.getSettings?.() || {};
    return { enabled: track?.enabled, muted: track?.muted, readyState: track?.readyState,
      sampleRate: settings.sampleRate, channelCount: settings.channelCount,
      deviceIdAvailable: !!settings.deviceId }; // No hardware identifier or user-provided device name leaves the capture context.
  };
  EV.analyzeRecordedAudio = async ({ blob, durationMs, mediaTrackInfo = {}, decodeAudio } = {}) => {
    const result = { version: 2, valid: true, status: 'unknown', sizeBytes: blob?.size || 0, durationMs,
      mimeType: blob?.type || '', smallBlob: (blob?.size || 0) < config.MIN_BLOB_BYTES, track: mediaTrackInfo, signal: { rms: null, peak: null, hasUsefulSignal: null } };
    const finish = (status, valid = false) => {
      Object.assign(result, { status, valid, code: ({ empty_blob: 'AUDIO_EMPTY', too_short: 'AUDIO_TOO_SHORT', silent: 'AUDIO_SILENT', track_muted: 'AUDIO_TRACK_MUTED', track_ended: 'AUDIO_TRACK_ENDED', decode_failed: 'AUDIO_DECODE_FAILED' })[status] || null });
      result.validationDecision = status === 'track_muted' ? 'AUDIO_MUTED' : result.code || 'AUDIO_VALID';
      if (valid && status === 'decode_failed') result.validationDecision = 'AUDIO_UNVERIFIED';
      return result;
    };
    if (!blob?.size) return finish('empty_blob');
    if (Number.isFinite(durationMs) && durationMs < config.MIN_DURATION_MS) return finish('too_short');
    let context, timer;
    try {
      const decode = decodeAudio || (async (buffer) => {
        const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
        if (!Context) throw new Error('Decoder unavailable');
        context = new Context(); return context.decodeAudioData(buffer);
      });
      const audio = await Promise.race([blob.arrayBuffer().then(decode), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Decode deadline')), config.DECODE_TIMEOUT_MS); })]);
      let sum = 0, peak = 0, count = 0;
      for (let channel = 0; channel < audio.numberOfChannels; channel++) {
        const samples = audio.getChannelData(channel);
        for (let i = 0; i < samples.length; i++) { const sample = samples[i]; if (!Number.isFinite(sample)) throw new Error('Invalid sample'); sum += sample * sample; peak = Math.max(peak, Math.abs(sample)); count++; }
      }
      if (!count) throw new Error('No decoded samples');
      result.decodedDurationMs = audio.duration * 1000;
      const rms = Math.sqrt(sum / count);
      const silent = rms < config.SILENCE_RMS_THRESHOLD && peak < config.SILENCE_PEAK_THRESHOLD;
      result.signal = { rms, peak, hasUsefulSignal: !silent };
      if (silent) return finish(mediaTrackInfo.muted || mediaTrackInfo.enabled === false ? 'track_muted' : mediaTrackInfo.readyState === 'ended' ? 'track_ended' : 'silent');
      if (result.decodedDurationMs <= config.LOW_ENERGY_MAX_MS && rms <= config.LOW_ENERGY_RMS && peak <= config.LOW_ENERGY_PEAK) {
        result.validationReason = 'AUDIO_LOW_ENERGY_SUSPECTED';
      }
      // A muted/ended snapshot does not invalidate useful speech captured before that event.

      return finish('ok', true);
    } catch {
      if (mediaTrackInfo.mutedAtStart === true && mediaTrackInfo.everUnmuted === false && (mediaTrackInfo.muted || mediaTrackInfo.enabled === false)) return finish('track_muted');
      if (Number.isFinite(durationMs) && durationMs < config.MIN_DURATION_MS) return finish('too_short');
      return finish('decode_failed', true); // Decoder failure and small files are not evidence of silence.
    } finally { clearTimeout(timer); if (context) void context.close().catch(() => {}); }
  };
  EV.monitorMicrophone = (stream, onLevel, isRecording = () => true) => {
    let context, source, timer;
    try {
      context = new (globalThis.AudioContext || globalThis.webkitAudioContext)();
      const analyser = context.createAnalyser(); analyser.fftSize = 2048;
      source = context.createMediaStreamSource(stream); source.connect(analyser);
      void context.resume().catch(() => {});
      const samples = new Float32Array(analyser.fftSize); let silentSince = performance.now();
      timer = setInterval(() => {
        if (!isRecording() || context.state !== 'running') { silentSince = performance.now(); onLevel({ unavailable: context.state !== 'running' }); return; }
        analyser.getFloatTimeDomainData(samples);
        let sum = 0, peak = 0;
        for (const sample of samples) { sum += sample * sample; peak = Math.max(peak, Math.abs(sample)); }
        const rms = Math.sqrt(sum / samples.length);
        if (rms >= config.SILENCE_RMS_THRESHOLD || peak >= config.SILENCE_PEAK_THRESHOLD) silentSince = performance.now();
        onLevel({ rms, peak, silent: performance.now() - silentSince >= config.SILENCE_WARNING_MS });
      }, 100);
    } catch { onLevel({ unavailable: true }); }
    return () => { clearInterval(timer); source?.disconnect(); if (context) void context.close().catch(() => {}); };
  };
})();
