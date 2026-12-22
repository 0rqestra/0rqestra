// Voice input in the chat, like ChatGPT, Claude and Gemini: record with the microphone, then the speech is turned
// into text in the message box, where it can be edited before sending. This file holds the parts without React:
// the recorder (getUserMedia + MediaRecorder, with a level meter), the error messages, and the step that hands the
// recording to the transcriber. The transcriber is `window.orqestra.speech.transcribe`; until the app offers one,
// the microphone button is not shown (VoiceInput.jsx).

export const MAX_RECORDING_MS = 2 * 60 * 1000;
export const MIN_RECORDING_MS = 400;
// Two minutes of mono 16 kHz 16-bit PCM WAV is 3,840,044 bytes, under the 4 MB speech-to-text gateway and IPC limit.
export const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
export const WAV_SAMPLE_RATE = 16_000;
export const MAX_WAV_SAMPLES = Math.floor((MAX_RECORDING_MS / 1000) * WAV_SAMPLE_RATE);
export const TRANSCRIBE_TIMEOUT_MS = 60 * 1000;
// Holding the button at least this long records only while it is held (push to talk); a shorter press toggles.
export const HOLD_MS = 450;

const MESSAGES = {
  unsupported: 'Voice input does not work here.',
  denied: 'Microphone access is blocked. Allow it for Orqestra in your system or browser settings, then try again.',
  denied_mac: 'Microphone access is off for Orqestra. Turn it on in System Settings → Privacy & Security → Microphone, then try again.',
  denied_windows: 'Microphone access is off. Turn on "Let desktop apps access your microphone" in Windows Settings → Privacy & security → Microphone, then try again.',
  no_mic: 'No microphone was found. Connect one and try again.',
  busy: 'The microphone could not be started. Another app may be using it.',
  short: 'The recording was too short. Hold the button a little longer, or tap once to start and again to stop.',
  too_large: 'The recording is too long to turn into text.',
  empty: 'No speech was heard. Try again.',
  timeout: 'Turning the recording into text took too long.',
  transcribe: 'Could not turn the recording into text.',
};
// The recording is kept for these, so Retry sends it again instead of asking the person to speak again.
const RETRYABLE = new Set(['timeout', 'transcribe']);

export function voiceError(code, cause) {
  const reason = code === 'transcribe' ? cleanReason(cause) : '';
  const error = new Error(reason ? `${MESSAGES[code]} ${reason}` : (MESSAGES[code] || MESSAGES.transcribe));
  return Object.assign(error, { code, retry: RETRYABLE.has(code) });
}

function cleanReason(cause) {
  const text = String(cause?.message || cause || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '').trim();
  if (!text) return '';
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

// getUserMedia's errors, by their DOMException name.
export function micError(error) {
  switch (error?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
    case 'PermissionDeniedError':
      return voiceError('denied', error);
    case 'NotFoundError':
    case 'OverconstrainedError':
    case 'DevicesNotFoundError':
      return voiceError('no_mic', error);
    default:
      return voiceError('busy', error);
  }
}

const TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
export function pickMimeType(isSupported) {
  for (const type of TYPES) {
    try { if (isSupported(type)) return type; } catch { /* try the next one */ }
  }
  return '';
}

// 0 (silence) to 1 (loud speech), from one frame of samples between -1 and 1.
export function levelOf(samples) {
  if (!samples?.length) return 0;
  let sum = 0;
  for (const s of samples) sum += s * s;
  return Math.min(1, Math.sqrt(Math.sqrt(sum / samples.length)) * 1.6);
}

export function formatElapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

// The text goes where the cursor is (replacing a selection), with a space on either side when the words would
// otherwise run together. Returns the new value and where the cursor goes: right after the inserted text.
export function insertAtCursor(value, start, end, text) {
  const v = String(value ?? '');
  const from = Math.max(0, Math.min(Number.isInteger(start) ? start : v.length, v.length));
  const to = Math.max(from, Math.min(Number.isInteger(end) ? end : from, v.length));
  const before = v.slice(0, from);
  const after = v.slice(to);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const trail = after && !/^[\s.,!?;:]/.test(after) ? ' ' : '';
  const head = before + lead + text;
  return { value: head + trail + after, caret: head.length };
}

export const releaseStops = (heldMs) => heldMs >= HOLD_MS;

// Canonical 44-byte RIFF/WAVE mono 16-bit PCM (format 1, no extra chunks) accepted by the gateway's strict WAV check.
export function encodeWavPcm16(samples, sampleRate = WAV_SAMPLE_RATE) {
  const rate = Math.max(8000, Math.min(48_000, Math.round(sampleRate || WAV_SAMPLE_RATE)));
  const count = Math.min(samples?.length || 0, MAX_WAV_SAMPLES);
  const dataBytes = count * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const out = new Uint8Array(buf);
  const view = new DataView(buf);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, 36 + dataBytes, true);
  out.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
  out.set([0x66, 0x6d, 0x74, 0x20], 12); // fmt
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  out.set([0x64, 0x61, 0x74, 0x61], 36); // data
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < count; i++) view.setInt16(44 + i * 2, samples[i], true);
  return out;
}

