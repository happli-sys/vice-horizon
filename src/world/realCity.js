import * as THREE from 'three';
import { mergeStaticGroup, mulberry32, canvasTexture, makeCanvas, roundedBox, clamp } from '../utils.js';
import { MAT, material as cachedMaterial, updatePalmWind } from './materials.js';
import { createHeroHotelDetails, createStreetDressing, createModularIntersections, createRooftopSkylinePass } from './heroAssets.js';

const DATA_URL = `${import.meta.env.BASE_URL}data/south-beach-osm.json`;
const CITY_DATA_CACHE_KEY = 'vice-horizon-city-data-v1';
const OCEAN_EDGE = 1010;
const LAND_MIN_X = -965;
const LAND_MAX_Z = 1080;
const LAND_MIN_Z = -1410;
const SUN_DIRECTION = new THREE.Vector3(-0.46, 0.16, -0.87).normalize();

function makeSky(scene) {
  const geo = new THREE.SphereGeometry(1480, 64, 36);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      time: { value: 0 },
      topColor: { value: new THREE.Color(0x4279a2) },
      midColor: { value: new THREE.Color(0x8cb7c4) },
      horizonColor: { value: new THREE.Color(0xf2d6b3) },
      sunColor: { value: new THREE.Color(0xffe4b6) },
      cloudColor: { value: new THREE.Color(0xf1e2ce) },
      sunDirection: { value: SUN_DIRECTION.clone() },
      cloudCover: { value: 0.32 },
      rainAmount: { value: 0 },
      nightAmount: { value: 0 },
    },
    vertexShader: `
      varying vec3 vWorld;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vWorld = world.xyz - cameraPosition;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float time;
      uniform vec3 topColor;
      uniform vec3 midColor;
      uniform vec3 horizonColor;
      uniform vec3 sunColor;
      uniform vec3 cloudColor;
      uniform vec3 sunDirection;
      uniform float cloudCover;
      uniform float rainAmount;
      uniform float nightAmount;
      varying vec3 vWorld;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }
      float hash31(vec3 p) {
        p = fract(p * vec3(123.34, 456.21, 71.17));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y * p.z);
      }
      float noise21(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
                   mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      float fbm(vec2 p) {
        float value = 0.0;
        float amplitude = 0.54;
        mat2 rot = mat2(0.82, -0.57, 0.57, 0.82);
        for (int i = 0; i < 4; i++) {
          value += noise21(p) * amplitude;
          p = rot * p * 2.03 + vec2(13.7, 7.1);
          amplitude *= 0.5;
        }
        return value;
      }

      void main() {
        vec3 dir = normalize(vWorld);
        float h = clamp(dir.y * 0.72 + 0.28, 0.0, 1.0);
        vec3 color = mix(horizonColor, midColor, smoothstep(0.18, 0.52, h));
        color = mix(color, topColor, smoothstep(0.52, 1.0, h));

        // The low sun remains the dominant horizon source. At night the same
        // direction becomes a cool moon glow instead of a second baked sprite.
        float sunDot = max(dot(dir, sunDirection), 0.0);
        float sunDisk = pow(sunDot, 1500.0) * (1.0 - nightAmount * 0.92);
        float sunHalo = pow(sunDot, 10.0) * (1.0 - nightAmount * 0.55);
        color += sunColor * sunDisk * 4.2 + vec3(1.0, 0.31, 0.12) * sunHalo * 0.22;
        vec3 moonDirection = normalize(vec3(-sunDirection.x, 0.24 + abs(sunDirection.y) * 0.7, -sunDirection.z));
        float moonDot = max(dot(dir, moonDirection), 0.0);
        color += vec3(0.72, 0.82, 1.0) * pow(moonDot, 900.0) * nightAmount * 1.5;
        color += vec3(0.18, 0.27, 0.52) * pow(moonDot, 12.0) * nightAmount * 0.12;

        // Sparse, restrained stars keep the open sky from reading as a flat
        // gradient while remaining almost free on mobile GPUs.
        float starField = hash31(floor(dir * 430.0));
        float stars = step(0.9972, starField) * smoothstep(0.02, 0.3, dir.y) * nightAmount;
        stars *= 0.55 + 0.45 * sin(time * 1.4 + starField * 50.0);
        color += vec3(0.78, 0.88, 1.0) * stars * 1.35;

        // Two cloud layers: a broad warm bank and a darker storm shelf. The
        // transition is driven by EnvironmentSystem rather than a hard weather
        // branch, so rain arrives and clears without a palette pop.
        float cloudMask = smoothstep(0.012, 0.16, dir.y);
        vec2 cloudUV = dir.xz / max(0.18, dir.y + 0.24);
        float low = fbm(cloudUV * 0.66 + vec2(time * 0.0035, time * 0.0012));
        float detail = fbm(cloudUV * 1.72 - vec2(time * 0.008, -time * 0.002));
        float threshold = mix(0.7, 0.36, cloudCover);
        float cloud = smoothstep(threshold, threshold + 0.19, low * 0.7 + detail * 0.4) * cloudMask;
        vec3 highCloud = mix(vec3(0.30, 0.27, 0.24), vec3(1.10, 0.72, 0.46), smoothstep(0.12, 0.7, h));
        highCloud = mix(highCloud, cloudColor * 0.72, 0.34 + rainAmount * 0.25);
        color = mix(color, highCloud, cloud * (0.8 + cloudCover * 0.12));

        float stormShelf = smoothstep(0.38, 0.68, fbm(cloudUV * 0.34 + vec2(time * 0.001, 8.3)));
        stormShelf *= smoothstep(0.015, 0.19, dir.y) * rainAmount * cloudCover;
        color = mix(color, vec3(0.06, 0.07, 0.08), stormShelf * 0.62);

        float streak = smoothstep(0.54, 0.78, noise21(vec2(cloudUV.x * 1.2 + time * 0.006, cloudUV.y * 7.5)));
        color += cloudColor * streak * smoothstep(0.02, 0.12, dir.y) * (1.0 - smoothstep(0.28, 0.62, h)) * (0.12 + rainAmount * 0.13);

        // A thin horizon veil sells the scale of the city and ocean without
        // requiring a second full-screen fog pass.
        color += horizonColor * exp(-abs(dir.y) * 16.0) * (0.055 + rainAmount * 0.025);
        color += (hash21(gl_FragCoord.xy + time) - 0.5) / 255.0;
        gl_FragColor = vec4(color, 1.0);
      }
    `,
  });
  const sky = new THREE.Mesh(geo, mat);
  sky.name = 'SunburnCoastSky';
  sky.frustumCulled = false;
  sky.renderOrder = -1000;
  scene.add(sky);
  return sky;
}
function makeOcean(scene) {
  const geo = new THREE.PlaneGeometry(1500, 3900, 42, 84);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      time: { value: 0 },
      deep: { value: new THREE.Color(0x0b3348) },
      shallow: { value: new THREE.Color(0x4f9998) },
      skyTint: { value: new THREE.Color(0xc8b39e) },
      glint: { value: new THREE.Color(0xffe1b3) },
      sunDirection: { value: SUN_DIRECTION.clone() },
      cloudCover: { value: 0.32 },
      rainAmount: { value: 0 },
      nightAmount: { value: 0 },
    },
    vertexShader: `
      uniform float time;
      uniform float rainAmount;
      varying vec3 vWorld;
      void main() {
        vec3 p = position;
        float chop = 1.0 + rainAmount * 1.65;
        float w = sin(p.x * 0.032 + time * 0.75) * 0.11
                + sin(p.z * 0.025 - time * 1.05) * 0.075
                + sin((p.x + p.z) * 0.078 + time * 1.8) * 0.022;
        p.y += w * chop;
        p.x += sin(p.z * 0.047 + time * 0.63) * rainAmount * 0.045;
        vec4 world = modelMatrix * vec4(p, 1.0);
        vWorld = world.xyz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: `
      uniform float time;
      uniform vec3 deep;
      uniform vec3 shallow;
      uniform vec3 skyTint;
      uniform vec3 glint;
      uniform vec3 sunDirection;
      uniform float cloudCover;
      uniform float rainAmount;
      uniform float nightAmount;
      varying vec3 vWorld;

      void main() {
        vec3 dx = dFdx(vWorld);
        vec3 dy = dFdy(vWorld);
        vec3 normal = normalize(cross(dx, dy));
        normal *= sign(normal.y + 0.0001);

        vec3 viewDir = normalize(cameraPosition - vWorld);
        float fresnel = pow(1.0 - clamp(dot(normal, viewDir), 0.0, 1.0), 3.2);
        float bands = sin(vWorld.z * 0.22 + vWorld.x * 0.018 + time * 2.25) * 0.5 + 0.5;
        float crossBands = sin(vWorld.z * 0.07 - vWorld.x * 0.11 - time * 1.1) * 0.5 + 0.5;
        float coastline = clamp((vWorld.x - 1010.0) / 220.0, 0.0, 1.0);
        vec3 color = mix(shallow, deep, smoothstep(0.0, 0.82, coastline));
        color *= mix(1.0, 0.7, cloudCover * 0.42 + rainAmount * 0.12);
        color = mix(color, skyTint, fresnel * (0.6 + cloudCover * 0.12));
        float specular = pow(max(dot(reflect(-viewDir, normal), sunDirection), 0.0), 260.0);
        color += glint * specular * (2.8 - nightAmount * 2.05) * (1.0 - cloudCover * 0.42);
        float crossSparkle = pow(bands * crossBands, 13.0);
        color += glint * crossSparkle * (0.24 + rainAmount * 0.08);
        float whitecaps = smoothstep(0.54, 0.82, bands * crossBands + rainAmount * 0.16) * rainAmount;
        color += vec3(0.64, 0.78, 0.8) * whitecaps * 0.15;
        float shoreFoam = smoothstep(0.0, 0.26, sin(vWorld.z * 0.28 + time * 1.8 + sin(vWorld.z * 0.09) * 2.4) * 0.5 + 0.5);
        shoreFoam *= 1.0 - smoothstep(1002.0, 1024.0, vWorld.x);
        color += vec3(0.84, 0.94, 0.92) * shoreFoam * (0.075 + rainAmount * 0.035);
        gl_FragColor = vec4(color, 1.0);
      }
    `,
  });
  const ocean = new THREE.Mesh(geo, mat);
  ocean.position.set(1760, -0.48, -80);
  scene.add(ocean);
  return { mesh: ocean, material: mat };
}
function loadTexture(loader, path, { color = false, repeat = [1, 1], timeoutMs = 8000 } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (texture) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(texture);
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    loader.load(
      path,
      (texture) => {
        texture.wrapS = THREE.RepeatWrapping;
        texture.wrapT = THREE.RepeatWrapping;
        texture.repeat.set(repeat[0], repeat[1]);
        texture.anisotropy = 16;
        if (color) texture.colorSpace = THREE.SRGBColorSpace;
        finish(texture);
      },
      undefined,
      () => finish(null),
    );
  });
}

async function loadCityData(timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(DATA_URL, { signal: controller.signal, cache: 'force-cache' });
    if (!response.ok) throw new Error(`OpenStreetMap data load failed: ${response.status}`);
    const data = await response.json();
    try {
      localStorage.setItem(CITY_DATA_CACHE_KEY, JSON.stringify(data));
    } catch {
      // Private browsing and strict storage policies can reject the cache.
    }
    return data;
  } catch (error) {
    try {
      const cached = localStorage.getItem(CITY_DATA_CACHE_KEY);
      if (cached) return JSON.parse(cached);
    } catch {
      // Fall through to the original network error.
    }
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}

function surfaceMaterial(name, textures, options = {}) {
  return cachedMaterial(name, () => new THREE.MeshStandardMaterial({
    color: options.color ?? 0xffffff,
    map: textures.diffuse ?? null,
    normalMap: textures.normal ?? null,
    roughnessMap: textures.roughness ?? null,
    normalScale: new THREE.Vector2(options.normalScale ?? 0.65, options.normalScale ?? 0.65),
    roughness: options.roughness ?? 0.86,
    metalness: options.metalness ?? 0.02,
    side: options.side ?? THREE.FrontSide,
    depthWrite: options.depthWrite ?? true,
    polygonOffset: options.polygonOffset ?? false,
    polygonOffsetFactor: options.polygonOffsetFactor ?? 0,
    polygonOffsetUnits: options.polygonOffsetUnits ?? 0,
  }));
}

function makeGround(scene, textures) {
  const base = new THREE.Mesh(
    new THREE.PlaneGeometry(4000, 4000),
    new THREE.MeshStandardMaterial({ color: 0x7d7468, roughness: 1 }),
  );
  base.rotation.x = -Math.PI / 2;
  base.position.y = -0.32;
  base.receiveShadow = true;
  scene.add(base);

  const urban = new THREE.Mesh(
    new THREE.PlaneGeometry(3900, 3000),
    surfaceMaterial('osmUrbanGround', textures.pavers, { color: 0xa9a49b, roughness: 0.98 }),
  );
  urban.rotation.x = -Math.PI / 2;
  urban.position.set(-130, -0.17, -120);
  urban.receiveShadow = true;
  urban.userData.noMerge = true;
  scene.add(urban);

  const beachTexture = textures.sand;
  const beach = new THREE.Mesh(
    new THREE.PlaneGeometry(340, 3200),
    surfaceMaterial('osmBeachSand', beachTexture, { color: 0xf1d3a5, roughness: 1 }),
  );
  beach.rotation.x = -Math.PI / 2;
  beach.position.set(860, -0.06, -80);
  beach.receiveShadow = true;
  beach.userData.noMerge = true;
  scene.add(beach);
  return beach;
}

function ribbonGeometry(points, width, y, uvScale = 10) {
  if (points.length < 2) return new THREE.BufferGeometry();
  const positions = [];
  const normals = [];
  const uvs = [];
  const cumulative = [0];
  for (let i = 1; i < points.length; i += 1) {
    cumulative.push(cumulative[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  }
  const left = [];
  const right = [];
  for (let i = 0; i < points.length; i += 1) {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];
    let tx = next[0] - prev[0];
    let tz = next[1] - prev[1];
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    const nx = -tz;
    const nz = tx;
    left.push([points[i][0] + nx * width * 0.5, points[i][1] + nz * width * 0.5]);
    right.push([points[i][0] - nx * width * 0.5, points[i][1] - nz * width * 0.5]);
  }
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = left[i];
    const b = right[i];
    const c = left[i + 1];
    const d = right[i + 1];
    const u0 = cumulative[i] / uvScale;
    const u1 = cumulative[i + 1] / uvScale;
    positions.push(a[0], y, a[1], b[0], y, b[1], c[0], y, c[1]);
    positions.push(b[0], y, b[1], d[0], y, d[1], c[0], y, c[1]);
    uvs.push(u0, 0, u0, 1, u1, 0);
    uvs.push(u0, 1, u1, 1, u1, 0);
    // Six vertices are emitted above. Keep one normal per vertex so the
    // interleaved GPU buffers remain the same length; otherwise the road
    // surface is only partially shaded and flickers at grazing angles.
    for (let k = 0; k < 6; k += 1) normals.push(0, 1, 0);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeBoundingSphere();
  return geo;
}

function offsetPolyline(points, amount) {
  const result = [];
  for (let i = 0; i < points.length; i += 1) {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];
    let tx = next[0] - prev[0];
    let tz = next[1] - prev[1];
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    result.push([points[i][0] - tz * amount, points[i][1] + tx * amount]);
  }
  return result;
}

function polylineLength(points) {
  let length = 0;
  for (let i = 1; i < points.length; i += 1) {
    length += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  return length;
}

function samplePolyline(points, distance) {
  let remaining = Math.max(0, distance);
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (remaining <= length) {
      const t = length > 0 ? remaining / length : 0;
      return {
        x: a[0] + (b[0] - a[0]) * t,
        z: a[1] + (b[1] - a[1]) * t,
        yaw: Math.atan2(b[0] - a[0], b[1] - a[1]),
        index: i,
      };
    }
    remaining -= length;
  }
  return { x: points[0][0], z: points[0][1], yaw: 0, index: 1 };
}

function distanceToPolyline(points, x, z) {
  let best = Infinity;
  for (let i = 1; i < points.length; i += 1) {
    const ax = points[i - 1][0];
    const az = points[i - 1][1];
    const bx = points[i][0];
    const bz = points[i][1];
    const vx = bx - ax;
    const vz = bz - az;
    const lengthSq = vx * vx + vz * vz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / lengthSq));
    const dx = x - (ax + vx * t);
    const dz = z - (az + vz * t);
    best = Math.min(best, dx * dx + dz * dz);
  }
  return Math.sqrt(best);
}

function isRoadClear(roads, x, z, clearance = 0.8) {
  for (const road of roads) {
    if (!road.p || road.p.length < 2) continue;
    const halfWidth = Math.max(2.5, Number(road.w) || 8) * 0.5;
    if (distanceToPolyline(road.p, x, z) < halfWidth + clearance) return false;
  }
  return true;
}

function pruneRoadObstacles(propColliders, roads) {
  let write = 0;
  for (const collider of propColliders) {
    const x = (collider.minX + collider.maxX) * 0.5;
    const z = (collider.minZ + collider.maxZ) * 0.5;
    if (!isRoadClear(roads, x, z, 0.9)) continue;
    propColliders[write] = collider;
    write += 1;
  }
  const removed = propColliders.length - write;
  propColliders.length = write;
  return removed;
}

function signedArea(points) {
  let area = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area * 0.5;
}

function polygonCenter(points) {
  let x = 0;
  let z = 0;
  for (const point of points) {
    x += point[0];
    z += point[1];
  }
  return [x / points.length, z / points.length];
}

function polygonBounds(points) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of points) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  return { minX, maxX, minZ, maxZ };
}

function pointInPolygon(x, z, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const xi = points[i][0];
    const zi = points[i][1];
    const xj = points[j][0];
    const zj = points[j][1];
    const crosses = ((zi > z) !== (zj > z)) && (x < ((xj - xi) * (z - zi)) / (zj - zi || 1e-9) + xi);
    if (crosses) inside = !inside;
  }
  return inside;
}

function triangulateFootprint(points) {
  if (points.length < 3) return [];
  const contour = points.map(([x, z]) => new THREE.Vector2(x, z));
  const first = contour[0];
  const last = contour[contour.length - 1];
  if (first.distanceToSquared(last) < 1e-8) contour.pop();
  if (contour.length < 3) return [];
  const faces = THREE.ShapeUtils.triangulateShape(contour, []);
  if (faces.length) return faces;
  const fallback = [];
  for (let i = 1; i < contour.length - 1; i += 1) fallback.push([0, i, i + 1]);
  return fallback;
}

function addQuad(batch, material, a, b, c, d, uvs, centerX, centerZ) {
  batch.quad(material, a, b, c, d, uvs, centerX, centerZ);
}

class StaticBatch {
  constructor(chunkSize = 220) {
    this.chunkSize = chunkSize;
    this.batches = new Map();
  }

  bucket(material, x, z) {
    const cx = Math.floor(x / this.chunkSize);
    const cz = Math.floor(z / this.chunkSize);
    const key = `${material.uuid}:${cx}:${cz}`;
    if (!this.batches.has(key)) {
      this.batches.set(key, { material, positions: [], normals: [], uvs: [] });
    }
    return this.batches.get(key);
  }

  triangle(material, a, b, c, uvA, uvB, uvC, centerX = a[0], centerZ = a[2]) {
    const bucket = this.bucket(material, centerX, centerZ);
    const abx = b[0] - a[0];
    const aby = b[1] - a[1];
    const abz = b[2] - a[2];
    const acx = c[0] - a[0];
    const acy = c[1] - a[1];
    const acz = c[2] - a[2];
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;
    bucket.positions.push(...a, ...b, ...c);
    bucket.normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    bucket.uvs.push(...uvA, ...uvB, ...uvC);
  }

  quad(material, a, b, c, d, uvs, centerX, centerZ) {
    this.triangle(material, a, b, c, uvs[0], uvs[1], uvs[2], centerX, centerZ);
    this.triangle(material, a, c, d, uvs[0], uvs[2], uvs[3], centerX, centerZ);
  }

  box(material, x, y, z, sx, sy, sz, yaw = 0, uvScale = 1) {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const hx = sx * 0.5;
    const hz = sz * 0.5;
    const transform = (px, pz) => [x + px * c + pz * s, z - px * s + pz * c];
    const p000 = [...transform(-hx, -hz), y - sy * 0.5];
    const p100 = [...transform(hx, -hz), y - sy * 0.5];
    const p110 = [...transform(hx, hz), y - sy * 0.5];
    const p010 = [...transform(-hx, hz), y - sy * 0.5];
    const p001 = [...transform(-hx, -hz), y + sy * 0.5];
    const p101 = [...transform(hx, -hz), y + sy * 0.5];
    const p111 = [...transform(hx, hz), y + sy * 0.5];
    const p011 = [...transform(-hx, hz), y + sy * 0.5];
    const uvs = [[0, 0], [1, 0], [1, 1], [0, 1]];
    this.quad(material, p001, p101, p111, p011, uvs, x, z);
    this.quad(material, p000, p010, p110, p100, uvs, x, z);
    this.quad(material, p000, p100, p101, p001, uvs, x, z);
    this.quad(material, p010, p011, p111, p110, uvs, x, z);
    this.quad(material, p000, p001, p011, p010, uvs, x, z);
    this.quad(material, p100, p110, p111, p101, uvs, x, z);
  }

  build(root, { castShadow = true } = {}) {
    for (const batch of this.batches.values()) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(batch.positions, 3));
      geometry.setAttribute('normal', new THREE.Float32BufferAttribute(batch.normals, 3));
      geometry.setAttribute('uv', new THREE.Float32BufferAttribute(batch.uvs, 2));
      geometry.computeBoundingSphere();
      const mesh = new THREE.Mesh(geometry, batch.material);
      mesh.castShadow = castShadow && !batch.material.transparent;
      mesh.receiveShadow = true;
      root.add(mesh);
    }
  }
}

function drawFacade(seed, palette, style) {
  const width = 512;
  const height = 1024;
  const { canvas, ctx } = makeCanvas(width, height);
  const emission = makeCanvas(width, height);
  const bump = makeCanvas(width, height);
  const rng = mulberry32(seed);
  const base = new THREE.Color(palette[0]);
  const frame = new THREE.Color(palette[1]);
  const accent = new THREE.Color(palette[2]);
  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, `#${base.clone().multiplyScalar(0.79).getHexString()}`);
  gradient.addColorStop(0.42, `#${base.getHexString()}`);
  gradient.addColorStop(1, `#${base.clone().multiplyScalar(0.88).getHexString()}`);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
  bump.ctx.fillStyle = '#555555';
  bump.ctx.fillRect(0, 0, width, height);
  emission.ctx.fillStyle = '#000000';
  emission.ctx.fillRect(0, 0, width, height);

  ctx.globalAlpha = 0.07;
  for (let i = 0; i < 1800; i += 1) {
    const v = Math.floor(rng() * 255);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(rng() * width, rng() * height, 1 + rng() * 3, 1 + rng() * 7);
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = 'rgba(42,30,36,0.10)';
  for (let i = 0; i < 42; i += 1) {
    const x = rng() * width;
    const w = 1 + rng() * 5;
    const y = rng() * height * 0.38;
    ctx.fillRect(x, y, w, height - y);
    bump.ctx.fillStyle = 'rgba(30,30,30,0.24)';
    bump.ctx.fillRect(x, y, w, height - y);
  }

  const columns = style === 'glass'
    ? 5 + (seed % 2)
    : style === 'ribbon'
      ? 2
      : style === 'tropical'
        ? 4
        : style === 'modern'
          ? 3
          : 3 + (seed % 3);
  const rows = style === 'glass'
    ? 12 + (seed % 3)
    : style === 'ribbon'
      ? 13
      : style === 'tropical'
        ? 10
        : style === 'modern'
          ? 11
          : 9 + (seed % 3);
  const marginX = style === 'ribbon' ? 8 : style === 'glass' ? 16 : 30 + (seed % 14);
  const top = style === 'tropical' ? 54 : 36;
  const bottom = 62;
  const cellW = (width - marginX * 2) / columns;
  const cellH = (height - top - bottom) / rows;
  const winW = cellW * (style === 'glass' ? 0.86 : style === 'ribbon' ? 0.94 : style === 'tropical' ? 0.68 : style === 'modern' ? 0.62 : 0.5);
  const winH = cellH * (style === 'glass' ? 0.72 : style === 'ribbon' ? 0.28 : style === 'tropical' ? 0.42 : style === 'modern' ? 0.5 : style === 'deco' ? 0.53 : 0.46);

  if (style === 'brick') {
    ctx.strokeStyle = 'rgba(64,38,34,0.16)';
    ctx.lineWidth = 1;
    for (let y = 18; y < height; y += 18) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    bump.ctx.strokeStyle = 'rgba(160,160,160,0.18)';
    bump.ctx.lineWidth = 2;
    for (let y = 18; y < height; y += 18) {
      bump.ctx.beginPath();
      bump.ctx.moveTo(0, y);
      bump.ctx.lineTo(width, y);
      bump.ctx.stroke();
    }
  }

  for (let row = 0; row < rows; row += 1) {
    const yLine = top + row * cellH + cellH - 5;
    ctx.fillStyle = 'rgba(48,34,36,0.25)';
    ctx.fillRect(0, yLine, width, style === 'deco' ? 5 : 2);
    bump.ctx.fillStyle = '#b0b0b0';
    bump.ctx.fillRect(0, yLine - 3, width, 6);
    if (style === 'residential' || style === 'deco') {
      ctx.fillStyle = 'rgba(255,250,238,0.15)';
      ctx.fillRect(0, yLine + 2, 6, cellH);
    }
    for (let col = 0; col < columns; col += 1) {
      const x = marginX + col * cellW + (cellW - winW) * 0.5;
      const y = top + row * cellH + (cellH - winH) * 0.56;
      ctx.fillStyle = `#${frame.getHexString()}`;
      ctx.fillRect(x - 7, y - 7, winW + 14, winH + 14);
      const lit = rng() > (style === 'glass' ? 0.36 : 0.57);
      const glass = ctx.createLinearGradient(x, y, x + winW, y + winH);
      if (lit) {
        const cool = rng() > 0.82;
        glass.addColorStop(0, cool ? 'rgba(214,239,247,0.92)' : 'rgba(255,218,162,0.96)');
        glass.addColorStop(0.48, cool ? 'rgba(132,184,203,0.86)' : 'rgba(255,173,112,0.88)');
        glass.addColorStop(1, cool ? 'rgba(58,92,113,0.94)' : 'rgba(114,76,82,0.92)');
      } else {
        glass.addColorStop(0, 'rgba(89,124,144,0.96)');
        glass.addColorStop(0.48, 'rgba(28,55,73,0.95)');
        glass.addColorStop(1, 'rgba(15,31,48,0.98)');
      }
      ctx.fillStyle = glass;
      ctx.fillRect(x, y, winW, winH);
      ctx.fillStyle = 'rgba(255,255,255,0.11)';
      ctx.beginPath();
      ctx.moveTo(x + winW * 0.08, y);
      ctx.lineTo(x + winW * 0.36, y);
      ctx.lineTo(x + winW * 0.06, y + winH);
      ctx.lineTo(x, y + winH);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = 'rgba(20,20,26,0.80)';
      ctx.fillRect(x + winW * 0.5 - 3, y, 6, winH);
      if (style !== 'glass') ctx.fillRect(x, y + winH * 0.43, winW, 5);
      if (rng() > 0.58) {
        const curtainSide = rng() > 0.5 ? 0.06 : 0.58;
        ctx.fillStyle = 'rgba(231,220,197,0.32)';
        ctx.fillRect(x + winW * curtainSide, y + winH * 0.04, winW * 0.36, winH * 0.92);
        ctx.fillStyle = 'rgba(59,44,42,0.18)';
        for (let fold = 0; fold < 4; fold += 1) {
          ctx.fillRect(x + winW * (curtainSide + 0.03 + fold * 0.08), y + winH * 0.05, 1, winH * 0.9);
        }
      }
      if (lit) {
        emission.ctx.fillStyle = `rgba(255,${Math.floor(145 + rng() * 66)},${Math.floor(78 + rng() * 54)},0.94)`;
        emission.ctx.fillRect(x, y, winW, winH);
      }
      bump.ctx.fillStyle = '#181818';
      bump.ctx.fillRect(x, y, winW, winH);
      bump.ctx.fillStyle = '#c8c8c8';
      bump.ctx.fillRect(x - 7, y - 7, winW + 14, 5);
      bump.ctx.fillRect(x - 7, y + winH + 2, winW + 14, 5);
      bump.ctx.fillRect(x + winW * 0.5 - 3, y, 6, winH);
      if (style !== 'glass' && rng() > 0.72) {
        ctx.fillStyle = '#71685f';
        ctx.fillRect(x + winW - 19, y + winH - 17, 27, 18);
        ctx.fillStyle = 'rgba(28,27,27,0.8)';
        for (let i = 0; i < 4; i += 1) ctx.fillRect(x + winW - 16, y + winH - 13 + i * 3, 20, 1);
      }
    }
  }

  if (style === 'deco') {
    for (let x = 20; x < width; x += 114) {
      ctx.fillStyle = `#${accent.getHexString()}`;
      ctx.globalAlpha = 0.83;
      ctx.fillRect(x, 0, 7, height);
      ctx.globalAlpha = 1;
      bump.ctx.fillStyle = '#d7d7d7';
      bump.ctx.fillRect(x, 0, 7, height);
    }
    ctx.fillStyle = `#${accent.getHexString()}`;
    ctx.fillRect(0, 0, width, 20);
    ctx.fillRect(0, height - 20, width, 20);
  }

  if (style === 'glass') {
    ctx.fillStyle = `#${accent.getHexString()}`;
    ctx.globalAlpha = 0.25;
    for (let x = 0; x < width; x += 76) ctx.fillRect(x, 0, 8, height);
    ctx.globalAlpha = 1;
    ctx.fillStyle = 'rgba(214,236,240,0.35)';
    for (let x = 0; x < width; x += 76) ctx.fillRect(x, 0, 2, height);
  }

  if (style === 'ribbon') {
    ctx.fillStyle = `#${accent.getHexString()}`;
    ctx.globalAlpha = 0.62;
    for (let y = top + cellH * 0.19; y < height - bottom; y += cellH) ctx.fillRect(0, y, width, 7);
    ctx.globalAlpha = 1;
    ctx.fillStyle = `#${frame.getHexString()}`;
    for (let x = 0; x < width; x += cellW * 0.5) ctx.fillRect(x, 0, 3, height);
  }

  if (style === 'tropical') {
    ctx.fillStyle = `#${accent.getHexString()}`;
    ctx.globalAlpha = 0.9;
    ctx.fillRect(0, 0, width, 28);
    ctx.globalAlpha = 0.5;
    for (let x = 18; x < width; x += 52) {
      for (let y = 42; y < height - bottom; y += 52) {
        ctx.strokeStyle = `#${frame.getHexString()}`;
        ctx.lineWidth = 4;
        ctx.strokeRect(x, y, 25, 25);
      }
    }
    ctx.globalAlpha = 1;
  }

  if (style === 'brick') {
    ctx.fillStyle = 'rgba(248,232,208,0.72)';
    for (let row = 0; row < rows; row += 1) {
      const y = top + row * cellH - 3;
      for (let col = 0; col < columns; col += 1) {
        const x = marginX + col * cellW + (cellW - winW) * 0.5;
        ctx.fillRect(x - 8, y, winW + 16, 7);
      }
    }
    ctx.strokeStyle = `#${accent.getHexString()}`;
    ctx.globalAlpha = 0.62;
    ctx.lineWidth = 5;
    for (let x = 0; x < width; x += 128) ctx.strokeRect(x + 19, 12, 90, height - 24);
    ctx.globalAlpha = 1;
  }

  if (style === 'modern') {
    ctx.fillStyle = 'rgba(250,245,230,0.48)';
    for (let x = 24; x < width; x += 166) ctx.fillRect(x, 0, 12, height);
    ctx.fillStyle = `#${accent.getHexString()}`;
    ctx.globalAlpha = 0.42;
    ctx.fillRect(0, 0, width, 13);
    ctx.fillRect(0, height - 22, width, 22);
    ctx.globalAlpha = 1;
  }

  // Bake street-level contact darkening, splash-back and rain streaks into the
  // facade atlas. This adds the most visible cue of a real building meeting the
  // pavement without another geometry pass, texture sample or draw call.
  const contactAO = ctx.createLinearGradient(0, height, 0, height * 0.68);
  contactAO.addColorStop(0, 'rgba(38,31,29,0.26)');
  contactAO.addColorStop(0.18, 'rgba(48,38,35,0.13)');
  contactAO.addColorStop(1, 'rgba(48,38,35,0)');
  ctx.fillStyle = contactAO;
  ctx.fillRect(0, height * 0.68, width, height * 0.32);

  const leftDirt = ctx.createLinearGradient(0, 0, width * 0.08, 0);
  leftDirt.addColorStop(0, 'rgba(36,31,29,0.16)');
  leftDirt.addColorStop(1, 'rgba(36,31,29,0)');
  ctx.fillStyle = leftDirt;
  ctx.fillRect(0, 0, width * 0.08, height);
  const rightDirt = ctx.createLinearGradient(width, 0, width * 0.92, 0);
  rightDirt.addColorStop(0, 'rgba(36,31,29,0.16)');
  rightDirt.addColorStop(1, 'rgba(36,31,29,0)');
  ctx.fillStyle = rightDirt;
  ctx.fillRect(width * 0.92, 0, width * 0.08, height);

  ctx.save();
  ctx.globalAlpha = 0.055;
  ctx.strokeStyle = '#2b2523';
  for (let i = 0; i < 46; i += 1) {
    const x = rng() * width;
    const y = rng() * height * 0.76;
    const run = 18 + rng() * 150;
    ctx.lineWidth = 1 + rng() * 2.2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rng() - 0.5) * 6, y + run);
    ctx.stroke();
  }
  ctx.restore();

  // Splash marks are strongest at the bottom and taper quickly upward, giving
  // each facade a readable base without changing its overall palette.
  for (let i = 0; i < 28; i += 1) {
    const x = rng() * width;
    const radius = 8 + rng() * 28;
    const splash = ctx.createRadialGradient(x, height, 1, x, height, radius);
    splash.addColorStop(0, 'rgba(48,39,35,0.12)');
    splash.addColorStop(1, 'rgba(48,39,35,0)');
    ctx.fillStyle = splash;
    ctx.fillRect(x - radius, height - radius, radius * 2, radius);
  }

  function tex(canvasSource, color = true) {
    const texture = canvasTexture(canvasSource, { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, anisotropy: 16 });
    if (!color) texture.colorSpace = THREE.NoColorSpace;
    return texture;
  }
  return { map: tex(canvas), emissive: tex(emission.canvas), bump: tex(bump.canvas, false) };
}

