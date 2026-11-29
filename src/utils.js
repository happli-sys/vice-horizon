import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
export const lerp = (a, b, t) => a + (b - a) * t;
export const damp = (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * dt));
export const wrap = (value, min, max) => {
  const span = max - min;
  return ((((value - min) % span) + span) % span) + min;
};
export const shortestAngle = (from, to) => {
  let delta = (to - from + Math.PI) % (Math.PI * 2);
  if (delta < 0) delta += Math.PI * 2;
  return delta - Math.PI;
};
export const dampAngle = (a, b, lambda, dt) => a + shortestAngle(a, b) * (1 - Math.exp(-lambda * dt));
export const randRange = (rng, min, max) => min + rng() * (max - min);
export const choose = (rng, values) => values[Math.floor(rng() * values.length) % values.length];


/**
 * Returns the counter-clockwise convex hull of a 2D footprint. Building
 * collision uses the hull because OBB-vs-polygon SAT requires a convex target;
 * feeding an L-shaped footprint directly can miss shallow wall contacts.
 */
export function convexHull2D(points) {
  if (!Array.isArray(points) || points.length < 3) return [];
  const unique = [...new Map(points.map(([x, z]) => [`${x.toFixed(4)}:${z.toFixed(4)}`, [x, z]])).values()]
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (unique.length < 3) return unique;
  const cross = (origin, a, b) => (a[0] - origin[0]) * (b[1] - origin[1]) - (a[1] - origin[1]) * (b[0] - origin[0]);
  const lower = [];
  for (const point of unique) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) lower.pop();
    lower.push(point);
  }
  const upper = [];
  for (let i = unique.length - 1; i >= 0; i -= 1) {
    const point = unique[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) upper.pop();
    upper.push(point);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

export function mulberry32(seed) {
  return function random() {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function roundedBox(width, height, depth, radius = 0.1, segments = 2) {
  return new RoundedBoxGeometry(width, height, depth, segments, radius);
}

export function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return { canvas, ctx: canvas.getContext('2d') };
}

export function canvasTexture(canvas, options = {}) {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = options.wrapS ?? THREE.ClampToEdgeWrapping;
  texture.wrapT = options.wrapT ?? THREE.ClampToEdgeWrapping;
  texture.anisotropy = options.anisotropy ?? 8;
  texture.needsUpdate = true;
  return texture;
}

export function disposeObject(object) {
  object.traverse((child) => {
    if (child.geometry) child.geometry.dispose();
    if (child.material) {
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      materials.forEach((material) => {
        Object.values(material).forEach((value) => {
          if (value && value.isTexture && !value.userData?.shared) value.dispose();
        });
        material.dispose();
      });
    }
  });
}

export function horizontalDirection(angle, target = new THREE.Vector3()) {
  return target.set(Math.sin(angle), 0, Math.cos(angle));
}

export function circleVsAABB(position, radius, box) {
  const closestX = clamp(position.x, box.minX, box.maxX);
  const closestZ = clamp(position.z, box.minZ, box.maxZ);
  const dx = position.x - closestX;
  const dz = position.z - closestZ;
  const distSq = dx * dx + dz * dz;
  if (distSq >= radius * radius) return false;

  const dist = Math.sqrt(distSq);
  if (dist > 0.0001) {
    const push = radius - dist;
    position.x += (dx / dist) * push;
    position.z += (dz / dist) * push;
  } else {
    const left = Math.abs(position.x - box.minX);
    const right = Math.abs(box.maxX - position.x);
    const top = Math.abs(position.z - box.minZ);
    const bottom = Math.abs(box.maxZ - position.z);
    const smallest = Math.min(left, right, top, bottom);
    if (smallest === left) position.x = box.minX - radius;
    else if (smallest === right) position.x = box.maxX + radius;
    else if (smallest === top) position.z = box.minZ - radius;
    else position.z = box.maxZ + radius;
  }
  return true;
}

export function circleVsPolygon(position, radius, polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) return false;
  let inside = false;
  let nearestDistanceSq = Infinity;
  let nearestX = 0;
  let nearestZ = 0;
  let centroidX = 0;
  let centroidZ = 0;
  for (const [x, z] of polygon) {
    centroidX += x;
    centroidZ += z;
  }
  centroidX /= polygon.length;
  centroidZ /= polygon.length;

  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const xi = polygon[i][0];
    const zi = polygon[i][1];
    const xj = polygon[j][0];
    const zj = polygon[j][1];
    if (((zi > position.z) !== (zj > position.z))
      && (position.x < (xj - xi) * (position.z - zi) / ((zj - zi) || 1e-9) + xi)) {
      inside = !inside;
    }

    const dx = xi - xj;
    const dz = zi - zj;
    const lenSq = dx * dx + dz * dz || 1;
    const t = clamp(((position.x - xj) * dx + (position.z - zj) * dz) / lenSq, 0, 1);
    const px = xj + dx * t;
    const pz = zj + dz * t;
    const ox = position.x - px;
    const oz = position.z - pz;
    const distSq = ox * ox + oz * oz;
    if (distSq < nearestDistanceSq) {
      nearestDistanceSq = distSq;
      nearestX = px;
      nearestZ = pz;
    }
  }

  const distance = Math.sqrt(nearestDistanceSq);
  if (!inside && distance >= radius) return false;

  let nx = position.x - nearestX;
  let nz = position.z - nearestZ;
  let length = Math.hypot(nx, nz);
  if (length < 0.0001) {
    nx = position.x - centroidX;
    nz = position.z - centroidZ;
    length = Math.hypot(nx, nz) || 1;
  }
  nx /= length;
  nz /= length;
  if (inside) {
    nx = -nx;
    nz = -nz;
    const push = radius + distance + 0.002;
    position.x += nx * push;
    position.z += nz * push;
  } else {
    const push = radius - distance + 0.002;
    position.x += nx * push;
    position.z += nz * push;
  }
  return true;
}