const clampPcm16 = (v) => {
  const c = Math.max(-1, Math.min(1, Number.isFinite(v) ? v : 0));
  return c < 0 ? Math.round(c * 0x8000) : Math.round(c * 0x7fff);
};

// Mixes 1+ Float32 channels to mono and resamples to 16 kHz Int16 PCM (capped at MAX_WAV_SAMPLES = 2 minutes).
export function resampleMono16k(channels, sourceRate, targetRate = WAV_SAMPLE_RATE) {
  const list = (channels || []).filter((c) => c?.length > 0);
  const len = list[0]?.length || 0;
  if (!len || !Number.isFinite(sourceRate) || sourceRate <= 0) return new Int16Array(0);
  const at = (idx) => {
    let s = 0;
    for (let c = 0; c < list.length; c++) s += list[c][idx] || 0;
    return s / list.length;
  };
  const outLen = Math.min(MAX_WAV_SAMPLES, Math.max(1, Math.round((len * targetRate) / sourceRate)));
  const out = new Int16Array(outLen);
  const ratio = sourceRate / targetRate;
  for (let i = 0; i < outLen; i++) {
    if (ratio >= 1) {
      const from = Math.min(len - 1, Math.floor(i * ratio));
      const to = Math.min(len, Math.max(from + 1, Math.floor((i + 1) * ratio)));
      let sum = 0;
      for (let j = from; j < to; j++) sum += at(j);
      out[i] = clampPcm16(sum / (to - from));
    } else {
      const pos = i * ratio;
      const i0 = Math.min(len - 1, Math.floor(pos));
      const i1 = Math.min(len - 1, i0 + 1);
      const frac = pos - i0;
      out[i] = clampPcm16(at(i0) * (1 - frac) + at(i1) * frac);
    }
  }
  return out;
}

export function audioBufferToWav(decoded, targetRate = WAV_SAMPLE_RATE) {
  const count = Math.max(0, Number(decoded?.numberOfChannels) || 0);
  const channels = [];
  for (let c = 0; c < count; c++) channels.push(decoded.getChannelData(c));
  const pcm = resampleMono16k(channels, decoded?.sampleRate, targetRate);
  return pcm.length ? encodeWavPcm16(pcm, targetRate) : new Uint8Array(0);
}

export async function decodeBlobToWav(blob, AudioContextImpl) {
  if (!AudioContextImpl) throw voiceError('unsupported');
  const ctx = new AudioContextImpl();
  try {
    const buf = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(buf.slice(0));
    return audioBufferToWav(decoded);
  } finally {
    Promise.resolve().then(() => ctx.close?.()).catch(() => {});
  }
}

