'use strict';
// ================================================================ speech
// SPEECH: the game-level "say a word out loud" service (v1.32.0). The first
// user is Puzzle Blocks' literacy modes, but nothing here knows about puzzles
// — any future reading room, NPC or tutorial can call it.
//
//   Speech.say('cat')    speak (cancels whatever was speaking); true if queued
//   Speech.cancel()      stop now
//   Speech.available     false on devices without speechSynthesis
//   Speech.speaking      true while a line is playing (music is ducked)
//
// Rules: WHOLE WORDS ONLY via browser TTS — synthesized voices can't be
// trusted to say an isolated phoneme like /æ/. Precise phoneme teaching will
// need curated clips later; that's what `sources` is for: an ordered list of
// players consulted before the synth voice, each
//   { has(key) -> bool, play(key, done), stop() }
// so a clip library can slot in without touching any caller.
//
// Respects AudioSys.muted (the M key), ducks the music while talking, fails
// silently (returns false) when there's no voice, and never needs a server.
// Headless-safe: every browser API is looked up lazily and guarded.
const Speech = {
  lang: 'en-US',
  rate: 0.85,       // a touch slower than adult speech, for early readers
  pitch: 1.05,
  sources: [],      // optional prerecorded players, consulted in order
  voice: null,
  speaking: false,
  lastText: '',
  _utt: null,       // hold a reference: Chrome GCs live utterances and drops onend
  _src: null,       // the source currently playing, if a clip
  _watch: 0,        // watchdog: some engines never fire onend
  _unlocked: false,
  _voicesHooked: false,

  get synth() {
    return (typeof window !== 'undefined' && window.speechSynthesis) || null;
  },
  get available() {
    return !!(this.synth && typeof SpeechSynthesisUtterance !== 'undefined') ||
      this.sources.length > 0;
  },

  // Pick the most natural en-US voice this device offers; null = let the
  // browser use its default. Scored, not hard-coded, so new OS voices win.
  pickVoice() {
    const s = this.synth;
    if (!s || !s.getVoices) return null;
    let voices = [];
    try { voices = s.getVoices() || []; } catch (e) { return null; }
    const want = this.lang.toLowerCase(), base = want.split('-')[0];
    let best = null, bestScore = -1;
    for (const v of voices) {
      const lang = String(v.lang || '').toLowerCase().replace('_', '-');
      if (lang.split('-')[0] !== base) continue;
      const name = String(v.name || '');
      let score = lang === want ? 10 : 4;
      if (/natural|neural|enhanced|premium/i.test(name)) score += 6;
      if (/samantha|google us english|aria|jenny|ava|allison|zira/i.test(name)) score += 4;
      if (/novelty|whisper|bells|bad news|boing|bubbles|cellos|zarvox|trinoids|albert|jester|organ|superstar|wobble/i.test(name)) score -= 20; // macOS joke voices
      if (v.localService) score += 1;
      if (score > bestScore) { best = v; bestScore = score; }
    }
    this.voice = best;
    return best;
  },

  // Called from the same first-gesture hook that unlocks WebAudio: iOS only
  // lets speech start from a user gesture until one utterance has played.
  unlock() {
    const s = this.synth;
    if (!s) return;
    if (!this._voicesHooked) {
      this._voicesHooked = true;
      try {
        if (s.addEventListener) s.addEventListener('voiceschanged', () => this.pickVoice());
        else s.onvoiceschanged = () => this.pickVoice();
      } catch (e) {}
      this.pickVoice();
    }
    if (this._unlocked || typeof SpeechSynthesisUtterance === 'undefined') return;
    this._unlocked = true;
    try { const u = new SpeechSynthesisUtterance(''); u.volume = 0; s.speak(u); } catch (e) {}
  },

  say(text, opts = {}) {
    text = String(text || '').trim();
    if (!text) return false;
    this.cancel();
    if (typeof AudioSys !== 'undefined' && AudioSys.muted) return false;
    this.lastText = text;
    const key = opts.key || text.toLowerCase();
    for (const src of this.sources) {
      try {
        if (src.has(key)) {
          this._src = src;
          this._begin(text);
          src.play(key, () => { if (this._src === src) this._end(); });
          return true;
        }
      } catch (e) {}
    }
    const s = this.synth;
    if (!s || typeof SpeechSynthesisUtterance === 'undefined') return false;
    try {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = this.lang;
      u.rate = opts.rate || this.rate;
      u.pitch = opts.pitch || this.pitch;
      if (!this.voice) this.pickVoice();
      if (this.voice) u.voice = this.voice;
      u.onend = u.onerror = () => { if (this._utt === u) this._end(); };
      this._utt = u;
      this._begin(text);
      s.speak(u);
      return true;
    } catch (e) {
      this._end();
      return false;
    }
  },

  cancel() {
    const wasSpeaking = this.speaking;
    this._utt = null;
    if (this._src) { try { this._src.stop(); } catch (e) {} this._src = null; }
    const s = this.synth;
    if (s && (wasSpeaking || s.speaking || s.pending)) { try { s.cancel(); } catch (e) {} }
    if (wasSpeaking) this._end();
  },

  _begin(text) {
    this.speaking = true;
    // generous: ~0.1 s per letter at our slow rate, plus start-up latency
    this._watch = 1.5 + text.length * 0.12;
    if (typeof AudioSys !== 'undefined' && AudioSys.duck) AudioSys.duck(true);
  },
  _end() {
    this.speaking = false;
    this._utt = null; this._src = null; this._watch = 0;
    if (typeof AudioSys !== 'undefined' && AudioSys.duck) AudioSys.duck(false);
  },

  // per-frame: the watchdog restores the music if an engine forgets onend
  update(dt) {
    if (!this.speaking) return;
    this._watch -= dt;
    if (this._watch <= 0) this._end();
  }
};