const FACADES = [
  { style: 'deco', palette: [0xe5cbb0, '#665b50', '#b76e5b'] },
  { style: 'deco', palette: [0xb9ceca, '#40565a', '#e7e2d2'] },
  { style: 'residential', palette: [0xdccfbd, '#514c49', '#8e765f'] },
  { style: 'retail', palette: [0xc89c82, '#46403a', '#d8ba8b'] },
  { style: 'glass', palette: [0x7a959a, '#40545a', '#a8bebc'] },
  { style: 'concrete', palette: [0xc5bcaa, '#4d4942', '#82776a'] },
  { style: 'deco', palette: [0xead6bd, '#5b504b', '#628d84'] },
  { style: 'residential', palette: [0xd7c4aa, '#514947', '#966f64'] },
  { style: 'retail', palette: [0xb9c4bb, '#44514d', '#d8b172'] },
  { style: 'glass', palette: [0x69838a, '#34484d', '#cdb27a'] },
  { style: 'concrete', palette: [0xd5ccba, '#544e47', '#84918b'] },
  { style: 'deco', palette: [0xdfc2ad, '#574c49', '#cc9362'] },
  { style: 'tropical', palette: [0xe5cbb9, '#45605b', '#5d9388'] },
  { style: 'ribbon', palette: [0xebe0ca, '#4a5557', '#c9846b'] },
  { style: 'brick', palette: [0xad7868, '#513b37', '#d8bea0'] },
  { style: 'modern', palette: [0xe5e0d3, '#3b5257', '#d1a767'] },
  { style: 'tropical', palette: [0xe8d7a8, '#59604f', '#b97968'] },
  { style: 'ribbon', palette: [0xc6d4cf, '#40565a', '#ddbd7d'] },
];

function createFacadeMaterials(wallTextures) {
  const base = FACADES.map((facade, index) => {
    const textures = drawFacade(1200 + index * 97, facade.palette, facade.style);
    return cachedMaterial(`osmFacade:${index}`, () => new THREE.MeshStandardMaterial({
      map: textures.map,
      emissiveMap: textures.emissive,
      bumpMap: textures.bump,
      bumpScale: 0.16,
      roughnessMap: textures.bump,
      emissive: new THREE.Color(0xffc07a),
      emissiveIntensity: facade.style === 'glass' ? 0.66 : 0.78,
      roughness: facade.style === 'glass' ? 0.58 : 0.92,
      metalness: facade.style === 'glass' ? 0.34 : 0.055,
      envMapIntensity: 0.92,
      side: THREE.DoubleSide,
    }));
  });

  // Tint-only variants reuse the exact same GPU textures. They add visual
  // variety to Miami's pastel blocks without doubling facade VRAM or load time.
  const tints = [0xf1d7c2, 0xd6e2da, 0xe3c5bd, 0xd9d2c3, 0xf1e3c7, 0xc7d5d4];
  const variants = tints.map((tint, index) => {
    const source = base[[0, 3, 6, 7, 11, 9][index] % base.length];
    const material = source.clone();
    material.name = `osmFacadeTint:${index}`;
    material.color.setHex(tint);
    material.emissiveIntensity *= 0.94;
    return material;
  });
  return [...base, ...variants];
}


function createFacadeContactMaterial() {
  return cachedMaterial('osmFacadeContactShadow', () => {
    const { canvas, ctx } = makeCanvas(64, 16);
    const gradient = ctx.createLinearGradient(0, 0, 64, 0);
    gradient.addColorStop(0, 'rgba(3,5,10,0.62)');
    gradient.addColorStop(0.3, 'rgba(4,6,12,0.34)');
    gradient.addColorStop(1, 'rgba(4,6,12,0)');
    ctx.clearRect(0, 0, 64, 16);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 64, 16);
    const texture = canvasTexture(canvas, { wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping });
    return new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
  });
}

