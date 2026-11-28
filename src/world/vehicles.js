import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { roundedBox, clamp, mergeDirectMeshes } from '../utils.js';
import { MAT, carPaint } from './materials.js';
import { createBlobShadow } from './shadows.js';

const VEHICLE_TYPES = {
  sedan: {
    label: 'OCEAN GT',
    width: 2.02,
    length: 4.62,
    cabinLength: 2.15,
    cabinHeight: 0.69,
    wheelRadius: 0.35,
    maxSpeed: 34,
    acceleration: 10.5,
    brakePower: 18,
    handling: 1.72,
    mass: 1,
  },
  sports: {
    label: 'STINGRAY S',
    width: 2.1,
    length: 4.78,
    cabinLength: 1.82,
    cabinHeight: 0.58,
    wheelRadius: 0.37,
    maxSpeed: 45,
    acceleration: 14.5,
    brakePower: 21,
    handling: 2.05,
    mass: 0.9,
  },
  convertible: {
    label: 'MARISOL 59',
    width: 2.08,
    length: 4.92,
    cabinLength: 1.58,
    cabinHeight: 0.34,
    wheelRadius: 0.37,
    maxSpeed: 36,
    acceleration: 11.8,
    brakePower: 18.5,
    handling: 1.76,
    mass: 1.02,
  },
  suv: {
    label: 'COASTLINE 4X4',
    width: 2.22,
    length: 5.06,
    cabinLength: 2.78,
    cabinHeight: 0.87,
    wheelRadius: 0.41,
    maxSpeed: 31,
    acceleration: 8.6,
    brakePower: 16,
    handling: 1.38,
    mass: 1.32,
  },
  taxi: {
    label: 'SUN CAB',
    width: 2.03,
    length: 4.68,
    cabinLength: 2.18,
    cabinHeight: 0.72,
    wheelRadius: 0.35,
    maxSpeed: 33,
    acceleration: 10,
    brakePower: 17,
    handling: 1.64,
    mass: 1,
  },
  police: {
    label: 'VCPD CRUISER',
    width: 2.08,
    length: 4.86,
    cabinLength: 2.28,
    cabinHeight: 0.72,
    wheelRadius: 0.36,
    maxSpeed: 38,
    acceleration: 12.5,
    brakePower: 20,
    handling: 1.88,
    mass: 1.1,
  },
  compact: {
    label: 'SUNRUNNER',
    width: 1.84,
    length: 3.94,
    cabinLength: 2.02,
    cabinHeight: 0.67,
    wheelRadius: 0.33,
    maxSpeed: 30,
    acceleration: 11.2,
    brakePower: 17,
    handling: 1.96,
    mass: 0.86,
  },
  muscle: {
    label: 'NIGHTFIRE',
    width: 2.12,
    length: 4.68,
    cabinLength: 1.92,
    cabinHeight: 0.61,
    wheelRadius: 0.38,
    maxSpeed: 43,
    acceleration: 15.2,
    brakePower: 20,
    handling: 1.84,
    mass: 1.08,
  },
  van: {
    label: 'SURF VAN',
    width: 2.24,
    length: 5.16,
    cabinLength: 4.02,
    cabinHeight: 0.92,
    wheelRadius: 0.4,
    maxSpeed: 27,
    acceleration: 7.8,
    brakePower: 15,
    handling: 1.16,
    mass: 1.45,
  },
  motorcycle: {
    label: 'SUNSET RIDER',
    width: 0.82,
    length: 2.28,
    cabinLength: 0.48,
    cabinHeight: 0.22,
    wheelRadius: 0.34,
    maxSpeed: 28,
    acceleration: 9.2,
    brakePower: 18,
    handling: 2.2,
    mass: 0.48,
  },
  truck: {
    label: 'VICE HAULER',
    width: 2.5,
    length: 7.25,
    cabinLength: 2.45,
    cabinHeight: 1.08,
    wheelRadius: 0.49,
    maxSpeed: 25,
    acceleration: 7.4,
    brakePower: 13.5,
    handling: 0.82,
    mass: 2.25,
  },
};

const shared = {
  glass: MAT.glass(),
  chrome: MAT.chrome(),
  darkChrome: MAT.darkChrome(),
  tire: MAT.tire(),
  headlight: MAT.headlight(),
  tailLight: MAT.tailLight(),
  black: MAT.black(),
  white: MAT.white(),
  interior: new THREE.MeshStandardMaterial({ color: 0x1b1718, roughness: 0.62, metalness: 0.04 }),
  fabric: new THREE.MeshStandardMaterial({ color: 0x2a292b, roughness: 0.92 }),
  brake: new THREE.MeshStandardMaterial({ color: 0xb4352e, roughness: 0.38, metalness: 0.45 }),
  license: new THREE.MeshStandardMaterial({ color: 0xe8e0c7, roughness: 0.48 }),
};

function addPart(parent, geometry, material, position, rotation) {
  if (geometry.groups?.length) geometry.clearGroups();
  const mesh = new THREE.Mesh(geometry, material);
  if (position) mesh.position.set(position[0], position[1], position[2]);
  if (rotation) mesh.rotation.set(rotation[0], rotation[1], rotation[2]);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function createBodyShellGeometry(config, type) {
  const length = config.length;
  const width = config.width;
  const suv = type === 'suv';
  const sports = type === 'sports';
  const muscle = type === 'muscle';
  const van = type === 'van';
  const compact = type === 'compact';
  const hoodY = van ? 0.94 : suv ? 1.04 : muscle ? 0.91 : sports ? 0.8 : compact ? 0.84 : 0.86;
  const trunkY = van ? 0.96 : suv ? 0.98 : muscle ? 0.89 : sports ? 0.8 : compact ? 0.82 : 0.85;
  const noseY = van ? 0.74 : suv ? 0.8 : muscle ? 0.61 : sports ? 0.63 : compact ? 0.66 : 0.69;
  const shape = new THREE.Shape();
  shape.moveTo(-length * 0.47, 0.28);
  shape.quadraticCurveTo(-length * 0.505, 0.36, -length * 0.495, 0.53);
  shape.quadraticCurveTo(-length * 0.49, 0.64, -length * 0.44, trunkY - 0.075);
  shape.quadraticCurveTo(-length * 0.37, trunkY + 0.045, -length * 0.235, trunkY);
  shape.lineTo(length * 0.14, hoodY - 0.025);
  shape.quadraticCurveTo(length * 0.33, hoodY + 0.02, length * 0.44, hoodY - 0.075);
  shape.quadraticCurveTo(length * 0.495, hoodY - 0.11, length * 0.505, noseY + 0.055);
  shape.quadraticCurveTo(length * 0.505, noseY - 0.085, length * 0.465, noseY - 0.16);
  shape.lineTo(length * 0.42, 0.31);
  shape.quadraticCurveTo(length * 0.19, 0.255, -length * 0.17, 0.25);
  shape.quadraticCurveTo(-length * 0.38, 0.25, -length * 0.47, 0.28);
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: width,
    bevelEnabled: true,
    bevelSegments: 3,
    bevelSize: 0.072,
    bevelThickness: 0.072,
    curveSegments: 9,
  });
  geometry.translate(0, 0, -width / 2);
  geometry.rotateY(-Math.PI / 2);
  geometry.computeVertexNormals();
  return geometry;
}

function createCabinGeometry(length, width, height, bevel = 0.055) {
  const shape = new THREE.Shape();
  shape.moveTo(-length * 0.51, 0);
  shape.lineTo(length * 0.51, 0);
  shape.lineTo(length * 0.34, height * 0.76);
  shape.quadraticCurveTo(length * 0.27, height * 0.98, length * 0.15, height);
  shape.lineTo(-length * 0.31, height * 0.97);
  shape.quadraticCurveTo(-length * 0.47, height * 0.77, -length * 0.51, 0);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: width,
    bevelEnabled: true,
    bevelSegments: 3,
    bevelSize: bevel,
    bevelThickness: bevel,
    curveSegments: 7,
  });
  geo.translate(0, 0, -width / 2);
  geo.rotateY(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

let WHEEL_MATERIAL;
function getWheelMaterial() {
  if (!WHEEL_MATERIAL) {
    WHEEL_MATERIAL = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.52,
      metalness: 0.38,
    });
  }
  return WHEEL_MATERIAL;
}

