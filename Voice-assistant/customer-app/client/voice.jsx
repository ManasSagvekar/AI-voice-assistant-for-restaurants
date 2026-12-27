// The voice assistant: microphone, speech detection, transcription, spoken replies and the conversation log.
import { MAX_TURN_MS, LONG_TURN_MS, RATE_LIMIT, sanitizeTranscript } from '../../shared/engine.js';
import { LANGS, ui } from '../../shared/i18n.js';
import { useState, useEffect, useRef, Icon, Waveform, VOICE_LABEL, api, useContext, RestaurantContext, serviceChanged } from '../../client/ui.jsx';
import { samplePhrases, usePrefs } from './prefs.jsx';

// Assistant voice: Chrome's "Google UK English Female" at a natural conversational pace. Without it,
// another British female voice; failing that, the restaurant's Piper voice, then the browser default.
// Hindi and Marathi use the browser's hi-IN / mr-IN voice. With the restaurant's "offline only"
// setting, online (Google) voices are skipped so no reply text leaves the building.
export const VOICE_NAME = 'Google UK English Female';
export const VOICE_RATE = { normal: 1.12, slow: 0.9 };
export const hasTts = () => typeof speechSynthesis !== 'undefined';
export function preferredVoice(lang = 'en', offlineOnly = false) {
  if (!hasTts()) return null;
  const all = speechSynthesis.getVoices().filter((v) => !offlineOnly || v.localService);
  if (lang !== 'en') {
    const locale = LANGS.find((item) => item.id === lang)?.speech;
    const languageCode = locale && locale.split('-')[0];
    return languageCode ? all.find((v) => v.lang.toLowerCase().startsWith(languageCode.toLowerCase() + '-')) || null : null;
  }
  const gb = all.filter((v) => /^en[-_]GB$/i.test(v.lang));
  return gb.find((v) => v.name === VOICE_NAME)
    || gb.find((v) => /female|libby|sonia|hazel|susan|serena|kate|martha|maisie|mia/i.test(v.name))
    || gb.find((v) => !/\bmale\b|george|ryan|thomas|oliver|daniel|arthur|alfie/i.test(v.name))
    || null;
}
// Chrome fills the voice list asynchronously.
export const voicesLoaded = new Promise((resolve) => {
  if (!hasTts() || speechSynthesis.getVoices().length) return resolve();
  speechSynthesis.addEventListener('voiceschanged', resolve, { once: true });
  setTimeout(resolve, 1500);
});

// VAD callbacks while no turn is listening.
export const VAD_IDLE = { start() {}, misfire() {}, end() {} };

// Downsample captured Float32 audio to 16 kHz mono 16-bit PCM, the format the Whisper service reads.
export function toPcm16(parts, rate) {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const all = new Float32Array(len);
  let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
  const ratio = rate / 16000;
  const out = new Int16Array(Math.floor(len / ratio));
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * ratio), b = Math.min(len, Math.floor((i + 1) * ratio));
    let s = 0; for (let j = a; j < b; j++) s += all[j];
    const v = Math.max(-1, Math.min(1, s / Math.max(1, b - a)));
    out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  return out;
}

