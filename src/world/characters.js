import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { roundedBox, choose, mergeDirectMeshes, clamp } from '../utils.js';
import { createBlobShadow } from './shadows.js';

const GEO = {
  head: new THREE.SphereGeometry(0.16, 18, 14),
  ear: new THREE.SphereGeometry(0.035, 8, 6),
  nose: new THREE.ConeGeometry(0.027, 0.06, 8),
  eye: new THREE.SphereGeometry(0.012, 6, 4),
  brow: new THREE.BoxGeometry(0.056, 0.008, 0.008),
  hair: new THREE.SphereGeometry(0.166, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.58),
  torso: new THREE.CapsuleGeometry(0.235, 0.23, 5, 12),
  pelvis: roundedBox(0.38, 0.2, 0.24, 0.055, 2),
  neck: new THREE.CylinderGeometry(0.075, 0.085, 0.11, 10),
  upperArm: new THREE.CapsuleGeometry(0.069, 0.19, 4, 9),
  forearm: new THREE.CapsuleGeometry(0.058, 0.17, 4, 9),
  hand: new THREE.SphereGeometry(0.072, 10, 8),
  thigh: new THREE.CapsuleGeometry(0.096, 0.24, 4, 9),
  calf: new THREE.CapsuleGeometry(0.078, 0.2, 4, 9),
  shoe: roundedBox(0.19, 0.11, 0.34, 0.045, 2),
  belt: roundedBox(0.39, 0.055, 0.25, 0.018, 1),
  shirtPanel: roundedBox(0.22, 0.37, 0.025, 0.025, 1),
  pocket: roundedBox(0.11, 0.13, 0.018, 0.02, 1),
  finger: new THREE.CapsuleGeometry(0.017, 0.055, 3, 6),
  hairClump: new THREE.SphereGeometry(0.075, 8, 6),
  lapel: new THREE.BoxGeometry(0.105, 0.3, 0.028),
  cuff: new THREE.CylinderGeometry(0.073, 0.078, 0.075, 9),
  eyeRing: new THREE.TorusGeometry(0.022, 0.004, 4, 10),
};

const SKIN_TONES = [0xf1c6a8, 0xd9a17f, 0xad7354, 0x7e4f39, 0x5b392d, 0xe8b995];
const HAIR_COLORS = [0x181318, 0x35231d, 0x6f4a2e, 0xb98b54, 0xc9c1b6, 0x262033];
const OUTFITS = [
  { shirt: 0x16161c, pants: 0x263044, jacket: 0x7d2148 },
  { shirt: 0xefe9dc, pants: 0x4e3627, jacket: 0x183d55 },
  { shirt: 0xda4b64, pants: 0x171a20, jacket: 0xf0b354 },
  { shirt: 0x1d705c, pants: 0x8f826f, jacket: 0x252c35 },
  { shirt: 0x302746, pants: 0x18201e, jacket: 0xb24e3a },
  { shirt: 0xbad8df, pants: 0x394e79, jacket: 0x98a7ad },
];

function standard(color, roughness = 0.8) {
  return new THREE.MeshStandardMaterial({ color, roughness });
}

function part(parent, geometry, material, position, rotation) {
  if (geometry.groups?.length) geometry.clearGroups();
  const mesh = new THREE.Mesh(geometry, material);
  if (position) mesh.position.set(position[0], position[1], position[2]);
  if (rotation) mesh.rotation.set(rotation[0], rotation[1], rotation[2]);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

const CHARACTER_ASSET_BASE = `${import.meta.env.BASE_URL}assets/characters/`;
const PLAYER_OUTFIT_BASE = `${CHARACTER_ASSET_BASE}player/`;
export const DEFAULT_PLAYER_OUTFIT = 'coast-casual';
export const PLAYER_OUTFITS = [
  {
    id: 'neon-runner',
    name: 'SALT RUNNER',
    label: '盐风跑者',
    description: '蓝灰机能外套与护膝，适合沿海公路长途巡游。',
    url: `${PLAYER_OUTFIT_BASE}neon-runner.glb`,
    preview: `${PLAYER_OUTFIT_BASE}previews/neon-runner.png`,
    accent: '#7ca195',
  },
  {
    id: 'punk-wave',
    name: 'TIDAL PUNK',
    label: '潮汐朋克',
    description: '褪色红鸡冠头、旧白背心与磨破牛仔。',
    url: `${PLAYER_OUTFIT_BASE}punk-wave.glb`,
    preview: `${PLAYER_OUTFIT_BASE}previews/punk-wave.png`,
    accent: '#c56d5a',
  },
  {
    id: 'violet-hoodie',
    name: 'DUSK SIGNAL',
    label: '暮色卫衣',
    description: '灰紫卫衣搭配短裤，像一张晒旧的度假照片。',
    url: `${PLAYER_OUTFIT_BASE}violet-hoodie.glb`,
    preview: `${PLAYER_OUTFIT_BASE}previews/violet-hoodie.png`,
    accent: '#8b7f78',
  },
  {
    id: 'coast-casual',
    name: 'COAST CASUAL',
    label: '海岸休闲',
    description: '浅色短袖、深色牛仔与红色运动鞋。',
    url: `${PLAYER_OUTFIT_BASE}coast-casual.glb`,
    preview: `${PLAYER_OUTFIT_BASE}previews/coast-casual.png`,
    accent: '#d8b16d',
  },
  {
    id: 'dock-worker',
    name: 'DOCK WORKER',
    label: '码头工装',
    description: '耐磨工装裤、短袖和护目镜，实用主义配色。',
    url: `${PLAYER_OUTFIT_BASE}dock-worker.glb`,
    preview: `${PLAYER_OUTFIT_BASE}previews/dock-worker.png`,
    accent: '#c9a46a',
  },
  {
    id: 'orbit-armor',
    name: 'ORBIT ARMOR',
    label: '轨道装甲',
    description: '轻量科幻装甲，带完整护具与头盔。',
    url: `${PLAYER_OUTFIT_BASE}orbit-armor.glb`,
    preview: `${PLAYER_OUTFIT_BASE}previews/orbit-armor.png`,
    accent: '#8baeb5',
  },
];
export const PLAYER_COLORWAYS = [
  { id: 'original', label: '原色', tint: 0xffffff },
  { id: 'vice', label: '珊瑚红', tint: 0xc56d5a },
  { id: 'aqua', label: '海玻璃', tint: 0x7ca195 },
  { id: 'sunset', label: '落日橙', tint: 0xd58a52 },
  { id: 'mint', label: '鼠尾草', tint: 0x8a9a78 },
  { id: 'violet', label: '暮色灰', tint: 0x8b7f78 },
  { id: 'gold', label: '海岸金', tint: 0xe7c36c },
  { id: 'ice', label: '晒白', tint: 0xd9d2c2 },
];

export const WARDROBE_SLOTS = [
  { id: 'head', label: '头部', kicker: 'HEAD', description: '发型、面部与头部轮廓。' },
  { id: 'top', label: '上衣', kicker: 'TOP', description: '决定角色上半身主造型。' },
  { id: 'outer', label: '外套', kicker: 'OUTER', description: '叠穿壳层，增加轮廓和层次。' },
  { id: 'bottom', label: '下装', kicker: 'BOTTOM', description: '裤装、裙装与护腿。' },
  { id: 'shoes', label: '鞋子', kicker: 'SHOES', description: '鞋型与脚步轮廓。' },
  { id: 'accessory', label: '配饰', kicker: 'ACCESSORY', description: '头盔、背包、墨镜与金属配饰。' },
];

export const OUTER_LAYERS = [
  { id: 'none', label: '无外套', description: '保留上衣原始轮廓。', sourceOutfitId: null, tint: 0xffffff, unlockLevel: 1, price: 0 },
  { id: 'neon-shell', label: '海盐机能壳', description: '轻薄壳层与海玻璃般的低反光。', sourceOutfitId: 'neon-runner', tint: 0x7ca195, unlockLevel: 1, price: 0 },
  { id: 'coast-overshirt', label: '海岸罩衫', description: '宽松亚麻罩衫，适合白天海岸。', sourceOutfitId: 'coast-casual', tint: 0xd8b16d, unlockLevel: 2, price: 400 },
  { id: 'violet-hood', label: '暮色连帽层', description: '宽松连帽外壳与灰紫阴影。', sourceOutfitId: 'violet-hoodie', tint: 0x8b7f78, unlockLevel: 3, price: 650 },
  { id: 'orbit-harness', label: '远航护具', description: '机能护甲外壳，轮廓更硬朗。', sourceOutfitId: 'orbit-armor', tint: 0x8baeb5, unlockLevel: 4, price: 1200 },
];

export const ACCESSORIES = [
  { id: 'none', label: '无配饰', description: '保持干净轮廓。', kind: 'none', unlockLevel: 1, price: 0 },
  { id: 'shades', label: '旧片墨镜', description: '低反光黑色镜片。', kind: 'shades', unlockLevel: 1, price: 0 },
  { id: 'chain', label: '海岸链饰', description: '胸前金属链条。', kind: 'chain', unlockLevel: 1, price: 0 },
  { id: 'headset', label: '无线耳机', description: '头梁与双耳罩。', kind: 'headset', unlockLevel: 2, price: 300 },
  { id: 'backpack', label: '海岸背包', description: '背部机能收纳包。', kind: 'backpack', unlockLevel: 3, price: 450 },
  { id: 'visor', label: '航海面罩', description: '半透明海玻璃护目镜。', kind: 'visor', unlockLevel: 4, price: 900 },
];

export const DEFAULT_APPEARANCE = Object.freeze({
  head: 'coast-casual',
  top: 'coast-casual',
  outer: 'none',
  bottom: 'coast-casual',
  shoes: 'coast-casual',
  accessory: 'shades',
});

const PLAYER_OUTFIT_BY_ID = new Map(PLAYER_OUTFITS.map((outfit) => [outfit.id, outfit]));
const PLAYER_COLORWAY_BY_ID = new Map(PLAYER_COLORWAYS.map((colorway) => [colorway.id, colorway]));
const OUTER_LAYER_BY_ID = new Map(OUTER_LAYERS.map((item) => [item.id, item]));
const ACCESSORY_BY_ID = new Map(ACCESSORIES.map((item) => [item.id, item]));
const playerOutfitModels = new Map();
const playerOutfitLoads = new Map();

const REGION_PATTERNS = {
  head: /_Head(?:_\d+)?$/i,
  top: /_Body(?:_\d+)?$/i,
  bottom: /_Legs(?:_\d+)?$/i,
  shoes: /_Feet(?:_\d+)?$/i,
};

function validOutfitId(value, fallback) {
  return PLAYER_OUTFIT_BY_ID.has(value) ? value : fallback;
}

export function normalizeAppearance(value = {}) {
  const legacy = value.outfitId ?? value.outfit;
  return {
    head: validOutfitId(value.head, validOutfitId(legacy, DEFAULT_APPEARANCE.head)),
    top: validOutfitId(value.top, validOutfitId(legacy, DEFAULT_APPEARANCE.top)),
    outer: OUTER_LAYER_BY_ID.has(value.outer) ? value.outer : DEFAULT_APPEARANCE.outer,
    bottom: validOutfitId(value.bottom, validOutfitId(legacy, DEFAULT_APPEARANCE.bottom)),
    shoes: validOutfitId(value.shoes, validOutfitId(legacy, DEFAULT_APPEARANCE.shoes)),
    accessory: ACCESSORY_BY_ID.has(value.accessory) ? value.accessory : DEFAULT_APPEARANCE.accessory,
  };
}

export function wardrobeItemsForSlot(slotId) {
  if (slotId === 'outer') return OUTER_LAYERS;
  if (slotId === 'accessory') return ACCESSORIES;
  return PLAYER_OUTFITS.map((outfit) => ({ ...outfit, tint: outfit.accent }));
}

export function getOuterLayer(id = 'none') {
  return OUTER_LAYER_BY_ID.get(id) ?? OUTER_LAYER_BY_ID.get('none');
}

export function getAccessory(id = 'none') {
  return ACCESSORY_BY_ID.get(id) ?? ACCESSORY_BY_ID.get('none');
}

export function validateWardrobeCatalog() {
  const errors = [];
  const outfitIds = new Set(PLAYER_OUTFITS.map((item) => item.id));
  if (outfitIds.size !== PLAYER_OUTFITS.length) errors.push('Outfit ids must be unique.');
  const slotIds = new Set(WARDROBE_SLOTS.map((slot) => slot.id));
  for (const slot of ['head', 'top', 'bottom', 'shoes']) {
    if (!slotIds.has(slot)) errors.push(`Missing wardrobe slot: ${slot}`);
  }
  for (const slot of ['head', 'top', 'bottom', 'shoes']) {
    if (!wardrobeItemsForSlot(slot).every((item) => outfitIds.has(item.id))) errors.push(`Slot ${slot} references an unknown outfit.`);
  }
  for (const slot of ['outer', 'accessory']) {
    if (!slotIds.has(slot)) errors.push(`Missing wardrobe slot: ${slot}`);
    if (!wardrobeItemsForSlot(slot).length) errors.push(`Slot ${slot} has no items.`);
  }
  return errors;
}

export function appearanceFingerprint(appearance = DEFAULT_APPEARANCE, colorwayId = 'original') {
  const normalized = normalizeAppearance(appearance);
  return `${WARDROBE_SLOTS.map((slot) => normalized[slot.id]).join('|')}::${colorwayId}`;
}

export function getPlayerOutfit(outfitId = DEFAULT_PLAYER_OUTFIT) {
  return PLAYER_OUTFIT_BY_ID.get(outfitId) ?? PLAYER_OUTFIT_BY_ID.get(DEFAULT_PLAYER_OUTFIT);
}

export function getPlayerColorway(colorwayId = 'original') {
  return PLAYER_COLORWAY_BY_ID.get(colorwayId) ?? PLAYER_COLORWAY_BY_ID.get('original');
}

const _parentWorldQuat = new THREE.Quaternion();
const _inverseParentQuat = new THREE.Quaternion();
const _rootWorldQuat = new THREE.Quaternion();
const _relativeQuat = new THREE.Quaternion();
const _targetParentDir = new THREE.Vector3();
const _deltaQuat = new THREE.Quaternion();
const _upperArmDir = new THREE.Vector3();
const _forearmDir = new THREE.Vector3();
const _boneWorld = new THREE.Vector3();
const _childWorld = new THREE.Vector3();
const _currentDirParent = new THREE.Vector3();
const _weaponAimDir = new THREE.Vector3();
const _weaponUp = new THREE.Vector3();
const _weaponRight = new THREE.Vector3();
const _weaponQuat = new THREE.Quaternion();
const _handQuat = new THREE.Quaternion();
const _weaponMatrix = new THREE.Matrix4();

function captureLimbRest(bone, child) {
  const parent = bone.parent;
  const parentWorld = parent.getWorldQuaternion(new THREE.Quaternion());
  const boneWorld = bone.getWorldPosition(new THREE.Vector3());
  const childWorld = child.getWorldPosition(new THREE.Vector3());
  const restDirParent = childWorld.sub(boneWorld).normalize().applyQuaternion(parentWorld.invert());
  return { restQuat: bone.quaternion.clone(), restDirParent };
}

function pointBoneAt(bone, data, desiredRootDir, model) {
  if (!bone?.parent || !data) return;
  const parentWorld = bone.parent.getWorldQuaternion(_parentWorldQuat);
  const rootWorld = model.getWorldQuaternion(_rootWorldQuat);
  _relativeQuat.copy(parentWorld).invert().multiply(rootWorld);
  _targetParentDir.copy(desiredRootDir).normalize().applyQuaternion(_relativeQuat).normalize();
  _deltaQuat.setFromUnitVectors(data.restDirParent, _targetParentDir);
  bone.quaternion.copy(_deltaQuat.multiply(data.restQuat));
  bone.updateWorldMatrix(true, false);
}

function pointBoneAtCurrent(bone, child, desiredRootDir, model) {
  if (!bone?.parent || !child) return;
  model.updateMatrixWorld(true);
  const parentWorld = bone.parent.getWorldQuaternion(new THREE.Quaternion());
  const rootWorld = model.getWorldQuaternion(new THREE.Quaternion());
  bone.getWorldPosition(_boneWorld);
  child.getWorldPosition(_childWorld);
  _inverseParentQuat.copy(parentWorld).invert();
  _currentDirParent.copy(_childWorld).sub(_boneWorld).normalize().applyQuaternion(_inverseParentQuat).normalize();
  _relativeQuat.copy(_inverseParentQuat).multiply(rootWorld);
  _targetParentDir.copy(desiredRootDir).normalize().applyQuaternion(_relativeQuat).normalize();
  _deltaQuat.setFromUnitVectors(_currentDirParent, _targetParentDir);
  bone.quaternion.premultiply(_deltaQuat);
  bone.updateWorldMatrix(true, true);
}

function applyAimArm(rig) {
  if (!rig.bones?.upper_armR) return;
  // Model-local +Z is forward, -X is the character's right side. Solving the
  // limb directions in root space avoids the euler-axis ambiguity of the rig.
  _upperArmDir.set(-0.14, -0.48, 0.866).normalize();
  _forearmDir.set(0.06, 0.1, 0.993).normalize();
  pointBoneAtCurrent(rig.bones.upper_armR, rig.bones.forearmR, _upperArmDir, rig.visual);
  pointBoneAtCurrent(rig.bones.forearmR, rig.bones.handR, _forearmDir, rig.visual);
}

function aimWeapon(rig) {
  const weapon = rig.weapon?.group;
  const hand = rig.bones?.handR;
  if (!weapon || !hand) return;
  rig.visual.getWorldDirection(_weaponAimDir);
  _weaponAimDir.y = 0;
  if (_weaponAimDir.lengthSq() < 0.001) return;
  _weaponAimDir.normalize();
  _weaponUp.set(0, 1, 0);
  _weaponRight.crossVectors(_weaponUp, _weaponAimDir).normalize();
  _weaponUp.crossVectors(_weaponAimDir, _weaponRight).normalize();
  _weaponMatrix.makeBasis(_weaponRight, _weaponUp, _weaponAimDir);
  _weaponQuat.setFromRotationMatrix(_weaponMatrix);
  hand.getWorldQuaternion(_handQuat);
  weapon.quaternion.copy(_handQuat).invert().multiply(_weaponQuat);
}

function loadCharacterModel(loader, url, timeoutMs = 7500) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (gltf) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(gltf);
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    loader.load(url, (gltf) => finish(gltf), undefined, () => finish(null));
  });
}