function createWheel(config, x, z) {
  const steer = new THREE.Group();
  steer.position.set(x, config.wheelRadius + 0.035, z);
  const spin = new THREE.Group();
  steer.add(spin);

  const tire = new THREE.Mesh(
    new THREE.TorusGeometry(config.wheelRadius * 0.72, config.wheelRadius * 0.29, 12, 24),
    shared.tire,
  );
  tire.rotation.y = Math.PI / 2;
  tire.castShadow = true;
  spin.add(tire);

  // Raised tread blocks and a shoulder ring make the wheel readable from the
  // chase camera instead of reading as a smooth black torus. The pieces are
  // merged with the rest of the wheel into one vertex-coloured draw call.
  const treadRadius = config.wheelRadius * 0.985;
  for (let i = 0; i < 12; i += 1) {
    const angle = (i / 12) * Math.PI * 2;
    const tread = new THREE.Mesh(
      new THREE.BoxGeometry(config.wheelRadius * 0.2, config.wheelRadius * 0.075, config.wheelRadius * 0.105),
      shared.tire,
    );
    tread.position.set(0, Math.cos(angle) * treadRadius, Math.sin(angle) * treadRadius);
    tread.rotation.x = -angle;
    spin.add(tread);
  }
  const shoulder = new THREE.Mesh(
    new THREE.TorusGeometry(config.wheelRadius * 0.9, config.wheelRadius * 0.035, 6, 20),
    shared.tire,
  );
  shoulder.rotation.y = Math.PI / 2;
  spin.add(shoulder);

  const rim = new THREE.Mesh(
    new THREE.CylinderGeometry(config.wheelRadius * 0.56, config.wheelRadius * 0.56, config.wheelRadius * 0.27, 24),
    shared.chrome,
  );
  rim.rotation.z = Math.PI / 2;
  spin.add(rim);

  const hub = new THREE.Mesh(
    new THREE.CylinderGeometry(config.wheelRadius * 0.13, config.wheelRadius * 0.13, config.wheelRadius * 0.32, 12),
    shared.darkChrome,
  );
  hub.rotation.z = Math.PI / 2;
  spin.add(hub);

  for (let i = 0; i < 5; i += 1) {
    const spoke = new THREE.Mesh(
      new THREE.BoxGeometry(config.wheelRadius * 0.09, config.wheelRadius * 0.68, config.wheelRadius * 0.065),
      shared.darkChrome,
    );
    spoke.rotation.x = (i / 5) * Math.PI * 2;
    spoke.position.set(0, 0, 0);
    spin.add(spoke);
  }

  const disc = new THREE.Mesh(
    new THREE.CylinderGeometry(config.wheelRadius * 0.62, config.wheelRadius * 0.62, config.wheelRadius * 0.08, 18),
    shared.darkChrome,
  );
  disc.rotation.z = Math.PI / 2;
  spin.add(disc);

  const caliperGeometry = roundedBox(config.wheelRadius * 0.2, config.wheelRadius * 0.46, config.wheelRadius * 0.18, 0.035, 2);
  caliperGeometry.clearGroups();
  const caliper = new THREE.Mesh(caliperGeometry, shared.brake);
  caliper.position.set(0.055, 0.03, 0.28);
  spin.add(caliper);

  mergeDirectMeshes(spin, {
    vertexColors: true,
    material: getWheelMaterial(),
  });
  return { steer, spin };
}

function createVehicleDoors(root, config, type, paint) {
  const doors = { left: null, right: null };
  if (type === 'motorcycle') return doors;
  const width = config.width;
  const span = type === 'truck' ? 1.42 : Math.min(1.42, config.cabinLength * 0.73);
  const hingeZ = type === 'truck' ? config.length * 0.17 : config.length * 0.105;
  const doorRoot = new THREE.Group();
  doorRoot.name = 'AnimatedDoors';
  root.add(doorRoot);

  for (const side of [-1, 1]) {
    const rig = new THREE.Group();
    rig.position.set(side * (width * 0.5 + 0.009), 0, hingeZ);
    rig.userData.openSign = side > 0 ? -1 : 1;

    const panel = new THREE.Mesh(
      roundedBox(0.055, 0.66, span, 0.035, 2),
      paint,
    );
    panel.position.set(side * 0.018, 0.72, -span * 0.5);
    const upperFrame = new THREE.Mesh(
      roundedBox(0.05, 0.09, span * 0.94, 0.018, 1),
      paint,
    );
    upperFrame.position.set(side * 0.02, 1.08, -span * 0.5);
    const windowPane = new THREE.Mesh(
      new THREE.BoxGeometry(0.022, 0.34, span * 0.66),
      shared.glass,
    );
    windowPane.position.set(side * 0.038, 1.27, -span * 0.56);
    const handle = new THREE.Mesh(
      roundedBox(0.035, 0.045, 0.24, 0.012, 2),
      shared.darkChrome,
    );
    handle.position.set(side * 0.055, 0.9, -span * 0.18);
    const latch = new THREE.Mesh(
      new THREE.BoxGeometry(0.025, 0.11, 0.055),
      shared.darkChrome,
    );
    latch.position.set(side * 0.04, 0.72, -span * 0.03);
    rig.add(panel, upperFrame, windowPane, handle, latch);
    rig.visible = false;

    const openingMaterial = new THREE.MeshBasicMaterial({
      color: 0x06090d,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const opening = new THREE.Mesh(new THREE.PlaneGeometry(span * 0.92, 1.13), openingMaterial);
    opening.position.set(side * (width * 0.505 + 0.004), 0.86, hingeZ - span * 0.5);
    opening.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
    opening.visible = false;
    opening.renderOrder = 2;

    doorRoot.add(rig, opening);
    doors[side < 0 ? 'left' : 'right'] = { group: rig, opening, side, span };
  }
  return doors;
}

export function setVehicleDoorOpen(vehicle, sideName, amount) {
  const door = vehicle?.userData?.vehicle?.doors?.[sideName];
  if (!door) return;
  const open = clamp(amount, 0, 1);
  door.group.visible = open > 0.008;
  door.opening.visible = open > 0.12;
  const eased = open * open * (3 - 2 * open);
  door.group.rotation.y = door.group.userData.openSign * eased * 1.16;
  door.opening.material.opacity = 0.28 + open * 0.58;
}

let MAT_DRIVER_VERTEX;
function getDriverMaterial() {
  if (!MAT_DRIVER_VERTEX) {
    MAT_DRIVER_VERTEX = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.78,
      metalness: 0.02,
    });
  }
  return MAT_DRIVER_VERTEX;
}

function createDriverSilhouette(variant = 0) {
  const group = new THREE.Group();
  const skins = [0xc98b6c, 0x9d6248, 0xe1ad8c, 0x704838, 0xd09a79];
  const shirts = [0x2d5666, 0xa73345, 0xd7c7a8, 0x25242a, 0x4f6e55, 0x5a4770];
  const hairs = [0x1d1514, 0x3a241b, 0x765136, 0x201a25];
  const skin = new THREE.MeshStandardMaterial({ color: skins[variant % skins.length], roughness: 0.58 });
  const shirt = new THREE.MeshStandardMaterial({ color: shirts[(variant + 2) % shirts.length], roughness: 0.76 });
  const hair = new THREE.MeshStandardMaterial({ color: hairs[(variant + 1) % hairs.length], roughness: 0.72 });
  const seat = new THREE.MeshStandardMaterial({ color: 0x1d1b1f, roughness: 0.88 });
  addPart(group, new THREE.CapsuleGeometry(0.15, 0.2, 4, 10), shirt, [-0.34, 1.05, -0.04]);
  addPart(group, new THREE.SphereGeometry(0.115, 14, 10), skin, [-0.34, 1.27, 0.015]);
  addPart(group, new THREE.SphereGeometry(0.118, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.6), hair, [-0.34, 1.315, 0.005]);
  for (const dx of [-0.19, 0.19]) {
    addPart(group, new THREE.CapsuleGeometry(0.045, 0.25, 3, 7), shirt, [-0.34 + dx, 1.04, 0.17], [1.0, 0, dx * 0.7]);
  }
  addPart(group, new THREE.SphereGeometry(0.052, 9, 7), skin, [-0.17, 1.0, 0.35]);
  addPart(group, new THREE.SphereGeometry(0.052, 9, 7), skin, [-0.51, 1.0, 0.35]);
  addPart(group, roundedBox(0.46, 0.12, 0.2, 0.035, 2), seat, [-0.34, 0.9, -0.18]);
  mergeDirectMeshes(group, { vertexColors: true, material: getDriverMaterial() });
  group.traverse((child) => {
    if (child.isMesh) {
      child.castShadow = false;
      child.receiveShadow = true;
    }
  });
  return group;
}

