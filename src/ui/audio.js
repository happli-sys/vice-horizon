export class AudioEngine {
  constructor() {
    this.context = null;
    this.master = null;
    this.engineGain = null;
    this.engineFilter = null;
    this.engineOsc = null;
    this.engineSub = null;
    this.sirenGain = null;
    this.sirenOsc = null;
    this.muted = false;
    this.started = false;
  }

  async start() {
    if (this.started) return;
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    this.context = new AudioContext();
    this.master = this.context.createGain();
    this.master.gain.value = 0.32;
    this.master.connect(this.context.destination);

    this.engineFilter = this.context.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 420;
    this.engineFilter.Q.value = 2.4;
    this.engineGain = this.context.createGain();
    this.engineGain.gain.value = 0;
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.master);

    this.engineOsc = this.context.createOscillator();
    this.engineOsc.type = 'sawtooth';
    this.engineOsc.frequency.value = 52;
    this.engineOsc.connect(this.engineFilter);

    this.engineSub = this.context.createOscillator();
    this.engineSub.type = 'triangle';
    this.engineSub.frequency.value = 26;
    this.engineSub.connect(this.engineFilter);

    this.sirenGain = this.context.createGain();
    this.sirenGain.gain.value = 0;
    this.sirenGain.connect(this.master);
    this.sirenOsc = this.context.createOscillator();
    this.sirenOsc.type = 'sine';
    this.sirenOsc.frequency.value = 730;
    this.sirenOsc.connect(this.sirenGain);

    this.engineOsc.start();
    this.engineSub.start();
    this.sirenOsc.start();
    this.started = true;
    if (this.context.state === 'suspended') await this.context.resume();
  }

  setMuted(muted) {
    this.muted = muted;
    if (this.master) this.master.gain.setTargetAtTime(muted ? 0 : 0.32, this.context.currentTime, 0.04);
  }

  updateVehicle(speed, throttle, active) {
    if (!this.started) return;
    const now = this.context.currentTime;
    const abs = Math.abs(speed);
    const targetGain = active ? 0.045 + Math.min(abs / 38, 1) * 0.055 : 0;
    this.engineGain.gain.setTargetAtTime(targetGain, now, 0.09);
    const base = 45 + Math.min(abs, 42) * 3.1 + Math.max(0, throttle) * 10;
    this.engineOsc.frequency.setTargetAtTime(base, now, 0.08);
    this.engineSub.frequency.setTargetAtTime(base * 0.5, now, 0.08);
    this.engineFilter.frequency.setTargetAtTime(280 + Math.min(abs, 42) * 25, now, 0.1);
  }

  setHeat(level) {
    if (!this.started) return;
    const now = this.context.currentTime;
    this.sirenGain.gain.setTargetAtTime(level > 0 ? 0.011 : 0, now, 0.25);
    if (level > 0) this.sirenOsc.frequency.setTargetAtTime(620 + (level % 2) * 160, now, 0.18);
  }

  tone(frequency = 440, duration = 0.09, type = 'sine', gain = 0.05) {
    if (!this.started || this.muted) return;
    const osc = this.context.createOscillator();
    const env = this.context.createGain();
    osc.type = type;
    osc.frequency.value = frequency;
    env.gain.setValueAtTime(gain, this.context.currentTime);
    env.gain.exponentialRampToValueAtTime(0.0001, this.context.currentTime + duration);
    osc.connect(env);
    env.connect(this.master);
    osc.start();
    osc.stop(this.context.currentTime + duration + 0.02);
  }

  carjack() {
    this.tone(120, 0.12, 'square', 0.04);
    setTimeout(() => this.tone(210, 0.1, 'square', 0.03), 70);
  }

  footstep(intensity = 0.5) {
    if (!this.started || this.muted) return;
    const duration = 0.055;
    const buffer = this.context.createBuffer(1, Math.floor(this.context.sampleRate * duration), this.context.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) {
      const envelope = Math.pow(1 - i / data.length, 3.2);
      data[i] = (Math.random() * 2 - 1) * envelope;
    }
    const source = this.context.createBufferSource();
    const filter = this.context.createBiquadFilter();
    const gain = this.context.createGain();
    filter.type = 'lowpass';
    filter.frequency.value = 440 + intensity * 240;
    filter.Q.value = 0.7;
    gain.gain.value = 0.012 + intensity * 0.018;
    source.buffer = buffer;
    source.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    source.start();
    this.tone(72 + intensity * 18, 0.045, 'sine', 0.008 + intensity * 0.01);
  }

  gunshot() {
    if (!this.started || this.muted) return;
    const duration = 0.085;
    const buffer = this.context.createBuffer(1, Math.floor(this.context.sampleRate * duration), this.context.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) {
      const envelope = Math.pow(1 - i / data.length, 2.7);
      data[i] = (Math.random() * 2 - 1) * envelope;
    }
    const source = this.context.createBufferSource();
    const filter = this.context.createBiquadFilter();
    const gain = this.context.createGain();
    filter.type = 'bandpass';
    filter.frequency.value = 760;
    filter.Q.value = 0.72;
    gain.gain.value = 0.16;
    source.buffer = buffer;
    source.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    source.start();
    this.tone(92, 0.09, 'square', 0.035);
  }

  punch(hit = true) {
    if (!this.started || this.muted) return;
    this.tone(hit ? 84 : 58, hit ? 0.08 : 0.045, 'triangle', hit ? 0.055 : 0.014);
    if (hit) {
      const duration = 0.075;
      const buffer = this.context.createBuffer(1, Math.floor(this.context.sampleRate * duration), this.context.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i += 1) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / data.length, 3.5);
      }
      const source = this.context.createBufferSource();
      const filter = this.context.createBiquadFilter();
      const gain = this.context.createGain();
      filter.type = 'lowpass';
      filter.frequency.value = 530;
      gain.gain.value = 0.075;
      source.buffer = buffer;
      source.connect(filter);
      filter.connect(gain);
      gain.connect(this.master);
      source.start();
    }
  }

  explosion() {
    if (!this.started || this.muted) return;
    const duration = 0.8;
    const buffer = this.context.createBuffer(1, Math.floor(this.context.sampleRate * duration), this.context.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) {
      const t = i / data.length;
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, 2.2);
    }
    const source = this.context.createBufferSource();
    const filter = this.context.createBiquadFilter();
    const gain = this.context.createGain();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(950, this.context.currentTime);
    filter.frequency.exponentialRampToValueAtTime(72, this.context.currentTime + duration);
    gain.gain.setValueAtTime(0.26, this.context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, this.context.currentTime + duration);
    source.buffer = buffer;
    source.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    source.start();
    this.tone(43, 0.6, 'sine', 0.14);
    this.tone(72, 0.28, 'sawtooth', 0.035);
  }

  enter() {
    this.tone(320, 0.08, 'triangle', 0.035);
  }

  exit() {
    this.tone(220, 0.08, 'triangle', 0.03);
  }
}