export function circleVsOBB(position, radius, centerX, centerZ, halfWidth, halfLength, yaw) {
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const relX = position.x - centerX;
  const relZ = position.z - centerZ;
  const localX = relX * cos - relZ * sin;
  const localZ = relX * sin + relZ * cos;
  const closestX = clamp(localX, -halfWidth, halfWidth);
  const closestZ = clamp(localZ, -halfLength, halfLength);
  const dx = localX - closestX;
  const dz = localZ - closestZ;
  const distSq = dx * dx + dz * dz;
  if (distSq >= radius * radius) return false;

  let normalX = 0;
  let normalZ = 0;
  let push = 0;
  if (distSq > 0.000001) {
    const dist = Math.sqrt(distSq);
    normalX = dx / dist;
    normalZ = dz / dist;
    push = radius - dist;
  } else {
    const toLeft = localX + halfWidth;
    const toRight = halfWidth - localX;
    const toBack = localZ + halfLength;
    const toFront = halfLength - localZ;
    const min = Math.min(toLeft, toRight, toBack, toFront);
    if (min === toLeft) normalX = -1;
    else if (min === toRight) normalX = 1;
    else if (min === toBack) normalZ = -1;
    else normalZ = 1;
    push = radius + min;
  }
  const worldX = normalX * cos + normalZ * sin;
  const worldZ = -normalX * sin + normalZ * cos;
  position.x += worldX * push;
  position.z += worldZ * push;
  return true;
}