export function loadPlayerOutfit(outfitId = DEFAULT_PLAYER_OUTFIT, timeoutMs = 30000) {
  const outfit = getPlayerOutfit(outfitId);
  const id = outfit.id;
  if (playerOutfitModels.has(id)) return Promise.resolve(playerOutfitModels.get(id));
  if (playerOutfitLoads.has(id)) return playerOutfitLoads.get(id);
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const promise = loadCharacterModel(loader, outfit.url, timeoutMs).then((gltf) => {
    if (gltf) playerOutfitModels.set(id, gltf);
    return gltf;
  }).finally(() => playerOutfitLoads.delete(id));
  playerOutfitLoads.set(id, promise);
  return promise;
}

export function preloadInitialCharacters(onProgress = null, playerSelection = DEFAULT_PLAYER_OUTFIT) {
  // Only the protagonist's current parts and two crowd variants block the
  // first playable frame. The remaining wardrobe is streamed after boot.
  const requested = typeof playerSelection === 'string'
    ? [getPlayerOutfit(playerSelection).id]
    : Object.values(playerSelection ?? {})
      .filter((value) => typeof value === 'string' && PLAYER_OUTFIT_BY_ID.has(value));
  const selected = requested[0] ?? getPlayerOutfit(DEFAULT_PLAYER_OUTFIT).id;
  const ordered = [...new Set([
    ...requested,
    selected,
    ...PLAYER_OUTFITS.map((entry) => entry.id),
  ])].slice(0, 3);
  let completed = 0;
  const total = ordered.length;
  return Promise.all(ordered.map(async (id) => {
    await loadPlayerOutfit(id, 30000);
    completed += 1;
    onProgress?.(completed, total);
  })).then(() => ({ crowd: playerOutfitModels, player: playerOutfitModels.get(selected) }));
}

export function preloadCrowdCharacters(onProgress = null) {
  const remaining = PLAYER_OUTFITS.map((entry) => entry.id).filter((id) => !playerOutfitModels.has(id));
  let completed = 0;
  return Promise.all(remaining.map(async (id) => {
    await loadPlayerOutfit(id, 30000);
    completed += 1;
    onProgress?.(completed, remaining.length);
  })).then(() => playerOutfitModels);
}

let MAT_WEAPON_VERTEX;
function getWeaponMaterial() {
  if (!MAT_WEAPON_VERTEX) {
    MAT_WEAPON_VERTEX = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.28,
      metalness: 0.72,
    });
  }
  return MAT_WEAPON_VERTEX;
}

