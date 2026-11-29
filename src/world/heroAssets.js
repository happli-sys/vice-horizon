import * as THREE from 'three';
import { roundedBox, mulberry32, makeCanvas, canvasTexture, clamp } from '../utils.js';
import { MAT } from './materials.js';

const materialCache = new Map();
function material(key, factory) {
  if (!materialCache.has(key)) materialCache.set(key, factory());
  return materialCache.get(key);
}

const M = {
  trim: () => material('heroTrim', () => new THREE.MeshStandardMaterial({ color: 0xeee6d6, roughness: 0.62, metalness: 0.02 })),
  brass: () => material('heroBrass', () => new THREE.MeshStandardMaterial({ color: 0xcba76c, roughness: 0.24, metalness: 0.78 })),
  darkMetal: () => material('heroDarkMetal', () => new THREE.MeshStandardMaterial({ color: 0x22272d, roughness: 0.34, metalness: 0.65 })),
  plaster: () => material('heroPlaster', () => new THREE.MeshStandardMaterial({ color: 0xe5dcc9, roughness: 0.91 })),
  terracotta: () => material('heroTerracotta', () => new THREE.MeshStandardMaterial({ color: 0xa9563e, roughness: 0.84 })),
  leaf: () => material('heroLeaf', () => new THREE.MeshStandardMaterial({ color: 0x2f6b45, roughness: 0.94 })),
  leafLight: () => material('heroLeafLight', () => new THREE.MeshStandardMaterial({ color: 0x4e8958, roughness: 0.93 })),
  wood: () => material('heroWood', () => new THREE.MeshStandardMaterial({ color: 0x8b5e3c, roughness: 0.76, metalness: 0.01 })),
  woodDark: () => material('heroWoodDark', () => new THREE.MeshStandardMaterial({ color: 0x563924, roughness: 0.82 })),
  fabricRed: () => material('heroFabricRed', () => new THREE.MeshStandardMaterial({ color: 0x8e243a, roughness: 0.86 })),
  fabricCream: () => material('heroFabricCream', () => new THREE.MeshStandardMaterial({ color: 0xeadbc3, roughness: 0.9 })),
  glass: () => material('heroGlass', () => new THREE.MeshPhysicalMaterial({
    color: 0x8bb6bd,
    roughness: 0.08,
    metalness: 0.05,
    transmission: 0.44,
    transparent: true,
    opacity: 0.62,
    depthWrite: false,
    side: THREE.DoubleSide,
  })),
  warmGlass: () => material('heroWarmGlass', () => new THREE.MeshStandardMaterial({ color: 0x6c522b, emissive: 0xffb75e, emissiveIntensity: 0.75, roughness: 0.22 })),
  concrete: () => material('heroConcrete', () => new THREE.MeshStandardMaterial({ color: 0xafa79a, roughness: 0.94 })),
  curb: () => material('heroCurb', () => new THREE.MeshStandardMaterial({ color: 0xc8c0b1, roughness: 0.9 })),
  tactile: () => material('heroTactile', () => new THREE.MeshStandardMaterial({ color: 0xd7a13b, roughness: 0.8 })),
  roadPaint: () => material('heroRoadPaint', () => new THREE.MeshStandardMaterial({
    color: 0xf0e8d8,
    roughness: 0.6,
    polygonOffset: true,
    polygonOffsetFactor: -8,
    polygonOffsetUnits: -16,
    side: THREE.DoubleSide,
  })),
  neonPink: () => material('heroNeonPink', () => new THREE.MeshStandardMaterial({ color: 0xff5f98, emissive: 0xff245f, emissiveIntensity: 2.4, roughness: 0.32 })),
  neonCyan: () => material('heroNeonCyan', () => new THREE.MeshStandardMaterial({ color: 0x61e8e0, emissive: 0x20b9c6, emissiveIntensity: 2.1, roughness: 0.32 })),
  redPaint: () => material('heroRedPaint', () => new THREE.MeshStandardMaterial({ color: 0xa73148, roughness: 0.46, metalness: 0.22 })),
  bluePaint: () => material('heroBluePaint', () => new THREE.MeshStandardMaterial({ color: 0x356b94, roughness: 0.5, metalness: 0.18 })),
  greenPaint: () => material('heroGreenPaint', () => new THREE.MeshStandardMaterial({ color: 0x397667, roughness: 0.52, metalness: 0.12 })),
};