function createShopMaterial(variant = 0) {
  const { canvas, ctx } = makeCanvas(1024, 256);
  const palettes = [
    { backing: '#25241f', bay: '#312f29', fascia: ['#3f4b47', '#513f36', '#3b3a32'], warm: 'rgba(255,225,174,0.94)' },
    { backing: '#29251f', bay: '#373128', fascia: ['#4b4031', '#354843', '#49382f'], warm: 'rgba(255,229,181,0.92)' },
    { backing: '#202a27', bay: '#2b3934', fascia: ['#36524b', '#4a4037', '#3e4b40'], warm: 'rgba(224,240,220,0.88)' },
    { backing: '#2c271f', bay: '#3b3429', fascia: ['#554135', '#3c4b46', '#4c4434'], warm: 'rgba(255,213,164,0.93)' },
  ];
  const nameSets = [
    ['CAFÉ', 'SURF', 'RECORDS', 'BAR', 'TACOS', 'GALLERY', 'MARKET', 'HOTEL'],
    ['CUBANO', 'BODEGA', 'VINYL', 'LOUNGE', 'SALSA', 'STUDIO', 'DELI', 'SUITES'],
    ['DIVE', 'BIKES', 'BEATS', 'CLUB', 'CEVICHE', 'PRINTS', 'SEAFOOD', 'RESORT'],
    ['PIZZA', 'FASHION', 'BOOKS', 'COCKTAILS', 'GELATO', 'ATELIER', 'FLOWERS', 'OCEAN'],
  ];
  const signSets = [
    ['#c66d5d', '#6b968b', '#dcb16c', '#d9c9b1'],
    ['#d18d62', '#7c9c7f', '#e2c084', '#bd7868'],
    ['#86a99d', '#c97d6d', '#ddbd76', '#b8b2a1'],
    ['#d3a462', '#7e9b9d', '#c97565', '#c8bd83'],
  ];
  const palette = palettes[variant % palettes.length];
  const names = nameSets[variant % nameSets.length];
  const signColor = signSets[variant % signSets.length];
  ctx.fillStyle = palette.backing;
  ctx.fillRect(0, 0, 1024, 256);
  const bayWidth = 128;
  for (let i = 0; i < 8; i += 1) {
    const x = i * bayWidth;
    const accent = signColor[i % signColor.length];
    ctx.fillStyle = '#111218';
    ctx.fillRect(x + 5, 0, 7, 256);
    ctx.fillStyle = palette.bay;
    ctx.fillRect(x + 12, 0, bayWidth - 17, 256);

    // Storefront fascia and a small readable sign in every bay.
    ctx.fillStyle = palette.fascia[i % 3];
    ctx.fillRect(x + 12, 8, bayWidth - 17, 43);
    ctx.strokeStyle = accent;
    ctx.globalAlpha = 0.86;
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 18, 14, bayWidth - 29, 29);
    ctx.fillStyle = '#fff1dc';
    ctx.font = '700 18px "Arial Narrow", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(names[i], x + bayWidth * 0.5, 29);
    ctx.globalAlpha = 1;

    // Interior glow, mullions and display silhouettes.
    const glass = ctx.createLinearGradient(x, 58, x, 228);
    glass.addColorStop(0, palette.warm);
    glass.addColorStop(0.38, 'rgba(208,132,91,0.9)');
    glass.addColorStop(1, 'rgba(30,33,42,0.98)');
    ctx.fillStyle = glass;
    ctx.fillRect(x + 21, 58, bayWidth - 39, 164);
    ctx.fillStyle = 'rgba(14,16,22,0.9)';
    ctx.fillRect(x + 61, 58, 5, 164);
    ctx.fillRect(x + 21, 150, bayWidth - 39, 5);
    ctx.fillStyle = 'rgba(17,18,22,0.56)';
    for (let sIndex = 0; sIndex < 3; sIndex += 1) {
      const sx = x + 30 + sIndex * 22;
      const sh = 34 + ((i + sIndex) % 4) * 11;
      ctx.fillRect(sx, 202 - sh, 13, sh);
      ctx.beginPath();
      ctx.arc(sx + 6.5, 198 - sh, 6, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = 'rgba(255,246,220,0.28)';
    ctx.fillRect(x + 25, 63, 3, 139);

    // Door, brass handle and wet sidewalk kick plate.
    ctx.fillStyle = '#17191d';
    ctx.fillRect(x + 86, 93, 17, 138);
    ctx.fillStyle = '#9d7c4e';
    ctx.fillRect(x + 99, 165, 2, 8);
    ctx.fillStyle = 'rgba(215,206,187,0.18)';
    ctx.fillRect(x + 12, 228, bayWidth - 17, 8);
  }
  const texture = canvasTexture(canvas, { wrapS: THREE.RepeatWrapping, wrapT: THREE.ClampToEdgeWrapping, anisotropy: 16 });
  return cachedMaterial(`osmShopFront:${variant}`, () => new THREE.MeshStandardMaterial({
    map: texture,
    emissiveMap: texture,
    emissive: 0xffc07a,
    emissiveIntensity: 0.52,
    roughness: 0.66,
    metalness: 0.08,
    envMapIntensity: 0.58,
    side: THREE.DoubleSide,
  }));
}
function createShopMaterials() {
  return [0, 1, 2, 3].map((variant) => createShopMaterial(variant));
}

function createRoofMaterial() {
  return cachedMaterial('osmRoof', () => new THREE.MeshStandardMaterial({
    color: 0x807971,
    roughness: 0.92,
    metalness: 0.02,
    side: THREE.DoubleSide,
  }));
}

function createTrimMaterial(color = 0xded5c5) {
  return cachedMaterial(`osmTrim:${color}`, () => new THREE.MeshStandardMaterial({
    color,
    roughness: 0.78,
    metalness: 0.02,
    side: THREE.DoubleSide,
  }));
}

function createTrimMaterials() {
  return [0xded5c5, 0xe7c4b2, 0xbcd7d2, 0xd9c8dd].map((color) => createTrimMaterial(color));
}

function createAwningMaterials() {
  const colors = [0xd25b72, 0x3b8d92, 0xe6c781, 0x7e6aa2, 0xd57b53, 0x466b58];
  return colors.map((color, index) => cachedMaterial(`osmAwning:${index}`, () => new THREE.MeshStandardMaterial({
    color,
    roughness: 0.72,
    side: THREE.DoubleSide,
  })));
}

function createBalconyMaterial() {
  return cachedMaterial('osmBalconyGlass', () => new THREE.MeshPhysicalMaterial({
    color: 0x88b2ba,
    roughness: 0.12,
    metalness: 0.12,
    transparent: true,
    opacity: 0.3,
    depthWrite: false,
    side: THREE.DoubleSide,
  }));
}

function createSignMaterial(text, accent = '#b76e5b') {
  const { canvas, ctx } = makeCanvas(256, 64);
  ctx.clearRect(0, 0, 256, 64);
  ctx.fillStyle = 'rgba(42,38,31,0.82)';
  ctx.fillRect(8, 8, 240, 48);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2;
  ctx.strokeRect(10, 10, 236, 44);
  ctx.font = '700 28px "Arial Narrow", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(255,244,220,0.98)';
  ctx.fillText(text.slice(0, 24), 128, 32);
  const texture = canvasTexture(canvas);
  return new THREE.MeshStandardMaterial({
    map: texture,
    transparent: true,
    emissiveMap: texture,
    emissive: new THREE.Color(accent),
    emissiveIntensity: 0.55,
    roughness: 0.62,
    metalness: 0.08,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

const HOTEL_STYLES = [0, 1, 2, 3, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23];
const TOWER_STYLES = [4, 5, 9, 10, 12, 14, 15, 17, 21, 23];
const MIDRISE_STYLES = [0, 2, 3, 5, 6, 7, 8, 11, 12, 13, 15, 16, 18, 19, 20, 22];
const ART_DECO_STYLES = [0, 1, 6, 11, 15, 17, 18, 22];
const RESIDENTIAL_STYLES = [2, 3, 7, 8, 10, 12, 13, 20];
const MODERN_STYLES = [4, 5, 9, 14, 19, 21, 23];

function buildingStyle(building, seed) {
  const type = `${building.t ?? ''} ${building.u ?? ''} ${building.a ?? ''}`.toLowerCase();
  const center = polygonCenter(building.p);
  const oceanFront = center[0] > 430 && center[0] < 700 && center[1] > -1080 && center[1] < 1080;
  const westResidential = center[0] < 160 || (center[0] < 380 && center[1] > 380);
  const modernDistrict = building.h > 38 || center[1] < -620 || center[1] > 780;

  // District identity comes before randomness: Ocean Drive reads as Art Deco,
  // western blocks as apartments/brick, and the high-rise edge as glass.
  if (oceanFront && (type.includes('hotel') || type.includes('resort') || building.h < 45)) {
    return ART_DECO_STYLES[seed % ART_DECO_STYLES.length];
  }
  if (westResidential && building.h < 46) {
    return RESIDENTIAL_STYLES[(seed + 2) % RESIDENTIAL_STYLES.length];
  }
  if (modernDistrict && building.h > 30) {
    return MODERN_STYLES[seed % MODERN_STYLES.length];
  }
  if ((type.includes('hotel') || type.includes('resort')) && center[0] > 280) return HOTEL_STYLES[seed % HOTEL_STYLES.length];
  if (building.h > 42) return TOWER_STYLES[seed % TOWER_STYLES.length];
  if (type.includes('commercial') || type.includes('retail') || type.includes('shop')) return MIDRISE_STYLES[seed % MIDRISE_STYLES.length];
  if (building.h > 20) return MIDRISE_STYLES[(seed + 3) % MIDRISE_STYLES.length];
  return seed % HOTEL_STYLES.length;
}

function addBuildingBatches(batch, building, facadeMats, shopMats, roofMat, trimMats, awningMats, balconyMat, contactMat, colliders, mapBlocks, signCandidates) {
  const points = building.p;
  if (points.length < 3) return;
  const center = polygonCenter(points);
  const area = Math.abs(signedArea(points));
  if (area < 8) return;
  let footprint = signedArea(points) < 0 ? [...points].reverse() : points;
  const height = clamp(building.h || 8, 3.5, 105);
  const seed = Number(building.id) % 100000;
  const styleIndex = buildingStyle(building, seed);
  const material = facadeMats[styleIndex % facadeMats.length];
  const shopMat = shopMats[(seed + styleIndex) % shopMats.length];
  const trimMat = trimMats[(seed * 3 + styleIndex) % trimMats.length];
  const accentMat = awningMats[(seed * 5 + styleIndex * 2) % awningMats.length];
  const lowerHeight = height > 7 && (building.t === 'retail' || building.t === 'commercial' || building.u === 'hotel') ? 4.1 : Math.min(3.4, height * 0.32);
  const lowerTop = Math.min(lowerHeight, height - 0.2);
  const trimThickness = height > 30 ? 0.42 : 0.24;
  const bounds = polygonBounds(footprint);
  const type = `${building.t ?? ''} ${building.u ?? ''}`.toLowerCase();
  const isTall = height > 22;
  const hasUpperStep = isTall && (seed % 5 === 0 || seed % 7 === 0);
  const upperScale = 0.67 + (seed % 4) * 0.055;

  for (let i = 0; i < footprint.length; i += 1) {
    const a = footprint[i];
    const b = footprint[(i + 1) % footprint.length];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const length = Math.hypot(dx, dz);
    if (length < 0.4) continue;
    const u0 = 0;
    // The shop atlas contains eight distinct bays. Repeating it every 8 m
    // previously squeezed each bay to roughly one metre and read as a fence.
    // A 42–60 m tile keeps each shopfront at a believable 5–7.5 m module.
    const shopTileWidth = 42 + (seed % 9) * 2.2;
    const shopU1 = length / shopTileWidth;
    const facadeU1 = length / (12 + seed % 10);
    const facadeV1 = height / (24 + (seed % 13) * 1.35);
    addQuad(batch, shopMat, [a[0], 0.18, a[1]], [b[0], 0.18, b[1]], [b[0], lowerTop, b[1]], [a[0], lowerTop, a[1]], [[u0, 0], [shopU1, 0], [shopU1, 0.7], [u0, 0.7]], center[0], center[1]);
    addQuad(batch, material, [a[0], lowerTop, a[1]], [b[0], lowerTop, b[1]], [b[0], height, b[1]], [a[0], height, a[1]], [[u0, 0], [facadeU1, 0], [facadeU1, facadeV1], [u0, facadeV1]], center[0], center[1]);
    const contactNx = dz / length;
    const contactNz = -dx / length;
    const contactA = [a[0] + contactNx * 0.03, a[1] + contactNz * 0.03];
    const contactB = [b[0] + contactNx * 0.03, b[1] + contactNz * 0.03];
    const contactOuterA = [a[0] + contactNx * 1.55, a[1] + contactNz * 1.55];
    const contactOuterB = [b[0] + contactNx * 1.55, b[1] + contactNz * 1.55];
    addQuad(batch, contactMat,
      [contactOuterA[0], 0.162, contactOuterA[1]], [contactOuterB[0], 0.162, contactOuterB[1]],
      [contactB[0], 0.162, contactB[1]], [contactA[0], 0.162, contactA[1]],
      [[0, 0], [1, 0], [1, 1], [0, 1]], center[0], center[1]);
    if (isTall) {
      const bands = Math.max(1, Math.floor((height - lowerTop) / 15));
      for (let band = 1; band <= bands; band += 1) {
        const y = lowerTop + band * 15;
        if (y > height - 1.0) continue;
        const nx = dz / length;
        const nz = -dx / length;
        const depth = 0.5;
        addQuad(batch, trimMat,
          [a[0], y, a[1]], [b[0], y, b[1]],
          [b[0] + nx * depth, y + 0.27, b[1] + nz * depth],
          [a[0] + nx * depth, y + 0.27, a[1] + nz * depth],
          [[0, 0], [length / 4, 0], [length / 4, 0.08], [0, 0.08]], center[0], center[1]);
      }
    }

    // Selected Art Deco blocks get crisp vertical fins. These are batched into
    // the existing trim material, so they add architectural silhouette and
    // shadow breakup without adding draw calls.
    if (height > 12 && height < 72 && seed % 3 === 0 && length > 7.5) {
      const tx = dx / length;
      const tz = dz / length;
      const nx = dz / length;
      const nz = -dx / length;
      const spacing = styleIndex % 2 === 0 ? 4.8 : 6.2;
      const count = Math.min(13, Math.floor(length / spacing) - 1);
      const edgeYaw = Math.atan2(dx, dz);
      const finHeight = Math.max(0.1, height - lowerTop - 0.28);
      for (let finIndex = 1; finIndex <= count; finIndex += 1) {
        const t = finIndex / (count + 1);
        const px = a[0] + dx * t + nx * 0.18;
        const pz = a[1] + dz * t + nz * 0.18;
        batch.box(trimMat, px, lowerTop + finHeight * 0.5, pz, 0.34, finHeight, 0.14, edgeYaw);
        if (styleIndex % 2 === 0 && finIndex % 3 === 0) {
          batch.box(trimMat, px + nx * 0.17, height - 0.32, pz + nz * 0.17, 0.62, 0.34, 0.2, edgeYaw);
        }
      }
    }
  }

  const isHospitality = type.includes('hotel') || type.includes('commercial') || type.includes('retail') || type.includes('shop') || type.includes('apartment');
  const isDetailedFrontage = isHospitality || seed % 7 === 0;
  const isResidential = type.includes('residential') || type.includes('apartment') || seed % 5 === 0;

  // Ground-floor awnings and balcony volumes break up the repeated window
  // texture and give the street a believable human scale.
  const detailEdges = footprint.map((a, i) => {
    const b = footprint[(i + 1) % footprint.length];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    return { a, b, dx, dz, len: Math.hypot(dx, dz), index: i };
  }).filter((edge) => edge.len >= 6).sort((a, b) => b.len - a.len);

  // A selected vertical accent transforms an otherwise identical pastel block
  // into a recognizable address without adding a draw-call bucket.
  if (detailEdges.length && seed % 3 === 0) {
    const edge = detailEdges[0];
    const { a, dx, dz, len } = edge;
    const nx = dz / len;
    const nz = -dx / len;
    const yaw = Math.atan2(dx, dz);
    const t = 0.34 + (seed % 3) * 0.16;
    const stripeX = a[0] + dx * t + nx * 0.22;
    const stripeZ = a[1] + dz * t + nz * 0.22;
    const stripeWidth = 0.55 + (seed % 4) * 0.16;
    const stripeBottom = Math.min(lowerTop + 0.6, height - 1);
    batch.box(accentMat, stripeX, (stripeBottom + height) * 0.5, stripeZ, stripeWidth, Math.max(0.4, height - stripeBottom), 0.2, yaw);
    batch.box(accentMat, stripeX + nx * 0.1, height + 0.25, stripeZ + nz * 0.1, stripeWidth + 0.35, 0.34, 0.3, yaw);
  }

  let awningCount = 0;
  for (const edge of detailEdges.slice(0, 3)) {
    if (awningCount >= 2) break;
    const { a, b, dx, dz, len, index: i } = edge;
    if (len < 6.5) continue;
    if (!isDetailedFrontage && (seed + i * 13) % 9 !== 0) continue;
    const tx = dx / len;
    const tz = dz / len;
    const nx = dz / len;
    const nz = -dx / len;
    const midX = (a[0] + b[0]) * 0.5;
    const midZ = (a[1] + b[1]) * 0.5;
    const span = Math.min(len * 0.68, 7.8);
    const innerA = [midX - tx * span * 0.5 + nx * 0.04, midZ - tz * span * 0.5 + nz * 0.04];
    const innerB = [midX + tx * span * 0.5 + nx * 0.04, midZ + tz * span * 0.5 + nz * 0.04];
    const outerA = [midX - tx * span * 0.5 + nx * 1.18, midZ - tz * span * 0.5 + nz * 1.18];
    const outerB = [midX + tx * span * 0.5 + nx * 1.18, midZ + tz * span * 0.5 + nz * 1.18];
    const awning = awningMats[(seed + i) % awningMats.length];
    addQuad(batch, awning,
      [innerA[0], lowerTop - 0.25, innerA[1]], [innerB[0], lowerTop - 0.25, innerB[1]],
      [outerB[0], lowerTop - 0.62, outerB[1]], [outerA[0], lowerTop - 0.62, outerA[1]],
      [[0, 0], [span * 0.36, 0], [span * 0.36, 1], [0, 1]], midX, midZ);
    addQuad(batch, awning,
      [outerA[0], lowerTop - 0.62, outerA[1]], [outerB[0], lowerTop - 0.62, outerB[1]],
      [outerB[0], lowerTop - 0.88, outerB[1]], [outerA[0], lowerTop - 0.88, outerA[1]],
      [[0, 0], [span * 0.36, 0], [span * 0.36, 0.2], [0, 0.2]], midX, midZ);
    const outerMidX = midX + nx * 1.18;
    const outerMidZ = midZ + nz * 1.18;
    const edgeYaw = Math.atan2(dx, dz);
    batch.box(awning, outerMidX, lowerTop - 0.76, outerMidZ, 0.08, 0.25, span, edgeYaw);
    batch.box(trimMat, outerMidX, lowerTop - 0.9, outerMidZ, 0.1, 0.035, span, edgeYaw);
    awningCount += 1;
  }

  if (isDetailedFrontage) {
    // Utility clutter gives the close-up streets a lived-in scale: downpipes,
    // split-system AC boxes, cable trays and small facade vents. Everything is
    // packed into the existing trim/roof batches, so detail rises without
    // introducing extra draw calls.
    for (let edgeIndex = 0; edgeIndex < Math.min(3, detailEdges.length); edgeIndex += 1) {
      const edge = detailEdges[edgeIndex];
      if (edge.len < 7.5) continue;
      const { a, b, dx, dz, len } = edge;
      const tx = dx / len;
      const tz = dz / len;
      const nx = dz / len;
      const nz = -dx / len;
      const edgeYaw = Math.atan2(dx, dz);
      const pipeHeight = Math.max(1, height - 0.45);
      for (const t of [0.055, 0.945]) {
        const px = a[0] + dx * t + nx * 0.14;
        const pz = a[1] + dz * t + nz * 0.14;
        batch.box(trimMat, px, lowerTop + (height - lowerTop) * 0.48, pz, 0.11, pipeHeight - lowerTop, 0.13, edgeYaw);
        batch.box(roofMat, px - tx * 0.18, 0.34, pz - tz * 0.18, 0.16, 0.68, 0.16, edgeYaw);
      }
      const upperSpan = Math.max(1, height - lowerTop - 2.1);
      const floors = Math.max(1, Math.min(7, Math.floor(upperSpan / 3.1)));
      const acCount = Math.min(4, Math.max(1, Math.floor(len / 11)));
      for (let acIndex = 0; acIndex < acCount; acIndex += 1) {
        const t = 0.16 + ((acIndex + 0.35 + ((seed + edgeIndex * 3) % 5) * 0.06) / Math.max(1, acCount + 0.2)) * 0.68;
        const floor = (seed + edgeIndex * 7 + acIndex * 3) % floors;
        const y = lowerTop + 1.55 + floor * 3.05;
        const px = a[0] + dx * t + nx * 0.34;
        const pz = a[1] + dz * t + nz * 0.34;
        batch.box(roofMat, px, y, pz, 0.72, 0.46, 0.28, edgeYaw);
        batch.box(trimMat, px + nx * 0.17, y, pz + nz * 0.17, 0.5, 0.055, 0.035, edgeYaw);
        for (let vent = -1; vent <= 1; vent += 1) {
          batch.box(trimMat, px + nx * 0.17, y + vent * 0.12, pz + nz * 0.17, 0.48, 0.027, 0.036, edgeYaw);
        }
        batch.box(trimMat, px - tx * 0.46, y - 0.34, pz - tz * 0.46, 0.08, 0.46, 0.08, edgeYaw);
      }
      if (height > 15) {
        const trayY = lowerTop + 0.78;
        const px = a[0] + dx * 0.5 + nx * 0.19;
        const pz = a[1] + dz * 0.5 + nz * 0.19;
        batch.box(roofMat, px, trayY, pz, len * 0.72, 0.085, 0.1, edgeYaw);
      }
    }

    // Art Deco eyebrow ledges project over every window band. They are the
    // cheapest way to give a flat hotel wall real depth from a chase camera:
    // the geometry is batched with the existing trim material.
    for (const edge of detailEdges.slice(0, 2)) {
      const { a, dx, dz, len, index: i } = edge;
      const nx = dz / len;
      const nz = -dx / len;
      const yaw = Math.atan2(dx, dz);
      const midX = a[0] + dx * 0.5;
      const midZ = a[1] + dz * 0.5;
      const ledgeSpan = Math.min(len * 0.94, len - 0.5);
      for (let y = lowerTop + 2.55; y < height - 0.55; y += 3.22) {
        if (((Math.round(y * 10) + seed + i) % 7) === 0) continue;
        batch.box(trimMat, midX + nx * 0.15, y, midZ + nz * 0.15, ledgeSpan, 0.085, 0.3, yaw);
      }
    }

    for (const edge of detailEdges.slice(0, 2)) {
      const { a, dx, dz, len } = edge;
      const tx = dx / len;
      const tz = dz / len;
      const nx = dz / len;
      const nz = -dx / len;
      const yaw = Math.atan2(dx, dz);
      const count = Math.min(11, Math.max(2, Math.floor(len / 4.8)));
      for (let column = 1; column < count; column += 1) {
        const t = column / count;
        batch.box(trimMat, a[0] + dx * t + nx * 0.13, lowerTop * 0.5, a[1] + dz * t + nz * 0.13, 0.26, Math.max(0.3, lowerTop - 0.14), 0.14, yaw);
      }
      batch.box(trimMat, (a[0] + a[0] + dx) * 0.5 + nx * 0.1, lowerTop - 0.08, (a[1] + a[1] + dz) * 0.5 + nz * 0.1, 0.2, 0.2, len, yaw);
    }
  }

  if (isResidential && height > 11) {
    const balconyLimit = 1 + (seed % 3);
    let balconyCount = 0;
    for (const edge of detailEdges.slice(0, 4)) {
      if (balconyCount >= balconyLimit) break;
      const { a, b, dx, dz, len, index: i } = edge;
      if (len < 6) continue;
      const tx = dx / len;
      const tz = dz / len;
      const nx = dz / len;
      const nz = -dx / len;
      const yaw = Math.atan2(dx, dz);
      const midX = (a[0] + b[0]) * 0.5;
      const midZ = (a[1] + b[1]) * 0.5;
      const span = Math.min(len * 0.62, 5.6);
      const depth = 0.68;
      const cx = midX + nx * depth * 0.5;
      const cz = midZ + nz * depth * 0.5;
      const floors = Math.min(7, Math.floor((height - lowerTop) / 3.15));
      for (let floor = 0; floor < floors; floor += 1) {
        if ((floor + seed + i) % 3 === 2) continue;
        const y = lowerTop + 1.65 + floor * 3.15;
        if (y > height - 1.1) continue;
        batch.box(trimMat, cx, y, cz, depth, 0.11, span, yaw);
        const railA = [midX - tx * span * 0.5 + nx * (depth + 0.03), midZ - tz * span * 0.5 + nz * (depth + 0.03)];
        const railB = [midX + tx * span * 0.5 + nx * (depth + 0.03), midZ + tz * span * 0.5 + nz * (depth + 0.03)];
        addQuad(batch, balconyMat,
          [railA[0], y + 0.12, railA[1]], [railB[0], y + 0.12, railB[1]],
          [railB[0], y + 0.82, railB[1]], [railA[0], y + 0.82, railA[1]],
          [[0, 0], [span * 0.3, 0], [span * 0.3, 1], [0, 1]], midX, midZ);
        batch.box(trimMat, cx, y + 0.87, cz, 0.06, 0.045, span, yaw);
      }
      balconyCount += 1;
    }
  }

  // Roofline parapet ring.
  for (let i = 0; i < footprint.length; i += 1) {
    const a = footprint[i];
    const b = footprint[(i + 1) % footprint.length];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len < 0.2) continue;
    const nx = dz / len;
    const nz = -dx / len;
    const inner = -0.24;
    const outer = 0.16;
    const y0 = height - trimThickness;
    const y1 = height + trimThickness;
    const aOut = [a[0] + nx * outer, a[1] + nz * outer];
    const bOut = [b[0] + nx * outer, b[1] + nz * outer];
    const aIn = [a[0] + nx * inner, a[1] + nz * inner];
    const bIn = [b[0] + nx * inner, b[1] + nz * inner];
    addQuad(batch, trimMat,
      [aOut[0], y0, aOut[1]], [bOut[0], y0, bOut[1]], [bOut[0], y1, bOut[1]], [aOut[0], y1, aOut[1]],
      [[0, 0], [len / 4, 0], [len / 4, 0.15], [0, 0.15]], center[0], center[1]);
    addQuad(batch, trimMat,
      [aOut[0], y1, aOut[1]], [bOut[0], y1, bOut[1]], [bIn[0], y1, bIn[1]], [aIn[0], y1, aIn[1]],
      [[0, 0], [len / 4, 0], [len / 4, 0.15], [0, 0.15]], center[0], center[1]);
  }

  // Roof cap, triangulated against the centroid.
  const roofY = height + 0.02;
  for (let i = 0; i < footprint.length; i += 1) {
    const a = footprint[i];
    const b = footprint[(i + 1) % footprint.length];
    batch.triangle(roofMat, [center[0], roofY, center[1]], [a[0], roofY, a[1]], [b[0], roofY, b[1]], [0.5, 0.5], [0, 0], [1, 0], center[0], center[1]);
  }

  if (hasUpperStep) {
    const upperHeight = Math.min(16, 3 + (seed % 8) * 1.45);
    const upperPoints = footprint.map(([x, z]) => [center[0] + (x - center[0]) * upperScale, center[1] + (z - center[1]) * upperScale]);
    if (signedArea(upperPoints) < 0) upperPoints.reverse();
    for (let i = 0; i < upperPoints.length; i += 1) {
      const a = upperPoints[i];
      const b = upperPoints[(i + 1) % upperPoints.length];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length < 0.4) continue;
      addQuad(batch, material, [a[0], height, a[1]], [b[0], height, b[1]], [b[0], height + upperHeight, b[1]], [a[0], height + upperHeight, a[1]], [[0, 0], [length / (12 + seed % 10), 0], [length / (12 + seed % 10), upperHeight / (24 + (seed % 13) * 1.35)], [0, upperHeight / (24 + (seed % 13) * 1.35)]], center[0], center[1]);
    }
    for (let i = 0; i < upperPoints.length; i += 1) {
      const a = upperPoints[i];
      const b = upperPoints[(i + 1) % upperPoints.length];
      batch.triangle(roofMat, [center[0], height + upperHeight, center[1]], [a[0], height + upperHeight, a[1]], [b[0], height + upperHeight, b[1]], [0.5, 0.5], [0, 0], [1, 0], center[0], center[1]);
    }
  }

  // Rooftop equipment breaks up the skyline and avoids flat, repetitive roofs.
  if (height > 10 && height < 85) {
    const rooftopCount = height > 30 ? 2 + (seed % 3) : seed % 2;
    for (let i = 0; i < rooftopCount; i += 1) {
      const rngX = ((seed + i * 43) % 100) / 100 - 0.5;
      const rngZ = ((seed + i * 71) % 100) / 100 - 0.5;
      const sx = Math.min(bounds.maxX - bounds.minX, 6.0) * (0.35 + ((seed + i) % 4) * 0.08);
      const sz = Math.min(bounds.maxZ - bounds.minZ, 6.0) * (0.32 + ((seed + i * 2) % 4) * 0.08);
      batch.box(trimMat, center[0] + rngX * (bounds.maxX - bounds.minX) * 0.44, height + 1.0 + (i % 2) * 1.1, center[1] + rngZ * (bounds.maxZ - bounds.minZ) * 0.44, sx, 1.8 + (i % 2) * 1.1, sz, 0, 2);
    }
  }

  // Four distinct crown families keep the skyline from reading as one repeated
  // extrusion: stepped deco stone, a glass lantern, a cantilevered slab and a
  // rooftop sign frame.
  if (height > 18 && seed % 4 === 0) {
    const crownWidth = Math.min(7.5, Math.max(3.2, (bounds.maxX - bounds.minX) * 0.28));
    const crownDepth = Math.min(6.4, Math.max(2.8, (bounds.maxZ - bounds.minZ) * 0.24));
    const crownType = Math.floor(seed / 4) % 4;
    if (crownType === 0) {
      batch.box(trimMat, center[0], height + 1.7, center[1], crownWidth, 3.2, crownDepth, 0, 2);
      batch.box(trimMat, center[0], height + 3.7, center[1], crownWidth * 0.68, 1.2, crownDepth * 0.7, 0, 2);
      batch.box(accentMat, center[0], height + 4.45, center[1], crownWidth * 0.4, 0.32, crownDepth * 0.42, 0, 2);
    } else if (crownType === 1) {
      batch.box(material, center[0], height + 2.2, center[1], crownWidth * 0.9, 4.1, crownDepth * 0.78, 0, 2);
      batch.box(trimMat, center[0], height + 4.35, center[1], crownWidth, 0.22, crownDepth * 0.9, 0, 2);
    } else if (crownType === 2) {
      batch.box(accentMat, center[0], height + 1.25, center[1], crownWidth * 1.15, 0.55, crownDepth * 0.82, 0, 2);
      batch.box(trimMat, center[0] - crownWidth * 0.34, height + 0.7, center[1], 0.42, 1.3, crownDepth * 0.86, 0, 2);
      batch.box(trimMat, center[0] + crownWidth * 0.34, height + 0.7, center[1], 0.42, 1.3, crownDepth * 0.86, 0, 2);
    } else {
      const postHeight = 3.1;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          batch.box(trimMat, center[0] + sx * crownWidth * 0.4, height + postHeight * 0.5, center[1] + sz * crownDepth * 0.34, 0.24, postHeight, 0.24, 0, 2);
        }
      }
      batch.box(accentMat, center[0], height + postHeight + 0.18, center[1], crownWidth, 0.42, crownDepth * 0.7, 0, 2);
    }
  }

  colliders.push({ minX: bounds.minX, maxX: bounds.maxX, minZ: bounds.minZ, maxZ: bounds.maxZ, height, polygon: footprint });
  mapBlocks.push({ minX: bounds.minX, maxX: bounds.maxX, minZ: bounds.minZ, maxZ: bounds.maxZ, height, landmark: height > 45 });

  if (building.n && (type.includes('hotel') || type.includes('resort') || type.includes('retail') || type.includes('commercial'))) {
    signCandidates.push({ building, footprint, height, lowerHeight, seed, type });
  }
}

