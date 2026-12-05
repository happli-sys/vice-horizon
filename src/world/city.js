import * as THREE from 'three';
import {
  mulberry32,
  randRange,
  choose,
  roundedBox,
  makeCanvas,
  canvasTexture,
  clamp,
  mergeStaticGroup,
} from '../utils.js';
import { MAT, material as cachedMaterial } from './materials.js';

export const CITY = {
  blockSize: 72,
  spacing: 92,
  gridCount: 7,
  roadHalf: 10,
  extent: 330,
  roadCenters: [-322, -230, -138, -46, 46, 138, 230, 322],
  blockCenters: [-276, -184, -92, 0, 92, 184, 276],
};

const PASTELS = [0xe9c9a0, 0xf0d8c4, 0xd4c0b2, 0xe3a890, 0xb5d0c7, 0xd8c8d8, 0xf0b6a3, 0xbdd4dc, 0xe7d19f];
const ACCENTS = [0x75384a, 0x27495e, 0x9a5b3f, 0x58765f, 0x7b6188, 0x9b763a];
const SIGN_WORDS = ['VICE', 'PALMS', 'OCEAN', 'LIDO', 'NOIR', 'SUNSET', 'FLAMINGO', 'CORAL'];
let SCENE_PROP_COLLIDERS = null;
const PROP_WORLD_POSITION = new THREE.Vector3();

function registerPropCollider(x, z, radius, height = 2) {
  if (!SCENE_PROP_COLLIDERS) return;
  SCENE_PROP_COLLIDERS.push({ minX: x - radius, maxX: x + radius, minZ: z - radius, maxZ: z + radius, height });
}

function registerObjectCollider(object, radius, height) {
  if (!SCENE_PROP_COLLIDERS) return;
  object.updateWorldMatrix(true, false);
  object.getWorldPosition(PROP_WORLD_POSITION);
  registerPropCollider(PROP_WORLD_POSITION.x, PROP_WORLD_POSITION.z, radius, height);
}

function addMesh(parent, geometry, material, position, rotation, cast = true, receive = true) {
  if (geometry.groups?.length) geometry.clearGroups();
  const mesh = new THREE.Mesh(geometry, material);
  if (position) mesh.position.set(position[0], position[1], position[2]);
  if (rotation) mesh.rotation.set(rotation[0], rotation[1], rotation[2]);
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  parent.add(mesh);
  return mesh;
}

function makeSky(scene) {
  const geo = new THREE.SphereGeometry(1250, 32, 20);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      topColor: { value: new THREE.Color(0x1b1944) },
      midColor: { value: new THREE.Color(0x8f4777) },
      horizonColor: { value: new THREE.Color(0xffa178) },
      sunColor: { value: new THREE.Color(0xffe0a4) },
      sunDirection: { value: new THREE.Vector3(-0.32, 0.18, 0.93).normalize() },
    },
    vertexShader: `
      varying vec3 vWorld;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vWorld = normalize(world.xyz);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 vWorld;
      uniform vec3 topColor;
      uniform vec3 midColor;
      uniform vec3 horizonColor;
      uniform vec3 sunColor;
      uniform vec3 sunDirection;
      void main() {
        float h = clamp(vWorld.y * 0.72 + 0.28, 0.0, 1.0);
        vec3 color = mix(horizonColor, midColor, smoothstep(0.24, 0.57, h));
        color = mix(color, topColor, smoothstep(0.56, 1.0, h));
        float sun = pow(max(dot(vWorld, sunDirection), 0.0), 190.0);
        float glow = pow(max(dot(vWorld, sunDirection), 0.0), 12.0);
        color += sunColor * sun * 2.1 + vec3(1.0, 0.35, 0.18) * glow * 0.17;
        float band = smoothstep(0.0, 0.08, vWorld.y) * 0.06;
        color += vec3(0.15, 0.05, 0.12) * band;
        gl_FragColor = vec4(color, 1.0);
      }
    `,
  });
  const sky = new THREE.Mesh(geo, mat);
  sky.frustumCulled = false;
  scene.add(sky);
  return sky;
}

function makeOcean(scene) {
  const geo = new THREE.PlaneGeometry(900, 1600, 10, 20);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    transparent: false,
    uniforms: {
      time: { value: 0 },
      deep: { value: new THREE.Color(0x0d435c) },
      shallow: { value: new THREE.Color(0x2aa1a4) },
      glint: { value: new THREE.Color(0xffd6a3) },
    },
    vertexShader: `
      uniform float time;
      varying vec3 vWorld;
      varying float vWave;
      void main() {
        vec3 p = position;
        float w = sin(p.x * 0.055 + time * 0.8) * 0.11 + sin(p.z * 0.038 - time * 1.1) * 0.08;
        p.y += w;
        vWave = w;
        vec4 world = modelMatrix * vec4(p, 1.0);
        vWorld = world.xyz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: `
      uniform float time;
      uniform vec3 deep;
      uniform vec3 shallow;
      uniform vec3 glint;
      varying vec3 vWorld;
      varying float vWave;
      void main() {
        float bands = sin(vWorld.z * 0.17 + vWorld.x * 0.035 + time * 2.1) * 0.5 + 0.5;
        float horizon = clamp((vWorld.x - 320.0) / 500.0, 0.0, 1.0);
        vec3 color = mix(shallow, deep, smoothstep(0.0, 0.6, horizon));
        color += glint * pow(bands, 12.0) * 0.28;
        color += vec3(vWave * 0.4);
        gl_FragColor = vec4(color, 1.0);
      }
    `,
  });
  const ocean = new THREE.Mesh(geo, mat);
  ocean.position.set(845, -0.45, 0);
  scene.add(ocean);
  return { mesh: ocean, material: mat };
}

function makeGround(scene) {
  const ground = addMesh(
    scene,
    new THREE.PlaneGeometry(1700, 1700),
    new THREE.MeshStandardMaterial({ color: 0xc7a77e, roughness: 1 }),
    [0, -0.85, 0],
    [-Math.PI / 2, 0, 0],
    false,
    true,
  );
  const asphalt = addMesh(
    scene,
    roundedBox(680, 0.12, 680, 0.08, 1),
    MAT.asphalt(),
    [0, -0.01, 0],
    null,
    false,
    true,
  );
  asphalt.receiveShadow = true;
  asphalt.userData.noMerge = true;
  ground.userData.noMerge = true;
  return ground;
}

function drawFacade(seed, floors, columns, style, accentColor) {
  const { canvas, ctx } = makeCanvas(256, 512);
  const emission = makeCanvas(256, 512);
  const bump = makeCanvas(256, 512);
  ctx.scale(0.5, 0.5);
  emission.ctx.scale(0.5, 0.5);
  bump.ctx.scale(0.5, 0.5);
  bump.ctx.fillStyle = '#777777';
  bump.ctx.fillRect(0, 0, 512, 1024);
  const rng = mulberry32(seed);
  const base = style === 'glass'
    ? choose(rng, [0x61747d, 0x6f848c, 0x566a73, 0x7d898c, 0x4e6571])
    : choose(rng, PASTELS);
  const baseColor = new THREE.Color(base);
  const dark = baseColor.clone().multiplyScalar(0.74);
  const accent = new THREE.Color(accentColor);
  const gradient = ctx.createLinearGradient(0, 0, 0, 1024);
  gradient.addColorStop(0, `#${dark.getHexString()}`);
  gradient.addColorStop(0.35, `#${baseColor.getHexString()}`);
  gradient.addColorStop(1, `#${baseColor.clone().multiplyScalar(0.9).getHexString()}`);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 512, 1024);

  ctx.fillStyle = 'rgba(255,255,255,0.09)';
  for (let x = 0; x < 512; x += 14 + Math.floor(rng() * 18)) {
    ctx.fillRect(x, 0, 1, 1024);
  }
  ctx.fillStyle = 'rgba(40,30,30,0.12)';
  for (let i = 0; i < 60; i += 1) {
    ctx.fillRect(rng() * 512, rng() * 1024, 1 + rng() * 18, 1);
  }

  const marginX = 26;
  const marginTop = 35;
  const marginBottom = style === 'retail' ? 168 : 46;
  const floorHeight = (1024 - marginTop - marginBottom) / floors;
  const colWidth = (512 - marginX * 2) / columns;
  const winW = colWidth * (style === 'glass' ? 0.78 : 0.53);
  const winH = floorHeight * (style === 'glass' ? 0.68 : 0.49);

  ctx.fillStyle = 'rgba(40,30,39,0.26)';
  for (let f = 0; f < floors; f += 1) {
    const y = marginTop + f * floorHeight + floorHeight - 7;
    ctx.fillRect(0, y, 512, 3);
  }

  for (let f = 0; f < floors; f += 1) {
    for (let c = 0; c < columns; c += 1) {
      const x = marginX + c * colWidth + (colWidth - winW) / 2;
      const y = marginTop + f * floorHeight + floorHeight * 0.12;
      const frame = rng() > 0.73 ? '#4a4146' : '#5c5151';
      ctx.fillStyle = frame;
      ctx.fillRect(x - 5, y - 5, winW + 10, winH + 10);
      const lit = rng() > (style === 'glass' ? 0.38 : 0.56);
      const shade = lit ? 220 + rng() * 25 : 36 + rng() * 34;
      ctx.fillStyle = lit
        ? (style === 'glass'
          ? `rgba(${Math.floor(shade * 0.92)}, ${Math.floor(shade * 0.98)}, 255, 0.9)`
          : `rgba(255, ${Math.floor(shade * 0.84)}, ${Math.floor(shade * 0.62)}, 0.92)`)
        : `rgba(${Math.floor(shade * 0.8)}, ${Math.floor(shade * 1.08)}, ${Math.floor(shade * 1.18)}, 0.92)`;
      ctx.fillRect(x, y, winW, winH);
      ctx.fillStyle = 'rgba(255,255,255,0.16)';
      ctx.fillRect(x + 2, y + 2, Math.max(1, winW * 0.08), winH - 4);
      ctx.fillStyle = 'rgba(23,18,27,0.8)';
      ctx.fillRect(x + winW / 2 - 2, y, 4, winH);
      ctx.fillRect(x, y + winH * 0.5 - 2, winW, 4);
      if (rng() > 0.64) {
        ctx.fillStyle = 'rgba(255,241,211,0.3)';
        ctx.fillRect(x + winW * 0.12, y + winH * 0.15, winW * 0.2, winH * 0.7);
      }
      if (rng() > 0.76) {
        ctx.fillStyle = 'rgba(40,43,45,0.8)';
        ctx.fillRect(x + winW - 14, y + winH - 15, 20, 12);
      }

      if (lit && rng() > 0.17) {
        const ex = emission.ctx;
        ex.fillStyle = `rgba(255, ${Math.floor(148 + rng() * 60)}, ${Math.floor(80 + rng() * 46)}, ${0.65 + rng() * 0.3})`;
        ex.fillRect(x, y, winW, winH);
        ex.fillStyle = 'rgba(255,255,255,0.18)';
        ex.fillRect(x + 2, y + 2, Math.max(1, winW * 0.08), winH - 4);
      }
      bump.ctx.fillStyle = '#3b3b3b';
      bump.ctx.fillRect(x, y, winW, winH);
      bump.ctx.fillStyle = '#bbbbbb';
      bump.ctx.fillRect(x - 5, y - 5, winW + 10, 5);
      bump.ctx.fillRect(x - 5, y + winH, winW + 10, 5);
      bump.ctx.fillRect(x + winW / 2 - 2, y, 4, winH);
    }
  }

  ctx.fillStyle = `#${accent.getHexString()}`;
  ctx.fillRect(0, 0, 512, 14);
  ctx.fillRect(0, 1008, 512, 16);
  ctx.globalAlpha = 0.36;
  ctx.fillRect(marginX - 9, 15, 5, 995);
  ctx.fillRect(512 - marginX + 4, 15, 5, 995);
  ctx.globalAlpha = 1;

  if (style === 'retail') {
    const awningY = 816;
    ctx.fillStyle = `#${accent.getHexString()}`;
    ctx.fillRect(0, awningY, 512, 18);
    ctx.fillStyle = 'rgba(255,246,229,0.8)';
    for (let x = -20; x < 530; x += 50) {
      ctx.save();
      ctx.translate(x, awningY);
      ctx.rotate(-0.36);
      ctx.fillRect(0, 0, 16, 42);
      ctx.restore();
    }
    ctx.fillStyle = 'rgba(26,32,36,0.76)';
    for (let x = 28; x < 480; x += 106) {
      ctx.fillRect(x, 851, 70, 132);
      ctx.fillStyle = 'rgba(255,198,111,0.36)';
      ctx.fillRect(x + 7, 861, 56, 108);
      ctx.fillStyle = 'rgba(26,32,36,0.76)';
    }
    ctx.fillStyle = `#${accent.getHexString()}`;
    ctx.fillRect(225, 850, 62, 138);
    ctx.fillStyle = 'rgba(255,245,223,0.56)';
    ctx.fillRect(238, 868, 36, 4);
  }

  const bumpTexture = canvasTexture(bump.canvas);
  bumpTexture.colorSpace = THREE.NoColorSpace;
  return {
    map: canvasTexture(canvas),
    emissive: canvasTexture(emission.canvas),
    bump: bumpTexture,
    base,
  };
}

