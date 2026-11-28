import * as THREE from 'three';

let blobTexture;
let blobMaterial;
let blobGeometry;
let shadowSystem = null;
const shadowEntries = [];
const _position = new THREE.Vector3();
const _quaternion = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _matrix = new THREE.Matrix4();

function ensureBlobAssets() {
  if (blobTexture) return;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
  gradient.addColorStop(0, 'rgba(0,0,0,0.42)');
  gradient.addColorStop(0.34, 'rgba(0,0,0,0.34)');
  gradient.addColorStop(0.7, 'rgba(0,0,0,0.12)');
  gradient.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  const contact = ctx.createRadialGradient(64, 64, 1, 64, 64, 34);
  contact.addColorStop(0, 'rgba(0,0,0,0.24)');
  contact.addColorStop(0.52, 'rgba(0,0,0,0.13)');
  contact.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = contact;
  ctx.fillRect(0, 0, 128, 128);
  blobTexture = new THREE.CanvasTexture(canvas);
  blobTexture.colorSpace = THREE.SRGBColorSpace;
  blobMaterial = new THREE.MeshBasicMaterial({
    map: blobTexture,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    color: 0x000000,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  blobGeometry = new THREE.PlaneGeometry(1, 1);
  blobGeometry.rotateX(-Math.PI / 2);
  blobGeometry.userData.shared = true;
}

function isWorldVisible(object) {
  let current = object;
  while (current) {
    if (!current.visible) return false;
    current = current.parent;
  }
  return true;
}

function createBucket(opacity) {
  const material = blobMaterial.clone();
  material.opacity = opacity;
  const mesh = new THREE.InstancedMesh(blobGeometry, material, 384);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  mesh.count = 0;
  mesh.userData.shadowOpacity = opacity;
  shadowSystem.scene.add(mesh);
  const bucket = { mesh, opacity, count: 0 };
  shadowSystem.buckets.set(opacity.toFixed(2), bucket);
  return bucket;
}

export function initBlobShadowSystem(scene) {
  ensureBlobAssets();
  if (shadowSystem?.scene === scene) return shadowSystem;
  shadowSystem = { scene, buckets: new Map() };
  shadowEntries.length = 0;
  return shadowSystem;
}

export function createBlobShadow(width, length, opacity = 1) {
  ensureBlobAssets();
  const anchor = new THREE.Object3D();
  anchor.position.y = 0.035;
  anchor.userData.noMerge = true;
  anchor.userData.blob = true;
  anchor.userData.baseOpacity = opacity;
  anchor.userData.blobWidth = width;
  anchor.userData.blobLength = length;
  if (shadowSystem) shadowEntries.push(anchor);
  return anchor;
}

// Dynamic actors are rebuilt on respawn. Their blob anchors live in a global
// instancing pool, so removing the scene object alone would leave invisible
// entries behind and eventually exhaust the per-bucket instance budget.
export function releaseBlobShadows(root) {
  if (!root) return;
  for (let i = shadowEntries.length - 1; i >= 0; i -= 1) {
    let current = shadowEntries[i];
    while (current && current !== root) current = current.parent;
    if (current === root) shadowEntries.splice(i, 1);
  }
}

export function updateBlobShadows(camera) {
  if (!shadowSystem) return;
  for (const bucket of shadowSystem.buckets.values()) bucket.count = 0;
  for (const anchor of shadowEntries) {
    if (!isWorldVisible(anchor)) continue;
    anchor.getWorldPosition(_position);
    if (camera) {
      const dx = _position.x - camera.position.x;
      const dz = _position.z - camera.position.z;
      if (dx * dx + dz * dz > 210 * 210) continue;
    }
    const key = (anchor.userData.baseOpacity ?? 1).toFixed(2);
    let bucket = shadowSystem.buckets.get(key);
    if (!bucket) bucket = createBucket(Number(key));
    if (bucket.count >= bucket.mesh.instanceMatrix.count) continue;
    anchor.getWorldQuaternion(_quaternion);
    _scale.set(anchor.userData.blobWidth, 1, anchor.userData.blobLength);
    _matrix.compose(_position, _quaternion, _scale);
    bucket.mesh.setMatrixAt(bucket.count, _matrix);
    bucket.count += 1;
  }
  for (const bucket of shadowSystem.buckets.values()) {
    bucket.mesh.count = bucket.count;
    bucket.mesh.visible = bucket.count > 0;
    if (bucket.count > 0) bucket.mesh.instanceMatrix.needsUpdate = true;
  }
}
