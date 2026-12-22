import { describe, expect, it, vi } from 'vitest';
import { HOLD_MS, MAX_AUDIO_BYTES, MAX_WAV_SAMPLES, WAV_SAMPLE_RATE, audioBufferToWav, createRecorder, decodeBlobToWav, encodeWavPcm16, formatElapsed, insertAtCursor, levelOf, micError, pickMimeType, releaseStops, resampleMono16k, transcribeRecording, transcriberFrom } from './voice-input.mjs';

// A fake microphone: no real audio device is ever opened in these tests.
function fakeMic({ fail = null } = {}) {
  const tracks = [{ stopped: false, stop() { this.stopped = true; } }];
  const stream = { getTracks: () => tracks };
  const mediaDevices = {
    getUserMedia: vi.fn(async () => {
      if (fail) throw Object.assign(new Error(fail), { name: fail });
      return stream;
    }),
  };
  const made = [];
  class FakeRecorder {
    static isTypeSupported(type) { return type === 'audio/webm;codecs=opus'; }
    constructor(s, options) { this.stream = s; this.mimeType = options?.mimeType || ''; this.state = 'inactive'; made.push(this); }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob(['opus-bytes']) });
      this.onstop?.();
    }
  }
  let closed = 0;
  class FakeAudioContext {
    createAnalyser() { return { fftSize: 0, getFloatTimeDomainData(frame) { frame.fill(0.25); } }; }
    createMediaStreamSource() { return { connect() {} }; }
    close() { closed += 1; return Promise.resolve(); }
  }
  return { mediaDevices, tracks, made, FakeRecorder, FakeAudioContext, closed: () => closed };
}