const facadeCache = new Map();
function getFacade(seed, floors, columns, style, accentColor) {
  const floorBucket = Math.min(24, Math.max(4, Math.round(floors / 4) * 4));
  const variant = Math.abs(Math.floor(seed)) % 4;
  const key = `${style}:${floorBucket}:${columns}:${variant}`;
  if (!facadeCache.has(key)) {
    const facade = drawFacade(7100 + variant * 1201 + floorBucket * 17, floorBucket, columns, style, accentColor);
    facade.key = key;
    facadeCache.set(key, facade);
  }
  return facadeCache.get(key);
}

function createSignMaterial(word, color = '#b76e5b') {
  const { canvas, ctx } = makeCanvas(512, 128);
  ctx.clearRect(0, 0, 512, 128);
  ctx.font = '900 70px "Arial Narrow", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(42,38,31,0.82)';
  ctx.fillRect(20, 24, 472, 82);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.strokeRect(24, 28, 464, 74);
  ctx.fillStyle = 'rgba(255,244,220,0.96)';
  ctx.fillText(word, 256, 66);
  const texture = canvasTexture(canvas);
  const material = new THREE.MeshStandardMaterial({
    map: texture,
    transparent: true,
    emissive: new THREE.Color(color),
    emissiveMap: texture,
    emissiveIntensity: 0.5,
    roughness: 0.62,
    metalness: 0.08,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  return material;
}

function buildingBodyMaterial(color) {
  return cachedMaterial(`buildingBody:${color}`, () => new THREE.MeshStandardMaterial({ color, roughness: 0.82 }));
}

function buildingTrimMaterial() {
  return cachedMaterial('buildingTrim', () => new THREE.MeshStandardMaterial({ color: 0xb9a99b, roughness: 0.76 }));
}

function buildingAccentMaterial(color) {
  return cachedMaterial(`buildingAccent:${color}`, () => new THREE.MeshStandardMaterial({ color, roughness: 0.68 }));
}

function balconyMaterial() {
  return cachedMaterial('buildingBalconyGlass', () => new THREE.MeshPhysicalMaterial({
    color: 0x7aa0a3,
    transparent: true,
    opacity: 0.36,
    roughness: 0.2,
    metalness: 0.08,
  }));
}

function facadeMaterial(facade, emissive, intensity, side) {
  return cachedMaterial(`facadeMat:${facade.key}:${side}:${intensity}`, () => new THREE.MeshStandardMaterial({
    map: facade.map,
    bumpMap: facade.bump,
    bumpScale: 0.075,
    emissiveMap: facade.emissive,
    emissive,
    emissiveIntensity: intensity,
    roughness: side === 'front' ? 0.7 : 0.72,
    metalness: 0.04,
  }));
}

function createBuilding(parent, cx, cz, width, depth, height, seed, colliders, options = {}) {
  const rng = mulberry32(seed);
  const style = options.downtown && height > 32 && rng() > 0.46
    ? 'glass'
    : (rng() > 0.56 ? 'retail' : 'residential');
  const stepped = options.downtown && height > 25 && rng() > 0.24;
  const upperHeight = stepped ? 3.0 + rng() * 6.8 : 0;
  const roofHeight = height + upperHeight;
  const upperWidth = width * (0.64 + rng() * 0.17);
  const upperDepth = depth * (0.64 + rng() * 0.17);
  const floors = Math.max(3, Math.floor(height / 3.05));
  const accent = choose(rng, ACCENTS);
  const signWord = rng() > 0.74 ? choose(rng, SIGN_WORDS) : null;
  const front = getFacade(seed + 19, floors, 5, style, accent);
  const side = getFacade(seed + 511, floors, 3, style, accent);
  const bodyColor = style === 'glass'
    ? choose(rng, [0x5e737c, 0x70848c, 0x4d626b, 0x829094])
    : choose(rng, PASTELS);
  const bodyMaterial = buildingBodyMaterial(bodyColor);
  const trimMaterial = buildingTrimMaterial();
  const accentMaterial = buildingAccentMaterial(accent);

  const group = new THREE.Group();
  group.position.set(cx, 0, cz);
  parent.add(group);

  const body = addMesh(group, roundedBox(width, height, depth, 0.14, 3), bodyMaterial, [0, height / 2 + 0.22, 0]);
  body.castShadow = true;
  body.receiveShadow = true;

  const frontMaterial = facadeMaterial(front, 0xffc281, 0.9, 'front');
  const sideMaterial = facadeMaterial(side, 0xffb067, 0.72, 'side');
  const facadeHeight = Math.max(3, height - 0.55);
  const facadeY = height / 2 + 0.22;
  addMesh(group, new THREE.PlaneGeometry(width - 0.18, facadeHeight), frontMaterial, [0, facadeY, depth / 2 + 0.095], null, false, true);
  addMesh(group, new THREE.PlaneGeometry(width - 0.18, facadeHeight), frontMaterial, [0, facadeY, -depth / 2 - 0.095], [0, Math.PI, 0], false, true);
  addMesh(group, new THREE.PlaneGeometry(depth - 0.18, facadeHeight), sideMaterial, [width / 2 + 0.095, facadeY, 0], [0, Math.PI / 2, 0], false, true);
  addMesh(group, new THREE.PlaneGeometry(depth - 0.18, facadeHeight), sideMaterial, [-width / 2 - 0.095, facadeY, 0], [0, -Math.PI / 2, 0], false, true);

  // Rounded art-deco corner piers make the skyline silhouette much less box-like.
  const cornerRadius = Math.min(0.68, Math.min(width, depth) * 0.035);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addMesh(
        group,
        new THREE.CylinderGeometry(cornerRadius, cornerRadius * 1.08, height + 0.25, 12),
        bodyMaterial,
        [sx * (width * 0.5 - cornerRadius * 0.75), height * 0.5 + 0.24, sz * (depth * 0.5 - cornerRadius * 0.75)],
      );
    }
  }

  addMesh(group, roundedBox(width + 0.58, 0.3, depth + 0.58, 0.08, 2), trimMaterial, [0, height + 0.29, 0]);
  addMesh(group, roundedBox(width + 0.4, 0.22, depth + 0.4, 0.06, 1), trimMaterial, [0, 0.33, 0]);
  addMesh(group, roundedBox(0.24, height * 0.92, 0.29, 0.04, 1), accentMaterial, [-width * 0.44, height * 0.49, depth * 0.51]);
  addMesh(group, roundedBox(0.24, height * 0.92, 0.29, 0.04, 1), accentMaterial, [width * 0.44, height * 0.49, depth * 0.51]);

  if (stepped) {
    addMesh(group, roundedBox(upperWidth, upperHeight, upperDepth, 0.15, 2), bodyMaterial, [0, height + upperHeight * 0.5 + 0.22, 0]);
    const upperFacadeHeight = Math.max(2, upperHeight - 0.35);
    const upperFacadeY = height + upperHeight * 0.5 + 0.2;
    addMesh(group, new THREE.PlaneGeometry(upperWidth - 0.16, upperFacadeHeight), frontMaterial, [0, upperFacadeY, upperDepth * 0.5 + 0.09], null, false, true);
    addMesh(group, new THREE.PlaneGeometry(upperWidth - 0.16, upperFacadeHeight), frontMaterial, [0, upperFacadeY, -upperDepth * 0.5 - 0.09], [0, Math.PI, 0], false, true);
    addMesh(group, new THREE.PlaneGeometry(upperDepth - 0.16, upperFacadeHeight), sideMaterial, [upperWidth * 0.5 + 0.09, upperFacadeY, 0], [0, Math.PI / 2, 0], false, true);
    addMesh(group, new THREE.PlaneGeometry(upperDepth - 0.16, upperFacadeHeight), sideMaterial, [-upperWidth * 0.5 - 0.09, upperFacadeY, 0], [0, -Math.PI / 2, 0], false, true);
    addMesh(group, roundedBox(upperWidth + 0.42, 0.24, upperDepth + 0.42, 0.06, 2), trimMaterial, [0, roofHeight + 0.25, 0]);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        addMesh(group, new THREE.CylinderGeometry(cornerRadius * 0.72, cornerRadius * 0.78, upperHeight + 0.15, 10), bodyMaterial, [sx * (upperWidth * 0.5 - cornerRadius * 0.5), height + upperHeight * 0.5 + 0.2, sz * (upperDepth * 0.5 - cornerRadius * 0.5)]);
      }
    }
  }

  // Horizontal cornice bands and vertical fins add real depth to each facade.
  const bandCount = Math.min(7, Math.max(2, Math.floor(height / 8)));
  for (let i = 1; i <= bandCount; i += 1) {
    const bandY = 3.5 + i * (height - 5) / (bandCount + 1);
    addMesh(group, roundedBox(width + 0.18, 0.075, 0.16, 0.025, 1), trimMaterial, [0, bandY, depth * 0.5 + 0.14]);
    addMesh(group, roundedBox(width + 0.18, 0.075, 0.16, 0.025, 1), trimMaterial, [0, bandY, -depth * 0.5 - 0.14]);
    addMesh(group, roundedBox(0.16, 0.075, depth + 0.18, 0.025, 1), trimMaterial, [width * 0.5 + 0.14, bandY, 0]);
    addMesh(group, roundedBox(0.16, 0.075, depth + 0.18, 0.025, 1), trimMaterial, [-width * 0.5 - 0.14, bandY, 0]);
  }

  // Slim sills under every other floor add real relief without texture cost.
  const sillStep = floors > 15 ? 2 : 1;
  for (let floor = 2; floor < floors; floor += sillStep) {
    const sillY = 3.0 + floor * 3.05;
    if (sillY > height - 1.0) break;
    addMesh(group, roundedBox(width * 0.92, 0.045, 0.14, 0.018, 1), trimMaterial, [0, sillY, depth * 0.5 + 0.135]);
    addMesh(group, roundedBox(width * 0.92, 0.045, 0.14, 0.018, 1), trimMaterial, [0, sillY, -depth * 0.5 - 0.135]);
    addMesh(group, roundedBox(0.14, 0.045, depth * 0.92, 0.018, 1), trimMaterial, [width * 0.5 + 0.135, sillY, 0]);
    addMesh(group, roundedBox(0.14, 0.045, depth * 0.92, 0.018, 1), trimMaterial, [-width * 0.5 - 0.135, sillY, 0]);
  }

  const finCount = Math.max(2, Math.min(6, Math.floor(width / 8)));
  for (let i = 0; i < finCount; i += 1) {
    const x = -width * 0.42 + (i / Math.max(1, finCount - 1)) * width * 0.84;
    addMesh(group, roundedBox(0.09, height * 0.88, 0.18, 0.02, 1), accentMaterial, [x, height * 0.49, depth * 0.5 + 0.15]);
  }

  const balconyCount = Math.min(4, Math.max(1, Math.floor(height / 10)));
  if (height > 13 && rng() > 0.28) {
    const railMaterial = balconyMaterial();
    for (let i = 0; i < balconyCount; i += 1) {
      const floorY = 4.8 + i * (height - 7) / Math.max(1, balconyCount);
      addMesh(group, roundedBox(width * 0.6, 0.12, 1.05, 0.03, 1), trimMaterial, [0, floorY, depth / 2 + 0.5]);
      addMesh(group, new THREE.BoxGeometry(width * 0.6, 0.48, 0.04), railMaterial, [0, floorY + 0.28, depth / 2 + 1.01], null, false, false);
      for (let x = -0.42; x <= 0.42; x += 0.14) {
        addMesh(group, new THREE.BoxGeometry(0.018, 0.48, 0.035), MAT.chrome(), [width * x, floorY + 0.28, depth / 2 + 1.03], null, false, false);
      }
    }
  }

  // Projecting glass bays catch the sunset and give the facades a layered profile.
  if (height > 14 && rng() > 0.4) {
    const bayMaterial = cachedMaterial('buildingBayGlass', () => new THREE.MeshPhysicalMaterial({
      color: 0x486d78,
      emissive: 0xffb466,
      emissiveIntensity: 0.28,
      transparent: true,
      opacity: 0.74,
      roughness: 0.18,
      metalness: 0.18,
    }));
    const bayCount = rng() > 0.5 ? 2 : 1;
    for (let i = 0; i < bayCount; i += 1) {
      const bayY = 7 + rng() * Math.max(1, height - 13);
      const bayW = Math.min(3.8, width * 0.34);
      addMesh(group, roundedBox(bayW, 2.35, 0.58, 0.08, 2), trimMaterial, [0, bayY, depth / 2 + 0.31]);
      addMesh(group, new THREE.BoxGeometry(bayW - 0.28, 1.9, 0.05), bayMaterial, [0, bayY, depth / 2 + 0.62], null, false, false);
    }
  }

  if (style === 'retail') {
    for (const sideZ of [-1, 1]) {
      addMesh(group, roundedBox(width * 0.66, 0.16, 1.0, 0.03, 1), accentMaterial, [0, 3.25, sideZ * (depth / 2 + 0.42)], [sideZ * -0.12, 0, 0]);
    }
    addMesh(group, roundedBox(Math.min(8, width * 0.46), 0.18, 2.2, 0.04, 2), trimMaterial, [0, 3.35, depth / 2 + 1.05]);
    addMesh(group, new THREE.BoxGeometry(Math.min(4.2, width * 0.27), 2.65, 0.05), MAT.windowGlass(), [0, 1.65, depth / 2 + 0.13], null, false, false);
    addMesh(group, new THREE.BoxGeometry(Math.min(4.7, width * 0.3), 0.1, 0.09), MAT.neonAmber(), [0, 2.95, depth / 2 + 1.08], null, false, false);
    for (const x of [-2.25, 2.25]) {
      addMesh(group, new THREE.CylinderGeometry(0.075, 0.075, 3.2, 8), MAT.chrome(), [x, 1.7, depth / 2 + 1.78]);
    }
  }

  if (style === 'retail' && width > 20 && rng() > 0.35) {
    const umbrellaCount = width > 32 ? 2 : 1;
    for (let i = 0; i < umbrellaCount; i += 1) {
      const ux = (i === 0 ? -1 : 1) * Math.min(width * 0.24, 6);
      const uz = depth * 0.5 + 3.0;
      addMesh(group, new THREE.CylinderGeometry(0.045, 0.055, 2.25, 8), MAT.pole(), [ux, 1.35, uz]);
      addMesh(group, new THREE.ConeGeometry(1.48, 0.38, 10, 1, true), accentMaterial, [ux, 2.48, uz]);
      addMesh(group, new THREE.CylinderGeometry(0.62, 0.62, 0.07, 14), trimMaterial, [ux, 0.72, uz]);
      addMesh(group, new THREE.CylinderGeometry(0.07, 0.09, 0.65, 7), MAT.pole(), [ux, 0.4, uz]);
    }
  }

  const acCount = 1 + Math.floor(rng() * 3);
  for (let i = 0; i < acCount; i += 1) {
    const ax = (rng() - 0.5) * width * 0.56;
    const az = (rng() - 0.5) * depth * 0.5;
    addMesh(group, roundedBox(1.4 + rng() * 1.3, 0.65 + rng() * 0.2, 1.1, 0.12, 2), MAT.darkChrome(), [ax * (stepped ? 0.78 : 1), roofHeight + 0.77, az * (stepped ? 0.78 : 1)]);
    addMesh(group, new THREE.CylinderGeometry(0.36, 0.36, 0.06, 12), MAT.chrome(), [ax * (stepped ? 0.78 : 1), roofHeight + 1.14, az * (stepped ? 0.78 : 1)]);
  }

  if (height > 17 && rng() > 0.5) {
    const tankX = (rng() - 0.5) * width * 0.35;
    const tankZ = (rng() - 0.5) * depth * 0.3;
    addMesh(group, new THREE.CylinderGeometry(1.45, 1.55, 2.5, 14), MAT.darkChrome(), [tankX * (stepped ? 0.72 : 1), roofHeight + 2.1, tankZ * (stepped ? 0.72 : 1)]);
    addMesh(group, new THREE.ConeGeometry(1.62, 0.55, 14), trimMaterial, [tankX * (stepped ? 0.72 : 1), roofHeight + 3.62, tankZ * (stepped ? 0.72 : 1)]);
    for (const dx of [-0.85, 0.85]) {
      for (const dz of [-0.75, 0.75]) {
        addMesh(group, new THREE.CylinderGeometry(0.065, 0.075, 1.0, 7), MAT.pole(), [tankX * (stepped ? 0.72 : 1) + dx, roofHeight + 0.8, tankZ * (stepped ? 0.72 : 1) + dz]);
      }
    }
  }
  if (rng() > 0.57) {
    const bulkX = (rng() - 0.5) * width * 0.35;
    const bulkZ = (rng() - 0.5) * depth * 0.32;
    addMesh(group, roundedBox(3.8, 2.6, 3.0, 0.12, 2), bodyMaterial, [bulkX * (stepped ? 0.72 : 1), roofHeight + 1.55, bulkZ * (stepped ? 0.72 : 1)]);
    addMesh(group, new THREE.BoxGeometry(0.8, 1.55, 0.05), MAT.windowGlass(), [bulkX * (stepped ? 0.72 : 1), roofHeight + 1.35, bulkZ * (stepped ? 0.72 : 1) + 1.53], null, false, false);
  }
  if (rng() > 0.64) {
    const mastX = (rng() - 0.5) * width * 0.5;
    const mastZ = (rng() - 0.5) * depth * 0.45;
    addMesh(group, new THREE.CylinderGeometry(0.045, 0.075, 7.5, 7), MAT.pole(), [mastX * (stepped ? 0.72 : 1), roofHeight + 4.2, mastZ * (stepped ? 0.72 : 1)]);
    for (let i = 0; i < 3; i += 1) {
      addMesh(group, new THREE.BoxGeometry(1.2, 0.05, 0.05), MAT.pole(), [mastX * (stepped ? 0.72 : 1), roofHeight + 2.2 + i * 1.1, mastZ * (stepped ? 0.72 : 1)]);
    }
  }

  if (rng() > 0.42) {
    const railY = roofHeight + 0.72;
    const railInset = 0.45;
    for (const sideZ of [-1, 1]) {
      const rw = stepped ? upperWidth : width;
      const rd = stepped ? upperDepth : depth;
      addMesh(group, new THREE.BoxGeometry(rw - railInset * 2, 0.055, 0.055), MAT.pole(), [0, railY, sideZ * (rd * 0.5 - railInset)]);
    }
    for (const sideX of [-1, 1]) {
      const rw = stepped ? upperWidth : width;
      const rd = stepped ? upperDepth : depth;
      addMesh(group, new THREE.BoxGeometry(0.055, 0.055, rd - railInset * 2), MAT.pole(), [sideX * (rw * 0.5 - railInset), railY, 0]);
    }
    for (let x = -(stepped ? upperWidth : width) * 0.42; x <= (stepped ? upperWidth : width) * 0.42; x += (stepped ? upperWidth : width) * 0.14) {
      addMesh(group, new THREE.BoxGeometry(0.045, 1.0, 0.045), MAT.pole(), [x, roofHeight + 0.3, (stepped ? upperDepth : depth) * 0.5 - railInset]);
    }
  }

  if (rng() > 0.48) {
    addMesh(group, new THREE.CylinderGeometry(0.075, 0.1, 4.8, 8), MAT.pole(), [-(stepped ? upperWidth : width) * 0.22, roofHeight + 2.85, 0]);
    addMesh(group, new THREE.SphereGeometry(0.13, 8, 6), MAT.neonPink(), [-(stepped ? upperWidth : width) * 0.22, roofHeight + 5.3, 0], null, false, false);
  }

  if (height > 23 && rng() > 0.42) {
    const crownMat = rng() > 0.5 ? MAT.neonPink() : MAT.neonCyan();
    const cw = stepped ? upperWidth : width;
    const cd = stepped ? upperDepth : depth;
    addMesh(group, roundedBox(cw * 0.72, 0.65, cd * 0.72, 0.08, 2), trimMaterial, [0, roofHeight + 1.05, 0]);
    addMesh(group, roundedBox(cw * 0.52, 0.52, cd * 0.52, 0.07, 2), trimMaterial, [0, roofHeight + 1.64, 0]);
    addMesh(group, roundedBox(cw * 0.3, 0.38, cd * 0.3, 0.06, 2), trimMaterial, [0, roofHeight + 2.09, 0]);
    addMesh(group, new THREE.BoxGeometry(cw * 0.71, 0.12, 0.14), crownMat, [0, roofHeight + 1.12, cd * 0.37], null, false, false);
    addMesh(group, new THREE.BoxGeometry(cw * 0.71, 0.12, 0.14), crownMat, [0, roofHeight + 1.12, -cd * 0.37], null, false, false);
  }

  if (signWord && height > 15) {
    const signMat = createSignMaterial(signWord, rng() > 0.45 ? '#b76e5b' : '#6f9b91');
    const sign = addMesh(group, new THREE.PlaneGeometry(Math.min(width * 0.72, 11), 2.6), signMat, [0, height - 1.5, depth / 2 + 0.19], null, false, false);
    sign.renderOrder = 4;
  }

  mergeStaticGroup(group);
  colliders.push({
    minX: cx - width / 2,
    maxX: cx + width / 2,
    minZ: cz - depth / 2,
    maxZ: cz + depth / 2,
    height: roofHeight,
  });
  return { group, width, depth, height: roofHeight };
}