export function obbVsAABB(centerX, centerZ, halfWidth, halfLength, yaw, box) {
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const rightX = cos;
  const rightZ = -sin;
  const forwardX = sin;
  const forwardZ = cos;
  const boxCenterX = (box.minX + box.maxX) * 0.5;
  const boxCenterZ = (box.minZ + box.maxZ) * 0.5;
  const boxHalfX = (box.maxX - box.minX) * 0.5;
  const boxHalfZ = (box.maxZ - box.minZ) * 0.5;
  const deltaX = boxCenterX - centerX;
  const deltaZ = boxCenterZ - centerZ;
  const axes = [
    [1, 0],
    [0, 1],
    [rightX, rightZ],
    [forwardX, forwardZ],
  ];
  let minOverlap = Infinity;
  let normalX = 0;
  let normalZ = 0;

  for (const [axisX, axisZ] of axes) {
    const carProjection =
      halfWidth * Math.abs(rightX * axisX + rightZ * axisZ) +
      halfLength * Math.abs(forwardX * axisX + forwardZ * axisZ);
    const boxProjection = boxHalfX * Math.abs(axisX) + boxHalfZ * Math.abs(axisZ);
    const distance = Math.abs(deltaX * axisX + deltaZ * axisZ);
    const overlap = carProjection + boxProjection - distance;
    if (overlap <= 0) return null;
    if (overlap < minOverlap) {
      minOverlap = overlap;
      const sign = deltaX * axisX + deltaZ * axisZ >= 0 ? 1 : -1;
      normalX = axisX * sign;
      normalZ = axisZ * sign;
    }
  }
  return { normalX, normalZ, depth: minOverlap };
}

export function obbVsPolygon(centerX, centerZ, halfWidth, halfLength, yaw, polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) return null;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const axes = [
    [cos, -sin],
    [sin, cos],
  ];
  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const ex = b[0] - a[0];
    const ez = b[1] - a[1];
    const length = Math.hypot(ex, ez);
    if (length > 0.0001) axes.push([-ez / length, ex / length]);
  }

  let minOverlap = Infinity;
  let normalX = 0;
  let normalZ = 0;
  for (const [axisX, axisZ] of axes) {
    const carProjection =
      halfWidth * Math.abs(cos * axisX - sin * axisZ)
      + halfLength * Math.abs(sin * axisX + cos * axisZ);
    let min = Infinity;
    let max = -Infinity;
    for (const [x, z] of polygon) {
      const projection = x * axisX + z * axisZ;
      min = Math.min(min, projection);
      max = Math.max(max, projection);
    }
    const centerProjection = centerX * axisX + centerZ * axisZ;
    const polygonCenterProjection = (min + max) * 0.5;
    const overlap = carProjection + (max - min) * 0.5 - Math.abs(centerProjection - polygonCenterProjection);
    if (overlap <= 0) return null;
    if (overlap < minOverlap) {
      minOverlap = overlap;
      const sign = centerProjection >= polygonCenterProjection ? 1 : -1;
      normalX = axisX * sign;
      normalZ = axisZ * sign;
    }
  }
  return { normalX, normalZ, depth: minOverlap };
}

export function obbVsOBB(a, b) {
  const aCos = Math.cos(a.yaw);
  const aSin = Math.sin(a.yaw);
  const bCos = Math.cos(b.yaw);
  const bSin = Math.sin(b.yaw);
  const axes = [
    [aCos, -aSin],
    [aSin, aCos],
    [bCos, -bSin],
    [bSin, bCos],
  ];
  const deltaX = b.centerX - a.centerX;
  const deltaZ = b.centerZ - a.centerZ;
  let minOverlap = Infinity;
  let normalX = 0;
  let normalZ = 0;

  for (const [axisX, axisZ] of axes) {
    const aProjection =
      a.halfWidth * Math.abs(aCos * axisX - aSin * axisZ) +
      a.halfLength * Math.abs(aSin * axisX + aCos * axisZ);
    const bProjection =
      b.halfWidth * Math.abs(bCos * axisX - bSin * axisZ) +
      b.halfLength * Math.abs(bSin * axisX + bCos * axisZ);
    const distance = Math.abs(deltaX * axisX + deltaZ * axisZ);
    const overlap = aProjection + bProjection - distance;
    if (overlap <= 0) return null;
    if (overlap < minOverlap) {
      minOverlap = overlap;
      const sign = deltaX * axisX + deltaZ * axisZ >= 0 ? 1 : -1;
      normalX = axisX * sign;
      normalZ = axisZ * sign;
    }
  }
  return { normalX, normalZ, depth: minOverlap };
}

export function formatMoney(value) {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(value);
}

