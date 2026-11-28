import * as THREE from 'three';

const _matrix = new THREE.Matrix4();
const _quaternion = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _position = new THREE.Vector3();
const _euler = new THREE.Euler();
const _color = new THREE.Color();

function smoothstep(value) {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

class ParticlePool {
  constructor(scene, count, blending, opacity = 1) {
    this.count = count;
    this.cursor = 0;
    this.particles = Array.from({ length: count }, () => ({
      life: 0,
      maxLife: 1,
      velocity: new THREE.Vector3(),
      gravity: 0,
      drag: 0,
      startSize: 0.2,
      endSize: 0.2,
      startColor: new THREE.Color(),
      endColor: new THREE.Color(),
      alpha: 0,
      glow: 1,
    }));

    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const sizes = new Float32Array(count);
    const alphas = new Float32Array(count);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geometry.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1));
    geometry.setDrawRange(0, count);
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

    const material = new THREE.ShaderMaterial({
      uniforms: {
        uOpacity: { value: opacity },
      },
      vertexShader: /* glsl */ `
        attribute float aSize;
        attribute float aAlpha;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = color;
          vAlpha = aAlpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(aSize * (360.0 / max(1.0, -mv.z)), 0.0, 96.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec2 p = gl_PointCoord - 0.5;
          float radius = length(p) * 2.0;
          if (radius > 1.0) discard;
          float soft = 1.0 - smoothstep(0.18, 1.0, radius);
          gl_FragColor = vec4(vColor, soft * soft * vAlpha * uOpacity);
        }
      `,
      transparent: true,
      depthWrite: false,
      vertexColors: true,
      blending,
    });

    this.mesh = new THREE.Points(geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = blending === THREE.AdditiveBlending ? 12 : 8;
    scene.add(this.mesh);
    this.geometry = geometry;
    this.positions = positions;
    this.colors = colors;
    this.sizes = sizes;
    this.alphas = alphas;
  }

  emit(position, options = {}) {
    const index = this.cursor;
    this.cursor = (this.cursor + 1) % this.count;
    const particle = this.particles[index];
    particle.life = options.life ?? 0.7;
    particle.maxLife = particle.life;
    particle.velocity.copy(options.velocity ?? new THREE.Vector3());
    particle.gravity = options.gravity ?? -3;
    particle.drag = options.drag ?? 0.6;
    particle.startSize = options.startSize ?? 0.18;
    particle.endSize = options.endSize ?? 0.02;
    particle.startColor.set(options.startColor ?? 0xffd27a);
    particle.endColor.set(options.endColor ?? options.startColor ?? 0x806240);
    particle.alpha = options.alpha ?? 1;
    particle.glow = options.glow ?? 1;
    this.positions[index * 3 + 0] = position.x;
    this.positions[index * 3 + 1] = position.y;
    this.positions[index * 3 + 2] = position.z;
    this.sizes[index] = particle.startSize;
    this.alphas[index] = particle.alpha;
    this.colors[index * 3 + 0] = particle.startColor.r;
    this.colors[index * 3 + 1] = particle.startColor.g;
    this.colors[index * 3 + 2] = particle.startColor.b;
  }

  reset() {
    for (let i = 0; i < this.count; i += 1) {
      this.particles[i].life = 0;
      this.alphas[i] = 0;
      this.sizes[i] = 0;
    }
    this.geometry.attributes.aSize.needsUpdate = true;
    this.geometry.attributes.aAlpha.needsUpdate = true;
  }

  update(dt) {
    let changed = false;
    for (let i = 0; i < this.count; i += 1) {
      const particle = this.particles[i];
      if (particle.life <= 0) continue;
      changed = true;
      particle.life -= dt;
      if (particle.life <= 0) {
        this.alphas[i] = 0;
        this.sizes[i] = 0;
        continue;
      }
      const t = 1 - particle.life / particle.maxLife;
      particle.velocity.y += particle.gravity * dt;
      particle.velocity.multiplyScalar(Math.max(0, 1 - particle.drag * dt));
      const offset = i * 3;
      this.positions[offset] += particle.velocity.x * dt;
      this.positions[offset + 1] += particle.velocity.y * dt;
      this.positions[offset + 2] += particle.velocity.z * dt;
      this.sizes[i] = THREE.MathUtils.lerp(particle.startSize, particle.endSize, smoothstep(t));
      this.alphas[i] = particle.alpha * Math.pow(1 - t, 1.3);
      _color.copy(particle.startColor).lerp(particle.endColor, t);
      this.colors[offset] = _color.r;
      this.colors[offset + 1] = _color.g;
      this.colors[offset + 2] = _color.b;
    }
    if (!changed) return;
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.color.needsUpdate = true;
    this.geometry.attributes.aSize.needsUpdate = true;
    this.geometry.attributes.aAlpha.needsUpdate = true;
  }
}