function createParkingLot(parent, cx, cz, parkingSpots, random, index) {
  const group = new THREE.Group();
  group.position.set(cx, 0, cz);
  parent.add(group);
  addMesh(group, roundedBox(66, 0.18, 66, 0.18, 2), MAT.asphalt(), [0, 0.08, 0], null, false, true);
  addMesh(group, roundedBox(70, 0.1, 70, 0.2, 1), MAT.curb(), [0, 0.03, 0], null, false, true);
  const lineMat = MAT.roadPaint();
  for (const z of [-22, 22]) {
    for (let x = -22; x <= 22; x += 5.6) {
      addMesh(group, new THREE.BoxGeometry(0.09, 0.018, 5.2), lineMat, [x, 0.19, z], null, false, true);
    }
    addMesh(group, new THREE.BoxGeometry(50, 0.018, 0.09), lineMat, [0, 0.19, z - 2.55], null, false, true);
    addMesh(group, new THREE.BoxGeometry(50, 0.018, 0.09), lineMat, [0, 0.19, z + 2.55], null, false, true);
  }
  addMesh(group, roundedBox(1.7, 3.4, 0.12, 0.04, 2), MAT.darkChrome(), [0, 2.0, -32.2]);
  const signMat = createSignMaterial(index % 2 ? 'PARKING' : 'PARK', '#ffd46a');
  addMesh(group, new THREE.PlaneGeometry(4.8, 1.2), signMat, [0, 3.15, -32.12], null, false, false);
  for (const x of [-27, 27]) {
    for (const z of [-27, 27]) {
      addMesh(group, new THREE.CylinderGeometry(0.065, 0.09, 4.8, 8), MAT.pole(), [x, 2.4, z]);
      addMesh(group, new THREE.SphereGeometry(0.18, 10, 7), MAT.neonAmber(), [x, 4.82, z], null, false, false);
      registerPropCollider(cx + x, cz + z, 0.14, 5.0);
    }
  }
  for (const z of [-22, 22]) {
    for (let x = -20; x <= 22; x += 5.6) {
      if (random() < 0.18) continue;
      parkingSpots.push({ x: cx + x, z: cz + z, yaw: z > 0 ? Math.PI : 0 });
    }
  }
  mergeStaticGroup(group);
}