describe('recording', () => {
  it('records, shows a level and the time, and hands back the audio when stopped', async () => {
    const mic = fakeMic();
    let t = 1000;
    const rec = createRecorder({ mediaDevices: mic.mediaDevices, MediaRecorderImpl: mic.FakeRecorder, AudioContextImpl: mic.FakeAudioContext, now: () => t });
    await rec.start();
    expect(mic.made[0].mimeType).toBe('audio/webm;codecs=opus');
    expect(rec.level()).toBeGreaterThan(0.5);
    t = 8200;
    expect(rec.elapsed()).toBe(7200);
    const out = await rec.stop();
    expect(out.durationMs).toBe(7200);
    expect(out.mimeType).toBe('audio/webm;codecs=opus');
    expect(await out.blob.text()).toBe('opus-bytes');
    expect(mic.tracks[0].stopped).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(mic.closed()).toBe(1);
  });

  it('cancel stops the microphone and keeps nothing', async () => {
    const mic = fakeMic();
    const rec = createRecorder({ mediaDevices: mic.mediaDevices, MediaRecorderImpl: mic.FakeRecorder });
    await rec.start();
    const onstop = vi.fn();
    mic.made[0].onstop = onstop;
    rec.cancel();
    expect(onstop).not.toHaveBeenCalled();
    expect(mic.tracks[0].stopped).toBe(true);
    expect(mic.made[0].state).toBe('inactive');
    await expect(rec.stop()).rejects.toMatchObject({ code: 'busy' });
  });

  it('records without a level meter when audio analysis is not available', async () => {
    const mic = fakeMic();
    const rec = createRecorder({ mediaDevices: mic.mediaDevices, MediaRecorderImpl: mic.FakeRecorder });
    await rec.start();
    expect(rec.level()).toBe(0);
    expect((await rec.stop()).blob.size).toBeGreaterThan(0);
  });

  it.each([
    ['NotAllowedError', 'denied', /blocked/],
    ['NotFoundError', 'no_mic', /No microphone/],
    ['NotReadableError', 'busy', /Another app/],
  ])('explains a microphone that fails with %s', async (name, code, text) => {
    const mic = fakeMic({ fail: name });
    const rec = createRecorder({ mediaDevices: mic.mediaDevices, MediaRecorderImpl: mic.FakeRecorder });
    await expect(rec.start()).rejects.toMatchObject({ code, message: expect.stringMatching(text), retry: false });
  });

  it('says so when there is no microphone support at all', async () => {
    await expect(createRecorder({ mediaDevices: undefined, MediaRecorderImpl: undefined }).start()).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('releases the microphone when the recorder cannot start', async () => {
    const mic = fakeMic();
    class Broken { static isTypeSupported() { return false; } constructor() { throw new Error('no codec'); } }
    await expect(createRecorder({ mediaDevices: mic.mediaDevices, MediaRecorderImpl: Broken }).start()).rejects.toMatchObject({ code: 'busy' });
    expect(mic.tracks[0].stopped).toBe(true);
  });
});

describe('transcribing', () => {
  const recording = (text = 'audio', durationMs = 3000) => ({ blob: new Blob([text], { type: 'audio/webm' }), mimeType: 'audio/webm', durationMs });

  it('keeps one request identity through a lost response and concurrent retries, with a new one for a new recording', async () => {
    const clip = recording();
    const transcribe = vi.fn().mockRejectedValueOnce(new Error('lost response')).mockResolvedValue({ text: 'hello' });
    await expect(transcribeRecording(transcribe, clip)).rejects.toMatchObject({ retry: true });
    await Promise.all([transcribeRecording(transcribe, clip), transcribeRecording(transcribe, clip)]);
    const ids = transcribe.mock.calls.map(([r]) => r.requestId);
    expect(new Set(ids).size).toBe(1);
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/i);
    await transcribeRecording(transcribe, recording());
    expect(transcribe.mock.calls[3][0].requestId).not.toBe(ids[0]);
  });

  it('does not offer retry after terminal server recovery or expiry', async () => {
    await expect(transcribeRecording(async () => ({ error: { message: 'Record it again.', retry: false } }), recording()))
      .rejects.toMatchObject({ code: 'transcribe', retry: false, message: expect.stringContaining('Record it again.') });
  });

  it('sends the audio bytes and returns the trimmed text', async () => {
    const transcribe = vi.fn(async () => ({ text: '  hello there \n' }));
    expect(await transcribeRecording(transcribe, recording())).toBe('hello there');
    const request = transcribe.mock.calls[0][0];
    expect(request.mimeType).toBe('audio/webm');
    expect(request.durationMs).toBe(3000);
    expect(new TextDecoder().decode(request.audio)).toBe('audio');
  });

  it('accepts a plain string from the transcriber', async () => {
    expect(await transcribeRecording(async () => 'hej', recording())).toBe('hej');
  });

  it('turns a failure into a message that can be retried, without the IPC prefix', async () => {
    const transcribe = async () => { throw new Error("Error invoking remote method 'speech:transcribe': Error: Orqestra AI is not switched on yet"); };
    await expect(transcribeRecording(transcribe, recording())).rejects.toMatchObject({
      code: 'transcribe', retry: true, message: 'Could not turn the recording into text. Orqestra AI is not switched on yet.',
    });
  });

  it('gives up after the timeout, and the recording can be retried', async () => {
    const timers = [];
    const pending = transcribeRecording(() => new Promise(() => {}), recording(), { timeoutMs: 5, setTimer: (fn) => { timers.push(fn); return 1; }, clearTimer: () => {} });
    await Promise.resolve();
    await Promise.resolve();
    timers[0]();
    await expect(pending).rejects.toMatchObject({ code: 'timeout', retry: true });
  });

  it('refuses recordings that are too short, empty or too large before sending them', async () => {
    expect(MAX_AUDIO_BYTES).toBe(4 * 1024 * 1024);
    const transcribe = vi.fn();
    await expect(transcribeRecording(transcribe, recording('a', 100))).rejects.toMatchObject({ code: 'short' });
    await expect(transcribeRecording(transcribe, recording(''))).rejects.toMatchObject({ code: 'empty' });
    const big = { blob: { size: MAX_AUDIO_BYTES + 1, arrayBuffer: async () => new ArrayBuffer(0) }, mimeType: 'audio/webm', durationMs: 3000 };
    await expect(transcribeRecording(transcribe, big)).rejects.toMatchObject({ code: 'too_large' });
    expect(transcribe).not.toHaveBeenCalled();
  });

  it('says no speech was heard when the text is empty', async () => {
    await expect(transcribeRecording(async () => ({ text: '   ' }), recording())).rejects.toMatchObject({ code: 'empty', retry: false });
  });

  it('produces canonical 16 kHz mono 16-bit PCM WAV under 4 MB for up to two minutes', async () => {
    // 2 minutes at 16 kHz mono 16-bit PCM = 3,840,044 bytes (< 4 MB), exact RIFF/WAVE fmt+data layout.
    const twoMin = encodeWavPcm16(new Int16Array(MAX_WAV_SAMPLES + 5000), WAV_SAMPLE_RATE);
    expect(twoMin.byteLength).toBe(44 + MAX_WAV_SAMPLES * 2);
    expect(twoMin.byteLength).toBeLessThan(MAX_AUDIO_BYTES);
    const view = new DataView(twoMin.buffer, twoMin.byteOffset, twoMin.byteLength);
    expect(String.fromCharCode(...twoMin.subarray(0, 4))).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(twoMin.byteLength - 8);
    expect(String.fromCharCode(...twoMin.subarray(8, 16))).toBe('WAVEfmt ');
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint32(28, true)).toBe(32_000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(String.fromCharCode(...twoMin.subarray(36, 40))).toBe('data');
    expect(view.getUint32(40, true)).toBe(MAX_WAV_SAMPLES * 2);

    // Stereo 48 kHz AudioBuffer downmixes and resamples to 16 kHz mono WAV via decodeBlobToWav, cached across retries.
    let decodes = 0;
    class DecodeAudioCtx {
      async decodeAudioData() {
        decodes += 1;
        const left = new Float32Array(48_000).fill(0.5);
        const right = new Float32Array(48_000).fill(-0.5);
        return { sampleRate: 48_000, numberOfChannels: 2, getChannelData: (c) => (c === 0 ? left : right) };
      }
      close() { return Promise.resolve(); }
    }
    const rec = recording('webm-bytes', 1000);
    const sent = [];
    let failOnce = true;
    const decodeAudio = (blob) => decodeBlobToWav(blob, DecodeAudioCtx);
    await expect(transcribeRecording(async (req) => { sent.push(req); if (failOnce) { failOnce = false; throw new Error('offline'); } return 'ok'; }, rec, { decodeAudio })).rejects.toMatchObject({ code: 'transcribe', retry: true });
    expect(await transcribeRecording(async (req) => { sent.push(req); return 'ok'; }, rec, { decodeAudio })).toBe('ok');
    expect(decodes).toBe(1);
    expect(sent[0].mimeType).toBe('audio/wav');
    expect(sent[0].audio.byteLength).toBe(44 + 16_000 * 2);
    expect(resampleMono16k([new Float32Array(8000).fill(0.25)], 8000)).toHaveLength(16_000);
    expect(audioBufferToWav({ sampleRate: 48_000, numberOfChannels: 0, getChannelData: () => new Float32Array(0) })).toHaveLength(0);
  });

  it('captures canonical audio/wav directly when AudioContext provides a script processor', async () => {
    const mic = fakeMic();
    let handler = null;
    class LivePcmAudioContext extends mic.FakeAudioContext {
      constructor() { super(); this.sampleRate = 48_000; this.destination = {}; }
      createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
      createScriptProcessor() {
        return {
          set onaudioprocess(fn) { handler = fn; },
          get onaudioprocess() { return handler; },
          connect() {},
          disconnect() {},
        };
      }
    }
    let t = 1000;
    const rec = createRecorder({ mediaDevices: mic.mediaDevices, MediaRecorderImpl: mic.FakeRecorder, AudioContextImpl: LivePcmAudioContext, now: () => t });
    await rec.start();
    handler({ inputBuffer: { getChannelData: () => new Float32Array(4800).fill(0.4) } });
    t = 2200;
    const out = await rec.stop();
    expect(out.mimeType).toBe('audio/wav');
    expect(out.blob.size).toBe(44 + 1600 * 2);
  });
});

describe('helpers', () => {
  it('finds the transcriber, or none (then the button is hidden)', () => {
    expect(transcriberFrom(undefined)).toBeNull();
    expect(transcriberFrom({ speech: {} })).toBeNull();
    const transcribe = vi.fn(async () => ({ text: 'x' }));
    const found = transcriberFrom({ speech: { transcribe } });
    found({ audio: new Uint8Array() });
    expect(transcribe).toHaveBeenCalled();
  });

  it('inserts at the cursor with spaces where words would run together', () => {
    expect(insertAtCursor('', 0, 0, 'hello')).toEqual({ value: 'hello', caret: 5 });
    expect(insertAtCursor('Fix the', 7, 7, 'login bug')).toEqual({ value: 'Fix the login bug', caret: 17 });
    expect(insertAtCursor('Fix  please', 4, 4, 'it')).toEqual({ value: 'Fix it please', caret: 6 });
    expect(insertAtCursor('Fix it.', 3, 3, 'all of')).toEqual({ value: 'Fix all of it.', caret: 10 });
    expect(insertAtCursor('Say old words', 4, 7, 'new')).toEqual({ value: 'Say new words', caret: 7 });
    expect(insertAtCursor('end', undefined, undefined, 'more')).toEqual({ value: 'end more', caret: 8 });
    expect(insertAtCursor('Done', 4, 4, 'ok')).toEqual({ value: 'Done ok', caret: 7 });
    expect(insertAtCursor('a.', 1, 1, 'b')).toEqual({ value: 'a b.', caret: 3 });
  });

  it('formats the timer and the level', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(7999)).toBe('0:07');
    expect(formatElapsed(125000)).toBe('2:05');
    expect(levelOf(new Float32Array(8))).toBe(0);
    expect(levelOf(new Float32Array(8).fill(1))).toBe(1);
    expect(levelOf([])).toBe(0);
  });

  it('picks the first audio format the recorder supports', () => {
    expect(pickMimeType((t) => t === 'audio/mp4')).toBe('audio/mp4');
    expect(pickMimeType(() => false)).toBe('');
    expect(pickMimeType(() => { throw new Error('old browser'); })).toBe('');
  });

  it('stops on release only after a long press (push to talk)', () => {
    expect(releaseStops(HOLD_MS - 1)).toBe(false);
    expect(releaseStops(HOLD_MS)).toBe(true);
  });

  it('maps an unknown microphone error to "could not be started"', () => {
    expect(micError(new Error('weird')).code).toBe('busy');
  });
});