function createStreamDownsampler(sourceRate, targetRate = WAV_SAMPLE_RATE) {
  const ratio = sourceRate > 0 ? sourceRate / targetRate : 3;
  const PAGE = 16_000;
  const pages = [];
  let page = null;
  let pagePos = PAGE;
  let total = 0;
  let pos = 0;
  let acc = 0;
  let weight = 0;
  let nextBoundary = ratio;
  const emit = (sample) => {
    if (pagePos >= PAGE) {
      page = new Int16Array(PAGE);
      pages.push(page);
      pagePos = 0;
    }
    page[pagePos++] = sample;
    total += 1;
  };
  return {
    push(input) {
      if (!input?.length || total >= MAX_WAV_SAMPLES) return;
      for (let i = 0; i < input.length && total < MAX_WAV_SAMPLES; i++) {
        const s = input[i];
        let left = 1;
        while (pos + left >= nextBoundary && total < MAX_WAV_SAMPLES) {
          const take = nextBoundary - pos;
          acc += s * take;
          weight += take;
          emit(clampPcm16(weight > 0 ? acc / weight : s));
          pos = nextBoundary;
          left -= take;
          acc = 0;
          weight = 0;
          nextBoundary += ratio;
        }
        if (left > 0 && total < MAX_WAV_SAMPLES) {
          acc += s * left;
          weight += left;
          pos += left;
        }
      }
    },
    finish() {
      const joined = new Int16Array(total);
      let offset = 0;
      for (let i = 0; i < pages.length; i++) {
        const take = Math.min(PAGE, total - offset);
        joined.set(pages[i].subarray(0, take), offset);
        offset += take;
      }
      return joined;
    },
    count: () => total,
  };
}

// The transcriber the app offers, or null when there is none (the button is then hidden).
export function transcriberFrom(api) {
  const transcribe = api?.speech?.transcribe;
  return typeof transcribe === 'function' ? (request) => transcribe(request) : null;
}

// Whether the button is shown: a transcriber that says it is ready (Orqestra AI with voice input switched on).
export async function speechReady(api) {
  if (!transcriberFrom(api)) return false;
  if (typeof api.speech.status !== 'function') return true;
  try {
    return (await api.speech.status())?.ready === true;
  } catch {
    return false;
  }
}

// The system's own microphone setting (main/speech/microphone.ts), asked before recording so the message can say
// where to turn it on. The web version and Linux answer "unknown" or nothing; recording is then simply tried.
export async function systemAccessError(api, platform) {
  const ask = api?.speech?.microphoneAccess;
  if (typeof ask !== 'function') return null;
  let access;
  try { access = await ask(); } catch { return null; }
  if (access !== 'denied' && access !== 'restricted') return null;
  return voiceError(/Mac/i.test(platform || '') ? 'denied_mac' : /Win/i.test(platform || '') ? 'denied_windows' : 'denied');
}

export function createRecorder({ mediaDevices, MediaRecorderImpl, AudioContextImpl, now = () => Date.now(), checkAccess = async () => null }) {
  let stream = null;
  let recorder = null;
  let context = null;
  let analyser = null;
  let processor = null;
  let silence = null;
  let pcm = null;
  let frame = null;
  let chunks = [];
  let startedAt = 0;
  let mimeType = '';

  const release = () => {
    if (processor) {
      processor.onaudioprocess = null;
      try { processor.disconnect(); } catch { /* already disconnected */ }
      processor = null;
    }
    if (silence) {
      try { silence.disconnect(); } catch { /* already disconnected */ }
      silence = null;
    }
    for (const track of stream?.getTracks?.() || []) {
      try { track.stop(); } catch { /* already stopped */ }
    }
    stream = null;
    const ctx = context;
    context = null;
    if (ctx) Promise.resolve().then(() => ctx.close?.()).catch(() => {});
    analyser = null;
  };

  return {
    async start() {
      if (!mediaDevices?.getUserMedia || !MediaRecorderImpl) throw voiceError('unsupported');
      const blocked = await checkAccess();
      if (blocked) throw blocked;
      try {
        stream = await mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      } catch (error) {
        throw micError(error);
      }
      try {
        mimeType = pickMimeType((type) => MediaRecorderImpl.isTypeSupported?.(type));
        recorder = new MediaRecorderImpl(stream, mimeType ? { mimeType } : undefined);
        chunks = [];
        recorder.ondataavailable = (event) => { if (event.data?.size) chunks.push(event.data); };
        recorder.start(250);
        startedAt = now();
      } catch (error) {
        recorder = null;
        release();
        throw voiceError('busy', error);
      }
      // The level meter and direct 16 kHz mono PCM WAV capture (so speech-to-text receives canonical uncompressed WAV).
      pcm = null;
      if (AudioContextImpl) {
        try {
          const ctx = new AudioContextImpl();
          context = ctx;
          if (ctx.state === 'suspended') void Promise.resolve(ctx.resume?.()).catch(() => {});
          const source = ctx.createMediaStreamSource(stream);
          analyser = ctx.createAnalyser();
          analyser.fftSize = 512;
          source.connect(analyser);
          frame = new Float32Array(analyser.fftSize);
          if (typeof ctx.createScriptProcessor === 'function' && typeof ctx.createGain === 'function' && ctx.destination) {
            const down = createStreamDownsampler(ctx.sampleRate || 48_000, WAV_SAMPLE_RATE);
            const proc = ctx.createScriptProcessor(2048, 1, 1);
            const mute = ctx.createGain();
            mute.gain.value = 0;
            proc.onaudioprocess = (ev) => { down.push(ev.inputBuffer?.getChannelData?.(0)); };
            source.connect(proc);
            proc.connect(mute);
            mute.connect(ctx.destination);
            processor = proc;
            silence = mute;
            pcm = down;
          }
        } catch {
          analyser = null;
          pcm = null;
        }
      }
    },
    level() {
      if (!analyser || !frame) return 0;
      analyser.getFloatTimeDomainData(frame);
      return levelOf(frame);
    },
    elapsed() {
      return startedAt ? now() - startedAt : 0;
    },
    stop() {
      return new Promise((resolve, reject) => {
        const rec = recorder;
        if (!rec) { reject(voiceError('busy')); return; }
        const durationMs = now() - startedAt;
        const type = rec.mimeType || mimeType || 'audio/webm';
        const captured = pcm;
        pcm = null;
        rec.onstop = () => {
          recorder = null;
          if (captured && captured.count() > 0) {
            const wav = encodeWavPcm16(captured.finish(), WAV_SAMPLE_RATE);
            chunks = [];
            release();
            resolve({ blob: new Blob([wav], { type: 'audio/wav' }), mimeType: 'audio/wav', durationMs });
            return;
          }
          const blob = new Blob(chunks, { type });
          chunks = [];
          release();
          resolve({ blob, mimeType: type, durationMs });
        };
        try {
          rec.stop();
        } catch (error) {
          recorder = null;
          release();
          reject(voiceError('busy', error));
        }
      });
    },
    // Stops without keeping anything.
    cancel() {
      const rec = recorder;
      recorder = null;
      pcm = null;
      chunks = [];
      if (rec) {
        rec.ondataavailable = null;
        rec.onstop = null;
        try { if (rec.state !== 'inactive') rec.stop(); } catch { /* stopping anyway */ }
      }
      release();
    },
  };
}