function createAvenueMedian(parent, x, z, axis, length, palmSeed) {
  const group = new THREE.Group();
  group.position.set(x, 0, z);
  const grass = cachedMaterial('medianGrass', () => new THREE.MeshStandardMaterial({ color: 0x4d7651, roughness: 0.98 }));
  const curb = MAT.curb();
  if (axis === 'z') {
    addMesh(group, roundedBox(1.75, 0.18, length, 0.12, 2), curb, [0, 0.09, 0]);
    addMesh(group, roundedBox(1.25, 0.08, length - 1.0, 0.08, 1), grass, [0, 0.21, 0]);
  } else {
    addMesh(group, roundedBox(length, 0.18, 1.75, 0.12, 2), curb, [0, 0.09, 0]);
    addMesh(group, roundedBox(length - 1.0, 0.08, 1.25, 0.08, 1), grass, [0, 0.21, 0]);
  }
  if (axis === 'z') {
    createPalm(group, 0, -length * 0.24, palmSeed, 0.72);
    createPalm(group, 0, length * 0.24, palmSeed + 31, 0.68);
  } else {
    createPalm(group, -length * 0.24, 0, palmSeed, 0.72);
    createPalm(group, length * 0.24, 0, palmSeed + 31, 0.68);
  }
  mergeStaticGroup(group);
}