const RADIO_STATIONS = [
  {
    name: 'WAVE 98.7',
    track: 'LAST LIGHT · COAST ROAD',
    bpm: 92,
    root: 45,
    chords: [[0, 3, 7, 10], [-2, 2, 5, 9], [-5, 0, 3, 7], [-3, 2, 5, 7]],
    bass: [0, 0, 7, 5, 0, 3, 7, 10],
    lead: [12, 15, 19, 17, 15, 12, 10, 7],
    padType: 'triangle',
    bassType: 'sine',
  },
  {
    name: 'SUNSET 104.3',
    track: 'OCEAN DRIVE · SALT MOTEL',
    bpm: 108,
    root: 43,
    chords: [[0, 4, 7, 11], [2, 5, 9, 12], [-3, 0, 4, 7], [2, 5, 7, 11]],
    bass: [0, 7, 4, 7, 0, 4, 7, 12],
    lead: [12, 16, 19, 23, 19, 16, 14, 11],
    padType: 'sawtooth',
    bassType: 'triangle',
  },
  {
    name: 'LATIN 91.1',
    track: 'LITTLE HAVANA · MIDNIGHT SALSA',
    bpm: 118,
    root: 41,
    chords: [[0, 4, 7, 9], [5, 9, 12, 14], [0, 4, 7, 9], [-2, 2, 5, 7]],
    bass: [0, 0, 5, 7, 0, 0, 3, 5],
    lead: [12, 14, 16, 19, 16, 14, 12, 9],
    padType: 'triangle',
    bassType: 'sawtooth',
  },
];