function makeRadialTexture(inner = 'rgba(255,255,255,1)', outer = 'rgba(255,255,255,0)') {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  gradient.addColorStop(0, inner);
  gradient.addColorStop(0.18, inner);
  gradient.addColorStop(0.52, 'rgba(255,255,255,0.22)');
  gradient.addColorStop(1, outer);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function makeHeadlightTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, 256, 512);
  ctx.globalCompositeOperation = 'lighter';

  // Canvas-side blur softens the projected beam into a light wash instead of
  // leaving hard triangular edges on the asphalt.
  ctx.save();
  ctx.filter = 'blur(8px)';
  for (const centerX of [91, 165]) {
    const cone = ctx.createLinearGradient(0, 512, 0, 0);
    cone.addColorStop(0, 'rgba(255,242,204,0.52)');
    cone.addColorStop(0.18, 'rgba(255,224,160,0.31)');
    cone.addColorStop(0.62, 'rgba(255,207,143,0.09)');
    cone.addColorStop(1, 'rgba(255,207,143,0)');
    ctx.fillStyle = cone;
    ctx.beginPath();
    ctx.moveTo(centerX - 20, 512);
    ctx.lineTo(centerX + 20, 512);
    ctx.lineTo(centerX + (centerX < 128 ? 84 : 52), 0);
    ctx.lineTo(centerX - (centerX < 128 ? 52 : 84), 0);
    ctx.closePath();
    ctx.fill();

    const hotspot = ctx.createRadialGradient(centerX, 472, 2, centerX, 472, 58);
    hotspot.addColorStop(0, 'rgba(255,252,232,0.72)');
    hotspot.addColorStop(0.2, 'rgba(255,231,174,0.38)');
    hotspot.addColorStop(1, 'rgba(255,209,137,0)');
    ctx.fillStyle = hotspot;
    ctx.beginPath();
    ctx.ellipse(centerX, 472, 58, 42, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  return texture;
}

function makeTailLightTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, 256, 512);
  ctx.globalCompositeOperation = 'lighter';
  ctx.save();
  ctx.filter = 'blur(7px)';
  for (const centerX of [74, 182]) {
    const streak = ctx.createLinearGradient(0, 512, 0, 0);
    streak.addColorStop(0, 'rgba(255,24,54,0.62)');
    streak.addColorStop(0.16, 'rgba(255,20,46,0.34)');
    streak.addColorStop(0.58, 'rgba(255,12,36,0.1)');
    streak.addColorStop(1, 'rgba(255,10,30,0)');
    ctx.fillStyle = streak;
    ctx.beginPath();
    ctx.moveTo(centerX - 20, 512);
    ctx.lineTo(centerX + 20, 512);
    ctx.lineTo(centerX + 11, 70);
    ctx.lineTo(centerX - 11, 70);
    ctx.closePath();
    ctx.fill();
    const hotspot = ctx.createRadialGradient(centerX, 465, 2, centerX, 465, 56);
    hotspot.addColorStop(0, 'rgba(255,198,198,0.92)');
    hotspot.addColorStop(0.16, 'rgba(255,46,62,0.64)');
    hotspot.addColorStop(1, 'rgba(255,8,30,0)');
    ctx.fillStyle = hotspot;
    ctx.beginPath();
    ctx.ellipse(centerX, 465, 56, 38, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  return texture;
}

function makeScorchTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(128, 128, 8, 128, 128, 126);
  gradient.addColorStop(0, 'rgba(5,4,5,0.92)');
  gradient.addColorStop(0.45, 'rgba(8,6,7,0.72)');
  gradient.addColorStop(0.78, 'rgba(15,10,10,0.26)');
  gradient.addColorStop(1, 'rgba(15,10,10,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 256, 256);
  ctx.strokeStyle = 'rgba(7,5,6,0.35)';
  ctx.lineWidth = 3;
  for (let i = 0; i < 18; i += 1) {
    const angle = Math.random() * Math.PI * 2;
    const length = 30 + Math.random() * 72;
    ctx.beginPath();
    ctx.moveTo(128 + Math.cos(angle) * 46, 128 + Math.sin(angle) * 46);
    ctx.lineTo(128 + Math.cos(angle) * length, 128 + Math.sin(angle) * length);
    ctx.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function makeSkidTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, 64, 256);
  const lengthFade = ctx.createLinearGradient(0, 0, 0, 256);
  lengthFade.addColorStop(0, 'rgba(0,0,0,0)');
  lengthFade.addColorStop(0.16, 'rgba(0,0,0,0.72)');
  lengthFade.addColorStop(0.5, 'rgba(0,0,0,0.88)');
  lengthFade.addColorStop(0.84, 'rgba(0,0,0,0.72)');
  lengthFade.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = lengthFade;
  ctx.fillRect(0, 0, 64, 256);
  ctx.globalCompositeOperation = 'destination-in';
  const edgeFade = ctx.createLinearGradient(0, 0, 64, 0);
  edgeFade.addColorStop(0, 'rgba(255,255,255,0)');
  edgeFade.addColorStop(0.22, 'rgba(255,255,255,0.72)');
  edgeFade.addColorStop(0.5, '#fff');
  edgeFade.addColorStop(0.78, 'rgba(255,255,255,0.72)');
  edgeFade.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = edgeFade;
  ctx.fillRect(0, 0, 64, 256);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  return texture;
}

export function createVehicleEffects(scene) {
  const sparks = new ParticlePool(scene, 120, THREE.AdditiveBlending, 1);
  const fire = new ParticlePool(scene, 140, THREE.AdditiveBlending, 0.9);
  const smoke = new ParticlePool(scene, 160, THREE.NormalBlending, 0.6);
  const radial = makeRadialTexture();
  const flashes = [];
  const rings = [];
  const flashMaterial = new THREE.SpriteMaterial({
    map: radial,
    color: 0xffb15c,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
    opacity: 0,
  });
  for (let i = 0; i < 5; i += 1) {
    const sprite = new THREE.Sprite(flashMaterial.clone());
    sprite.visible = false;
    sprite.renderOrder = 15;
    scene.add(sprite);
    flashes.push({ sprite, time: 0, duration: 0, startScale: 1, endScale: 8 });
  }

  const fireballs = [];
  const fireballGeometry = new THREE.IcosahedronGeometry(1, 2);
  const fireballMaterial = new THREE.MeshBasicMaterial({
    color: 0xff8c32,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  for (let i = 0; i < 4; i += 1) {
    const mesh = new THREE.Mesh(fireballGeometry, fireballMaterial.clone());
    mesh.visible = false;
    mesh.renderOrder = 13;
    scene.add(mesh);
    fireballs.push({ mesh, time: 0, duration: 0.42 });
  }

  const ringGeometry = new THREE.RingGeometry(0.82, 1, 48);
  const ringMaterial = new THREE.MeshBasicMaterial({
    color: 0x9c8a75,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  for (let i = 0; i < 4; i += 1) {
    const mesh = new THREE.Mesh(ringGeometry, ringMaterial.clone());
    mesh.rotation.x = -Math.PI / 2;
    mesh.visible = false;
    mesh.renderOrder = 14;
    scene.add(mesh);
    rings.push({ mesh, time: 0, duration: 0, radius: 8 });
  }

  const scorchMaterial = new THREE.MeshBasicMaterial({
    map: makeScorchTexture(),
    transparent: true,
    depthWrite: false,
    opacity: 0.76,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const scorchGeometry = new THREE.PlaneGeometry(1, 1);
  scorchGeometry.rotateX(-Math.PI / 2);
  const scorches = new THREE.InstancedMesh(scorchGeometry, scorchMaterial, 36);
  scorches.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scorches.frustumCulled = false;
  scorches.visible = false;
  let scorchCursor = 0;
  let scorchCount = 0;
  scene.add(scorches);

  const headlightGeometry = new THREE.PlaneGeometry(6.2, 18);
  headlightGeometry.rotateX(Math.PI / 2);
  const headlightMaterial = new THREE.MeshBasicMaterial({
    map: makeHeadlightTexture(),
    color: 0xffe4b1,
    transparent: true,
    opacity: 0.24,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -5,
    side: THREE.DoubleSide,
  });
  const headlights = new THREE.Mesh(headlightGeometry, headlightMaterial);
  headlights.position.set(0, 0.055, 8.4);
  headlights.renderOrder = 3;
  headlights.frustumCulled = false;
  const headlightRig = new THREE.Group();
  headlightRig.add(headlights);
  headlightRig.visible = false;
  scene.add(headlightRig);
  let playerVehicle = null;

  const brakeGlowGeometry = new THREE.PlaneGeometry(3.5, 6.2);
  brakeGlowGeometry.rotateX(Math.PI / 2);
  const brakeGlowMaterial = new THREE.MeshBasicMaterial({
    map: radial,
    color: 0xff1838,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -7,
    side: THREE.DoubleSide,
  });
  const brakeGlow = new THREE.Mesh(brakeGlowGeometry, brakeGlowMaterial);
  brakeGlow.position.set(0, 0.062, -5.0);
  brakeGlow.renderOrder = 3;
  brakeGlow.frustumCulled = false;
  const brakeLightRig = new THREE.Group();
  brakeLightRig.name = 'PlayerBrakeLightGlow';
  brakeLightRig.add(brakeGlow);
  brakeLightRig.visible = false;
  scene.add(brakeLightRig);
  let brakeGlowTarget = 0;

  // Ambient traffic uses instanced ground pools instead of real spot lights.
  // This keeps all moving cars visually connected to the asphalt at dusk while
  // adding only one draw call for the entire stream of traffic.
  const trafficHeadlightGeometry = new THREE.PlaneGeometry(5.4, 15);
  trafficHeadlightGeometry.rotateX(Math.PI / 2);
  const trafficHeadlightMaterial = new THREE.MeshBasicMaterial({
    map: makeHeadlightTexture(),
    color: 0xffdfb4,
    transparent: true,
    opacity: 0.105,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -5,
    side: THREE.DoubleSide,
  });
  const trafficHeadlights = new THREE.InstancedMesh(trafficHeadlightGeometry, trafficHeadlightMaterial, 48);
  trafficHeadlights.name = 'TrafficHeadlightPools';
  trafficHeadlights.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  trafficHeadlights.frustumCulled = false;
  trafficHeadlights.renderOrder = 3;
  trafficHeadlights.count = 0;
  scene.add(trafficHeadlights);
  const trafficHeadlightDummy = new THREE.Object3D();

  const trafficTailLightGeometry = new THREE.PlaneGeometry(3.9, 7.2);
  trafficTailLightGeometry.rotateX(Math.PI / 2);
  const trafficTailLightMaterial = new THREE.MeshBasicMaterial({
    map: makeTailLightTexture(),
    color: 0xffffff,
    transparent: true,
    opacity: 0.16,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -7,
    side: THREE.DoubleSide,
  });
  const trafficTailLights = new THREE.InstancedMesh(trafficTailLightGeometry, trafficTailLightMaterial, 48);
  trafficTailLights.name = 'TrafficTailLightPools';
  trafficTailLights.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  trafficTailLights.frustumCulled = false;
  trafficTailLights.renderOrder = 3;
  trafficTailLights.count = 0;
  scene.add(trafficTailLights);
  const trafficTailLightDummy = new THREE.Object3D();
  const tailLightColor = new THREE.Color();

  // Emergency light spill is a single instanced additive mesh. It gives every
  // police car a readable coloured pool on wet asphalt without adding real
  // point lights (which are especially expensive on mobile GPUs).
  const policePoolGeometry = new THREE.CircleGeometry(5.8, 24);
  policePoolGeometry.rotateX(-Math.PI / 2);
  const policePoolMaterial = new THREE.MeshBasicMaterial({
    map: makeHeadlightTexture(),
    color: 0xffffff,
    transparent: true,
    opacity: 0.22,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -5,
    polygonOffsetUnits: -9,
    side: THREE.DoubleSide,
  });
  const policeLightPools = new THREE.InstancedMesh(policePoolGeometry, policePoolMaterial, 16);
  policeLightPools.name = 'PoliceEmergencyLightPools';
  policeLightPools.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  policeLightPools.frustumCulled = false;
  policeLightPools.renderOrder = 4;
  policeLightPools.count = 0;
  scene.add(policeLightPools);
  const policePoolDummy = new THREE.Object3D();
  const policePoolColor = new THREE.Color();

  const skidGeometry = new THREE.PlaneGeometry(1, 1);
  skidGeometry.rotateX(-Math.PI / 2);
  const skidMaterial = new THREE.MeshBasicMaterial({
    map: makeSkidTexture(),
    color: 0x09090b,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -5,
    polygonOffsetUnits: -9,
  });
  const skidMarks = new THREE.InstancedMesh(skidGeometry, skidMaterial, 720);
  skidMarks.name = 'TireSkidMarks';
  skidMarks.userData.tireSkidMarks = true;
  skidMarks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  skidMarks.frustumCulled = false;
  skidMarks.renderOrder = 2;
  skidMarks.count = 0;
  scene.add(skidMarks);
  const skidDummy = new THREE.Object3D();
  let skidCursor = 0;
  let skidCount = 0;
  let skidClock = 0;
  let tireSmokeAccumulator = 0;

  function addSkidSegment(x, y, z, yaw, length) {
    skidDummy.position.set(x, y, z);
    skidDummy.rotation.set(0, yaw, 0);
    skidDummy.scale.set(0.24, 1, Math.max(0.16, length));
    skidDummy.updateMatrix();
    skidMarks.setMatrixAt(skidCursor, skidDummy.matrix);
    skidCursor = (skidCursor + 1) % skidMarks.instanceMatrix.count;
    skidCount = Math.min(skidMarks.instanceMatrix.count, skidCount + 1);
    skidMarks.count = skidCount;
    skidMarks.visible = true;
    skidMarks.instanceMatrix.needsUpdate = true;
  }

  function emitTireSmoke(position, intensity = 1) {
    smoke.emit(position, {
      velocity: new THREE.Vector3(
        (Math.random() - 0.5) * 0.65,
        0.35 + Math.random() * 0.55,
        (Math.random() - 0.5) * 0.65,
      ),
      gravity: 0.08,
      drag: 1.1,
      life: 0.48 + Math.random() * 0.5,
      startSize: (0.16 + Math.random() * 0.1) * intensity,
      endSize: (0.7 + Math.random() * 0.55) * intensity,
      startColor: Math.random() > 0.35 ? 0x8d8a8f : 0xb0abb0,
      endColor: 0x47454b,
      alpha: 0.27 + Math.random() * 0.12,
    });
  }

  function updateDrivingEffects(vehicle, state) {
    if (!vehicle || vehicle.userData.vehicle.destroyed) return;
    const data = vehicle.userData.vehicle;
    const speed = Math.abs(state.speed ?? 0);
    const steering = Math.abs(state.steering ?? 0);
    const handbrake = Boolean(state.handbrake);
    brakeGlowTarget = handbrake || (state.throttle ?? 0) < -0.05 ? 1 : 0;
    const drifting = handbrake && speed > 4.5 && (steering > 0.16 || (state.throttle ?? 0) > 0.55);
    if (!drifting || data.type === 'motorcycle') return;

    const dt = Math.min(state.dt ?? 0.016, 0.05);
    const yaw = vehicle.rotation.y;
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    const rear = data.config.length * 0.31;
    const halfTrack = data.config.width * 0.43;
    const markY = vehicle.position.y - 0.045;
    skidClock += dt;
    if (skidClock >= 0.045) {
      const segmentLength = Math.max(0.16, speed * skidClock * 1.18);
      for (const side of [-1, 1]) {
        addSkidSegment(
          vehicle.position.x - fx * rear + rx * halfTrack * side,
          markY,
          vehicle.position.z - fz * rear + rz * halfTrack * side,
          yaw,
          segmentLength,
        );
      }
      skidClock = 0;
    }

    tireSmokeAccumulator += dt * (5.5 + speed * 0.85);
    while (tireSmokeAccumulator >= 1) {
      const side = Math.random() > 0.5 ? 1 : -1;
      _position.set(
        vehicle.position.x - fx * rear + rx * halfTrack * side,
        markY + 0.18,
        vehicle.position.z - fz * rear + rz * halfTrack * side,
      );
      emitTireSmoke(_position, 0.85 + Math.min(0.65, speed * 0.035));
      tireSmokeAccumulator -= 1;
    }
  }

  function updateTrafficHeadlights(vehicles, cameraPosition) {
    let count = 0;
    for (const vehicle of vehicles) {
      if (count >= trafficHeadlights.instanceMatrix.count || vehicle === playerVehicle || !vehicle.visible) continue;
      const data = vehicle.userData.vehicle;
      if (!data || data.destroyed || (!vehicle.userData.traffic && !data.chasing && !data.police)) continue;
      if (cameraPosition) {
        const dx = vehicle.position.x - cameraPosition.x;
        const dz = vehicle.position.z - cameraPosition.z;
        if (dx * dx + dz * dz > 145 * 145) continue;
      }
      const forwardX = Math.sin(vehicle.rotation.y);
      const forwardZ = Math.cos(vehicle.rotation.y);
      const isMotorcycle = data.type === 'motorcycle';
      const isTruck = data.type === 'truck';
      const forwardOffset = isMotorcycle ? 5.6 : isTruck ? 9.3 : 8.4;
      trafficHeadlightDummy.position.set(
        vehicle.position.x + forwardX * forwardOffset,
        vehicle.position.y + 0.058,
        vehicle.position.z + forwardZ * forwardOffset,
      );
      trafficHeadlightDummy.rotation.set(0, vehicle.rotation.y, 0);
      trafficHeadlightDummy.scale.set(isMotorcycle ? 0.42 : isTruck ? 1.08 : 0.9, 1, isMotorcycle ? 0.72 : isTruck ? 1.12 : 0.96);
      trafficHeadlightDummy.updateMatrix();
      trafficHeadlights.setMatrixAt(count, trafficHeadlightDummy.matrix);
      count += 1;
    }
    trafficHeadlights.count = count;
    trafficHeadlights.visible = count > 0;
    if (count > 0) trafficHeadlights.instanceMatrix.needsUpdate = true;
  }

  function updatePoliceLightPools(vehicles, cameraPosition) {
    let count = 0;
    const phase = performance.now() * 0.009;
    for (const vehicle of vehicles) {
      if (count >= policeLightPools.instanceMatrix.count || vehicle === playerVehicle || !vehicle.visible) continue;
      const data = vehicle.userData.vehicle;
      if (!data?.isPolice || data.destroyed) continue;
      if (cameraPosition) {
        const dx = vehicle.position.x - cameraPosition.x;
        const dz = vehicle.position.z - cameraPosition.z;
        if (dx * dx + dz * dz > 150 * 150) continue;
      }
      policePoolDummy.position.set(vehicle.position.x, vehicle.position.y + 0.061, vehicle.position.z);
      policePoolDummy.rotation.set(0, vehicle.rotation.y, 0);
      const pulse = 0.74 + Math.max(0, Math.sin(phase + count * 1.37)) * 0.38;
      policePoolDummy.scale.set(pulse, 1, pulse * 1.42);
      policePoolDummy.updateMatrix();
      policeLightPools.setMatrixAt(count, policePoolDummy.matrix);
      const red = Math.sin(phase + count * 1.37) > 0;
      policePoolColor.setHex(red ? 0xff1947 : 0x1e66ff);
      policeLightPools.setColorAt(count, policePoolColor);
      count += 1;
    }
    policeLightPools.count = count;
    policeLightPools.visible = count > 0;
    if (count > 0) {
      policeLightPools.instanceMatrix.needsUpdate = true;
      if (policeLightPools.instanceColor) policeLightPools.instanceColor.needsUpdate = true;
    }
  }

  function updateTrafficTailLights(vehicles, cameraPosition) {
    let count = 0;
    for (const vehicle of vehicles) {
      if (count >= trafficTailLights.instanceMatrix.count || vehicle === playerVehicle || !vehicle.visible) continue;
      const data = vehicle.userData.vehicle;
      if (!data || data.destroyed || (!vehicle.userData.traffic && !data.chasing && !data.police)) continue;
      if (cameraPosition) {
        const dx = vehicle.position.x - cameraPosition.x;
        const dz = vehicle.position.z - cameraPosition.z;
        if (dx * dx + dz * dz > 145 * 145) continue;
      }
      const forwardX = Math.sin(vehicle.rotation.y);
      const forwardZ = Math.cos(vehicle.rotation.y);
      const isMotorcycle = data.type === 'motorcycle';
      const isTruck = data.type === 'truck';
      const rearOffset = data.config.length * 0.5 + (isMotorcycle ? 2.0 : isTruck ? 3.5 : 2.7);
      trafficTailLightDummy.position.set(
        vehicle.position.x - forwardX * rearOffset,
        vehicle.position.y + 0.058,
        vehicle.position.z - forwardZ * rearOffset,
      );
      trafficTailLightDummy.rotation.set(0, vehicle.rotation.y, 0);
      trafficTailLightDummy.scale.set(isMotorcycle ? 0.48 : isTruck ? 1.14 : 0.96, 1, isMotorcycle ? 0.72 : isTruck ? 1.14 : 0.96);
      trafficTailLightDummy.updateMatrix();
      trafficTailLights.setMatrixAt(count, trafficTailLightDummy.matrix);
      const brakeStrength = THREE.MathUtils.clamp(data.brakeIntensity ?? 0.22, 0.14, 1);
      tailLightColor.setRGB(0.48 + brakeStrength * 0.52, 0.025 + brakeStrength * 0.08, 0.04 + brakeStrength * 0.14);
      trafficTailLights.setColorAt(count, tailLightColor);
      count += 1;
    }
    trafficTailLights.count = count;
    trafficTailLights.visible = count > 0;
    if (count > 0) {
      trafficTailLights.instanceMatrix.needsUpdate = true;
      if (trafficTailLights.instanceColor) trafficTailLights.instanceColor.needsUpdate = true;
    }
  }

  function setPlayerVehicle(vehicle) {
    playerVehicle = vehicle ?? null;
    headlightRig.visible = Boolean(playerVehicle && playerVehicle.userData.vehicle.type !== 'motorcycle' && !playerVehicle.userData.vehicle.destroyed);
    brakeLightRig.visible = Boolean(playerVehicle && !playerVehicle.userData.vehicle.destroyed);
    if (!playerVehicle) brakeGlowTarget = 0;
    if (playerVehicle) {
      const data = playerVehicle.userData.vehicle;
      const isMotorcycle = data.type === 'motorcycle';
      const isTruck = data.type === 'truck';
      headlights.scale.set(
        isMotorcycle ? 0.54 : isTruck ? 1.08 : 0.92,
        1,
        isMotorcycle ? 0.72 : isTruck ? 1.14 : 0.96,
      );
      headlightMaterial.opacity = isTruck ? 0.3 : 0.24;
      brakeGlow.position.z = -(data.config.length * 0.5 + (isMotorcycle ? 2.0 : isTruck ? 3.6 : 2.8));
      brakeGlow.scale.set(isMotorcycle ? 0.55 : isTruck ? 1.16 : 1, 1, isMotorcycle ? 0.72 : isTruck ? 1.15 : 1);
    }
  }

  const tempVector = new THREE.Vector3();
  let fireClock = 0;
  let smokeClock = 0;

  function emitImpact(position, normal = null, color = 0xffc06a, count = 9) {
    for (let i = 0; i < count; i += 1) {
      const velocity = new THREE.Vector3(
        (Math.random() - 0.5) * 4.4,
        0.7 + Math.random() * 3.8,
        (Math.random() - 0.5) * 4.4,
      );
      if (normal) velocity.addScaledVector(normal, 1.2 + Math.random() * 2.4);
      sparks.emit(position, {
        velocity,
        gravity: -10,
        drag: 1.7,
        life: 0.22 + Math.random() * 0.46,
        startSize: 0.055 + Math.random() * 0.05,
        endSize: 0.01,
        startColor: color,
        endColor: 0x4d2210,
      });
    }
  }

  function emitFire(position, scale = 1, burst = 1) {
    for (let i = 0; i < burst; i += 1) {
      fire.emit(tempVector.set(
        position.x + (Math.random() - 0.5) * 0.52 * scale,
        position.y + Math.random() * 0.38 * scale,
        position.z + (Math.random() - 0.5) * 0.52 * scale,
      ), {
        velocity: new THREE.Vector3(
          (Math.random() - 0.5) * 0.65,
          0.6 + Math.random() * 1.35,
          (Math.random() - 0.5) * 0.65,
        ),
        gravity: 1.15,
        drag: 0.85,
        life: 0.34 + Math.random() * 0.5,
        startSize: (0.32 + Math.random() * 0.34) * scale,
        endSize: (0.04 + Math.random() * 0.06) * scale,
        startColor: Math.random() > 0.38 ? 0xff8a29 : 0xffd36b,
        endColor: 0xc12e12,
      });
    }
  }

  function emitSmoke(position, scale = 1, burst = 1) {
    for (let i = 0; i < burst; i += 1) {
      smoke.emit(tempVector.set(
        position.x + (Math.random() - 0.5) * 0.5 * scale,
        position.y + 0.2 + Math.random() * 0.45 * scale,
        position.z + (Math.random() - 0.5) * 0.5 * scale,
      ), {
        velocity: new THREE.Vector3(
          (Math.random() - 0.5) * 0.48,
          0.68 + Math.random() * 0.92,
          (Math.random() - 0.5) * 0.48,
        ),
        gravity: 0.34,
        drag: 0.38,
        life: 1.25 + Math.random() * 1.9,
        startSize: (0.36 + Math.random() * 0.24) * scale,
        endSize: (1.2 + Math.random() * 1.2) * scale,
        startColor: Math.random() > 0.5 ? 0x29272a : 0x4b4749,
        endColor: 0x0f1012,
        alpha: 0.62 + Math.random() * 0.25,
      });
    }
  }

  function addScorch(position) {
    const index = scorchCursor;
    scorchCursor = (scorchCursor + 1) % scorches.count;
    scorchCount = Math.min(scorches.count, scorchCount + 1);
    _position.set(position.x, position.y + 0.018, position.z);
    _euler.set(0, Math.random() * Math.PI * 2, 0);
    _quaternion.setFromEuler(_euler);
    _scale.set(5.2 + Math.random() * 2.8, 1, 5.2 + Math.random() * 2.8);
    _matrix.compose(_position, _quaternion, _scale);
    scorches.setMatrixAt(index, _matrix);
    scorches.instanceMatrix.needsUpdate = true;
    scorches.visible = true;
  }

  function explosion(position, groundY = position.y) {
    const origin = position.clone();
    origin.y = groundY;
    emitImpact(origin.clone().add(new THREE.Vector3(0, 0.55, 0)), null, 0xffb04a, 34);
    emitFire(origin.clone().add(new THREE.Vector3(0, 0.35, 0)), 1.75, 38);
    emitSmoke(origin.clone().add(new THREE.Vector3(0, 0.7, 0)), 1.8, 24);
    addScorch(origin);

    const flash = flashes.find((item) => item.time <= 0) ?? flashes[0];
    flash.time = 0.52;
    flash.duration = 0.52;
    flash.startScale = 1.2;
    flash.endScale = 5.6;
    flash.sprite.position.copy(origin).add(new THREE.Vector3(0, 1.1, 0));
    flash.sprite.material.opacity = 1;
    flash.sprite.scale.setScalar(1.2);
    flash.sprite.visible = true;

    for (let i = 0; i < 3; i += 1) {
      const fireball = fireballs[i % fireballs.length];
      fireball.time = fireball.duration - i * 0.035;
      fireball.endScale = i === 0 ? 1.75 : i === 1 ? 1.25 : 0.9;
      const angle = i * Math.PI * 0.72 + Math.random() * 0.35;
      fireball.mesh.position.copy(origin).add(new THREE.Vector3(
        Math.cos(angle) * (i === 0 ? 0 : 0.45),
        0.72 + i * 0.36,
        Math.sin(angle) * (i === 0 ? 0 : 0.45),
      ));
      fireball.mesh.material.color.setHex(i === 0 ? 0xff6d1f : i === 1 ? 0xffb33c : 0xffe09a);
      fireball.mesh.scale.setScalar(0.32 + i * 0.12);
      fireball.mesh.material.opacity = 0.38;
      fireball.mesh.visible = true;
    }

    const ring = rings.find((item) => item.time <= 0) ?? rings[0];
    ring.time = 0.52;
    ring.duration = 0.52;
    ring.radius = 6.2;
    ring.mesh.position.copy(origin).add(new THREE.Vector3(0, 0.06, 0));
    ring.mesh.scale.setScalar(1);
    ring.mesh.material.opacity = 0.14;
    ring.mesh.visible = true;
  }

  function emitBurning(position, intensity = 1) {
    fireClock += 1;
    smokeClock += 1;
    if (fireClock % 2 === 0) emitFire(position, 0.85 * intensity, 2);
    if (smokeClock % 3 === 0) emitSmoke(position, 0.9 * intensity, 1);
  }

  function update(dt, vehicles = null, cameraPosition = null) {
    sparks.update(dt);
    fire.update(dt);
    smoke.update(dt);
    for (const flash of flashes) {
      if (flash.time <= 0) continue;
      flash.time -= dt;
      const t = 1 - Math.max(0, flash.time) / flash.duration;
      flash.sprite.scale.setScalar(THREE.MathUtils.lerp(flash.startScale, flash.endScale, smoothstep(t)));
      flash.sprite.material.opacity = Math.pow(1 - t, 1.5);
      if (flash.time <= 0) {
        flash.sprite.visible = false;
        flash.time = 0;
      }
    }
    for (const fireball of fireballs) {
      if (fireball.time <= 0) continue;
      fireball.time -= dt;
      const t = 1 - Math.max(0, fireball.time) / fireball.duration;
      fireball.mesh.scale.setScalar(THREE.MathUtils.lerp(0.38, fireball.endScale ?? 1.5, smoothstep(t)));
      fireball.mesh.material.opacity = Math.pow(1 - t, 1.8) * 0.38;
      fireball.mesh.position.y += dt * 0.32;
      if (fireball.time <= 0) {
        fireball.mesh.visible = false;
        fireball.time = 0;
      }
    }
    for (const ring of rings) {
      if (ring.time <= 0) continue;
      ring.time -= dt;
      const t = 1 - Math.max(0, ring.time) / ring.duration;
      ring.mesh.scale.setScalar(THREE.MathUtils.lerp(0.8, ring.radius, smoothstep(t)));
      ring.mesh.material.opacity = 0.14 * (1 - t);
      if (ring.time <= 0) {
        ring.mesh.visible = false;
        ring.time = 0;
      }
    }
    if (playerVehicle) {
      const data = playerVehicle.userData.vehicle;
      const active = data.type !== 'motorcycle' && !data.destroyed && playerVehicle.visible;
      headlightRig.visible = active;
      brakeLightRig.visible = !data.destroyed && playerVehicle.visible;
      brakeLightRig.position.set(playerVehicle.position.x, playerVehicle.position.y, playerVehicle.position.z);
      brakeLightRig.rotation.y = playerVehicle.rotation.y;
      brakeGlowMaterial.opacity = THREE.MathUtils.damp(brakeGlowMaterial.opacity, brakeGlowTarget * 0.32, 11, dt);
      if (active) {
        headlightRig.position.set(playerVehicle.position.x, playerVehicle.position.y, playerVehicle.position.z);
        headlightRig.rotation.y = playerVehicle.rotation.y;
        const speedGlow = Math.min(0.08, Math.abs(data.speed) * 0.0025);
        headlightMaterial.opacity = (data.type === 'truck' ? 0.3 : 0.24) + speedGlow;
      }
    } else {
      brakeGlowTarget = 0;
      brakeGlowMaterial.opacity = 0;
    }
    if (vehicles) updateTrafficHeadlights(vehicles, cameraPosition);
    if (vehicles) updateTrafficTailLights(vehicles, cameraPosition);
    if (vehicles) updatePoliceLightPools(vehicles, cameraPosition);
    if (scorchCount > 0) scorches.visible = true;
  }

  function reset() {
    sparks.reset();
    fire.reset();
    smoke.reset();
    for (const item of flashes) {
      item.time = 0;
      item.sprite.visible = false;
      item.sprite.material.opacity = 0;
    }
    for (const item of fireballs) {
      item.time = 0;
      item.mesh.visible = false;
    }
    for (const item of rings) {
      item.time = 0;
      item.mesh.visible = false;
    }
    scorchCursor = 0;
    scorchCount = 0;
    scorches.count = 0;
    scorches.visible = false;
    skidCursor = 0;
    skidCount = 0;
    skidMarks.count = 0;
    skidMarks.visible = false;
    trafficHeadlights.count = 0;
    trafficTailLights.count = 0;
    policeLightPools.count = 0;
    headlightRig.visible = false;
    brakeLightRig.visible = false;
    brakeGlowMaterial.opacity = 0;
    brakeGlowTarget = 0;
    playerVehicle = null;
  }

  return {
    emitImpact,
    emitFire,
    emitSmoke,
    emitBurning,
    explosion,
    setPlayerVehicle,
    updateDrivingEffects,
    update,
    reset,
  };
}