function createRoundHotel(parent, cx, cz, colliders) {
  const group = new THREE.Group();
  group.position.set(cx, 0, cz);
  parent.add(group);
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0xd7c4b0, roughness: 0.74 });
  const trim = new THREE.MeshStandardMaterial({ color: 0xf1e6d4, roughness: 0.68 });
  const base = addMesh(group, new THREE.CylinderGeometry(26, 28, 34, 32), bodyMat, [0, 17.2, 0]);
  base.castShadow = true;
  base.receiveShadow = true;

  const winMat = new THREE.MeshStandardMaterial({
    color: 0x315264,
    emissive: 0xffb86b,
    emissiveIntensity: 0.8,
    roughness: 0.18,
    metalness: 0.28,
  });
  for (let ring = 0; ring < 9; ring += 1) {
    const y = 3.5 + ring * 3.2;
    for (let i = 0; i < 28; i += 1) {
      const a = (i / 28) * Math.PI * 2;
      const x = Math.cos(a) * 26.8;
      const z = Math.sin(a) * 26.8;
      addMesh(group, new THREE.BoxGeometry(1.2, 1.55, 0.08), winMat, [x, y, z], [0, -a + Math.PI / 2, 0], false, false);
    }
    addMesh(group, new THREE.TorusGeometry(27.1, 0.16, 4, 48), trim, [0, y + 2.0, 0], [Math.PI / 2, 0, 0]);
  }

  addMesh(group, new THREE.CylinderGeometry(24, 25, 8, 32), trim, [0, 37.5, 0]);
  addMesh(group, new THREE.CylinderGeometry(18, 23, 5, 32), bodyMat, [0, 43, 0]);
  addMesh(group, new THREE.CylinderGeometry(1.1, 2.1, 18, 12), trim, [0, 53, 0]);
  addMesh(group, new THREE.TorusGeometry(21, 0.34, 6, 48), MAT.neonPink(), [0, 41.0, 0], [Math.PI / 2, 0, 0], false, false);
  const signMat = createSignMaterial('SUNBURN COAST', '#b76e5b');
  addMesh(group, new THREE.PlaneGeometry(18, 4.5), signMat, [0, 36, 27.5], null, false, false);

  for (const d of [-1, 1]) {
    addMesh(group, roundedBox(12, 8, 8, 0.2, 2), bodyMat, [d * 17, 4.2, 16]);
  }

  mergeStaticGroup(group);
  colliders.push({ minX: cx - 28, maxX: cx + 28, minZ: cz - 28, maxZ: cz + 28, height: 64 });
}

function createPlaza(parent, cx, cz, colliders) {
  const group = new THREE.Group();
  group.position.set(cx, 0, cz);
  parent.add(group);
  addMesh(group, roundedBox(70, 0.23, 70, 0.3, 2), MAT.sidewalk(), [0, 0.1, 0]);
  const stone = cachedMaterial('plazaStone', () => new THREE.MeshStandardMaterial({ color: 0xc6b59d, roughness: 0.9 }));
  addMesh(group, new THREE.CircleGeometry(28, 40), stone, [0, 0.235, 0], [-Math.PI / 2, 0, 0]);
  addMesh(group, new THREE.TorusGeometry(28.2, 0.18, 4, 60), MAT.curb(), [0, 0.26, 0], [Math.PI / 2, 0, 0]);
  const water = cachedMaterial('plazaWater', () => new THREE.MeshPhysicalMaterial({ color: 0x46aeb8, roughness: 0.18, metalness: 0.18, clearcoat: 0.8 }));
  addMesh(group, new THREE.CylinderGeometry(5.2, 5.6, 0.8, 28), MAT.curb(), [0, 0.55, 0]);
  addMesh(group, new THREE.CylinderGeometry(4.55, 4.55, 0.1, 28), water, [0, 0.98, 0]);
  addMesh(group, new THREE.CylinderGeometry(0.72, 1.1, 3.4, 14), MAT.curb(), [0, 2.25, 0]);
  addMesh(group, new THREE.SphereGeometry(0.72, 16, 12), cachedMaterial('plazaBronze', () => new THREE.MeshStandardMaterial({ color: 0x705438, roughness: 0.38, metalness: 0.7 })), [0, 4.15, 0]);
  for (let i = 0; i < 8; i += 1) {
    const a = (i / 8) * Math.PI * 2;
    createPalm(group, Math.cos(a) * 22, Math.sin(a) * 22, 9100 + i, 0.78 + (i % 3) * 0.08);
  }
  const stripeMats = [
    cachedMaterial('plazaStripePink', () => new THREE.MeshStandardMaterial({ color: 0xc95779, roughness: 0.74, side: THREE.DoubleSide })),
    cachedMaterial('plazaStripeCyan', () => new THREE.MeshStandardMaterial({ color: 0x4b9fa5, roughness: 0.74, side: THREE.DoubleSide })),
  ];
  for (let i = 0; i < 4; i += 1) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const x = Math.cos(a) * 17;
    const z = Math.sin(a) * 17;
    const kiosk = new THREE.Group();
    kiosk.position.set(x, 0.24, z);
    kiosk.rotation.y = -a + Math.PI / 2;
    group.add(kiosk);
    addMesh(kiosk, roundedBox(4.2, 2.35, 3.0, 0.15, 2), MAT.white(), [0, 1.18, 0]);
    addMesh(kiosk, new THREE.BoxGeometry(3.2, 1.15, 0.08), MAT.windowGlass(), [0, 1.35, 1.53], null, false, false);
    addMesh(kiosk, new THREE.ConeGeometry(2.8, 0.38, 4, 1, true), stripeMats[i % 2], [0, 2.55, 0], [0, Math.PI / 4, 0]);
    addMesh(kiosk, new THREE.BoxGeometry(4.35, 0.18, 0.5), stripeMats[(i + 1) % 2], [0, 2.1, 1.65]);
    colliders.push({ minX: cx + x - 2.3, maxX: cx + x + 2.3, minZ: cz + z - 1.8, maxZ: cz + z + 1.8, height: 3.4 });
  }
  colliders.push({ minX: cx - 6, maxX: cx + 6, minZ: cz - 6, maxZ: cz + 6, height: 5.2 });
  for (let i = 0; i < 10; i += 1) {
    const a = (i / 10) * Math.PI * 2;
    addMesh(group, roundedBox(3.2, 0.18, 0.72, 0.06, 2), cachedMaterial('plazaBench', () => new THREE.MeshStandardMaterial({ color: 0x8e6745, roughness: 0.88 })), [Math.cos(a) * 11.2, 0.48, Math.sin(a) * 11.2], [0, -a + Math.PI / 2, 0]);
  }
  mergeStaticGroup(group);
}

function createPark(parent, cx, cz, colliders) {
  const group = new THREE.Group();
  group.position.set(cx, 0, cz);
  parent.add(group);
  addMesh(group, roundedBox(65, 0.23, 65, 0.2, 2), cachedMaterial('parkGrass', () => new THREE.MeshStandardMaterial({ color: 0x6f9d69, roughness: 1 })), [0, 0.1, 0]);
  addMesh(group, new THREE.CircleGeometry(10, 32), cachedMaterial('parkPath', () => new THREE.MeshStandardMaterial({ color: 0xa6ab8e, roughness: 1 })), [0, 0.23, 0], [-Math.PI / 2, 0, 0], false, true);
  addMesh(group, new THREE.TorusGeometry(10.2, 0.22, 4, 48), MAT.curb(), [0, 0.27, 0], [Math.PI / 2, 0, 0]);
  addMesh(group, new THREE.CylinderGeometry(2.2, 2.7, 0.9, 20), MAT.curb(), [0, 0.55, 0]);
  addMesh(group, new THREE.CylinderGeometry(0.5, 0.7, 3, 12), MAT.curb(), [0, 1.2, 0]);
  addMesh(group, new THREE.SphereGeometry(0.65, 10, 8), MAT.neonCyan(), [0, 2.8, 0], null, false, false);
  colliders.push({ minX: cx - 3.2, maxX: cx + 3.2, minZ: cz - 3.2, maxZ: cz + 3.2, height: 3.4 });
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2;
    addMesh(group, new THREE.BoxGeometry(6.5, 0.12, 0.7), cachedMaterial('parkBench', () => new THREE.MeshStandardMaterial({ color: 0xb2936d, roughness: 0.9 })), [Math.cos(a) * 6, 0.48, Math.sin(a) * 6], [0, -a + Math.PI / 2, 0.18]);
  }
  mergeStaticGroup(group);
  return group;
}

function createPalm(parent, x, z, seed = 1, scale = 1) {
  const rng = mulberry32(seed);
  const group = new THREE.Group();
  group.position.set(x, 0.23, z);
  group.rotation.y = rng() * Math.PI * 2;
  group.scale.setScalar(scale);
  parent.add(group);
  registerObjectCollider(group, 0.28 * scale, 6 * scale);

  let baseY = 0;
  let leanX = 0;
  let leanZ = 0;
  const segmentHeights = [1.25, 1.22, 1.15, 1.0, 0.8];
  for (let i = 0; i < segmentHeights.length; i += 1) {
    const h = segmentHeights[i];
    leanX += (rng() - 0.5) * 0.15;
    leanZ += (rng() - 0.5) * 0.15;
    const trunk = addMesh(
      group,
      new THREE.CylinderGeometry(0.16 + i * 0.015, 0.25 - i * 0.018, h, 7, 1),
      MAT.trunk(),
      [leanX, baseY + h / 2, leanZ],
      [leanZ * 0.35, 0, -leanX * 0.35],
    );
    trunk.castShadow = true;
    baseY += h * 0.94;
  }

  const topX = leanX;
  const topZ = leanZ;
  const leafGeo = createLeafGeometry();
  const count = 8 + Math.floor(rng() * 3);
  for (let i = 0; i < count; i += 1) {
    const a = (i / count) * Math.PI * 2 + rng() * 0.22;
    const leaf = new THREE.Mesh(leafGeo, i % 3 === 0 ? MAT.palmLight() : MAT.palm());
    leaf.position.set(topX, baseY + 0.08, topZ);
    leaf.rotation.y = a;
    leaf.rotation.x = -0.18 + rng() * 0.16;
    leaf.scale.set(0.8 + rng() * 0.3, 0.82 + rng() * 0.3, 0.8 + rng() * 0.22);
    leaf.castShadow = true;
    group.add(leaf);
  }
  for (let i = 0; i < 4; i += 1) {
    const coconut = new THREE.Mesh(new THREE.SphereGeometry(0.17, 8, 6), cachedMaterial('palmCoconut', () => new THREE.MeshStandardMaterial({ color: 0x594026, roughness: 0.9 })));
    const a = i * Math.PI * 0.5;
    coconut.position.set(topX + Math.cos(a) * 0.27, baseY - 0.12, topZ + Math.sin(a) * 0.27);
    coconut.castShadow = true;
    group.add(coconut);
  }
  mergeStaticGroup(group);
  return group;
}