function midiToFrequency(note) {
  return 440 * 2 ** ((note - 69) / 12);
}

function radioOscillator(context, destination, type, frequency, when, duration, gainValue) {
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(frequency, when);
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, gainValue), when + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + duration);
  oscillator.connect(gain);
  gain.connect(destination);
  oscillator.start(when);
  oscillator.stop(when + duration + 0.03);
}

function radioNoise(context, destination, when, duration, gainValue, highpass = 4800) {
  const length = Math.max(32, Math.floor(context.sampleRate * duration));
  const buffer = context.createBuffer(1, length, context.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i += 1) {
    data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 3);
  }
  const source = context.createBufferSource();
  const filter = context.createBiquadFilter();
  const gain = context.createGain();
  filter.type = 'highpass';
  filter.frequency.value = highpass;
  gain.gain.value = gainValue;
  source.buffer = buffer;
  source.connect(filter);
  filter.connect(gain);
  gain.connect(destination);
  source.start(when);
}

Object.assign(AudioEngine.prototype, {
  ensureRadioBus() {
    if (this.radioGain || !this.context) return;
    this.radioGain = this.context.createGain();
    this.radioGain.gain.value = 0;
    this.radioGain.connect(this.master);
    this.radioStep = 0;
    this.radioNextTime = this.context.currentTime + 0.06;
  },

  getRadioStation() {
    return RADIO_STATIONS[this.radioStationIndex ?? 0];
  },

  startRadio() {
    if (!this.started) return;
    this.ensureRadioBus();
    this.radioEnabled = true;
    this.radioGain.gain.setTargetAtTime(0.07, this.context.currentTime, 0.25);
    if (this.radioTimer) return;
    this.radioNextTime = Math.max(this.radioNextTime ?? 0, this.context.currentTime + 0.06);
    this.radioTimer = setInterval(() => this.scheduleRadio(), 120);
    this.scheduleRadio();
  },

  stopRadio() {
    this.radioEnabled = false;
    if (this.radioGain) this.radioGain.gain.setTargetAtTime(0, this.context.currentTime, 0.12);
    if (this.radioTimer) {
      clearInterval(this.radioTimer);
      this.radioTimer = null;
    }
  },

  nextRadio() {
    this.radioStationIndex = ((this.radioStationIndex ?? 0) + 1) % RADIO_STATIONS.length;
    this.radioStep = 0;
    this.radioNextTime = this.context ? this.context.currentTime + 0.08 : 0;
    return this.getRadioStation();
  },

  scheduleRadio() {
    if (!this.radioEnabled || !this.context) return;
    const station = RADIO_STATIONS[this.radioStationIndex ?? 0];
    const eighth = 30 / station.bpm;
    const horizon = this.context.currentTime + 0.32;
    let guard = 0;
    while (this.radioNextTime < horizon && guard < 8) {
      guard += 1;
      const step = this.radioStep % 8;
      const when = this.radioNextTime;
      const bassNote = station.root + station.bass[step];
      const leadNote = station.root + station.lead[step];
      radioOscillator(this.context, this.radioGain, station.bassType, midiToFrequency(bassNote), when, eighth * 0.8, 0.032);
      if (step % 2 === 0) radioNoise(this.context, this.radioGain, when, 0.045, 0.025);
      if (step === 0 || step === 4) {
        radioNoise(this.context, this.radioGain, when, 0.11, 0.07, 90);
        radioOscillator(this.context, this.radioGain, 'sine', midiToFrequency(station.root - 12), when, 0.22, 0.055);
      }
      if (step === 2 || step === 6) {
        radioOscillator(this.context, this.radioGain, 'triangle', midiToFrequency(leadNote), when, eighth * 0.55, 0.014);
      }
      if (step === 0) {
        const chord = station.chords[Math.floor(this.radioStep / 8) % station.chords.length];
        for (const interval of chord) {
          radioOscillator(this.context, this.radioGain, station.padType, midiToFrequency(station.root + interval), when, eighth * 7.2, 0.0075);
        }
      }
      this.radioStep += 1;
      this.radioNextTime += eighth;
    }
  },
});