function createRoadNetwork(parent, roads, textures) {
  const asphalt = cachedMaterial('osmAsphalt', () => new THREE.MeshPhysicalMaterial({
    color: 0x1d2d43,
    map: textures.asphalt.diffuse ?? null,
    normalMap: textures.asphalt.normal ?? null,
    normalScale: new THREE.Vector2(1.1, 1.1),
    roughnessMap: textures.asphalt.roughness ?? null,
    roughness: 0.56,
    metalness: 0.1,
    clearcoat: 0.42,
    clearcoatRoughness: 0.2,
    envMapIntensity: 1.12,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  }));
  const sidewalk = surfaceMaterial('osmSidewalk', textures.pavers, {
    color: 0xbdb6aa, roughness: 0.94, normalScale: 0.42,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 2,
  });
  const curb = cachedMaterial('osmCurb', () => new THREE.MeshStandardMaterial({ color: 0xd8d1c5, roughness: 0.9, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }));
  const paintOptions = {
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -8,
  };
  const yellow = cachedMaterial('osmLaneYellow', () => new THREE.MeshStandardMaterial({ color: 0xf1c558, roughness: 0.62, emissive: 0x2c2007, emissiveIntensity: 0.08, ...paintOptions }));
  const white = cachedMaterial('osmLaneWhite', () => new THREE.MeshStandardMaterial({ color: 0xd2cabd, roughness: 0.8, ...paintOptions }));
  const tireWear = cachedMaterial('osmTireWear', () => new THREE.MeshBasicMaterial({
    color: 0x101923,
    transparent: true,
    opacity: 0.11,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  }));

  const sidewalkGroup = new THREE.Group();
  const roadGroup = new THREE.Group();
  const paintGroup = new THREE.Group();
  parent.add(sidewalkGroup, roadGroup, paintGroup);

  for (const road of roads) {
    if (!road.p || road.p.length < 2) continue;
    const layerY = (Number(road.id) % 11) * 0.0016;
    const sidewalkY = 0.012 + layerY;
    const asphaltY = 0.075 + layerY;
    const curbY = 0.105 + layerY;
    const paintY = asphaltY + 0.026;
    const sidewalkGeo = ribbonGeometry(road.p, road.w + 8.2, sidewalkY, 8);
    const sidewalkMesh = new THREE.Mesh(sidewalkGeo, sidewalk);
    sidewalkMesh.receiveShadow = true;
    sidewalkGroup.add(sidewalkMesh);

    const asphaltGeo = ribbonGeometry(road.p, road.w, asphaltY, 10);
    const asphaltMesh = new THREE.Mesh(asphaltGeo, asphalt);
    asphaltMesh.receiveShadow = true;
    roadGroup.add(asphaltMesh);

    if (road.w >= 10.5) {
      for (const wearOffset of [-road.w * 0.17, road.w * 0.17]) {
        const wearLine = offsetPolyline(road.p, wearOffset);
        const wear = new THREE.Mesh(ribbonGeometry(wearLine, 0.9, asphaltY + 0.009, 7), tireWear);
        roadGroup.add(wear);
      }
    }

    const leftCurb = offsetPolyline(road.p, road.w * 0.5 + 0.36);
    const rightCurb = offsetPolyline(road.p, -road.w * 0.5 - 0.36);
    sidewalkGroup.add(new THREE.Mesh(ribbonGeometry(leftCurb, 0.72, curbY, 3), curb));
    sidewalkGroup.add(new THREE.Mesh(ribbonGeometry(rightCurb, 0.72, curbY, 3), curb));

    if (road.w >= 12.5) {
      const length = polylineLength(road.p);
      for (let distance = 4; distance < length - 4; distance += 10.5) {
        const sample = samplePolyline(road.p, distance);
        const sample2 = samplePolyline(road.p, distance + 4.2);
        const yaw = sample.yaw;
        const stripeGeo = new THREE.PlaneGeometry(0.16, 4.1);
        stripeGeo.rotateX(-Math.PI / 2);
        const stripe = new THREE.Mesh(stripeGeo, yellow);
        stripe.position.set((sample.x + sample2.x) * 0.5, paintY, (sample.z + sample2.z) * 0.5);
        stripe.rotation.y = yaw;
        paintGroup.add(stripe);
      }
      if (road.w >= 17) {
        for (let distance = 7; distance < length - 7; distance += 13) {
          const sample = samplePolyline(road.p, distance);
          const nx = Math.cos(sample.yaw);
          const nz = -Math.sin(sample.yaw);
          for (const side of [-1, 1]) {
            const stripeGeo = new THREE.PlaneGeometry(0.11, 3.2);
            stripeGeo.rotateX(-Math.PI / 2);
            const stripe = new THREE.Mesh(stripeGeo, white);
            stripe.position.set(sample.x + nx * side * 3.2, paintY, sample.z + nz * side * 3.2);
            stripe.rotation.y = sample.yaw;
            paintGroup.add(stripe);
          }
        }
      }
    }
  }
  return { asphalt, sidewalk, roadGroup, sidewalkGroup };
}

let PUDDLE_ALPHA_TEXTURE;
function createPuddleAlphaTexture() {
  if (PUDDLE_ALPHA_TEXTURE) return PUDDLE_ALPHA_TEXTURE;
  const { canvas, ctx } = makeCanvas(128, 128);
  const gradient = ctx.createRadialGradient(64, 64, 5, 64, 64, 61);
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.62, 'rgba(220,220,220,0.78)');
  gradient.addColorStop(0.88, 'rgba(105,105,105,0.3)');
  gradient.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  PUDDLE_ALPHA_TEXTURE = canvasTexture(canvas, {
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
  });
  return PUDDLE_ALPHA_TEXTURE;
}

function createRoadPuddles(parent, roads) {
  const geometry = new THREE.CircleGeometry(1, 22);
  const positions = geometry.attributes.position;
  for (let i = 0; i < positions.count; i += 1) {
    const x = positions.getX(i);
    const z = positions.getY(i);
    const angle = Math.atan2(z, x);
    const irregular = 1 + Math.sin(angle * 3 + 0.7) * 0.11 + Math.sin(angle * 7 - 1.2) * 0.055;
    positions.setXY(i, x * irregular, z * irregular);
  }
  positions.needsUpdate = true;
  geometry.rotateX(-Math.PI / 2);
  geometry.computeVertexNormals();

  const material = cachedMaterial('osmWetPatch', () => new THREE.MeshPhysicalMaterial({
    color: 0x101d25,
    roughness: 0.24,
    metalness: 0.03,
    clearcoat: 1,
    clearcoatRoughness: 0.12,
    envMapIntensity: 0.36,
    alphaMap: createPuddleAlphaTexture(),
    transparent: true,
    opacity: 0.32,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -6,
  }));
  const group = new THREE.Group();
  group.name = 'RoadWetPatches';
  group.userData.material = material;
  parent.add(group);

  for (const road of roads) {
    if (!road.p || road.p.length < 2) continue;
    const length = polylineLength(road.p);
    if (length < 34) continue;
    const rng = mulberry32((Number(road.id) || 1) * 7919 + 53);
    const count = length > 210 ? 2 : 1;
    for (let i = 0; i < count; i += 1) {
      const sample = samplePolyline(road.p, length * (0.18 + rng() * 0.64));
      const nx = Math.cos(sample.yaw);
      const nz = -Math.sin(sample.yaw);
      const side = rng() > 0.5 ? 1 : -1;
      const offset = side * road.w * (0.16 + rng() * 0.21);
      const patch = new THREE.Mesh(geometry, material);
      patch.position.set(sample.x + nx * offset, 0.12 + (Number(road.id) % 11) * 0.0016, sample.z + nz * offset);
      patch.rotation.y = sample.yaw + (rng() - 0.5) * 0.35;
      patch.scale.set(0.7 + rng() * 1.15, 1, 2.2 + rng() * 3.7);
      group.add(patch);
    }
  }
  return group;
}

function addPark(parent, park, grassMaterial, sidewalks, colliders, propColliders, palms) {
  const points = park.p;
  if (points.length < 3) return;
  let footprint = signedArea(points) < 0 ? [...points].reverse() : points;
  const center = polygonCenter(footprint);
  const vertices = [];
  const indices = [];
  for (const [x, z] of footprint) vertices.push(x, 0.028, z);
  // OSM park outlines are often concave. A triangle fan can fold back over
  // itself, producing exactly coplanar, overlapping faces that shimmer.
  for (const [a, b, c] of triangulateFootprint(footprint)) indices.push(a, c, b);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, grassMaterial);
  mesh.receiveShadow = true;
  parent.add(mesh);

  // Park perimeter walk.
  const loop = [...footprint, footprint[0]];
  parent.add(new THREE.Mesh(ribbonGeometry(loop, 5.2, 0.045, 8), sidewalks));
  const bounds = polygonBounds(footprint);
  const rng = mulberry32(Number(park.id) || 1);
  const count = Math.min(38, Math.max(10, Math.floor((bounds.maxX - bounds.minX + bounds.maxZ - bounds.minZ) / 18)));
  for (let i = 0; i < count; i += 1) {
    const x = bounds.minX + 6 + rng() * (bounds.maxX - bounds.minX - 12);
    const z = bounds.minZ + 6 + rng() * (bounds.maxZ - bounds.minZ - 12);
    palms.push({ x, z, seed: 7000 + i + Number(park.id) % 1000, scale: 0.78 + rng() * 0.34 });
    propColliders.push({ minX: x - 0.48, maxX: x + 0.48, minZ: z - 0.48, maxZ: z + 0.48, height: 6 });
  }
  // A few benches create human scale without cost.
  for (let i = 0; i < 8; i += 1) {
    const angle = (i / 8) * Math.PI * 2;
    const x = center[0] + Math.cos(angle) * Math.min(22, (bounds.maxX - bounds.minX) * 0.28);
    const z = center[1] + Math.sin(angle) * Math.min(22, (bounds.maxZ - bounds.minZ) * 0.28);
    const bench = new THREE.Mesh(roundedBox(3.0, 0.18, 0.7, 0.08, 2), cachedMaterial('parkBench', () => new THREE.MeshStandardMaterial({ color: 0x7a5539, roughness: 0.86 })));
    bench.position.set(x, 0.55, z);
    bench.rotation.y = -angle;
    bench.castShadow = true;
    parent.add(bench);
    propColliders.push({ minX: x - 1.5, maxX: x + 1.5, minZ: z - 0.6, maxZ: z + 0.6, height: 0.9 });
  }

  // A single instanced tuft mesh gives the park a living green floor without
  // the overdraw of alpha cards or hundreds of individual draw calls.
  const tuftGeometry = new THREE.ConeGeometry(0.14, 0.52, 3, 1);
  const tuftMaterial = cachedMaterial('parkGrassTuft', () => new THREE.MeshStandardMaterial({
    color: 0x5f874c,
    roughness: 1,
    side: THREE.DoubleSide,
  }));
  const tuftCount = Math.min(420, Math.max(110, Math.round(((bounds.maxX - bounds.minX) * (bounds.maxZ - bounds.minZ)) / 40)));
  const tufts = new THREE.InstancedMesh(tuftGeometry, tuftMaterial, tuftCount);
  tufts.name = `ParkGrassTufts:${park.id}`;
  const tuftDummy = new THREE.Object3D();
  let tuftPlaced = 0;
  for (let attempt = 0; attempt < tuftCount * 5 && tuftPlaced < tuftCount; attempt += 1) {
    const x = bounds.minX + 1.2 + rng() * Math.max(1, bounds.maxX - bounds.minX - 2.4);
    const z = bounds.minZ + 1.2 + rng() * Math.max(1, bounds.maxZ - bounds.minZ - 2.4);
    if (!pointInPolygon(x, z, footprint)) continue;
    tuftDummy.position.set(x, 0.29, z);
    tuftDummy.rotation.y = rng() * Math.PI;
    tuftDummy.scale.set(0.7 + rng() * 0.8, 0.55 + rng() * 1.25, 0.7 + rng() * 0.8);
    tuftDummy.updateMatrix();
    tufts.setMatrixAt(tuftPlaced, tuftDummy.matrix);
    tuftPlaced += 1;
  }
  tufts.count = tuftPlaced;
  tufts.instanceMatrix.needsUpdate = true;
  tufts.frustumCulled = true;
  parent.add(tufts);

  // Warm bollards on the park walk make the shaded east side legible at sunset.
  const bollardMat = cachedMaterial('parkBollardMetal', () => new THREE.MeshStandardMaterial({ color: 0x26333a, roughness: 0.48, metalness: 0.52 }));
  const bollardGlow = cachedMaterial('parkBollardGlow', () => new THREE.MeshStandardMaterial({ color: 0xffe3ad, emissive: 0xff9e49, emissiveIntensity: 1.8, roughness: 0.3 }));
  for (let i = 0; i < 14; i += 1) {
    const t = (i + 0.5) / 14;
    const edge = footprint[(i * 2) % footprint.length];
    const next = footprint[((i * 2) + 1) % footprint.length];
    const x = edge[0] + (next[0] - edge[0]) * t;
    const z = edge[1] + (next[1] - edge[1]) * t;
    if (!pointInPolygon(x, z, footprint)) continue;
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 1.12, 8), bollardMat);
    post.position.set(x, 0.58, z);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 7), bollardGlow);
    lamp.position.set(x, 1.2, z);
    parent.add(post, lamp);
  }

  const hedgeMat = cachedMaterial('parkHedge', () => new THREE.MeshStandardMaterial({ color: 0x3f6044, roughness: 0.96 }));
  const flowerMats = [
    cachedMaterial('parkFlowersPink', () => new THREE.MeshStandardMaterial({ color: 0xd66382, roughness: 0.92 })),
    cachedMaterial('parkFlowersGold', () => new THREE.MeshStandardMaterial({ color: 0xd6ae55, roughness: 0.92 })),
  ];
  for (let i = 0; i < footprint.length; i += 1) {
    const a = footprint[i];
    const b = footprint[(i + 1) % footprint.length];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const length = Math.hypot(dx, dz);
    if (length < 22) continue;
    const count = Math.min(8, Math.floor(length / 9));
    const nx = dz / length;
    const nz = -dx / length;
    for (let j = 0; j < count; j += 1) {
      const t = (j + 0.5) / count;
      const offset = 2.8;
      const x = a[0] + dx * t - nx * offset;
      const z = a[1] + dz * t - nz * offset;
      const hedgeLength = Math.min(6.5, length / count - 1.1);
      const hedge = new THREE.Mesh(roundedBox(1.18, 0.92, Math.max(1.8, hedgeLength), 0.2, 2), hedgeMat);
      hedge.position.set(x, 0.51, z);
      hedge.rotation.y = Math.atan2(dx, dz);
      hedge.castShadow = true;
      parent.add(hedge);
      if ((j + i) % 3 === 0) {
        const flowers = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.13, 0.46), flowerMats[(i + j) % flowerMats.length]);
        flowers.position.set(x, 0.97, z);
        flowers.rotation.y = hedge.rotation.y;
        parent.add(flowers);
      }
      propColliders.push({ minX: x - hedgeLength * 0.45, maxX: x + hedgeLength * 0.45, minZ: z - 0.75, maxZ: z + 0.75, height: 1.1 });
    }
  }
}