function addLightBar(root, config) {
  const bar = new THREE.Group();
  bar.position.set(0, config.cabinHeight + 1.05, -0.11);
  const baseGeo = new THREE.BoxGeometry(config.width * 0.66, 0.06, 0.18);
  const redGeo = new THREE.BoxGeometry(config.width * 0.27, 0.09, 0.16);
  const blueGeo = new THREE.BoxGeometry(config.width * 0.27, 0.09, 0.16);
  [baseGeo, redGeo, blueGeo].forEach((geometry) => geometry.clearGroups());
  const base = new THREE.Mesh(baseGeo, shared.black);
  bar.add(base);
  const red = new THREE.Mesh(redGeo, MAT.policeRed());
  red.position.x = -config.width * 0.16;
  const blue = new THREE.Mesh(blueGeo, MAT.policeBlue());
  blue.position.x = config.width * 0.16;
  bar.add(red, blue);
  root.add(bar);
  return { group: bar, red, blue, phase: Math.random() * Math.PI * 2 };
}


let VEHICLE_DETAIL_MATERIALS;
let VEHICLE_EMISSIVE_MATERIAL;
function getVehicleDetailMaterial(kind) {
  if (!VEHICLE_DETAIL_MATERIALS) {
    VEHICLE_DETAIL_MATERIALS = {
      dielectric: new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.72,
        metalness: 0.03,
      }),
      metal: new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.3,
        metalness: 0.76,
      }),
    };
  }
  return VEHICLE_DETAIL_MATERIALS[kind];
}

