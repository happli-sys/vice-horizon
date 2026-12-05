import * as THREE from 'three';
import { clamp, damp } from '../../utils.js';
import { updateVehicleWetness } from '../../world/materials.js';

const WEATHER_SEQUENCE = ['clear', 'cloudy', 'rain'];
const WEATHER_LABELS = { clear: '晴朗', cloudy: '多云', rain: '降雨' };
const TIME_PRESETS = [7.2, 12.5, 17.2, 21.5];
const DAY_LENGTH_SECONDS = 480;
const RAIN_DROPS = 520;

// SUNBURN COAST palette: sun-bleached masonry, sea glass, warm sodium
// practicals and deep coastal night. Keep saturation restrained so daylight
// remains the identity instead of relying on neon or purple night grading.
const KEYFRAMES = [
  { t: 0, top: 0x07101d, mid: 0x0f1a2b, horizon: 0x1d2633, sun: 0x8aa1b5, cloud: 0x182333, fog: 0x101925, hemiSky: 0x2d405b, hemiGround: 0x1a1717, sunI: 0.55, hemiI: 0.55, exposure: 0.80 },
  { t: 5.2, top: 0x24334c, mid: 0x6e7180, horizon: 0xe9b48e, sun: 0xffd6a1, cloud: 0xb69c94, fog: 0x9b8d85, hemiSky: 0x788fa6, hemiGround: 0x51443d, sunI: 1.20, hemiI: 0.85, exposure: 0.92 },
  { t: 7, top: 0x4279a2, mid: 0x8cb7c4, horizon: 0xf2d6b3, sun: 0xffe4b6, cloud: 0xf1e2ce, fog: 0xcfc1ad, hemiSky: 0xa8c9db, hemiGround: 0x7e6e5a, sunI: 2.50, hemiI: 1.55, exposure: 1.08 },
  { t: 12.5, top: 0x1c6da6, mid: 0x6cb8cf, horizon: 0xe7e5cf, sun: 0xfff2d0, cloud: 0xf7f2e7, fog: 0xd8d8c8, hemiSky: 0xb8d9eb, hemiGround: 0x8d8169, sunI: 3.25, hemiI: 1.90, exposure: 1.10 },
  { t: 17.1, top: 0x345d87, mid: 0xa8a1a0, horizon: 0xf4b77c, sun: 0xffc47c, cloud: 0xe6c6a9, fog: 0xd4b18f, hemiSky: 0x9bb4c8, hemiGround: 0x6b5947, sunI: 2.90, hemiI: 1.65, exposure: 1.08 },
  { t: 18.7, top: 0x2b4268, mid: 0x786b78, horizon: 0xe48c62, sun: 0xffb766, cloud: 0xc48a7b, fog: 0xa77d6b, hemiSky: 0x758ba4, hemiGround: 0x483d35, sunI: 2.20, hemiI: 1.35, exposure: 1.03 },
  { t: 20.4, top: 0x172a45, mid: 0x3c4559, horizon: 0xa6675b, sun: 0xff9a5e, cloud: 0x5f5261, fog: 0x695559, hemiSky: 0x43546f, hemiGround: 0x2c2729, sunI: 1.00, hemiI: 0.80, exposure: 0.90 },
  { t: 22.2, top: 0x081321, mid: 0x142033, horizon: 0x293341, sun: 0x93a8bf, cloud: 0x1b2838, fog: 0x1a2533, hemiSky: 0x30445f, hemiGround: 0x171719, sunI: 0.55, hemiI: 0.52, exposure: 0.80 },
  { t: 24, top: 0x07101d, mid: 0x0f1a2b, horizon: 0x1d2633, sun: 0x8aa1b5, cloud: 0x182333, fog: 0x101925, hemiSky: 0x2d405b, hemiGround: 0x1a1717, sunI: 0.55, hemiI: 0.55, exposure: 0.80 },
];

