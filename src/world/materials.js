import * as THREE from 'three';
import { makeCanvas, canvasTexture, mulberry32 } from '../utils.js';

const cache = new Map();
const palmWindClock = { value: 0 };

export function material(key, factory) {
  if (!cache.has(key)) cache.set(key, factory());
  return cache.get(key);
}

export function updatePalmWind(time) {
  palmWindClock.value = time;
}

function withPalmWind(material) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uPalmWindTime = palmWindClock;
    material.userData.palmWindUniform = shader.uniforms.uPalmWindTime;
    shader.vertexShader = `uniform float uPalmWindTime;\n${shader.vertexShader}`;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      float palmWindMask = smoothstep(2.2, 12.0, position.y);
      float palmGust = sin(uPalmWindTime * 1.12 + position.x * 0.105 + position.z * 0.071)
        + 0.34 * sin(uPalmWindTime * 2.03 + position.z * 0.18);
      transformed.x += palmGust * palmWindMask * 0.095;
      transformed.z += cos(uPalmWindTime * 0.93 + position.x * 0.083 - position.z * 0.052)
        * palmWindMask * 0.052;`,
    );
  };
  material.customProgramCacheKey = () => 'palm-wind-v1';
  return material;
}

let asphaltTexture;
let sidewalkTexture;
let sandTexture;
let carPaintNormalTexture;

function getAsphaltTexture() {
  if (asphaltTexture) return asphaltTexture;
  const { canvas, ctx } = makeCanvas(256, 256);
  ctx.fillStyle = '#50514f';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 6200; i += 1) {
    const value = 38 + Math.floor(Math.random() * 34);
    ctx.fillStyle = `rgba(${value},${value + 1},${value + 4},${0.08 + Math.random() * 0.16})`;
    const size = Math.random() > 0.9 ? 2 : 1;
    ctx.fillRect(Math.random() * 256, Math.random() * 256, size, size);
  }
  ctx.strokeStyle = 'rgba(17,16,14,0.24)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 8; i += 1) {
    ctx.beginPath();
    const x = Math.random() * 256;
    ctx.moveTo(x, -10);
    ctx.bezierCurveTo(x + 30, 70, x - 26, 150, x + 10, 270);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(190,180,164,0.035)';
  for (let i = 0; i < 18; i += 1) ctx.fillRect(Math.random() * 256, Math.random() * 256, 1, 8 + Math.random() * 30);
  asphaltTexture = canvasTexture(canvas, { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, anisotropy: 8 });
  asphaltTexture.repeat.set(38, 38);
  return asphaltTexture;
}

function getSandTexture() {
  if (sandTexture) return sandTexture;
  const { canvas, ctx } = makeCanvas(256, 256);
  ctx.fillStyle = '#d7bb8e';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 5200; i += 1) {
    const v = 165 + Math.floor(Math.random() * 70);
    ctx.fillStyle = `rgba(${v},${v - 12},${v - 38},${0.04 + Math.random() * 0.08})`;
    ctx.fillRect(Math.random() * 256, Math.random() * 256, 1, 1);
  }
  ctx.strokeStyle = 'rgba(112,89,60,0.1)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 22; i += 1) {
    const y = Math.random() * 256;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.bezierCurveTo(70, y + 8, 170, y - 8, 256, y + 3);
    ctx.stroke();
  }
  sandTexture = canvasTexture(canvas, { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, anisotropy: 8 });
  sandTexture.repeat.set(7, 90);
  return sandTexture;
}

function getSidewalkTexture() {
  if (sidewalkTexture) return sidewalkTexture;
  const { canvas, ctx } = makeCanvas(256, 256);
  ctx.fillStyle = '#c2b8a8';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 2800; i += 1) {
    const value = 150 + Math.floor(Math.random() * 70);
    ctx.fillStyle = `rgba(${value},${value - 4},${value - 8},${0.035 + Math.random() * 0.08})`;
    ctx.fillRect(Math.random() * 256, Math.random() * 256, 2, 2);
  }
  ctx.strokeStyle = 'rgba(72,65,61,0.3)';
  ctx.lineWidth = 2;
  for (let p = 0; p <= 256; p += 64) {
    ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, 256); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(256, p); ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(255,250,240,0.12)';
  ctx.lineWidth = 1;
  for (let p = 1; p <= 257; p += 64) {
    ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, 256); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(256, p); ctx.stroke();
  }
  sidewalkTexture = canvasTexture(canvas, { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, anisotropy: 8 });
  sidewalkTexture.repeat.set(9, 9);
  return sidewalkTexture;
}

function getCarPaintNormalTexture() {
  if (carPaintNormalTexture) return carPaintNormalTexture;
  const size = 192;
  const rng = mulberry32(0x8f31c2);
  const heights = new Float32Array(size * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const wave = Math.sin(x * 0.19 + y * 0.07) * 0.12
        + Math.sin(x * 0.051 - y * 0.23) * 0.08;
      heights[y * size + x] = rng() * 0.72 + wave;
    }
  }
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const left = heights[y * size + ((x - 1 + size) % size)];
      const right = heights[y * size + ((x + 1) % size)];
      const up = heights[((y - 1 + size) % size) * size + x];
      const down = heights[((y + 1) % size) * size + x];
      let nx = (left - right) * 1.7;
      let ny = (up - down) * 1.7;
      let nz = 1;
      const inv = 1 / Math.hypot(nx, ny, nz);
      nx *= inv;
      ny *= inv;
      nz *= inv;
      const offset = (y * size + x) * 4;
      data[offset] = Math.round((nx * 0.5 + 0.5) * 255);
      data[offset + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[offset + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      data[offset + 3] = 255;
    }
  }
  carPaintNormalTexture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  carPaintNormalTexture.wrapS = THREE.RepeatWrapping;
  carPaintNormalTexture.wrapT = THREE.RepeatWrapping;
  carPaintNormalTexture.repeat.set(7, 7);
  carPaintNormalTexture.magFilter = THREE.LinearFilter;
  carPaintNormalTexture.minFilter = THREE.LinearMipmapLinearFilter;
  carPaintNormalTexture.anisotropy = 4;
  carPaintNormalTexture.needsUpdate = true;
  return carPaintNormalTexture;
}

export const MAT = {
  asphalt: () => material('asphalt', () => new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: getAsphaltTexture(),
    roughness: 0.88,
    metalness: 0.05,
  })),
  asphaltDark: () => material('asphaltDark', () => new THREE.MeshStandardMaterial({
    color: 0x1d1e1b,
    roughness: 0.9,
  })),
  sidewalk: () => material('sidewalk', () => new THREE.MeshStandardMaterial({
    color: 0xc2b7a5,
    map: getSidewalkTexture(),
    roughness: 0.94,
  })),
  curb: () => material('curb', () => new THREE.MeshStandardMaterial({
    color: 0xd0c2ae,
    roughness: 0.9,
  })),
  roadPaint: () => material('roadPaint', () => new THREE.MeshStandardMaterial({
    color: 0xd7cbb5,
    roughness: 0.84,
    emissive: 0x201b12,
    emissiveIntensity: 0.01,
  })),
  chrome: () => material('chrome', () => new THREE.MeshStandardMaterial({
    color: 0xe9eef2,
    roughness: 0.14,
    metalness: 0.96,
  })),
  darkChrome: () => material('darkChrome', () => new THREE.MeshStandardMaterial({
    color: 0x34363c,
    roughness: 0.28,
    metalness: 0.8,
  })),
  tire: () => material('tire', () => new THREE.MeshStandardMaterial({
    color: 0x101013,
    roughness: 0.78,
    metalness: 0.08,
  })),
  glass: () => material('glass', () => new THREE.MeshPhysicalMaterial({
    color: 0x2b3f45,
    roughness: 0.06,
    metalness: 0.28,
    transparent: true,
    opacity: 0.66,
    clearcoat: 1,
    clearcoatRoughness: 0.06,
    depthWrite: false,
  })),
  headlight: () => material('headlight', () => new THREE.MeshStandardMaterial({
    color: 0xfff1cc,
    emissive: 0xffb85c,
    emissiveIntensity: 3.2,
    roughness: 0.18,
  })),
  tailLight: () => material('tailLight', () => new THREE.MeshStandardMaterial({
    color: 0xd83632,
    emissive: 0xb51d1b,
    emissiveIntensity: 2.4,
    roughness: 0.2,
  })),
  policeRed: () => material('policeRed', () => new THREE.MeshStandardMaterial({
    color: 0xff1f46,
    emissive: 0xff0033,
    emissiveIntensity: 4,
    roughness: 0.2,
  })),
  policeBlue: () => material('policeBlue', () => new THREE.MeshStandardMaterial({
    color: 0x2f7cff,
    emissive: 0x005cff,
    emissiveIntensity: 4,
    roughness: 0.2,
  })),
  white: () => material('whitePaint', () => new THREE.MeshStandardMaterial({
    color: 0xf1e8d6,
    roughness: 0.56,
  })),
  black: () => material('blackPaint', () => new THREE.MeshStandardMaterial({
    color: 0x191917,
    roughness: 0.55,
  })),
  pole: () => material('pole', () => new THREE.MeshStandardMaterial({
    color: 0x3f403c,
    roughness: 0.44,
    metalness: 0.72,
  })),
  trunk: () => material('trunk', () => new THREE.MeshStandardMaterial({
    color: 0x705943,
    roughness: 0.96,
  })),
  palm: () => material('palm', () => withPalmWind(new THREE.MeshStandardMaterial({
    color: 0x356b49,
    roughness: 0.86,
    side: THREE.DoubleSide,
  }))),
  palmLight: () => material('palmLight', () => withPalmWind(new THREE.MeshStandardMaterial({
    color: 0x4e8157,
    roughness: 0.83,
    side: THREE.DoubleSide,
  }))),
  sand: () => material('sand', () => new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: getSandTexture(),
    roughness: 1,
  })),
  windowGlass: () => material('windowGlass', () => new THREE.MeshPhysicalMaterial({
    color: 0x89a8a3,
    roughness: 0.16,
    metalness: 0.16,
    transparent: true,
    opacity: 0.38,
  })),
  // Historical property names are kept for save/material compatibility; the
  // actual palette is painted signage and practical light, not neon.
  neonPink: () => material('neonPink', () => new THREE.MeshStandardMaterial({
    color: 0xc66d5d,
    emissive: 0x7a3328,
    emissiveIntensity: 0.55,
    roughness: 0.56,
  })),
  neonCyan: () => material('neonCyan', () => new THREE.MeshStandardMaterial({
    color: 0x6f9b91,
    emissive: 0x254b42,
    emissiveIntensity: 0.45,
    roughness: 0.58,
  })),
  neonAmber: () => material('neonAmber', () => new THREE.MeshStandardMaterial({
    color: 0xf0bc75,
    emissive: 0xb66b27,
    emissiveIntensity: 1.4,
    roughness: 0.42,
  })),
};

export function carPaint(color) {
  return material(`carPaint:${color}`, () => new THREE.MeshPhysicalMaterial({
    color,
    roughness: 0.32,
    metalness: 0.42,
    clearcoat: 1,
    clearcoatRoughness: 0.13,
    clearcoatNormalMap: getCarPaintNormalTexture(),
    clearcoatNormalScale: new THREE.Vector2(0.035, 0.035),
    envMapIntensity: 0.92,
    ior: 1.5,
  }));
}


/**
 * Wetness is a shared material-state change rather than per-vehicle geometry.
 * All cars of a given paint colour already share one cached material, so this
 * updates the whole traffic stream without extra draw calls or CPU traversal.
 */
export function updateVehicleWetness(wetness) {
  const amount = THREE.MathUtils.clamp(wetness, 0, 1);
  for (const [key, material] of cache) {
    if (key.startsWith('carPaint:')) {
      material.roughness = 0.32 - amount * 0.12;
      material.clearcoatRoughness = 0.13 - amount * 0.06;
      material.envMapIntensity = 0.92 + amount * 0.4;
    } else if (key === 'glass') {
      material.roughness = 0.06 + amount * 0.035;
      material.envMapIntensity = 0.9 + amount * 0.5;
    }
  }
}
