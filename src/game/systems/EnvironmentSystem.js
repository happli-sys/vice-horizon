import * as THREE from 'three';
import { clamp, damp } from '../../utils.js';
import { updateVehicleWetness } from '../../world/materials.js';

const WEATHER_SEQUENCE = ['clear', 'cloudy', 'rain'];
const WEATHER_LABELS = { clear: '晴朗', cloudy: '多云', rain: '降雨' };
const TIME_PRESETS = [6.4, 12.5, 18.7, 23.2];
const DAY_LENGTH_SECONDS = 480;
const RAIN_DROPS = 520;

const KEYFRAMES = [
  { t: 0, top: 0x050a18, mid: 0x11162b, horizon: 0x1a2030, sun: 0x586a91, cloud: 0x171b2a, fog: 0x111827, hemiSky: 0x26365e, hemiGround: 0x111018, sunI: 0.42, hemiI: 0.42, exposure: 0.78 },
  { t: 5.2, top: 0x18234a, mid: 0x4b4169, horizon: 0xc16f69, sun: 0xffb18a, cloud: 0x7d5968, fog: 0x7b5960, hemiSky: 0x587096, hemiGround: 0x3a2d39, sunI: 1.25, hemiI: 0.86, exposure: 0.92 },
  { t: 7, top: 0x28578d, mid: 0x86a7c9, horizon: 0xffc28d, sun: 0xffe1b1, cloud: 0xf0c5b2, fog: 0xc7a796, hemiSky: 0x91b8dd, hemiGround: 0x594b43, sunI: 2.25, hemiI: 1.35, exposure: 1.03 },
  { t: 12.5, top: 0x1b5f9d, mid: 0x6fb5dd, horizon: 0xd8e3dd, sun: 0xfff5d8, cloud: 0xf5eee5, fog: 0xc4d2d1, hemiSky: 0xa8d4f4, hemiGround: 0x6c6558, sunI: 3.05, hemiI: 1.72, exposure: 1.08 },
  { t: 17.1, top: 0x33477d, mid: 0xb1727e, horizon: 0xffa66c, sun: 0xffcf8d, cloud: 0xe39e84, fog: 0xc47d72, hemiSky: 0x7f9dcc, hemiGround: 0x4d3b41, sunI: 2.72, hemiI: 1.48, exposure: 1.03 },
  { t: 18.7, top: 0x241e53, mid: 0x704a80, horizon: 0xe98479, sun: 0xffe4ad, cloud: 0xe8a08d, fog: 0xb98682, hemiSky: 0x9dbcea, hemiGround: 0x493942, sunI: 2.72, hemiI: 1.62, exposure: 1.05 },
  { t: 20.4, top: 0x161c42, mid: 0x45365f, horizon: 0xa85f68, sun: 0xff9a71, cloud: 0x80586a, fog: 0x5e4658, hemiSky: 0x58668e, hemiGround: 0x2b232f, sunI: 1.1, hemiI: 0.8, exposure: 0.92 },
  { t: 22.2, top: 0x070d21, mid: 0x171a34, horizon: 0x25283b, sun: 0x65789e, cloud: 0x1a1e31, fog: 0x161d2c, hemiSky: 0x28375e, hemiGround: 0x111018, sunI: 0.48, hemiI: 0.48, exposure: 0.8 },
  { t: 24, top: 0x050a18, mid: 0x11162b, horizon: 0x1a2030, sun: 0x586a91, cloud: 0x171b2a, fog: 0x111827, hemiSky: 0x26365e, hemiGround: 0x111018, sunI: 0.42, hemiI: 0.42, exposure: 0.78 },
];

const OVERCAST = {
  top: new THREE.Color(0x33404d),
  mid: new THREE.Color(0x65717a),
  horizon: new THREE.Color(0x9ba0a0),
  sun: new THREE.Color(0xd6dedd),
  cloud: new THREE.Color(0x8a9196),
  fog: new THREE.Color(0x879198),
  hemiSky: new THREE.Color(0x9eafba),
  hemiGround: new THREE.Color(0x4d504f),
};
const NIGHT = new THREE.Color(0x03060d);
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
    this.timeOfDay = 18.7;
    this.weather = 'clear';
    this.weatherTimer = 125;
    this.rainBlend = 0;
    this.cloudBlend = 0;
    this.cloudCover = 0.22;
    this.nightBlend = 0;
    this.targetExposure = 1.05;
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
      color: 0xb7d7e8,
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
    this.cloudCover = clamp(0.2 + this.cloudBlend * 0.64 + this.rainBlend * 0.16, 0, 1);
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