// Ask for the microphone while a tap still counts as a user gesture, so the browser shows its
// permission prompt instead of quietly blocking a later, timer-driven start. Resolves to true,
// or to the DOMException name when access is refused.
export let micGranted = false;
export const MIC_BLOCKED = 'Microphone access is blocked. Click the lock icon in the address bar, allow the microphone, then tap the mic again.';
export const NO_MIC = 'No microphone was found on this device.';
export function primeMic() {
  if (micGranted || !(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) return Promise.resolve(true);
  return navigator.mediaDevices.getUserMedia({ audio: true }).then(
    (s) => { s.getTracks().forEach((t) => t.stop()); micGranted = true; return true; },
    (e) => e.name || 'NotAllowedError',
  );
}

// What the restaurant's voice service offers right now, and the staff's tablet settings.
export function useVoiceInfo() {
  const [info, setInfo] = useState({ engine: 'browser', tts: 'browser', languages: ['en'], vad: 'normal', offlineOnly: false });
  useEffect(() => {
    const check = () => fetch('/api/voice', { cache: 'no-store' }).then((r) => r.json())
      .then((d) => setInfo((prev) => (JSON.stringify(prev) === JSON.stringify(d) ? prev : d))).catch(() => {});
    check();
    const id = setInterval(check, 30000);
    return () => clearInterval(id);
  }, []);
  return info;
}

// Every spoken reply is also shown large on screen, for guests who can't hear it in a busy room.
export function Caption({ text }) {
  return (
    <div className="fixed z-[45] left-1/2 -translate-x-1/2 w-[min(760px,calc(100%-32px))] pointer-events-none"
      style={{ bottom: 'calc(env(safe-area-inset-bottom, 0px) + 84px)' }} aria-live="polite">
      <p className="toast-in rounded-2xl bg-ink/90 text-cream text-lg sm:text-xl leading-snug px-5 py-3 shadow-2xl text-center text-balance">{text}</p>
    </div>
  );
}

// ---------------- Voice assistant ----------------
export const VoiceAssistant = React.forwardRef(function VoiceAssistant({ table, menu, usage, voice, onResult, onCaption, setVoiceState, bump, toast, autoListen }, ref) {
  const { restaurant } = useContext(RestaurantContext);
  const { prefs } = usePrefs();
  const t = ui(prefs.lang);
  const [vstate, setV] = useState('idle');
  const [interim, setInterim] = useState('');
  const turnMs = prefs.patient ? LONG_TURN_MS : MAX_TURN_MS;
  const [turnLeft, setTurnLeft] = useState(turnMs);
  const [log, setLog] = useState(() => [{ id: 0, role: 'assistant', text: t.greeting(restaurant) }]);
  const [typed, setTyped] = useState('');
  const [sound, setSound] = useState(true);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [micNote, setMicNote] = useState('');
  const [, setTick] = useState(0);
  const stRef = useRef('idle'); const interimRef = useRef(''); const turnRef = useRef(0);
  const recRef = useRef(null); const timersRef = useRef([]);
  const vadRef = useRef(null); const vadKey = useRef(''); const vadEvents = useRef(VAD_IDLE);
  const emptyRef = useRef(0); const logEnd = useRef(null); const holdRef = useRef(false); const pressRef = useRef(null);
  const ctx = useRef({}); ctx.current = { sound, onResult, onCaption, prefs, t, voice, turnMs };
  // 'whisper' when the restaurant's Whisper service is up, otherwise the browser's recognizer.
  const [engine, setEngine] = useState(voice.engine); const engineRef = useRef(voice.engine);
  useEffect(() => { engineRef.current = voice.engine; setEngine(voice.engine); }, [voice.engine]);
  // voice.tts: 'voicebox' or 'piper' when this restaurant's computer makes the voice, otherwise 'browser'.
  const audioRef = useRef(null); const speechSeq = useRef(0); const captionTimer = useRef(null);
  const voiceReady = useRef(voicesLoaded);
  const [phase, setPhase] = useState('');

  const setState = (s) => { stRef.current = s; setV(s); setVoiceState(s); };
  const later = (fn, ms) => { const id = setTimeout(fn, ms); timersRef.current.push(id); return id; };
  const clearTimers = () => { timersRef.current.forEach(clearTimeout); timersRef.current = []; };
  const addLog = (m) => setLog((l) => [...l, { id: Math.random(), ...m }].slice(-30));
  useEffect(() => { logEnd.current && logEnd.current.scrollIntoView({ block: 'nearest' }); }, [log, interim]);
  useEffect(() => () => {
    clearTimers(); stopRec(); stopSpeech(); clearTimeout(captionTimer.current);
    if (vadRef.current) vadRef.current.then((v) => v && v.destroy());
  }, []);

  // cooldown ticker
  useEffect(() => {
    if (!cooldownUntil) return;
    const id = setInterval(() => {
      setTick((n) => n + 1);
      if (Date.now() >= cooldownUntil) { setCooldownUntil(0); if (stRef.current === 'cooldown') setState('idle'); }
    }, 500);
    return () => clearInterval(id);
  }, [cooldownUntil]);

  function stopRec() { try { recRef.current && recRef.current.abort(); } catch (e) {} recRef.current = null; }

  // Stops whatever is being said, by either voice, and keeps any Amy audio still loading quiet.
  function stopSpeech() {
    speechSeq.current++;
    try { speechSynthesis.cancel(); } catch (e) {}
    if (audioRef.current) { audioRef.current.pause(); audioRef.current = null; }
  }

  function browserSpeak(text, finish) {
    try {
      const { prefs: p, voice: v } = ctx.current;
      const chosen = preferredVoice(p.lang, v.offlineOnly);
      if (!chosen && (p.lang !== 'en' || v.offlineOnly)) return; // no suitable voice: the caption carries it
      // Chrome's Google voices can stop partway through a long utterance, so queue one sentence at a time.
      const parts = text.split(/(?<=[.!?।])\s+/).filter((s) => s.trim());
      parts.forEach((part, i) => {
        const u = new SpeechSynthesisUtterance(part);
        if (chosen) { u.voice = chosen; u.lang = chosen.lang; }
        u.rate = p.slow ? VOICE_RATE.slow : VOICE_RATE.normal; u.pitch = 1;
        if (i === parts.length - 1) u.onend = finish;
        u.onerror = finish;
        speechSynthesis.speak(u);
      });
    } catch (e) { /* no TTS available; say() has a timing fallback */ }
  }

  // The restaurant computer's voice (Voicebox, or Piper's "Amy"). Any failure falls back to the
  // browser's voice so the guest still hears the reply.
  async function localSpeak(text, finish, seq) {
    try {
      const res = await fetch(`/api/tables/${table}/speak`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, rate: ctx.current.prefs.slow ? 'slow' : 'normal', lang: ctx.current.prefs.lang }) });
      if (!res.ok) throw new Error('speak ' + res.status);
      const url = URL.createObjectURL(await res.blob());
      if (seq !== speechSeq.current) { URL.revokeObjectURL(url); return; }
      const a = new Audio(url);
      // Voicebox replies are paced here (pitch kept): the restaurant's speed, slower when the guest asks.
      if (ctx.current.voice.tts === 'voicebox') { a.preservesPitch = true; a.playbackRate = (ctx.current.voice.rate || 1) * (ctx.current.prefs.slow ? 0.85 : 1); }
      audioRef.current = a;
      a.onended = a.onerror = () => { URL.revokeObjectURL(url); if (audioRef.current === a) audioRef.current = null; finish(); };
      await a.play();
    } catch (e) {
      if (seq === speechSeq.current) browserSpeak(text, finish);
    }
  }

  // Resolves when the line has been spoken (or the timing fallback fires). Every line is also captioned.
  function say(text, force) {
    const { prefs: p, voice: v } = ctx.current;
    // In English, the Voicebox voice always wins. Piper's Amy comes after the British browser voice.
    const local = p.lang === 'en' && (v.tts === 'voicebox' || (v.tts === 'piper' && !preferredVoice('en', v.offlineOnly)));
    const rate = p.slow ? VOICE_RATE.slow : VOICE_RATE.normal;
    // Fallback in case no end event arrives: generous, so listening never starts over the reply.
    // Voicebox takes longer to make a reply than Piper, so it gets more room.
    const est = local ? Math.max(1400, text.length * (p.slow ? 95 : 75)) + (v.tts === 'voicebox' ? 8000 : 3000) : Math.max(1400, (text.length * 70) / rate) + 2000;
    const turn = turnRef.current;
    if (!force) setState('speaking');
    clearTimeout(captionTimer.current);
    ctx.current.onCaption(text);
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return; done = true;
        captionTimer.current = setTimeout(() => ctx.current.onCaption(null), 3500);
        if (!force && turnRef.current === turn && stRef.current === 'speaking') setState('idle');
        resolve();
      };
      stopSpeech();
      if (ctx.current.sound) (local ? localSpeak(text, finish, speechSeq.current) : browserSpeak(text, finish));
      later(finish, ctx.current.sound ? est : Math.min(7000, Math.max(1400, text.length * 52)));
    });
  }

  // Greet the guest (once we know which voice is available), then start listening when it's done.
  useEffect(() => {
    const turn = turnRef.current;
    Promise.resolve(voiceReady.current).then(() => say(t.greeting(restaurant), true))
      .then(() => { if (autoListen && turnRef.current === turn && stRef.current === 'idle') listen(); });
  }, []);
  // Switching language mid-session greets the guest again in the new language.
  const firstLang = useRef(prefs.lang);
  useEffect(() => {
    if (prefs.lang === firstLang.current) return;
    firstLang.current = prefs.lang;
    stopRec(); clearTimers(); turnRef.current++;
    if (stRef.current === 'listening') setState('idle');
    addLog({ role: 'assistant', text: t.greeting(restaurant) });
    say(t.greeting(restaurant), true);
  }, [prefs.lang]);

  function startCooldown(retryAfter) {
    setCooldownUntil(Date.now() + retryAfter * 1000);
    setState('cooldown');
  }
  function voiceBusy(secs) {
    addLog({ role: 'system', tone: 'warn', text: ctx.current.t.voiceBusy(secs) });
    startCooldown(secs);
  }

  // The browser only captures and trims speech. Guardrails, rate limiting, parsing,
  // schema validation and pricing all run on the server.
  async function submit(rawText, source) {
    bump();
    clearTimers(); stopRec();
    const turn = ++turnRef.current;
    setInterim(''); interimRef.current = '';
    const { text, truncated } = sanitizeTranscript(rawText);
    if (!text) { setState('idle'); return; }
    addLog({ role: 'user', text, source, truncated });
    setState('thinking');
    try {
      const res = await api(`/api/tables/${table}/assistant`, 'POST', { text, source, lang: ctx.current.prefs.lang });
      if (turnRef.current !== turn) return;
      addLog({ role: 'assistant', text: res.text, tone: res.tone, guard: res.guard, inspected: res.inspected });
      ctx.current.onResult(res);
      say(res.text);
    } catch (e) {
      if (turnRef.current !== turn) return;
      if (e.status === 429 && e.body.error === 'voice_busy') voiceBusy(e.body.retryAfter);
      else if (e.status === 429) {
        const secs = e.body.retryAfter;
        addLog({ role: 'system', tone: 'warn', text: `Rate limit reached: ${RATE_LIMIT} voice commands per minute per table. Try again in ${secs}s.` });
        toast(`Too many requests. Please wait ${secs} seconds.`, 'warn');
        startCooldown(secs);
      } else {
        addLog({ role: 'system', tone: 'warn', text: "I couldn't reach the restaurant just now. Please try again, or tap Call Server." });
        setState('idle');
      }
    }
  }

  function beginTurn() {
    clearTimers(); stopRec(); stopSpeech();
    turnRef.current++;
    interimRef.current = ''; setInterim('');
    setState('listening'); bump();
    const start = Date.now();
    const turn = turnRef.current;
    const limit = ctx.current.turnMs;
    setTurnLeft(limit);
    const iv = setInterval(() => {
      if (turnRef.current !== turn || stRef.current !== 'listening') { clearInterval(iv); return; }
      const left = limit - (Date.now() - start);
      setTurnLeft(Math.max(0, left));
      if (left <= 0) {
        clearInterval(iv);
        if (recRef.current && recRef.current.finish) recRef.current.finish();
        else if (interimRef.current.trim()) { addLog({ role: 'system', text: 'Turn time limit reached. Processing what was heard.' }); submit(interimRef.current, 'voice'); }
        else heardNothing();
      }
    }, 100);
    timersRef.current.push(iv);
    return turn;
  }

  function micUnavailable(reason) {
    setMicNote(reason);
    toast(reason, 'warn');
    clearTimers(); stopRec(); setState('idle');
  }
  // A refused microphone: `name` is the DOMException name from getUserMedia.
  const micRefused = (name) => micUnavailable(name === 'NotFoundError' ? NO_MIC : MIC_BLOCKED);

  // The recognizer heard sound but returned no words, or stopped without hearing anything.
  function heardNothing() {
    clearTimers(); stopRec(); setState('idle');
    emptyRef.current += 1;
    addLog({ role: 'assistant', text: emptyRef.current >= 2
      ? "I still couldn't make that out. Try speaking a little closer to the microphone, or hold the mic button while you speak."
      : "I didn't catch that. Tap the mic and try again, or type below." });
  }

  // Silero VAD (the neural voice-activity detector from Alice's voice pipeline) decides when the guest
  // starts and stops talking. It is loaded on first use and rebuilt only when the room setting or the
  // guest's "take your time" choice changes; if it can't load, listenLoudness() below takes over.
  function loadVad() {
    const { voice: v, prefs: p } = ctx.current;
    const key = `${v.vad}|${p.patient}`;
    if (vadRef.current && vadKey.current !== key) {
      const old = vadRef.current; vadRef.current = null;
      old.then((x) => x && x.destroy());
    }
    if (!vadRef.current) {
      vadKey.current = key;
      const noisy = v.vad === 'noisy';
      vadRef.current = (window.vad ? window.vad.MicVAD.new({
        model: 'v5', baseAssetPath: '/assets/vendor/vad/', onnxWASMBasePath: '/assets/vendor/ort/',
        ortConfig: (ort) => { ort.env.logLevel = 'error'; ort.env.wasm.numThreads = 1; },
        startOnLoad: false, submitUserSpeechOnPause: true,
        // Stricter than the library defaults so restaurant chatter doesn't open a turn; stricter still
        // in a noisy room. A guest who takes their time gets longer pauses before the turn ends.
        positiveSpeechThreshold: noisy ? 0.65 : 0.5, negativeSpeechThreshold: noisy ? 0.5 : 0.35,
        redemptionMs: p.patient ? 1800 : 1000, preSpeechPadMs: 500, minSpeechMs: noisy ? 450 : 300,
        onSpeechStart: () => vadEvents.current.start(),
        onVADMisfire: () => vadEvents.current.misfire(),
        onSpeechEnd: (audio) => vadEvents.current.end(audio),
      }) : Promise.reject(new Error('VAD script not loaded'))).catch((e) => { console.warn('[vad] falling back to loudness detection:', e); return null; });
    }
    return vadRef.current;
  }

  // Whisper path: Silero VAD captures one utterance (16 kHz), which goes to the restaurant's own
  // Whisper service. The turn cap or a second mic tap submits whatever speech was heard so far.
  async function listenWhisper() {
    const mic = await primeMic();
    if (mic !== true) return micRefused(mic);
    const vad = await loadVad();
    if (!vad) return listenLoudness();
    const turn = beginTurn();
    let submitted = false;
    vadEvents.current = {
      start: () => { interimRef.current = ''; setInterim('…'); },
      misfire: () => { setInterim(''); },
      end: (audio) => {
        if (turnRef.current !== turn || submitted) return;
        submitted = true;
        if (recRef.current === handle) recRef.current = null;
        clearTimers(); setInterim(''); vad.pause();
        transcribe(turn, toPcm16([audio], 16000));
      },
    };
    const handle = {
      abort: () => { vadEvents.current = VAD_IDLE; vad.pause(); },
      finish: async () => {
        await vad.pause(); // with submitUserSpeechOnPause, speech in progress arrives via end() above
        if (!submitted && turnRef.current === turn) { vadEvents.current = VAD_IDLE; heardNothing(); }
      },
    };
    recRef.current = handle;
    try { await vad.start(); } catch (e) { recRef.current = null; vadEvents.current = VAD_IDLE; return listenLoudness(); }
    setMicNote('');
  }

  // Records raw audio for Whisper. Used when the VAD can't load (stops after ~1 s of quiet following
  // speech), and for hold-to-talk (records until the button is released).
  async function listenLoudness(hold = false) {
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }); }
    catch (e) { return micRefused(e.name); }
    micGranted = true;
    const turn = beginTurn();
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    const src = ac.createMediaStreamSource(stream);
    const proc = ac.createScriptProcessor(4096, 1, 1);
    const parts = []; let heard = false; let quiet = 0; let closed = false;
    const finish = (send) => {
      if (closed) return;
      closed = true;
      proc.disconnect(); src.disconnect(); stream.getTracks().forEach((t) => t.stop()); ac.close();
      if (recRef.current === handle) recRef.current = null;
      if (!send || turnRef.current !== turn) return;
      clearTimers();
      if (heard) transcribe(turn, toPcm16(parts, ac.sampleRate)); else heardNothing();
    };
    proc.onaudioprocess = (e) => {
      const d = e.inputBuffer.getChannelData(0);
      parts.push(new Float32Array(d));
      let sum = 0; for (let i = 0; i < d.length; i++) sum += d[i] * d[i];
      if (Math.sqrt(sum / d.length) > 0.015) { heard = true; quiet = 0; if (hold) setInterim('…'); }
      else if (!hold && heard && (quiet += d.length / ac.sampleRate) > (ctx.current.prefs.patient ? 1.8 : 1.1)) finish(true);
    };
    src.connect(proc); proc.connect(ac.destination);
    const handle = { abort: () => finish(false), finish: () => finish(true) };
    recRef.current = handle;
    setMicNote('');
    if (hold && !holdRef.current) finish(true); // released while the microphone was starting
  }

  async function transcribe(turn, pcm) {
    setState('thinking'); setPhase('Transcribing with Whisper');
    try {
      const res = await fetch(`/api/tables/${table}/transcribe?lang=${ctx.current.prefs.lang}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' }, body: pcm });
      const data = await res.json().catch(() => ({}));
      if (turnRef.current !== turn) return;
      setPhase('');
      if (res.status === 403 && data.error === 'service_suspended') { setState('idle'); serviceChanged(); return; }
      if (res.status === 409 && data.error === 'language_unavailable') { micUnavailable(ctx.current.t.languageNeedsWhisper); return; }
      if (res.status === 429 && data.error === 'voice_busy') { voiceBusy(data.retryAfter); return; }
      if (res.status === 429) {
        addLog({ role: 'system', tone: 'warn', text: `Voice limit reached for this table. Try again in ${data.retryAfter}s, or type below.` });
        startCooldown(data.retryAfter);
        return;
      }
      if (!res.ok) throw new Error(data.error);
      if (data.text && data.text.trim()) { emptyRef.current = 0; submit(data.text, 'voice'); } else heardNothing();
    } catch (e) {
      if (turnRef.current !== turn) return;
      setPhase(''); setState('idle');
      engineRef.current = 'browser'; setEngine('browser');
      addLog({ role: 'system', tone: 'warn', text: "Whisper isn't responding, so I've switched to the browser's speech recognition. Tap the mic and say that again." });
    }
  }

  // Which way this tablet can listen right now, or why it can't.
  function micBlocker() {
    const { prefs: p, voice: v, t: tt } = ctx.current;
    if (!window.isSecureContext) return 'Voice needs the secure address of this restaurant. Ask a member of staff, or tap to order.';
    const whisper = engineRef.current === 'whisper' && navigator.mediaDevices && window.AudioContext;
    if (p.lang !== 'en' && !(whisper && (v.languages || []).includes(p.lang))) return tt.languageNeedsWhisper;
    if (!whisper && v.offlineOnly) return tt.offlineNoMic; // the browser recognizer sends audio to Google
    return '';
  }

  async function listen() {
    if (stRef.current === 'cooldown') return;
    if (stRef.current === 'listening') {
      if (recRef.current && recRef.current.finish) { clearTimers(); recRef.current.finish(); return; }
      interimRef.current.trim() ? submit(interimRef.current, 'voice') : (clearTimers(), stopRec(), setState('idle'));
      return;
    }
    const blocked = micBlocker();
    if (blocked) { micUnavailable(blocked); return; }
    if (engineRef.current === 'whisper' && navigator.mediaDevices && window.AudioContext) return listenWhisper();
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { micUnavailable('Voice input is not supported in this browser. Try Chrome or Edge, or type / tap a phrase instead.'); return; }
    const mic = await primeMic();
    if (mic !== true) return micRefused(mic);
    const turn = beginTurn();
    try {
      const rec = new SR();
      rec.lang = /^en\b/i.test(navigator.language) ? navigator.language : 'en-US';
      rec.interimResults = true; rec.continuous = holdRef.current;
      rec.onresult = (e) => {
        if (turnRef.current !== turn) return;
        let s = ''; let final = false;
        for (let i = 0; i < e.results.length; i++) { s += e.results[i][0].transcript; if (e.results[i].isFinal) final = true; }
        interimRef.current = s; setInterim(s);
        if (!final || holdRef.current) return;
        if (s.trim()) { emptyRef.current = 0; submit(s, 'voice'); } else heardNothing();
      };
      rec.onerror = (e) => {
        if (turnRef.current !== turn) return;
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { micGranted = false; micUnavailable(MIC_BLOCKED); }
        else if (e.error === 'audio-capture') micUnavailable(NO_MIC);
        else if (e.error === 'network') micUnavailable('The browser’s speech service could not be reached. Check your internet connection and try again.');
        else if (e.error === 'no-speech') heardNothing();
        else if (e.error !== 'aborted') { clearTimers(); stopRec(); setState('idle'); }
      };
      // The browser can stop listening on its own (silence, end of a phrase); never leave the UI stuck on "listening".
      rec.onend = () => {
        if (turnRef.current !== turn || stRef.current !== 'listening') return;
        if (interimRef.current.trim()) submit(interimRef.current, 'voice'); else heardNothing();
      };
      recRef.current = rec; rec.start();
      setMicNote('');
    } catch (e) { micUnavailable('Could not start the microphone. Please type instead.'); }
  }

  // Hold-to-talk for a loud room: record while the button is held, send on release.
  function holdStart() {
    holdRef.current = true;
    if (stRef.current === 'listening') { clearTimers(); stopRec(); setState('idle'); }
    const blocked = micBlocker();
    if (blocked) { micUnavailable(blocked); return; }
    if (engineRef.current === 'whisper' && navigator.mediaDevices && window.AudioContext) return listenLoudness(true);
    return listen(); // the browser recognizer runs continuously while held; release stops it
  }
  function holdEnd() {
    holdRef.current = false;
    const rec = recRef.current;
    if (!rec || stRef.current !== 'listening') return;
    if (rec.finish) { clearTimers(); rec.finish(); } else { try { rec.stop(); } catch (e) {} }
  }
  const onMicDown = (e) => {
    if (e.button > 0) return;
    pressRef.current = { held: false, timer: setTimeout(() => { if (pressRef.current) { pressRef.current.held = true; holdStart(); } }, 350) };
  };
  const onMicUp = () => {
    const p = pressRef.current; pressRef.current = null;
    if (!p) return;
    clearTimeout(p.timer);
    if (p.held) holdEnd(); else listen();
  };
  const onMicCancel = () => {
    const p = pressRef.current; pressRef.current = null;
    if (!p) return;
    clearTimeout(p.timer);
    if (p.held) holdEnd();
  };

  // Simulated speech: "transcribes" a phrase character by character inside the turn window.
  function simulate(phrase) {
    if (stRef.current === 'cooldown') { toast('Voice is cooling down. Please wait a moment.', 'warn'); return; }
    stopRec();
    const turn = beginTurn();
    let i = 0;
    const step = () => {
      if (turnRef.current !== turn || stRef.current !== 'listening') return;
      i += 1 + Math.floor(Math.random() * 2);
      interimRef.current = phrase.slice(0, i); setInterim(interimRef.current);
      if (i < phrase.length) later(step, 38);
      else later(() => turnRef.current === turn && submit(phrase, 'voice'), 450);
    };
    later(step, 350);
  }

  React.useImperativeHandle(ref, () => ({
    listen, simulate, say: (text, force) => say(text, force), state: () => stRef.current,
    reset: () => { clearTimers(); stopRec(); stopSpeech(); turnRef.current++; setInterim(''); setState('idle'); clearTimeout(captionTimer.current); ctx.current.onCaption(null); },
  }));

  const cooling = vstate === 'cooldown' && cooldownUntil;
  const coolSecs = cooling ? Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000)) : 0;
  const used = usage && usage.resetsAt && usage.resetsAt > Date.now() ? usage.used : 0;
  const busy = vstate === 'thinking' || vstate === 'speaking';
  const noisy = voice.vad === 'noisy';
  // What the guest is told about where their voice goes.
  const heardBy = engine === 'whisper' ? t.privacyLocal : voice.offlineOnly ? t.offlineNoMic : t.privacyBrowser;
  const ttsVoice = preferredVoice(prefs.lang, voice.offlineOnly);
  const spokenBy = (voice.tts === 'voicebox' && prefs.lang === 'en') || !ttsVoice || ttsVoice.localService ? t.voiceLocal : t.voiceGoogle;

  return (
    <div className="glass rounded-3xl shadow-[0_18px_50px_-30px_rgba(60,40,10,0.45)] overflow-hidden">
      <div className="px-5 pt-5 pb-4 glass-dark text-cream relative">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-[10.5px] tracking-[0.3em] uppercase text-gold">{restaurant} · {t.assistant}</p>
            <p className="font-serif text-xl mt-0.5">{{ idle: t.howHelp, listening: t.listening, thinking: t.oneMoment, speaking: t.hereIs, cooldown: t.pause }[vstate]}</p>
          </div>
          <button onClick={() => { setSound((s) => !s); stopSpeech(); }} className="w-9 h-9 rounded-full border border-white/20 flex items-center justify-center text-cream/80 hover:text-cream" aria-label={sound ? 'Mute assistant voice' : 'Unmute assistant voice'} title={sound ? 'Voice replies on' : 'Voice replies off'}>
            <Icon name={sound ? 'volume' : 'mute'} className="w-4 h-4" />
          </button>
        </div>
        <div className="mt-4 flex items-center gap-4">
          <button onPointerDown={onMicDown} onPointerUp={onMicUp} onPointerLeave={onMicCancel} onPointerCancel={onMicCancel}
            onClick={(e) => { if (e.detail === 0) listen(); }} onContextMenu={(e) => e.preventDefault()}
            disabled={cooling || busy} aria-label={vstate === 'listening' ? 'Stop listening' : 'Start speaking. Hold while you speak in a noisy room.'}
            className={'mic-btn relative shrink-0 w-16 h-16 rounded-full flex items-center justify-center transition touch-none select-none disabled:opacity-50 ' + (vstate === 'listening' ? 'bg-danger mic-live' : 'bg-gold hover:bg-gold-dark')}>
            <Icon name={vstate === 'listening' && !holdRef.current ? 'pause' : 'mic'} className="w-7 h-7 text-white" />
          </button>
          <div className="flex-1 min-w-0">
            <Waveform state={vstate} />
            <div className="mt-1.5 text-xs text-cream/70 flex items-center gap-2 tabular-nums">
              {vstate === 'listening' ? (
                <>
                  <span className="flex-1 h-1 rounded-full bg-white/15 overflow-hidden"><span className="block h-full bg-gold" style={{ width: `${(turnLeft / turnMs) * 100}%` }} /></span>
                  <span>{(turnLeft / 1000).toFixed(1)}s</span>
                </>
              ) : cooling ? <span className="text-amber-light">Cooldown {coolSecs}s · limit {RATE_LIMIT}/min</span>
                : <span>{VOICE_LABEL[vstate]} · {used}/{RATE_LIMIT} commands this minute · {turnMs / 1000}s turns{engine === 'whisper' ? ' · Whisper' : ''}</span>}
            </div>
          </div>
        </div>
        <p className={'mt-3 text-[12px] ' + (noisy ? 'text-gold-light font-medium' : 'text-cream/60')}>{noisy ? t.noisyHint : t.holdToTalk}</p>
        {micNote && <p className="mt-2 text-[12px] text-gold-light">{micNote}</p>}
      </div>

      <div className="max-h-[300px] lg:max-h-[min(34vh,320px)] overflow-y-auto px-4 py-3 flex flex-col gap-2.5 bg-white/25" aria-live="polite">
        {log.map((m) => <LogItem key={m.id} m={m} />)}
        {interim && <div className="self-end max-w-[85%] rounded-2xl rounded-br-md px-3.5 py-2 text-sm bg-gold-wash text-ink/70 italic border border-dashed border-gold/50">{interim}…</div>}
        {vstate === 'thinking' && <div className="self-start text-xs text-muted flex items-center gap-2"><Waveform state="thinking" size="sm" /> {phase || 'Parsing request and validating tool calls'}</div>}
        <div ref={logEnd} />
      </div>

      <form className="flex items-center gap-2 px-3 py-3 border-t border-line" onSubmit={(e) => { e.preventDefault(); if (typed.trim() && !cooling && !busy) { submit(typed, 'typed'); setTyped(''); } }}>
        <label htmlFor={`assistant-input-${table}`} className="sr-only">Type a request</label>
        <input id={`assistant-input-${table}`} value={typed} onChange={(e) => setTyped(e.target.value)} maxLength={240} disabled={cooling}
          placeholder={cooling ? `Please wait ${coolSecs}s…` : t.typeHere} className="flex-1 min-w-0 bg-white/70 rounded-full px-4 py-2.5 text-sm placeholder:text-muted/80 focus:ring-2 focus:ring-gold/50" />
        <button type="submit" disabled={!typed.trim() || cooling || busy} className="w-10 h-10 rounded-full bg-ink text-cream flex items-center justify-center disabled:opacity-40" aria-label="Send"><Icon name="send" className="w-4 h-4" /></button>
      </form>

      <div className="px-4 pb-3">
        <p className="label mb-2">{t.trySaying}</p>
        <div className="flex flex-wrap gap-1.5">
          {prefs.lang === 'en'
            ? samplePhrases(menu, 'en').map((p) => <button key={p} onClick={() => simulate(p)} disabled={cooling || busy} className="phrase">{p}</button>)
            : samplePhrases(menu, prefs.lang).map((p) => <span key={p} className="phrase cursor-default">{p}</span>)}
        </div>
      </div>
      <p className="px-4 pb-4 text-[11.5px] text-muted flex gap-1.5"><Icon name="info" className="w-3.5 h-3.5 shrink-0 mt-0.5" /><span>{heardBy}{voice.ai && !voice.offlineOnly ? ` ${t.wordsAi}` : ''} {spokenBy}</span></p>
    </div>
  );
});

export function LogItem({ m }) {
  if (m.role === 'system') return <div className={'text-[12px] px-3 py-2 rounded-xl border ' + (m.tone === 'warn' ? 'bg-amber-wash border-amber-line text-amber-dark' : 'bg-white border-line text-muted')}>{m.text}</div>;
  if (m.role === 'user') return (
    <div className="self-end max-w-[85%] flex flex-col items-end">
      <div className="rounded-2xl rounded-br-md px-3.5 py-2 text-sm bg-ink text-cream">{m.text}</div>
      <span className="text-[10.5px] text-muted mt-0.5">{m.source === 'voice' ? 'Heard' : 'Typed'}{m.truncated ? ' · trimmed to the turn limit' : ''}</span>
    </div>
  );
  return (
    <div className="self-start max-w-[92%]">
      <div className={'rounded-2xl rounded-bl-md px-3.5 py-2 text-sm border ' + (m.tone === 'guard' ? 'bg-danger-wash border-danger-line text-danger-deep' : 'bg-white border-line text-ink')}>
        {m.tone === 'guard' && <span className="flex items-center gap-1 text-[10.5px] uppercase tracking-wider text-danger-dark mb-1"><Icon name="shield" className="w-3.5 h-3.5" /> Guardrail · {m.guard}</span>}
        {m.text}
      </div>
      {m.inspected && m.inspected.length > 0 && (
        <details className="mt-1 text-[11px] text-muted">
          <summary className="cursor-pointer select-none hover:text-ink">Tool calls ({m.inspected.length}) · {m.inspected.every((x) => x.ok && !x.stripped.length) ? 'schema valid' : 'sanitized by schema'}</summary>
          <div className="relative mt-1 overflow-x-auto">
            {m.inspected.map((x, i) => (
              <pre key={i} className="font-mono text-[10.5px] bg-ink text-cream/90 rounded-lg p-2.5 mb-1 whitespace-pre">
                {JSON.stringify({ tool: x.tool, args: x.args }, null, 1)}
                {x.stripped.map((s) => `\n✖ stripped ${s.key}${s.money ? ' (price fields are computed server-side)' : ' (not allowed for this item)'}`).join('')}
                {x.errors.map((e) => `\n✖ ${e}`).join('')}
                {x.ok && !x.stripped.length ? '\n✔ passed schema validation' : ''}
              </pre>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