export function isMobileInput() {
  const userAgent = navigator.userAgent ?? '';
  const mobileAgent = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(userAgent);
  const mobileClientHint = navigator.userAgentData?.mobile === true;
  const touchPoints = navigator.maxTouchPoints ?? 0;
  const coarsePointer = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  // iPadOS can request the desktop site while still reporting a Macintosh UA.
  // Treat multi-touch Macs as tablets, and use pointer capability for Android
  // tablets / foldables whose UA does not contain a mobile token.
  const tabletDesktopMode = /Macintosh/i.test(userAgent) && touchPoints > 1;
  return Boolean(mobileClientHint || (mobileAgent && touchPoints > 0) || (coarsePointer && touchPoints > 0) || tabletDesktopMode);
}


function collectMeshes(root, recursive) {
  const meshes = [];
  if (recursive) {
    root.traverse((child) => {
      if (child.isMesh && !child.isInstancedMesh && !child.isSkinnedMesh && !child.userData?.noMerge) meshes.push(child);
    });
  } else {
    root.children.forEach((child) => {
      if (child.isMesh && !child.isInstancedMesh && !child.isSkinnedMesh && !child.userData?.noMerge) meshes.push(child);
    });
  }
  return meshes;
}

function mergeMeshes(root, recursive, options = {}) {
  const chunkSize = options.chunkSize ?? 0;
  const vertexColors = Boolean(options.vertexColors);
  root.updateMatrixWorld(true);
  const rootInverse = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const meshes = collectMeshes(root, recursive);
  const buckets = new Map();

  for (const child of meshes) {
    if (!child.material || Array.isArray(child.material)) continue;
    const transform = new THREE.Matrix4().multiplyMatrices(rootInverse, child.matrixWorld);
    let geometry = child.geometry.clone();
    if (geometry.index) geometry = geometry.toNonIndexed();
    geometry.applyMatrix4(transform);

    if (vertexColors) {
      const sourceColor = child.material.color ?? new THREE.Color(0xffffff);
      const count = geometry.getAttribute('position').count;
      const colors = new Float32Array(count * 3);
      for (let i = 0; i < count; i += 1) {
        colors[i * 3] = sourceColor.r;
        colors[i * 3 + 1] = sourceColor.g;
        colors[i * 3 + 2] = sourceColor.b;
      }
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      for (const name of Object.keys(geometry.attributes)) {
        if (!['position', 'normal', 'color'].includes(name)) geometry.deleteAttribute(name);
      }
    }

    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    const worldPosition = new THREE.Vector3().setFromMatrixPosition(child.matrixWorld);
    const chunkKey = chunkSize > 0
      ? `${Math.floor(worldPosition.x / chunkSize)}:${Math.floor(worldPosition.z / chunkSize)}`
      : 'all';
    const materialKey = vertexColors ? 'vertex-color' : child.material.uuid;
    const key = `${materialKey}:${chunkKey}`;
    if (!buckets.has(key)) {
      buckets.set(key, {
        material: vertexColors && options.material ? options.material : child.material,
        meshes: [],
        geometries: [],
        castShadow: false,
        receiveShadow: false,
      });
    }
    const bucket = buckets.get(key);
    bucket.meshes.push(child);
    bucket.geometries.push(geometry);
    bucket.castShadow ||= child.castShadow;
    bucket.receiveShadow ||= child.receiveShadow;
  }

  for (const bucket of buckets.values()) {
    const merged = mergeGeometries(bucket.geometries, false);
    bucket.geometries.forEach((geometry) => geometry.dispose());
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, bucket.material);
    mesh.castShadow = bucket.castShadow && !bucket.material.transparent;
    mesh.receiveShadow = bucket.receiveShadow;
    mesh.frustumCulled = true;
    root.add(mesh);
    bucket.meshes.forEach((source) => source.parent?.remove(source));
  }
}

export function mergeStaticGroup(root, options = {}) {
  mergeMeshes(root, true, options);
}

export function mergeDirectMeshes(root, options = {}) {
  mergeMeshes(root, false, { chunkSize: 0, ...options });
}