function createLeafGeometry() {
  const length = 4.4;
  const segments = 6;
  const vertices = [];
  const indices = [];
  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    const z = -t * length;
    const y = -t * t * 0.74 + Math.sin(t * Math.PI) * 0.26;
    const width = Math.sin(t * Math.PI) * 0.5;
    vertices.push(-width, y, z, width, y, z);
  }
  for (let i = 0; i < segments; i += 1) {
    const a = i * 2;
    indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

const LEAF_GEO = createLeafGeometry();
function createPalm(parent, x, z, seed, scale = 1) {
  const rng = mulberry32(seed);
  const group = new THREE.Group();
  group.position.set(x, 0.2, z);
  group.rotation.y = rng() * Math.PI * 2;
  group.scale.setScalar(scale);
  parent.add(group);
  let baseY = 0;
  let leanX = 0;
  let leanZ = 0;
  const heights = [1.3, 1.25, 1.18, 1.05, 0.82];
  for (let i = 0; i < heights.length; i += 1) {
    const h = heights[i];
    leanX += (rng() - 0.5) * 0.14;
    leanZ += (rng() - 0.5) * 0.14;
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.15 + i * 0.012, 0.26 - i * 0.018, h, 8, 1), MAT.trunk());
    trunk.position.set(leanX, baseY + h / 2, leanZ);
    trunk.rotation.set(leanZ * 0.34, 0, -leanX * 0.34);
    trunk.castShadow = true;
    group.add(trunk);
    baseY += h * 0.94;
  }
  const count = 9 + Math.floor(rng() * 3);
  for (let i = 0; i < count; i += 1) {
    const angle = (i / count) * Math.PI * 2 + rng() * 0.2;
    const leaf = new THREE.Mesh(LEAF_GEO, i % 3 === 0 ? MAT.palmLight() : MAT.palm());
    leaf.position.set(leanX, baseY + 0.08, leanZ);
    leaf.rotation.y = angle;
    leaf.rotation.x = -0.2 + rng() * 0.16;
    leaf.scale.set(0.78 + rng() * 0.3, 0.78 + rng() * 0.32, 0.8 + rng() * 0.22);
    leaf.castShadow = true;
    group.add(leaf);
  }
  for (let i = 0; i < 4; i += 1) {
    const coconut = new THREE.Mesh(new THREE.SphereGeometry(0.15, 8, 6), cachedMaterial('palmCoconut', () => new THREE.MeshStandardMaterial({ color: 0x5a4027, roughness: 0.9 })));
    const angle = i * Math.PI * 0.5;
    coconut.position.set(leanX + Math.cos(angle) * 0.25, baseY - 0.11, leanZ + Math.sin(angle) * 0.25);
    coconut.castShadow = true;
    group.add(coconut);
  }
  mergeStaticGroup(group);
}

function getStreetLightPoolMaterial() {
  return cachedMaterial('streetLightGroundPool', () => {
    const { canvas, ctx } = makeCanvas(128, 128);
    const glow = ctx.createRadialGradient(64, 64, 2, 64, 64, 64);
    glow.addColorStop(0, 'rgba(255,214,145,0.72)');
    glow.addColorStop(0.2, 'rgba(255,169,87,0.34)');
    glow.addColorStop(0.62, 'rgba(255,124,63,0.09)');
    glow.addColorStop(1, 'rgba(255,105,60,0)');
    ctx.clearRect(0, 0, 128, 128);
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 128, 128);
    const texture = canvasTexture(canvas, { wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping });
    return new THREE.MeshBasicMaterial({
      map: texture,
      color: 0xffb96f,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -6,
    });
  });
}

function createStreetLight(parent, x, z, rotation, colliders) {
  const group = new THREE.Group();
  group.position.set(x, 0.16, z);
  group.rotation.y = rotation;
  parent.add(group);
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.105, 5.3, 8), MAT.pole());
  pole.position.y = 2.65;
  pole.castShadow = true;
  group.add(pole);
  const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.06, 1.2, 8), MAT.pole());
  arm.position.set(0, 5.15, 0.5);
  arm.rotation.x = Math.PI / 2;
  group.add(arm);
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.2, 12, 8), MAT.neonAmber());
  lamp.position.set(0, 5.05, 1.04);
  group.add(lamp);
  const cap = new THREE.Mesh(new THREE.ConeGeometry(0.36, 0.28, 10, 1, true), MAT.darkChrome());
  cap.position.set(0, 5.25, 1.04);
  cap.rotation.x = Math.PI;
  group.add(cap);
  const lightPool = new THREE.Mesh(new THREE.PlaneGeometry(8.5, 8.5), getStreetLightPoolMaterial());
  lightPool.rotation.x = -Math.PI / 2;
  lightPool.position.set(0, 0.018, 1.04);
  lightPool.userData.noMerge = false;
  group.add(lightPool);
  mergeStaticGroup(group);
  colliders.push({ minX: x - 0.22, maxX: x + 0.22, minZ: z - 0.22, maxZ: z + 0.22, height: 5.5 });
}

function addStreetFurniture(parent, roads, propColliders) {
  const rand = mulberry32(0x5eafb00);
  let count = 0;
  for (const road of roads) {
    if (road.c < 2 || road.p.length < 2) continue;
    const length = polylineLength(road.p);
    if (length < 40) continue;
    const spacing = road.c >= 4 ? 46 : 68;
    for (let distance = 15; distance < length - 15; distance += spacing) {
      const sample = samplePolyline(road.p, distance);
      const east = offsetPolyline(road.p, road.w * 0.5 + 5.6);
      const point = samplePolyline(east, distance);
      if (!isRoadClear(roads, point.x, point.z, 0.9)) continue;
      if (count % 3 === 0) createStreetLight(parent, point.x, point.z, sample.yaw + Math.PI / 2, propColliders);
      count += 1;
      if (count > 210) return;
    }
  }
}

function createSidewalkDetails(parent, roads, propColliders) {
  const hydrantMat = cachedMaterial('streetHydrantRed', () => new THREE.MeshStandardMaterial({ color: 0xc44942, roughness: 0.48, metalness: 0.28 }));
  const binMat = cachedMaterial('streetBinMetal', () => new THREE.MeshStandardMaterial({ color: 0x29333a, roughness: 0.53, metalness: 0.62 }));
  const meterHeadMat = cachedMaterial('streetMeterHead', () => new THREE.MeshStandardMaterial({ color: 0x1b2229, roughness: 0.38, metalness: 0.58 }));
  const meterGlowMat = cachedMaterial('streetMeterGlow', () => new THREE.MeshStandardMaterial({ color: 0xffc96a, emissive: 0xff8e2f, emissiveIntensity: 1.8, roughness: 0.32 }));
  const planterMat = cachedMaterial('streetPlanterConcrete', () => new THREE.MeshStandardMaterial({ color: 0xb8b0a2, roughness: 0.88 }));
  const leafMat = cachedMaterial('streetPlanterLeaf', () => new THREE.MeshStandardMaterial({ color: 0x3b7452, roughness: 0.94 }));
  let count = 0;
  const rand = mulberry32(0x5f00d42);
  for (const road of roads) {
    if (road.c < 2 || road.p.length < 2) continue;
    const length = polylineLength(road.p);
    if (length < 58) continue;
    for (let distance = 19; distance < length - 18; distance += 42) {
      const sample = samplePolyline(road.p, distance);
      const nx = Math.cos(sample.yaw);
      const nz = -Math.sin(sample.yaw);
      const side = count % 2 === 0 ? 1 : -1;
      const x = sample.x + nx * side * (road.w * 0.5 + 5.45);
      const z = sample.z + nz * side * (road.w * 0.5 + 5.45);
      if (!isRoadClear(roads, x, z, 0.9)) continue;
      const group = new THREE.Group();
      group.position.set(x, 0.16, z);
      group.rotation.y = sample.yaw + rand() * 0.4;
      parent.add(group);
      const kind = count % 4;
      if (kind === 0) {
        const body = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.62, 10), hydrantMat);
        body.position.y = 0.31;
        const cap = new THREE.Mesh(new THREE.SphereGeometry(0.17, 10, 6), hydrantMat);
        cap.position.y = 0.66;
        cap.scale.y = 0.62;
        const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.42, 8), MAT.darkChrome());
        nozzle.rotation.z = Math.PI / 2;
        nozzle.position.y = 0.4;
        group.add(body, cap, nozzle);
        propColliders.push({ minX: x - 0.25, maxX: x + 0.25, minZ: z - 0.25, maxZ: z + 0.25, height: 0.9 });
      } else if (kind === 1) {
        const bin = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.34, 0.88, 12, 1, true), binMat);
        bin.position.y = 0.45;
        const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.1, 12), MAT.darkChrome());
        lid.position.y = 0.92;
        const band = new THREE.Mesh(new THREE.TorusGeometry(0.31, 0.022, 5, 14), MAT.chrome());
        band.rotation.x = Math.PI / 2;
        band.position.y = 0.37;
        group.add(bin, lid, band);
        propColliders.push({ minX: x - 0.38, maxX: x + 0.38, minZ: z - 0.38, maxZ: z + 0.38, height: 1.05 });
      } else if (kind === 2) {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 1.25, 8), MAT.pole());
        pole.position.y = 0.63;
        const head = roundedBox(0.27, 0.36, 0.17, 0.05, 2);
        const meter = new THREE.Mesh(head, meterHeadMat);
        meter.position.y = 1.32;
        const display = new THREE.Mesh(new THREE.PlaneGeometry(0.14, 0.07), meterGlowMat);
        display.position.set(0, 1.35, -0.091);
        display.rotation.y = Math.PI;
        group.add(pole, meter, display);
        propColliders.push({ minX: x - 0.16, maxX: x + 0.16, minZ: z - 0.16, maxZ: z + 0.16, height: 1.62 });
      } else {
        const planter = new THREE.Mesh(roundedBox(0.82, 0.62, 0.82, 0.1, 2), planterMat);
        planter.position.y = 0.31;
        const crown = new THREE.Mesh(new THREE.IcosahedronGeometry(0.47, 2), leafMat);
        crown.position.y = 0.92;
        crown.scale.set(1, 1.08, 1);
        group.add(planter, crown);
        propColliders.push({ minX: x - 0.48, maxX: x + 0.48, minZ: z - 0.48, maxZ: z + 0.48, height: 1.4 });
      }
      count += 1;
      if (count >= 168) return;
    }
  }
}

function createCafeCluster(parent, x, z, yaw, seed, propColliders) {
  const rng = mulberry32(seed);
  const group = new THREE.Group();
  group.position.set(x, 0.16, z);
  group.rotation.y = yaw;
  parent.add(group);

  const poleMat = MAT.darkChrome();
  const tableMat = cachedMaterial('cafeTableIvory', () => new THREE.MeshStandardMaterial({ color: 0xe9e2d5, roughness: 0.46, metalness: 0.06 }));
  const chairMat = cachedMaterial('cafeChairTeal', () => new THREE.MeshStandardMaterial({ color: 0x244d51, roughness: 0.64 }));
  const umbrellaMats = [
    cachedMaterial('cafeUmbrellaCoral', () => new THREE.MeshStandardMaterial({ color: 0xe66f82, roughness: 0.86, side: THREE.DoubleSide })),
    cachedMaterial('cafeUmbrellaCream', () => new THREE.MeshStandardMaterial({ color: 0xf1deb8, roughness: 0.88, side: THREE.DoubleSide })),
    cachedMaterial('cafeUmbrellaMint', () => new THREE.MeshStandardMaterial({ color: 0x68b8ad, roughness: 0.86, side: THREE.DoubleSide })),
  ];

  const canopy = new THREE.Mesh(new THREE.ConeGeometry(2.05, 0.46, 20, 1, true), umbrellaMats[Math.floor(rng() * umbrellaMats.length)]);
  canopy.position.set(0, 2.48, 0);
  canopy.rotation.y = rng() * Math.PI;
  canopy.castShadow = true;
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.055, 2.5, 9), poleMat);
  pole.position.y = 1.25;
  group.add(canopy, pole);

  for (let tableIndex = 0; tableIndex < 2; tableIndex += 1) {
    const tx = (tableIndex ? 1 : -1) * 0.92;
    const tz = (rng() - 0.5) * 0.55;
    const tableTop = new THREE.Mesh(new THREE.CylinderGeometry(0.54, 0.54, 0.075, 18), tableMat);
    tableTop.position.set(tx, 0.77, tz);
    const tableStem = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.075, 0.7, 9), poleMat);
    tableStem.position.set(tx, 0.4, tz);
    const tableFoot = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.36, 0.045, 14), poleMat);
    tableFoot.position.set(tx, 0.12, tz);
    group.add(tableTop, tableStem, tableFoot);

    for (let side = -1; side <= 1; side += 2) {
      const chair = new THREE.Group();
      chair.position.set(tx + side * 0.94, 0, tz + (rng() - 0.5) * 0.25);
      chair.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
      const seat = new THREE.Mesh(roundedBox(0.48, 0.075, 0.46, 0.07, 2), chairMat);
      seat.position.y = 0.46;
      const back = new THREE.Mesh(roundedBox(0.48, 0.48, 0.065, 0.06, 2), chairMat);
      back.position.set(0, 0.72, 0.2);
      chair.add(seat, back);
      for (const lx of [-0.18, 0.18]) {
        for (const lz of [-0.17, 0.17]) {
          const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.027, 0.43, 6), poleMat);
          leg.position.set(lx, 0.23, lz);
          chair.add(leg);
        }
      }
      group.add(chair);
    }
  }

  // Warm cup lights on every table keep the cafe readable from a moving car.
  const cupMat = cachedMaterial('cafeCupGlow', () => new THREE.MeshStandardMaterial({ color: 0xffe4b4, emissive: 0xffa14f, emissiveIntensity: 1.25, roughness: 0.35 }));
  for (const tx of [-0.92, 0.92]) {
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.045, 0.13, 9), cupMat);
    cup.position.set(tx + 0.14, 0.88, 0.1);
    group.add(cup);
  }

  propColliders.push({ minX: x - 1.75, maxX: x + 1.75, minZ: z - 1.2, maxZ: z + 1.2, height: 2.7 });
}

function createPostcardPromenade(parent, data, propColliders) {
  const oceanDrive = data.roads.filter((road) => /ocean drive/i.test(road.n || '') && polylineLength(road.p) > 45);
  const planterMat = cachedMaterial('promenadePlanter', () => new THREE.MeshStandardMaterial({ color: 0xd7c9b3, roughness: 0.82 }));
  const planterLeafMat = cachedMaterial('promenadePlanterLeaf', () => new THREE.MeshStandardMaterial({ color: 0x2f7453, roughness: 0.94 }));
  const bulbMat = cachedMaterial('promenadeBulb', () => new THREE.MeshStandardMaterial({ color: 0xffe0a1, emissive: 0xffa43d, emissiveIntensity: 2.0, roughness: 0.28 }));

  let palmIndex = 0;
  for (const road of oceanDrive) {
    const length = polylineLength(road.p);
    for (let distance = 12; distance < length - 8; distance += 17.5) {
      const sample = samplePolyline(road.p, distance);
      if (sample.z < -245 || sample.z > 235) continue;
      const resortSide = sample.x + road.w * 0.5 + 2.1;
      const rng = mulberry32(0x0cea4 + palmIndex * 97 + Math.round(sample.z));
      const palmX = resortSide + (rng() - 0.5) * 0.6;
      if (!isRoadClear(data.roads, palmX, sample.z, 0.9)) continue;
      createPalm(parent, palmX, sample.z, 0x51a00 + palmIndex * 131, 0.82 + rng() * 0.28);
      propColliders.push({ minX: palmX - 0.48, maxX: palmX + 0.48, minZ: sample.z - 0.48, maxZ: sample.z + 0.48, height: 6.5 });
      palmIndex += 1;
    }
  }

  // Ocean Drive's resort frontage: cafe umbrellas, low planters and warm bulbs.
  const main = oceanDrive.find((road) => road.id === 534801564) ?? oceanDrive[0];
  if (main) {
    const length = polylineLength(main.p);
    let cafeIndex = 0;
    for (let distance = 7; distance < length - 10; distance += 23) {
      const sample = samplePolyline(main.p, distance);
      if (sample.z < -82 || sample.z > 74) continue;
      const hotelSide = sample.x - main.w * 0.5 - 3.15;
      if (!isRoadClear(data.roads, hotelSide, sample.z, 3.1)) continue;
      createCafeCluster(parent, hotelSide, sample.z, sample.yaw, 0xca7e + cafeIndex * 47, propColliders);
      cafeIndex += 1;
    }

    const stringLightGroup = new THREE.Group();
    stringLightGroup.name = 'OceanDriveStringLights';
    parent.add(stringLightGroup);
    for (let distance = 9; distance < length - 12; distance += 7.2) {
      const sample = samplePolyline(main.p, distance);
      if (sample.z < -105 || sample.z > 100) continue;
      const nx = Math.cos(sample.yaw);
      const nz = -Math.sin(sample.yaw);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.055, 7, 5), bulbMat);
      bulb.position.set(sample.x - nx * (main.w * 0.5 + 1.2), 3.45 + Math.sin(distance * 0.23) * 0.13, sample.z - nz * (main.w * 0.5 + 1.2));
      stringLightGroup.add(bulb);
    }
  }


}

function createReflectionTexture() {
  return cachedMaterial('osmWetRoadReflectionTexture', () => {
    const { canvas, ctx } = makeCanvas(64, 256);
    ctx.clearRect(0, 0, 64, 256);
    const wash = ctx.createLinearGradient(0, 0, 0, 256);
    wash.addColorStop(0, 'rgba(255,255,255,0)');
    wash.addColorStop(0.12, 'rgba(255,255,255,0.34)');
    wash.addColorStop(0.5, 'rgba(255,255,255,0.72)');
    wash.addColorStop(0.88, 'rgba(255,255,255,0.27)');
    wash.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = wash;
    ctx.fillRect(8, 0, 48, 256);
    ctx.globalCompositeOperation = 'destination-in';
    const edge = ctx.createLinearGradient(0, 0, 64, 0);
    edge.addColorStop(0, 'rgba(255,255,255,0)');
    edge.addColorStop(0.34, 'rgba(255,255,255,0.8)');
    edge.addColorStop(0.5, '#fff');
    edge.addColorStop(0.66, 'rgba(255,255,255,0.8)');
    edge.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = edge;
    ctx.fillRect(0, 0, 64, 256);
    ctx.globalCompositeOperation = 'destination-out';
    const rng = mulberry32(0x4fd2a1);
    for (let i = 0; i < 92; i += 1) {
      const x = 7 + rng() * 50;
      const y = rng() * 256;
      const width = 2 + rng() * 18;
      const height = 0.35 + rng() * 2.2;
      ctx.fillStyle = `rgba(0,0,0,${0.16 + rng() * 0.52})`;
      ctx.fillRect(x, y, width, height);
    }
    const texture = canvasTexture(canvas, { wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping });
    return texture;
  });
}