function createPistol() {
  const group = new THREE.Group();
  const gunmetal = standard(0x4a535d, 0.24);
  gunmetal.metalness = 0.82;
  const grip = standard(0x18171c, 0.76);
  const accent = standard(0xc8a765, 0.3);
  accent.metalness = 0.7;

  part(group, roundedBox(0.065, 0.085, 0.31, 0.018, 3), gunmetal, [0, 0.055, 0.08]);
  part(group, roundedBox(0.058, 0.15, 0.075, 0.016, 3), grip, [0, -0.045, 0.015], [-0.2, 0, 0]);
  part(group, new THREE.BoxGeometry(0.042, 0.03, 0.2), gunmetal, [0, 0.016, 0.18]);
  part(group, new THREE.BoxGeometry(0.014, 0.018, 0.16), accent, [0, 0.067, 0.12]);
  const trigger = new THREE.Mesh(new THREE.TorusGeometry(0.035, 0.006, 4, 12, Math.PI * 1.35), gunmetal);
  trigger.rotation.y = Math.PI / 2;
  trigger.position.set(0, -0.01, 0.04);
  group.add(trigger);
  const sight = part(group, new THREE.BoxGeometry(0.012, 0.012, 0.018), accent, [0, 0.106, 0.2]);
  sight.castShadow = false;

  const flash = new THREE.Mesh(
    new THREE.SphereGeometry(0.075, 8, 5),
    new THREE.MeshBasicMaterial({
      color: 0xffd780,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  flash.position.set(0, 0.055, 0.3);
  flash.scale.set(0.55, 0.55, 1.8);
  flash.visible = false;
  flash.userData.noMerge = true;
  group.add(flash);
  mergeDirectMeshes(group, { vertexColors: true, material: getWeaponMaterial() });
  return { group, flash };
}

function createSmg() {
  const group = new THREE.Group();
  const gunmetal = standard(0x39424c, 0.22);
  gunmetal.metalness = 0.84;
  const grip = standard(0x15171b, 0.78);
  const accent = standard(0xd1a85f, 0.28);
  accent.metalness = 0.64;
  part(group, roundedBox(0.09, 0.12, 0.46, 0.022, 3), gunmetal, [0, 0.055, 0.12]);
  part(group, roundedBox(0.062, 0.16, 0.085, 0.018, 3), grip, [0, -0.045, 0.03], [-0.18, 0, 0]);
  part(group, roundedBox(0.055, 0.19, 0.1, 0.014, 3), grip, [0, -0.055, 0.2], [0.12, 0, 0]);
  part(group, new THREE.BoxGeometry(0.048, 0.04, 0.31), gunmetal, [0, 0.05, 0.37]);
  part(group, new THREE.BoxGeometry(0.018, 0.022, 0.22), accent, [0, 0.119, 0.22]);
  part(group, new THREE.BoxGeometry(0.07, 0.055, 0.08), gunmetal, [0, 0.092, 0.02]);
  const flash = new THREE.Mesh(
    new THREE.SphereGeometry(0.1, 8, 5),
    new THREE.MeshBasicMaterial({
      color: 0xffcf72,
      transparent: true,
      opacity: 0.96,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  flash.position.set(0, 0.05, 0.54);
  flash.scale.set(0.7, 0.7, 2.2);
  flash.visible = false;
  flash.userData.noMerge = true;
  group.add(flash);
  mergeDirectMeshes(group, { vertexColors: true, material: getWeaponMaterial() });
  return { group, flash };
}

const PLAYER_CLIP_ALIASES = {
  Idle: 'Idle',
  IdleTalk: 'Idle_Neutral',
  Walk: 'Walk',
  Jog: 'Run',
  Sprint: 'Run',
  Aim: 'Idle_Gun_Pointing',
  CrouchIdle: 'Idle_Neutral',
  CrouchWalk: 'Walk',
  DriveLoop: 'Idle_Neutral',
  Reload: 'Interact',
  Shoot: 'Gun_Shoot',
  Interact: 'Interact',
  Hit: 'HitRecieve',
  Death: 'Death',
  PunchJab: 'Punch_Left',
  PunchCross: 'Punch_Right',
  IdleGun: 'Idle_Gun',
};
const PLAYER_LOOPING_ACTIONS = new Set([
  'Idle', 'IdleTalk', 'Walk', 'Jog', 'Sprint', 'Aim', 'CrouchIdle', 'CrouchWalk', 'DriveLoop', 'IdleGun',
]);
const PLAYER_ACCENT_MATERIAL = /(blue|purple|red|pink|orange|green|yellow|cyan|teal)/i;
const SOURCE_WEAPON_NODE = /(pistol|sidearm|weapon|gun)/i;

function isSourceWeaponPart(object) {
  for (let node = object; node; node = node.parent) {
    if (SOURCE_WEAPON_NODE.test(node.name ?? '')) return true;
  }
  return false;
}

function mapPlayerBones(model) {
  const raw = {};
  model.traverse((child) => {
    if (child.isBone) raw[child.name] = child;
  });
  const mapped = {
    ...raw,
    hips: raw.Hips ?? raw.hips,
    spine: raw.Abdomen ?? raw.Spine ?? raw.spine,
    chest: raw.Chest ?? raw.chest,
    neck: raw.Neck ?? raw.neck,
    head: raw.Head ?? raw.head,
    shoulderL: raw.ShoulderL ?? raw['Shoulder.L'] ?? raw.clavicle_l,
    shoulderR: raw.ShoulderR ?? raw['Shoulder.R'] ?? raw.clavicle_r,
    upper_armL: raw.UpperArmL ?? raw['UpperArm.L'] ?? raw.upperarm_l,
    upper_armR: raw.UpperArmR ?? raw['UpperArm.R'] ?? raw.upperarm_r,
    forearmL: raw.LowerArmL ?? raw['LowerArm.L'] ?? raw.lowerarm_l,
    forearmR: raw.LowerArmR ?? raw['LowerArm.R'] ?? raw.lowerarm_r,
    handL: raw.WristL ?? raw['Wrist.L'] ?? raw.HandL ?? raw['Hand.L'] ?? raw.hand_l,
    handR: raw.WristR ?? raw['Wrist.R'] ?? raw.HandR ?? raw['Hand.R'] ?? raw.hand_r,
    thighL: raw.UpperLegL ?? raw['UpperLeg.L'] ?? raw.thigh_l,
    thighR: raw.UpperLegR ?? raw['UpperLeg.R'] ?? raw.thigh_r,
    shinL: raw.LowerLegL ?? raw['LowerLeg.L'] ?? raw.calf_l,
    shinR: raw.LowerLegR ?? raw['LowerLeg.R'] ?? raw.calf_r,
    footL: raw.FootL ?? raw['Foot.L'] ?? raw.foot_l,
    footR: raw.FootR ?? raw['Foot.R'] ?? raw.foot_r,
    'foot.L': raw.FootL ?? raw['Foot.L'] ?? raw.foot_l,
    'foot.R': raw.FootR ?? raw['Foot.R'] ?? raw.foot_r,
  };
  return mapped;
}

function colorPlayerModel(model, colorway) {
  const tint = colorway?.tint ?? 0xffffff;
  model.traverse((child) => {
    if (!child.isMesh) return;
    if (isSourceWeaponPart(child)) {
      child.visible = false;
      return;
    }
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    const cloned = materials.filter(Boolean).map((material) => {
      const next = material.clone();
      if (tint !== 0xffffff && PLAYER_ACCENT_MATERIAL.test(material.name ?? '')) {
        next.color.multiply(new THREE.Color(tint));
      }
      next.roughness = THREE.MathUtils.clamp(next.roughness ?? 0.7, 0.42, 0.9);
      return next;
    });
    child.material = Array.isArray(child.material) ? cloned : cloned[0];
  });
}

// Each Quaternius outfit exposes several material primitives. Bake their solid
// colors into vertex colors and merge every skinned primitive into one mesh so
// the protagonist and a street full of modular NPCs stay at one draw call each.
function compactModularModel(model, colorway) {
  colorPlayerModel(model, colorway);
  const groups = new Map();
  model.traverse((child) => {
    if (!child.isSkinnedMesh || !child.visible || !child.geometry?.attributes?.skinIndex) return;
    if (isSourceWeaponPart(child)) return;
    const parent = child.parent ?? model;
    if (!groups.has(parent)) groups.set(parent, []);
    groups.get(parent).push(child);
  });

  const mergedMeshes = [];
  for (const [parent, primitives] of groups) {
    if (!primitives.length) continue;
    const first = primitives[0];
    const geometries = [];
    for (const primitive of primitives) {
      let geometry = primitive.geometry.clone();
      if (geometry.index) geometry = geometry.toNonIndexed();
      for (const name of Object.keys(geometry.attributes)) {
        if (!['position', 'normal', 'skinIndex', 'skinWeight'].includes(name)) geometry.deleteAttribute(name);
      }
      if (!geometry.attributes.position || !geometry.attributes.skinIndex || !geometry.attributes.skinWeight) {
        geometry.dispose();
        continue;
      }
      if (!geometry.attributes.normal) geometry.computeVertexNormals();
      geometry.morphAttributes = {};
      const material = Array.isArray(primitive.material) ? primitive.material[0] : primitive.material;
      const color = material?.color?.clone?.() ?? new THREE.Color(0xffffff);
      const count = geometry.attributes.position.count;
      const colors = new Float32Array(count * 3);
      for (let i = 0; i < count; i += 1) {
        colors[i * 3] = color.r;
        colors[i * 3 + 1] = color.g;
        colors[i * 3 + 2] = color.b;
      }
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geometries.push(geometry);
    }
    if (!geometries.length) continue;
    const mergedGeometry = geometries.length === 1 ? geometries[0] : mergeGeometries(geometries, false);
    if (!mergedGeometry) {
      for (const geometry of geometries) geometry.dispose();
      continue;
    }
    if (geometries.length > 1) for (const geometry of geometries) geometry.dispose();
    mergedGeometry.computeBoundingBox();
    mergedGeometry.computeBoundingSphere();
    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.64,
      metalness: 0.02,
    });
    const merged = new THREE.SkinnedMesh(mergedGeometry, material);
    merged.name = `ModularCharacterMerged:${parent.name || mergedMeshes.length}`;
    merged.bindMode = first.bindMode;
    merged.position.copy(first.position);
    merged.quaternion.copy(first.quaternion);
    merged.scale.copy(first.scale);
    merged.castShadow = false;
    merged.receiveShadow = true;
    merged.frustumCulled = true;
    merged.bind(first.skeleton, first.bindMatrix);
    parent.add(merged);
    mergedMeshes.push(merged);
    for (const primitive of primitives) {
      primitive.parent?.remove(primitive);
      primitive.geometry?.dispose?.();
      if (Array.isArray(primitive.material)) primitive.material.forEach((entry) => entry?.dispose?.());
      else primitive.material?.dispose?.();
    }
  }

  const leftovers = [];
  model.traverse((child) => {
    if (child.isMesh && !child.isSkinnedMesh) leftovers.push(child);
  });
  for (const primitive of leftovers) {
    primitive.parent?.remove(primitive);
    primitive.geometry?.dispose?.();
    if (Array.isArray(primitive.material)) primitive.material.forEach((entry) => entry?.dispose?.());
    else primitive.material?.dispose?.();
  }
  return mergedMeshes;
}

const NON_TINTABLE_MATERIAL = /(skin|eye|brow|hair|beard)/i;

function materialColorForRegion(material, colorway, tint = null, tintStrength = 0) {
  const color = material?.color?.clone?.() ?? new THREE.Color(0xffffff);
  const materialName = material?.name ?? '';
  if (colorway?.tint !== 0xffffff && PLAYER_ACCENT_MATERIAL.test(materialName)) {
    color.multiply(new THREE.Color(colorway.tint));
  }
  if (tint !== null && tintStrength > 0 && !NON_TINTABLE_MATERIAL.test(materialName)) {
    color.lerp(new THREE.Color(tint), tintStrength);
  }
  return color;
}

function buildRegionGeometry(sourceScene, region, colorway, options = {}) {
  const pattern = REGION_PATTERNS[region];
  if (!pattern || !sourceScene) return null;
  const geometries = [];
  sourceScene.traverse((child) => {
    if (!child.isSkinnedMesh || !child.visible || !pattern.test(child.name ?? '')) return;
    if (isSourceWeaponPart(child) || !child.geometry?.attributes?.skinIndex) return;
    let geometry = child.geometry.clone();
    if (geometry.index) geometry = geometry.toNonIndexed();
    for (const name of Object.keys(geometry.attributes)) {
      if (!['position', 'normal', 'skinIndex', 'skinWeight'].includes(name)) geometry.deleteAttribute(name);
    }
    if (!geometry.attributes.position || !geometry.attributes.skinIndex || !geometry.attributes.skinWeight) {
      geometry.dispose();
      return;
    }
    if (!geometry.attributes.normal) geometry.computeVertexNormals();
    if (options.inflate) {
      const position = geometry.attributes.position;
      const normal = geometry.attributes.normal;
      for (let i = 0; i < position.count; i += 1) {
        position.setXYZ(
          i,
          position.getX(i) + normal.getX(i) * options.inflate,
          position.getY(i) + normal.getY(i) * options.inflate,
          position.getZ(i) + normal.getZ(i) * options.inflate,
        );
      }
      position.needsUpdate = true;
    }
    const material = Array.isArray(child.material) ? child.material[0] : child.material;
    const color = materialColorForRegion(material, colorway, options.tint, options.tintStrength);
    const count = geometry.attributes.position.count;
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      colors[i * 3] = color.r;
      colors[i * 3 + 1] = color.g;
      colors[i * 3 + 2] = color.b;
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.morphAttributes = {};
    geometries.push(geometry);
  });
  if (!geometries.length) return null;
  const merged = geometries.length === 1 ? geometries[0] : mergeGeometries(geometries, false);
  if (!merged) {
    for (const geometry of geometries) geometry.dispose();
    return null;
  }
  if (geometries.length > 1) for (const geometry of geometries) geometry.dispose();
  if (!merged.attributes.normal) merged.computeVertexNormals();
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

function regionTemplates(model) {
  const templates = {};
  model.traverse((child) => {
    if (!child.isSkinnedMesh) return;
    for (const [region, pattern] of Object.entries(REGION_PATTERNS)) {
      if (templates[region] || !pattern.test(child.name ?? '')) continue;
      templates[region] = {
        parent: child.parent ?? model,
        position: child.position.clone(),
        quaternion: child.quaternion.clone(),
        scale: child.scale.clone(),
        bindMode: child.bindMode,
        bindMatrix: child.bindMatrix.clone(),
        skeleton: child.skeleton,
      };
    }
  });
  return templates;
}

function addSkinnedRegion(model, template, geometry, options = {}) {
  if (!template || !geometry) {
    geometry?.dispose?.();
    return null;
  }
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: options.roughness ?? 0.64,
    metalness: options.metalness ?? 0.02,
    side: options.side ?? THREE.FrontSide,
  });
  const mesh = new THREE.SkinnedMesh(geometry, material);
  mesh.name = options.name ?? 'MixedAppearanceRegion';
  mesh.position.copy(template.position);
  mesh.quaternion.copy(template.quaternion);
  mesh.scale.copy(template.scale);
  mesh.bindMode = template.bindMode;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.frustumCulled = true;
  template.parent.add(mesh);
  mesh.bind(template.skeleton, template.bindMatrix);
  return mesh;
}

function makeAccessoryMaterial(color, options = {}) {
  return new THREE.MeshStandardMaterial({
    color,
    roughness: options.roughness ?? 0.42,
    metalness: options.metalness ?? 0.08,
    transparent: Boolean(options.transparent),
    opacity: options.opacity ?? 1,
    emissive: options.emissive ?? 0x000000,
    emissiveIntensity: options.emissiveIntensity ?? 0,
    side: options.side ?? THREE.DoubleSide,
  });
}

function accessoryMesh(geometry, material, position, rotation = null) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(position[0], position[1], position[2]);
  if (rotation) mesh.rotation.set(rotation[0], rotation[1], rotation[2]);
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  return mesh;
}

function createOuterRig(model, outer, colorway) {
  if (!outer || outer.id === 'none' || !outer.sourceOutfitId) return null;
  const accent = outer.tint ?? (colorway?.tint !== 0xffffff ? colorway.tint : 0x7ca195);
  const group = new THREE.Group();
  group.name = `WardrobeOuter:${outer.id}`;
  const shell = makeAccessoryMaterial(accent, {
    roughness: outer.id === 'orbit-harness' ? 0.34 : 0.58,
    metalness: outer.id === 'orbit-harness' ? 0.38 : 0.05,
    transparent: outer.id === 'neon-shell',
    opacity: outer.id === 'neon-shell' ? 0.9 : 1,
    emissive: outer.id === 'neon-shell' ? accent : 0x000000,
    emissiveIntensity: outer.id === 'neon-shell' ? 0.14 : 0,
  });
  const dark = makeAccessoryMaterial(0x1a1b22, { roughness: 0.7, metalness: 0.08 });

  if (outer.id === 'neon-shell') {
    group.add(accessoryMesh(roundedBox(0.5, 0.34, 0.3, 0.07, 2), shell, [0, 1.34, 0.015]));
    group.add(accessoryMesh(roundedBox(0.2, 0.09, 0.34, 0.03, 2), shell, [-0.27, 1.5, 0]));
    group.add(accessoryMesh(roundedBox(0.2, 0.09, 0.34, 0.03, 2), shell, [0.27, 1.5, 0]));
    group.add(accessoryMesh(new THREE.BoxGeometry(0.025, 0.34, 0.02), dark, [0, 1.34, 0.172]));
  } else if (outer.id === 'coast-overshirt') {
    group.add(accessoryMesh(new THREE.BoxGeometry(0.18, 0.49, 0.06), shell, [-0.205, 1.33, 0.12], [0, 0, -0.1]));
    group.add(accessoryMesh(new THREE.BoxGeometry(0.18, 0.49, 0.06), shell, [0.205, 1.33, 0.12], [0, 0, 0.1]));
    group.add(accessoryMesh(new THREE.BoxGeometry(0.25, 0.06, 0.05), shell, [-0.1, 1.54, 0.12], [0, 0, -0.34]));
    group.add(accessoryMesh(new THREE.BoxGeometry(0.25, 0.06, 0.05), shell, [0.1, 1.54, 0.12], [0, 0, 0.34]));
  } else if (outer.id === 'violet-hood') {
    group.add(accessoryMesh(roundedBox(0.54, 0.44, 0.33, 0.1, 2), shell, [0, 1.34, -0.015]));
    group.add(accessoryMesh(new THREE.TorusGeometry(0.18, 0.055, 6, 18, Math.PI * 1.35), shell, [0, 1.57, -0.12], [0.3, 0, 0]));
    group.add(accessoryMesh(new THREE.BoxGeometry(0.44, 0.07, 0.08), shell, [0, 1.57, 0.1]));
  } else if (outer.id === 'orbit-harness') {
    group.add(accessoryMesh(roundedBox(0.4, 0.24, 0.25, 0.04, 2), shell, [0, 1.39, 0.02]));
    group.add(accessoryMesh(new THREE.BoxGeometry(0.045, 0.4, 0.028), dark, [-0.14, 1.35, 0.165], [0, 0, -0.26]));
    group.add(accessoryMesh(new THREE.BoxGeometry(0.045, 0.4, 0.028), dark, [0.14, 1.35, 0.165], [0, 0, 0.26]));
    group.add(accessoryMesh(roundedBox(0.16, 0.07, 0.27, 0.025, 2), shell, [-0.245, 1.51, 0]));
    group.add(accessoryMesh(roundedBox(0.16, 0.07, 0.27, 0.025, 2), shell, [0.245, 1.51, 0]));
  }
  if (!group.children.length) return null;
  model.updateMatrixWorld(true);
  model.add(group);
  model.updateMatrixWorld(true);
  const chest = model.getObjectByName('Chest');
  if (chest) chest.attach(group);
  return group;
}

function createAccessoryRig(model, accessoryId, colorway) {
  const accessory = getAccessory(accessoryId);
  if (accessory.kind === 'none') return null;
  const accent = colorway?.tint && colorway.tint !== 0xffffff ? colorway.tint : 0x7ca195;
  const group = new THREE.Group();
  group.name = `WardrobeAccessory:${accessory.kind}`;
  if (accessory.kind === 'shades') {
    const frame = makeAccessoryMaterial(0x111116, { metalness: 0.76, roughness: 0.2 });
    const lens = makeAccessoryMaterial(0x1a3344, { metalness: 0.34, roughness: 0.08, transparent: true, opacity: 0.82 });
    group.add(accessoryMesh(new THREE.BoxGeometry(0.27, 0.06, 0.04), frame, [0, 1.72, 0.145]));
    group.add(accessoryMesh(new THREE.BoxGeometry(0.1, 0.052, 0.018), lens, [-0.061, 1.72, 0.171]));
    group.add(accessoryMesh(new THREE.BoxGeometry(0.1, 0.052, 0.018), lens, [0.061, 1.72, 0.171]));
  } else if (accessory.kind === 'chain') {
    const gold = makeAccessoryMaterial(0xd8ad55, { metalness: 0.92, roughness: 0.2, emissive: 0x2e1f00, emissiveIntensity: 0.12 });
    const chain = accessoryMesh(new THREE.TorusGeometry(0.115, 0.012, 5, 16, Math.PI * 1.3), gold, [-0.02, 1.38, 0.18], [0, 0, -0.56]);
    group.add(chain);
  } else if (accessory.kind === 'headset') {
    const shell = makeAccessoryMaterial(0x191a20, { metalness: 0.18, roughness: 0.52 });
    const glow = makeAccessoryMaterial(accent, { emissive: accent, emissiveIntensity: 0.45, roughness: 0.28 });
    group.add(accessoryMesh(new THREE.TorusGeometry(0.16, 0.012, 5, 20, Math.PI), shell, [0, 1.68, -0.005], [0, Math.PI / 2, 0]));
    for (const side of [-1, 1]) {
      group.add(accessoryMesh(new THREE.CylinderGeometry(0.058, 0.058, 0.035, 14), shell, [side * 0.158, 1.69, 0], [0, 0, Math.PI / 2]));
      group.add(accessoryMesh(new THREE.TorusGeometry(0.042, 0.007, 4, 14), glow, [side * 0.178, 1.69, 0], [0, Math.PI / 2, 0]));
    }
  } else if (accessory.kind === 'backpack') {
    const cloth = makeAccessoryMaterial(0x24242b, { roughness: 0.86, metalness: 0.02 });
    const strap = makeAccessoryMaterial(accent, { roughness: 0.66, emissive: accent, emissiveIntensity: 0.12 });
    group.add(accessoryMesh(roundedBox(0.36, 0.43, 0.16, 0.055, 2), cloth, [0, 1.22, -0.31]));
    group.add(accessoryMesh(new THREE.BoxGeometry(0.055, 0.7, 0.018), strap, [-0.14, 1.24, 0.215], [0, 0, -0.35]));
    group.add(accessoryMesh(new THREE.BoxGeometry(0.055, 0.7, 0.018), strap, [0.14, 1.24, 0.215], [0, 0, 0.35]));
  } else if (accessory.kind === 'visor') {
    const shell = makeAccessoryMaterial(0x11141a, { metalness: 0.52, roughness: 0.2 });
    const lens = makeAccessoryMaterial(accent, {
      transparent: true,
      opacity: 0.62,
      emissive: accent,
      emissiveIntensity: 0.55,
      roughness: 0.12,
    });
    group.add(accessoryMesh(roundedBox(0.3, 0.092, 0.055, 0.026, 2), shell, [0, 1.73, 0.15]));
    group.add(accessoryMesh(new THREE.BoxGeometry(0.255, 0.054, 0.014), lens, [0, 1.73, 0.184]));
  }
  if (!group.children.length) return null;
  model.updateMatrixWorld(true);
  model.add(group);
  model.updateMatrixWorld(true);
  let boneName = 'head';
  if (accessory.kind === 'chain') boneName = 'chest';
  if (accessory.kind === 'backpack') boneName = 'chest';
  const bone = model.getObjectByName(boneName === 'head' ? 'Head' : 'Chest') ?? model.getObjectByName('Head');
  if (bone) {
    bone.attach(group);
  } else {
    model.add(group);
  }
  return group;
}

function removeModelMeshes(model) {
  const meshes = [];
  model.traverse((child) => {
    if (child.isMesh) meshes.push(child);
  });
  for (const mesh of meshes) {
    mesh.parent?.remove(mesh);
    mesh.geometry?.dispose?.();
    if (Array.isArray(mesh.material)) mesh.material.forEach((material) => material?.dispose?.());
    else mesh.material?.dispose?.();
  }
}

function createMixedModularModel(appearance, colorway) {
  const normalized = normalizeAppearance(appearance);
  const baseSource = playerOutfitModels.get(normalized.top)
    ?? playerOutfitModels.get(DEFAULT_APPEARANCE.top)
    ?? playerOutfitModels.values().next().value;
  if (!baseSource) return null;
  const model = cloneSkeleton(baseSource.scene);
  model.updateMatrixWorld(true);
  const baseBounds = new THREE.Box3().setFromObject(model);
  if (!baseBounds.isEmpty()) model.userData.baseBounds = baseBounds;
  const templates = regionTemplates(model);
  const appearanceDebug = { templates: Object.keys(templates), built: {}, added: {} };
  removeModelMeshes(model);

  const slotRegions = { head: 'head', top: 'top', bottom: 'bottom', shoes: 'shoes' };
  for (const [slot, region] of Object.entries(slotRegions)) {
    const sourceOutfitId = normalized[slot];
    const source = playerOutfitModels.get(sourceOutfitId)?.scene ?? baseSource.scene;
    const geometry = buildRegionGeometry(source, region, colorway);
    appearanceDebug.built[slot] = Boolean(geometry);
    const mesh = addSkinnedRegion(model, templates[region], geometry, {
      name: `MixedAppearance:${slot}:${sourceOutfitId}`,
      roughness: slot === 'shoes' ? 0.48 : 0.68,
      metalness: slot === 'shoes' ? 0.08 : 0.01,
    });
    appearanceDebug.added[slot] = Boolean(mesh);
  }
  model.userData.appearanceDebug = appearanceDebug;

  const outer = getOuterLayer(normalized.outer);
  createOuterRig(model, outer, colorway);

  model.updateMatrixWorld(true);
  createAccessoryRig(model, normalized.accessory, colorway);
  model.name = `MixedPlayer:${normalized.top}`;
  model.traverse((child) => {
    if (child.isMesh) {
      child.castShadow = false;
      child.receiveShadow = true;
      child.frustumCulled = true;
    }
  });
  return model;
}

function createPlayerActions(source, mixer, model, phaseOffset) {
  const clips = new Map();
  for (const clip of source.animations ?? []) {
    const baseName = clip.name.includes('|') ? clip.name.split('|').pop() : clip.name;
    if (!clips.has(baseName)) clips.set(baseName, clip);
  }
  const fallbackClip = clips.get('Idle') ?? clips.get('Idle_Neutral') ?? source.animations?.[0];
  const actions = {};
  for (const [actionName, clipName] of Object.entries(PLAYER_CLIP_ALIASES)) {
    const clip = clips.get(clipName) ?? fallbackClip;
    if (!clip) continue;
    const action = mixer.clipAction(clip.clone());
    const looping = PLAYER_LOOPING_ACTIONS.has(actionName);
    action.enabled = true;
    action.setEffectiveWeight(0);
    action.setLoop(looping ? THREE.LoopRepeat : THREE.LoopOnce, looping ? Infinity : 1);
    action.clampWhenFinished = !looping;
    action.time = (phaseOffset % 1) * clip.duration;
    actions[actionName] = action;
  }
  return actions;
}

export function createDetailedCharacter(options = {}) {
  const isPlayer = Boolean(options.isPlayer);
  const seed = options.seed ?? Math.random();
  const appearance = isPlayer ? normalizeAppearance(options.appearance ?? { outfitId: options.outfitId }) : null;
  const outfit = getPlayerOutfit(isPlayer
    ? appearance.top
    : (options.outfitId ?? PLAYER_OUTFITS[Math.floor(seed * 997) % PLAYER_OUTFITS.length].id));
  const colorway = getPlayerColorway(options.colorwayId
    ?? (isPlayer ? 'original' : PLAYER_COLORWAYS[Math.floor(seed * 131) % PLAYER_COLORWAYS.length].id));
  const fingerprint = isPlayer ? appearanceFingerprint(appearance, colorway.id) : outfit.id;
  const variant = `${isPlayer ? 'player' : 'npc'}:${fingerprint}`;
  const source = playerOutfitModels.get(outfit.id) ?? playerOutfitModels.values().next().value;
  if (!source) return createCharacter(options);
  const root = new THREE.Group();
  let model = isPlayer ? createMixedModularModel(appearance, colorway) : cloneSkeleton(source.scene);
  if (!model) return createCharacter(options);
  model.name = `DetailedCharacter:${variant}`;
  model.traverse((child) => {
    if (!child.isMesh) return;
    child.castShadow = false;
    child.receiveShadow = true;
    child.frustumCulled = true;
  });

  if (!isPlayer) compactModularModel(model, colorway);
  model.updateMatrixWorld(true);
  const bounds = model.userData.baseBounds ?? new THREE.Box3().setFromObject(model);
  const rawHeight = Math.max(0.001, bounds.max.y - bounds.min.y);
  const desiredHeight = options.characterHeight ?? (isPlayer ? 1.76 : 1.66 + (seed % 0.1));
  const scale = desiredHeight / rawHeight;
  model.position.y -= bounds.min.y;
  root.scale.setScalar(scale);
  root.add(model);
  model.updateMatrixWorld(true);

  const bones = mapPlayerBones(model);
  const armRest = isPlayer && bones.upper_armR && bones.forearmR && bones.handR ? {
    upper_armR: captureLimbRest(bones.upper_armR, bones.forearmR),
    forearmR: captureLimbRest(bones.forearmR, bones.handR),
  } : null;
  let weapon = null;
  if (isPlayer && bones.handR) {
    const pistol = createPistol();
    const smg = createSmg();
    const group = new THREE.Group();
    group.add(pistol.group, smg.group);
    smg.group.visible = false;
    group.visible = false;
    model.updateMatrixWorld(true);
    const handScale = Math.max(0.001, bones.handR.getWorldScale(new THREE.Vector3()).x);
    group.position.set(0, 0.045 / handScale, -0.015 / handScale);
    group.rotation.set(-Math.PI / 2, 0, 0);
    group.scale.setScalar(1.05 / handScale);
    bones.handR.add(group);
    weapon = {
      group,
      flash: pistol.flash,
      variants: { pistol: pistol.group, smg: smg.group },
      flashes: { pistol: pistol.flash, smg: smg.flash },
    };
  }

  const phaseOffset = isPlayer ? 0 : seed;
  const mixer = new THREE.AnimationMixer(model);
  const actions = createPlayerActions(source, mixer, model, phaseOffset);

  // The locomotion clips are sampled into one shared gait phase. Walk/Jog/
  // Sprint therefore blend without feet snapping between different phases.
  const locomotionNames = ['Walk', 'Jog', 'Sprint'];
  const blendingNames = ['Idle', 'IdleTalk', 'Walk', 'Jog', 'Sprint', 'Aim', 'CrouchIdle', 'CrouchWalk'];
  for (const name of blendingNames) {
    const action = actions[name];
    if (!action) continue;
    action.play();
    if (locomotionNames.includes(name)) action.paused = true;
  }
  const idle = actions.Idle ?? actions.Walk;
  if (idle) idle.setEffectiveWeight(1);

  const blob = createBlobShadow(isPlayer ? 0.84 : 0.96, 0.78, isPlayer ? 0.66 : 0.74);
  root.add(blob);
  root.userData.rig = {
    type: 'gltf',
    visual: model,
    mixer,
    actions,
    currentAction: idle ?? null,
    currentName: idle ? 'Idle' : null,
    variant,
    modular: true,
    outfitId: outfit.id,
    appearance,
    appearanceKey: isPlayer ? appearanceFingerprint(appearance, colorway.id) : outfit.id,
    colorwayId: colorway.id,
    phaseOffset,
    gaitPhase: phaseOffset % 1,
    previousSpeed: 0,
    locomotionWeights: { Idle: 1, IdleTalk: 0, Walk: 0, Jog: 0, Sprint: 0, Aim: 0, CrouchIdle: 0, CrouchWalk: 0 },
    oneShot: null,
    bones,
    armRest,
    weapon,
    idleStyle: options.idleStyle ?? ['natural', 'phone', 'lookout'][Math.floor((options.seed ?? 0.5) * 997) % 3],
    baseVisualRotation: model.rotation.clone(),
    motionLeanX: model.rotation.x,
    motionLeanZ: model.rotation.z,
    lastFootContact: -1,
  };
  root.userData.character = {
    isPlayer,
    walking: false,
    height: desiredHeight,
    detailed: true,
  };
  root.userData.collisionRadius = 0.34 * (desiredHeight / 1.7);
  return root;
}

export function createCharacter(options = {}) {
  const seed = options.seed ?? Math.random();
  const pick = (items, offset = 0) => items[Math.floor((seed * 997 + offset * 131) % items.length)];
  const skinColor = options.skin ?? pick(SKIN_TONES, 2);
  const hairColor = options.hair ?? pick(HAIR_COLORS, 5);
  const outfit = options.outfit ?? pick(OUTFITS, 8);
  const shirtColor = options.shirt ?? outfit.shirt;
  const pantsColor = options.pants ?? outfit.pants;
  const jacketColor = options.jacket ?? outfit.jacket;
  const isPlayer = Boolean(options.isPlayer);

  const skin = standard(skinColor, 0.62);
  const hair = standard(hairColor, 0.8);
  const shirt = standard(shirtColor, 0.74);
  const jacket = standard(jacketColor, 0.64);
  const pants = standard(pantsColor, 0.82);
  const shoe = standard(isPlayer ? 0xe7e2d8 : 0x16161a, 0.56);
  const sole = standard(0xe5e0d3, 0.65);
  const belt = standard(0x1b1a1e, 0.5);
  const eyeWhite = standard(0xf3eee8, 0.3);
  const pupil = standard(0x131119, 0.2);
  const lip = standard(0x8f4751, 0.62);

  const root = new THREE.Group();
  const visual = new THREE.Group();
  root.add(visual);

  const hips = new THREE.Group();
  visual.add(hips);
  part(hips, GEO.pelvis, pants, [0, 0.86, 0]);
  part(hips, GEO.belt, belt, [0, 0.985, 0]);

  const torso = new THREE.Group();
  hips.add(torso);
  const jacketBody = part(torso, GEO.torso, jacket, [0, 1.25, 0]);
  jacketBody.scale.set(1.05, 1, 0.79);
  const shirtPanel = part(torso, GEO.shirtPanel, shirt, [0, 1.25, 0.19]);
  shirtPanel.castShadow = false;
  if (isPlayer) {
    part(torso, GEO.pocket, standard(0x54412f, 0.85), [0.19, 1.12, 0.2]);
    const chain = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.012, 5, 12, Math.PI * 1.25), ensureGold());
    chain.position.set(-0.17, 1.31, 0.2);
    chain.rotation.z = -0.6;
    torso.add(chain);
  }

  // Layered jacket construction: lapels, zip, hem and collar stay visible in silhouette.
  const zip = part(torso, new THREE.BoxGeometry(0.018, 0.47, 0.012), standard(0xb7b2a7, 0.34), [0, 1.24, 0.207]);
  zip.castShadow = false;
  for (const side of [-1, 1]) {
    const lapel = part(torso, GEO.lapel, jacket, [side * 0.105, 1.42, 0.205], [0, 0, side * 0.38]);
    lapel.castShadow = false;
    part(torso, new THREE.BoxGeometry(0.13, 0.055, 0.025), jacket, [side * 0.12, 1.55, 0.18], [0, 0, side * 0.34]);
  }
  part(torso, roundedBox(0.43, 0.075, 0.27, 0.025, 2), jacket, [0, 1.02, 0]);
  part(torso, new THREE.BoxGeometry(0.055, 0.043, 0.018), standard(0xd3b56a, 0.25), [0, 0.995, 0.21]);

  if (isPlayer) {
    const strap = part(torso, new THREE.BoxGeometry(0.055, 0.72, 0.018), standard(0x4b3b31, 0.8), [-0.13, 1.23, 0.218], [0, 0, -0.42]);
    strap.castShadow = false;
    part(torso, roundedBox(0.34, 0.43, 0.16, 0.06, 2), standard(0x2c2927, 0.88), [0, 1.16, -0.28]);
    part(torso, roundedBox(0.28, 0.3, 0.09, 0.04, 2), standard(0x62503d, 0.86), [0, 1.12, -0.36]);
  } else if (seed > 0.76) {
    part(torso, roundedBox(0.29, 0.36, 0.14, 0.05, 2), standard(0x43352b, 0.9), [0, 1.15, -0.27]);
  }

  const neck = part(torso, GEO.neck, skin, [0, 1.58, 0]);
  neck.castShadow = true;

  const headPivot = new THREE.Group();
  headPivot.position.set(0, 1.705, 0);
  headPivot.scale.set(0.86, 0.88, 0.86);
  torso.add(headPivot);
  const head = part(headPivot, GEO.head, skin, [0, 0, 0]);
  head.scale.set(0.92, 1.08, 0.92);
  part(headPivot, GEO.hair, hair, [0, 0.055, -0.006]);
  for (const side of [-1, 1]) {
    part(headPivot, GEO.ear, skin, [side * 0.145, -0.005, 0]);
    part(headPivot, GEO.eye, eyeWhite, [side * 0.055, 0.018, 0.144]);
    part(headPivot, GEO.eye, pupil, [side * 0.055, 0.018, 0.154]).scale.set(0.52, 0.52, 0.3);
    part(headPivot, GEO.brow, hair, [side * 0.057, 0.052, 0.149]);
  }
  const nose = part(headPivot, GEO.nose, skin, [0, -0.008, 0.17], [Math.PI / 2, 0, 0]);
  nose.scale.set(0.9, 1.05, 0.75);
  const mouth = part(headPivot, new THREE.BoxGeometry(0.066, 0.01, 0.008), lip, [0, -0.073, 0.151]);
  mouth.rotation.z = 0.02;

  if (options.hairStyle === 'ponytail' || (!isPlayer && seed > 0.68)) {
    const tail = part(headPivot, new THREE.CapsuleGeometry(0.065, 0.28, 4, 8), hair, [0, -0.08, -0.16], [0.18, 0, 0]);
    tail.scale.set(0.85, 1, 0.85);
  }
  for (let i = 0; i < 5; i += 1) {
    const a = (i / 5) * Math.PI * 2 + 0.4;
    const clump = part(headPivot, GEO.hairClump, hair, [Math.cos(a) * 0.115, 0.10 + (i % 2) * 0.025, Math.sin(a) * 0.095]);
    clump.scale.set(0.9, 0.62 + (i % 3) * 0.12, 0.74);
  }
  if (isPlayer) {
    for (const side of [-1, 1]) {
      const hoop = part(headPivot, GEO.eyeRing, ensureGold(), [side * 0.145, -0.055, 0.005], [0, Math.PI / 2, 0]);
      hoop.scale.set(0.85, 1.35, 0.85);
    }
  }

  const arms = [];
  for (const side of [-1, 1]) {
    const armPivot = new THREE.Group();
    armPivot.position.set(side * 0.31, 1.46, 0);
    torso.add(armPivot);
    const upper = part(armPivot, GEO.upperArm, jacket, [0, -0.18, 0]);
    upper.rotation.z = side * 0.04;
    const elbow = new THREE.Group();
    elbow.position.set(0, -0.35, 0);
    armPivot.add(elbow);
    part(elbow, GEO.forearm, jacket, [0, -0.14, 0]);
    part(elbow, GEO.cuff, jacket, [0, -0.26, 0]);
    const hand = part(elbow, GEO.hand, skin, [0, -0.32, 0]);
    hand.scale.set(0.86, 1.08, 0.78);
    for (let i = -1; i <= 1; i += 1) {
      const finger = part(elbow, GEO.finger, skin, [i * 0.023, -0.39, 0.02], [0.14, 0, 0]);
      finger.scale.set(0.78, 0.86 + (i + 1) * 0.08, 0.78);
    }
    arms.push({ pivot: armPivot, elbow, side });
  }

  const legs = [];
  for (const side of [-1, 1]) {
    const legPivot = new THREE.Group();
    legPivot.position.set(side * 0.115, 0.84, 0);
    visual.add(legPivot);
    part(legPivot, GEO.thigh, pants, [0, -0.23, 0]);
    const knee = new THREE.Group();
    knee.position.set(0, -0.43, 0);
    legPivot.add(knee);
    part(knee, GEO.calf, pants, [0, -0.2, 0]);
    part(knee, GEO.shoe, shoe, [0, -0.4, 0.055]);
    part(knee, roundedBox(0.2, 0.035, 0.35, 0.014, 1), sole, [0, -0.46, 0.055]);
    for (let i = 0; i < 3; i += 1) {
      part(knee, new THREE.BoxGeometry(0.13, 0.01, 0.012), standard(0xd8d3c8, 0.65), [0, -0.375 + i * 0.025, 0.145 - i * 0.02], [0.22, 0, 0]);
    }
    legs.push({ pivot: legPivot, knee, side });
  }

  const scale = options.height ?? (isPlayer ? 1.03 : 0.94 + (seed % 0.1));
  root.scale.setScalar(scale);
  const vertexMaterial = getCharacterMaterial();
  const mergeOptions = { vertexColors: true, material: vertexMaterial };
  mergeDirectMeshes(hips, mergeOptions);
  mergeDirectMeshes(torso, mergeOptions);
  mergeDirectMeshes(headPivot, mergeOptions);
  arms.forEach(({ pivot, elbow }) => { mergeDirectMeshes(pivot, mergeOptions); mergeDirectMeshes(elbow, mergeOptions); });
  legs.forEach(({ pivot, knee }) => { mergeDirectMeshes(pivot, mergeOptions); mergeDirectMeshes(knee, mergeOptions); });
  const blob = createBlobShadow(0.9, 0.82, 0.72);
  root.add(blob);
  root.traverse((child) => { if (child.isMesh) child.castShadow = false; });

  root.userData.rig = {
    visual,
    hips,
    torso,
    headPivot,
    leftArm: arms[0],
    rightArm: arms[1],
    leftLeg: legs[0],
    rightLeg: legs[1],
    phase: seed * Math.PI * 2,
    bounce: 0,
    style: options.style ?? 'pedestrian',
  };
  root.userData.character = {
    isPlayer,
    walking: false,
    height: 1.85 * scale,
  };
  root.userData.collisionRadius = 0.32 * scale;
  return root;
}