const OVERCAST = {
  top: new THREE.Color(0x54616a),
  mid: new THREE.Color(0x7b8588),
  horizon: new THREE.Color(0xb1b2aa),
  sun: new THREE.Color(0xd8d6c5),
  cloud: new THREE.Color(0x8e9698),
  fog: new THREE.Color(0x9da39f),
  hemiSky: new THREE.Color(0xa8b4b8),
  hemiGround: new THREE.Color(0x5c5a53),
};
const NIGHT = new THREE.Color(0x07101b);
const COLOR_SCRATCH = new THREE.Color();

function frameAt(time) {
  for (let i = 1; i < KEYFRAMES.length; i += 1) {
    const b = KEYFRAMES[i];
    if (time <= b.t) {
      const a = KEYFRAMES[i - 1];
      const span = Math.max(0.001, b.t - a.t);
      return { a, b, t: clamp((time - a.t) / span, 0, 1) };
    }
  }
  return { a: KEYFRAMES[KEYFRAMES.length - 1], b: KEYFRAMES[KEYFRAMES.length - 1], t: 0 };
}

function mixHex(a, b, t, target) {
  return target.setHex(a).lerp(COLOR_SCRATCH.setHex(b), t);
}

export class EnvironmentSystem {
  constructor(game) {
    this.game = game;
    this.timeOfDay = 14.6;
    this.weather = 'clear';
    this.weatherTimer = 125;
    this.rainBlend = 0;
    this.cloudBlend = 0;
    this.cloudCover = 0.32;
    this.nightBlend = 0;
    this.targetExposure = 1.02;
    this.uiAccumulator = 0;
    this.rain = null;
    this.rainDrops = [];
    this.rainPosition = null;
    this.autoWeather = true;
    this.colors = {
      skyTop: new THREE.Color(),
      skyMid: new THREE.Color(),
      horizon: new THREE.Color(),
      sun: new THREE.Color(),
      cloud: new THREE.Color(),
      fog: new THREE.Color(),
      hemiSky: new THREE.Color(),
      hemiGround: new THREE.Color(),
    };
    this.sunDirection = new THREE.Vector3();
  }

  initialize() {
    this.game.city?.setEnvironment?.(this.environmentState());
    this.createRain();
    this.updateHud(true);
    return this;
  }

  snapshot() {
    return {
      timeOfDay: this.timeOfDay,
      weather: this.weather,
      weatherTimer: this.weatherTimer,
    };
  }

  hydrate(snapshot = {}) {
    if (Number.isFinite(snapshot.timeOfDay)) this.timeOfDay = clamp(snapshot.timeOfDay, 0, 23.999);
    if (WEATHER_LABELS[snapshot.weather]) this.weather = snapshot.weather;
    if (Number.isFinite(snapshot.weatherTimer)) this.weatherTimer = Math.max(20, snapshot.weatherTimer);
    const targetRain = this.weather === 'rain' ? 1 : 0;
    const targetCloud = this.weather === 'clear' ? 0 : this.weather === 'rain' ? 1 : 0.78;
    this.rainBlend = targetRain;
    this.cloudBlend = targetCloud;
    updateVehicleWetness(this.rainBlend);
    this.game.city?.setEnvironment?.(this.environmentState());
    if (this.rain) this.updateRain(0);
    this.updateHud(true);
  }

  clockLabel() {
    const totalMinutes = Math.floor(this.timeOfDay * 60) % (24 * 60);
    return `${String(Math.floor(totalMinutes / 60)).padStart(2, '0')}:${String(totalMinutes % 60).padStart(2, '0')}`;
  }

  weatherLabel() {
    return WEATHER_LABELS[this.weather] ?? '晴朗';
  }

  cycleTimePreset() {
    let next = TIME_PRESETS.find((value) => value > this.timeOfDay + 0.15);
    if (next === undefined) next = TIME_PRESETS[0];
    this.timeOfDay = next;
    this.game.city?.setEnvironment?.(this.environmentState());
    this.updateHud(true);
    this.game.toast(`时间：<b>${this.clockLabel()}</b>`);
    this.game.scheduleSave('time-change', 200);
  }