function cachedColorMaterial(key, color, options = {}) {
  return material(key, () => new THREE.MeshStandardMaterial({
    color,
    roughness: options.roughness ?? 0.58,
    metalness: options.metalness ?? 0.08,
    emissive: options.emissive ?? 0x000000,
    emissiveIntensity: options.emissiveIntensity ?? 0,
  }));
}

function mesh(parent, geometry, mat, x = 0, y = 0, z = 0, rotation = null) {
  const item = new THREE.Mesh(geometry, mat);
  item.position.set(x, y, z);
  if (rotation) item.rotation.set(rotation[0], rotation[1], rotation[2]);
  item.castShadow = true;
  item.receiveShadow = true;
  parent.add(item);
  return item;
}

function box(parent, w, h, d, mat, x, y, z, rotationY = 0) {
  return mesh(parent, new THREE.BoxGeometry(w, h, d), mat, x, y, z, [0, rotationY, 0]);
}

function cylinder(parent, radiusTop, radiusBottom, height, segments, mat, x, y, z, rotation = null) {
  return mesh(parent, new THREE.CylinderGeometry(radiusTop, radiusBottom, height, segments), mat, x, y, z, rotation);
}

function pointDistanceToPolyline(points, x, z) {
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

function clearOfRoads(roads, x, z, clearance = 0.9) {
  for (const road of roads) {
    if (!road.p || road.p.length < 2) continue;
    if (pointDistanceToPolyline(road.p, x, z) < Math.max(2.5, Number(road.w) || 8) * 0.5 + clearance) return false;
  }
  return true;
}

function collider(propColliders, x, z, halfX, halfZ, height) {
  propColliders.push({ minX: x - halfX, maxX: x + halfX, minZ: z - halfZ, maxZ: z + halfZ, height });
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

function polygonBounds(points) {
  const bounds = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (const [x, z] of points) {
    bounds.minX = Math.min(bounds.minX, x);
    bounds.maxX = Math.max(bounds.maxX, x);
    bounds.minZ = Math.min(bounds.minZ, z);
    bounds.maxZ = Math.max(bounds.maxZ, z);
  }
  return bounds;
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

function samplePolyline(points, distance) {
  let remaining = Math.max(0, distance);
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const length = Math.hypot(dx, dz);
    if (remaining <= length || i === points.length - 1) {
      const t = length > 0.0001 ? clamp(remaining / length, 0, 1) : 0;
      return {
        x: a[0] + dx * t,
        z: a[1] + dz * t,
        yaw: Math.atan2(dx, dz),
        dx: dx / (length || 1),
        dz: dz / (length || 1),
      };
    }
    remaining -= length;
  }
  return { x: points[0][0], z: points[0][1], yaw: 0, dx: 0, dz: 1 };
}

function polylineLength(points) {
  let length = 0;
  for (let i = 1; i < points.length; i += 1) {
    length += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  return length;
}

function closestPointOnPolyline(points, x, z) {
  let best = { distance: Infinity, x: points[0]?.[0] ?? x, z: points[0]?.[1] ?? z, yaw: 0 };
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const lengthSq = dx * dx + dz * dz || 1;
    const t = clamp(((x - a[0]) * dx + (z - a[1]) * dz) / lengthSq, 0, 1);
    const px = a[0] + dx * t;
    const pz = a[1] + dz * t;
    const distance = Math.hypot(x - px, z - pz);
    if (distance < best.distance) {
      best = { distance, x: px, z: pz, yaw: Math.atan2(dx, dz) };
    }
  }
  return best;
}

function signMaterial(text, accent = '#ff79a3') {
  const key = `heroSign:${text}:${accent}`;
  return material(key, () => {
    const { canvas, ctx } = makeCanvas(512, 128);
    ctx.clearRect(0, 0, 512, 128);
    ctx.fillStyle = 'rgba(8,7,13,.82)';
    ctx.fillRect(0, 0, 512, 128);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 6;
    ctx.strokeRect(8, 8, 496, 112);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 58px "Arial Narrow", Arial, sans-serif';
    ctx.shadowColor = accent;
    ctx.shadowBlur = 20;
    ctx.fillStyle = '#fff5e8';
    ctx.fillText(text, 256, 67, 452);
    const map = canvasTexture(canvas, { anisotropy: 8 });
    return new THREE.MeshBasicMaterial({ map, transparent: true, toneMapped: false, depthWrite: false });
  });
}

function addPottedPalm(parent, x, z, scale = 1, seed = 0) {
  const rng = mulberry32(0x71a1 + seed * 79);
  const pot = box(parent, 0.64 * scale, 0.62 * scale, 0.64 * scale, M.terracotta(), x, 0.31 * scale, z);
  pot.geometry.translate(0, 0, 0);
  const trunk = cylinder(parent, 0.055 * scale, 0.085 * scale, 1.35 * scale, 7, M.woodDark(), x, 1.18 * scale, z);
  trunk.rotation.z = (rng() - 0.5) * 0.08;
  for (let i = 0; i < 7; i += 1) {
    const angle = (i / 7) * Math.PI * 2 + rng() * 0.25;
    const leaf = mesh(
      parent,
      new THREE.ConeGeometry(0.11 * scale, 0.95 * scale, 4),
      i % 3 ? M.leaf() : M.leafLight(),
      x + Math.cos(angle) * 0.34 * scale,
      1.78 * scale,
      z + Math.sin(angle) * 0.34 * scale,
      [Math.PI / 2.45, -angle, 0],
    );
    leaf.scale.z = 0.55;
  }
}

function addCafeTable(parent, x, z, yaw, seed = 0) {
  const group = new THREE.Group();
  group.position.set(x, 0.16, z);
  group.rotation.y = yaw;
  parent.add(group);
  const rng = mulberry32(0xcafe + seed * 91);
  cylinder(group, 0.48, 0.5, 0.08, 16, M.wood(), 0, 0.78, 0);
  cylinder(group, 0.045, 0.055, 0.78, 8, M.darkMetal(), 0, 0.39, 0);
  cylinder(group, 0.28, 0.34, 0.06, 12, M.darkMetal(), 0, 0.03, 0);
  const umbrellaMat = cachedColorMaterial(`heroUmbrella:${seed % 4}`, [0xe9dfca, 0xe0a35f, 0x73b8ae, 0xd56b82][seed % 4], { roughness: 0.7 });
  cylinder(group, 0.045, 0.05, 2.15, 8, M.woodDark(), 0, 1.08, 0);
  mesh(group, new THREE.ConeGeometry(1.42, 0.42, 10, 1, true), umbrellaMat, 0, 2.08, 0);
  for (let i = 0; i < 3; i += 1) {
    const angle = (i / 3) * Math.PI * 2 + rng() * 0.4;
    const cx = Math.cos(angle) * 0.86;
    const cz = Math.sin(angle) * 0.86;
    const chairYaw = -angle + Math.PI;
    const chair = new THREE.Group();
    chair.position.set(cx, 0, cz);
    chair.rotation.y = chairYaw;
    group.add(chair);
    box(chair, 0.46, 0.08, 0.44, M.wood(), 0, 0.45, 0);
    box(chair, 0.46, 0.52, 0.06, M.woodDark(), 0, 0.72, 0.22, -0.08);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      box(chair, 0.04, 0.43, 0.04, M.darkMetal(), sx * 0.18, 0.22, sz * 0.16);
    }
  }
  return group;
}

function heroHotelSpecs() {
  return [
    { match: 'Leslie Hotel', label: 'LESLIE', accent: 0xff7fa0, trim: 0xf1e5cf, patio: 2, portholes: false },
    { match: 'Cavalier Hotel', label: 'CAVALIER', accent: 0x61c9c0, trim: 0xf0dfc3, patio: 2, portholes: false },
    { match: 'Penguin Hotel', label: 'PENGUIN', accent: 0x4aadb1, trim: 0xf1eadb, patio: 1, portholes: true },
    { match: 'McAlpin Hotel', label: 'McALPIN', accent: 0xe27b81, trim: 0xf0d4b4, patio: 2, portholes: false },
    { match: 'Hotel Victor', label: 'VICTOR', accent: 0xe0b35d, trim: 0xf3eadb, patio: 2, portholes: true },
  ];
}

function decorateHeroHotel(parent, building, spec, propColliders, index) {
  if (!building || building.p.length < 3) return;
  const footprint = signedArea(building.p) < 0 ? [...building.p].reverse() : building.p;
  const bounds = polygonBounds(footprint);
  const center = polygonCenter(footprint);
  const height = clamp(building.h || 18, 9, 70);
  const frontX = bounds.maxX + 0.06;
  const frontZ = center[1];
  const span = Math.min(15, Math.max(8, bounds.maxZ - bounds.minZ - 1.2));
  const seed = 1103 + index * 97;
  const accentMat = cachedColorMaterial(`heroHotelAccent:${spec.accent}`, spec.accent, { roughness: 0.4, metalness: 0.18, emissive: spec.accent, emissiveIntensity: 0.08 });
  const trimMat = cachedColorMaterial(`heroHotelTrim:${spec.trim}`, spec.trim, { roughness: 0.66 });
  const hotel = new THREE.Group();
  hotel.name = `HeroHotel:${spec.label}`;
  parent.add(hotel);

  // Layered entrance: glass doors, brass frame, carpet, planters and warm sconces.
  box(hotel, 0.075, 2.72, 3.45, M.glass(), frontX + 0.10, 1.52, frontZ);
  for (const z of [-1.74, -0.58, 0.58, 1.74]) {
    box(hotel, 0.11, 2.86, 0.07, M.brass(), frontX + 0.17, 1.58, frontZ + z);
  }
  for (const y of [0.20, 1.46, 2.92]) {
    box(hotel, 0.11, y === 1.46 ? 0.055 : 0.12, 3.54, M.brass(), frontX + 0.17, y, frontZ);
  }
  for (const z of [-0.37, 0.37]) {
    box(hotel, 0.06, 0.52, 0.05, M.brass(), frontX + 0.26, 1.35, frontZ + z);
    mesh(hotel, new THREE.TorusGeometry(0.11, 0.018, 5, 12), M.brass(), frontX + 0.27, 1.35, frontZ + z, [0, Math.PI / 2, 0]);
  }
  const carpet = mesh(hotel, new THREE.PlaneGeometry(3.3, 1.75), M.fabricRed(), frontX + 1.8, 0.165, frontZ, [-Math.PI / 2, 0, 0]);
  carpet.castShadow = false;
  box(hotel, 0.18, 0.05, 1.9, M.brass(), frontX + 3.42, 0.17, frontZ);
  for (const z of [-2.35, 2.35]) {
    box(hotel, 0.74, 0.68, 0.74, M.terracotta(), frontX + 0.72, 0.34, frontZ + z);
    mesh(hotel, new THREE.IcosahedronGeometry(0.48, 2), M.leaf(), frontX + 0.72, 0.96, frontZ + z);
    collider(propColliders, frontX + 0.72, frontZ + z, 0.42, 0.42, 1.05);
    for (const dz of [-0.48, 0.48]) {
      const sconce = box(hotel, 0.12, 0.42, 0.12, M.brass(), frontX + 0.17, 2.72, frontZ + z + dz * 1.7);
      sconce.castShadow = false;
      mesh(hotel, new THREE.SphereGeometry(0.11, 8, 6), M.warmGlass(), frontX + 0.25, 2.72, frontZ + z + dz * 1.7);
    }
  }

  // A shallow but readable window-frame rhythm across the first three floors.
  const bays = [-0.36, -0.12, 0.12, 0.36];
  const floors = Math.min(3, Math.max(2, Math.floor((height - 5) / 3.1)));
  for (let floor = 0; floor < floors; floor += 1) {
    const y = 5.75 + floor * 3.08;
    for (let bay = 0; bay < bays.length; bay += 1) {
      const z = frontZ + bays[bay] * span;
      box(hotel, 0.10, 1.62, 0.055, trimMat, frontX + 0.12, y, z - 0.72);
      box(hotel, 0.10, 1.62, 0.055, trimMat, frontX + 0.12, y, z + 0.72);
      box(hotel, 0.10, 0.06, 1.5, trimMat, frontX + 0.12, y - 0.78, z);
      box(hotel, 0.10, 0.06, 1.5, trimMat, frontX + 0.12, y + 0.78, z);
      box(hotel, 0.08, 1.54, 0.035, trimMat, frontX + 0.13, y, z);
      if ((floor + bay + index) % 3 === 0) {
        mesh(hotel, new THREE.PlaneGeometry(1.46, 0.32), accentMat, frontX + 0.18, y + 0.92, z, [0, Math.PI / 2, 0]);
      }
    }
  }

  // Actual projecting balconies and balusters, not just a painted texture.
  const balconyFloors = floors;
  for (let floor = 1; floor <= balconyFloors; floor += 1) {
    const y = 6.3 + floor * 3.05;
    const balconySpan = span * 0.56;
    box(hotel, 1.05, 0.12, balconySpan, trimMat, frontX + 0.55, y, frontZ);
    box(hotel, 0.06, 0.08, balconySpan, M.darkMetal(), frontX + 1.08, y + 0.78, frontZ);
    box(hotel, 0.06, 0.62, 0.05, M.darkMetal(), frontX + 1.08, y + 0.38, frontZ - balconySpan * 0.5);
    box(hotel, 0.06, 0.62, 0.05, M.darkMetal(), frontX + 1.08, y + 0.38, frontZ + balconySpan * 0.5);
    for (let i = 0; i < 7; i += 1) {
      const z = frontZ - balconySpan * 0.42 + (i / 6) * balconySpan * 0.84;
      box(hotel, 0.035, 0.58, 0.035, accentMat, frontX + 1.08, y + 0.36, z);
    }
  }

  if (spec.portholes) {
    for (let floor = 0; floor < 3; floor += 1) {
      const y = 7.2 + floor * 3.08;
      for (let i = 0; i < 5; i += 1) {
        const z = frontZ - span * 0.38 + i * span * 0.19;
        mesh(hotel, new THREE.TorusGeometry(0.23, 0.035, 5, 16), trimMat, frontX + 0.2, y, z, [0, Math.PI / 2, 0]);
        mesh(hotel, new THREE.CircleGeometry(0.20, 16), M.glass(), frontX + 0.205, y, z, [0, Math.PI / 2, 0]);
      }
    }
  }

  // Hotel-address marquee, readable along the street.
  const marquee = mesh(hotel, new THREE.PlaneGeometry(3.1, 0.78), signMaterial(spec.label, `#${new THREE.Color(spec.accent).getHexString()}`), frontX + 1.28, 4.82, frontZ + span * 0.39, [0, Math.PI / 2, 0]);
  marquee.userData.noMerge = true;
  for (const z of [frontZ + span * 0.39 - 1.62, frontZ + span * 0.39 + 1.62]) {
    box(hotel, 0.06, 0.95, 0.06, M.brass(), frontX + 0.18, 4.82, z);
  }

  // Curated sidewalk café terrace, with collision kept on the café footprint.
  for (let p = 0; p < spec.patio; p += 1) {
    const z = frontZ + (p ? span * 0.39 : -span * 0.39);
    addCafeTable(hotel, frontX + 2.0, z, Math.PI / 2 + (p ? 0.08 : -0.08), seed + p);
    collider(propColliders, frontX + 2.0, z, 1.15, 1.15, 2.15);
  }

  // Roofscape gives the skyline a handmade silhouette.
  const roofY = height + 0.05;
  const hvac = box(hotel, 1.65, 0.78, 1.18, M.concrete(), center[0] - 1.1, roofY + 0.39, center[1] + 0.8);
  mesh(hotel, new THREE.CylinderGeometry(0.32, 0.32, 0.08, 16), M.darkMetal(), center[0] - 1.1, roofY + 0.82, center[1] + 0.8, [Math.PI / 2, 0, 0]);
  hvac.castShadow = true;
  for (let i = 0; i < 3; i += 1) {
    cylinder(hotel, 0.075, 0.09, 1.1 + i * 0.18, 7, M.darkMetal(), center[0] + 1.3 + i * 0.62, roofY + 0.55 + i * 0.09, center[1] - 1.0);
  }
  if (index % 2 === 0) {
    cylinder(hotel, 1.0, 1.0, 1.32, 12, M.wood(), center[0] + 0.5, roofY + 1.72, center[1] - 0.2);
    for (const ox of [-0.62, 0.62]) for (const oz of [-0.62, 0.62]) {
      box(hotel, 0.08, 1.22, 0.08, M.darkMetal(), center[0] + 0.5 + ox, roofY + 0.62, center[1] - 0.2 + oz);
    }
  } else {
    cylinder(hotel, 0.05, 0.08, 4.6, 7, M.darkMetal(), center[0] + 0.7, roofY + 2.3, center[1] - 0.5);
    mesh(hotel, new THREE.SphereGeometry(0.12, 8, 6), index % 4 === 0 ? M.neonPink() : M.neonCyan(), center[0] + 0.7, roofY + 4.63, center[1] - 0.5);
  }
}

export function createHeroHotelDetails(parent, data, propColliders) {
  const specs = heroHotelSpecs();
  specs.forEach((spec, index) => {
    const building = data.buildings.find((item) => (item.n || '').toLowerCase().includes(spec.match.toLowerCase()));
    decorateHeroHotel(parent, building, spec, propColliders, index);
  });
}

function addBench(parent, x, z, yaw, propColliders) {
  const group = new THREE.Group();
  group.position.set(x, 0.16, z);
  group.rotation.y = yaw;
  parent.add(group);
  box(group, 1.9, 0.1, 0.52, M.wood(), 0, 0.63, 0);
  box(group, 1.9, 0.66, 0.08, M.woodDark(), 0, 0.92, 0.27, -0.1);
  for (const sx of [-0.72, 0.72]) {
    for (const sz of [-0.2, 0.2]) box(group, 0.07, 0.6, 0.07, M.darkMetal(), sx, 0.3, sz);
  }
  collider(propColliders, x, z, 1.0, 0.42, 1.18);
}

function addBikeRack(parent, x, z, yaw, propColliders) {
  const group = new THREE.Group();
  group.position.set(x, 0.16, z);
  group.rotation.y = yaw;
  parent.add(group);
  for (let i = -1; i <= 1; i += 1) {
    const px = i * 0.78;
    box(group, 0.055, 0.78, 0.055, M.darkMetal(), px - 0.34, 0.39, 0);
    box(group, 0.055, 0.78, 0.055, M.darkMetal(), px + 0.34, 0.39, 0);
    box(group, 0.73, 0.055, 0.055, M.darkMetal(), px, 0.78, 0);
  }
  collider(propColliders, x, z, 1.2, 0.2, 1.0);
}

function addNewsBoxes(parent, x, z, yaw, seed, propColliders) {
  const group = new THREE.Group();
  group.position.set(x, 0.16, z);
  group.rotation.y = yaw;
  parent.add(group);
  const colors = [M.redPaint(), M.bluePaint(), M.greenPaint()];
  for (let i = 0; i < 3; i += 1) {
    const px = (i - 1) * 0.56;
    box(group, 0.46, 0.96, 0.42, colors[(i + seed) % colors.length], px, 0.52, 0);
    box(group, 0.34, 0.24, 0.03, M.warmGlass(), px, 0.72, -0.225, Math.PI);
    box(group, 0.48, 0.05, 0.44, M.darkMetal(), px, 1.02, 0);
  }
  collider(propColliders, x, z, 0.9, 0.3, 1.15);
}

function addPlanterBox(parent, x, z, yaw, seed, propColliders) {
  const group = new THREE.Group();
  group.position.set(x, 0.16, z);
  group.rotation.y = yaw;
  parent.add(group);
  box(group, 1.25, 0.62, 0.62, M.concrete(), 0, 0.31, 0);
  for (let i = 0; i < 3; i += 1) {
    const s = 0.34 + (seed + i) % 2 * 0.08;
    mesh(group, new THREE.IcosahedronGeometry(s, 2), i % 2 ? M.leafLight() : M.leaf(), (i - 1) * 0.36, 0.82, 0);
  }
  collider(propColliders, x, z, 0.7, 0.38, 1.12);
}

function addBeachShower(parent, x, z, propColliders) {
  const group = new THREE.Group();
  group.position.set(x, 0.16, z);
  parent.add(group);
  cylinder(group, 0.07, 0.09, 2.25, 8, M.darkMetal(), 0, 1.12, 0);
  box(group, 0.07, 0.07, 0.66, M.darkMetal(), 0, 2.08, -0.28);
  mesh(group, new THREE.CircleGeometry(0.26, 16), M.concrete(), 0, 0.03, 0, [-Math.PI / 2, 0, 0]);
  cylinder(group, 0.12, 0.12, 0.05, 12, M.brass(), 0, 2.07, -0.61, [Math.PI / 2, 0, 0]);
  collider(propColliders, x, z, 0.25, 0.25, 2.35);
}

export function createStreetDressing(parent, data, propColliders) {
  const group = new THREE.Group();
  group.name = 'StreetDressingPass';
  parent.add(group);
  const roads = data.roads.filter((road) => road.c >= 2 && road.p.length > 1);
  const main = roads
    .filter((road) => /ocean drive/i.test(road.n || ''))
    .sort((a, b) => polylineLength(b.p) - polylineLength(a.p))[0]
    ?? roads.sort((a, b) => b.c - a.c)[0];
  if (!main) return;

  const length = polylineLength(main.p);
  let count = 0;
  for (let distance = 13; distance < Math.min(length - 10, 880); distance += 34) {
    const sample = samplePolyline(main.p, distance);
    const nx = Math.cos(sample.yaw);
    const nz = -Math.sin(sample.yaw);
    const side = count % 2 === 0 ? 1 : -1;
    const offset = main.w * 0.5 + 5.35;
    const x = sample.x + nx * side * offset;
    const z = sample.z + nz * side * offset;
    if (!clearOfRoads(roads, x, z, 1.0)) continue;
    const yaw = sample.yaw + (side > 0 ? Math.PI / 2 : -Math.PI / 2);
    switch (count % 6) {
      case 0: addBikeRack(group, x, z, yaw, propColliders); break;
      case 1: addNewsBoxes(group, x, z, yaw, count, propColliders); break;
      case 2: addBench(group, x, z, yaw, propColliders); break;
      case 3: addPlanterBox(group, x, z, yaw, count, propColliders); break;
      case 4: addCafeTable(group, x, z, yaw, 900 + count); collider(propColliders, x, z, 1.2, 1.2, 2.15); break;
      default: addBench(group, x, z, yaw, propColliders); break;
    }
    count += 1;
  }

  // Promenade furniture is offset toward the beach and stays low-profile.
  for (let z = -220; z <= 620; z += 64) {
    if (clearOfRoads(roads, 768.5, z, 1.0)) addBench(group, 768.5, z, Math.PI / 2, propColliders);
    if ((Math.round(z) / 64) % 3 === 0 && clearOfRoads(roads, 774, z + 18, 1.0)) addBeachShower(group, 774, z + 18, propColliders);
  }
}

export function createModularIntersections(parent, data, propColliders) {
  const group = new THREE.Group();
  group.name = 'ModularIntersectionKit';
  parent.add(group);
  const roads = data.roads.filter((road) => road.p.length > 1);
  const main = roads.find((road) => road.id === 581123789)
    ?? roads.filter((road) => /ocean drive/i.test(road.n || '')).sort((a, b) => polylineLength(b.p) - polylineLength(a.p))[0]
    ?? roads.find((road) => road.c >= 3);
  if (!main) return;
  const existingCrosswalk = samplePolyline(main.p, Math.min(4.2, polylineLength(main.p) * 0.5));

  const intersections = [];
  for (const road of roads) {
    if (road === main || (road.c || 0) < 2) continue;
    for (const endpoint of [road.p[0], road.p[road.p.length - 1]]) {
      const hit = closestPointOnPolyline(main.p, endpoint[0], endpoint[1]);
      if (hit.distance > 17) continue;
      // The original street-detail pass already paints the spawn crossing.
      // Skip it and nearby junction repetitions so zebra stripes never stack.
      if (Math.hypot(hit.x - existingCrosswalk.x, hit.z - existingCrosswalk.z) < 24) continue;
      if (intersections.some((item) => Math.hypot(item.x - hit.x, item.z - hit.z) < 28)) continue;
      intersections.push({ ...hit, mainYaw: hit.yaw, crossYaw: samplePolyline(road.p, Math.min(5, polylineLength(road.p) * 0.5)).yaw, width: road.w || 8 });
    }
  }
  intersections.sort((a, b) => Math.hypot(a.x - 583.5, a.z - 38.5) - Math.hypot(b.x - 583.5, b.z - 38.5));

  const paint = M.roadPaint();
  intersections.slice(0, 14).forEach((joint, index) => {
    const center = new THREE.Group();
    center.position.set(joint.x, 0.139, joint.z);
    center.rotation.y = joint.mainYaw;
    group.add(center);
    for (let i = -4; i <= 4; i += 1) {
      mesh(center, new THREE.PlaneGeometry(0.54, Math.min(4.2, main.w * 0.72)), paint, i * 1.3, 0, -main.w * 0.12, [-Math.PI / 2, 0, 0]);
    }
    const stop = mesh(center, new THREE.PlaneGeometry(main.w * 0.82, 0.18), paint, 0, 0.002, -main.w * 0.43, [-Math.PI / 2, 0, 0]);
    stop.castShadow = false;
    for (let i = -3; i <= 3; i += 1) {
      const cross = new THREE.Group();
      cross.position.set(0, 0.003, main.w * 0.5 + 1.4);
      cross.rotation.y = joint.crossYaw - joint.mainYaw;
      center.add(cross);
      mesh(cross, new THREE.PlaneGeometry(0.46, 3.0), paint, i * 1.1, 0, 0, [-Math.PI / 2, 0, 0]);
    }
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const px = sx * (main.w * 0.5 + 1.35);
      const pz = sz * (joint.width * 0.5 + 1.35);
      const pad = mesh(center, new THREE.BoxGeometry(1.35, 0.035, 0.78), M.tactile(), px, 0.018, pz, [0, joint.crossYaw - joint.mainYaw, 0]);
      pad.castShadow = false;
    }
  });
}