function createWetRoadReflections(parent, roads, focus = { x: 583.5, z: 38.5 }) {
  const canvasMat = createReflectionTexture();
  const material = cachedMaterial('osmWetRoadReflection', () => {
    const wetTime = { value: 0 };
    const result = new THREE.MeshBasicMaterial({
      map: canvasMat,
      transparent: true,
      opacity: 0.34,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -6,
      polygonOffsetUnits: -12,
      side: THREE.DoubleSide,
    });
    result.userData.wetTime = wetTime;
    result.onBeforeCompile = (shader) => {
      shader.uniforms.uWetTime = wetTime;
      shader.vertexShader = `uniform float uWetTime;\n${shader.vertexShader}`;
      shader.vertexShader = shader.vertexShader.replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
        #ifdef USE_MAP
          vMapUv.x += sin(uWetTime * 1.55 + vMapUv.y * 57.0 + vMapUv.x * 19.0) * 0.006;
        #endif`,
      );
    };
    result.customProgramCacheKey = () => 'wet-road-reflection-v2';
    return result;
  });
  const geometry = new THREE.PlaneGeometry(1, 1);
  geometry.rotateX(-Math.PI / 2);
  const colors = [0xc66d5d, 0x5f8e83, 0xe3b56d, 0xe8d8c0];
  const transforms = [];
  const rng = mulberry32(0x9e0a11);
  const distanceToFocus = (road) => {
    let best = Infinity;
    for (const point of road.p) {
      const dx = point[0] - focus.x;
      const dz = point[1] - focus.z;
      best = Math.min(best, dx * dx + dz * dz);
    }
    return best;
  };
  const usableRoads = roads
    .filter((road) => road.c >= 2 && road.p.length >= 2 && polylineLength(road.p) >= 42)
    .sort((a, b) => distanceToFocus(a) - distanceToFocus(b));
  for (const road of usableRoads) {
    const length = polylineLength(road.p);
    const spacing = road.c >= 4 ? 16 : 23;
    for (let distance = 9; distance < length - 7; distance += spacing) {
      const sample = samplePolyline(road.p, distance);
      const nx = Math.cos(sample.yaw);
      const nz = -Math.sin(sample.yaw);
      const side = rng() > 0.5 ? 1 : -1;
      transforms.push({
        x: sample.x + nx * side * road.w * (0.28 + rng() * 0.11),
        y: 0.113 + (Number(road.id) % 11) * 0.0016,
        z: sample.z + nz * side * road.w * (0.28 + rng() * 0.11),
        yaw: sample.yaw + (rng() - 0.5) * 0.08,
        width: 0.48 + rng() * 0.62,
        length: 11 + rng() * 20,
        color: colors[Math.floor(rng() * colors.length)],
      });
      if (transforms.length >= 300) break;
    }
    if (transforms.length >= 300) break;
  }

  if (!transforms.length) return;
  const mesh = new THREE.InstancedMesh(geometry, material, transforms.length);
  mesh.name = 'WetRoadReflections';
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  transforms.forEach((item, index) => {
    dummy.position.set(item.x, item.y, item.z);
    dummy.rotation.set(0, item.yaw, 0);
    dummy.scale.set(item.width, 1, item.length);
    dummy.updateMatrix();
    mesh.setMatrixAt(index, dummy.matrix);
    mesh.setColorAt(index, color.setHex(item.color));
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.userData.wetTime = material.userData.wetTime;
  parent.add(mesh);
  return mesh;
}

function createStreetSurfaceDetails(parent, roads) {
  const white = cachedMaterial('osmCrosswalkPaint', () => new THREE.MeshStandardMaterial({
    color: 0xc5bdaf,
    roughness: 0.84,
    polygonOffset: true,
    polygonOffsetFactor: -7,
    polygonOffsetUnits: -14,
    side: THREE.DoubleSide,
  }));
  const group = new THREE.Group();
  group.name = 'IntersectionSurfaceDetails';
  parent.add(group);
  const road = roads.find((item) => item.id === 581123789) ?? roads.find((item) => item.c >= 3);
  if (!road) return;
  const sample = samplePolyline(road.p, Math.min(4.2, polylineLength(road.p) * 0.5));
  const nx = Math.cos(sample.yaw);
  const nz = -Math.sin(sample.yaw);
  for (let i = -4; i <= 4; i += 1) {
    const stripe = new THREE.Mesh(new THREE.PlaneGeometry(0.58, 3.2), white);
    stripe.rotation.x = -Math.PI / 2;
    stripe.rotation.z = -sample.yaw;
    stripe.position.set(sample.x + nx * i * 1.32, 0.132, sample.z + nz * i * 1.32);
    group.add(stripe);
  }
  const stopLine = new THREE.Mesh(new THREE.PlaneGeometry(road.w * 0.86, 0.2), white);
  stopLine.rotation.x = -Math.PI / 2;
  stopLine.rotation.z = -sample.yaw;
  stopLine.position.set(sample.x + Math.sin(sample.yaw) * 3.0, 0.132, sample.z + Math.cos(sample.yaw) * 3.0);
  group.add(stopLine);
}

function createStreetSigns(parent, roads, propColliders) {
  const named = [];
  const seen = new Set();
  for (const road of roads) {
    if (!road.n || seen.has(road.n) || road.c < 2) continue;
    seen.add(road.n);
    named.push(road);
  }
  named.sort((a, b) => b.c - a.c || polylineLength(b.p) - polylineLength(a.p));
  const signs = named.slice(0, 56);
  if (!signs.length) return;
  const cols = 4;
  const rows = 16;
  const cellW = 512;
  const cellH = 64;
  const { canvas, ctx } = makeCanvas(cols * cellW, rows * cellH);
  ctx.fillStyle = '#123a35';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < signs.length; i += 1) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = col * cellW;
    const y = row * cellH;
    ctx.fillStyle = i % 3 === 0 ? '#134f43' : '#155f50';
    ctx.fillRect(x + 2, y + 2, cellW - 4, cellH - 4);
    ctx.strokeStyle = 'rgba(242,239,218,0.92)';
    ctx.lineWidth = 3;
    ctx.strokeRect(x + 6, y + 6, cellW - 12, cellH - 12);
    ctx.fillStyle = '#f4f1dc';
    ctx.font = '700 27px "Arial Narrow", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(signs[i].n.toUpperCase().slice(0, 26), x + cellW * 0.5, y + cellH * 0.52);
  }
  const texture = canvasTexture(canvas, { anisotropy: 16 });
  const signMat = cachedMaterial('osmStreetSignAtlas', () => new THREE.MeshStandardMaterial({
    map: texture,
    roughness: 0.58,
    metalness: 0.04,
    side: THREE.DoubleSide,
  }));
  const group = new THREE.Group();
  parent.add(group);
  signs.forEach((road, index) => {
    const length = polylineLength(road.p);
    const sample = samplePolyline(road.p, Math.min(length * 0.54, length - 4));
    const nx = Math.cos(sample.yaw);
    const nz = -Math.sin(sample.yaw);
    const side = index % 2 === 0 ? 1 : -1;
    const x = sample.x + nx * side * (road.w * 0.5 + 4.9);
    const z = sample.z + nz * side * (road.w * 0.5 + 4.9);
    if (!isRoadClear(roads, x, z, 0.9)) return;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.06, 3.0, 7), MAT.pole());
    pole.position.set(x, 1.5, z);
    group.add(pole);
    const geo = new THREE.PlaneGeometry(2.45, 0.42);
    const uv = geo.attributes.uv;
    const col = index % cols;
    const row = Math.floor(index / cols);
    const u0 = col / cols;
    const u1 = (col + 1) / cols;
    const v1 = 1 - row / rows;
    const v0 = 1 - (row + 1) / rows;
    const uvArray = uv.array;
    for (let i = 0; i < uvArray.length; i += 2) {
      uvArray[i] = u0 + uvArray[i] * (u1 - u0);
      uvArray[i + 1] = v0 + uvArray[i + 1] * (v1 - v0);
    }
    uv.needsUpdate = true;
    const sign = new THREE.Mesh(geo, signMat);
    sign.position.set(x, 3.02, z);
    sign.rotation.y = sample.yaw + Math.PI / 2;
    group.add(sign);
    propColliders.push({ minX: x - 0.16, maxX: x + 0.16, minZ: z - 0.16, maxZ: z + 0.16, height: 3.3 });
  });
  mergeStaticGroup(group);
}


function createTransitShelters(parent, roads, propColliders) {
  const frameMat = cachedMaterial('transitShelterFrame', () => new THREE.MeshStandardMaterial({ color: 0x202a30, roughness: 0.42, metalness: 0.58 }));
  const roofMat = cachedMaterial('transitShelterRoof', () => new THREE.MeshStandardMaterial({ color: 0xd9ddd8, roughness: 0.62, metalness: 0.18 }));
  const glassMat = cachedMaterial('transitShelterGlass', () => new THREE.MeshPhysicalMaterial({
    color: 0x8fb6bd,
    roughness: 0.14,
    metalness: 0.08,
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
    side: THREE.DoubleSide,
  }));
  const screenMat = cachedMaterial('transitShelterScreen', () => new THREE.MeshStandardMaterial({
    color: 0xe9c477,
    emissive: 0xff9948,
    emissiveIntensity: 1.35,
    roughness: 0.35,
  }));
  const seatMat = cachedMaterial('transitShelterSeat', () => new THREE.MeshStandardMaterial({ color: 0x7d553c, roughness: 0.78 }));
  const candidates = roads
    .filter((road) => road.c >= 4 && polylineLength(road.p) > 150)
    .sort((a, b) => polylineLength(b.p) - polylineLength(a.p));
  let count = 0;
  for (const road of candidates) {
    const length = polylineLength(road.p);
    for (let distance = 72; distance < length - 60 && count < 14; distance += 285) {
      const sample = samplePolyline(road.p, distance);
      const nx = Math.cos(sample.yaw);
      const nz = -Math.sin(sample.yaw);
      const side = count % 2 ? 1 : -1;
      const x = sample.x + nx * side * (road.w * 0.5 + 2.5);
      const z = sample.z + nz * side * (road.w * 0.5 + 2.5);
      if (!isRoadClear(roads, x, z, 2.2)) continue;
      const group = new THREE.Group();
      group.position.set(x, 0.16, z);
      group.rotation.y = sample.yaw;
      const addBox = (sx, sy, sz, material, px, py, pz) => {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), material);
        mesh.position.set(px, py, pz);
        group.add(mesh);
      };
      addBox(4.2, 0.14, 1.48, roofMat, 0, 2.72, 0);
      for (const px of [-1.9, 1.9]) {
        for (const pz of [-0.58, 0.58]) addBox(0.1, 2.5, 0.1, frameMat, px, 1.38, pz);
      }
      addBox(4.0, 1.9, 0.045, glassMat, 0, 1.55, -0.58);
      addBox(0.045, 1.9, 1.12, glassMat, -1.92, 1.55, 0);
      addBox(0.045, 1.9, 1.12, glassMat, 1.92, 1.55, 0);
      addBox(2.9, 0.14, 0.58, seatMat, 0, 0.62, -0.27);
      for (const px of [-1.15, 1.15]) addBox(0.08, 0.48, 0.08, frameMat, px, 0.35, -0.27);
      const screen = new THREE.Mesh(new THREE.PlaneGeometry(1.35, 0.72), screenMat);
      screen.position.set(1.35, 1.88, -0.62);
      screen.rotation.y = Math.PI;
      group.add(screen);
      const routeMarker = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 2.8, 10), frameMat);
      routeMarker.position.set(-2.45, 1.4, 0);
      group.add(routeMarker);
      const routeLamp = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 7), screenMat);
      routeLamp.position.set(-2.45, 2.88, 0);
      group.add(routeLamp);
      parent.add(group);
      const c = Math.cos(sample.yaw);
      const sn = Math.sin(sample.yaw);
      const halfX = Math.abs(c) * 2.15 + Math.abs(sn) * 0.75;
      const halfZ = Math.abs(sn) * 2.15 + Math.abs(c) * 0.75;
      propColliders.push({ minX: x - halfX, maxX: x + halfX, minZ: z - halfZ, maxZ: z + halfZ, height: 2.9 });
      count += 1;
    }
  }
  mergeStaticGroup(parent.children[parent.children.length - 1]);
}

function createStreetTrees(parent, roads, propColliders) {
  const trunkMat = cachedMaterial('streetTreeTrunk', () => new THREE.MeshStandardMaterial({ color: 0x6a4c35, roughness: 0.94 }));
  const leafMats = [
    cachedMaterial('streetTreeLeafA', () => new THREE.MeshStandardMaterial({ color: 0x446b45, roughness: 0.96 })),
    cachedMaterial('streetTreeLeafB', () => new THREE.MeshStandardMaterial({ color: 0x5a7c4d, roughness: 0.96 })),
    cachedMaterial('streetTreeLeafC', () => new THREE.MeshStandardMaterial({ color: 0x365b42, roughness: 0.96 })),
  ];
  const canopyGeo = new THREE.IcosahedronGeometry(1, 2);
  const rand = mulberry32(0x7aee5);
  let count = 0;
  for (const road of roads) {
    if (road.c < 2 || road.p.length < 2) continue;
    const length = polylineLength(road.p);
    if (length < 70) continue;
    for (let distance = 26; distance < length - 20; distance += 54) {
      const sample = samplePolyline(road.p, distance);
      const nx = Math.cos(sample.yaw);
      const nz = -Math.sin(sample.yaw);
      const side = count % 2 === 0 ? 1 : -1;
      const x = sample.x + nx * side * (road.w * 0.5 + 5.3);
      const z = sample.z + nz * side * (road.w * 0.5 + 5.3);
      if (!isRoadClear(roads, x, z, 0.9)) continue;
      const group = new THREE.Group();
      group.position.set(x, 0.1, z);
      grand: {
        const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.2, 3.2, 8), trunkMat);
        trunk.position.y = 1.6;
        trunk.rotation.z = (rand() - 0.5) * 0.06;
        trunk.castShadow = true;
        group.add(trunk);
        const clusters = 4 + (count % 3);
        for (let k = 0; k < clusters; k += 1) {
          const canopy = new THREE.Mesh(canopyGeo, leafMats[(count + k) % leafMats.length]);
          const radius = 1.0 + rand() * 0.45;
          canopy.position.set((rand() - 0.5) * 1.4, 3.4 + rand() * 1.4, (rand() - 0.5) * 1.4);
          canopy.scale.set(radius * 1.2, radius * 0.85, radius * 1.1);
          canopy.rotation.y = rand() * Math.PI;
          canopy.castShadow = true;
          group.add(canopy);
        }
      }
      parent.add(group);
      propColliders.push({ minX: x - 0.32, maxX: x + 0.32, minZ: z - 0.32, maxZ: z + 0.32, height: 3.2 });
      count += 1;
      if (count > 92) return;
    }
  }
}

function createTrafficLights(parent, roads, propColliders) {
  const selected = roads.filter((road) => road.c >= 4 && road.p.length >= 2).slice(0, 42);
  const signalSpecs = [];
  for (const road of selected) {
    const length = polylineLength(road.p);
    if (length < 60) continue;
    const sample = samplePolyline(road.p, Math.min(length * 0.55, 120));
    const nx = Math.cos(sample.yaw);
    const nz = -Math.sin(sample.yaw);
    const side = (Number(road.id) || 0) % 2 === 0 ? 1 : -1;
    const poleX = sample.x + nx * side * (road.w * 0.5 + 1.65);
    const poleZ = sample.z + nz * side * (road.w * 0.5 + 1.65);
    if (!isRoadClear(roads, poleX, poleZ, 0.7)) continue;
    const mastYaw = sample.yaw + (side > 0 ? Math.PI : 0);
    const group = new THREE.Group();
    group.position.set(poleX, 0.16, poleZ);
    group.rotation.y = mastYaw;
    parent.add(group);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.11, 5.1, 8), MAT.pole());
    pole.position.y = 2.55;
    group.add(pole);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.11, 0.13), MAT.darkChrome());
    bar.position.set(1.25, 4.8, 0);
    group.add(bar);
    for (let i = 0; i < 3; i += 1) {
      const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.08, 10), i === 0 ? MAT.policeRed() : i === 1 ? MAT.neonAmber() : MAT.policeBlue());
      lens.position.set(0.25 + i * 0.75, 4.73, 0.1);
      lens.rotation.x = Math.PI / 2;
      group.add(lens);
    }
    mergeStaticGroup(group);
    const axis = Math.abs(Math.sin(sample.yaw)) > Math.abs(Math.cos(sample.yaw)) ? 'z' : 'x';
    const lampOffset = new THREE.Vector3(1.25, 4.78, 0.18).applyAxisAngle(new THREE.Vector3(0, 1, 0), mastYaw);
    signalSpecs.push({
      x: poleX + lampOffset.x,
      y: lampOffset.y,
      z: poleZ + lampOffset.z,
      axis,
      intersection: axis === 'z' ? sample.x : sample.z,
    });
    propColliders.push({ minX: poleX - 0.25, maxX: poleX + 0.25, minZ: poleZ - 0.25, maxZ: poleZ + 0.25, height: 5.3 });
  }
  const signalMesh = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.16, 10, 7),
    new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),
    signalSpecs.length,
  );
  signalMesh.name = 'DynamicTrafficSignals';
  signalMesh.userData.noMerge = true;
  signalMesh.frustumCulled = false;
  const dummy = new THREE.Object3D();
  signalSpecs.forEach((signal, index) => {
    dummy.position.set(signal.x, signal.y, signal.z);
    dummy.updateMatrix();
    signalMesh.setMatrixAt(index, dummy.matrix);
    signalMesh.setColorAt(index, new THREE.Color(0xff365d));
  });
  signalMesh.instanceMatrix.needsUpdate = true;
  if (signalMesh.instanceColor) signalMesh.instanceColor.needsUpdate = true;
  parent.add(signalMesh);
  const green = new THREE.Color(0x46ff9c);
  const amber = new THREE.Color(0xffc13d);
  const red = new THREE.Color(0xff365d);
  let lastUpdate = -1;
  return (time) => {
    if (Math.abs(time - lastUpdate) < 0.16) return;
    lastUpdate = time;
    signalSpecs.forEach((signal, index) => {
      const phase = (time + Math.abs(signal.intersection * 0.013)) % 18;
      let color = red;
      if (phase >= 7.5 && phase < 9.5) color = amber;
      else if (phase < 7.5 && signal.axis === 'z') color = green;
      else if (phase >= 9.5 && phase < 16.5 && signal.axis === 'x') color = green;
      signalMesh.setColorAt(index, color);
    });
    if (signalMesh.instanceColor) signalMesh.instanceColor.needsUpdate = true;
  };
}

function createFacadeSignage(parent, candidates) {
  const signMats = [MAT.neonPink(), MAT.neonCyan(), MAT.neonAmber()];
  const bladeWords = ['OCEAN', 'PALMS', 'SUNSET', 'CORAL', 'TIDELINE', 'MARINA', 'BREEZE', 'SUNBURN'];
  const roofWords = ['OCEAN DRIVE', 'COASTLINE 98.6', 'LAST LIGHT', 'PALM CLUB', 'SUNBURN COAST'];
  const group = new THREE.Group();
  group.name = 'FacadeSignageDistrict';
  parent.add(group);

  candidates.slice(0, 20).forEach((candidate, index) => {
    const { footprint, height, seed, lowerHeight } = candidate;
    if (height < 9 || footprint.length < 3) return;
    const buildingName = (candidate.building?.n || '')
      .replace(/\b(hotel|resort|south beach|miami beach)\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toUpperCase()
      .slice(0, 16);
    const bladeText = buildingName.length >= 3 ? buildingName : bladeWords[(seed + index) % bladeWords.length];
    const roofText = buildingName.length >= 3 ? `${buildingName} · OCEAN DRIVE`.slice(0, 24) : roofWords[index % roofWords.length];
    let edgeIndex = 0;
    let edgeLength = 0;
    for (let i = 0; i < footprint.length; i += 1) {
      const a = footprint[i];
      const b = footprint[(i + 1) % footprint.length];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length > edgeLength) { edgeLength = length; edgeIndex = i; }
    }
    if (edgeLength < 5.8) return;
    const a = footprint[edgeIndex];
    const b = footprint[(edgeIndex + 1) % footprint.length];
    const midX = (a[0] + b[0]) * 0.5;
    const midZ = (a[1] + b[1]) * 0.5;
    const nx = (b[1] - a[1]) / edgeLength;
    const nz = -(b[0] - a[0]) / edgeLength;
    const facing = Math.atan2(nx, nz);
    const signFrame = signMats[(seed + index) % signMats.length];

    if (index < 13) {
      const signHeight = Math.min(5.8, Math.max(3.2, height - lowerHeight - 2.2));
      const blade = new THREE.Group();
      blade.position.set(midX + nx * 0.34, Math.max(lowerHeight + 2.7, Math.min(height - signHeight * 0.5 - 1.0, 8.2)), midZ + nz * 0.34);
      blade.rotation.y = facing;
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.35, signHeight), createSignMaterial(bladeText, index % 2 ? '#6f9b91' : '#b76e5b'));
      blade.add(sign);
      for (const x of [-0.72, 0.72]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(0.055, signHeight + 0.24, 0.08), signFrame);
        rail.position.set(x, 0, 0.035);
        blade.add(rail);
      }
      for (const y of [-signHeight * 0.5 - 0.09, signHeight * 0.5 + 0.09]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.055, 0.08), signFrame);
        rail.position.set(0, y, 0.035);
        blade.add(rail);
      }
      group.add(blade);
    }

    if (index < roofWords.length && height > 22) {
      const roof = new THREE.Group();
      roof.position.set(midX + nx * 0.3, height + 4.2 + (seed % 3) * 0.7, midZ + nz * 0.3);
      roof.rotation.y = facing;
      const billboard = new THREE.Mesh(new THREE.PlaneGeometry(10.5, 3.1), createSignMaterial(roofText, index % 2 ? '#6f9b91' : '#b76e5b'));
      billboard.userData.noMerge = true;
      roof.add(billboard);
      const bottomRail = new THREE.Mesh(new THREE.BoxGeometry(10.9, 0.07, 0.1), signFrame);
      bottomRail.position.set(0, -1.64, 0.02);
      roof.add(bottomRail);
      const topRail = bottomRail.clone();
      topRail.position.y = 1.64;
      roof.add(topRail);
      for (const x of [-5.32, 5.32]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(0.07, 3.28, 0.1), signFrame);
        rail.position.set(x, 0, 0.02);
        roof.add(rail);
      }
      group.add(roof);
    }
  });
}

function createOceanDriveSignage(parent) {
  const group = new THREE.Group();
  group.name = 'OceanDriveSignage';
  parent.add(group);
  const entries = [
    { x: 574.65, z: 13.2, text: 'CARDOZO', color: '#c66d5d', frameMaterial: MAT.neonPink(), height: 5.2 },
    { x: 574.65, z: -13.0, text: 'CAVALIER', color: '#6f9b91', frameMaterial: MAT.neonCyan(), height: 4.6 },
    { x: 574.65, z: 56.8, text: 'CARLYLE', color: '#dcb16c', frameMaterial: MAT.neonAmber(), height: 4.2 },
    { x: 574.65, z: -48.0, text: 'OCEAN', color: '#6f9b91', frameMaterial: MAT.neonCyan(), height: 3.8 },
  ];
  for (const entry of entries) {
    const blade = new THREE.Group();
    blade.position.set(entry.x, 7.2, entry.z);
    blade.rotation.y = Math.PI / 2;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.12, entry.height), createSignMaterial(entry.text, entry.color));
    sign.userData.noMerge = true;
    blade.add(sign);
    for (const x of [-0.62, 0.62]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.065, entry.height + 0.22, 0.1), entry.frameMaterial);
      rail.position.set(x, 0, 0.04);
      blade.add(rail);
    }
    for (const y of [-entry.height * 0.5 - 0.08, entry.height * 0.5 + 0.08]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.065, 0.1), entry.frameMaterial);
      rail.position.set(0, y, 0.04);
      blade.add(rail);
    }
    group.add(blade);
  }

  // Warm storefront practicals replace the former continuous neon ribbons.
  const strips = [
    { z: 17, len: 38, y: 3.55, material: MAT.neonPink() },
    { z: -14, len: 30, y: 3.3, material: MAT.neonCyan() },
    { z: 57, len: 23, y: 3.4, material: MAT.neonAmber() },
  ];
  for (const strip of strips) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.075, strip.len), strip.material);
    rail.position.set(574.55, strip.y, strip.z);
    group.add(rail);
    const downlight = new THREE.Mesh(new THREE.PlaneGeometry(2.2, strip.len), new THREE.MeshBasicMaterial({
      color: strip.material.emissive,
      transparent: true,
      opacity: 0.025,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    }));
    downlight.rotation.y = Math.PI / 2;
    downlight.position.set(573.55, 2.5, strip.z);
    group.add(downlight);
  }
}