describe('readiness and the system microphone setting', () => {
  const api = (speech) => ({ speech: { transcribe: async () => ({ text: '' }), ...speech } });

  it('shows the button only when Orqestra AI says voice input is on', async () => {
    const { speechReady } = await import('./voice-input.mjs');
    expect(await speechReady(undefined)).toBe(false);
    expect(await speechReady(api({ status: async () => ({ ready: true }) }))).toBe(true);
    expect(await speechReady(api({ status: async () => ({ ready: false }) }))).toBe(false);
    expect(await speechReady(api({ status: async () => { throw new Error('desktop only'); } }))).toBe(false);
    expect(await speechReady(api({}))).toBe(true);
  });

  it('says where to turn the microphone on when the system blocks it', async () => {
    const { systemAccessError } = await import('./voice-input.mjs');
    expect((await systemAccessError(api({ microphoneAccess: async () => 'denied' }), 'MacIntel')).message).toMatch(/System Settings/);
    expect((await systemAccessError(api({ microphoneAccess: async () => 'restricted' }), 'Win32')).message).toMatch(/Windows Settings/);
    expect((await systemAccessError(api({ microphoneAccess: async () => 'denied' }), 'Linux x86_64')).code).toBe('denied');
    expect(await systemAccessError(api({ microphoneAccess: async () => 'granted' }), 'Win32')).toBeNull();
    expect(await systemAccessError(api({ microphoneAccess: async () => { throw new Error('desktop only'); } }), 'Win32')).toBeNull();
    expect(await systemAccessError(api({}), 'Win32')).toBeNull();
  });

  it('does not open the microphone when the system blocks it', async () => {
    const mic = fakeMic();
    const blocked = Object.assign(new Error('off'), { code: 'denied_windows' });
    const rec = createRecorder({ mediaDevices: mic.mediaDevices, MediaRecorderImpl: mic.FakeRecorder, checkAccess: async () => blocked });
    await expect(rec.start()).rejects.toBe(blocked);
    expect(mic.mediaDevices.getUserMedia).not.toHaveBeenCalled();
  });
});