function createLeafGeometry() {
  const length = 4.2;
  const segments = 5;
  const vertices = [];
  const indices = [];
  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    const z = -t * length;
    const y = -t * t * 0.68 + Math.sin(t * Math.PI) * 0.22;
    const width = Math.sin(t * Math.PI) * 0.48;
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

function createStreetLight(parent, x, z, rotation = 0) {
  const group = new THREE.Group();
  group.position.set(x, 0.2, z);
  group.rotation.y = rotation;
  parent.add(group);
  registerObjectCollider(group, 0.16, 5.5);
  addMesh(group, new THREE.CylinderGeometry(0.07, 0.11, 5.3, 8), MAT.pole(), [0, 2.65, 0]);
  addMesh(group, new THREE.CylinderGeometry(0.055, 0.06, 1.15, 8), MAT.pole(), [0, 5.18, 0.48], [Math.PI / 2, 0, 0]);
  addMesh(group, new THREE.SphereGeometry(0.22, 12, 8), MAT.neonAmber(), [0, 5.08, 1.02], null, false, false);
  addMesh(group, new THREE.ConeGeometry(0.38, 0.28, 10, 1, true), MAT.darkChrome(), [0, 5.28, 1.02], [Math.PI, 0, 0], false, false);
  mergeStaticGroup(group);
}

function createHydrant(parent, x, z) {
  const red = cachedMaterial('hydrantRed', () => new THREE.MeshStandardMaterial({ color: 0xb8302f, roughness: 0.58, metalness: 0.22 }));
  const group = new THREE.Group();
  group.position.set(x, 0.24, z);
  parent.add(group);
  registerObjectCollider(group, 0.28, 0.8);
  addMesh(group, new THREE.CylinderGeometry(0.19, 0.23, 0.6, 10), red, [0, 0, 0]);
  addMesh(group, new THREE.SphereGeometry(0.22, 10, 7), red, [0, 0.31, 0]);
  addMesh(group, new THREE.CylinderGeometry(0.065, 0.065, 0.52, 8), red, [0, 0.03, 0], [0, 0, Math.PI / 2]);
  addMesh(group, new THREE.CylinderGeometry(0.1, 0.12, 0.1, 9), MAT.darkChrome(), [0, 0.36, 0]);
  mergeStaticGroup(group);
}

function createTrashBin(parent, x, z, rotation = 0) {
  const green = cachedMaterial('trashGreen', () => new THREE.MeshStandardMaterial({ color: 0x28493f, roughness: 0.7, metalness: 0.38 }));
  const group = new THREE.Group();
  group.position.set(x, 0.23, z);
  group.rotation.y = rotation;
  parent.add(group);
  registerObjectCollider(group, 0.36, 1.2);
  addMesh(group, roundedBox(0.58, 1.05, 0.52, 0.08, 2), green, [0, 0.55, 0]);
  addMesh(group, roundedBox(0.64, 0.1, 0.58, 0.04, 2), MAT.darkChrome(), [0, 1.08, 0]);
  addMesh(group, new THREE.BoxGeometry(0.34, 0.12, 0.02), MAT.black(), [0, 0.82, 0.275]);
  mergeStaticGroup(group);
}

function createBollards(parent, cx, cz, rotation = 0) {
  const dark = cachedMaterial('bollardDark', () => new THREE.MeshStandardMaterial({ color: 0x22252a, roughness: 0.5, metalness: 0.65 }));
  const group = new THREE.Group();
  group.position.set(cx, 0.24, cz);
  group.rotation.y = rotation;
  parent.add(group);
  group.updateWorldMatrix(true, false);
  for (let i = -2; i <= 2; i += 1) {
    const point = group.localToWorld(new THREE.Vector3(i * 1.25, 0, 0));
    registerPropCollider(point.x, point.z, 0.12, 0.75);
    addMesh(group, new THREE.CylinderGeometry(0.075, 0.095, 0.72, 9), dark, [i * 1.25, 0.36, 0]);
    addMesh(group, new THREE.CylinderGeometry(0.083, 0.083, 0.1, 9), MAT.neonAmber(), [i * 1.25, 0.62, 0], null, false, false);
  }
  mergeStaticGroup(group);
}

function createTrafficLight(parent, x, z, rotation = 0) {
  const group = new THREE.Group();
  group.position.set(x, 0.2, z);
  group.rotation.y = rotation;
  parent.add(group);
  registerObjectCollider(group, 0.17, 5.2);
  addMesh(group, new THREE.CylinderGeometry(0.08, 0.12, 4.8, 8), MAT.pole(), [0, 2.4, 0]);
  addMesh(group, new THREE.CylinderGeometry(0.06, 0.06, 3.2, 8), MAT.pole(), [0, 4.6, 1.5], [Math.PI / 2, 0, 0]);
  addMesh(group, roundedBox(0.46, 1.22, 0.38, 0.08, 2), MAT.black(), [0, 4.45, 3.04]);
  const red = addMesh(group, new THREE.SphereGeometry(0.11, 10, 8), MAT.policeRed(), [0, 4.78, 3.25], null, false, false);
  const amber = addMesh(group, new THREE.SphereGeometry(0.11, 10, 8), MAT.neonAmber(), [0, 4.45, 3.25], null, false, false);
  const green = addMesh(group, new THREE.SphereGeometry(0.11, 10, 8), MAT.neonCyan(), [0, 4.12, 3.25], null, false, false);
  red.material.emissiveIntensity = 0.18;
  amber.material = MAT.black();
  green.material.emissiveIntensity = 2.6;
  mergeStaticGroup(group);
}

function addRoadMarkings(parent) {
  const dashZ = [];
  for (const x of CITY.roadCenters) {
    for (let z = -316; z <= 316; z += 10) dashZ.push({ x, z, rot: 0 });
  }
  const dashX = [];
  for (const z of CITY.roadCenters) {
    for (let x = -316; x <= 316; x += 10) dashX.push({ x, z, rot: Math.PI / 2 });
  }
  const dashGeo = new THREE.BoxGeometry(0.13, 0.016, 3.2);
  dashGeo.clearGroups();
  const all = [...dashZ, ...dashX];
  const inst = new THREE.InstancedMesh(dashGeo, MAT.roadPaint(), all.length);
  const dummy = new THREE.Object3D();
  all.forEach((d, i) => {
    dummy.position.set(d.x, 0.065, d.z);
    dummy.rotation.set(0, d.rot, 0);
    dummy.updateMatrix();
    inst.setMatrixAt(i, dummy.matrix);
  });
  inst.receiveShadow = true;
  parent.add(inst);

  const crosswalks = [];
  for (const x of CITY.roadCenters) {
    for (const z of CITY.roadCenters) {
      for (const side of [-1, 1]) {
        for (let s = -3; s <= 3; s += 1) {
          crosswalks.push({ x: x + s * 1.28, z: z + side * 7.4, rot: 0 });
          crosswalks.push({ x: x + side * 7.4, z: z + s * 1.28, rot: Math.PI / 2 });
        }
      }
    }
  }
  const crossGeo = new THREE.BoxGeometry(0.74, 0.017, 2.15);
  crossGeo.clearGroups();
  const crossInst = new THREE.InstancedMesh(crossGeo, MAT.roadPaint(), crosswalks.length);
  crosswalks.forEach((c, i) => {
    dummy.position.set(c.x, 0.067, c.z);
    dummy.rotation.set(0, c.rot, 0);
    dummy.updateMatrix();
    crossInst.setMatrixAt(i, dummy.matrix);
  });
  crossInst.receiveShadow = true;
  parent.add(crossInst);

  const arrowShape = new THREE.Shape();
  arrowShape.moveTo(-0.2, 0.35);
  arrowShape.lineTo(0.2, 0.35);
  arrowShape.lineTo(0.2, 1.18);
  arrowShape.lineTo(-0.2, 1.18);
  arrowShape.closePath();
  arrowShape.moveTo(-0.58, 1.08);
  arrowShape.lineTo(0.58, 1.08);
  arrowShape.lineTo(0, 1.82);
  arrowShape.closePath();
  const arrowGeo = new THREE.ShapeGeometry(arrowShape);
  arrowGeo.rotateX(-Math.PI / 2);
  arrowGeo.clearGroups();
  const arrowData = [];
  for (const x of [-230, -138, -46, 46, 138, 230]) {
    for (let z = -300; z <= 300; z += 42) {
      arrowData.push({ x: x - 4.2, z, rot: 0 });
      arrowData.push({ x: x + 4.2, z, rot: Math.PI });
    }
  }
  for (const z of [-230, -138, -46, 46, 138, 230]) {
    for (let x = -300; x <= 300; x += 42) {
      arrowData.push({ x, z: z - 4.2, rot: Math.PI / 2 });
      arrowData.push({ x, z: z + 4.2, rot: -Math.PI / 2 });
    }
  }
  const arrowInst = new THREE.InstancedMesh(arrowGeo, MAT.roadPaint(), arrowData.length);
  arrowData.forEach((arrow, i) => {
    dummy.position.set(arrow.x, 0.069, arrow.z);
    dummy.rotation.set(0, arrow.rot, 0);
    dummy.scale.set(0.92, 1, 0.92);
    dummy.updateMatrix();
    arrowInst.setMatrixAt(i, dummy.matrix);
  });
  arrowInst.receiveShadow = true;
  parent.add(arrowInst);

  const stopMarks = [];
  for (const x of CITY.roadCenters) {
    for (const z of CITY.roadCenters) {
      stopMarks.push({ x: x + 5.0, z: z - 8.9, rot: Math.PI / 2 });
      stopMarks.push({ x: x - 5.0, z: z + 8.9, rot: Math.PI / 2 });
      stopMarks.push({ x: x + 8.9, z: z + 5.0, rot: 0 });
      stopMarks.push({ x: x - 8.9, z: z - 5.0, rot: 0 });
    }
  }
  const stopGeo = new THREE.BoxGeometry(4.1, 0.018, 0.28);
  stopGeo.clearGroups();
  const stopInst = new THREE.InstancedMesh(stopGeo, MAT.roadPaint(), stopMarks.length);
  stopMarks.forEach((mark, i) => {
    dummy.position.set(mark.x, 0.068, mark.z);
    dummy.rotation.set(0, mark.rot, 0);
    dummy.updateMatrix();
    stopInst.setMatrixAt(i, dummy.matrix);
  });
  stopInst.receiveShadow = true;
  parent.add(stopInst);
}

function createBeachfront(parent) {
  const wood = cachedMaterial('boardwalkWood', () => new THREE.MeshStandardMaterial({ color: 0x9b7049, roughness: 0.88 }));
  const darkWood = cachedMaterial('boardwalkDarkWood', () => new THREE.MeshStandardMaterial({ color: 0x63462f, roughness: 0.92 }));
  const umbrellaMats = [
    cachedMaterial('umbrellaPink', () => new THREE.MeshStandardMaterial({ color: 0xe6638f, roughness: 0.7, side: THREE.DoubleSide })),
    cachedMaterial('umbrellaCyan', () => new THREE.MeshStandardMaterial({ color: 0x64c9c8, roughness: 0.7, side: THREE.DoubleSide })),
    cachedMaterial('umbrellaCream', () => new THREE.MeshStandardMaterial({ color: 0xf2d59a, roughness: 0.76, side: THREE.DoubleSide })),
  ];
  const towelMats = [
    cachedMaterial('towelCoral', () => new THREE.MeshStandardMaterial({ color: 0xdb6656, roughness: 0.86 })),
    cachedMaterial('towelBlue', () => new THREE.MeshStandardMaterial({ color: 0x5ca4b8, roughness: 0.86 })),
  ];

  for (let z = -680; z <= 680; z += 8) {
    addMesh(parent, roundedBox(12.2, 0.16, 7.5, 0.03, 1), wood, [333.5, 0.15, z], null, false, true);
    addMesh(parent, new THREE.BoxGeometry(11.4, 0.015, 0.13), darkWood, [333.5, 0.245, z + 3.72], null, false, true);
  }
  for (const x of [327.35, 339.45]) {
    addMesh(parent, new THREE.BoxGeometry(0.1, 0.1, 1360), MAT.chrome(), [x, 1.12, 0]);
    addMesh(parent, new THREE.BoxGeometry(0.08, 0.08, 1360), MAT.chrome(), [x, 0.63, 0]);
    for (let z = -660; z <= 660; z += 16) {
      addMesh(parent, new THREE.CylinderGeometry(0.045, 0.055, 1.18, 7), MAT.pole(), [x, 0.65, z]);
    }
  }
  for (let z = -660; z <= 660; z += 22) {
    addMesh(parent, new THREE.CylinderGeometry(0.075, 0.1, 4.2, 8), MAT.pole(), [327.2, 2.35, z]);
    addMesh(parent, new THREE.SphereGeometry(0.2, 10, 7), MAT.neonAmber(), [327.2, 4.45, z], null, false, false);
    registerPropCollider(327.2, z, 0.16, 4.5);
  }

  for (let z = -600; z <= 600; z += 30) {
    const x = 360 + ((Math.abs(z) * 0.37) % 18);
    const group = new THREE.Group();
    group.position.set(x, -0.04, z);
    group.rotation.y = (z * 0.071) % (Math.PI * 2);
    parent.add(group);
    addMesh(group, new THREE.CylinderGeometry(0.045, 0.06, 2.25, 8), MAT.pole(), [0, 1.12, 0]);
    addMesh(group, new THREE.ConeGeometry(1.62, 0.34, 12, 1, true), umbrellaMats[Math.abs(Math.round(z / 30)) % umbrellaMats.length], [0, 2.25, 0]);
    addMesh(group, roundedBox(0.72, 0.07, 1.92, 0.08, 2), towelMats[Math.abs(Math.round(z / 30)) % towelMats.length], [-1.25, 0.08, 0.55], [0, -0.12, 0], false, true);
    addMesh(group, roundedBox(0.72, 0.07, 1.92, 0.08, 2), towelMats[(Math.abs(Math.round(z / 30)) + 1) % towelMats.length], [1.25, 0.08, -0.2], [0, 0.18, 0], false, true);
    mergeStaticGroup(group);
  }

  for (const z of [-480, -210, 80, 350]) {
    const group = new THREE.Group();
    group.position.set(378, -0.02, z);
    parent.add(group);
    const hutMat = cachedMaterial('lifeguardHut', () => new THREE.MeshStandardMaterial({ color: 0x87c9c5, roughness: 0.72 }));
    const deckMat = cachedMaterial('lifeguardDeck', () => new THREE.MeshStandardMaterial({ color: 0xd8c49e, roughness: 0.86 }));
    for (const x of [-1.6, 1.6]) {
      for (const zz of [-1.4, 1.4]) {
        addMesh(group, new THREE.CylinderGeometry(0.1, 0.13, 2.4, 8), MAT.pole(), [x, 1.2, zz]);
      }
    }
    addMesh(group, roundedBox(4.0, 0.2, 3.5, 0.08, 2), deckMat, [0, 2.35, 0]);
    addMesh(group, roundedBox(3.3, 2.25, 2.8, 0.12, 2), hutMat, [0, 3.55, 0]);
    addMesh(group, new THREE.BoxGeometry(2.1, 0.75, 0.05), MAT.windowGlass(), [0, 3.65, 1.43], null, false, false);
    addMesh(group, new THREE.BoxGeometry(3.9, 0.18, 3.4), cachedMaterial('lifeguardRoof', () => new THREE.MeshStandardMaterial({ color: 0xdb5b55, roughness: 0.72 })), [0, 4.8, 0]);
    createPalm(group, -5.2, 0.6, 9700 + Math.round(z), 0.58);
    registerPropCollider(378, z, 2.0, 5.0);
    mergeStaticGroup(group);
  }

  const foam = new THREE.Mesh(
    new THREE.PlaneGeometry(3.8, 1380),
    new THREE.MeshBasicMaterial({ color: 0xe9fff7, transparent: true, opacity: 0.28, depthWrite: false }),
  );
  foam.rotation.x = -Math.PI / 2;
  foam.position.set(397.0, -0.36, 0);
  parent.add(foam);
}

function createMarina(parent) {
  const dockMat = cachedMaterial('marinaDock', () => new THREE.MeshStandardMaterial({ color: 0x8f6847, roughness: 0.9 }));
  const dockDark = cachedMaterial('marinaDockDark', () => new THREE.MeshStandardMaterial({ color: 0x58402f, roughness: 0.92 }));
  const boatWhite = cachedMaterial('boatWhite', () => new THREE.MeshPhysicalMaterial({ color: 0xf2eee5, roughness: 0.28, metalness: 0.18, clearcoat: 0.8 }));
  const boatBlue = cachedMaterial('boatBlue', () => new THREE.MeshPhysicalMaterial({ color: 0x2f758d, roughness: 0.35, metalness: 0.2 }));
  const marina = new THREE.Group();
  marina.position.set(418, -0.22, 220);
  parent.add(marina);
  addMesh(marina, roundedBox(88, 0.28, 4.2, 0.1, 2), dockMat, [24, 0.12, 0]);
  for (let i = 0; i < 5; i += 1) {
    const dz = -35 + i * 17.5;
    addMesh(marina, roundedBox(26, 0.25, 2.2, 0.08, 2), dockMat, [4, 0.12, dz]);
    addMesh(marina, new THREE.BoxGeometry(26, 0.025, 0.09), dockDark, [4, 0.28, dz - 0.86]);
    for (const x of [-7, 4, 15]) {
      addMesh(marina, new THREE.CylinderGeometry(0.08, 0.11, 2.2, 8), MAT.pole(), [x, 1.05, dz + 1.3]);
    }
    const boat = new THREE.Group();
    boat.position.set(30, 0.2, dz);
    marina.add(boat);
    const hull = addMesh(boat, new THREE.CapsuleGeometry(1.15, 4.7, 6, 14), i % 2 ? boatBlue : boatWhite, [0, 0.58, 0], [Math.PI / 2, 0, 0]);
    hull.scale.set(1.0, 1.35, 0.48);
    addMesh(boat, roundedBox(1.75, 0.8, 2.25, 0.16, 2), boatWhite, [0, 1.45, -0.2]);
    addMesh(boat, new THREE.BoxGeometry(1.48, 0.46, 0.04), MAT.windowGlass(), [0, 1.52, 0.95], [-0.18, 0, 0], false, false);
    addMesh(boat, new THREE.BoxGeometry(0.06, 1.4, 0.06), MAT.pole(), [0, 2.2, -0.25]);
    mergeStaticGroup(boat);
  }
  mergeStaticGroup(marina);
}

export function createCity(scene, renderer) {
  const root = new THREE.Group();
  root.name = 'ViceHorizonCity';
  scene.add(root);
  const colliders = [];
  const mapBlocks = [];
  const blocks = [];
  const palms = [];
  const parkingSpots = [];
  const vehicleColliders = [];
  const propColliders = [];
  SCENE_PROP_COLLIDERS = propColliders;
  const rand = mulberry32(0x6a6f7a);

  const sky = makeSky(scene);
  const ocean = makeOcean(scene);
  makeGround(root);
  addRoadMarkings(root);

  for (let row = 0; row < CITY.gridCount; row += 1) {
    for (let col = 0; col < CITY.gridCount; col += 1) {
      const cx = CITY.blockCenters[col];
      const cz = CITY.blockCenters[row];
      const isPark = (col === 2 && row === 4) || (col === 4 && row === 2) || (col === 1 && row === 1);
      const isParking = (col === 5 && row === 1) || (col === 1 && row === 5) || (col === 5 && row === 5);
      const isPlaza = col === 3 && row === 3;
      const isHotel = col === 6 && row === 3;
      if (isPlaza) {
        createPlaza(root, cx, cz, colliders);
        blocks.push({ minX: cx - 36, maxX: cx + 36, minZ: cz - 36, maxZ: cz + 36, y: 0.23, park: false, plaza: true });
        mapBlocks.push({ minX: cx - 34, maxX: cx + 34, minZ: cz - 34, maxZ: cz + 34, plaza: true });
        continue;
      }

      if (isParking) {
        createParkingLot(root, cx, cz, parkingSpots, rand, row * 7 + col);
        blocks.push({ minX: cx - 36, maxX: cx + 36, minZ: cz - 36, maxZ: cz + 36, y: 0.19, park: false, parking: true });
        mapBlocks.push({ minX: cx - 34, maxX: cx + 34, minZ: cz - 34, maxZ: cz + 34, parking: true });
        continue;
      }

      if (isPark) {
        createPark(root, cx, cz, colliders);
        blocks.push({ minX: cx - 36, maxX: cx + 36, minZ: cz - 36, maxZ: cz + 36, y: 0.23, park: true });
        mapBlocks.push({ minX: cx - 34, maxX: cx + 34, minZ: cz - 34, maxZ: cz + 34, park: true });
        for (let i = 0; i < 6; i += 1) {
          const a = (i / 6) * Math.PI * 2 + rand() * 0.4;
          palms.push(createPalm(root, cx + Math.cos(a) * (18 + rand() * 14), cz + Math.sin(a) * (18 + rand() * 14), 900 + i + row * 11 + col * 19, 0.85 + rand() * 0.32));
        }
        continue;
      }

      addMesh(root, roundedBox(71, 0.25, 71, 0.3, 2), MAT.sidewalk(), [cx, 0.105, cz], null, false, true);
      addMesh(root, roundedBox(72.1, 0.11, 72.1, 0.25, 1), MAT.curb(), [cx, 0.04, cz], null, false, true);
      blocks.push({ minX: cx - 36, maxX: cx + 36, minZ: cz - 36, maxZ: cz + 36, y: 0.23, park: false });

      if (isHotel) {
        createRoundHotel(root, cx, cz, colliders);
        mapBlocks.push({ minX: cx - 29, maxX: cx + 29, minZ: cz - 29, maxZ: cz + 29, landmark: true });
        for (let i = 0; i < 5; i += 1) {
          palms.push(createPalm(root, cx - 27 + i * 13.5, cz + 30, 1200 + i, 0.9 + rand() * 0.2));
        }
        continue;
      }

      const downtown = Math.exp(-((cx * cx + cz * cz) / (165 * 165)));
      const blockSeed = 10000 + row * 137 + col * 71;
      let layout;
      const mode = rand();
      if (mode < 0.32) {
        layout = [{ x: 0, z: 0, w: 49 + rand() * 8, d: 46 + rand() * 8 }];
      } else if (mode < 0.67) {
        layout = [
          { x: -17.5, z: 0, w: 27 + rand() * 5, d: 48 + rand() * 6 },
          { x: 17.5, z: 0, w: 25 + rand() * 5, d: 44 + rand() * 9 },
        ];
      } else {
        layout = [
          { x: -17, z: -17, w: 25 + rand() * 4, d: 24 + rand() * 5 },
          { x: 17, z: -17, w: 24 + rand() * 5, d: 23 + rand() * 5 },
          { x: -17, z: 17, w: 24 + rand() * 5, d: 24 + rand() * 4 },
          { x: 17, z: 17, w: 24 + rand() * 4, d: 24 + rand() * 4 },
        ];
      }

      layout.forEach((lot, i) => {
        const beach = cx > 180;
        const southBeach = cz > 150 && cx > 90;
        let height = beach
          ? 9 + rand() * 11 + downtown * 9
          : 12 + rand() * 18 + downtown * 31;
        if (southBeach) height *= 0.78;
        if (!beach && rand() > 0.9) height += 14;
        height = clamp(height, 8, 68);
        const width = Math.min(lot.w, 54);
        const depth = Math.min(lot.d, 54);
        const bx = cx + lot.x;
        const bz = cz + lot.z;
        const seed = blockSeed + i * 29 + Math.floor(rand() * 999);
        const building = createBuilding(root, bx, bz, width, depth, height, seed, colliders, { beach, downtown: downtown > 0.36 });
        mapBlocks.push({
          minX: bx - width / 2,
          maxX: bx + width / 2,
          minZ: bz - depth / 2,
          maxZ: bz + depth / 2,
          height: building.height,
          landmark: height > 48,
        });
      });

      const cornerOptions = [
        [cx - 31, cz - 31, 0],
        [cx + 31, cz - 31, Math.PI / 2],
        [cx + 31, cz + 31, Math.PI],
        [cx - 31, cz + 31, -Math.PI / 2],
      ];
      cornerOptions.forEach(([px, pz, rot], i) => {
        if ((row + col + i) % 3 === 0) createStreetLight(root, px, pz, rot);
        if ((row + col + i) % 4 === 0) palms.push(createPalm(root, px * 0.955 + (cx || 1) * 0.045, pz, blockSeed + i, 0.75 + rand() * 0.25));
        if ((row + col + i) % 5 === 0) createHydrant(root, px * 0.94, pz * 0.96);
        if ((row * 2 + col + i) % 7 === 0) createTrashBin(root, px * 0.9, pz * 0.88, rot);
        if ((row + col * 2 + i) % 4 === 0) createBollards(root, px * 0.79, pz * 0.8, rot);
      });
    }
  }

  for (const z of CITY.blockCenters) {
    createAvenueMedian(root, 138, z, 'z', 68, 7100 + Math.round(z));
    vehicleColliders.push({ minX: 136.8, maxX: 139.2, minZ: z - 34, maxZ: z + 34, height: 0.35 });
  }
  for (const x of CITY.blockCenters) {
    createAvenueMedian(root, x, -138, 'x', 68, 8200 + Math.round(x));
    vehicleColliders.push({ minX: x - 34, maxX: x + 34, minZ: -139.2, maxZ: -136.8, height: 0.35 });
  }

  for (const x of [-322, -46, 138]) {
    for (const z of [-230, 46, 230]) {
      createTrafficLight(root, x + 10, z + 10, Math.atan2(-x, -z));
    }
  }

  const beach = addMesh(
    root,
    new THREE.PlaneGeometry(72, 1420),
    new THREE.MeshStandardMaterial({ color: 0xe1c18e, roughness: 1 }),
    [362, -0.09, 0],
    [-Math.PI / 2, 0, 0],
    false,
    true,
  );
  beach.userData.noMerge = true;
  for (let i = 0; i < 20; i += 1) {
    const z = -640 + i * 68 + rand() * 28;
    const x = 343 + rand() * 18;
    palms.push(createPalm(root, x, z, 5000 + i, 0.9 + rand() * 0.42));
  }

  createBeachfront(root);
  createMarina(root);

  // Batch the entire static city by material and 180 m spatial chunks. This keeps
  // frustum culling useful while collapsing thousands of tiny draw calls.
  mergeStaticGroup(root, { chunkSize: 180 });

  const sunLight = new THREE.DirectionalLight(0xffc08a, 3.1);
  sunLight.position.set(-220, 280, 360);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.left = -310;
  sunLight.shadow.camera.right = 310;
  sunLight.shadow.camera.top = 310;
  sunLight.shadow.camera.bottom = -310;
  sunLight.shadow.camera.near = 10;
  sunLight.shadow.camera.far = 760;
  sunLight.shadow.bias = -0.00018;
  sunLight.shadow.normalBias = 0.03;
  scene.add(sunLight);
  scene.add(new THREE.HemisphereLight(0xffd5bd, 0x303b55, 1.72));
  scene.add(new THREE.AmbientLight(0x9f7ea4, 0.36));

  function getGroundHeight(x, z) {
    for (const block of blocks) {
      if (x >= block.minX && x <= block.maxX && z >= block.minZ && z <= block.maxZ) return block.y;
    }
    return 0.04;
  }

  function nearestStreet(x, z) {
    let best = CITY.roadCenters[0];
    let bestDist = Infinity;
    for (const c of CITY.roadCenters) {
      const dx = Math.abs(x - c);
      const dz = Math.abs(z - c);
      if (dx < bestDist) { bestDist = dx; best = c; }
      if (dz < bestDist) { bestDist = dz; best = c; }
    }
    if (Math.abs(x) < 150 && Math.abs(z) < 150) return 'VICE CENTRAL';
    return bestDist < 12 ? (x > 220 ? 'OCEAN DRIVE' : 'STARFISH AVE') : 'SOUTH BEACH';
  }

  function districtAt(x, z) {
    if (x > 235) return 'OCEAN DRIVE';
    if (z < -180) return 'LIDO NORTH';
    if (z > 180) return 'STARFISH COAST';
    if (Math.abs(x) < 130 && Math.abs(z) < 130) return 'VICE CENTRAL';
    if (x < -180) return 'CORAL HEIGHTS';
    return 'SOUTH BEACH';
  }

  return {
    root,
    colliders,
    vehicleColliders,
    propColliders,
    collisionBoxes: colliders.map((box) => new THREE.Box3(
      new THREE.Vector3(box.minX, 0, box.minZ),
      new THREE.Vector3(box.maxX, box.height, box.maxZ),
    )),
    mapBlocks,
    blocks,
    palms,
    parkingSpots,
    roadCenters: CITY.roadCenters,
    spawn: new THREE.Vector3(46, 0.06, 304),
    spawnYaw: Math.PI,
    getGroundHeight,
    nearestStreet,
    districtAt,
    update(time) {
      ocean.material.uniforms.time.value = time;
      sky.position.copy(scene.userData.cameraPosition ?? new THREE.Vector3());
    },
  };
}