// Hands a finished recording to the transcriber and returns the text. Errors carry a `code` (voiceError).
export async function transcribeRecording(transcribe, recording, { timeoutMs = TRANSCRIBE_TIMEOUT_MS, setTimer = setTimeout, clearTimer = clearTimeout, decodeAudio = null } = {}) {
  if (recording.durationMs < MIN_RECORDING_MS) throw voiceError('short');
  if (!recording.blob.size) throw voiceError('empty');
  // One identity per recording, including a retry after the previous response was lost.
  recording.requestId ||= globalThis.crypto.randomUUID();
  let audio;
  let mimeType = recording.mimeType;
  if (mimeType !== 'audio/wav' && typeof decodeAudio === 'function') {
    try {
      audio = recording.wavBytes || await decodeAudio(recording.blob);
      recording.wavBytes = audio;
      mimeType = 'audio/wav';
    } catch (error) {
      if (error?.code && MESSAGES[error.code]) throw error;
      throw voiceError('transcribe', error);
    }
    if (!audio?.byteLength) throw voiceError('empty');
    if (audio.byteLength > MAX_AUDIO_BYTES) throw voiceError('too_large');
  } else {
    if (recording.blob.size > MAX_AUDIO_BYTES) throw voiceError('too_large');
    audio = new Uint8Array(await recording.blob.arrayBuffer());
  }
  let timer = null;
  const timeout = new Promise((_, reject) => { timer = setTimer(() => reject(voiceError('timeout')), timeoutMs); });
  try {
    const result = await Promise.race([transcribe({ audio, mimeType, durationMs: recording.durationMs, requestId: recording.requestId }), timeout]);
    if (result?.error?.retry === false) throw Object.assign(voiceError('transcribe', result.error.message), { retry: false });
    const text = String((typeof result === 'string' ? result : result?.text) ?? '').trim();
    if (!text) throw voiceError('empty');
    return text;
  } catch (error) {
    if (error?.code && MESSAGES[error.code]) throw error;
    throw voiceError('transcribe', error);
  } finally {
    clearTimer(timer);
  }
}