let MAT_GOLD;
let MAT_CHARACTER_VERTEX;
let MAT_ACCESSORY_VERTEX;
function getCharacterMaterial() {
  if (!MAT_CHARACTER_VERTEX) {
    MAT_CHARACTER_VERTEX = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.7,
      metalness: 0.03,
    });
  }
  return MAT_CHARACTER_VERTEX;
}

function getAccessoryMaterial() {
  if (!MAT_ACCESSORY_VERTEX) {
    MAT_ACCESSORY_VERTEX = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.72,
      metalness: 0.02,
    });
  }
  return MAT_ACCESSORY_VERTEX;
}

function addStreetAccessories(root, bones, seed, isPlayer) {
  if (!bones.head) return;
  const roll = Math.floor(((seed ?? 0.5) * 99991) % 100);
  const hasHat = !isPlayer && roll < 16;
  const hasGlasses = !isPlayer && roll >= 18 && roll < 31;
  const hasFacialHair = !isPlayer && roll >= 31 && roll < 45;
  const hasEarrings = !isPlayer && roll >= 45 && roll < 55;
  const hasHeadphones = !isPlayer && roll >= 55 && roll < 66;
  const hasHairDetail = !isPlayer && roll >= 66 && roll < 86;
  const hasPlayerEarpiece = isPlayer;
  if (!hasHat && !hasGlasses && !hasFacialHair && !hasEarrings && !hasHeadphones && !hasHairDetail && !hasPlayerEarpiece) return;

  const colors = [0x1f252b, 0xe8ddc7, 0xa63e4e, 0x2d7b78, 0xd3a64f, 0x694f74];
  const color = colors[Math.floor(((seed ?? 0.5) * 733) % colors.length)];
  const accent = colors[(Math.floor(((seed ?? 0.5) * 733) % colors.length) + 2) % colors.length];
  const group = new THREE.Group();
  const crownMat = standard(color, 0.76);
  const accentMat = standard(accent, 0.7);
  const dark = standard(0x11151a, 0.3);
  const gold = standard(0xd6b15b, 0.3);
  gold.metalness = 0.72;
  const silver = standard(0xb8c2c8, 0.24);
  silver.metalness = 0.82;
  const skinHair = standard(0x211817, 0.86);

  if (hasHat) {
    const style = roll % 3;
    if (style === 0) {
      part(group, new THREE.CylinderGeometry(0.145, 0.155, 0.09, 16), crownMat, [0, 0.19, 0]);
      part(group, roundedBox(0.3, 0.018, 0.17, 0.012, 2), crownMat, [0, 0.155, 0.085]);
    } else if (style === 1) {
      part(group, new THREE.CylinderGeometry(0.13, 0.16, 0.14, 14), crownMat, [0, 0.19, 0]);
      part(group, new THREE.TorusGeometry(0.145, 0.012, 4, 16), accentMat, [0, 0.145, 0], [Math.PI / 2, 0, 0]);
    } else {
      const crown = part(group, new THREE.SphereGeometry(0.155, 14, 9, 0, Math.PI * 2, 0, Math.PI * 0.55), crownMat, [0, 0.15, 0]);
      crown.scale.set(1, 0.9, 1);
      part(group, new THREE.TorusGeometry(0.148, 0.011, 4, 16), accentMat, [0, 0.15, 0], [Math.PI / 2, 0, 0]);
    }
  }

  if (hasGlasses) {
    const warm = standard(0xd6b15b, 0.35);
    for (const x of [-0.057, 0.057]) {
      part(group, roundedBox(0.083, 0.043, 0.018, 0.012, 2), dark, [x, 0.035, 0.148]);
    }
    part(group, new THREE.BoxGeometry(0.035, 0.012, 0.014), warm, [0, 0.035, 0.154]);
    for (const x of [-0.11, 0.11]) {
      part(group, new THREE.BoxGeometry(0.025, 0.012, 0.018), dark, [x, 0.035, 0.135]);
    }
  }

  if (hasFacialHair) {
    const style = roll % 3;
    if (style === 0) {
      part(group, new THREE.SphereGeometry(0.03, 8, 6), skinHair, [0, -0.03, 0.148]).scale.set(1.5, 0.35, 0.5);
    } else if (style === 1) {
      for (const x of [-0.065, -0.032, 0, 0.032, 0.065]) {
        const beard = part(group, new THREE.SphereGeometry(0.026, 8, 6), skinHair, [x, -0.07 + Math.abs(x) * 0.22, 0.128]);
        beard.scale.set(1.1, 0.74, 0.45);
      }
    } else {
      for (const x of [-0.045, 0.045]) {
        part(group, new THREE.SphereGeometry(0.04, 9, 6), skinHair, [x, -0.044, 0.146]).scale.set(1.4, 0.48, 0.4);
      }
    }
  }

  if (hasEarrings) {
    for (const side of [-1, 1]) {
      const hoop = part(group, new THREE.TorusGeometry(0.021, 0.0045, 4, 12), side > 0 ? gold : silver, [side * 0.152, -0.045, 0.006], [0, Math.PI / 2, 0]);
      hoop.scale.y = 1.25;
    }
  }

  if (hasHeadphones) {
    part(group, new THREE.TorusGeometry(0.16, 0.012, 5, 20, Math.PI), silver, [0, 0.06, 0], [0, Math.PI / 2, 0]);
    for (const side of [-1, 1]) {
      part(group, new THREE.CylinderGeometry(0.058, 0.058, 0.035, 14), dark, [side * 0.157, 0.025, 0], [0, 0, Math.PI / 2]);
      part(group, new THREE.TorusGeometry(0.042, 0.008, 4, 14), accentMat, [side * 0.177, 0.025, 0], [0, Math.PI / 2, 0]);
    }
  }

  if (hasHairDetail) {
    const style = roll % 4;
    if (style === 0) {
      const bun = part(group, new THREE.SphereGeometry(0.075, 10, 8), skinHair, [0, 0.13, -0.15]);
      bun.scale.set(1, 1.18, 0.9);
    } else if (style === 1) {
      for (let i = 0; i < 5; i += 1) {
        const angle = (i / 5) * Math.PI * 2;
        part(group, new THREE.SphereGeometry(0.052, 8, 6), skinHair, [Math.cos(angle) * 0.12, 0.11 + (i % 2) * 0.03, -0.07 + Math.sin(angle) * 0.09]);
      }
    } else if (style === 2) {
      part(group, new THREE.CapsuleGeometry(0.042, 0.23, 4, 8), skinHair, [0.11, 0.01, -0.13], [0.2, 0, -0.16]);
    } else {
      part(group, roundedBox(0.25, 0.045, 0.15, 0.014, 2), accentMat, [0, 0.15, 0.015], [0.1, 0, 0]);
    }
  }

  if (hasPlayerEarpiece) {
    part(group, new THREE.TorusGeometry(0.022, 0.0045, 4, 10, Math.PI * 1.55), dark, [0.143, 0.045, 0.02], [0.3, Math.PI / 2, 0.4]);
    part(group, new THREE.CylinderGeometry(0.008, 0.008, 0.05, 7), dark, [0.15, 0.015, 0.04], [0.35, 0, 0.25]);
  }

  mergeDirectMeshes(group, { vertexColors: true, material: getAccessoryMaterial() });
  group.traverse((child) => {
    if (child.isMesh) {
      child.castShadow = false;
      child.receiveShadow = true;
    }
  });
  bones.head.add(group);
}