function createLandmarkDetails(parent, data, propColliders) {
  const building = data.buildings.find((item) => /cardozo hotel/i.test(item.n || ''));
  if (!building) return;
  let points = signedArea(building.p) < 0 ? [...building.p].reverse() : building.p;
  const bounds = polygonBounds(points);
  const center = polygonCenter(points);
  const trim = cachedMaterial('cardozoTrim', () => new THREE.MeshStandardMaterial({ color: 0xf1e8d8, roughness: 0.56 }));
  const cyan = cachedMaterial('cardozoCyan', () => new THREE.MeshStandardMaterial({ color: 0x6f9b91, roughness: 0.58, emissive: 0x254b42, emissiveIntensity: 0.35 }));
  const gold = cachedMaterial('cardozoGold', () => new THREE.MeshStandardMaterial({ color: 0xd3b26b, roughness: 0.34, metalness: 0.48 }));

  // A larger south-facing hotel sign is readable from the starting camera.
  const frontSign = new THREE.Mesh(new THREE.PlaneGeometry(11, 2.5), createSignMaterial('HOTEL CARDOZO', '#b76e5b'));
  frontSign.position.set(center[0], Math.min(building.h - 4, 19.5), bounds.maxZ + 0.22);
  frontSign.rotation.y = 0;
  frontSign.userData.noMerge = true;
  parent.add(frontSign);

  const roofSign = new THREE.Mesh(new THREE.PlaneGeometry(12.5, 2.7), createSignMaterial('CARDOZO', '#6f9b91'));
  roofSign.position.set(center[0], building.h + 2.8, bounds.maxZ + 0.22);
  roofSign.rotation.y = 0;
  roofSign.userData.noMerge = true;
  parent.add(roofSign);
  for (const x of [center[0] - 4.8, center[0] + 4.8]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.1, 3.8, 0.1), gold);
    post.position.set(x, building.h + 0.9, bounds.maxZ + 0.18);
    parent.add(post);
  }

  // Entrance canopy and vertical hotel marquee on the Ocean Drive edge.
  const canopy = new THREE.Mesh(roundedBox(4.6, 0.26, 8.4, 0.12, 2), trim);
  canopy.position.set(bounds.maxX + 1.8, 4.15, center[1]);
  canopy.rotation.y = 0.08;
  canopy.castShadow = true;
  parent.add(canopy);
  const canopyAccent = new THREE.Mesh(roundedBox(4.7, 0.12, 8.6, 0.06, 2), cyan);
  canopyAccent.position.set(bounds.maxX + 1.82, 4.32, center[1]);
  canopyAccent.rotation.y = 0.08;
  parent.add(canopyAccent);
  for (const z of [center[1] - 3.1, center[1] + 3.1]) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 3.8, 10), gold);
    post.position.set(bounds.maxX + 3.35, 2.15, z);
    post.castShadow = true;
    parent.add(post);
    propColliders.push({ minX: bounds.maxX + 3.22, maxX: bounds.maxX + 3.48, minZ: z - 0.14, maxZ: z + 0.14, height: 4.0 });
  }

  const entrance = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.8, 4.8), MAT.windowGlass());
  entrance.position.set(bounds.maxX + 0.12, 1.7, center[1]);
  parent.add(entrance);
  const entranceFrame = new THREE.Mesh(roundedBox(0.16, 3.35, 5.4, 0.08, 2), gold);
  entranceFrame.position.set(bounds.maxX + 0.06, 1.8, center[1]);
  parent.add(entranceFrame);

  for (let i = -2; i <= 2; i += 1) {
    const planter = new THREE.Mesh(roundedBox(0.72, 0.62, 0.72, 0.12, 2), trim);
    planter.position.set(bounds.maxX + 3.7, 0.48, center[1] + i * 1.55);
    planter.castShadow = true;
    parent.add(planter);
    const shrub = new THREE.Mesh(new THREE.SphereGeometry(0.35, 12, 8), cachedMaterial('cardozoShrub', () => new THREE.MeshStandardMaterial({ color: 0x3b684c, roughness: 0.95 })));
    shrub.position.set(bounds.maxX + 3.7, 0.92, center[1] + i * 1.55);
    shrub.scale.set(1.0, 0.75, 1.0);
    parent.add(shrub);
  }
  propColliders.push({ minX: bounds.maxX + 3.2, maxX: bounds.maxX + 4.15, minZ: center[1] - 4.1, maxZ: center[1] + 4.1, height: 1.2 });
}


function signatureSpillGeometry(accent) {
  const geometry = new THREE.PlaneGeometry(2.3, 2.0);
  const color = new THREE.Color(accent);
  const count = geometry.getAttribute('position').count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geometry;
}

function createSignatureHotels(parent, data, propColliders) {
  const signatures = [
    { match: 'Leslie Hotel', label: 'LESLIE', accent: 0xe46f86, trim: 0xf4e7d1, crown: 1 },
    { match: 'Cavalier Hotel', label: 'CAVALIER', accent: 0x4bb9b2, trim: 0xf0dfc3, crown: 0 },
    { match: 'The Carlyle', label: 'CARLYLE', accent: 0xe0bd71, trim: 0xf3ead8, crown: 0 },
    { match: 'The Clifton', label: 'CLIFTON', accent: 0x6ab8c1, trim: 0xefe6d5, crown: 3 },
    { match: 'The Shepley', label: 'SHEPLEY', accent: 0xc98669, trim: 0xeee2d0, crown: 2 },
    { match: 'Beach Plaza Hotel', label: 'BEACH PLAZA', accent: 0x5f9eb2, trim: 0xf1e8d9, crown: 1 },
    { match: 'Marriott Vacation Club Pulse', label: 'PULSE', accent: 0xd8a64d, trim: 0xefe4cf, crown: 3 },
    { match: 'Penguin Hotel', label: 'PENGUIN', accent: 0x2e9399, trim: 0xf1eadb, crown: 2 },
    { match: 'McAlpin Hotel', label: 'McALPIN', accent: 0xd7666f, trim: 0xf0d4b4, crown: 3 },
    { match: 'Hotel Victor', label: 'VICTOR', accent: 0xd5a74e, trim: 0xf3eadb, crown: 0 },
    { match: 'The Kent Hotel', label: 'KENT', accent: 0x7b9b70, trim: 0xeadfc8, crown: 0 },
    { match: 'The President Hotel', label: 'PRESIDENT', accent: 0x6c9fb9, trim: 0xe9e3d4, crown: 2 },
  ];
  for (const signature of signatures) {
    const building = data.buildings.find((item) => (item.n || '').toLowerCase().includes(signature.match.toLowerCase()));
    if (!building || building.p.length < 3) continue;
    const footprint = signedArea(building.p) < 0 ? [...building.p].reverse() : building.p;
    const bounds = polygonBounds(footprint);
    const center = polygonCenter(footprint);
    const height = clamp(building.h || 18, 8, 70);
    const accent = cachedMaterial(`signatureHotelAccent:${signature.accent}`, () => new THREE.MeshStandardMaterial({
      color: signature.accent,
      roughness: 0.42,
      metalness: 0.16,
      emissive: signature.accent,
      emissiveIntensity: 0.15,
    }));
    const trim = cachedMaterial(`signatureHotelTrim:${signature.trim}`, () => new THREE.MeshStandardMaterial({
      color: signature.trim,
      roughness: 0.68,
      metalness: 0.02,
    }));
    const storefrontGlass = cachedMaterial('signatureStorefrontGlass', () => new THREE.MeshStandardMaterial({
      color: 0x59462f,
      emissive: 0xffb45f,
      emissiveIntensity: 1.15,
      roughness: 0.24,
      metalness: 0.05,
    }));
    const eastX = bounds.maxX;
    const span = Math.min(11.5, Math.max(7, bounds.maxZ - bounds.minZ - 1.5));

    // A deep entrance awning gives each hotel a distinct address from the road.
    const canopy = new THREE.Mesh(roundedBox(2.6, 0.22, span * 0.62, 0.09, 2), accent);
    canopy.position.set(eastX + 1.22, 4.1, center[1]);
    parent.add(canopy);
    const canopyLip = new THREE.Mesh(roundedBox(2.7, 0.1, span * 0.64, 0.04, 2), trim);
    canopyLip.position.set(eastX + 1.24, 4.28, center[1]);
    parent.add(canopyLip);
    for (const z of [center[1] - span * 0.26, center[1] + span * 0.26]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.085, 3.92, 10), trim);
      post.position.set(eastX + 2.3, 2.18, z);
      parent.add(post);
      propColliders.push({ minX: eastX + 2.2, maxX: eastX + 2.4, minZ: z - 0.12, maxZ: z + 0.12, height: 4.0 });
    }

    const sign = new THREE.Mesh(new THREE.PlaneGeometry(Math.min(8.8, span * 0.72), 1.9), createSignMaterial(signature.label, `#${new THREE.Color(signature.accent).getHexString()}`));
    sign.position.set(eastX + 0.14, Math.min(height - 2.8, 13.6), center[1]);
    sign.rotation.y = Math.PI / 2;
    sign.userData.noMerge = true;
    parent.add(sign);

    // Three lit storefront bays turn the base from a painted wall into a
    // readable street edge. Frames, glass, awnings and spill pools use the same
    // geometry that is later merged into the district batch.
    const storefrontZ = [-0.29, 0, 0.29].map((offset) => center[1] + offset * span);
    const spillMaterial = cachedMaterial('signatureSpillPool', () => new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      opacity: 0.075,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    }));
    for (let bay = 0; bay < storefrontZ.length; bay += 1) {
      const z = storefrontZ[bay];
      const glass = new THREE.Mesh(new THREE.BoxGeometry(0.07, 1.92, 1.56), storefrontGlass);
      glass.position.set(eastX + 0.17, 1.5, z);
      parent.add(glass);
      for (const dz of [-0.82, 0.82]) {
        const frame = new THREE.Mesh(new THREE.BoxGeometry(0.13, 2.16, 0.075), trim);
        frame.position.set(eastX + 0.24, 1.56, z + dz);
        parent.add(frame);
      }
      for (const y of [0.44, 2.55]) {
        const frame = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.075, 1.72), trim);
        frame.position.set(eastX + 0.24, y, z);
        parent.add(frame);
      }
      const awning = new THREE.Mesh(roundedBox(1.58, 0.09, 1.92, 0.055, 2), accent);
      awning.position.set(eastX + 0.9, 3.02, z);
      awning.rotation.z = -0.12;
      parent.add(awning);
      const lip = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.18, 1.98), trim);
      lip.position.set(eastX + 1.64, 2.88, z);
      parent.add(lip);
      const spill = new THREE.Mesh(signatureSpillGeometry(signature.accent), spillMaterial);
      spill.rotation.x = -Math.PI / 2;
      spill.position.set(eastX + 1.3, 0.157, z);
      spill.renderOrder = 2;
      parent.add(spill);
      if (bay === 1) {
        for (const sx of [-1, 1]) {
          const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.12, 10, 7), storefrontGlass);
          lamp.position.set(eastX + 0.28, 3.28, center[1] + sx * 0.58);
          parent.add(lamp);
        }
      }
    }

    // Unique facade rhythm: alternating vertical fins, balcony bands and a
    // crown silhouette for each of the named hotels.
    const finY = Math.min(height - 4.5, 18);
    for (let i = -3; i <= 3; i += 1) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.18, finY, 0.42), accent);
      fin.position.set(eastX + 0.2, 4.35 + finY * 0.5, center[1] + i * span * 0.12);
      parent.add(fin);
    }
    for (let floor = 0; floor < Math.min(4, Math.floor((height - 6) / 3.1)); floor += 1) {
      const y = 6.3 + floor * 3.1;
      const ledge = new THREE.Mesh(roundedBox(0.82, 0.1, span * 0.72, 0.035, 2), trim);
      ledge.position.set(eastX + 0.42, y, center[1]);
      parent.add(ledge);
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.52, span * 0.68), accent);
      rail.position.set(eastX + 0.8, y + 0.28, center[1]);
      parent.add(rail);
    }

    if (signature.crown === 0) {
      const crown = new THREE.Mesh(roundedBox(3.2, 2.2, 2.2, 0.16, 2), trim);
      crown.position.set(center[0], height + 1.1, center[1]);
      parent.add(crown);
      const cap = new THREE.Mesh(roundedBox(2.1, 0.55, 1.4, 0.12, 2), accent);
      cap.position.set(center[0], height + 2.45, center[1]);
      parent.add(cap);
    } else if (signature.crown === 1) {
      const crown = new THREE.Mesh(new THREE.CylinderGeometry(1.35, 1.65, 2.2, 8), accent);
      crown.position.set(center[0], height + 1.1, center[1]);
      parent.add(crown);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 1.35, 1.0, 8), trim);
      cap.position.set(center[0], height + 2.7, center[1]);
      parent.add(cap);
    } else if (signature.crown === 2) {
      for (const offset of [-1.2, 0, 1.2]) {
        const fin = new THREE.Mesh(roundedBox(0.46, 2.8 + Math.abs(offset) * 0.35, 2.1, 0.08, 2), offset === 0 ? accent : trim);
        fin.position.set(center[0] + offset * 2.0, height + 1.4, center[1]);
        parent.add(fin);
      }
    } else {
      const frame = new THREE.Group();
      for (const x of [-1.6, 1.6]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.17, 3.0, 0.17), trim);
        post.position.set(center[0] + x, height + 1.5, center[1]);
        frame.add(post);
      }
      const roofSign = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 0.9), createSignMaterial(signature.label, `#${new THREE.Color(signature.accent).getHexString()}`));
      roofSign.position.set(center[0], height + 2.9, center[1] + 0.06);
      roofSign.userData.noMerge = true;
      frame.add(roofSign);
      parent.add(frame);
    }
  }
}

function createBeachfront(parent, propColliders) {
  const wood = cachedMaterial('beachBoardwalkWood', () => new THREE.MeshStandardMaterial({ color: 0x9a7958, roughness: 0.9 }));
  const woodDark = cachedMaterial('beachBoardwalkDark', () => new THREE.MeshStandardMaterial({ color: 0x604b39, roughness: 0.92 }));
  const umbrellaColors = [0xdf5c72, 0x35a39d, 0xf0c45d, 0x6c8ed1, 0xe18155, 0x7f6bb1];
  const umbrellaMats = umbrellaColors.map((color, index) => cachedMaterial(`beachUmbrella:${index}`, () => new THREE.MeshStandardMaterial({ color, roughness: 0.62, side: THREE.DoubleSide })));
  const towelMats = [0xf0e5cb, 0xf39b9d, 0x73c8c2, 0xe8c66b].map((color, index) => cachedMaterial(`beachTowel:${index}`, () => new THREE.MeshStandardMaterial({ color, roughness: 0.9 })));

  // Atlantic promenade / boardwalk.
  const promenade = new THREE.Mesh(roundedBox(13, 0.24, 1450, 0.22, 2), wood);
  promenade.position.set(776, 0.12, 340);
  promenade.receiveShadow = true;
  parent.add(promenade);
  for (let z = -360; z < 1060; z += 8) {
    const plank = new THREE.Mesh(new THREE.BoxGeometry(12.7, 0.012, 0.08), woodDark);
    plank.position.set(776, 0.25, z);
    parent.add(plank);
  }
  for (const x of [770.2, 781.8]) {
    for (let z = -350; z < 1050; z += 28) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 1.35, 7), MAT.pole());
      post.position.set(x, 0.82, z);
      parent.add(post);
    }
  }

  // Beach umbrellas, towels and loungers make the shoreline readable from the road.
  const rand = mulberry32(0xbeac401);
  for (let z = -220; z < 1030; z += 34) {
    const x = 825 + (rand() - 0.5) * 42;
    const group = new THREE.Group();
    group.position.set(x, 0.03, z + rand() * 8);
    group.rotation.y = rand() * Math.PI * 2;
    parent.add(group);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.055, 2.3, 8), MAT.pole());
    pole.position.y = 1.15;
    group.add(pole);
    const canopy = new THREE.Mesh(new THREE.ConeGeometry(1.72, 0.35, 14, 1, true), umbrellaMats[Math.abs(Math.round(z / 34)) % umbrellaMats.length]);
    canopy.position.y = 2.28;
    canopy.castShadow = true;
    group.add(canopy);
    for (const side of [-1, 1]) {
      const towel = new THREE.Mesh(roundedBox(0.76, 0.035, 1.9, 0.08, 2), towelMats[Math.abs(Math.round(z / 34) + (side > 0 ? 1 : 0)) % towelMats.length]);
      towel.position.set(side * 1.18, 0.08, 0.3);
      towel.rotation.y = side * 0.12;
      group.add(towel);
    }
    propColliders.push({ minX: x - 0.2, maxX: x + 0.2, minZ: group.position.z - 0.2, maxZ: group.position.z + 0.2, height: 2.4 });
  }

  // Lifeguard towers.
  for (let i = 0; i < 4; i += 1) {
    const z = -260 + i * 350;
    const group = new THREE.Group();
    group.position.set(930, 0.02, z);
    parent.add(group);
    const hutMat = cachedMaterial(`beachHut:${i % 2}`, () => new THREE.MeshStandardMaterial({ color: i % 2 ? 0x68b9b6 : 0xe27a78, roughness: 0.72 }));
    const deckMat = cachedMaterial('beachHutDeck', () => new THREE.MeshStandardMaterial({ color: 0xd7bf96, roughness: 0.88 }));
    for (const dx of [-1.7, 1.7]) {
      for (const dz of [-1.4, 1.4]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 2.5, 8), MAT.pole());
        post.position.set(dx, 1.25, dz);
        group.add(post);
      }
    }
    const deck = new THREE.Mesh(roundedBox(4.2, 0.2, 3.6, 0.08, 2), deckMat);
    deck.position.y = 2.45;
    group.add(deck);
    const hut = new THREE.Mesh(roundedBox(3.3, 2.15, 2.8, 0.12, 2), hutMat);
    hut.position.y = 3.63;
    hut.castShadow = true;
    group.add(hut);
    const window = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.72, 0.05), MAT.windowGlass());
    window.position.set(0, 3.72, 1.43);
    group.add(window);
    const roof = new THREE.Mesh(roundedBox(3.9, 0.18, 3.4, 0.06, 2), cachedMaterial('beachHutRoof', () => new THREE.MeshStandardMaterial({ color: 0xe2d8c6, roughness: 0.8 })));
    roof.position.y = 4.84;
    group.add(roof);
    propColliders.push({ minX: 928, maxX: 932, minZ: z - 2.2, maxZ: z + 2.2, height: 5.2 });
  }

  // Dune grass silhouettes along the sand edge.
  const duneMat = cachedMaterial('beachDuneGrass', () => new THREE.MeshStandardMaterial({ color: 0x7b8454, roughness: 0.96, side: THREE.DoubleSide }));
  const duneGeo = new THREE.PlaneGeometry(0.12, 1.5);
  for (let i = 0; i < 130; i += 1) {
    const z = -300 + rand() * 1350;
    const x = 800 + rand() * 55;
    const tuft = new THREE.Mesh(duneGeo, duneMat);
    tuft.position.set(x, 0.72, z);
    tuft.rotation.y = rand() * Math.PI;
    tuft.scale.set(1, 0.65 + rand() * 0.8, 1);
    parent.add(tuft);
  }

  const foam = new THREE.Mesh(
    new THREE.PlaneGeometry(5.5, 1500),
    new THREE.MeshBasicMaterial({ color: 0xe7fff5, transparent: true, opacity: 0.34, depthWrite: false }),
  );
  foam.rotation.x = -Math.PI / 2;
  foam.position.set(1003, -0.02, 330);
  parent.add(foam);
}

const birdDummy = new THREE.Object3D();

function createSeagulls(parent) {
  const vertices = new Float32Array([
    -1.0, 0.0, 0.12, 0.0, 0.08, 0.0, 0.0, 0.0, -0.2,
    0.0, 0.08, 0.0, 1.0, 0.0, 0.12, 0.0, 0.0, -0.2,
  ]);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
  geometry.computeVertexNormals();
  const material = new THREE.MeshBasicMaterial({
    color: 0xfff4df,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.82,
    depthWrite: false,
  });
  const count = 22;
  const birds = new THREE.InstancedMesh(geometry, material, count);
  birds.name = 'SeagullFlock';
  birds.frustumCulled = false;
  birds.renderOrder = 4;
  parent.add(birds);
  const data = [];
  for (let i = 0; i < count; i += 1) {
    data.push({
      centerX: 770 + (i % 4) * 32,
      centerZ: -60 + (i % 7) * 54,
      radius: 18 + (i % 5) * 7,
      speed: 0.12 + (i % 3) * 0.032,
      phase: i * 1.73,
      altitude: 16 + (i % 6) * 3.7,
      scale: 0.55 + (i % 4) * 0.12,
    });
  }
  birds.userData.flock = data;
  return birds;
}

function updateSeagulls(birds, time) {
  const data = birds.userData.flock;
  if (!data) return;
  for (let i = 0; i < data.length; i += 1) {
    const bird = data[i];
    const angle = time * bird.speed + bird.phase;
    birdDummy.position.set(
      bird.centerX + Math.cos(angle) * bird.radius,
      bird.altitude + Math.sin(angle * 1.7) * 2.2,
      bird.centerZ + Math.sin(angle) * bird.radius,
    );
    birdDummy.rotation.set(
      Math.sin(time * 1.8 + bird.phase) * 0.08,
      -angle + Math.PI * 0.5,
      Math.sin(time * 4.8 + bird.phase) * 0.3,
    );
    birdDummy.scale.setScalar(bird.scale * (1 + Math.sin(time * 5.2 + bird.phase) * 0.1));
    birdDummy.updateMatrix();
    birds.setMatrixAt(i, birdDummy.matrix);
  }
  birds.instanceMatrix.needsUpdate = true;
}