function addRoofVent(parent, x, y, z, seed) {
  const rng = mulberry32(0x7004 + seed * 29);
  cylinder(parent, 0.09 + rng() * 0.03, 0.12 + rng() * 0.03, 0.9 + rng() * 0.8, 7, M.darkMetal(), x, y + 0.5, z);
  mesh(parent, new THREE.CylinderGeometry(0.28, 0.28, 0.07, 12), M.darkMetal(), x, y + 1.05, z, [Math.PI / 2, 0, 0]);
}

function addRoofUnit(parent, x, y, z, seed) {
  const rng = mulberry32(0x51a1 + seed * 43);
  const w = 1.1 + rng() * 0.9;
  const d = 0.85 + rng() * 0.65;
  box(parent, w, 0.7 + rng() * 0.35, d, M.concrete(), x, y + 0.4, z);
  mesh(parent, new THREE.CylinderGeometry(Math.min(w, d) * 0.26, Math.min(w, d) * 0.26, 0.06, 14), M.darkMetal(), x, y + 0.81, z, [Math.PI / 2, 0, 0]);
}

export function createRooftopSkylinePass(parent, data) {
  const group = new THREE.Group();
  group.name = 'RooftopSkylinePass';
  parent.add(group);
  const candidates = data.buildings
    .filter((building) => building.p.length >= 3 && (building.h || 0) > 10)
    .map((building) => {
      const footprint = signedArea(building.p) < 0 ? [...building.p].reverse() : building.p;
      const bounds = polygonBounds(footprint);
      return { building, footprint, bounds, center: polygonCenter(footprint), score: Math.hypot(bounds.maxX - 583.5, (bounds.minZ + bounds.maxZ) * 0.5 - 38.5) - (building.h || 0) * 1.4 };
    })
    .sort((a, b) => a.score - b.score)
    .slice(0, 64);

  candidates.forEach((item, index) => {
    const rng = mulberry32(0xa77e + index * 131);
    const { center, bounds, building } = item;
    const height = building.h || 12;
    const usableX = Math.max(1, Math.min(5, (bounds.maxX - bounds.minX) * 0.22));
    const usableZ = Math.max(1, Math.min(6, (bounds.maxZ - bounds.minZ) * 0.22));
    const x = center[0] + (rng() - 0.5) * usableX;
    const z = center[1] + (rng() - 0.5) * usableZ;
    if (index % 2 === 0) addRoofUnit(group, x, height + 0.03, z, index);
    if (index % 3 === 0) addRoofVent(group, center[0] - usableX * 0.35, height + 0.03, center[1] + usableZ * 0.3, index);
    if (height > 30 && index % 4 === 0) {
      cylinder(group, 0.04, 0.06, 3.4 + rng() * 2.4, 6, M.darkMetal(), x, height + 1.9, z);
      mesh(group, new THREE.SphereGeometry(0.10, 7, 5), index % 3 ? M.neonCyan() : M.neonPink(), x, height + 3.7, z);
    }
  });
}