function ensureGold() {
  if (!MAT_GOLD) MAT_GOLD = new THREE.MeshStandardMaterial({ color: 0xd8ad55, metalness: 0.9, roughness: 0.25 });
  return MAT_GOLD;
}

function smoothStep(edge0, edge1, value) {
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function playCharacterAction(character, name, options = {}) {
  const rig = character?.userData?.rig;
  if (rig?.type !== 'gltf') return 0;
  const action = rig.actions[name];
  if (!action) return 0;

  // Crossfade out only the previously active one-shot. Locomotion remains
  // managed separately and is reduced by the one-shot weight in animate.
  const previous = rig.oneShot?.action;
  if (previous && previous !== action) previous.fadeOut(options.fade ?? 0.08);

  const timeScale = options.timeScale ?? 1;
  const loop = Boolean(options.loop);
  action.reset();
  action.enabled = true;
  action.paused = false;
  action.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
  action.clampWhenFinished = Boolean(options.hold ?? !loop);
  action.setEffectiveWeight(0);
  action.setEffectiveTimeScale(timeScale);
  action.play();

  const duration = action.getClip().duration / Math.max(0.01, timeScale);
  rig.oneShot = {
    name,
    action,
    elapsed: 0,
    duration,
    fade: options.fade ?? 0.08,
    loop,
    hold: Boolean(options.hold),
    weight: 0,
  };
  return duration;
}

const _reachTargetLocal = new THREE.Vector3();
const _reachShoulderLocal = new THREE.Vector3();
const _reachDirection = new THREE.Vector3();
const _reachPole = new THREE.Vector3();
const _reachElbow = new THREE.Vector3();
const _reachInverseRoot = new THREE.Matrix4();
const _reachWorld = new THREE.Vector3();

/**
 * Lightweight analytic two-bone reach used for interaction poses. The idea is
 * adapted from the open-source Pose Studio IK chain approach (MIT): solve the
 * elbow in character-local space, then orient upper arm and forearm toward the
 * solved joint. It deliberately avoids a full runtime IK solver or extra bones.
 */
export function poseCharacterReach(character, targetWorld, options = {}) {
  const rig = character?.userData?.rig;
  if (rig?.type !== 'gltf' || !targetWorld) return false;
  const side = options.side === 'L' ? 'L' : 'R';
  const upperArm = rig.bones?.[`upper_arm${side}`];
  const forearm = rig.bones?.[`forearm${side}`];
  const hand = rig.bones?.[`hand${side}`];
  if (!upperArm || !forearm || !hand) return false;

  rig.visual.updateMatrixWorld(true);
  _reachInverseRoot.copy(rig.visual.matrixWorld).invert();
  _reachTargetLocal.copy(targetWorld).applyMatrix4(_reachInverseRoot);
  upperArm.getWorldPosition(_reachWorld).applyMatrix4(_reachInverseRoot);
  _reachShoulderLocal.copy(_reachWorld);
  _reachDirection.copy(_reachTargetLocal).sub(_reachShoulderLocal);
  const rigScale = Math.max(0.7, character.scale.x || 1);
  const targetDistance = clamp(_reachDirection.length(), 0.2 * rigScale, 0.82 * rigScale);
  if (_reachDirection.lengthSq() < 1e-5) return false;
  _reachDirection.normalize();

  // Elbow pole follows the character's side and drops slightly, producing a
  // bent arm rather than the straight "zombie reach" of a one-bone solve.
  const sideSign = side === 'R' ? -1 : 1;
  _reachPole.set(sideSign * 0.55, -0.26, 0.32);
  _reachPole.addScaledVector(_reachDirection, -_reachPole.dot(_reachDirection));
  if (_reachPole.lengthSq() < 1e-5) _reachPole.set(0, -1, 0);
  _reachPole.normalize();
  _reachElbow.copy(_reachShoulderLocal)
    .addScaledVector(_reachDirection, targetDistance * 0.52)
    .addScaledVector(_reachPole, (options.bend ?? 0.2) * rigScale);

  pointBoneAtCurrent(upperArm, forearm, _reachElbow.clone().sub(_reachShoulderLocal), rig.visual);
  forearm.getWorldPosition(_reachWorld).applyMatrix4(_reachInverseRoot);
  pointBoneAtCurrent(forearm, hand, _reachTargetLocal.clone().sub(_reachWorld), rig.visual);
  return true;
}

const LIMB_CHAINS = {
  handL: { upper: 'upper_armL', middle: 'forearmL', end: 'handL', side: 1, kind: 'arm' },
  handR: { upper: 'upper_armR', middle: 'forearmR', end: 'handR', side: -1, kind: 'arm' },
  footL: { upper: 'thighL', middle: 'shinL', end: 'footL', side: 1, kind: 'leg' },
  footR: { upper: 'thighR', middle: 'shinR', end: 'footR', side: -1, kind: 'leg' },
};

const _limbRoot = new THREE.Vector3();
const _limbMiddle = new THREE.Vector3();
const _limbEnd = new THREE.Vector3();
const _limbTarget = new THREE.Vector3();
const _limbDirection = new THREE.Vector3();
const _limbPole = new THREE.Vector3();
const _limbSolvedMiddle = new THREE.Vector3();
const _limbWorldQuat = new THREE.Quaternion();

/**
 * Pose one arm or leg with a two-bone IK solve. The joint-drag workflow is
 * adapted from Fisher-Pose-3D's MIT-licensed Pose Studio avatar solver: the
 * reach is clamped to the real bone lengths, a pole vector controls elbow or
 * knee direction, and the resulting joint is converted back into bone-local
 * rotations. No source assets or ComfyUI code are required at runtime.
 */
export function poseCharacterLimb(character, limbName, targetWorld, options = {}) {
  const rig = character?.userData?.rig;
  const chain = LIMB_CHAINS[limbName];
  if (rig?.type !== 'gltf' || !chain || !targetWorld) return false;
  const upper = rig.bones?.[chain.upper];
  const middle = rig.bones?.[chain.middle];
  const end = rig.bones?.[chain.end];
  if (!upper || !middle || !end) return false;

  rig.visual.updateMatrixWorld(true);
  upper.getWorldPosition(_limbRoot);
  middle.getWorldPosition(_limbMiddle);
  end.getWorldPosition(_limbEnd);
  const upperLength = _limbRoot.distanceTo(_limbMiddle);
  const lowerLength = _limbMiddle.distanceTo(_limbEnd);
  const minLength = Math.abs(upperLength - lowerLength) + 0.008;
  const maxLength = upperLength + lowerLength - 0.006;
  if (!(upperLength > 0.001) || !(lowerLength > 0.001)) return false;

  _limbTarget.copy(targetWorld);
  _limbDirection.copy(_limbTarget).sub(_limbRoot);
  if (_limbDirection.lengthSq() < 1e-7) return false;
  const targetDistance = clamp(_limbDirection.length(), minLength, maxLength);
  _limbDirection.normalize();

  character.getWorldQuaternion(_limbWorldQuat);
  if (chain.kind === 'arm') {
    _limbPole.set(chain.side * 0.7, -0.33, -0.52);
  } else {
    _limbPole.set(chain.side * 0.12, 0.03, 1);
  }
  _limbPole.applyQuaternion(_limbWorldQuat);
  _limbPole.addScaledVector(_limbDirection, -_limbPole.dot(_limbDirection));
  if (_limbPole.lengthSq() < 1e-6) {
    _limbPole.set(0, chain.kind === 'arm' ? -1 : 0, chain.kind === 'arm' ? 0 : 1);
    _limbPole.addScaledVector(_limbDirection, -_limbPole.dot(_limbDirection));
  }
  _limbPole.normalize();

  const along = (upperLength * upperLength - lowerLength * lowerLength + targetDistance * targetDistance)
    / (2 * targetDistance);
  const bend = Math.sqrt(Math.max(0, upperLength * upperLength - along * along));
  const poleScale = options.poleScale ?? 1;
  _limbSolvedMiddle.copy(_limbRoot)
    .addScaledVector(_limbDirection, along)
    .addScaledVector(_limbPole, bend * poleScale);
  _limbTarget.copy(_limbRoot).addScaledVector(_limbDirection, targetDistance);

  pointBoneAtCurrent(upper, middle, _limbSolvedMiddle.clone().sub(_limbRoot), rig.visual);
  middle.getWorldPosition(_limbMiddle);
  pointBoneAtCurrent(middle, end, _limbTarget.clone().sub(_limbMiddle), rig.visual);
  rig.visual.updateMatrixWorld(true);
  return true;
}

/**
 * Freeze a professional clip at a readable pose. Used by the in-game Pose /
 * Camera Studio so the same skeleton can be adjusted with direct joint IK.
 */
export function setCharacterPose(character, name, normalizedTime = 0.35) {
  const rig = character?.userData?.rig;
  if (rig?.type !== 'gltf') return false;
  const action = rig.actions?.[name] ?? rig.actions?.Idle;
  if (!action) return false;
  for (const candidate of Object.values(rig.actions)) {
    candidate.stop();
    candidate.enabled = true;
    candidate.paused = false;
    candidate.setEffectiveWeight(0);
  }
  action.reset();
  action.play();
  action.paused = true;
  action.setEffectiveWeight(1);
  action.time = THREE.MathUtils.clamp(normalizedTime, 0, 0.999) * action.getClip().duration;
  rig.oneShot = null;
  rig.currentName = action.getClip().name;
  rig.mixer.update(0);
  rig.visual.updateMatrixWorld(true);
  return true;
}

export function resetCharacterAnimation(character) {
  const rig = character?.userData?.rig;
  if (rig?.type !== 'gltf') return;
  for (const action of Object.values(rig.actions)) {
    action.stop();
    action.enabled = true;
    action.paused = false;
    action.setEffectiveWeight(0);
  }
  const weights = { Idle: 1, IdleTalk: 0, Walk: 0, Jog: 0, Sprint: 0, Aim: 0, CrouchIdle: 0, CrouchWalk: 0 };
  for (const [name, weight] of Object.entries(weights)) {
    const action = rig.actions[name];
    if (!action) continue;
    action.reset();
    action.play();
    action.paused = ['Walk', 'Jog', 'Sprint'].includes(name);
    action.setEffectiveWeight(weight);
  }
  rig.locomotionWeights = { ...weights };
  rig.oneShot = null;
  rig.currentName = 'Idle';
  rig.previousSpeed = 0;
  rig.gaitPhase = rig.phaseOffset ?? 0;
  rig.lastFootContact = -1;
  rig.mixer.update(0);
  rig.visual.updateMatrixWorld(true);
}

export function cancelCharacterAction(character, fade = 0.1) {
  const rig = character?.userData?.rig;
  if (rig?.oneShot?.action) rig.oneShot.action.fadeOut(fade);
  if (rig) rig.oneShot = null;
}

function setActionWeight(rig, name, target, dt, rate = 12) {
  const action = rig.actions[name];
  if (!action) return 0;
  const current = rig.locomotionWeights[name] ?? 0;
  const next = THREE.MathUtils.damp(current, target, rate, dt);
  rig.locomotionWeights[name] = next;
  action.enabled = true;
  action.setEffectiveWeight(next);
  return next;
}

export function animateCharacter(character, speed, dt, time, options = {}) {
  const rig = character.userData.rig;
  if (!rig) return;
  if (rig.type === 'gltf') {
    const moving = speed > 0.16;
    const aiming = Boolean(options.aim && rig.actions.Aim);
    const crouching = Boolean(options.crouching && rig.actions.CrouchIdle);
    const previousSpeed = rig.previousSpeed ?? speed;
    const locomotionMaxSpeed = options.maxSpeed ?? 9.6;
    const acceleration = dt > 0.0001 ? (speed - previousSpeed) / dt : 0;

    // Velocity-driven blend space. The clip timings below come from the
    // professional UAL source: walk ~1.0 m/s, jog ~5.9 m/s, sprint ~7.5 m/s.
    // All three are driven by one gait phase, which is what removes the
    // visible leg snap of the previous Walk -> Run crossfade.
    const jogBlend = smoothStep(2.2, 5.2, speed);
    const sprintBlend = smoothStep(8.0, 10.55, speed);
    const crouchMove = smoothStep(0.06, 1.1, speed);
    const idleTalk = !moving && !aiming && rig.actions.IdleTalk && rig.idleStyle !== 'natural';
    let weights;
    if (crouching) {
      weights = {
        Idle: 0, IdleTalk: 0, Walk: 0, Jog: 0, Sprint: 0, Aim: 0,
        CrouchIdle: 1 - crouchMove,
        CrouchWalk: crouchMove,
      };
    } else if (moving && !aiming) {
      weights = {
        Idle: 0, IdleTalk: 0,
        Walk: 1 - jogBlend,
        Jog: jogBlend * (1 - sprintBlend),
        Sprint: sprintBlend,
        Aim: 0,
      };
    } else if (aiming && !moving) {
      weights = { Idle: 0, IdleTalk: 0, Walk: 0, Jog: 0, Sprint: 0, Aim: 1 };
    } else if (aiming && moving) {
      weights = { Idle: 0, IdleTalk: 0, Walk: 1 - jogBlend, Jog: jogBlend * (1 - sprintBlend), Sprint: sprintBlend, Aim: 0 };
    } else {
      weights = { Idle: idleTalk ? 0 : 1, IdleTalk: idleTalk ? 1 : 0, Walk: 0, Jog: 0, Sprint: 0, Aim: 0 };
    }

    let oneShotWeight = 0;
    const shot = rig.oneShot;
    if (shot) {
      shot.elapsed += dt;
      const fadeIn = smoothStep(0, Math.max(0.001, shot.fade), shot.elapsed);
      const fadeOut = shot.loop || shot.hold
        ? 1
        : smoothStep(0, Math.max(0.001, shot.fade), shot.duration - shot.elapsed);
      const targetWeight = shot.elapsed <= shot.duration ? fadeIn * fadeOut : 0;
      shot.weight = THREE.MathUtils.damp(shot.weight, targetWeight, 20, dt);
      shot.action.enabled = true;
      shot.action.setEffectiveWeight(shot.weight);
      oneShotWeight = shot.weight;
      if (!shot.loop && shot.elapsed > shot.duration && shot.weight < 0.008) {
        shot.action.stop();
        rig.oneShot = null;
        oneShotWeight = 0;
      }
    }

    const locomotionScale = 1 - oneShotWeight;
    const blendRate = moving ? 10 : 13;
    for (const name of ['Idle', 'IdleTalk', 'Walk', 'Jog', 'Sprint', 'Aim', 'CrouchIdle', 'CrouchWalk']) {
      setActionWeight(rig, name, (weights[name] ?? 0) * locomotionScale, dt, blendRate);
    }

    if (crouching) {
      rig.lastFootContact = -1;
      const crouchWalkAction = rig.actions.CrouchWalk;
      if (crouchWalkAction) crouchWalkAction.setEffectiveTimeScale(clamp(speed / 1.05, 0.72, 1.35));
    } else if (moving) {
      if (previousSpeed <= 0.16) {
        // The player enters on left-foot contact; NPCs keep their seeded phase
        // so a crowd does not march in lockstep.
        rig.gaitPhase = character.userData.character.isPlayer ? 0.12 : rig.phaseOffset;
        rig.lastFootContact = -1;
      }
      const cycleDistance =
        weights.Walk * 1.33 +
        weights.Jog * 5.41 +
        weights.Sprint * 7.15;
      rig.gaitPhase = (rig.gaitPhase + speed / Math.max(1.2, cycleDistance) * dt) % 1;

      for (const name of ['Walk', 'Jog', 'Sprint']) {
        const action = rig.actions[name];
        if (!action) continue;
        action.paused = true;
        action.time = rig.gaitPhase * action.getClip().duration;
      }

      // UAL contact poses are at ~12.5% and ~62.5% of the cycle.
      const contactIndex = Math.floor((((rig.gaitPhase - 0.125) % 1) + 1) % 1 * 2);
      if (contactIndex !== rig.lastFootContact) {
        rig.lastFootContact = contactIndex;
        options.onFootstep?.(clamp(speed / locomotionMaxSpeed, 0, 1), speed > 4.2);
      }
    } else {
      rig.gaitPhase = rig.gaitPhase ?? 0;
      rig.lastFootContact = -1;
    }

    const idleAction = rig.actions.Idle;
    const aimAction = rig.actions.Aim;
    if (idleAction) idleAction.setEffectiveTimeScale(1);
    if (aimAction) aimAction.setEffectiveTimeScale(1);

    rig.mixer.update(dt);

    // UAL already contains the weight shift and forward lean. Keep only a small
    // turn-dependent lean so we enhance the motion instead of double-animating
    // the skeleton.
    const moveRatio = clamp(speed / locomotionMaxSpeed, 0, 1);
    const runRatio = smoothStep(0.20, 0.92, moveRatio);
    const sprintRatio = smoothStep(0.68, 0.99, moveRatio);
    const accelerationLean = clamp(acceleration * 0.0022, -0.022, 0.03);
    const turnLean = clamp(
      -(options.turnRate ?? 0) * (0.008 + moveRatio * 0.018),
      -0.075,
      0.075,
    );
    const forwardLean = moving
      ? 0.004 + moveRatio * 0.018 + sprintRatio * 0.016 + accelerationLean
      : 0;
    rig.motionLeanX = THREE.MathUtils.damp(rig.motionLeanX, rig.baseVisualRotation.x + forwardLean, 9, dt);
    rig.motionLeanZ = THREE.MathUtils.damp(rig.motionLeanZ, rig.baseVisualRotation.z + turnLean, 11, dt);
    rig.visual.rotation.x = rig.motionLeanX;
    rig.visual.rotation.z = rig.motionLeanZ;

    // A light additive pass on top of UAL: hip/chest counter-rotation, arm
    // follow-through and ankle roll make the ordinary walk and sprint read less
    // like rigid clip playback, while staying subtle enough not to fight the
    // authored animation.
    if (moving && !crouching && !aiming) {
      const cycle = rig.gaitPhase * Math.PI * 2;
      const stride = Math.sin(cycle);
      const lift = Math.cos(cycle);
      const chest = rig.bones?.chest;
      const hips = rig.bones?.hips;
      const head = rig.bones?.head;
      const armL = rig.bones?.upper_armL;
      const armR = rig.bones?.upper_armR;
      const footL = rig.bones?.['foot.L'];
      const footR = rig.bones?.['foot.R'];
      if (chest) {
        chest.rotation.y += stride * (0.012 + runRatio * 0.03);
        chest.rotation.z += lift * (0.004 + runRatio * 0.012);
      }
      if (hips) {
        hips.rotation.y -= stride * (0.009 + runRatio * 0.018);
        hips.rotation.z -= lift * (0.003 + runRatio * 0.008);
      }
      if (head) {
        head.rotation.y -= stride * (0.006 + runRatio * 0.012);
        head.rotation.x -= forwardLean * 0.5;
      }
      if (armL) armL.rotation.x += stride * runRatio * 0.012;
      if (armR) armR.rotation.x -= stride * runRatio * 0.012;
      if (footL) footL.rotation.x += Math.max(0, stride) * runRatio * 0.024;
      if (footR) footR.rotation.x += Math.max(0, -stride) * runRatio * 0.024;
      rig.locomotionRunRatio = runRatio;
    } else {
      rig.locomotionRunRatio = 0;
    }

    const locomotionName = weights.Sprint > 0.48 ? 'Sprint' : weights.Jog > 0.48 ? 'Jog' : 'Walk';
    rig.currentName = rig.oneShot?.name ?? (crouching ? (moving ? 'CrouchWalk' : 'CrouchIdle') : moving ? locomotionName : (aiming ? 'Aim' : (idleTalk ? 'IdleTalk' : 'Idle')));
    rig.previousSpeed = speed;

    if (options.aim) {
      // The dedicated aim loop supplies the hand/head pose. Only moving
      // firefights need the procedural right-arm solve to keep the muzzle on
      // the camera aim direction.
      if (moving) applyAimArm(rig);
      aimWeapon(rig);
    }
    return;
  }
  const maxSpeed = options.sprint ? 7.5 : 4.2;
  const moving = speed > 0.12;
  const intensity = Math.min(1, speed / maxSpeed);
  rig.phase += dt * (moving ? (4.8 + intensity * 3.8) : 1.6);
  const swing = moving ? Math.sin(rig.phase) * (0.62 + intensity * 0.28) : 0;
  const armSwing = moving ? -swing * 0.8 : Math.sin(rig.phase) * 0.018;

  rig.leftLeg.pivot.rotation.x = swing;
  rig.rightLeg.pivot.rotation.x = -swing;
  rig.leftLeg.knee.rotation.x = moving ? Math.max(0, -swing) * 0.36 : 0;
  rig.rightLeg.knee.rotation.x = moving ? Math.max(0, swing) * 0.36 : 0;
  rig.leftArm.pivot.rotation.x = armSwing;
  rig.rightArm.pivot.rotation.x = -armSwing;
  rig.leftArm.elbow.rotation.x = moving ? -0.18 - Math.max(0, armSwing) * 0.28 : -0.08;
  rig.rightArm.elbow.rotation.x = moving ? -0.18 - Math.max(0, -armSwing) * 0.28 : -0.08;
  rig.leftArm.pivot.rotation.z = 0.04;
  rig.rightArm.pivot.rotation.z = -0.04;

  const bob = moving ? Math.abs(Math.sin(rig.phase * 2)) * 0.034 * intensity : Math.sin(time * 1.8 + rig.phase) * 0.005;
  rig.visual.position.y = bob;
  rig.torso.rotation.z = moving ? Math.sin(rig.phase) * 0.02 : Math.sin(time * 1.1 + rig.phase) * 0.005;
  rig.headPivot.rotation.y = moving ? Math.sin(rig.phase * 0.5) * 0.035 : Math.sin(time * 0.6 + rig.phase) * 0.09;
  rig.headPivot.rotation.x = options.lookPitch ?? 0;
}