  setTimeOfDay(value, { announce = false } = {}) {
    this.timeOfDay = clamp(Number(value) || 0, 0, 23.999);
    this.game.city?.setEnvironment?.(this.environmentState());
    this.updateHud(true);
    if (announce) this.game.toast(`时间：<b>${this.clockLabel()}</b>`);
  }

  setWeather(weather, { announce = true } = {}) {
    if (!WEATHER_LABELS[weather]) return;
    this.weather = weather;
    this.weatherTimer = 105 + Math.random() * 70;
    this.updateHud(true);
    if (announce) this.game.toast(`天气：<b>${this.weatherLabel()}</b>`);
    this.game.scheduleSave('weather-change', 200);
  }

  cycleWeather() {
    const index = WEATHER_SEQUENCE.indexOf(this.weather);
    this.setWeather(WEATHER_SEQUENCE[(index + 1) % WEATHER_SEQUENCE.length]);
  }

  createRain() {
    if (this.rain) return;
    const positions = new Float32Array(RAIN_DROPS * 6);
    for (let i = 0; i < RAIN_DROPS; i += 1) {
      this.rainDrops.push({
        x: (Math.random() - 0.5) * 72,
        y: Math.random() * 34,
        z: (Math.random() - 0.5) * 72,
        speed: 18 + Math.random() * 14,
        length: 0.55 + Math.random() * 0.8,
      });
      const offset = i * 6;
      positions[offset + 1] = this.rainDrops[i].y;
      positions[offset + 3] = -0.01;
      positions[offset + 4] = this.rainDrops[i].y - this.rainDrops[i].length;
      positions[offset + 5] = -0.01;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const material = new THREE.LineBasicMaterial({
      color: 0xb8c9cc,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.rain = new THREE.LineSegments(geometry, material);
    this.rain.frustumCulled = false;
    this.rain.renderOrder = 8;
    this.game.scene.add(this.rain);
  }

  updateRain(dt) {
    if (!this.rain) return;
    this.rain.visible = this.rainBlend > 0.015;
    this.rain.material.opacity = this.rainBlend * 0.36;
    if (!this.rain.visible) return;
    const camera = this.game.camera.position;
    this.rain.position.set(camera.x, 0, camera.z);
    const positions = this.rain.geometry.attributes.position.array;
    for (let i = 0; i < this.rainDrops.length; i += 1) {
      const drop = this.rainDrops[i];
      drop.y -= drop.speed * dt;
      if (drop.y < -2) {
        drop.y = 30 + Math.random() * 5;
        drop.x = (Math.random() - 0.5) * 72;
        drop.z = (Math.random() - 0.5) * 72;
      }
      const offset = i * 6;
      positions[offset] = drop.x;
      positions[offset + 1] = drop.y;
      positions[offset + 2] = drop.z;
      positions[offset + 3] = drop.x + 0.09;
      positions[offset + 4] = drop.y - drop.length;
      positions[offset + 5] = drop.z - 0.08;
    }
    this.rain.geometry.attributes.position.needsUpdate = true;
  }

  environmentState() {
    const frame = frameAt(this.timeOfDay);
    const weatherMix = this.cloudBlend * 0.82;
    const rainMix = this.rainBlend;
    mixHex(frame.a.top, frame.b.top, frame.t, this.colors.skyTop).lerp(OVERCAST.top, weatherMix * 0.76).lerp(NIGHT, rainMix * 0.16);
    mixHex(frame.a.mid, frame.b.mid, frame.t, this.colors.skyMid).lerp(OVERCAST.mid, weatherMix * 0.8).lerp(NIGHT, rainMix * 0.14);
    mixHex(frame.a.horizon, frame.b.horizon, frame.t, this.colors.horizon).lerp(OVERCAST.horizon, weatherMix * 0.78).lerp(NIGHT, rainMix * 0.12);
    mixHex(frame.a.sun, frame.b.sun, frame.t, this.colors.sun).lerp(OVERCAST.sun, weatherMix * 0.85);
    mixHex(frame.a.cloud, frame.b.cloud, frame.t, this.colors.cloud).lerp(OVERCAST.cloud, weatherMix * 0.86);
    mixHex(frame.a.fog, frame.b.fog, frame.t, this.colors.fog).lerp(OVERCAST.fog, weatherMix * 0.88).lerp(NIGHT, rainMix * 0.1);
    mixHex(frame.a.hemiSky, frame.b.hemiSky, frame.t, this.colors.hemiSky).lerp(OVERCAST.hemiSky, weatherMix * 0.8);
    mixHex(frame.a.hemiGround, frame.b.hemiGround, frame.t, this.colors.hemiGround).lerp(OVERCAST.hemiGround, weatherMix * 0.72);
    const sunI = THREE.MathUtils.lerp(frame.a.sunI, frame.b.sunI, frame.t) * (1 - weatherMix * 0.72);
    const hemiI = THREE.MathUtils.lerp(frame.a.hemiI, frame.b.hemiI, frame.t) * (1 - weatherMix * 0.28);
    const exposure = THREE.MathUtils.lerp(frame.a.exposure, frame.b.exposure, frame.t) * (1 - weatherMix * 0.09);
    this.targetExposure = exposure;
    const angle = ((this.timeOfDay - 6) / 24) * Math.PI * 2;
    this.sunDirection.set(Math.cos(angle), Math.sin(angle), -0.32).normalize();
    this.nightBlend = 1 - THREE.MathUtils.smoothstep(this.sunDirection.y, -0.055, 0.24);
    this.cloudCover = clamp(0.30 + this.cloudBlend * 0.56 + this.rainBlend * 0.14, 0, 1);
    return {
      skyTop: this.colors.skyTop,
      skyMid: this.colors.skyMid,
      horizon: this.colors.horizon,
      sun: this.colors.sun,
      cloud: this.colors.cloud,
      fog: this.colors.fog,
      hemiSky: this.colors.hemiSky,
      hemiGround: this.colors.hemiGround,
      sunDirection: this.sunDirection,
      sunIntensity: sunI,
      hemiIntensity: hemiI,
      exposure,
      fogDensity: 0.00208 + this.cloudBlend * 0.00038 + this.rainBlend * 0.00072,
      rainBlend: this.rainBlend,
      cloudBlend: this.cloudBlend,
      cloudCover: this.cloudCover,
      nightBlend: this.nightBlend,
    };
  }

  update(dt) {
    this.timeOfDay = (this.timeOfDay + (dt * 24) / DAY_LENGTH_SECONDS) % 24;
    this.weatherTimer -= dt;
    if (this.autoWeather && this.weatherTimer <= 0) {
      const index = WEATHER_SEQUENCE.indexOf(this.weather);
      this.setWeather(WEATHER_SEQUENCE[(index + 1) % WEATHER_SEQUENCE.length], { announce: false });
    }
    const targetRain = this.weather === 'rain' ? 1 : 0;
    const targetCloud = this.weather === 'clear' ? 0 : this.weather === 'rain' ? 1 : 0.78;
    this.rainBlend = damp(this.rainBlend, targetRain, 0.72, dt);
    this.cloudBlend = damp(this.cloudBlend, targetCloud, 0.55, dt);
    updateVehicleWetness(this.rainBlend);
    this.game.city?.setEnvironment?.(this.environmentState());
    this.updateRain(dt);
    this.uiAccumulator += dt;
    if (this.uiAccumulator > 0.5) {
      this.uiAccumulator = 0;
      this.updateHud();
    }
  }

  updateHud(force = false) {
    const clock = this.clockLabel();
    const weather = this.weatherLabel();
    const timeButton = this.game.ui['time-button'];
    const weatherButton = this.game.ui['weather-button'];
    if (timeButton) timeButton.textContent = `时间：${clock}`;
    if (weatherButton) weatherButton.textContent = `天气：${weather}`;
    if (!force && !this.game.ui['district-line']) return;
    const street = this.game.ui['map-street']?.textContent || 'Ocean Drive';
    if (this.game.ui['district-line']) {
      this.game.ui['district-line'].textContent = `VICE HORIZON · ${clock} · ${weather} · ${street}`;
    }
  }
}