function createTrafficRoutes(roads) {
  // Keep the complete drivable network available for ambient streaming. The
  // old 16-longest-road set made every off-camera district look abandoned.
  const usable = roads.filter((road) => road.c >= 3 && polylineLength(road.p) > 55);
  return usable.map((road) => ({
    id: road.id,
    name: road.n,
    width: road.w,
    points: road.p,
    length: polylineLength(road.p),
    class: road.c,
  }));
}

function createWalkRoutes(roads) {
  const usable = roads.filter((road) => road.c >= 2 && polylineLength(road.p) > 35);
  const routes = [];
  for (const road of usable) {
    const side = road.id % 2 === 0 ? 1 : -1;
    const path = offsetPolyline(road.p, side * (road.w * 0.5 + 4.7));
    routes.push({
      points: path,
      pingpong: true,
      roadName: road.n,
      length: polylineLength(path),
      class: road.c,
    });
  }
  const crossings = [];
  const crossingRoads = usable
    .map((road) => ({ road, length: polylineLength(road.p) }))
    .filter(({ length }) => length > 70)
    .slice(0, 18);
  for (const { road, length } of crossingRoads) {
    const sample = samplePolyline(road.p, length * 0.52);
    const half = road.w * 0.5 + 4.8;
    const nx = Math.cos(sample.yaw);
    const nz = -Math.sin(sample.yaw);
    const points = [
      [sample.x + nx * half, sample.z + nz * half],
      [sample.x - nx * half, sample.z - nz * half],
    ];
    crossings.push({
      points,
      pingpong: true,
      roadName: road.n,
      length: half * 2,
      class: road.c,
      crossing: true,
      signalAxis: Math.abs(Math.sin(sample.yaw)) > Math.abs(Math.cos(sample.yaw)) ? 'z' : 'x',
      intersection: Math.abs(Math.sin(sample.yaw)) > Math.abs(Math.cos(sample.yaw)) ? sample.x : sample.z,
    });
  }
  return [...crossings, ...routes];
}

function createParkingSpots(roads, mapBlocks) {
  const spots = [];
  const candidates = roads.filter((road) => road.c >= 2 && polylineLength(road.p) > 40);
  const selected = [];
  const targetCount = Math.min(90, candidates.length);
  for (let i = 0; i < targetCount; i += 1) {
    const index = Math.floor(i * candidates.length / targetCount);
    selected.push(candidates[index]);
  }
  for (let i = 0; i < selected.length && spots.length < 38; i += 1) {
    const road = selected[i];
    const length = polylineLength(road.p);
    const distance = length * (0.25 + ((i * 37) % 50) / 100);
    const sample = samplePolyline(road.p, distance);
    const nx = Math.cos(sample.yaw);
    const nz = -Math.sin(sample.yaw);
    const side = i % 2 === 0 ? 1 : -1;
    const x = sample.x + nx * side * (road.w * 0.5 + 1.45);
    const z = sample.z + nz * side * (road.w * 0.5 + 1.45);
    if (mapBlocks.some((block) => x > block.minX - 1 && x < block.maxX + 1 && z > block.minZ - 1 && z < block.maxZ + 1)) continue;
    spots.push({ x, z, yaw: sample.yaw + (side > 0 ? Math.PI / 2 : -Math.PI / 2) });
  }
  return spots;
}

export async function createRealCity(scene, renderer, options = {}) {
  const loader = new THREE.TextureLoader();
  const base = `${import.meta.env.BASE_URL}assets/textures`;
  const assets = [
    loadTexture(loader, `${base}/road/aerial_asphalt_01_diff_1k.jpg`, { color: true }),
    loadTexture(loader, `${base}/road/aerial_asphalt_01_nor_gl_1k.jpg`),
    loadTexture(loader, `${base}/road/aerial_asphalt_01_rough_1k.jpg`),
    loadTexture(loader, `${base}/worn_patterned_pavers_diff_1k.webp`, { color: true }),
    loadTexture(loader, `${base}/worn_patterned_pavers_normal_1k.webp`),
    loadTexture(loader, `${base}/worn_patterned_pavers_rough_1k.webp`),
    loadTexture(loader, `${base}/white_stucco_02_normal_1k.webp`),
    loadTexture(loader, `${base}/white_stucco_02_rough_1k.webp`),
    loadTexture(loader, `${base}/aerial_beach_01_diff_1k.webp`, { color: true, repeat: [5, 50] }),
    loadTexture(loader, `${base}/aerial_beach_01_normal_1k.webp`, { repeat: [5, 50] }),
    loadTexture(loader, `${base}/aerial_beach_01_rough_1k.webp`, { repeat: [5, 50] }),
    loadTexture(loader, `${base}/aerial_grass_rock_diff_1k.webp`, { color: true, repeat: [3, 3] }),
    loadTexture(loader, `${base}/aerial_grass_rock_normal_1k.webp`, { repeat: [3, 3] }),
    loadTexture(loader, `${base}/aerial_grass_rock_rough_1k.webp`, { repeat: [3, 3] }),
    loadCityData(),
  ];
  let completedAssets = 0;
  const onProgress = options.onProgress;
  assets.forEach((asset) => asset.then(
    () => {
      completedAssets += 1;
      onProgress?.(completedAssets, assets.length);
    },
    () => {},
  ));
  const [asphaltDiff, asphaltNormal, asphaltRough, paverDiff, paverNormal, paverRough, stuccoNormal, stuccoRough, sandDiff, sandNormal, sandRough, grassDiff, grassNormal, grassRough, data] = await Promise.all(assets);

  const textures = {
    asphalt: { diffuse: asphaltDiff, normal: asphaltNormal, roughness: asphaltRough },
    pavers: { diffuse: paverDiff, normal: paverNormal, roughness: paverRough },
    sand: { diffuse: sandDiff, normal: sandNormal, roughness: sandRough },
    grass: { diffuse: grassDiff, normal: grassNormal, roughness: grassRough },
  };
  const wallTextures = { normal: stuccoNormal, roughness: stuccoRough };
  const facadeMats = createFacadeMaterials(wallTextures);
  const shopMats = createShopMaterials();
  const roofMat = createRoofMaterial();
  const trimMats = createTrimMaterials();
  const balconyMat = createBalconyMaterial();
  const contactMat = createFacadeContactMaterial();
  const grassMat = surfaceMaterial('osmParkGrass', textures.grass, { color: 0xa8c18d, roughness: 0.98, side: THREE.DoubleSide });

  const root = new THREE.Group();
  root.name = 'SouthBeachOpenStreetMap';
  scene.add(root);
  const sky = makeSky(scene);
  const ocean = makeOcean(scene);
  makeGround(root, textures);
  const { sidewalk, asphalt } = createRoadNetwork(root, data.roads, textures);
  const roadPuddles = createRoadPuddles(root, data.roads);

  const colliders = [];
  const propColliders = [];
  const mapBlocks = [];
  const signCandidates = [];
  const awningMats = createAwningMaterials();
  const batch = new StaticBatch(420);
  for (const building of data.buildings) {
    addBuildingBatches(batch, building, facadeMats, shopMats, roofMat, trimMats, awningMats, balconyMat, contactMat, colliders, mapBlocks, signCandidates);
  }
  batch.build(root);
  const signMeshes = [];
  const seenNames = new Set();
  signCandidates.sort((a, b) => {
    const da = Math.min(...a.footprint.map(([x, z]) => Math.hypot(x - 582.4, z - 29)));
    const db = Math.min(...b.footprint.map(([x, z]) => Math.hypot(x - 582.4, z - 29)));
    const priorityA = a.type.includes('hotel') ? 0 : 1;
    const priorityB = b.type.includes('hotel') ? 0 : 1;
    return priorityA - priorityB || da - db;
  });
  for (const candidate of signCandidates) {
    if (signMeshes.length >= 30) break;
    if (!candidate.building.n || seenNames.has(candidate.building.n)) continue;
    seenNames.add(candidate.building.n);
    const { building, footprint, height, lowerHeight, seed } = candidate;
    let edgeIndex = 0;
    let edgeLength = 0;
    for (let i = 0; i < footprint.length; i += 1) {
      const a = footprint[i];
      const b = footprint[(i + 1) % footprint.length];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length > edgeLength) { edgeLength = length; edgeIndex = i; }
    }
    if (edgeLength < 7) continue;
    const a = footprint[edgeIndex];
    const b = footprint[(edgeIndex + 1) % footprint.length];
    const midX = (a[0] + b[0]) * 0.5;
    const midZ = (a[1] + b[1]) * 0.5;
    const nx = (b[1] - a[1]) / edgeLength;
    const nz = -(b[0] - a[0]) / edgeLength;
    const signMat = createSignMaterial(building.n, seed % 2 ? '#b76e5b' : '#6f9b91');
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(Math.min(12, edgeLength * 0.72), 2.8), signMat);
    mesh.position.set(midX + nx * 0.2, Math.max(5.4, Math.min(height - 2.2, lowerHeight + 2.6)), midZ + nz * 0.2);
    mesh.rotation.y = Math.atan2(nx, nz);
    mesh.userData.noMerge = true;
    signMeshes.push(mesh);
  }
  signMeshes.forEach((mesh) => root.add(mesh));
  createFacadeSignage(root, signCandidates);
  createOceanDriveSignage(root);

  for (const park of data.parks) {
    addPark(root, park, grassMat, sidewalk, colliders, propColliders, []);
  }

  const palmSpecs = [];
  const rand = mulberry32(0xbadc0de);
  for (const park of data.parks) {
    const bounds = polygonBounds(park.p);
    const count = Math.min(32, Math.max(8, Math.floor((bounds.maxX - bounds.minX + bounds.maxZ - bounds.minZ) / 24)));
    for (let i = 0; i < count; i += 1) {
      palmSpecs.push({
        x: bounds.minX + 5 + rand() * Math.max(1, bounds.maxX - bounds.minX - 10),
        z: bounds.minZ + 5 + rand() * Math.max(1, bounds.maxZ - bounds.minZ - 10),
        seed: 3000 + i + Number(park.id) % 1000,
        scale: 0.75 + rand() * 0.4,
      });
    }
  }
  // Ocean Drive / Lummus Park palm line.
  for (let z = -250; z < 1060; z += 23) {
    palmSpecs.push({ x: 730 - ((z + 300) / 1400) * 75 + rand() * 10, z, seed: 9000 + Math.round(z), scale: 0.82 + rand() * 0.36 });
  }
  for (const palm of palmSpecs) {
    createPalm(root, palm.x, palm.z, palm.seed, palm.scale);
    propColliders.push({ minX: palm.x - 0.5, maxX: palm.x + 0.5, minZ: palm.z - 0.5, maxZ: palm.z + 0.5, height: 6 });
  }

  createLandmarkDetails(root, data, propColliders);
  createSignatureHotels(root, data, propColliders);
  createHeroHotelDetails(root, data, propColliders);
  createStreetDressing(root, data, propColliders);
  createModularIntersections(root, data, propColliders);
  createRooftopSkylinePass(root, data);
  createBeachfront(root, propColliders);
  const seagulls = createSeagulls(root);
  addStreetFurniture(root, data.roads, propColliders);
  createSidewalkDetails(root, data.roads, propColliders);
  createTransitShelters(root, data.roads, propColliders);
  createStreetTrees(root, data.roads, propColliders);
  createStreetSigns(root, data.roads, propColliders);
  const updateTrafficSignals = createTrafficLights(root, data.roads, propColliders);
  createStreetSurfaceDetails(root, data.roads);
  createPostcardPromenade(root, data, propColliders);
  const removedRoadObstacles = pruneRoadObstacles(propColliders, data.roads);
  const wetReflections = createWetRoadReflections(root, data.roads);

  const trafficRoutes = createTrafficRoutes(data.roads);
  const pedestrianRoutes = createWalkRoutes(data.roads);
  const parkingSpots = createParkingSpots(data.roads, mapBlocks);

  // OSM attribution remains visible in the UI, but this marker is also available
  // for inspectability and future data refresh tooling.
  console.info(`South Beach map: ${data.buildings.length} OSM buildings, ${data.roads.length} road segments, ${removedRoadObstacles} roadblock props removed, data © OpenStreetMap contributors (ODbL).`);

  mergeStaticGroup(root, { chunkSize: 420 });

  const shadowOffset = new THREE.Vector3(-590, 540, -470);
  const shadowFocus = new THREE.Vector3(582.4, 0, 29.0);
  const sunLight = new THREE.DirectionalLight(0xffd0a0, 2.90);
  sunLight.position.copy(shadowFocus).add(shadowOffset);
  sunLight.target.position.copy(shadowFocus);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(4096, 4096);
  sunLight.shadow.camera.left = -250;
  sunLight.shadow.camera.right = 250;
  sunLight.shadow.camera.top = 250;
  sunLight.shadow.camera.bottom = -250;
  sunLight.shadow.camera.near = 10;
  sunLight.shadow.camera.far = 1300;
  sunLight.shadow.bias = -0.00012;
  sunLight.shadow.normalBias = 0.075;
  sunLight.shadow.intensity = 0.52;
  scene.add(sunLight, sunLight.target);
  // Image-based fill and a single sky/ground hemisphere reproduce the old
  // ambient + fill-light look with one fewer per-pixel light loop. That is
  // both cheaper on the GPU and more physically coherent on glossy cars.
  const hemisphereLight = new THREE.HemisphereLight(0xb7c8c6, 0x7c6b58, 1.50);
  scene.add(hemisphereLight);
  const dynamicSunDirection = SUN_DIRECTION.clone();
  const sunLightDirection = SUN_DIRECTION.clone();
  const lastSunLightDirection = new THREE.Vector3(0, 1, 0);

  function setEnvironment(state) {
    if (!state) return;
    const skyUniforms = sky.material.uniforms;
    if (state.skyTop) skyUniforms.topColor.value.copy(state.skyTop);
    if (state.skyMid) skyUniforms.midColor.value.copy(state.skyMid);
    if (state.horizon) skyUniforms.horizonColor.value.copy(state.horizon);
    if (state.sun) skyUniforms.sunColor.value.copy(state.sun);
    if (state.cloud) skyUniforms.cloudColor.value.copy(state.cloud);
    if (Number.isFinite(state.cloudCover)) skyUniforms.cloudCover.value = state.cloudCover;
    if (Number.isFinite(state.rainBlend)) skyUniforms.rainAmount.value = state.rainBlend;
    if (Number.isFinite(state.nightBlend)) skyUniforms.nightAmount.value = state.nightBlend;
    if (state.sunDirection) {
      dynamicSunDirection.copy(state.sunDirection).normalize();
      skyUniforms.sunDirection.value.copy(dynamicSunDirection);
      ocean.material.uniforms.sunDirection.value.copy(dynamicSunDirection);

      // Keep the directional light and the visible sky on the same sun path.
      // Below the horizon, use the opposite moon direction so shadows remain
      // stable instead of illuminating buildings from underneath.
      sunLightDirection.copy(dynamicSunDirection);
      if (sunLightDirection.y < 0.08) {
        sunLightDirection.set(-dynamicSunDirection.x, 0.55, -dynamicSunDirection.z).normalize();
      }
      if (sunLightDirection.dot(lastSunLightDirection) < 0.9995) {
        sunLight.position.copy(shadowFocus).addScaledVector(sunLightDirection, 900);
        sunLight.target.position.copy(shadowFocus);
        sunLight.target.updateMatrixWorld();
        sunLight.updateMatrixWorld();
        lastSunLightDirection.copy(sunLightDirection);
        renderer.shadowMap.needsUpdate = true;
      }
    }
    if (Number.isFinite(state.sunIntensity)) sunLight.intensity = state.sunIntensity;
    if (state.sun) sunLight.color.copy(state.sun);
    if (state.hemiSky) hemisphereLight.color.copy(state.hemiSky);
    if (state.hemiGround) hemisphereLight.groundColor.copy(state.hemiGround);
    if (Number.isFinite(state.hemiIntensity)) hemisphereLight.intensity = state.hemiIntensity;
    if (state.fog) scene.fog?.color.copy(state.fog);
    if (Number.isFinite(state.fogDensity) && scene.fog) scene.fog.density = state.fogDensity;
    if (state.horizon) ocean.material.uniforms.skyTint.value.copy(state.horizon);
    if (state.sun) ocean.material.uniforms.glint.value.copy(state.sun);
    if (Number.isFinite(state.cloudCover)) ocean.material.uniforms.cloudCover.value = state.cloudCover;
    if (Number.isFinite(state.rainBlend)) ocean.material.uniforms.rainAmount.value = state.rainBlend;
    if (Number.isFinite(state.nightBlend)) ocean.material.uniforms.nightAmount.value = state.nightBlend;

    // Road material transitions are intentionally driven by the same weather
    // blend as the sky. This avoids puddles appearing before the rain and keeps
    // clear roads from looking permanently lacquered.
    const rainBlend = clamp(state.rainBlend ?? 0, 0, 1);
    const cloudBlend = clamp(state.cloudBlend ?? 0, 0, 1);
    asphalt.roughness = 0.78 - rainBlend * 0.42;
    asphalt.clearcoat = 0.12 + rainBlend * 0.54;
    asphalt.clearcoatRoughness = 0.30 - rainBlend * 0.14;
    asphalt.envMapIntensity = 0.62 + rainBlend * 0.48;
    roadPuddles.visible = rainBlend > 0.025 || cloudBlend > 0.82;
    if (roadPuddles.userData.material) {
      roadPuddles.userData.material.opacity = 0.035 + rainBlend * 0.32;
      roadPuddles.userData.material.roughness = 0.34 - rainBlend * 0.16;
    }
    wetReflections.visible = rainBlend > 0.02;
    wetReflections.material.opacity = 0.018 + rainBlend * 0.22;
    sunLight.shadow.intensity = 0.52 * (1 - clamp(rainBlend * 0.55, 0, 0.55));
  }

  const mapRoadSegments = [];
  for (const road of data.roads) {
    for (let i = 1; i < road.p.length; i += 1) {
      mapRoadSegments.push({ a: road.p[i - 1], b: road.p[i], w: road.w, c: road.c });
    }
  }

  const spawn = new THREE.Vector3(583.5, 0.16, 38.5);
  const landmark = new THREE.Vector3(536.3, 0.16, -6.5);
  const spawnCar = { x: 587.0, z: 18.5, yaw: Math.PI };
  const bounds = { minX: LAND_MIN_X, maxX: OCEAN_EDGE - 1, minZ: LAND_MIN_Z, maxZ: LAND_MAX_Z };

  function getGroundHeight(x, z) {
    return (x > 720 || z < LAND_MIN_Z || z > LAND_MAX_Z || x < LAND_MIN_X) ? 0.0 : 0.145;
  }

  function nearestStreet(x, z) {
    let best = null;
    let bestDist = Infinity;
    for (const road of data.roads) {
      if (road.c < 1) continue;
      for (let i = 1; i < road.p.length; i += 1) {
        const a = road.p[i - 1];
        const b = road.p[i];
        const dx = b[0] - a[0];
        const dz = b[1] - a[1];
        const lenSq = dx * dx + dz * dz || 1;
        const t = clamp(((x - a[0]) * dx + (z - a[1]) * dz) / lenSq, 0, 1);
        const px = a[0] + dx * t;
        const pz = a[1] + dz * t;
        const dist = (x - px) * (x - px) + (z - pz) * (z - pz);
        if (dist < bestDist) {
          bestDist = dist;
          best = road;
        }
      }
    }
    return best?.n || 'SOUTH BEACH';
  }

  function districtAt(x, z) {
    if (x > 650) return 'LUMMUS PARK';
    if (x > 360) return z > 500 ? 'OCEAN DRIVE' : 'SOUTH BEACH';
    if (z < -900) return 'SOUTH POINTE';
    if (z > 650) return 'COLLINS PARK';
    if (x < -500) return 'WEST AVENUE';
    return 'FLAMINGO';
  }

  return {
    root,
    colliders,
    vehicleColliders: [],
    propColliders,
    removedRoadObstacles,
    collisionBoxes: colliders.map((box) => new THREE.Box3(
      new THREE.Vector3(box.minX, 0, box.minZ),
      new THREE.Vector3(box.maxX, box.height, box.maxZ),
    )),
    mapBlocks,
    blocks: mapBlocks,
    palms: palmSpecs,
    parkingSpots,
    roadCenters: [-900, -720, -540, -360, -180, 0, 180, 360, 540, 720],
    mapRoadSegments,
    trafficRoutes,
    pedestrianRoutes,
    seagulls,
    spawn,
    spawnYaw: Math.PI,
    spawnCar,
    landmarkTarget: landmark,
    waterEdgeX: OCEAN_EDGE,
    sunDirection: dynamicSunDirection,
    bounds,
    osm: data.meta,
    getGroundHeight,
    nearestStreet,
    districtAt,
    setEnvironment,
    update(time, focus) {
      ocean.material.uniforms.time.value = time;
      sky.material.uniforms.time.value = time;
      updateTrafficSignals(time);
      if (wetReflections?.userData.wetTime) wetReflections.userData.wetTime.value = time;
      updatePalmWind(time);
      if (seagulls) updateSeagulls(seagulls, time);
      sky.position.copy(scene.userData.cameraPosition ?? new THREE.Vector3());
      if (focus) {
        const dx = focus.x - shadowFocus.x;
        const dz = focus.z - shadowFocus.z;
        if (dx * dx + dz * dz > 185 * 185) {
          shadowFocus.set(focus.x, 0, focus.z);
          sunLight.position.copy(shadowFocus).addScaledVector(sunLightDirection, 900);
          sunLight.target.position.copy(shadowFocus);
          sunLight.target.updateMatrixWorld();
          sunLight.updateMatrixWorld();
          renderer.shadowMap.needsUpdate = true;
        }
      }
    },
  };
}