function getVehicleEmissiveMaterial() {
  if (!VEHICLE_EMISSIVE_MATERIAL) {
    VEHICLE_EMISSIVE_MATERIAL = new THREE.MeshStandardMaterial({
      vertexColors: true,
      color: 0x000000,
      emissive: 0xffffff,
      emissiveIntensity: 1,
      roughness: 0.19,
      metalness: 0,
    });
    VEHICLE_EMISSIVE_MATERIAL.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        totalEmissiveRadiance = vColor * 3.6;`,
      );
    };
    VEHICLE_EMISSIVE_MATERIAL.customProgramCacheKey = () => 'vehicle-emissive-vertex-color-v1';
  }
  return VEHICLE_EMISSIVE_MATERIAL;
}

function mergeStaticBody(bodyRoot) {
  bodyRoot.updateMatrixWorld(true);
  const rootInverse = new THREE.Matrix4().copy(bodyRoot.matrixWorld).invert();
  const buckets = new Map();
  const originals = [];
  const protectedMaterials = new Set([MAT.policeRed(), MAT.policeBlue(), MAT.glass()]);
  const combinableLights = new Set([MAT.headlight(), MAT.tailLight()]);

  bodyRoot.traverse((child) => {
    if (!child.isMesh || Array.isArray(child.material)) return;
    const material = child.material;
    // Keep transparent and emissive parts separate so their blending and light
    // response remain unchanged. Every ordinary painted/plastic/chrome trim
    // piece is collapsed into one of two PBR vertex-colour buckets.
    const emissive = material.emissive;
    const hasEmission = Boolean(emissive)
      && (emissive.r + emissive.g + emissive.b) * (material.emissiveIntensity ?? 1) > 0.01;
    const preserve = protectedMaterials.has(material)
      || material.transparent
      || hasEmission
      || material.isMeshPhysicalMaterial;
    let bucketKey;
    if (combinableLights.has(material)) {
      bucketKey = 'emissive';
    } else if (preserve) {
      bucketKey = `material:${material.uuid}`;
    } else {
      const isMetal = material.metalness >= 0.42;
      bucketKey = `detail:${isMetal ? 'metal' : 'dielectric'}`;
    }

    const transform = new THREE.Matrix4().multiplyMatrices(rootInverse, child.matrixWorld);
    let geometry = child.geometry.clone();
    if (geometry.index) geometry = geometry.toNonIndexed();
    geometry.applyMatrix4(transform);
    if (bucketKey.startsWith('detail:') || bucketKey === 'emissive') {
      const sourceColor = bucketKey === 'emissive'
        ? material.emissive
        : material.color ?? new THREE.Color(0xffffff);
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
    if (!buckets.has(bucketKey)) {
      buckets.set(bucketKey, {
        material: bucketKey === 'emissive'
          ? getVehicleEmissiveMaterial()
          : bucketKey.startsWith('detail:')
            ? getVehicleDetailMaterial(bucketKey.endsWith('metal') ? 'metal' : 'dielectric')
            : material,
        geometries: [],
      });
    }
    buckets.get(bucketKey).geometries.push(geometry);
    originals.push(child);
  });

  originals.forEach((mesh) => mesh.parent?.remove(mesh));
  for (const bucket of buckets.values()) {
    if (bucket.geometries.length === 0) continue;
    const merged = mergeGeometries(bucket.geometries, false);
    if (!merged) {
      bucket.geometries.forEach((geometry) => geometry.dispose());
      continue;
    }
    const mesh = new THREE.Mesh(merged, bucket.material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (bucket.material.transparent) mesh.renderOrder = 2;
    bodyRoot.add(mesh);
    bucket.geometries.forEach((geometry) => geometry.dispose());
  }
}


function createRiderSilhouette(variant = 0) {
  const group = new THREE.Group();
  const skins = [0xc98b6c, 0x9d6248, 0xe1ad8c, 0x704838, 0xd09a79];
  const shirts = [0x24252d, 0xb3253e, 0xe7dcc5, 0x315e63, 0x4f3b67];
  const skin = new THREE.MeshStandardMaterial({ color: skins[variant % skins.length], roughness: 0.6 });
  const shirt = new THREE.MeshStandardMaterial({ color: shirts[variant % shirts.length], roughness: 0.78 });
  const helmet = new THREE.MeshStandardMaterial({ color: [0xf0ede8, 0x22242d, 0xb42842][variant % 3], roughness: 0.28, metalness: 0.16 });
  addPart(group, roundedBox(0.35, 0.48, 0.26, 0.09, 2), shirt, [0, 1.18, -0.06], [-0.18, 0, 0]);
  addPart(group, new THREE.SphereGeometry(0.145, 16, 12), helmet, [0, 1.49, 0.02]);
  addPart(group, new THREE.BoxGeometry(0.23, 0.085, 0.05), shared.glass, [0, 1.5, 0.14]);
  for (const side of [-1, 1]) {
    addPart(group, new THREE.CapsuleGeometry(0.06, 0.33, 4, 8), shirt, [side * 0.18, 1.22, 0.15], [1.02, 0, side * 0.28]);
    addPart(group, new THREE.SphereGeometry(0.06, 9, 7), skin, [side * 0.2, 1.08, 0.35]);
    addPart(group, new THREE.CapsuleGeometry(0.075, 0.35, 4, 8), shared.black, [side * 0.2, 0.89, -0.21], [1.2, 0, side * 0.08]);
    addPart(group, new THREE.BoxGeometry(0.12, 0.09, 0.25), shared.black, [side * 0.2, 0.71, -0.02]);
  }
  mergeDirectMeshes(group, { vertexColors: true, material: getDriverMaterial() });
  group.traverse((child) => {
    if (child.isMesh) {
      child.castShadow = false;
      child.receiveShadow = true;
    }
  });
  return group;
}

function makeSpecialVehicle(type, config, color, options) {
  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);
  const paint = carPaint(color);
  const width = config.width;
  const length = config.length;
  const wheels = [];
  let emergencyLights = null;

  if (type === 'motorcycle') {
    addPart(bodyRoot, roundedBox(width * 0.68, 0.34, 0.82, 0.1, 3), paint, [0, 0.91, 0.18], [0.04, 0, 0]);
    addPart(bodyRoot, roundedBox(width * 0.58, 0.14, 0.76, 0.07, 2), shared.black, [0, 0.78, -0.34]);
    addPart(bodyRoot, roundedBox(width * 0.54, 0.16, 0.56, 0.07, 2), paint, [0, 0.78, -0.63]);
    addPart(bodyRoot, new THREE.CylinderGeometry(0.17, 0.2, 0.38, 16), shared.darkChrome, [0, 0.58, 0.02], [0, 0, Math.PI / 2]);
    addPart(bodyRoot, new THREE.BoxGeometry(width * 0.72, 0.055, 0.055), shared.darkChrome, [0, 1.12, 0.52]);
    for (const side of [-1, 1]) {
      addPart(bodyRoot, new THREE.CylinderGeometry(0.026, 0.026, 0.68, 8), shared.chrome, [side * 0.13, 0.76, 0.58], [0.82, 0, side * 0.18]);
      addPart(bodyRoot, new THREE.CylinderGeometry(0.045, 0.055, 1.02, 10), shared.darkChrome, [side * 0.18, 0.51, -0.18], [Math.PI / 2 - 0.1, 0, 0]);
    }
    addPart(bodyRoot, new THREE.CylinderGeometry(0.135, 0.13, 0.05, 20), shared.headlight, [0, 1.0, 0.54], [Math.PI / 2, 0, 0]);
    addPart(bodyRoot, new THREE.BoxGeometry(0.17, 0.075, 0.035), shared.tailLight, [0, 0.87, -0.85]);
    addPart(bodyRoot, new THREE.BoxGeometry(0.3, 0.025, 0.42), shared.license, [0, 0.66, -0.93], [0.2, 0, 0]);
    for (const side of [-1, 1]) {
      addPart(bodyRoot, new THREE.CylinderGeometry(0.035, 0.042, 0.52, 8), shared.chrome, [side * 0.24, 0.42, -0.38], [Math.PI / 2 - 0.11, 0, 0]);
      addPart(bodyRoot, new THREE.CylinderGeometry(0.018, 0.018, 0.3, 6), shared.darkChrome, [side * 0.2, 0.54, 0.44], [0.8, 0, side * 0.16]);
      addPart(bodyRoot, new THREE.TorusGeometry(0.06, 0.012, 5, 12), shared.chrome, [side * 0.37, 1.18, 0.56], [0, Math.PI / 2, 0]);
      addPart(bodyRoot, new THREE.BoxGeometry(0.035, 0.1, 0.16), shared.black, [side * 0.22, 0.38, 0.02]);
    }
    addPart(bodyRoot, new THREE.CylinderGeometry(0.082, 0.082, 0.035, 16), shared.darkChrome, [0, 1.12, 0.58], [Math.PI / 2, 0, 0]);
    for (const z of [-length * 0.39, length * 0.39]) {
      const wheel = createWheel(config, 0, z);
      root.add(wheel.steer);
      wheels.push({ ...wheel, front: z > 0 });
    }
  } else {
    addPart(bodyRoot, roundedBox(width * 1.02, 0.28, length * 0.92, 0.08, 2), shared.darkChrome, [0, 0.54, 0]);
    addPart(bodyRoot, roundedBox(width * 0.93, 1.66, length * 0.29, 0.13, 3), paint, [0, 1.18, length * 0.34]);
    addPart(bodyRoot, roundedBox(width * 0.98, 2.35, length * 0.62, 0.12, 3), shared.white, [0, 1.58, -length * 0.17]);
    addPart(bodyRoot, roundedBox(width * 0.88, 0.18, length * 0.64, 0.06, 2), paint, [0, 2.69, -length * 0.17]);
    addPart(bodyRoot, roundedBox(width * 0.68, 0.52, 0.045, 0.035, 2), shared.glass, [0, 1.62, length * 0.485]);
    addPart(bodyRoot, new THREE.BoxGeometry(width * 0.7, 0.55, 0.03), shared.black, [0, 0.98, length * 0.492]);
    for (const x of [-width * 0.33, width * 0.33]) {
      addPart(bodyRoot, new THREE.BoxGeometry(width * 0.18, 0.17, 0.035), shared.headlight, [x, 1.08, length * 0.505]);
    }
    for (const x of [-width * 0.34, width * 0.34]) {
      addPart(bodyRoot, new THREE.BoxGeometry(width * 0.1, 0.24, 0.04), shared.tailLight, [x, 0.77, -length * 0.49]);
    }
    // Cargo ribs, door hardware, mirrors and side steps are merged into the
    // body materials, adding silhouette detail without extra draw calls.
    for (const side of [-1, 1]) {
      for (let i = 0; i < 9; i += 1) {
        const z = -length * 0.44 + i * length * 0.055;
        addPart(bodyRoot, new THREE.BoxGeometry(0.035, 2.18, 0.045), paint, [side * (width * 0.495 + 0.016), 1.57, z]);
      }
      addPart(bodyRoot, new THREE.BoxGeometry(0.18, 0.055, 0.55), shared.darkChrome, [side * (width * 0.53), 1.35, length * 0.39]);
      addPart(bodyRoot, new THREE.BoxGeometry(0.035, 0.32, 0.24), shared.black, [side * (width * 0.51), 1.96, length * 0.43], [0, 0, side * -0.08]);
      addPart(bodyRoot, new THREE.BoxGeometry(0.08, 0.12, 1.05), shared.darkChrome, [side * (width * 0.55), 0.74, length * 0.2]);
      addPart(bodyRoot, new THREE.BoxGeometry(0.2, 0.32, 0.11), shared.black, [side * (width * 0.49), 1.12, -length * 0.5]);
      addPart(bodyRoot, new THREE.CylinderGeometry(0.055, 0.065, 0.9, 10), shared.chrome, [side * (width * 0.52), 0.78, length * 0.13]);
    }
    for (let i = 0; i < 4; i += 1) {
      addPart(bodyRoot, new THREE.BoxGeometry(width * 0.62, 0.035, 0.025), shared.chrome, [0, 0.93 + i * 0.105, length * 0.502]);
    }
    addPart(bodyRoot, roundedBox(width * 0.9, 0.18, 0.16, 0.04, 2), shared.darkChrome, [0, 0.49, -length * 0.5]);
    addPart(bodyRoot, roundedBox(width * 0.62, 0.06, 0.04, 0.02, 1), shared.license, [0, 0.68, -length * 0.512]);
    addPart(bodyRoot, new THREE.BoxGeometry(width * 0.82, 1.96, 0.035), shared.white, [0, 1.57, -length * 0.482]);
    addPart(bodyRoot, new THREE.BoxGeometry(0.035, 1.9, 0.04), shared.darkChrome, [0, 1.57, -length * 0.502]);
    for (const z of [length * 0.34]) {
      for (const x of [-width * 0.47, width * 0.47]) {
        const wheel = createWheel(config, x, z);
        root.add(wheel.steer);
        wheels.push({ ...wheel, front: true });
      }
    }
    for (const z of [-length * 0.24, -length * 0.39]) {
      for (const x of [-width * 0.47, width * 0.47]) {
        const wheel = createWheel(config, x, z);
        root.add(wheel.steer);
        wheels.push({ ...wheel, front: false });
      }
    }
  }

  mergeStaticBody(bodyRoot);
  const doors = createVehicleDoors(root, config, type, paint);
  const driver = options.driver
    ? (type === 'motorcycle' ? createRiderSilhouette(options.driverVariant ?? 0) : createDriverSilhouette(options.driverVariant ?? 0))
    : null;
  if (driver) bodyRoot.add(driver);
  root.add(createBlobShadow(width * (type === 'motorcycle' ? 1.3 : 1.48), length * 1.2, type === 'motorcycle' ? 0.62 : 0.92));
  root.traverse((child) => {
    if (child.isMesh) {
      child.castShadow = false;
      child.receiveShadow = true;
    }
  });
  root.userData.vehicle = {
    config,
    type,
    label: config.label,
    color,
    bodyRoot,
    driver,
    wheels,
    emergencyLights,
    doors,
    speed: 0,
    steering: 0,
    occupied: false,
    isPlayer: false,
    isPolice: false,
    route: null,
    velocity: new THREE.Vector3(),
    impactVelocity: new THREE.Vector3(),
    impactSpin: 0,
    lastCollisionTime: 0,
    collisionHits: 0,
    collisionLimit: type === 'truck' ? 30 : type === 'motorcycle' ? 10 : 15,
    health: 100,
    maxHealth: 100,
    burning: false,
    burnTimer: 0,
    nextBurnEffect: 0,
    nextSmokeAt: 0,
    destroyed: false,
  };
  root.userData.collisionRadius = width * (type === 'motorcycle' ? 0.72 : 0.56);
  root.userData.halfLength = length * 0.5;
  return root;
}

export function createVehicle(type = 'sedan', options = {}) {
  const config = VEHICLE_TYPES[type] ?? VEHICLE_TYPES.sedan;
  const color = options.color ?? (type === 'taxi' ? 0xf4b91f : type === 'police' ? 0xe9edf2 : 0xd74353);
  if (type === 'motorcycle' || type === 'truck') return makeSpecialVehicle(type, config, color, options);
  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);

  const paint = carPaint(color);
  const width = config.width;
  const length = config.length;
  const wheelRadius = config.wheelRadius;
  const convertible = type === 'convertible';
  const bodyHoodY = type === 'van' ? 0.94 : type === 'suv' ? 1.04 : type === 'muscle' ? 0.91 : type === 'sports' ? 0.8 : type === 'compact' ? 0.84 : 0.86;

  addPart(bodyRoot, createBodyShellGeometry(config, type), paint, [0, 0, 0]);
  addPart(bodyRoot, roundedBox(width * 0.98, 0.14, length * 0.265, 0.07, 2), paint, [0, 0.86, length * 0.33]);
  addPart(bodyRoot, roundedBox(width * 0.97, 0.14, length * 0.24, 0.07, 2), paint, [0, 0.85, -length * 0.35]);
  addPart(bodyRoot, roundedBox(width * 1.012, 0.09, length * 0.76, 0.04, 2), shared.darkChrome, [0, 0.36, 0]);
  addPart(bodyRoot, roundedBox(width * 0.86, 0.1, length * 0.18, 0.03, 2), shared.black, [0, 0.39, length * 0.45]);

  if (!convertible) {
    const cabin = new THREE.Mesh(
      createCabinGeometry(config.cabinLength, width * 0.78, config.cabinHeight),
      shared.glass,
    );
    cabin.position.set(0, 0.81, -0.1);
    cabin.castShadow = true;
    bodyRoot.add(cabin);

    addPart(
      bodyRoot,
      roundedBox(width * 0.69, 0.055, config.cabinLength * 0.62, 0.028, 2),
      paint,
      [0, 0.88 + config.cabinHeight, -0.11],
    );

    const pillarHeight = config.cabinHeight * 0.71;
    for (const x of [-width * 0.35, width * 0.35]) {
      for (const z of [-config.cabinLength * 0.29, config.cabinLength * 0.25]) {
        addPart(bodyRoot, roundedBox(0.045, pillarHeight, 0.07, 0.015, 1), paint, [x, 0.94 + pillarHeight * 0.45, z]);
      }
    }
  } else {
    // Open-top cockpit: a low chrome-framed windshield, a rear deck and a
    // visible cabin instead of a glass utility box.
    addPart(bodyRoot, roundedBox(width * 0.76, 0.07, 0.15, 0.025, 2), shared.chrome, [0, 1.18, config.cabinLength * 0.23]);
    addPart(bodyRoot, new THREE.BoxGeometry(width * 0.72, 0.48, 0.025), shared.glass, [0, 1.41, config.cabinLength * 0.235], [-0.12, 0, 0]);
    for (const x of [-width * 0.36, width * 0.36]) {
      addPart(bodyRoot, new THREE.BoxGeometry(0.055, 0.58, 0.055), shared.chrome, [x, 1.37, config.cabinLength * 0.23], [-0.12, 0, 0]);
    }
    addPart(bodyRoot, roundedBox(width * 0.76, 0.12, 0.9, 0.04, 2), paint, [0, 0.92, -config.cabinLength * 0.34]);
    addPart(bodyRoot, roundedBox(width * 0.68, 0.055, 0.76, 0.025, 2), shared.interior, [0, 0.99, -config.cabinLength * 0.34]);
  }

  // Arched fenders, door cuts, handles and side trim sharpen the silhouette.
  for (const z of [-length * 0.31, length * 0.31]) {
    for (const x of [-width * 0.5 - 0.015, width * 0.5 + 0.015]) {
      addPart(bodyRoot, new THREE.TorusGeometry(wheelRadius * 1.02, 0.042, 5, 22, Math.PI), shared.black, [x + Math.sign(x) * 0.018, wheelRadius + 0.04, z], [0, Math.PI / 2, 0]);
    }
  }
  for (const side of [-1, 1]) {
    const x = side * (width * 0.5 + 0.012);
    addPart(bodyRoot, new THREE.BoxGeometry(0.014, 0.34, 0.014), shared.darkChrome, [x, 0.7, length * 0.09]);
    addPart(bodyRoot, roundedBox(0.028, 0.045, 0.24, 0.014, 2), shared.darkChrome, [x + side * 0.015, 0.82, length * 0.11]);
    addPart(bodyRoot, new THREE.BoxGeometry(0.025, 0.06, 0.12), shared.headlight, [x + side * 0.025, 0.68, length * 0.43]);
    addPart(bodyRoot, roundedBox(0.075, 0.045, length * 0.5, 0.018, 2), shared.black, [x, 0.38, -0.05]);
  }

  // Visible cabin interior: dashboard, seats and steering wheel read through the tinted glass.
  addPart(bodyRoot, roundedBox(width * 0.68, 0.13, 0.34, 0.035, 2), shared.interior, [0, 1.02, config.cabinLength * 0.22]);
  for (const x of [-width * 0.22, width * 0.22]) {
    addPart(bodyRoot, roundedBox(width * 0.24, 0.36, 0.5, 0.09, 2), shared.fabric, [x, 1.16, -config.cabinLength * 0.18], [-0.12, 0, 0]);
    addPart(bodyRoot, roundedBox(width * 0.2, 0.16, 0.34, 0.06, 2), shared.interior, [x, 1.35, -config.cabinLength * 0.24], [-0.18, 0, 0]);
  }
  addPart(bodyRoot, new THREE.TorusGeometry(0.15, 0.025, 6, 16), shared.darkChrome, [-width * 0.2, 1.19, config.cabinLength * 0.2], [Math.PI / 2 - 0.24, 0, 0]);
  addPart(bodyRoot, new THREE.BoxGeometry(0.035, 0.2, 0.035), shared.darkChrome, [-width * 0.2, 1.11, config.cabinLength * 0.22], [0.22, 0, 0]);

  // Modern front fascia: a single dark intake, slim chrome signature and
  // flush LED lamps replace the earlier row of vintage grille slats.
  addPart(bodyRoot, roundedBox(width * 0.6, 0.15, 0.032, 0.025, 2), shared.black, [0, 0.65, length * 0.512]);
  addPart(bodyRoot, roundedBox(width * 0.64, 0.012, 0.018, 0.006, 1), shared.chrome, [0, 0.735, length * 0.522]);
  for (const x of [-width * 0.33, width * 0.33]) {
    addPart(bodyRoot, roundedBox(width * 0.24, 0.055, 0.025, 0.018, 2), shared.headlight, [x, 0.79, length * 0.511]);
    addPart(bodyRoot, roundedBox(width * 0.23, 0.012, 0.018, 0.006, 1), shared.white, [x, 0.815, length * 0.524]);
  }
  addPart(bodyRoot, new THREE.BoxGeometry(width * 0.78, 0.025, 0.075), shared.black, [0, 0.32, length * 0.51]);
  addPart(bodyRoot, roundedBox(width * 0.16, 0.045, 0.02, 0.012, 2), shared.chrome, [0, 0.49, length * 0.518]);

  // Wipers and exhaust tips are small, but make the car read as a manufactured object.
  addPart(bodyRoot, new THREE.BoxGeometry(width * 0.32, 0.018, 0.025), shared.black, [-width * 0.13, 1.28, config.cabinLength * 0.37], [0.14, 0, 0.17]);
  for (const x of [-width * 0.22, width * 0.22]) {
    addPart(bodyRoot, new THREE.CylinderGeometry(0.045, 0.055, 0.13, 12), shared.darkChrome, [x, 0.34, -length * 0.53], [Math.PI / 2, 0, 0]);
  }

  for (const x of [-width * 0.57, width * 0.57]) {
    const side = Math.sign(x);
    addPart(bodyRoot, new THREE.BoxGeometry(0.12, 0.035, 0.045), shared.darkChrome, [x - side * 0.06, 0.91, config.cabinLength * 0.2], [0, 0, side * 0.28]);
    addPart(bodyRoot, roundedBox(0.24, 0.12, 0.17, 0.045, 2), paint, [x, 0.92, config.cabinLength * 0.2]);
    addPart(bodyRoot, new THREE.BoxGeometry(0.16, 0.07, 0.025), shared.glass, [x + side * 0.03, 0.94, config.cabinLength * 0.2 + 0.085]);
    addPart(bodyRoot, new THREE.BoxGeometry(0.008, 0.075, 0.145), shared.chrome, [x + side * 0.095, 0.93, config.cabinLength * 0.2]);
  }

  // Layered grille, fog lamps, hood badge and antenna add near-camera
  // information that reads clearly without extra materials or draw calls.
  for (let i = 0; i < 4; i += 1) {
    addPart(bodyRoot, new THREE.BoxGeometry(width * (0.48 + i * 0.018), 0.012, 0.014), shared.chrome, [0, 0.58 + i * 0.038, length * 0.518]);
  }
  for (const x of [-width * 0.38, width * 0.38]) {
    addPart(bodyRoot, new THREE.CylinderGeometry(0.045, 0.045, 0.018, 12), shared.headlight, [x, 0.53, length * 0.52], [Math.PI / 2, 0, 0]);
  }
  addPart(bodyRoot, new THREE.CylinderGeometry(0.035, 0.05, 0.032, 12), shared.chrome, [0, 0.78, length * 0.522], [Math.PI / 2, 0, 0]);
  addPart(bodyRoot, new THREE.CylinderGeometry(0.009, 0.014, 0.46, 6), shared.darkChrome, [width * 0.32, 1.02, -config.cabinLength * 0.38], [0.13, 0, -0.06]);

  addPart(bodyRoot, roundedBox(width * 0.95, 0.1, 0.09, 0.025, 2), paint, [0, 0.44, length * 0.5]);
  addPart(bodyRoot, roundedBox(width * 0.93, 0.16, 0.06, 0.02, 2), shared.black, [0, 0.66, length * 0.505]);
  addPart(bodyRoot, roundedBox(width * 0.47, 0.1, 0.035, 0.02, 2), shared.white, [0, 0.52, length * 0.507]);
  addPart(bodyRoot, roundedBox(width * 0.72, 0.055, 0.035, 0.012, 1), shared.black, [0, 0.39, length * 0.507]);

  addPart(bodyRoot, roundedBox(width * 0.84, 0.055, 0.028, 0.015, 2), shared.tailLight, [0, 0.76, -length * 0.512]);
  for (const x of [-width * 0.35, width * 0.35]) {
    addPart(bodyRoot, roundedBox(width * 0.16, 0.075, 0.025, 0.018, 2), shared.tailLight, [x, 0.725, -length * 0.514]);
  }

  addPart(bodyRoot, roundedBox(width * 0.96, 0.17, 0.1, 0.035, 2), paint, [0, 0.47, -length * 0.505]);
  addPart(bodyRoot, roundedBox(width * 0.7, 0.08, 0.055, 0.02, 2), shared.black, [0, 0.34, -length * 0.515]);
  addPart(bodyRoot, roundedBox(width * 0.32, 0.09, 0.02, 0.012, 1), shared.white, [0, 0.51, -length * 0.535]);

  if (type === 'sports') {
    addPart(bodyRoot, new THREE.BoxGeometry(width * 0.82, 0.055, 0.22), paint, [0, 1.02, -length * 0.46]);
    addPart(bodyRoot, new THREE.BoxGeometry(0.06, 0.25, 0.07), paint, [-width * 0.35, 0.89, -length * 0.45]);
    addPart(bodyRoot, new THREE.BoxGeometry(0.06, 0.25, 0.07), paint, [width * 0.35, 0.89, -length * 0.45]);
    for (const side of [-1, 1]) {
      addPart(bodyRoot, roundedBox(0.035, 0.16, 0.48, 0.018, 1), shared.black, [side * (width * 0.507), 0.62, -0.02]);
      addPart(bodyRoot, new THREE.BoxGeometry(0.02, 0.035, 0.33), shared.chrome, [side * (width * 0.528), 0.67, -0.02]);
    }
  }

  if (type === 'muscle') {
    addPart(bodyRoot, roundedBox(width * 0.36, 0.07, 0.34, 0.025, 2), shared.black, [0, 0.94, length * 0.24]);
    for (const x of [-width * 0.085, width * 0.085]) {
      addPart(bodyRoot, new THREE.BoxGeometry(width * 0.055, 0.012, length * 0.66), shared.white, [x, bodyHoodY + 0.095, -length * 0.03]);
    }
    addPart(bodyRoot, new THREE.BoxGeometry(width * 0.68, 0.045, 0.18), paint, [0, 1.0, -length * 0.44]);
  }

  if (type === 'compact') {
    addPart(bodyRoot, new THREE.BoxGeometry(width * 0.7, 0.045, 0.2), paint, [0, 0.98, -length * 0.45]);
    addPart(bodyRoot, new THREE.BoxGeometry(width * 0.48, 0.035, 0.08), paint, [0, 1.03, -length * 0.49]);
  }

  if (type === 'van') {
    for (const side of [-1, 1]) {
      addPart(bodyRoot, new THREE.BoxGeometry(0.045, 0.055, config.cabinLength * 0.88), shared.darkChrome, [side * width * 0.36, 1.72, -0.12]);
      addPart(bodyRoot, new THREE.BoxGeometry(0.035, 0.18, config.cabinLength * 0.55), paint, [side * (width * 0.5 + 0.012), 1.08, -0.16]);
    }
    addPart(bodyRoot, new THREE.BoxGeometry(width * 0.76, 0.06, 1.55), shared.black, [0, 1.73, -0.12]);
    addPart(bodyRoot, new THREE.BoxGeometry(width * 0.62, 0.04, 2.0), shared.darkChrome, [0, 1.79, -0.12]);
    for (const side of [-1, 1]) {
      const board = addPart(bodyRoot, new THREE.CapsuleGeometry(0.18, 1.7, 5, 12), side > 0 ? paint : shared.white, [side * 0.3, 1.91, -0.2], [Math.PI / 2, 0.08 * side, 0]);
      board.scale.set(1.4, 1, 0.16);
      addPart(bodyRoot, new THREE.BoxGeometry(0.035, 0.08, 1.15), shared.darkChrome, [side * 0.3, 1.86, -0.2]);
    }
  }

  if (type === 'suv') {
    addPart(bodyRoot, new THREE.BoxGeometry(width * 0.85, 0.05, 0.08), shared.darkChrome, [0, 0.76, length * 0.502]);
    for (const x of [-width * 0.42, width * 0.42]) {
      addPart(bodyRoot, new THREE.CylinderGeometry(0.075, 0.075, 0.06, 12), shared.headlight, [x, 0.83, length * 0.515], [Math.PI / 2, 0, 0]);
    }
    for (const side of [-1, 1]) {
      addPart(bodyRoot, new THREE.BoxGeometry(0.055, 0.055, config.cabinLength * 0.72), shared.darkChrome, [side * width * 0.33, 1.78, -0.14]);
      for (const z of [-config.cabinLength * 0.24, 0, config.cabinLength * 0.24]) {
        addPart(bodyRoot, new THREE.BoxGeometry(0.48, 0.04, 0.05), shared.darkChrome, [side * width * 0.27, 1.82, z]);
      }
    }
  }

  if (type === 'taxi') {
    addPart(bodyRoot, roundedBox(width * 0.37, 0.15, 0.4, 0.04, 2), shared.white, [0, 0.89 + config.cabinHeight + 0.11, -0.1]);
    const sign = addPart(bodyRoot, new THREE.BoxGeometry(width * 0.31, 0.06, 0.27), MAT.neonAmber(), [0, 0.89 + config.cabinHeight + 0.2, -0.1]);
    sign.castShadow = false;
    for (const side of [-1, 1]) {
      for (let i = 0; i < 8; i += 1) {
        addPart(bodyRoot, new THREE.BoxGeometry(0.018, 0.09, 0.16), i % 2 ? shared.black : shared.white, [side * (width * 0.508), 0.64, -0.85 + i * 0.21]);
      }
    }
  }

  if (type === 'police') {
    for (const side of [-1, 1]) {
      addPart(bodyRoot, new THREE.BoxGeometry(0.02, 0.12, 1.34), shared.white, [side * (width * 0.508), 0.82, -0.18]);
      addPart(bodyRoot, new THREE.BoxGeometry(0.022, 0.055, 0.72), shared.black, [side * (width * 0.515), 0.74, -0.18]);
    }
  }

  let emergencyLights = null;
  if (type === 'police') {
    addPart(bodyRoot, new THREE.BoxGeometry(width * 0.89, 0.18, length * 0.37), shared.black, [0, 0.72, 0]);
    addPart(bodyRoot, new THREE.BoxGeometry(width * 0.38, 0.075, 0.02), shared.white, [-width * 0.22, 0.75, length * 0.29]);
    addPart(bodyRoot, new THREE.BoxGeometry(width * 0.38, 0.075, 0.02), shared.white, [width * 0.22, 0.75, length * 0.29]);
    emergencyLights = addLightBar(bodyRoot, config);
  }

  const wheels = [];
  for (const z of [-length * 0.31, length * 0.31]) {
    for (const x of [-width * 0.5 + 0.02, width * 0.5 - 0.02]) {
      const wheel = createWheel(config, x, z);
      root.add(wheel.steer);
      wheels.push({ ...wheel, front: z > 0 });
    }
  }

  mergeStaticBody(bodyRoot);
  const doors = createVehicleDoors(root, config, type, paint);
  const driver = options.driver ? createDriverSilhouette(options.driverVariant ?? 0) : null;
  if (driver) bodyRoot.add(driver);
  const blob = createBlobShadow(width * 1.42, length * 1.22, 0.9);
  root.add(blob);

  root.traverse((child) => {
    if (child.isMesh) {
      child.castShadow = false;
      child.receiveShadow = true;
    }
  });

  root.userData.vehicle = {
    config,
    type,
    label: config.label,
    color,
    bodyRoot,
    driver,
    wheels,
    emergencyLights,
    doors,
    speed: 0,
    steering: 0,
    occupied: false,
    isPlayer: false,
    isPolice: type === 'police',
    route: null,
    velocity: new THREE.Vector3(),
    impactVelocity: new THREE.Vector3(),
    impactSpin: 0,
    lastCollisionTime: 0,
    collisionHits: 0,
    collisionLimit: 15,
    health: 100,
    maxHealth: 100,
    burning: false,
    burnTimer: 0,
    nextBurnEffect: 0,
    nextSmokeAt: 0,
    destroyed: false,
  };
  root.userData.collisionRadius = width * 0.56;
  root.userData.halfLength = length * 0.5;

  return root;
}

let HERO_VEHICLE_MATERIALS;
function heroVehicleMaterials() {
  if (HERO_VEHICLE_MATERIALS) return HERO_VEHICLE_MATERIALS;
  HERO_VEHICLE_MATERIALS = {
    whitewall: new THREE.MeshStandardMaterial({ color: 0xf0e9d8, roughness: 0.68 }),
    redStitch: new THREE.MeshStandardMaterial({ color: 0xa72f42, roughness: 0.78 }),
    creamLeather: new THREE.MeshStandardMaterial({ color: 0xd8c5a5, roughness: 0.72 }),
    gaugeFace: new THREE.MeshStandardMaterial({ color: 0x11151b, roughness: 0.28, metalness: 0.12 }),
    gaugeGlow: new THREE.MeshBasicMaterial({ color: 0xffd184, toneMapped: false }),
    plate: new THREE.MeshStandardMaterial({ color: 0xe7ddc5, roughness: 0.55 }),
    merged: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.44, metalness: 0.28 }),
  };
  return HERO_VEHICLE_MATERIALS;
}

/**
 * Adds the hand-authored near-field details reserved for the three named street
 * heroes. These are kept in one group so the distance LOD can hide them without
 * touching the vehicle's gameplay mesh or wheels.
 */
export function upgradeHeroVehicle(vehicle, style = 'sports') {
  const data = vehicle?.userData?.vehicle;
  if (!data) return null;
  const { width, length, wheelRadius, cabinLength } = data.config;
  const paint = carPaint(data.color);
  const hero = heroVehicleMaterials();
  const detail = new THREE.Group();
  detail.name = `HeroDetail:${style}`;
  detail.userData.heroDetail = true;
  data.heroDetails = detail;
  data.bodyRoot.add(detail);

  const part = (geometry, mat, position, rotation) => addPart(detail, geometry, mat, position, rotation);

  // Shared cockpit upgrades: readable from the chase camera and through the glass.
  part(new THREE.TorusGeometry(0.145, 0.018, 5, 16), hero.creamLeather, [-width * 0.2, 1.19, cabinLength * 0.2], [Math.PI / 2 - 0.24, 0, 0]);
  for (const x of [-width * 0.22, width * 0.22]) {
    part(new THREE.BoxGeometry(0.025, 0.035, 0.34), hero.redStitch, [x, 1.36, -cabinLength * 0.17], [-0.12, 0, 0]);
    part(new THREE.BoxGeometry(0.045, 0.045, 0.32), shared.chrome, [x, 1.3, -cabinLength * 0.17], [-0.12, 0, 0]);
  }
  part(new THREE.CylinderGeometry(0.018, 0.022, 0.17, 6), shared.darkChrome, [width * 0.08, 1.12, cabinLength * 0.13], [0.24, 0, 0]);
  part(new THREE.SphereGeometry(0.035, 8, 6), shared.darkChrome, [width * 0.08, 1.21, cabinLength * 0.135]);
  part(new THREE.BoxGeometry(width * 0.28, 0.05, 0.03), shared.darkChrome, [0, 1.43, cabinLength * 0.31], [-0.08, 0, 0]);
  for (let i = -1; i <= 1; i += 1) {
    part(new THREE.CylinderGeometry(0.042, 0.042, 0.018, 12), hero.gaugeFace, [-width * 0.2 + i * 0.1, 1.11, cabinLength * 0.34], [Math.PI / 2 - 0.08, 0, 0]);
    part(new THREE.CylinderGeometry(0.028, 0.028, 0.02, 12), hero.gaugeGlow, [-width * 0.2 + i * 0.1, 1.114, cabinLength * 0.35], [Math.PI / 2 - 0.08, 0, 0]);
  }

  if (style === 'convertible') {
    for (const side of [-1, 1]) {
      part(new THREE.BoxGeometry(0.025, 0.055, length * 0.66), shared.chrome, [side * (width * 0.513), 0.67, -0.08]);
      part(new THREE.BoxGeometry(0.035, 0.18, 0.82), paint, [side * (width * 0.45), 0.53, -length * 0.43]);
      for (const z of [-length * 0.31, length * 0.31]) {
        part(new THREE.TorusGeometry(wheelRadius * 0.77, 0.035, 5, 22), hero.whitewall, [side * (width * 0.522), wheelRadius + 0.035, z], [0, Math.PI / 2, 0]);
      }
    }
    part(new THREE.BoxGeometry(width * 0.91, 0.12, 0.13), shared.chrome, [0, 0.42, length * 0.51]);
    part(new THREE.BoxGeometry(width * 0.9, 0.11, 0.12), shared.chrome, [0, 0.43, -length * 0.51]);
    part(new THREE.BoxGeometry(0.05, 0.06, length * 0.12), shared.chrome, [0, 0.96, length * 0.45]);
    part(new THREE.SphereGeometry(0.045, 10, 7), shared.chrome, [0, 1.01, length * 0.51]);
    for (const x of [-width * 0.34, width * 0.34]) {
      part(new THREE.TorusGeometry(0.19, 0.035, 5, 20), shared.chrome, [x, 0.79, length * 0.512]);
      part(new THREE.CylinderGeometry(0.17, 0.17, 0.035, 18), shared.headlight, [x, 0.79, length * 0.514], [Math.PI / 2, 0, 0]);
    }
    for (const x of [-width * 0.24, width * 0.24]) {
      part(new THREE.BoxGeometry(0.13, 0.1, 0.22), paint, [x, 0.98, -length * 0.43]);
      part(new THREE.BoxGeometry(0.08, 0.025, 0.18), shared.white, [x, 1.035, -length * 0.43]);
    }
    part(new THREE.TorusGeometry(0.13, 0.02, 5, 16), hero.creamLeather, [-width * 0.2, 1.19, cabinLength * 0.2], [Math.PI / 2 - 0.24, 0, 0]);
  } else if (style === 'sports') {
    for (const side of [-1, 1]) {
      part(new THREE.BoxGeometry(0.06, 0.1, length * 0.56), paint, [side * (width * 0.515), 0.44, -0.04]);
      part(new THREE.BoxGeometry(0.035, 0.15, 0.34), shared.black, [side * (width * 0.508), 0.68, cabinLength * 0.1]);
      part(new THREE.BoxGeometry(0.02, 0.035, 0.32), shared.chrome, [side * (width * 0.528), 0.72, cabinLength * 0.1]);
    }
    part(new THREE.BoxGeometry(width * 0.86, 0.05, 0.36), shared.black, [0, 0.32, length * 0.48]);
    part(new THREE.BoxGeometry(width * 0.78, 0.045, 0.3), shared.black, [0, 0.33, -length * 0.47]);
    for (const x of [-width * 0.3, 0, width * 0.3]) {
      part(new THREE.BoxGeometry(0.055, 0.12, 0.2), shared.black, [x, 0.35, -length * 0.51]);
    }
    part(new THREE.BoxGeometry(width * 0.88, 0.045, 0.34), paint, [0, 1.05, -length * 0.46]);
    for (const x of [-width * 0.42, width * 0.42]) {
      part(new THREE.BoxGeometry(0.05, 0.3, 0.18), paint, [x, 0.9, -length * 0.46]);
    }
    for (const x of [-width * 0.18, width * 0.18]) {
      part(new THREE.BoxGeometry(0.28, 0.025, 0.34), shared.black, [x, 0.925, length * 0.25]);
      for (let i = 0; i < 3; i += 1) part(new THREE.BoxGeometry(0.22, 0.018, 0.035), shared.darkChrome, [x, 0.942, length * 0.25 - 0.1 + i * 0.1]);
    }
  } else {
    for (const side of [-1, 1]) {
      part(new THREE.BoxGeometry(0.035, 0.055, length * 0.52), shared.chrome, [side * (width * 0.513), 0.66, -0.18]);
      part(new THREE.CylinderGeometry(0.045, 0.055, length * 0.36, 10), shared.darkChrome, [side * (width * 0.28), 0.31, -length * 0.47], [Math.PI / 2, 0, 0]);
    }
    part(new THREE.BoxGeometry(width * 0.9, 0.13, 0.12), shared.chrome, [0, 0.44, length * 0.51]);
    part(new THREE.BoxGeometry(width * 0.9, 0.12, 0.12), shared.chrome, [0, 0.44, -length * 0.51]);
    part(new THREE.BoxGeometry(width * 0.44, 0.1, 0.5), shared.black, [0, 0.99, length * 0.25]);
    part(new THREE.BoxGeometry(width * 0.32, 0.055, 0.34), shared.black, [0, 1.05, length * 0.18], [-0.08, 0, 0]);
    for (const x of [-width * 0.23, width * 0.23]) {
      part(new THREE.CylinderGeometry(0.045, 0.045, 0.025, 10), shared.chrome, [x, 1.01, length * 0.43], [Math.PI / 2, 0, 0]);
    }
    part(new THREE.CylinderGeometry(0.05, 0.06, 0.08, 14), hero.gaugeFace, [width * 0.2, 1.12, cabinLength * 0.34], [Math.PI / 2 - 0.08, 0, 0]);
    part(new THREE.CylinderGeometry(0.035, 0.035, 0.085, 14), hero.gaugeGlow, [width * 0.2, 1.123, cabinLength * 0.35], [Math.PI / 2 - 0.08, 0, 0]);
  }

  // The hero package is dense, but it should not add dozens of calls per car.
  // Bake it into one vertex-coloured mesh while preserving every silhouette detail.
  mergeDirectMeshes(detail, { vertexColors: true, material: hero.merged });
  data.heroStyle = style;
  return detail;
}

export function updateVehicleVisual(vehicle, speed, steering, dt, brake = false) {
  const data = vehicle.userData.vehicle;
  if (data.destroyed) return;
  const wheels = data.wheels;
  const spinAmount = speed * dt / data.config.wheelRadius;
  wheels.forEach((wheel) => {
    wheel.spin.rotation.x += spinAmount;
    wheel.steer.rotation.y = wheel.front ? -steering * 0.43 : 0;
  });

  const speedNormalized = clamp(Math.abs(speed) / data.config.maxSpeed, 0, 1);
  const lean = data.type === 'motorcycle' ? 0.34 : data.type === 'truck' ? 0.018 : 0.045;
  data.bodyRoot.rotation.z = THREE.MathUtils.damp(data.bodyRoot.rotation.z, -steering * lean * speedNormalized, 8, dt);
  const pitch = data.type === 'motorcycle' ? 0.034 : 0.018;
  data.bodyRoot.rotation.x = THREE.MathUtils.damp(data.bodyRoot.rotation.x, brake ? speedNormalized * pitch : -speedNormalized * 0.005, 6, dt);

  if (data.emergencyLights) {
    const phase = performance.now() * 0.012 + data.emergencyLights.phase;
    const redOn = Math.sin(phase) > 0;
    data.emergencyLights.red.material.emissiveIntensity = redOn ? 6 : 0.3;
    data.emergencyLights.blue.material.emissiveIntensity = redOn ? 0.3 : 6;
  }
}

export function vehicleTypeForArea(x, z, random) {
  const roll = random();
  if (roll < 0.055) return 'motorcycle';
  if (roll < 0.105) return 'truck';
  if (roll < 0.17) return 'sports';
  if (roll < 0.235) return 'muscle';
  if (roll < 0.315) return 'compact';
  if (roll < 0.39) return 'van';
  if (Math.abs(x) > 160 || Math.abs(z) > 160) return roll < 0.67 ? 'suv' : 'sedan';
  return roll < 0.77 ? 'sedan' : 'suv';
}

export const VEHICLE_CONFIGS = VEHICLE_TYPES;
