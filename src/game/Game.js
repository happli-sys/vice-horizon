import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { RenderPipeline } from '../render/RenderPipeline.js';
import { createRealCity } from '../world/realCity.js';
import { PoseStudio } from './PoseStudio.js';
import { createVehicle, updateVehicleVisual, setVehicleDoorOpen, upgradeHeroVehicle, vehicleTypeForArea, VEHICLE_CONFIGS } from '../world/vehicles.js';
import {
  createCharacter,
  createDetailedCharacter,
  animateCharacter,
  playCharacterAction,
  cancelCharacterAction,
  poseCharacterReach,
  preloadInitialCharacters,
  preloadCrowdCharacters,
  loadPlayerOutfit,
  getPlayerOutfit,
  PLAYER_OUTFITS,
  PLAYER_COLORWAYS,
  DEFAULT_PLAYER_OUTFIT,
  DEFAULT_APPEARANCE,
  WARDROBE_SLOTS,
  wardrobeItemsForSlot,
  normalizeAppearance,
  getOuterLayer,
  getAccessory,
  appearanceFingerprint,
  validateWardrobeCatalog,
} from '../world/characters.js';
import { createVehicleEffects } from '../world/effects.js';
import { initBlobShadowSystem, releaseBlobShadows, updateBlobShadows } from '../world/shadows.js';
import { MAT } from '../world/materials.js';
import { AudioEngine } from '../ui/audio.js';
import { SaveStore, SAVE_SCHEMA_VERSION } from './persistence/SaveStore.js';
import { CareerSystem } from './systems/CareerSystem.js';
import { EnvironmentSystem } from './systems/EnvironmentSystem.js';
import { QualityManager, QUALITY_PRESETS, QUALITY_STORAGE_KEY } from './quality/QualityManager.js';
import { NavigationSystem } from './systems/NavigationSystem.js';
import { InteriorSystem, INTERIORS, INTERIOR_BY_ID, validateInteriorCatalog } from './systems/InteriorSystem.js';
import {
  clamp,
  damp,
  dampAngle,
  shortestAngle,
  randRange,
  choose,
  mulberry32,
  circleVsAABB,
  circleVsPolygon,
  circleVsOBB,
  convexHull2D,
  obbVsAABB,
  obbVsPolygon,
  obbVsOBB,
  horizontalDirection,
  formatMoney,
  isMobileInput,
  makeCanvas,
  canvasTexture,
  mergeDirectMeshes,
} from '../utils.js';

const CAR_COLORS = [0xa91f38, 0x1f5d78, 0xd8d3ca, 0x26364d, 0x8f3b2f, 0x3e6757, 0xb72e47, 0x202127, 0xc99538];
const PLAYER_WALK_SPEED = 2.55;
const PLAYER_RUN_SPEED = 9.6;
const HAPTICS_STORAGE_KEY = 'vice-horizon-haptics-v1';
const PLAYER_OUTFIT_STORAGE_KEY = 'vice-horizon-player-outfit-v1';
const PLAYER_COLORWAY_STORAGE_KEY = 'vice-horizon-player-colorway-v1';
const PLAYER_APPEARANCE_STORAGE_KEY = 'vice-horizon-player-appearance-v2';
const PLAYER_PRESETS_STORAGE_KEY = 'vice-horizon-player-presets-v1';
const WARDROBE_UNLOCK_STORAGE_KEY = 'vice-horizon-wardrobe-unlocks-v1';
const WAYPOINT_STORAGE_KEY = 'vice-horizon-waypoint-v1';
const UX_STORAGE_KEY = 'vice-horizon-ux-settings-v1';
const PLAYER_CHARACTER_OPTIONS = {
  isPlayer: true,
  seed: 0.33,
  skin: 0xc88d6c,
  hair: 0x1c1617,
  shirt: 0xf1e6d4,
  jacket: 0x18171c,
  pants: 0x263348,
  height: 1.02,
  style: 'player',
  variant: 'player',
  idleStyle: 'natural',
};

// Courier loops use broad map coordinates and are snapped to the nearest OSM
// traffic route at runtime, so contracts never point into a building.
const CONTRACT_SPECS = [
  {
    title: 'CARDOZO 急件',
    client: 'CARDOZO CONCIERGE',
    pickup: [585, -72],
    dropoff: [552, -322],
    time: 76,
    reward: 1250,
  },
  {
    title: '霓虹中转',
    client: 'WAVE 98.7',
    pickup: [525, 352],
    dropoff: [420, -88],
    time: 72,
    reward: 1450,
  },
  {
    title: '南岬夜班',
    client: 'SOUTH POINTE CLUB',
    pickup: [396, -438],
    dropoff: [596, -778],
    time: 84,
    reward: 1750,
  },
  {
    title: '酒店环线',
    client: 'THE BREAKWATER',
    pickup: [642, 624],
    dropoff: [520, 146],
    time: 74,
    reward: 1600,
  },
];
const BURNT_VEHICLE_MATERIAL = new THREE.MeshStandardMaterial({ color: 0x171314, roughness: 0.96, metalness: 0.18 });

function disposeVehicleGeometry(vehicle) {
  const geometries = new Set();
  vehicle?.traverse((child) => {
    if (!child.isMesh || !child.geometry || child.geometry.userData?.shared) return;
    geometries.add(child.geometry);
  });
  geometries.forEach((geometry) => geometry.dispose());
}

function disposeCharacterGeometry(character) {
  if (!character) return;
  const geometries = new Set();
  const materials = new Set();
  character.traverse((child) => {
    if (!child.isMesh) return;
    if (child.geometry && !child.geometry.userData?.shared) geometries.add(child.geometry);
    const entries = Array.isArray(child.material) ? child.material : [child.material];
    for (const material of entries) {
      if (material && !material.userData?.shared) materials.add(material);
    }
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
}

function smooth01(value) {
  const t = clamp(value, 0, 1);
  return t * t * (3 - 2 * t);
}

function withTimeout(promise, milliseconds, message) {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), milliseconds);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function sceneEnvironment(game, texture) {
  game.scene.environment = texture;
  game.scene.environmentIntensity = 0.78;
}

function samplePath(points, distance) {
  let remaining = Math.max(0, distance);
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const length = Math.hypot(dx, dz);
    if (remaining <= length || i === points.length - 1) {
      const t = length > 0 ? Math.min(1, remaining / length) : 0;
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
  const last = points[points.length - 1] ?? [0, 0];
  return { x: last[0], z: last[1], yaw: 0, dx: 0, dz: 1 };
}

function closestPathProgress(points, x, z) {
  let bestDistance = Infinity;
  let bestProgress = 0;
  let accumulated = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const length = Math.hypot(dx, dz);
    const t = length > 0 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (length * length))) : 0;
    const px = a[0] + dx * t;
    const pz = a[1] + dz * t;
    const distance = (x - px) * (x - px) + (z - pz) * (z - pz);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestProgress = accumulated + length * t;
    }
    accumulated += length;
  }
  return { progress: bestProgress, distance: Math.sqrt(bestDistance) };
}

function pathLength(points) {
  let length = 0;
  for (let i = 1; i < points.length; i += 1) {
    length += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  return length;
}

export class Game {
  constructor() {
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0xb98682, 0.00208);
    this.camera = new THREE.PerspectiveCamera(61, window.innerWidth / window.innerHeight, 0.25, 1800);
    this.clock = new THREE.Clock();
    this.elapsed = 0;
    this.started = false;
    this.paused = false;
    this.mode = 'foot';
    this.keys = {};
    this.touch = { x: 0, y: 0, active: false, brake: false, lookId: null, lastX: 0, lastY: 0 };
    this.playerCar = null;
    this.vehicles = [];
    this.pedestrians = [];
    this.policeCars = [];
    this.roadblockCars = [];
    this.nextRoadblockAt = 0;
    this.pickups = [];
    this.footSpeed = 0;
    this.vehicleSpeed = 0;
    this.crouching = false;
    this.inCover = false;
    this.meleeCooldown = 0;
    this.meleeAlternate = false;
    this.effects = null;
    this.carjackState = null;
    this.worldResetPending = false;
    this.verticalVelocity = 0;
    this.onGround = true;
    this.cameraYaw = Math.PI;
    this.cameraPitch = 0.16;
    this.cameraTilt = 0;
    this.cameraDistance = 6.15;
    this.cameraMode = 'chase';
    this.cameraTarget = new THREE.Vector3();
    this.cameraShake = 0;
    this.lastLookTime = 0;
    this.pointerLook = { active: false, id: null, lastX: 0, lastY: 0 };
    this.nearVehicle = null;
    this.heat = 0;
    this.heatTimer = 0;
    this.policeRespondAt = 0;
    this.policeActive = false;
    this.intersectionReservations = new Map();
    this.bustedTimer = 0;
    this.damageFlash = 0;
    this.cash = 25480;
    this.health = 100;
    this.armor = 72;
    this.weapons = {
      pistol: {
        id: 'pistol',
        equipped: false,
        name: 'STINGER PISTOL',
        ammo: 12,
        magazineSize: 12,
        reserve: 72,
        cooldown: 0,
        reloading: 0,
        fireInterval: 0.19,
        reloadDuration: 1.05,
        damage: 58,
        vehicleDamage: 24,
      },
      smg: {
        id: 'smg',
        equipped: false,
        name: 'VICE SMG',
        ammo: 24,
        magazineSize: 24,
        reserve: 96,
        cooldown: 0,
        reloading: 0,
        fireInterval: 0.085,
        reloadDuration: 1.35,
        damage: 34,
        vehicleDamage: 19,
      },
    };
    this.weaponId = 'pistol';
    this.weapon = this.weapons.pistol;
    this.lastPedDeathToast = -Infinity;
    this.objectiveState = 'steal';
    this.objectiveTarget = null;
    this.objectiveCompleted = false;
    this.contractIndex = 0;
    this.contractTotalEarned = 0;
    this.mission = {
      phase: 'steal',
      active: null,
      nextIndex: 0,
      deadline: 0,
      remaining: 0,
      phaseTimer: 0,
      streak: 0,
      lastResult: '',
    };
    this.isMobile = isMobileInput();
    this.touchMode = this.isMobile;
    this.orientationHintDismissed = false;
    this.stopTouchFire = null;
    this.wakeLock = null;
    this.playerUpgradePending = false;
    this.debugMode = new URLSearchParams(window.location.search).has('debug');
    this.perfFrames = 0;
    this.perfTime = 0;
    this.perfFrameSum = 0;
    this.perfUpdateSum = 0;
    this.perfRenderSum = 0;
    const params = new URLSearchParams(window.location.search);
    this.postDisabled = params.has('nopost');
    this.diagMode = params.has('diag');
    this.debugMode ||= params.has('debug');
    this.qualityManager = new QualityManager({
      isMobile: this.isMobile,
      postDisabled: this.postDisabled,
      requestedQuality: params.get('quality'),
      storedQuality: this.readSetting(QUALITY_STORAGE_KEY),
    });
    this.quality = this.qualityManager.quality;
    this.qualityWarmupUntil = 0;
    this.hapticsEnabled = this.readSetting(HAPTICS_STORAGE_KEY) !== 'off';
    this.mapAccumulator = 0;
    this.hudAccumulator = 0;
    this.ambientAccumulator = 0;
    this.audio = new AudioEngine();
    this.saveStore = new SaveStore();
    this.career = new CareerSystem();
    this.environment = new EnvironmentSystem(this);
    this.pendingSave = null;
    this.lastSaveAt = 0;
    this.saveAccumulator = 0;
    this.saveTimer = null;
    this.saveInFlight = null;
    this.newGameConfirmUntil = 0;
    this.vehicleSerial = 0;
    this.race = null;
    this.raceRivals = [];
    this.raceHiddenTraffic = [];
    this.raceMarker = null;
    this.raceResultTimer = null;
    this.rng = mulberry32(0x51c3a9);
    this.temp = {
      v1: new THREE.Vector3(),
      v2: new THREE.Vector3(),
      v3: new THREE.Vector3(),
      forward: new THREE.Vector3(),
      right: new THREE.Vector3(),
    };
    this.ui = {};
    this.boundFrame = this.frame.bind(this);
    this.player = null;
    this.spawnCar = null;
    this.objectiveMarker = null;
    this.subtitleTimer = 0;
    this.helpOpen = false;
    this.cameraRay = new THREE.Ray();
    this.cameraHitPoint = new THREE.Vector3();
    this.cameraDirection = new THREE.Vector3();
    this.lastRenderTime = 0;
    this.lastFrameTime = 0;
    this.targetFrameRate = 60;
    this.renderScale = 1;
    this.basePixelRatio = 1;
    this.canvasPixelRatio = 1;
    this.frameCostMs = 16.67;
    this.lastResolutionAdjustAt = 0;
    this.adaptiveFrameCount = 0;
    this.diagAccumulator = 0;
    this.diagFrames = 0;
    this.diagFrameCost = 0;
    this.diagUpdateMs = 0;
    this.diagRenderMs = 0;
    this.rendererName = '';
    this.waterEdgeX = 1010;
    this.worldBounds = { minX: -965, maxX: 1010, minZ: -1410, maxZ: 1080 };
    this.minimapBase = null;
    this.minimapFocus = new THREE.Vector3();
    this.walkingColliderIndex = null;
    this.drivingColliderIndex = null;
    this.poseStudio = null;
    this.studioMode = false;
    this.wardrobeMode = false;
    this.wardrobeSlot = 'head';
    const storedAppearance = this.readJsonSetting(PLAYER_APPEARANCE_STORAGE_KEY);
    this.playerAppearance = normalizeAppearance(storedAppearance ?? {
      outfitId: this.readSetting(PLAYER_OUTFIT_STORAGE_KEY) ?? DEFAULT_PLAYER_OUTFIT,
    });
    this.playerOutfitId = this.playerAppearance.top;
    this.playerColorwayId = PLAYER_COLORWAYS.some((entry) => entry.id === this.readSetting(PLAYER_COLORWAY_STORAGE_KEY))
      ? this.readSetting(PLAYER_COLORWAY_STORAGE_KEY)
      : 'original';
    this.playerAppearancePrevious = { ...this.playerAppearance };
    this.playerPresets = Array.isArray(this.readJsonSetting(PLAYER_PRESETS_STORAGE_KEY))
      ? this.readJsonSetting(PLAYER_PRESETS_STORAGE_KEY).slice(0, 5)
      : [];
    const storedUnlocks = this.readJsonSetting(WARDROBE_UNLOCK_STORAGE_KEY);
    this.wardrobeUnlocks = new Set(Array.isArray(storedUnlocks) ? storedUnlocks : [
      'outer:none', 'outer:neon-shell', 'accessory:none', 'accessory:shades', 'accessory:chain',
    ]);
    this.wardrobePendingUnlock = null;
    this.wardrobeBusy = false;
    this.uxSettings = {
      subtitles: true,
      cameraShake: true,
      motion: true,
      textScale: 1,
      masterVolume: 0.8,
      ...(this.readJsonSetting(UX_STORAGE_KEY) ?? {}),
    };
    this.mapMode = false;
    this.mapFilter = 'all';
    this.mapOpenedFromPause = false;
    this.wardrobeOpenedFromPause = false;
    this.resetConfirmUntil = 0;
    this.resetConfirmTimer = 0;
    this.modalReturnFocus = null;
    const storedWaypoint = this.readJsonSetting(WAYPOINT_STORAGE_KEY);
    this.waypointTarget = Number.isFinite(storedWaypoint?.x) && Number.isFinite(storedWaypoint?.z)
      ? { x: storedWaypoint.x, z: storedWaypoint.z }
      : null;
    this.navigation = null;
    this.routePoints = [];
    this.routeKey = '';
    this.routeComputedAt = -Infinity;
    this.routeAccumulator = 0;
    this.interiorSystem = null;
    this.lastInteriorId = null;
    this.policePhase = 'clear';
    this.policeSearchTimer = 0;
    this.policeSearchDuration = 0;
    this.policeLastKnown = new THREE.Vector3();
    this.policeSearchCenter = new THREE.Vector3();
    this.policeSearchRadius = 58;
    this.policeSpotted = false;
    this.policeSightingCooldown = 0;
    this.bustedCount = 0;
    this.worldInteriorMarkers = [];
    const contentErrors = [...validateWardrobeCatalog(), ...validateInteriorCatalog()];
    if (contentErrors.length) console.warn('VICE HORIZON content validation failed.', contentErrors);
    window.__VH_CONTENT_ERRORS__ = contentErrors;
    window.__VH_CONTENT_REVISION__ = 4;
  }

  readSetting(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  writeSetting(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // Private browsing can reject storage. Settings still apply this session.
    }
  }

  readJsonSetting(key) {
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  writeJsonSetting(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Private browsing can reject storage. Settings still apply this session.
    }
  }

  formatPlayTime(seconds) {
    const safe = Math.max(0, Math.floor(Number(seconds) || 0));
    if (safe < 60) return `${safe}S`;
    const hours = Math.floor(safe / 3600);
    const minutes = Math.floor((safe % 3600) / 60);
    return hours > 0 ? `${hours}H ${String(minutes).padStart(2, '0')}M` : `${minutes}M`;
  }

  formatSaveTimestamp(timestamp) {
    if (!timestamp) return '刚刚';
    const date = new Date(timestamp);
    return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  }

  async loadSaveMetadata() {
    try {
      this.pendingSave = await this.saveStore.read();
    } catch (error) {
      console.warn('Save metadata could not be read.', error);
      this.pendingSave = null;
    }
    this.updateStartScreenStatus();
    return this.pendingSave;
  }

  updateStartScreenStatus() {
    const button = this.ui['start-button'];
    const newGame = this.ui['new-game-button'];
    const meta = this.ui['start-save-meta'];
    if (!button || !newGame || !meta) return;
    const save = this.pendingSave;
    const hasSave = Boolean(save);
    button.querySelector('span').textContent = hasSave ? '继续生涯' : '进入城市';
    newGame.hidden = !hasSave;
    meta.hidden = !hasSave;
    if (!hasSave) {
      newGame.textContent = '开始新游戏';
      newGame.classList.remove('confirming');
      return;
    }
    const level = save.career?.level ?? 1;
    const cash = formatMoney(save.cash ?? 0);
    const jobs = save.career?.completedContracts ?? 0;
    meta.textContent = `LEVEL ${level} · $${cash} · 完成 ${jobs} 单 · ${this.formatPlayTime(save.playTime)} · ${this.formatSaveTimestamp(save.savedAt)}`;
  }

  async handleNewGameRequest() {
    const button = this.ui['new-game-button'];
    if (!button) return;
    if (!this.pendingSave) {
      this.startGame({ loadSave: false });
      return;
    }
    const now = performance.now();
    if (now < this.newGameConfirmUntil) {
      this.newGameConfirmUntil = 0;
      window.clearTimeout(this.newGameConfirmTimer);
      button.disabled = true;
      button.textContent = '正在清理生涯…';
      await this.saveStore.clear().catch(() => {});
      this.pendingSave = null;
      this.career = new CareerSystem();
      this.cash = 25480;
      this.health = 100;
      this.armor = 72;
      button.textContent = '开始新游戏';
      button.classList.remove('confirming');
      button.disabled = false;
      this.updateStartScreenStatus();
      this.startGame({ loadSave: false });
      return;
    }
    this.newGameConfirmUntil = now + 3500;
    button.textContent = '再次点按确认新游戏';
    button.classList.add('confirming');
    window.clearTimeout(this.newGameConfirmTimer);
    this.newGameConfirmTimer = window.setTimeout(() => {
      this.newGameConfirmUntil = 0;
      button.textContent = '开始新游戏';
      button.classList.remove('confirming');
    }, 3500);
  }

  createSaveSnapshot(checkpoint = 'manual') {
    const car = this.mode === 'vehicle' ? this.playerCar : null;
    const vehicle = car?.userData?.vehicle;
    return {
      schemaVersion: SAVE_SCHEMA_VERSION,
      appVersion: window.__VH_VERSION__ ?? 'dev',
      savedAt: 0,
      checkpoint,
      playTime: this.elapsed,
      cash: this.cash,
      health: this.health,
      armor: this.armor,
      career: this.career.snapshot(),
      environment: this.environment.snapshot(),
      appearance: { ...this.playerAppearance },
      wardrobeUnlocks: [...this.wardrobeUnlocks],
      colorwayId: this.playerColorwayId,
      settings: { ...this.uxSettings },
      map: {
        waypoint: this.waypointTarget ? { ...this.waypointTarget } : null,
        filter: this.mapFilter,
      },
      interior: {
        lastId: this.interiorSystem?.activeId ?? this.lastInteriorId ?? null,
      },
      player: {
        position: this.player.position.toArray(),
        yaw: this.player.rotation.y,
        crouching: this.crouching,
      },
      camera: {
        yaw: this.cameraYaw,
        tilt: this.cameraTilt,
        distance: this.cameraDistance,
        mode: this.cameraMode,
      },
      weapon: {
        id: this.weaponId,
        equipped: this.weapon.equipped,
        inventory: Object.fromEntries(Object.entries(this.weapons).map(([id, weapon]) => [id, {
          ammo: weapon.ammo,
          reserve: weapon.reserve,
          equipped: id === this.weaponId ? weapon.equipped : false,
        }])),
      },
      mission: {
        phase: this.mission.phase,
        activeIndex: this.mission.active?.index ?? null,
        nextIndex: this.mission.nextIndex ?? 0,
        streak: this.mission.streak ?? 0,
        lastResult: this.mission.lastResult ?? 'reset',
        remaining: this.mission.remaining ?? 0,
        phaseTimer: this.mission.phaseTimer ?? 0,
        objectiveCompleted: this.objectiveCompleted,
      },
      heat: {
        level: this.heat,
        remaining: this.heatTimer,
      },
      police: {
        phase: this.policePhase,
        searchTimer: this.policeSearchTimer,
        searchDuration: this.policeSearchDuration,
        searchCenter: this.policeSearchCenter?.toArray?.() ?? null,
        lastKnown: this.policeLastKnown?.toArray?.() ?? null,
        searchRadius: this.policeSearchRadius,
        bustedCount: this.bustedCount,
      },
      vehicle: vehicle ? {
        id: car.userData.vehicleId ?? null,
        type: vehicle.type,
        color: vehicle.color,
        health: vehicle.health,
        collisionHits: vehicle.collisionHits,
        position: car.position.toArray(),
        yaw: car.rotation.y,
        speed: this.vehicleSpeed,
      } : null,
    };
  }

  restoreMission(snapshot = {}) {
    const phase = ['steal', 'pickup', 'deliver', 'intermission'].includes(snapshot.phase)
      ? snapshot.phase
      : 'steal';
    const contract = Number.isInteger(snapshot.activeIndex)
      ? this.contracts?.[snapshot.activeIndex % this.contracts.length]
      : null;
    this.mission.phase = phase;
    this.mission.active = phase === 'steal' ? null : contract;
    this.mission.nextIndex = Math.max(0, Number(snapshot.nextIndex) || 0) % Math.max(1, this.contracts?.length ?? 1);
    this.mission.streak = Math.max(0, Number(snapshot.streak) || 0);
    this.mission.lastResult = snapshot.lastResult ?? 'reset';
    this.mission.remaining = Math.max(0, Number(snapshot.remaining) || 0);
    this.mission.phaseTimer = Math.max(0, Number(snapshot.phaseTimer) || 0);
    this.mission.deadline = phase === 'deliver' ? this.elapsed + this.mission.remaining : 0;
    this.objectiveCompleted = Boolean(snapshot.objectiveCompleted);
    if (phase !== 'steal' && !contract) {
      this.resetMission();
      return;
    }
    if (phase === 'intermission' && this.mission.phaseTimer <= 0) this.mission.phaseTimer = 2.8;
    this.setObjectiveState(phase);
    this.updateContractHud();
  }

  restoreVehicle(snapshot) {
    if (!snapshot) return false;
    let car = this.vehicles.find((candidate) => candidate.userData.vehicleId === snapshot.id);
    if (!car) car = this.vehicles.find((candidate) => candidate.userData.vehicle.type === snapshot.type && !candidate.userData.police);
    if (!car) {
      const fallback = Array.isArray(snapshot.position) ? snapshot.position : [this.city.spawn.x, 0, this.city.spawn.z];
      car = this.createCarAt(snapshot.type ?? 'sedan', snapshot.color ?? 0xb3253e, fallback[0], fallback[2], snapshot.yaw ?? 0);
    }
    const data = car.userData.vehicle;
    car.position.fromArray(Array.isArray(snapshot.position) ? snapshot.position : [this.city.spawn.x, car.position.y, this.city.spawn.z]);
    car.position.y = this.city.getGroundHeight(car.position.x, car.position.z);
    car.rotation.y = Number(snapshot.yaw) || 0;
    car.userData.traffic = false;
    car.userData.route = null;
    car.userData.parked = false;
    data.health = clamp(Number(snapshot.health) || 100, 1, 100);
    data.collisionHits = clamp(Number(snapshot.collisionHits) || 0, 0, data.collisionLimit);
    data.burning = false;
    data.destroyed = false;
    this.enterVehicle(car, { driverPulled: true });
    this.vehicleSpeed = clamp(Number(snapshot.speed) || 0, -data.config.maxSpeed * 0.34, data.config.maxSpeed);
    data.speed = this.vehicleSpeed;
    return true;
  }

  applySaveData(save) {
    if (!save || save.schemaVersion !== SAVE_SCHEMA_VERSION) return false;
    this.elapsed = Math.max(0, Number(save.playTime) || 0);
    this.cash = Math.max(0, Math.floor(Number(save.cash) || 0));
    this.health = clamp(Number(save.health) || 100, 1, 100);
    this.armor = clamp(Number(save.armor) || 0, 0, 100);
    this.career.hydrate(save.career);
    this.environment.hydrate(save.environment);
    this.playerAppearance = normalizeAppearance(save.appearance ?? {
      outfitId: this.readSetting(PLAYER_OUTFIT_STORAGE_KEY) ?? DEFAULT_PLAYER_OUTFIT,
    });
    this.playerOutfitId = this.playerAppearance.top;
    this.playerColorwayId = PLAYER_COLORWAYS.some((entry) => entry.id === save.colorwayId)
      ? save.colorwayId
      : this.playerColorwayId;
    this.wardrobeUnlocks = new Set(Array.isArray(save.wardrobeUnlocks) ? save.wardrobeUnlocks : [
      'outer:none', 'outer:neon-shell', 'accessory:none', 'accessory:shades', 'accessory:chain',
    ]);
    this.playerAppearancePrevious = { ...this.playerAppearance };
    this.uxSettings = { ...this.uxSettings, ...(save.settings ?? {}) };
    this.updateUxSettingsUi();
    const savedWaypoint = save.map?.waypoint;
    this.waypointTarget = Number.isFinite(savedWaypoint?.x) && Number.isFinite(savedWaypoint?.z)
      ? { x: savedWaypoint.x, z: savedWaypoint.z }
      : this.waypointTarget;
    this.mapFilter = ['all', 'services', 'nightlife'].includes(save.map?.filter) ? save.map.filter : 'all';
    this.lastInteriorId = INTERIOR_BY_ID.has(save.interior?.lastId) ? save.interior.lastId : null;
    this.routeKey = '';
    for (const [id, weapon] of Object.entries(this.weapons)) {
      const saved = save.weapon?.inventory?.[id];
      weapon.ammo = clamp(Number(saved?.ammo) || 0, 0, weapon.magazineSize);
      weapon.reserve = Math.max(0, Math.floor(Number(saved?.reserve) || 0));
      weapon.reloading = 0;
      weapon.cooldown = 0;
      weapon.equipped = false;
    }
    this.weaponId = this.weapons[save.weapon?.id] ? save.weapon.id : 'pistol';
    this.weapon = this.weapons[this.weaponId];
    this.weapon.equipped = Boolean(save.weapon?.equipped);
    this.syncWeaponVisual();
    this.crouching = Boolean(save.player?.crouching);
    const position = Array.isArray(save.player?.position) ? save.player.position : [this.city.spawn.x, 0, this.city.spawn.z];
    this.player.position.set(position[0], this.city.getGroundHeight(position[0], position[2]), position[2]);
    this.player.rotation.y = Number(save.player?.yaw) || this.city.spawnYaw;
    this.player.visible = true;
    this.rebuildPlayerAppearance();
    this.mode = 'foot';
    this.playerCar = null;
    this.cameraYaw = Number(save.camera?.yaw) || this.player.rotation.y;
    this.cameraTilt = clamp(Number(save.camera?.tilt) || 0, -0.82, 0.72);
    this.cameraDistance = clamp(Number(save.camera?.distance) || 6.15, 3.5, 12);
    this.cameraMode = save.camera?.mode === 'cockpit' ? 'cockpit' : 'chase';
    this.restoreMission(save.mission);
    if (save.vehicle) this.restoreVehicle(save.vehicle);
    const rig = this.player.userData.rig;
    if (rig?.weapon) rig.weapon.group.visible = this.weapon.equipped;
    this.ui['weapon-hud'].classList.toggle('visible', this.weapon.equipped);
    this.ui.reticle.classList.toggle('armed', this.weapon.equipped);
    this.setWanted(clamp(Number(save.heat?.level) || 0, 0, 5));
    if (this.heat > 0) this.heatTimer = Math.max(8, Number(save.heat?.remaining) || 0);
    this.policePhase = ['clear', 'pursuit', 'search'].includes(save.police?.phase)
      ? save.police.phase
      : (this.heat > 0 ? 'pursuit' : 'clear');
    this.policeSearchTimer = Math.max(0, Number(save.police?.searchTimer) || 0);
    this.policeSearchDuration = Math.max(0, Number(save.police?.searchDuration) || 0);
    this.policeSearchRadius = clamp(Number(save.police?.searchRadius) || 58, 18, 120);
    this.bustedCount = Math.max(0, Number(save.police?.bustedCount) || 0);
    if (Array.isArray(save.police?.searchCenter)) this.policeSearchCenter.fromArray(save.police.searchCenter);
    else this.policeSearchCenter.copy(this.player.position);
    if (Array.isArray(save.police?.lastKnown)) this.policeLastKnown.fromArray(save.police.lastKnown);
    else this.policeLastKnown.copy(this.player.position);
    this.updateNavigationRoute(true);
    this.updateWeaponHud();
    this.updateHud();
    this.updateCareerHud();
    this.updateTouchHud();
    this.drawMinimap();
    return true;
  }

  async saveNow(checkpoint = 'manual', { silent = true } = {}) {
    if (!this.started || this.worldResetPending) return false;
    if (this.race && this.race.phase !== 'finished') {
      if (!silent) this.toast('竞速结束后才能保存生涯');
      return false;
    }
    if (this.saveInFlight) await this.saveInFlight.catch(() => {});
    const snapshot = this.createSaveSnapshot(checkpoint);
    this.saveInFlight = this.saveStore.write(snapshot).then((record) => {
      this.pendingSave = record;
      this.lastSaveAt = performance.now();
      if (!silent) this.toast(`进度已保存 · <b>${this.formatPlayTime(record.playTime)}</b>`);
      return record;
    }).catch((error) => {
      console.warn('Save failed.', error);
      if (!silent) this.toast('保存失败，请检查浏览器存储权限');
      return null;
    }).finally(() => {
      this.saveInFlight = null;
    });
    return this.saveInFlight;
  }

  scheduleSave(checkpoint = 'autosave', delay = 550) {
    if (!this.started) return;
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveNow(checkpoint, { silent: true });
    }, delay);
  }

  saveSynchronously(checkpoint = 'pagehide') {
    if (!this.started || this.worldResetPending) return;
    if (this.race && this.race.phase !== 'finished') return;
    try {
      const record = this.createSaveSnapshot(checkpoint);
      record.savedAt = Date.now();
      this.saveStore.writeLocal(record);
      this.pendingSave = record;
    } catch {
      // localStorage can be unavailable in hardened/private browsing modes.
    }
  }

  careerRankName() {
    if (this.career.level >= 8) return 'VICE LEGEND';
    if (this.career.level >= 5) return 'OCEAN DRIVE ELITE';
    if (this.career.level >= 3) return 'WHEELMAN';
    return 'STREET RUNNER';
  }

  updateCareerHud() {
    if (!this.ui['career-rank']) return;
    const nextXp = this.career.xpForNextLevel();
    const progress = clamp(this.career.xp / Math.max(1, nextXp), 0, 1);
    this.ui['career-rank'].textContent = `LEVEL ${this.career.level} · ${this.careerRankName()}`;
    this.ui['career-xp'].textContent = `${this.career.xp} / ${nextXp} XP`;
    this.ui['career-xp-fill'].style.width = `${progress * 100}%`;
    this.ui['career-ledger'].textContent = `完成 ${this.career.completedContracts} 单 · 竞速 ${this.career.raceWins}/${this.career.completedRaces} 胜 · 累计收入 $${formatMoney(this.career.totalEarned)}`;
    this.ui['career-level'].textContent = `LV ${this.career.level} · ${this.career.xp} XP`;
    this.ui.wallet.querySelector('b').textContent = `$${formatMoney(this.cash)}`;
    const activeInterior = this.interiorSystem?.activeId;
    const atGarage = activeInterior === 'garage';
    const atMarket = activeInterior === 'market';
    const upgrades = [
      ['engine', 'upgrade-engine', '引擎'],
      ['tires', 'upgrade-tires', '轮胎'],
      ['brakes', 'upgrade-brakes', '刹车'],
    ];
    for (const [type, id, label] of upgrades) {
      const level = this.career.upgrades[type];
      const button = this.ui[id];
      if (level >= 3) {
        button.textContent = `${label} Lv3 · MAX`;
        button.disabled = true;
      } else if (!atGarage) {
        button.textContent = `${label} · 前往车库`;
        button.disabled = true;
        button.title = '车辆升级需要进入 NIGHT SHIFT GARAGE';
      } else {
        const cost = this.career.upgradeCost(type);
        button.textContent = `${label} Lv${level} · $${formatMoney(cost)}`;
        button.disabled = this.cash < cost;
        button.title = '';
      }
    }
    this.ui['service-medical'].textContent = atMarket ? '医疗 $120' : '医疗 · 前往便利店';
    this.ui['service-medical'].disabled = !atMarket || this.cash < 120 || this.health >= 100;
    this.ui['service-armor'].textContent = atMarket ? '护甲 $320' : '护甲 · 前往便利店';
    this.ui['service-armor'].disabled = !atMarket || this.cash < 320 || this.armor >= 100;
    const maxReserve = this.weaponId === 'smg' ? 96 : 72;
    this.ui['service-ammo'].textContent = atMarket ? '补弹 $90' : '补弹 · 前往便利店';
    this.ui['service-ammo'].disabled = !atMarket || this.cash < 90 || this.weapon.reserve >= maxReserve;
    const carData = this.playerCar?.userData.vehicle;
    this.ui['service-repair'].textContent = atGarage ? `修车 $${formatMoney(260)}` : '修车 · 前往车库';
    this.ui['service-repair'].disabled = !atGarage || !carData || this.cash < 260 || carData.health >= 100 || carData.destroyed;
  }

  spendCash(amount) {
    const cost = Math.max(0, Math.round(amount));
    if (this.cash < cost) {
      this.toast(`资金不足 · 还需要 <b>$${formatMoney(cost - this.cash)}</b>`);
      return false;
    }
    this.cash -= cost;
    this.career.recordSpending(cost);
    return true;
  }

  finishPurchase(message) {
    this.audio.tone(620, 0.08, 'triangle', 0.025);
    this.toast(message);
    this.updateHud();
    this.updateCareerHud();
    this.scheduleSave('purchase', 120);
  }

  purchaseMedical() {
    if (this.interiorSystem?.activeId !== 'market') return this.toast('医疗用品需要前往便利店购买');
    if (this.health >= 100) return this.toast('生命值已经满了');
    if (!this.spendCash(120)) return;
    this.health = 100;
    this.finishPurchase('医疗完成 · <b>HP 100</b>');
  }

  purchaseArmor() {
    if (this.interiorSystem?.activeId !== 'market') return this.toast('护甲需要前往便利店购买');
    if (this.armor >= 100) return this.toast('护甲已经满了');
    if (!this.spendCash(320)) return;
    this.armor = 100;
    this.finishPurchase('护甲已补充 · <b>AR 100</b>');
  }

  purchaseAmmo() {
    if (this.interiorSystem?.activeId !== 'market') return this.toast('弹药需要前往便利店补充');
    const maxReserve = this.weaponId === 'smg' ? 96 : 72;
    if (this.weapon.reserve >= maxReserve) return this.toast('备用弹药已经满了');
    if (!this.spendCash(90)) return;
    this.weapon.reserve = maxReserve;
    this.weapon.ammo = this.weapon.magazineSize;
    this.updateWeaponHud();
    this.finishPurchase(`弹药补充完成 · <b>${maxReserve} + ${this.weapon.magazineSize}</b>`);
  }

  purchaseRepair() {
    if (this.interiorSystem?.activeId !== 'garage') return this.toast('车辆维修需要前往车库');
    const car = this.playerCar;
    const data = car?.userData.vehicle;
    if (!data) return this.toast('需要驾驶车辆才能维修');
    if (data.destroyed) return this.toast('车辆已经无法维修');
    if (data.health >= 100) return this.toast('车辆状态已经完好');
    if (!this.spendCash(260)) return;
    data.health = 100;
    data.collisionHits = 0;
    data.burning = false;
    data.burnTimer = 0;
    this.finishPurchase('车辆维修完成 · <b>100%</b>');
  }

  purchaseUpgrade(type) {
    if (this.interiorSystem?.activeId !== 'garage') return this.toast('车辆升级需要前往车库');
    if (this.career.upgrades[type] >= 3) return this.toast('该改装已经满级');
    const cost = this.career.upgradeCost(type);
    if (!this.spendCash(cost)) return;
    this.career.purchaseUpgrade(type);
    const labels = { engine: '引擎', tires: '轮胎', brakes: '刹车' };
    this.finishPurchase(`${labels[type]}升级完成 · <b>Lv${this.career.upgrades[type]}</b>`);
  }

  async resetCareerProgress() {
    window.clearTimeout(this.saveTimer);
    if (this.saveInFlight) await this.saveInFlight.catch(() => {});
    this.pendingSave = null;
    this.career = new CareerSystem();
    await this.saveStore.clear().catch(() => {});
    this.cash = 25480;
    this.health = 100;
    this.armor = 72;
    for (const [id, weapon] of Object.entries(this.weapons)) {
      weapon.ammo = weapon.magazineSize;
      weapon.reserve = id === 'smg' ? 96 : 72;
      weapon.equipped = false;
    }
    this.weaponId = 'pistol';
    this.weapon = this.weapons.pistol;
    this.contractTotalEarned = 0;
    this.respawn('已重置生涯');
    this.setPaused(false);
    this.scheduleSave('new-career', 700);
  }

  buildRaceCourse() {
    const spawn = this.city.spawn;
    const candidates = (this.city.trafficRoutes ?? []).map((route) => ({
      route,
      length: pathLength(route.points),
      closest: closestPathProgress(route.points, spawn.x, spawn.z),
    })).filter((candidate) => candidate.length >= 220 && candidate.closest.distance < 280);
    let best = null;
    for (const candidate of candidates) {
      const forwardRemaining = candidate.length - candidate.closest.progress;
      const backwardRemaining = candidate.closest.progress;
      const remaining = Math.max(forwardRemaining, backwardRemaining);
      if (remaining < 250) continue;
      const score = remaining - candidate.closest.distance * 0.45;
      if (!best || score > best.score) best = { ...candidate, score, remaining };
    }
    if (!best) return null;
    const reverse = best.closest.progress > best.length - best.closest.progress;
    const points = reverse ? [...best.route.points].reverse() : best.route.points;
    const nearestProgress = reverse ? best.length - best.closest.progress : best.closest.progress;
    const startProgress = clamp(nearestProgress, 6, Math.max(8, best.length - 250));
    const finishProgress = best.length - 2;
    const checkpointCount = 10;
    const checkpoints = [];
    for (let i = 1; i <= checkpointCount; i += 1) {
      const progress = startProgress + (finishProgress - startProgress) * (i / checkpointCount);
      const sample = samplePath(points, progress);
      checkpoints.push(new THREE.Vector3(sample.x, this.city.getGroundHeight(sample.x, sample.z) + 0.28, sample.z));
    }
    const start = samplePath(points, startProgress);
    return {
      points,
      length: Math.abs(finishProgress - startProgress),
      start: new THREE.Vector3(start.x, this.city.getGroundHeight(start.x, start.z), start.z),
      startYaw: start.yaw,
      checkpoints,
    };
  }

  ensureRaceMarker() {
    if (this.raceMarker) return this.raceMarker;
    const group = new THREE.Group();
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(1.65, 0.07, 8, 48),
      new THREE.MeshBasicMaterial({ color: 0x62e8cf, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    ring.rotation.x = Math.PI / 2;
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.08, 0.42, 5.8, 12, 1, true),
      new THREE.MeshBasicMaterial({ color: 0x62e8cf, transparent: true, opacity: 0.09, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
    );
    beam.position.y = 2.85;
    const diamond = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.32, 0),
      new THREE.MeshStandardMaterial({ color: 0xa3ffe8, emissive: 0x35c9a7, emissiveIntensity: 3.4 }),
    );
    diamond.position.y = 5.7;
    group.add(ring, beam, diamond);
    group.userData = { ring, beam, diamond };
    group.visible = false;
    this.scene.add(group);
    this.raceMarker = group;
    return group;
  }

  formatRaceTime(seconds) {
    const safe = Math.max(0, Number(seconds) || 0);
    const minutes = Math.floor(safe / 60);
    const remainder = (safe % 60).toFixed(1).padStart(4, '0');
    return `${String(minutes).padStart(2, '0')}:${remainder}`;
  }

  racePlayerPlace() {
    if (!this.race) return 1;
    const playerProgress = this.race.checkpointIndex / Math.max(1, this.race.course.checkpoints.length);
    const playerTarget = this.race.course.checkpoints[Math.min(this.race.checkpointIndex, this.race.course.checkpoints.length - 1)];
    const playerRemaining = this.playerCar && playerTarget ? this.playerCar.position.distanceTo(playerTarget) : Infinity;
    let ahead = 0;
    for (const rival of this.race.rivals) {
      const rivalProgress = rival.checkpointIndex / Math.max(1, this.race.course.checkpoints.length);
      const rivalTarget = this.race.course.checkpoints[Math.min(rival.checkpointIndex, this.race.course.checkpoints.length - 1)];
      const rivalRemaining = rivalTarget ? rival.car.position.distanceTo(rivalTarget) : 0;
      if (rival.finishedAt || rivalProgress > playerProgress + 0.0001
        || (Math.abs(rivalProgress - playerProgress) < 0.0001 && rivalRemaining < playerRemaining)) ahead += 1;
    }
    return ahead + 1;
  }

  updateRaceHud() {
    if (!this.race || !this.ui['race-hud']) return;
    const total = this.race.course.checkpoints.length;
    const checkpoint = Math.min(this.race.checkpointIndex + 1, total);
    const index = Math.min(this.race.checkpointIndex, total - 1);
    const target = this.race.course.checkpoints[index];
    const racer = this.playerCar;
    const distance = racer && target ? racer.position.distanceTo(target) : 0;
    this.ui['race-hud'].hidden = false;
    this.ui['race-hud'].classList.toggle('urgent', this.race.phase === 'racing' && this.race.time > 100);
    this.ui['race-status'].textContent = this.race.phase === 'countdown'
      ? (this.race.timer > 0.7 ? String(Math.ceil(this.race.timer)) : 'GO')
      : this.race.phase === 'racing' ? `${Math.round(distance)} M` : this.race.result ?? 'FINISH';
    this.ui['race-time'].textContent = this.formatRaceTime(this.race.time);
    this.ui['race-checkpoint'].textContent = `CP ${checkpoint} / ${total}`;
    this.ui['race-place'].textContent = `P${this.racePlayerPlace()}`;
    this.ui['race-button'].textContent = this.race ? '放弃竞速' : '街头竞速';
    if (this.raceMarker?.visible && target) {
      this.raceMarker.position.set(target.x, target.y, target.z);
      this.raceMarker.userData.ring.rotation.z += 0.012;
      this.raceMarker.userData.diamond.position.y = 5.7 + Math.sin(this.elapsed * 4) * 0.16;
    }
  }

  startStreetRace() {
    if (!this.started || this.carjackState || this.studioMode) return;
    const course = this.buildRaceCourse();
    if (!course) {
      this.toast('附近没有可用的竞速路线');
      return;
    }
    this.setPaused(false);
    this.resetMission();
    this.objectiveState = 'freeroam';
    this.objectiveTarget = null;
    this.mission.phase = 'steal';
    this.updateContractHud();
    this.ui['objective-card'].classList.add('race-hidden');
    const marker = this.ensureRaceMarker();
    marker.visible = true;
    marker.position.copy(course.checkpoints[0]);
    this.objectiveMarker.visible = false;
    const colors = [0xff4f87, 0xa8ffdf];
    this.race = {
      phase: 'countdown',
      timer: 3.8,
      time: 0,
      course,
      checkpointIndex: 0,
      rivals: [],
      result: null,
    };
    if (this.playerCar) {
      const previous = this.playerCar;
      previous.userData.vehicle.isPlayer = false;
      previous.userData.vehicle.occupied = false;
      previous.userData.vehicle.speed = 0;
      this.playerCar = null;
      this.mode = 'foot';
      this.player.visible = true;
      this.effects?.setPlayerVehicle(null);
    }
    const raceCar = this.createCarAt('sports', 0xe3ad3c, course.start.x, course.start.z, course.startYaw, false, { label: 'VICE GT · RACE' });
    raceCar.position.copy(course.start);
    raceCar.rotation.y = course.startYaw;
    this.enterVehicle(raceCar, { driverPulled: true });
    this.vehicleSpeed = 0;
    raceCar.userData.vehicle.speed = 0;
    for (const car of this.vehicles) {
      if (car === raceCar || car.userData.raceAI) continue;
      if (car.position.distanceToSquared(course.start) > 76 * 76) continue;
      car.userData.raceHidden = true;
      car.visible = false;
      car.userData.vehicle.speed = 0;
      this.raceHiddenTraffic.push(car);
    }
    const forward = new THREE.Vector3(Math.sin(course.startYaw), 0, Math.cos(course.startYaw));
    const right = new THREE.Vector3(Math.cos(course.startYaw), 0, -Math.sin(course.startYaw));
    for (let i = 0; i < 2; i += 1) {
      const type = i === 0 ? 'sports' : 'muscle';
      const rivalCar = this.createCarAt(type, colors[i], 0, 0, course.startYaw, false);
      rivalCar.position.copy(course.start)
        .addScaledVector(right, i === 0 ? -1.9 : 1.9)
        .addScaledVector(forward, 8 + i * 5.5);
      rivalCar.position.y = this.city.getGroundHeight(rivalCar.position.x, rivalCar.position.z);
      rivalCar.userData.traffic = false;
      rivalCar.userData.parked = false;
      rivalCar.userData.raceAI = true;
      rivalCar.userData.vehicle.speed = 0;
      const rival = { car: rivalCar, checkpointIndex: 0, speed: 0, finishedAt: 0 };
      this.race.rivals.push(rival);
      this.raceRivals.push(rivalCar);
    }
    this.ui['race-hud'].hidden = false;
    this.ui['race-button'].disabled = false;
    this.updateRaceHud();
    this.showSubtitle('<b>STREET RACE</b> · 穿过 10 个检查点，击败两名街头车手。', 4.2);
    this.toast('倒计时开始 · 准备发车');
  }

  updateStreetRace(dt) {
    const race = this.race;
    if (!race || !this.playerCar) return;
    if (race.phase === 'countdown') {
      race.timer -= dt;
      this.vehicleSpeed = 0;
      this.playerCar.userData.vehicle.speed = 0;
      this.updateRaceHud();
      if (race.timer <= 0) {
        race.phase = 'racing';
        race.time = 0;
        this.audio.tone(660, 0.12, 'triangle', 0.045);
        this.toast('<b>GO!</b> · 冲过第一个检查点');
      }
      return;
    }
    if (race.phase !== 'racing') return;
    race.time += dt;
    const total = race.course.checkpoints.length;
    const target = race.course.checkpoints[race.checkpointIndex];
    if (target) {
      const playerDistance = this.playerCar.position.distanceTo(target);
      if (playerDistance < 17) {
        race.checkpointIndex += 1;
        this.audio.tone(760 + race.checkpointIndex * 24, 0.075, 'triangle', 0.026);
        if (race.checkpointIndex >= total) {
          this.finishStreetRace();
          return;
        }
      }
    }
    for (const rival of race.rivals) {
      if (rival.finishedAt) continue;
      const rivalTarget = race.course.checkpoints[rival.checkpointIndex];
      if (!rivalTarget) {
        rival.finishedAt = race.time;
        rival.car.userData.vehicle.speed = 0;
        continue;
      }
      const car = rival.car;
      const dx = rivalTarget.x - car.position.x;
      const dz = rivalTarget.z - car.position.z;
      const distance = Math.hypot(dx, dz);
      if (distance < 16) {
        rival.checkpointIndex += 1;
        if (rival.checkpointIndex >= total) {
          rival.finishedAt = race.time;
          rival.speed = 0;
          continue;
        }
      }
      const nextTarget = race.course.checkpoints[rival.checkpointIndex] ?? rivalTarget;
      const desiredYaw = Math.atan2(nextTarget.x - car.position.x, nextTarget.z - car.position.z);
      const turn = Math.abs(shortestAngle(car.rotation.y, desiredYaw));
      car.rotation.y = dampAngle(car.rotation.y, desiredYaw, 3.5, dt);
      const targetSpeed = (16.8 - rival.checkpointIndex * 0.12) * clamp(1 - turn * 0.42, 0.48, 1);
      rival.speed = damp(rival.speed, targetSpeed, 1.7, dt);
      car.position.x += Math.sin(car.rotation.y) * rival.speed * dt;
      car.position.z += Math.cos(car.rotation.y) * rival.speed * dt;
      car.position.y = this.city.getGroundHeight(car.position.x, car.position.z);
      const steering = clamp(shortestAngle(car.rotation.y, desiredYaw) * 2.5, -1, 1);
      updateVehicleVisual(car, rival.speed, steering, dt);
      if (car.position.distanceTo(this.playerCar.position) < 2.8) {
        const push = this.temp.v1.copy(this.playerCar.position).sub(car.position).setY(0);
        if (push.lengthSq() > 0.01) {
          push.normalize();
          this.playerCar.position.addScaledVector(push, 0.035);
          rival.speed *= 0.985;
        }
      }
    }
    this.updateRaceHud();
    if (race.time > 150) this.failStreetRace('TIME UP');
  }

  cleanupStreetRace() {
    for (const car of this.raceRivals) {
      releaseBlobShadows(car);
      disposeVehicleGeometry(car);
      this.scene.remove(car);
    }
    const rivals = new Set(this.raceRivals);
    this.vehicles = this.vehicles.filter((car) => !rivals.has(car));
    this.raceRivals = [];
    for (const car of this.raceHiddenTraffic) {
      car.userData.raceHidden = false;
      car.visible = true;
    }
    this.raceHiddenTraffic = [];
    if (this.raceMarker) this.raceMarker.visible = false;
    this.ui['objective-card'].classList.remove('race-hidden');
    this.ui['race-button'].textContent = '街头竞速';
  }

  finishStreetRace() {
    if (!this.race || this.race.phase !== 'racing') return;
    const place = this.racePlayerPlace();
    const won = place === 1;
    const reward = won ? 2400 : 900;
    const time = this.race.time;
    this.race.phase = 'finished';
    this.race.result = `FINISH P${place}`;
    this.cash += reward;
    const careerResult = this.career.recordRace(reward, time, won);
    this.updateRaceHud();
    this.cleanupStreetRace();
    this.ui['race-button'].disabled = true;
    this.ui['race-status'].textContent = `FINISH P${place}`;
    this.toast(`竞速完成 · <b>P${place}</b> · +$${formatMoney(reward)}${careerResult.leveledUp ? ' · <b>LEVEL UP</b>' : ''}`);
    this.showSubtitle(`<b>STREET RACE COMPLETE</b> · ${this.formatRaceTime(time)} · 奖励 $${formatMoney(reward)}。`, 4.5);
    this.updateCareerHud();
    this.scheduleSave('race-complete', 220);
    this.audio.tone(won ? 920 : 480, 0.18, 'triangle', 0.04);
    window.clearTimeout(this.raceResultTimer);
    this.raceResultTimer = window.setTimeout(() => {
      if (this.race?.phase === 'finished') {
        this.ui['race-hud'].hidden = true;
        this.ui['race-button'].disabled = false;
        this.race = null;
        this.resetMission();
      }
    }, 6500);
  }

  failStreetRace(reason = 'RACE FAILED') {
    if (!this.race || this.race.phase !== 'racing') return;
    this.race.phase = 'finished';
    this.race.result = reason;
    this.updateRaceHud();
    this.cleanupStreetRace();
    this.ui['race-button'].disabled = true;
    this.ui['race-status'].textContent = reason;
    this.toast(`竞速失败 · <b>${reason}</b>`);
    this.scheduleSave('race-failed', 220);
    window.clearTimeout(this.raceResultTimer);
    this.raceResultTimer = window.setTimeout(() => {
      if (this.race?.phase === 'finished') {
        this.ui['race-hud'].hidden = true;
        this.ui['race-button'].disabled = false;
        this.race = null;
        this.resetMission();
      }
    }, 5000);
  }

  abortStreetRace(message = '已放弃竞速', { silent = false } = {}) {
    if (!this.race) return;
    window.clearTimeout(this.raceResultTimer);
    this.cleanupStreetRace();
    this.ui['race-hud'].hidden = true;
    this.ui['race-button'].disabled = false;
    this.race = null;
    this.resetMission();
    if (!silent) this.toast(message);
  }

  async boot() {
    this.setupRenderer();
    this.setLoadingProgress(4, '正在启动 WebGL', '初始化渲染器与城市画布');
    this.setupPostProcessing();
    this.setupUI();
    this.setupRuntimeDiagnostics();
    const savePromise = this.loadSaveMetadata();
    this.setLoadingProgress(8, '正在下载角色资源', '首次进入会缓存到浏览器');
    const charactersPromise = preloadInitialCharacters((loaded, total) => {
      const percent = 8 + (loaded / Math.max(1, total)) * 42;
      this.setLoadingProgress(percent, '正在下载初始角色', `${loaded} / ${total} 个模型已完成`);
    }, this.playerOutfitId);
    const environmentPromise = this.createEnvironment();
    this.setLoadingProgress(54, '正在准备城市材质', '加载道路、建筑与海岸纹理');
    const worldPromise = this.createWorld((loaded, total) => {
      const percent = 56 + (loaded / Math.max(1, total)) * 29;
      this.setLoadingProgress(percent, '正在生成南滩街区', `${loaded} / ${total} 个城市资源已完成`);
    }, charactersPromise);
    await Promise.all([environmentPromise, worldPromise, savePromise]);
    preloadCrowdCharacters().then(() => this.tryUpgradePlayerModel()).catch(() => {});
    this.setLoadingProgress(90, '正在建立碰撞与小地图', '最后整理街区数据');
    this.poseStudio = new PoseStudio(this);
    this.setupInput();
    this.setupTouchControls();
    this.resize();
    window.addEventListener('resize', () => {
      this.resize();
      this.refreshTouchMode();
    });
    window.addEventListener('orientationchange', () => {
      window.setTimeout(() => {
        this.resize();
        this.refreshTouchMode();
      }, 180);
    });
    window.matchMedia?.('(pointer: coarse)')?.addEventListener?.('change', () => this.refreshTouchMode());
    window.__VICE_HORIZON__ = this;
    this.clock.start();
    this.renderer.setAnimationLoop(this.boundFrame);
    this.updateCareerHud();
    this.setLoadingProgress(100, '城市已就绪', '正在进入日落大道');
    requestAnimationFrame(() => {
      document.getElementById('loading')?.classList.add('gone');
    });
  }

  setLoadingProgress(percent, title, detail) {
    const loading = document.getElementById('loading');
    if (!loading) return;
    loading.classList.add('progress');
    loading.style.setProperty('--load-progress', `${clamp(percent, 0, 100)}%`);
    const status = document.getElementById('loading-status');
    const detailNode = document.getElementById('loading-detail');
    if (status && title) status.textContent = title;
    if (detailNode && detail) detailNode.textContent = detail;
  }

  setupRenderer() {
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
    });
    const pixelCap = new URLSearchParams(window.location.search).has('lowres')
      ? 1.45
      : this.qualityManager.dprCap;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, pixelCap));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    this.renderer.domElement.setAttribute('aria-label', 'VICE HORIZON 3D 游戏画面');
    this.renderer.domElement.tabIndex = 0;
    this.renderer.info.autoReset = false;
    document.getElementById('scene-root').appendChild(this.renderer.domElement);
    try {
      const gl = this.renderer.getContext();
      const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
      this.rendererName = debugInfo
        ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL)
        : `${this.renderer.capabilities.isWebGL2 ? 'WebGL2' : 'WebGL1'} · ${gl.getParameter(gl.VERSION)}`;
    } catch {
      this.rendererName = 'WebGL';
    }
  }

  async createEnvironment() {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();
    try {
      const hdr = await withTimeout(
        new HDRLoader().loadAsync(`${import.meta.env.BASE_URL}assets/hdri/the_sky_is_on_fire_1k.hdr`),
        7000,
        'HDR environment timed out',
      );
      hdr.mapping = THREE.EquirectangularReflectionMapping;
      this.environmentTexture = pmrem.fromEquirectangular(hdr).texture;
      hdr.dispose();
      sceneEnvironment(this, this.environmentTexture);
      pmrem.dispose();
      return;
    } catch (error) {
      console.warn('HDR environment unavailable; using procedural fallback.', error);
    }

    const { canvas, ctx } = makeCanvas(1024, 512);
    const sky = ctx.createLinearGradient(0, 0, 0, 512);
    sky.addColorStop(0, '#241e53');
    sky.addColorStop(0.24, '#704a80');
    sky.addColorStop(0.46, '#e98479');
    sky.addColorStop(0.55, '#ffc48f');
    sky.addColorStop(0.58, '#e0b696');
    sky.addColorStop(0.72, '#7d6a68');
    sky.addColorStop(1, '#25242b');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 1024, 512);

    const sun = ctx.createRadialGradient(240, 232, 2, 240, 232, 94);
    sun.addColorStop(0, 'rgba(255,250,218,1)');
    sun.addColorStop(0.12, 'rgba(255,226,155,0.98)');
    sun.addColorStop(0.42, 'rgba(255,139,92,0.42)');
    sun.addColorStop(1, 'rgba(255,105,78,0)');
    ctx.fillStyle = sun;
    ctx.fillRect(100, 90, 300, 300);

    ctx.globalAlpha = 0.1;
    ctx.fillStyle = '#fff0dc';
    for (let i = 0; i < 26; i += 1) {
      const y = 190 + (i % 6) * 18 + Math.sin(i * 2.3) * 8;
      ctx.fillRect((i * 137) % 1024, y, 90 + (i % 4) * 65, 2 + (i % 3));
    }
    ctx.globalAlpha = 1;

    const texture = canvasTexture(canvas);
    texture.mapping = THREE.EquirectangularReflectionMapping;
    this.environmentTexture = pmrem.fromEquirectangular(texture).texture;
    sceneEnvironment(this, this.environmentTexture);
    texture.dispose();
    pmrem.dispose();
  }

  setupPostProcessing() {
    this.renderPipeline = new RenderPipeline({
      renderer: this.renderer,
      scene: this.scene,
      camera: this.camera,
      isMobile: this.isMobile,
      postDisabled: this.postDisabled,
      qualityManager: this.qualityManager,
    });
    // Keep the old public fields as aliases for diagnostics and the existing
    // regression harness while ownership lives in RenderPipeline.
    this.composer = this.renderPipeline.composer;
    this.renderPass = this.renderPipeline.renderPass;
    this.bloomPass = this.renderPipeline.bloomPass;
    this.cinematicGradePass = this.renderPipeline.cinematicGradePass;
  }

  async createWorld(onAssetProgress = null, characterPromise = Promise.resolve()) {
    initBlobShadowSystem(this.scene);
    this.city = await createRealCity(this.scene, this.renderer, { onProgress: onAssetProgress });
    this.navigation = new NavigationSystem(this.city.mapRoadSegments ?? []);
    this.effects = createVehicleEffects(this.scene);
    this.waterEdgeX = this.city.waterEdgeX;
    this.worldBounds = this.city.bounds;
    this.createContracts();
    this.walkingColliders = [...this.city.colliders, ...this.city.propColliders];
    this.drivingColliders = [...this.city.colliders, ...this.city.vehicleColliders, ...this.city.propColliders];
    // SAT against a concave OSM footprint can miss wall contacts. The convex
    // hull remains tight for normal buildings and guarantees that a drivable
    // vehicle can never resolve itself into a courtyard/indentation.
    for (const collider of this.city.colliders) {
      if (collider.polygon?.length >= 3) collider.drivingPolygon = convexHull2D(collider.polygon);
    }
    this.walkingColliderIndex = this.buildColliderIndex(this.walkingColliders);
    this.drivingColliderIndex = this.buildColliderIndex(this.drivingColliders);
    this.cameraColliderIndex = this.buildBoxIndex(this.city.collisionBoxes, 96);
    await characterPromise;
    this.player = createDetailedCharacter({
      ...PLAYER_CHARACTER_OPTIONS,
      appearance: this.playerAppearance,
      colorwayId: this.playerColorwayId,
    });
    this.player.position.copy(this.city.spawn);
    this.player.position.y = this.city.getGroundHeight(this.city.spawn.x, this.city.spawn.z);
    this.player.rotation.y = this.city.spawnYaw;
    this.scene.add(this.player);
    this.cameraYaw = this.city.spawnYaw;

    this.createVehicles();
    this.createPedestrians();
    this.createObjectiveMarker();
    this.createInteriorEntrances();
    this.createCombatEffects();
    this.createPickups();

    this.camera.position.set(this.player.position.x, 4.4, this.player.position.z + 7);
    this.cameraTarget.copy(this.player.position).add(new THREE.Vector3(0, 1.1, 0));
    this.camera.lookAt(this.cameraTarget);

    if (!this.touchMode) this.showSubtitle('<b>SOUTH BEACH · OCEAN DRIVE</b> · 18:42 · 气温 28°C', 5.5);

    // The skyline is entirely static. Bake its high-resolution shadows once and
    // use lightweight contact shadows for animated vehicles and pedestrians.
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.buildMinimapBase();
    this.environment.initialize();
  }

  snapRoadPoint(x, z) {
    let best = null;
    let bestDistanceSq = Infinity;
    for (const route of this.city.trafficRoutes ?? []) {
      const points = route.points;
      for (let i = 1; i < points.length; i += 1) {
        const a = points[i - 1];
        const b = points[i];
        const dx = b[0] - a[0];
        const dz = b[1] - a[1];
        const lengthSq = dx * dx + dz * dz || 1;
        const t = clamp(((x - a[0]) * dx + (z - a[1]) * dz) / lengthSq, 0, 1);
        const px = a[0] + dx * t;
        const pz = a[1] + dz * t;
        const distanceSq = (x - px) ** 2 + (z - pz) ** 2;
        if (distanceSq < bestDistanceSq) {
          bestDistanceSq = distanceSq;
          best = {
            x: px,
            z: pz,
            y: this.city.getGroundHeight(px, pz),
            road: route.name || 'OCEAN DRIVE',
          };
        }
      }
    }
    return best ?? {
      x,
      z,
      y: this.city.getGroundHeight(x, z),
      road: this.city.nearestStreet(x, z),
    };
  }

  createContracts() {
    this.contractIndex = 0;
    this.contracts = CONTRACT_SPECS.map((spec, index) => {
      const pickup = this.snapRoadPoint(spec.pickup[0], spec.pickup[1]);
      const dropoff = this.snapRoadPoint(spec.dropoff[0], spec.dropoff[1]);
      return {
        ...spec,
        index,
        pickup,
        dropoff,
        distance: Math.hypot(dropoff.x - pickup.x, dropoff.z - pickup.z),
      };
    });
  }

  buildColliderIndex(colliders, cellSize = 42) {
    const cells = new Map();
    for (const collider of colliders) {
      const minCellX = Math.floor(collider.minX / cellSize);
      const maxCellX = Math.floor(collider.maxX / cellSize);
      const minCellZ = Math.floor(collider.minZ / cellSize);
      const maxCellZ = Math.floor(collider.maxZ / cellSize);
      for (let cx = minCellX; cx <= maxCellX; cx += 1) {
        for (let cz = minCellZ; cz <= maxCellZ; cz += 1) {
          const key = `${cx}:${cz}`;
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push(collider);
        }
      }
    }
    return { cells, cellSize, stamp: 0 };
  }

  queryColliders(index, x, z, radius = 1.2) {
    if (!index) return this.walkingColliders;
    const cellSize = index.cellSize;
    const minX = Math.floor((x - radius) / cellSize);
    const maxX = Math.floor((x + radius) / cellSize);
    const minZ = Math.floor((z - radius) / cellSize);
    const maxZ = Math.floor((z + radius) / cellSize);
    const stamp = ++index.stamp;
    if (!this.colliderQueryResult) this.colliderQueryResult = [];
    const result = this.colliderQueryResult;
    result.length = 0;
    for (let cx = minX; cx <= maxX; cx += 1) {
      for (let cz = minZ; cz <= maxZ; cz += 1) {
        const cell = index.cells.get(`${cx}:${cz}`);
        if (!cell) continue;
        for (const collider of cell) {
          if (collider.__queryStamp === stamp) continue;
          collider.__queryStamp = stamp;
          result.push(collider);
        }
      }
    }
    return result;
  }

  vehicleWorldHits(car, x = car.position.x, z = car.position.z, yaw = car.rotation.y) {
    if (!car || !this.drivingColliderIndex) return [];
    const config = car.userData.vehicle.config;
    const halfWidth = config.width * 0.5;
    const halfLength = config.length * 0.5;
    const queryRadius = Math.hypot(halfWidth, halfLength) + 0.8;
    const hits = [];
    for (const collider of this.queryColliders(this.drivingColliderIndex, x, z, queryRadius)) {
      const polygon = collider.drivingPolygon ?? collider.polygon;
      const hit = polygon
        ? obbVsPolygon(x, z, halfWidth, halfLength, yaw, polygon)
        : obbVsAABB(x, z, halfWidth, halfLength, yaw, collider);
      if (hit) hits.push({ collider, hit });
    }
    return hits;
  }

  vehicleWorldOverlaps(car, x = car.position.x, z = car.position.z, yaw = car.rotation.y) {
    return this.vehicleWorldHits(car, x, z, yaw).length > 0;
  }

  resolveVehicleWorldOverlap(car, halfWidth, halfLength, maxIterations = 6) {
    let hit = false;
    let maxDepth = 0;
    let normalX = 0;
    let normalZ = 0;
    const queryRadius = Math.hypot(halfWidth, halfLength) + 0.8;
    for (let iteration = 0; iteration < maxIterations; iteration += 1) {
      let corrected = false;
      for (const collider of this.queryColliders(
        this.drivingColliderIndex,
        car.position.x,
        car.position.z,
        queryRadius,
      )) {
        const polygon = collider.drivingPolygon ?? collider.polygon;
        const contact = polygon
          ? obbVsPolygon(car.position.x, car.position.z, halfWidth, halfLength, car.rotation.y, polygon)
          : obbVsAABB(car.position.x, car.position.z, halfWidth, halfLength, car.rotation.y, collider);
        if (!contact) continue;
        corrected = true;
        hit = true;
        if (contact.depth >= maxDepth) {
          maxDepth = contact.depth;
          normalX = contact.normalX;
          normalZ = contact.normalZ;
        }
        const push = contact.depth + 0.025;
        car.position.x -= contact.normalX * push;
        car.position.z -= contact.normalZ * push;
      }
      if (!corrected) return { clear: true, hit, maxDepth, normalX, normalZ };
    }
    return { clear: false, hit, maxDepth, normalX, normalZ };
  }

  rememberVehicleSafePose(car) {
    if (!car || this.vehicleWorldOverlaps(car)) return false;
    car.userData.lastWorldSafePose = {
      x: car.position.x,
      z: car.position.z,
      yaw: car.rotation.y,
    };
    return true;
  }

  recoverVehicleFromWorld(car, halfWidth, halfLength, fallbackPose = null) {
    if (!car) return false;
    const candidates = [];
    if (car.userData.lastWorldSafePose) candidates.push(car.userData.lastWorldSafePose);
    if (fallbackPose) candidates.push(fallbackPose);
    const road = this.snapRoadPoint(car.position.x, car.position.z);
    if (road) candidates.push({ x: road.x, z: road.z, yaw: car.rotation.y });
    if (this.city.spawnCar) {
      candidates.push({ x: this.city.spawnCar.x, z: this.city.spawnCar.z, yaw: this.city.spawnCar.yaw ?? this.city.spawnYaw });
    }

    let recovered = null;
    for (const candidate of candidates) {
      if (!Number.isFinite(candidate.x) || !Number.isFinite(candidate.z) || !Number.isFinite(candidate.yaw)) continue;
      if (this.vehicleWorldOverlaps(car, candidate.x, candidate.z, candidate.yaw)) continue;
      recovered = candidate;
      break;
    }
    if (!recovered) return false;

    car.position.x = recovered.x;
    car.position.z = recovered.z;
    car.rotation.y = recovered.yaw;
    car.position.y = this.city.getGroundHeight(car.position.x, car.position.z);
    car.userData.vehicle.speed = 0;
    this.vehicleSpeed = 0;
    car.userData.worldCollisionRecoveries = (car.userData.worldCollisionRecoveries ?? 0) + 1;
    this.worldCollisionRecoveries = (this.worldCollisionRecoveries ?? 0) + 1;
    this.cameraShake = 0;
    this.cameraYaw = car.rotation.y;
    this.cameraTilt = 0.12;
    const target = new THREE.Vector3(car.position.x, car.position.y + 1.35, car.position.z);
    const distance = Math.max(6.4, this.cameraDistance + 1.1);
    const horizontal = distance * Math.cos(this.cameraTilt);
    const desired = new THREE.Vector3(
      target.x - Math.sin(this.cameraYaw) * horizontal,
      target.y + Math.sin(this.cameraTilt) * distance + 0.55,
      target.z - Math.cos(this.cameraYaw) * horizontal,
    );
    this.clipCameraToWorld(target, desired);
    desired.y = Math.max(desired.y, 0.72);
    this.camera.position.copy(desired);
    this.cameraTarget.copy(target);
    return true;
  }

  buildBoxIndex(boxes, cellSize = 96) {
    const cells = new Map();
    for (const box of boxes) {
      const minCellX = Math.floor(box.min.x / cellSize);
      const maxCellX = Math.floor(box.max.x / cellSize);
      const minCellZ = Math.floor(box.min.z / cellSize);
      const maxCellZ = Math.floor(box.max.z / cellSize);
      for (let cx = minCellX; cx <= maxCellX; cx += 1) {
        for (let cz = minCellZ; cz <= maxCellZ; cz += 1) {
          const key = `${cx}:${cz}`;
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push(box);
        }
      }
    }
    return { cells, cellSize, stamp: 0 };
  }

  queryBoxIndex(index, minX, minZ, maxX, maxZ) {
    if (!index) return this.city.collisionBoxes;
    const cellSize = index.cellSize;
    const minCellX = Math.floor(minX / cellSize);
    const maxCellX = Math.floor(maxX / cellSize);
    const minCellZ = Math.floor(minZ / cellSize);
    const maxCellZ = Math.floor(maxZ / cellSize);
    const stamp = ++index.stamp;
    if (!this.cameraBoxQueryResult) this.cameraBoxQueryResult = [];
    const result = this.cameraBoxQueryResult;
    result.length = 0;
    for (let cx = minCellX; cx <= maxCellX; cx += 1) {
      for (let cz = minCellZ; cz <= maxCellZ; cz += 1) {
        const cell = index.cells.get(`${cx}:${cz}`);
        if (!cell) continue;
        for (const box of cell) {
          if (box.__cameraQueryStamp === stamp) continue;
          box.__cameraQueryStamp = stamp;
          result.push(box);
        }
      }
    }
    return result;
  }

  createVehicles() {
    this.vehicleSerial = 0;
    const spawn = this.city.spawnCar ?? { x: this.city.spawn.x, z: this.city.spawn.z, yaw: this.city.spawnYaw };
    this.spawnCar = this.createCarAt('sedan', 0xb3253e, spawn.x, spawn.z, spawn.yaw);
    this.spawnCar.userData.parked = true;
    this.spawnCar.userData.traffic = false;

    const spawnPoint = this.city.spawn;
    // Curated curb vehicles make the two newly added classes discoverable
    // immediately instead of relying on a low random traffic roll.
    const curated = [
      ['motorcycle', spawnPoint.x + 5.35, spawnPoint.z - 36, Math.PI],
      ['truck', spawnPoint.x - 5.45, spawnPoint.z - 78, Math.PI],
    ];
    curated.forEach(([type, x, z, yaw]) => {
      const vehicle = this.createCarAt(type, type === 'motorcycle' ? 0xd24457 : 0xe5e0d5, x, z, yaw);
      vehicle.userData.parked = true;
      vehicle.userData.traffic = false;
    });
    // Three hand-authored street heroes sit on the opening Ocean Drive block,
    // where the player can inspect them before the first contract.
    const heroSpecs = [
      ['convertible', 0x8fd6c5, spawnPoint.x + 7.5, spawnPoint.z - 42, Math.PI, 'convertible', 'MARISOL 59'],
      ['muscle', 0x721f31, spawnPoint.x - 7.8, spawnPoint.z - 102, Math.PI, 'muscle', 'NIGHTFIRE S'],
      ['sports', 0xe3ad3c, spawnPoint.x + 7.7, spawnPoint.z - 142, Math.PI, 'sports', 'VICE GT'],
    ];
    for (const [type, color, x, z, yaw, style, label] of heroSpecs) {
      const car = this.createCarAt(type, color, x, z, yaw, false, { hero: style, label });
      car.userData.parked = true;
      car.userData.traffic = false;
      car.userData.vehicle.speed = 0;
      car.userData.hero = true;
    }

    const lotSpots = [...this.city.parkingSpots]
      .sort((a, b) => Math.hypot(a.x - spawnPoint.x, a.z - spawnPoint.z) - Math.hypot(b.x - spawnPoint.x, b.z - spawnPoint.z))
      .slice(0, 30);
    lotSpots.forEach((spot, i) => {
      const types = ['motorcycle', 'sedan', 'compact', 'truck', 'suv', 'sports', 'muscle', 'taxi', 'van', 'sedan', 'motorcycle', 'compact'];
      const type = types[(i + Math.floor(this.rng() * types.length)) % types.length];
      const car = this.createCarAt(type, choose(this.rng, CAR_COLORS), spot.x, spot.z, spot.yaw);
      car.userData.parked = true;
      car.userData.traffic = false;
      car.userData.vehicle.speed = 0;
      car.userData.parkingLot = true;
      car.userData.index = i;
    });

    const trafficRoutes = [...(this.city.trafficRoutes ?? [])].sort((a, b) => {
      const da = closestPathProgress(a.points, spawnPoint.x, spawnPoint.z).distance;
      const db = closestPathProgress(b.points, spawnPoint.x, spawnPoint.z).distance;
      return da - db;
    });
    for (let i = 0; i < 56 && trafficRoutes.length; i += 1) {
      const source = trafficRoutes[i % trafficRoutes.length];
      const points = i % 2 === 0 ? source.points : [...source.points].reverse();
      const length = pathLength(points);
      let progress = randRange(this.rng, 5, Math.max(6, length - 5));
      const sample = samplePath(points, progress);
      const nx = Math.cos(sample.yaw);
      const nz = -Math.sin(sample.yaw);
      const laneOffset = i % 4 < 2 ? 2.25 : -2.25;
      const x = sample.x - nx * laneOffset;
      const z = sample.z - nz * laneOffset;
      const type = i % 21 === 7
        ? 'motorcycle'
        : i % 17 === 11
          ? 'truck'
          : vehicleTypeForArea(x, z, this.rng);
      const car = this.createCarAt(type, choose(this.rng, CAR_COLORS), x, z, sample.yaw, true);
      car.userData.traffic = true;
      car.userData.parked = false;
      car.userData.route = {
        path: points,
        length,
        progress,
        direction: 1,
        laneOffset,
        speed: 7 + this.rng() * 6,
        currentSpeed: 7 + this.rng() * 6,
      };
      car.userData.vehicle.speed = car.userData.route.speed;
    }

    const policeA = this.city.spawnCar ?? { x: this.city.spawn.x, z: this.city.spawn.z };
    for (let i = 0; i < 3; i += 1) {
      const car = this.createCarAt('police', 0xe9edf2, policeA.x + (i ? 8 : -8), policeA.z - 95 - i * 32, Math.PI, true);
      car.userData.traffic = true;
      car.userData.police = true;
      car.userData.policeIndex = i;
      car.userData.vehicle.speed = 8;
      this.policeCars.push(car);
    }
  }

  createCarAt(type, color, x, z, yaw, driver = false, options = {}) {
    this.vehicleSerial += 1;
    const car = createVehicle(type, {
      color,
      driver,
      driverVariant: Math.floor(this.rng() * 6),
    });
    car.position.set(x, this.city.getGroundHeight(x, z), z);
    car.rotation.y = yaw;
    car.userData.vehicle.speed = 0;
    car.userData.vehicle.occupied = false;
    car.userData.vehicleId = options.vehicleId ?? `vh-${String(this.vehicleSerial).padStart(3, '0')}`;
    if (options.label) car.userData.vehicle.label = options.label;
    if (options.hero) upgradeHeroVehicle(car, options.hero);
    this.scene.add(car);
    this.vehicles.push(car);
    return car;
  }

  createPedestrians() {
    const routes = this.city.pedestrianRoutes ?? [];
    if (routes.length) {
      const sortedRoutes = routes.map((route) => {
        const closest = closestPathProgress(route.points, this.city.spawn.x, this.city.spawn.z);
        return { route, closest };
      }).sort((a, b) => a.closest.distance - b.closest.distance);
      for (let i = 0; i < 118; i += 1) {
        const source = i < 40
          ? sortedRoutes[i % Math.min(8, sortedRoutes.length)]
          : sortedRoutes[i % sortedRoutes.length];
        const route = source.route;
        const length = pathLength(route.points);
        const progress = i < 28
          ? clamp(source.closest.progress + randRange(this.rng, -32, 32), 1, length - 1)
          : randRange(this.rng, 3, Math.max(4, length - 3));
        const direction = this.rng() > 0.5 ? 1 : -1;
        const sample = samplePath(route.points, progress);
        const npc = createDetailedCharacter({
          seed: this.rng(),
          modular: true,
        });
        npc.position.set(sample.x + randRange(this.rng, -0.7, 0.7), this.city.getGroundHeight(sample.x, sample.z), sample.z + randRange(this.rng, -0.7, 0.7));
        npc.rotation.y = sample.yaw + (direction < 0 ? Math.PI : 0);
        npc.userData.route = {
          path: route.points,
          length,
          progress,
          direction,
          crossing: Boolean(route.crossing),
          signalAxis: route.signalAxis,
          intersection: route.intersection,
        };
        npc.userData.walkSpeed = 0.9 + this.rng() * 0.68;
        npc.userData.phase = this.rng() * 10;
        npc.userData.health = 100;
        npc.userData.dead = false;
        this.scene.add(npc);
        this.pedestrians.push(npc);
      }
      const streetCrowd = [
        [this.city.spawn.x + 8.4, this.city.spawn.z - 12, -1],
        [this.city.spawn.x + 8.1, this.city.spawn.z - 30, 1],
        [this.city.spawn.x - 7.9, this.city.spawn.z - 19, -1],
        [this.city.spawn.x - 8.4, this.city.spawn.z - 42, 1],
        [this.city.spawn.x + 8.6, this.city.spawn.z - 53, -1],
        [this.city.spawn.x - 9.6, this.city.spawn.z - 68, 1],
        [this.city.spawn.x + 10.2, this.city.spawn.z - 83, -1],
        [this.city.spawn.x - 7.4, this.city.spawn.z - 106, 1],
        [this.city.spawn.x + 8.8, this.city.spawn.z - 127, -1],
        [this.city.spawn.x - 8.8, this.city.spawn.z - 151, 1],
        [this.city.spawn.x + 7.6, this.city.spawn.z - 176, -1],
        [this.city.spawn.x - 9.2, this.city.spawn.z - 203, 1],
        [this.city.spawn.x + 9.4, this.city.spawn.z - 231, -1],
        [this.city.spawn.x - 7.7, this.city.spawn.z - 258, 1],
        [this.city.spawn.x + 8.2, this.city.spawn.z - 286, -1],
        [this.city.spawn.x + 11.2, this.city.spawn.z - 56, -1],
        [this.city.spawn.x - 11.0, this.city.spawn.z - 92, 1],
        [this.city.spawn.x + 10.4, this.city.spawn.z - 164, -1],
      ];
      streetCrowd.forEach(([x, z, direction], index) => {
        const sideOffset = Math.sign(x - this.city.spawn.x) || 1;
        x = this.city.spawn.x + sideOffset * (10.7 + (index % 3) * 0.38);
        const path = [[x, this.city.spawn.z + 35], [x, this.city.spawn.z - 120]];
        const stationary = index % 4 === 3;
        const npc = createDetailedCharacter({
          seed: 0.12 + index * 0.19,
          modular: true,
          idleStyle: stationary ? (index % 2 ? 'phone' : 'lookout') : 'natural',
        });
        npc.position.set(x, this.city.getGroundHeight(x, z), z);
        npc.rotation.y = direction > 0 ? Math.PI : 0;
        if (!stationary) {
          npc.userData.route = {
            path,
            length: pathLength(path),
            progress: this.city.spawn.z + 35 - z,
            direction,
          };
          npc.userData.walkSpeed = 0.85 + index * 0.075;
        }
        npc.userData.phase = index * 1.7;
        npc.userData.health = 100;
        npc.userData.dead = false;
        npc.userData.behavior = {
          pauseTimer: stationary ? 999 : 0,
          nextPauseAt: this.elapsed + 5 + index * 1.4,
          scanPhase: index * 1.6,
        };
        this.scene.add(npc);
        this.pedestrians.push(npc);
      });
      return;
    }

    const walkable = this.city.blocks.filter((block) => !block.park);
    for (let i = 0; i < 26; i += 1) {
      const block = walkable[Math.floor(this.rng() * walkable.length)];
      const cx = (block.minX + block.maxX) / 2;
      const cz = (block.minZ + block.maxZ) / 2;
      const half = 34;
      const points = [
        new THREE.Vector3(cx - half, 0, cz - half),
        new THREE.Vector3(cx + half, 0, cz - half),
        new THREE.Vector3(cx + half, 0, cz + half),
        new THREE.Vector3(cx - half, 0, cz + half),
      ];
      const npc = createDetailedCharacter({ seed: this.rng(), modular: true });
      const start = Math.floor(this.rng() * 4);
      const point = points[start];
      npc.position.set(point.x + randRange(this.rng, -1.5, 1.5), 0.25, point.z + randRange(this.rng, -1.5, 1.5));
      npc.rotation.y = this.rng() * Math.PI * 2;
      npc.userData.route = { points, index: (start + 1) % 4 };
      npc.userData.walkSpeed = 0.9 + this.rng() * 0.75;
      npc.userData.phase = this.rng() * 10;
      this.scene.add(npc);
      this.pedestrians.push(npc);
    }
  }

  createObjectiveMarker() {
    const group = new THREE.Group();
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffc85a,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0xffb93d,
      transparent: true,
      opacity: 0.07,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.26, 0.045, 8, 42), ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.23;
    // A slim locator beam reads as guidance without washing out the vehicle
    // underneath it like the previous wide additive cone.
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.24, 3.0, 12, 1, true), beamMat);
    beam.position.y = 1.55;
    const diamond = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.28, 0),
      new THREE.MeshStandardMaterial({ color: 0xffcf75, emissive: 0xff9d32, emissiveIntensity: 3 }),
    );
    diamond.position.y = 3.12;
    group.add(ring, beam, diamond);
    group.userData = { ring, beam, diamond };
    this.scene.add(group);
    this.objectiveMarker = group;
    this.setObjectiveState('steal');
  }

  createInteriorEntrances() {
    const errors = validateInteriorCatalog();
    if (errors.length) console.warn('Interior content validation failed.', errors);
    this.worldInteriorMarkers = [];
    for (const interior of INTERIORS) {
      const group = new THREE.Group();
      group.name = `InteriorEntrance:${interior.id}`;
      group.userData.interiorId = interior.id;
      const ground = this.city.getGroundHeight(interior.entry.x, interior.entry.z);
      group.position.set(interior.entry.x, ground + 0.025, interior.entry.z);

      const accent = new THREE.Color(interior.accent);
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(1.0, 0.035, 7, 32),
        new THREE.MeshBasicMaterial({
          color: accent,
          transparent: true,
          opacity: 0.78,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      ring.rotation.x = Math.PI / 2;
      group.add(ring);

      const post = new THREE.Mesh(
        new THREE.BoxGeometry(0.08, 2.2, 0.08),
        new THREE.MeshStandardMaterial({ color: 0x171a21, emissive: accent, emissiveIntensity: 0.38, roughness: 0.4 }),
      );
      post.position.set(-0.48, 1.1, 0);
      const lintel = new THREE.Mesh(
        new THREE.BoxGeometry(1.35, 0.08, 0.1),
        post.material,
      );
      lintel.position.set(0, 2.18, 0);
      group.add(post, lintel);

      const labelCanvas = makeCanvas(512, 72);
      labelCanvas.ctx.fillStyle = 'rgba(7,7,12,0.82)';
      labelCanvas.ctx.fillRect(0, 0, 512, 72);
      labelCanvas.ctx.strokeStyle = interior.accent;
      labelCanvas.ctx.lineWidth = 3;
      labelCanvas.ctx.strokeRect(2, 2, 508, 68);
      labelCanvas.ctx.fillStyle = interior.accent;
      labelCanvas.ctx.font = '700 22px "Arial Narrow", sans-serif';
      labelCanvas.ctx.letterSpacing = '4px';
      labelCanvas.ctx.fillText(`${interior.label.toUpperCase()}  /  ${interior.name}`, 22, 31);
      labelCanvas.ctx.fillStyle = 'rgba(255,245,232,0.55)';
      labelCanvas.ctx.font = '600 14px monospace';
      labelCanvas.ctx.fillText('按 E 进入 · ENTER', 22, 55);
      const labelTexture = canvasTexture(labelCanvas.canvas);
      const label = new THREE.Mesh(
        new THREE.PlaneGeometry(3.2, 0.45),
        new THREE.MeshBasicMaterial({ map: labelTexture, transparent: true, depthWrite: false, side: THREE.DoubleSide }),
      );
      label.position.set(0, 2.55, 0);
      const toPlayer = Math.atan2(this.city.spawn.x - interior.entry.x, this.city.spawn.z - interior.entry.z);
      label.rotation.y = toPlayer;
      group.add(label);

      this.scene.add(group);
      this.worldInteriorMarkers.push({ group, ring, interior });
    }
  }

  updateInteriorMarkers() {
    for (const marker of this.worldInteriorMarkers) {
      const pulse = 1 + Math.sin(this.elapsed * 2.4 + marker.interior.entry.z * 0.02) * 0.07;
      marker.ring.scale.setScalar(pulse);
      marker.ring.material.opacity = 0.52 + Math.sin(this.elapsed * 2.4) * 0.18;
    }
  }

  createCombatEffects() {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(6), 3));
    const material = new THREE.LineBasicMaterial({
      color: 0xffd78a,
      transparent: true,
      opacity: 0.82,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.tracer = new THREE.Line(geometry, material);
    this.tracer.frustumCulled = false;
    this.tracer.visible = false;
    this.tracerTimer = 0;
    this.muzzleFlashTimer = 0;
    this.scene.add(this.tracer);
    const policeGeometry = new THREE.BufferGeometry();
    policeGeometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(6), 3));
    this.policeTracer = new THREE.Line(policeGeometry, new THREE.LineBasicMaterial({
      color: 0xff365d,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }));
    this.policeTracer.frustumCulled = false;
    this.policeTracer.visible = false;
    this.policeTracerTimer = 0;
    this.scene.add(this.policeTracer);
  }

  createPickups() {
    const pickupMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.46,
      metalness: 0.18,
    });
    const ringColors = { health: 0x58efb4, armor: 0x61b9ff, ammo: 0xffc85a };
    const spawn = this.city.spawn;
    const definitions = [
      ['ammo', spawn.x + 5.2, spawn.z - 8],
      ['health', spawn.x - 7.5, spawn.z - 25],
      ['armor', spawn.x + 8.5, spawn.z - 43],
      ['ammo', spawn.x - 4.5, spawn.z - 67],
      ['health', spawn.x + 11, spawn.z - 96],
      ['armor', spawn.x - 10, spawn.z - 132],
    ];
    for (const [type, x, z] of definitions) {
      const group = new THREE.Group();
      const visual = new THREE.Group();
      const add = (geometry, color, position, rotation = null) => {
        const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, roughness: 0.5 }));
        mesh.position.set(position[0], position[1], position[2]);
        if (rotation) mesh.rotation.set(rotation[0], rotation[1], rotation[2]);
        visual.add(mesh);
      };
      if (type === 'health') {
        add(new THREE.BoxGeometry(0.42, 0.24, 0.3), 0xf1eee7, [0, 0, 0]);
        add(new THREE.BoxGeometry(0.22, 0.035, 0.04), 0xe33b50, [0, 0.13, 0]);
        add(new THREE.BoxGeometry(0.055, 0.035, 0.24), 0xe33b50, [0, 0.13, 0]);
      } else if (type === 'armor') {
        add(new THREE.BoxGeometry(0.36, 0.4, 0.16), 0x315e83, [0, 0, 0]);
        add(new THREE.BoxGeometry(0.52, 0.12, 0.18), 0x3f7ca8, [0, 0.14, 0]);
        add(new THREE.BoxGeometry(0.28, 0.06, 0.18), 0x82bde0, [0, -0.12, 0]);
      } else {
        add(new THREE.BoxGeometry(0.42, 0.24, 0.3), 0x576348, [0, 0, 0]);
        for (let i = -1; i <= 1; i += 1) {
          add(new THREE.CylinderGeometry(0.025, 0.025, 0.24, 8), 0xe6b951, [i * 0.09, 0.15, 0], [Math.PI / 2, 0, 0]);
        }
      }
      mergeDirectMeshes(visual, { vertexColors: true, material: pickupMaterial });
      group.add(visual);
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.42, 0.018, 6, 28),
        new THREE.MeshBasicMaterial({
          color: ringColors[type],
          transparent: true,
          opacity: 0.7,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.y = -0.28;
      ring.userData.noMerge = true;
      group.add(ring);
      const ground = this.city.getGroundHeight(x, z);
      group.position.set(x, ground + 0.62, z);
      group.userData.pickup = { type, baseY: ground + 0.62, active: true, respawnAt: 0, visual, ring };
      this.scene.add(group);
      this.pickups.push(group);
    }
  }

  updatePickups(dt) {
    const player = this.player;
    for (const pickup of this.pickups) {
      const data = pickup.userData.pickup;
      if (!data.active) {
        if (this.elapsed >= data.respawnAt) {
          data.active = true;
          pickup.visible = true;
        } else {
          continue;
        }
      }
      pickup.position.y = data.baseY + Math.sin(this.elapsed * 2.2 + pickup.position.x * 0.07) * 0.075;
      data.visual.rotation.y += dt * 1.25;
      data.ring.rotation.z -= dt * 0.65;
      if (this.mode !== 'foot') continue;
      const dx = player.position.x - pickup.position.x;
      const dz = player.position.z - pickup.position.z;
      if (dx * dx + dz * dz > 1.45 * 1.45) continue;
      if (data.type === 'health') {
        this.health = clamp(this.health + 35, 0, 100);
        this.toast('<b>医疗包</b> · 生命值 +35');
      } else if (data.type === 'armor') {
        this.armor = clamp(this.armor + 35, 0, 100);
        this.toast('<b>防弹衣</b> · 护甲 +35');
      } else {
        this.weapon.reserve = Math.min(999, this.weapon.reserve + 24);
        this.toast('<b>弹药箱</b> · 备弹 +24');
      }
      this.updateHud();
      this.updateWeaponHud();
      this.audio.tone(560, 0.08, 'triangle', 0.025);
      data.active = false;
      data.respawnAt = this.elapsed + 32;
      pickup.visible = false;
    }
  }

  updateWeaponHud() {
    const weapon = this.weapon;
    this.ui['weapon-name'].textContent = weapon.name;
    this.ui['ammo-clip'].textContent = String(weapon.ammo);
    this.ui['ammo-reserve'].textContent = String(weapon.reserve);
    this.ui['weapon-hud'].classList.toggle('reloading', weapon.reloading > 0);
    if (this.ui['weapon-button']) this.ui['weapon-button'].textContent = `武器：${this.weaponId === 'smg' ? 'SMG' : '手枪'}`;
    if (this.touchMode) this.updateTouchHud();
  }

  setWeaponEquipped(equipped) {
    if (equipped && this.mode === 'vehicle') {
      this.toast('先下车再拔枪');
      return;
    }
    this.weapon.equipped = Boolean(equipped);
    if (!this.weapon.equipped) {
      this.weapon.reloading = 0;
      cancelCharacterAction(this.player, 0.08);
    }
    this.syncWeaponVisual();
    this.ui['weapon-hud'].classList.toggle('visible', this.weapon.equipped && this.mode === 'foot');
    this.ui.reticle.classList.toggle('armed', this.weapon.equipped && this.mode === 'foot');
    this.updateWeaponHud();
    this.updateTouchHud();
    this.audio.tone(this.weapon.equipped ? 440 : 220, 0.06, 'triangle', 0.025);
  }

  toggleWeapon() {
    if (!this.started || this.paused) return;
    this.setWeaponEquipped(!this.weapon.equipped);
    if (this.weapon.equipped) this.toast(`<b>${this.weapon.name}</b> · 已拔枪`);
  }

  syncWeaponVisual() {
    const rig = this.player?.userData.rig;
    const weaponRig = rig?.weapon;
    if (!weaponRig) return;
    for (const [id, variant] of Object.entries(weaponRig.variants ?? {})) {
      variant.visible = id === this.weaponId;
    }
    weaponRig.flash = weaponRig.flashes?.[this.weaponId] ?? weaponRig.flash;
    weaponRig.group.visible = this.weapon.equipped;
  }

  cycleWeapon() {
    if (!this.started || this.carjackState) return;
    const equipped = this.weapon.equipped;
    this.weapon.equipped = false;
    this.weapon.reloading = 0;
    this.weapon.cooldown = 0;
    this.weaponId = this.weaponId === 'pistol' ? 'smg' : 'pistol';
    this.weapon = this.weapons[this.weaponId];
    this.weapon.equipped = equipped;
    this.syncWeaponVisual();
    this.updateWeaponHud();
    this.updateTouchHud();
    this.audio.tone(this.weaponId === 'smg' ? 360 : 300, 0.055, 'triangle', 0.018);
    this.toast(`武器：<b>${this.weapon.name}</b>`);
  }

  jump() {
    if (!this.started || this.paused || this.mode !== 'foot' || this.carjackState || !this.onGround) return;
    this.crouching = false;
    this.verticalVelocity = 6.2;
    this.onGround = false;
  }

  toggleCrouch() {
    if (!this.started || this.paused || this.mode !== 'foot' || this.carjackState) return;
    this.crouching = !this.crouching;
    this.updateCoverState();
    this.updateTouchHud();
    this.audio.tone(this.crouching ? 190 : 260, 0.055, 'triangle', 0.018);
    this.toast(this.crouching ? '<b>潜行</b> · 蹲伏移动' : '<b>起身</b> · 恢复正常移动');
  }

  setCoverState(active) {
    const next = Boolean(active);
    if (this.inCover === next) return;
    this.inCover = next;
    if (this.ui['cover-state']) this.ui['cover-state'].hidden = !next;
    if (next) this.haptic(7);
  }

  updateCoverState() {
    if (!this.crouching || this.mode !== 'foot' || this.carjackState) {
      this.setCoverState(false);
      return;
    }
    let covered = false;
    for (const collider of this.queryColliders(this.walkingColliderIndex, this.player.position.x, this.player.position.z, 1.3)) {
      const hit = collider.polygon
        ? circleVsPolygon(this.player.position, 0.92, collider.polygon)
        : circleVsAABB(this.player.position, 0.92, collider);
      if (hit) {
        covered = true;
        break;
      }
    }
    this.setCoverState(covered);
  }

  melee() {
    if (!this.started || this.paused || this.mode !== 'foot' || this.carjackState || this.meleeCooldown > 0) return;
    this.meleeCooldown = 0.44;
    this.meleeAlternate = !this.meleeAlternate;
    const action = this.meleeAlternate ? 'PunchJab' : 'PunchCross';
    playCharacterAction(this.player, action, { fade: 0.035, timeScale: this.crouching ? 1.08 : 1.24 });
    this.cameraShake = Math.max(this.cameraShake, 0.028);
    this.player.rotation.y = this.cameraYaw;

    const forwardX = Math.sin(this.player.rotation.y);
    const forwardZ = Math.cos(this.player.rotation.y);
    let target = null;
    let bestScore = -Infinity;
    for (const npc of this.pedestrians) {
      if (!npc.visible || npc.userData.dead || npc.userData.removed) continue;
      const dx = npc.position.x - this.player.position.x;
      const dz = npc.position.z - this.player.position.z;
      const distance = Math.hypot(dx, dz);
      if (distance > 1.95 || distance < 0.01) continue;
      const facing = (dx * forwardX + dz * forwardZ) / distance;
      if (facing < 0.24) continue;
      const score = facing * 2.2 - distance * 0.45;
      if (score > bestScore) {
        bestScore = score;
        target = npc;
      }
    }

    if (target) {
      const impulse = new THREE.Vector3(target.position.x - this.player.position.x, 0, target.position.z - this.player.position.z)
        .normalize()
        .multiplyScalar(this.crouching ? 1.8 : 3.1);
      this.effects?.emitImpact(new THREE.Vector3(target.position.x, target.position.y + 1.15, target.position.z), impulse.clone().negate(), 0xd08072, 7);
      this.damagePedestrian(target, target.userData.health <= 65 ? 90 : 48, 'melee', impulse);
      this.cameraShake = Math.max(this.cameraShake, 0.065);
      this.reportCrime(1, target.position, { witnessRange: 38, policeRange: 72, silent: true });
    }
    this.audio.punch(Boolean(target));
  }

  damageVehicle(car, amount, source = 'impact', point = null) {
    const data = car?.userData?.vehicle;
    if (!data || data.destroyed || amount <= 0) return;
    if (source === 'impact') {
      // Collision durability is event-based: 15 hard hits for ordinary cars,
      // 30 for the hauler and 10 for the motorcycle. High-speed impacts still
      // produce stronger particles, shake and knockback without one-shotting.
      const limit = data.collisionLimit ?? 15;
      data.collisionHits = Math.min(limit, (data.collisionHits ?? 0) + 1);
      data.health = clamp(data.health - 100 / limit, 0, 100);
      if (car === this.playerCar && this.elapsed - (data.lastImpactToastAt ?? -Infinity) > 0.55) {
        data.lastImpactToastAt = this.elapsed;
        this.haptic(18);
        this.toast(`撞击 · 车况 ${Math.round(data.health)}% · ${Math.min(data.collisionHits, limit)}/${limit}`);
      }
    } else {
      data.health = clamp(data.health - amount, 0, 100);
    }
    if (point && amount > 2.5) {
      this.effects?.emitImpact(point, source === 'gun' ? this.cameraDirection.clone().negate() : null, 0xffbd6a, source === 'gun' ? 5 : 10);
    }
    if (data.health < 58 && this.elapsed >= (data.nextSmokeAt ?? 0)) {
      const smokePoint = new THREE.Vector3(car.position.x, car.position.y + 0.72, car.position.z);
      this.effects?.emitSmoke(smokePoint, 0.8, 1);
      data.nextSmokeAt = this.elapsed + 0.34;
    }
    if (data.health <= 0 && !data.burning) {
      data.burning = true;
      data.burnTimer = 2.9;
      data.nextBurnEffect = 0;
      data.speed = 0;
      if (data.driver) data.driver.visible = false;
      this.audio.tone(86, 0.18, 'sawtooth', 0.035);
      if (car === this.playerCar) {
        this.showSubtitle('<b>车辆起火</b> · 立刻按 E 下车！', 2.2);
        this.toast('<b>警告</b> · 引擎失效，车辆即将爆炸');
      }
    }
  }

  updateVehicleDamage(dt) {
    if (!this.effects) return;
    const focus = this.mode === 'vehicle' && this.playerCar ? this.playerCar.position : this.player.position;
    for (const car of this.vehicles) {
      const data = car.userData.vehicle;
      if (!data) continue;
      const nearFocus = car === this.playerCar || car.position.distanceToSquared(focus) < 145 * 145;
      if (data.destroyed) {
        if (!nearFocus) continue;
        if (this.elapsed < (data.wreckSmokeUntil ?? 0) && this.elapsed >= (data.nextWreckSmokeAt ?? 0)) {
          const smokeScale = car === this.playerCar ? 1.0 : 0.78;
          this.effects.emitSmoke(this.temp.v3.set(car.position.x, car.position.y + 0.52, car.position.z), smokeScale, 1);
          data.nextWreckSmokeAt = this.elapsed + 0.4;
        }
        continue;
      }
      if (!nearFocus) continue;
      if (data.burning) {
        data.burnTimer -= dt;
        data.nextBurnEffect = (data.nextBurnEffect ?? 0) - dt;
        if (data.nextBurnEffect <= 0) {
          this.effects.emitBurning(this.temp.v3.set(car.position.x, car.position.y + 0.55, car.position.z), car === this.playerCar ? 1.15 : 1);
          data.nextBurnEffect = 0.055;
        }
        data.bodyRoot.rotation.z += Math.sin(this.elapsed * 31 + car.position.x) * 0.0016;
        if (data.burnTimer <= 0) this.explodeVehicle(car);
      } else if (data.health < 48 && this.elapsed >= (data.nextSmokeAt ?? 0)) {
        this.effects.emitSmoke(this.temp.v3.set(car.position.x, car.position.y + 0.72, car.position.z), 0.72, 1);
        data.nextSmokeAt = this.elapsed + 0.4;
      }
    }
  }

  explodeVehicle(car) {
    const data = car.userData.vehicle;
    if (!data || data.destroyed) return;
    data.destroyed = true;
    data.burning = false;
    data.health = 0;
    data.speed = 0;
    data.chasing = false;
    car.userData.traffic = false;
    car.userData.route = null;
    if (data.driver) data.driver.visible = false;
    if (data.emergencyLights) {
      data.emergencyLights.red.material.emissiveIntensity = 0;
      data.emergencyLights.blue.material.emissiveIntensity = 0;
    }
    const ground = this.city.getGroundHeight(car.position.x, car.position.z);
    const origin = car.position.clone();
    this.effects?.explosion(origin, ground);
    this.audio.explosion();
    this.cameraShake = Math.max(this.cameraShake, 1.15);
    this.damageFlash = Math.max(this.damageFlash, 0.9);
    data.bodyRoot.rotation.z += (Math.random() - 0.5) * 0.16;
    data.bodyRoot.rotation.x += (Math.random() - 0.5) * 0.08;
    data.bodyRoot.position.y -= 0.12;
    data.bodyRoot.scale.y *= 0.9;
    data.bodyRoot.traverse((child) => {
      if (!child.isMesh) return;
      const material = Array.isArray(child.material) ? child.material[0] : child.material;
      if (material?.transparent) child.visible = false;
      else child.material = BURNT_VEHICLE_MATERIAL;
    });
    data.wreckSmokeUntil = this.elapsed + 16;
    data.nextWreckSmokeAt = this.elapsed;

    const damageOrigin = origin.clone();
    for (const npc of this.pedestrians) {
      if (!npc.visible || npc.userData.dead || npc.userData.removed) continue;
      const dx = npc.position.x - damageOrigin.x;
      const dz = npc.position.z - damageOrigin.z;
      const distance = Math.hypot(dx, dz);
      if (distance > 8.5) continue;
      const impulse = new THREE.Vector3(dx, 0, dz).normalize().multiplyScalar(8 - distance * 0.45);
      this.damagePedestrian(npc, 280 - distance * 12, 'explosion', impulse);
    }

    for (const other of this.vehicles) {
      if (other === car || other.userData.vehicle.destroyed) continue;
      const dx = other.position.x - damageOrigin.x;
      const dz = other.position.z - damageOrigin.z;
      const distance = Math.hypot(dx, dz);
      if (distance > 10.5) continue;
      const impactPoint = new THREE.Vector3(
        other.position.x,
        other.position.y + 0.7,
        other.position.z,
      );
      this.damageVehicle(other, (1 - distance / 10.5) * 120, 'explosion', impactPoint);
    }

    const playerPoint = this.mode === 'vehicle' && this.playerCar ? this.playerCar.position : this.player.position;
    const playerDistance = playerPoint.distanceTo(damageOrigin);
    if (playerDistance < 14) {
      this.health = clamp(this.health - (1 - playerDistance / 14) * 88, 0, 100);
      this.showDamageDirection(damageOrigin);
      this.cameraShake = Math.max(this.cameraShake, 1.5);
      this.damageFlash = 1;
      if (this.health <= 0) {
        this.respawn('WASTED');
        return;
      }
      if (car === this.playerCar) {
        this.exitVehicle();
        this.showSubtitle('<b>车辆报废</b> · 下次记得早点跳车。', 2.8);
      }
    }
    if (car === this.spawnCar && this.objectiveState === 'steal') this.setObjectiveState('steal');
  }

  startReload() {
    const weapon = this.weapon;
    if (!this.started || this.paused || this.mode !== 'foot' || !weapon.equipped) return;
    if (weapon.reloading > 0 || weapon.ammo >= weapon.magazineSize || weapon.reserve <= 0) return;
    const duration = playCharacterAction(this.player, 'Reload', { fade: 0.1, timeScale: 1.2 });
    weapon.reloading = duration || weapon.reloadDuration || 1.05;
    this.updateWeaponHud();
    this.audio.tone(170, 0.08, 'square', 0.02);
  }

  updateWeapon(dt) {
    const weapon = this.weapon;
    weapon.cooldown = Math.max(0, weapon.cooldown - dt);
    if (weapon.reloading > 0) {
      weapon.reloading -= dt;
      if (weapon.reloading <= 0) {
        weapon.reloading = 0;
        const load = Math.min(weapon.magazineSize - weapon.ammo, weapon.reserve);
        weapon.ammo += load;
        weapon.reserve -= load;
        this.updateWeaponHud();
        this.audio.tone(320, 0.06, 'triangle', 0.02);
      }
    }
    const rig = this.player?.userData.rig;
    if (rig?.weapon?.flash) {
      this.muzzleFlashTimer = Math.max(0, this.muzzleFlashTimer - dt);
      rig.weapon.flash.visible = this.muzzleFlashTimer > 0;
    }
    if (this.tracerTimer > 0) {
      this.tracerTimer -= dt;
      if (this.tracerTimer <= 0) this.tracer.visible = false;
    }
    if (this.policeTracerTimer > 0) {
      this.policeTracerTimer -= dt;
      if (this.policeTracerTimer <= 0) this.policeTracer.visible = false;
    }
  }

  findShootTarget(origin, direction, maxDistance = 58) {
    let best = null;
    let bestAlong = maxDistance;
    const originToTarget = new THREE.Vector3();
    const hitPoint = new THREE.Vector3();
    const shotRay = new THREE.Ray(origin, direction);
    for (const npc of this.pedestrians) {
      if (!npc.visible || npc.userData.dead || npc.userData.removed) continue;
      originToTarget.set(npc.position.x, npc.position.y + 0.98, npc.position.z).sub(origin);
      const along = originToTarget.dot(direction);
      if (along < 1.1 || along >= bestAlong) continue;
      const perpendicularSq = originToTarget.lengthSq() - along * along;
      const radius = 0.44 + along * 0.009;
      if (perpendicularSq > radius * radius) continue;
      let blocked = false;
      for (const box of this.city.collisionBoxes) {
        const hit = shotRay.intersectBox(box, hitPoint);
        if (hit && hit.distanceTo(origin) < along - 0.45) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      best = npc;
      bestAlong = along;
    }
    return best;
  }

  findVehicleShotTarget(origin, direction, maxDistance = 58) {
    let best = null;
    let bestAlong = maxDistance;
    const center = new THREE.Vector3();
    const shotRay = new THREE.Ray(origin, direction);
    const hitPoint = new THREE.Vector3();
    for (const car of this.vehicles) {
      if (!car.visible || car === this.playerCar || car.userData.vehicle.destroyed) continue;
      center.set(car.position.x, car.position.y + 0.68, car.position.z);
      const delta = center.clone().sub(origin);
      const along = delta.dot(direction);
      if (along < 1.2 || along >= bestAlong) continue;
      const radius = Math.max(car.userData.vehicle.config.width, car.userData.vehicle.config.length * 0.72) * 0.5;
      if (shotRay.distanceSqToPoint(center) > radius * radius) continue;
      let blocked = false;
      for (const box of this.city.collisionBoxes) {
        const hit = shotRay.intersectBox(box, hitPoint);
        if (hit && hit.distanceTo(origin) < along - 0.35) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      best = { car, point: origin.clone().addScaledVector(direction, along) };
      bestAlong = along;
    }
    return best;
  }

  shotObstacleDistance(origin, direction, maxDistance = 58) {
    let nearest = maxDistance;
    const shotRay = new THREE.Ray(origin, direction);
    const hitPoint = new THREE.Vector3();
    for (const box of this.city.collisionBoxes) {
      const hit = shotRay.intersectBox(box, hitPoint);
      if (!hit) continue;
      nearest = Math.min(nearest, hit.distanceTo(origin));
    }
    for (const car of this.vehicles) {
      if (!car.visible || car === this.playerCar) continue;
      const center = new THREE.Vector3(car.position.x, car.position.y + 0.68, car.position.z);
      const along = center.clone().sub(origin).dot(direction);
      if (along <= 0 || along >= nearest) continue;
      const radius = Math.max(car.userData.vehicle.config.width, car.userData.vehicle.config.length * 0.82) * 0.5;
      if (shotRay.distanceSqToPoint(center) < radius * radius) nearest = along;
    }
    return nearest;
  }

  fireWeapon() {
    if (!this.started || this.paused || this.mode !== 'foot' || this.carjackState) return;
    const weapon = this.weapon;
    if (!weapon.equipped || weapon.cooldown > 0 || weapon.reloading > 0) return;
    if (weapon.ammo <= 0) {
      this.startReload();
      return;
    }
    weapon.ammo -= 1;
    weapon.cooldown = weapon.fireInterval;
    playCharacterAction(this.player, 'Shoot', { fade: 0.025, timeScale: 2.1 });
    this.updateWeaponHud();
    this.audio.gunshot();
    this.cameraShake = Math.max(this.cameraShake, 0.055);
    this.cameraPitch = clamp(this.cameraPitch + 0.015, 0.04, 0.72);
    this.muzzleFlashTimer = weapon.id === 'smg' ? 0.038 : 0.055;
    this.reportCrime(1, this.player.position, { witnessRange: 34, policeRange: 72, silent: true });

    for (const npc of this.pedestrians) {
      if (!npc.visible || npc.userData.dead || npc.userData.removed) continue;
      const dx = npc.position.x - this.player.position.x;
      const dz = npc.position.z - this.player.position.z;
      if (dx * dx + dz * dz > 22 * 22) continue;
      const direction = new THREE.Vector3(dx, 0, dz);
      if (direction.lengthSq() < 0.01) direction.set(0, 0, 1);
      npc.userData.flee = { timer: 3.8, direction: direction.normalize() };
    }

    const origin = this.camera.position;
    const direction = this.camera.getWorldDirection(this.cameraDirection).normalize();
    const target = this.findShootTarget(origin, direction);
    const vehicleTarget = this.findVehicleShotTarget(origin, direction);
    const muzzle = this.temp.v1;
    const rig = this.player.userData.rig;
    if (rig?.weapon?.flash) rig.weapon.flash.getWorldPosition(muzzle);
    else muzzle.copy(this.player.position).add(new THREE.Vector3(0, 1.25, 0));
    const end = this.temp.v2;
    const targetDistance = target
      ? Math.hypot(target.position.x - origin.x, target.position.y + 1 - origin.y, target.position.z - origin.z)
      : Infinity;
    const vehicleDistance = vehicleTarget ? vehicleTarget.point.distanceTo(origin) : Infinity;
    if (vehicleTarget && vehicleDistance < targetDistance) {
      end.copy(vehicleTarget.point);
      this.damageVehicle(vehicleTarget.car, weapon.vehicleDamage, 'gun', end);
      this.effects?.emitImpact(end, direction.clone().negate(), 0xffb45e, 5);
      this.cameraShake = Math.max(this.cameraShake, 0.022);
    } else if (target) {
      end.set(target.position.x, target.position.y + 1.0, target.position.z);
      const impulse = end.clone().sub(this.player.position).setY(0).normalize().multiplyScalar(2.8);
      this.damagePedestrian(target, weapon.damage, 'gun', impulse);
    } else {
      const obstacleDistance = this.shotObstacleDistance(origin, direction, 58);
      end.copy(origin).addScaledVector(direction, obstacleDistance);
    }
    const positions = this.tracer.geometry.attributes.position;
    positions.setXYZ(0, muzzle.x, muzzle.y, muzzle.z);
    positions.setXYZ(1, end.x, end.y, end.z);
    positions.needsUpdate = true;
    this.tracer.geometry.computeBoundingSphere();
    this.tracer.visible = true;
    this.tracerTimer = 0.055;
  }

  setupUI() {
    const ids = [
      'location-name', 'district-line', 'objective-title', 'objective-copy', 'objective-distance',
      'objective-eyebrow', 'objective-card', 'contract-strip', 'contract-number', 'contract-reward', 'contract-timer',
      'contract-streak', 'contract-timer-fill',
      'map-district', 'map-street', 'health-fill', 'armor-fill', 'drive-hud', 'speed-ring',
      'speed-value', 'car-label', 'gear', 'car-health-fill', 'car-condition', 'radio-station', 'radio-track', 'weapon-hud', 'weapon-name', 'ammo-clip', 'ammo-reserve',
      'wallet', 'wanted', 'stars', 'wanted-copy', 'reticle', 'prompt',
      'prompt-copy', 'toast-stack', 'subtitle', 'start-screen', 'start-button', 'pause-screen',
      'resume-button', 'quality-button', 'reset-button', 'help-button', 'sound-button', 'debug-stats',
      'damage-vignette', 'damage-direction', 'minimap', 'touch-action', 'touch-fire', 'touch-brake', 'touch-stick', 'touch-knob',
      'touch-weapon', 'touch-crouch', 'cover-state', 'orientation-hint', 'cinematic-bars', 'runtime-diag', 'haptic-button', 'map-toggle',
      'career-level', 'start-save-meta', 'new-game-button', 'save-button', 'career-rank', 'career-xp',
      'career-xp-fill', 'career-ledger', 'service-medical', 'service-armor', 'service-ammo', 'service-repair',
      'upgrade-engine', 'upgrade-tires', 'upgrade-brakes', 'race-hud', 'race-status', 'race-time', 'race-checkpoint',
      'race-place', 'race-button', 'time-button', 'weather-button', 'weapon-button', 'quality-status',
      'wardrobe-button', 'wardrobe-menu-button', 'wardrobe-screen', 'wardrobe-close', 'wardrobe-grid',
      'wardrobe-count', 'wardrobe-name', 'wardrobe-copy', 'wardrobe-set', 'wardrobe-style', 'wardrobe-swatches',
      'wardrobe-status', 'wardrobe-slots', 'wardrobe-slot-label', 'wardrobe-preview-image', 'wardrobe-preview-badge',
      'wardrobe-summary', 'wardrobe-randomize', 'wardrobe-undo', 'wardrobe-save-preset',
      'map-button', 'map-menu-button', 'world-map-screen', 'world-map-close', 'world-map-canvas',
      'world-map-filters', 'world-map-waypoint', 'world-map-waypoint-copy', 'world-map-clear',
      'world-map-objective', 'world-map-pois', 'setting-subtitles', 'setting-shake', 'setting-motion', 'setting-text',
      'interior-screen', 'interior-title', 'interior-kicker', 'interior-description', 'interior-hours',
      'interior-actions', 'interior-status', 'interior-exit',
    ];
    ids.forEach((id) => {
      this.ui[id] = document.getElementById(id);
    });
    if (this.ui['debug-stats']) this.ui['debug-stats'].hidden = !this.debugMode;
    document.getElementById('game-shell')?.classList.toggle('touch-active', this.touchMode);
    if (this.touchMode) document.getElementById('map-wrap')?.classList.add('compact');
    this.ui.stars.innerHTML = '<i></i><i></i><i></i><i></i><i></i>';
    this.starElements = [...this.ui.stars.querySelectorAll('i')];
    this.minimap = this.ui.minimap.getContext('2d');
    this.ui['speed-ring'].style.strokeDasharray = '301.59';

    this.ui['start-button'].addEventListener('click', () => this.startGame({ loadSave: true }));
    this.ui['new-game-button'].addEventListener('click', () => this.handleNewGameRequest());
    this.ui['resume-button'].addEventListener('click', () => this.setPaused(false));
    this.ui['quality-button'].addEventListener('click', () => this.toggleQuality());
    this.ui['map-toggle'].addEventListener('click', () => this.toggleWorldMap());
    this.ui['map-button'].addEventListener('click', () => this.toggleWorldMap());
    this.ui['map-menu-button'].addEventListener('click', () => this.toggleWorldMap(true));
    this.ui['time-button'].addEventListener('click', () => this.environment.cycleTimePreset());
    this.ui['weather-button'].addEventListener('click', () => this.environment.cycleWeather());
    this.ui['weapon-button'].addEventListener('click', () => this.cycleWeapon());
    this.ui['haptic-button'].addEventListener('click', () => this.toggleHaptics());
    this.ui['save-button'].addEventListener('click', () => this.saveNow('manual', { silent: false }));
    this.ui['race-button'].addEventListener('click', () => {
      if (this.race) this.abortStreetRace('已放弃竞速');
      else this.startStreetRace();
    });
    this.ui['reset-button'].addEventListener('click', () => this.handleProgressResetRequest());
    this.ui['service-medical'].addEventListener('click', () => this.purchaseMedical());
    this.ui['service-armor'].addEventListener('click', () => this.purchaseArmor());
    this.ui['service-ammo'].addEventListener('click', () => this.purchaseAmmo());
    this.ui['service-repair'].addEventListener('click', () => this.purchaseRepair());
    this.ui['upgrade-engine'].addEventListener('click', () => this.purchaseUpgrade('engine'));
    this.ui['upgrade-tires'].addEventListener('click', () => this.purchaseUpgrade('tires'));
    this.ui['upgrade-brakes'].addEventListener('click', () => this.purchaseUpgrade('brakes'));
    this.ui['help-button'].addEventListener('click', () => this.setPaused(true));
    this.ui['wardrobe-button'].addEventListener('click', () => this.toggleWardrobe());
    this.ui['wardrobe-menu-button'].addEventListener('click', () => this.toggleWardrobe(true));
    this.ui['wardrobe-close'].addEventListener('click', () => this.toggleWardrobe(false));
    this.ui['wardrobe-slots'].addEventListener('click', (event) => {
      const slot = event.target.closest?.('[data-wardrobe-slot]');
      if (!slot) return;
      this.wardrobeSlot = slot.dataset.wardrobeSlot;
      this.renderWardrobe();
    });
    this.ui['wardrobe-grid'].addEventListener('click', (event) => {
      const card = event.target.closest?.('[data-wardrobe-item]');
      if (card) this.applyWardrobeItem(this.wardrobeSlot, card.dataset.wardrobeItem);
    });
    this.ui['wardrobe-swatches'].addEventListener('click', (event) => {
      const swatch = event.target.closest?.('[data-colorway]');
      if (swatch) this.applyPlayerColorway(swatch.dataset.colorway);
    });
    this.ui['wardrobe-randomize'].addEventListener('click', () => this.randomizeWardrobe());
    this.ui['wardrobe-undo'].addEventListener('click', () => this.undoWardrobe());
    this.ui['wardrobe-save-preset'].addEventListener('click', () => this.saveWardrobePreset());
    this.ui['world-map-close'].addEventListener('click', () => this.toggleWorldMap(false));
    this.ui['world-map-clear'].addEventListener('click', () => this.setWaypoint(null));
    this.ui['world-map-objective'].addEventListener('click', () => this.focusMapObjective());
    this.ui['world-map-filters'].addEventListener('click', (event) => {
      const button = event.target.closest?.('[data-map-filter]');
      if (!button) return;
      this.mapFilter = button.dataset.mapFilter;
      this.renderWorldMap();
    });
    this.ui['world-map-canvas'].addEventListener('click', (event) => this.handleMapClick(event));
    this.ui['world-map-pois'].addEventListener('click', (event) => {
      const button = event.target.closest?.('[data-map-interior]');
      const interior = button ? INTERIOR_BY_ID.get(button.dataset.mapInterior) : null;
      if (interior) this.setWaypoint({ x: interior.entry.x, z: interior.entry.z });
    });
    this.ui['setting-subtitles'].addEventListener('click', () => this.toggleUxSetting('subtitles'));
    this.ui['setting-shake'].addEventListener('click', () => this.toggleUxSetting('cameraShake'));
    this.ui['setting-motion'].addEventListener('click', () => this.toggleUxSetting('motion'));
    this.ui['setting-text'].addEventListener('click', () => this.cycleTextScale());
    document.getElementById('pose-button')?.addEventListener('click', () => this.togglePoseStudio());
    this.ui['sound-button'].addEventListener('click', () => this.toggleMute());
    this.mapCtx = this.ui['world-map-canvas']?.getContext('2d') ?? null;
    this.interiorSystem = new InteriorSystem(this);
    this.interiorSystem.bindUI();
    this.renderWardrobe();
    this.updateUxSettingsUi();
    this.updateQualityButton();
    this.updateHapticsButton();
    this.environment.updateHud(true);
    this.updateCareerHud();
    this.updateTouchHud();
    this.updateActionLabels();
  }

  setWardrobeStatus(message, error = false) {
    const node = this.ui['wardrobe-status'];
    if (!node) return;
    node.textContent = message;
    node.classList.toggle('error', error);
  }

  wardrobeItem(slot, id) {
    if (slot === 'outer') return getOuterLayer(id);
    if (slot === 'accessory') return getAccessory(id);
    return getPlayerOutfit(id);
  }

  wardrobeItemLabel(slot, id) {
    const item = this.wardrobeItem(slot, id);
    return item?.label ?? item?.name ?? id;
  }

  wardrobeUnlockKey(slot, id) {
    return `${slot}:${id}`;
  }

  wardrobeLockState(slot, id) {
    const item = this.wardrobeItem(slot, id);
    if (!item) return { locked: true, reason: 'missing' };
    if (slot !== 'outer' && slot !== 'accessory') return { locked: false, item };
    const unlocked = !item.price || this.wardrobeUnlocks.has(this.wardrobeUnlockKey(slot, id));
    return {
      locked: !unlocked,
      item,
      price: item.price ?? 0,
      requiredLevel: item.unlockLevel ?? 1,
      levelMet: this.career.level >= (item.unlockLevel ?? 1),
    };
  }

  persistWardrobeUnlocks() {
    this.writeJsonSetting(WARDROBE_UNLOCK_STORAGE_KEY, [...this.wardrobeUnlocks]);
  }

  tryUnlockWardrobeItem(slot, id) {
    const state = this.wardrobeLockState(slot, id);
    if (!state.locked) return true;
    const now = performance.now();
    const key = this.wardrobeUnlockKey(slot, id);
    if (!this.wardrobePendingUnlock || this.wardrobePendingUnlock.key !== key || now > this.wardrobePendingUnlock.expires) {
      this.wardrobePendingUnlock = { key, expires: now + 4200 };
      this.setWardrobeStatus(`已锁定 · 再次点击解锁（需 LEVEL ${state.requiredLevel} · $${formatMoney(state.price)}）`);
      return false;
    }
    if (!state.levelMet) {
      this.wardrobePendingUnlock = null;
      this.setWardrobeStatus(`需要 LEVEL ${state.requiredLevel} 才能解锁`, true);
      return false;
    }
    if (!this.spendCash(state.price)) {
      this.wardrobePendingUnlock = null;
      this.setWardrobeStatus('资金不足，无法解锁该服装', true);
      return false;
    }
    this.wardrobeUnlocks.add(key);
    this.wardrobePendingUnlock = null;
    this.persistWardrobeUnlocks();
    this.audio.tone(760, 0.08, 'triangle', 0.03);
    this.setWardrobeStatus(`${state.item.label ?? state.item.name} 已解锁 · $${formatMoney(state.price)}`);
    return true;
  }

  renderWardrobe() {
    const grid = this.ui['wardrobe-grid'];
    if (!grid) return;
    const slotDef = WARDROBE_SLOTS.find((slot) => slot.id === this.wardrobeSlot) ?? WARDROBE_SLOTS[0];
    const items = wardrobeItemsForSlot(slotDef.id);
    const selectedId = this.playerAppearance[slotDef.id];
    this.ui['wardrobe-slots'].innerHTML = WARDROBE_SLOTS.map((slot) => `
      <button class="wardrobe-slot${slot.id === slotDef.id ? ' active' : ''}" type="button" data-wardrobe-slot="${slot.id}">
        <span>${slot.kicker}</span><b>${slot.label}</b><em>${this.wardrobeItemLabel(slot.id, this.playerAppearance[slot.id])}</em>
      </button>
    `).join('');
    grid.innerHTML = items.map((item, index) => {
      const selected = item.id === selectedId;
      const lock = this.wardrobeLockState(slotDef.id, item.id);
      const source = item.preview ? item : (item.sourceOutfitId ? getPlayerOutfit(item.sourceOutfitId) : getPlayerOutfit(this.playerAppearance.top));
      const accent = item.accent ?? item.tint ?? '#ff4f87';
      const accentCss = typeof accent === 'number' ? `#${accent.toString(16).padStart(6, '0')}` : accent;
      const preview = source?.preview
        ? `<img src="${source.preview}" alt="${item.label ?? item.name}" loading="lazy" />`
        : '<div class="wardrobe-item-glyph"><i></i></div>';
      return `
        <button class="wardrobe-card${selected ? ' selected' : ''}${lock.locked ? ' locked' : ''}" type="button" data-wardrobe-item="${item.id}" data-outfit="${item.id}" data-slot="${slotDef.id}" style="--card-accent:${accentCss}">
          ${preview}
          ${lock.locked ? `<span class="wardrobe-lock-badge">LV ${lock.requiredLevel} · $${formatMoney(lock.price)}</span>` : ''}
          <span class="wardrobe-card-meta"><b>${item.name ?? item.label}</b><span>${lock.locked ? 'LOCKED' : String(index + 1).padStart(2, '0')}</span></span>
        </button>
      `;
    }).join('');
    const selected = this.wardrobeItem(slotDef.id, selectedId);
    const previewItem = slotDef.id === 'head' || slotDef.id === 'top' || slotDef.id === 'bottom' || slotDef.id === 'shoes'
      ? getPlayerOutfit(selectedId)
      : (selected?.sourceOutfitId ? getPlayerOutfit(selected.sourceOutfitId) : getPlayerOutfit(this.playerAppearance.top));
    this.ui['wardrobe-count'].textContent = `${String(items.length).padStart(2, '0')} ITEMS`;
    this.ui['wardrobe-slot-label'].textContent = `${slotDef.kicker} SELECT`;
    this.ui['wardrobe-name'].textContent = selected?.name ?? selected?.label ?? selectedId;
    this.ui['wardrobe-copy'].textContent = selected?.description ?? slotDef.description;
    this.ui['wardrobe-set'].textContent = slotDef.kicker;
    this.ui['wardrobe-style'].textContent = selected?.name ?? selected?.label ?? 'MIXED';
    this.ui['wardrobe-preview-image'].src = previewItem?.preview ?? getPlayerOutfit(this.playerAppearance.top).preview;
    this.ui['wardrobe-preview-badge'].textContent = `MIXED LOOK · ${appearanceFingerprint(this.playerAppearance, this.playerColorwayId).split('::')[0].split('|').length} SLOTS`;
    this.ui['wardrobe-summary'].innerHTML = WARDROBE_SLOTS.map((slot) => `
      <span><em>${slot.kicker}</em><b>${this.wardrobeItemLabel(slot.id, this.playerAppearance[slot.id])}</b></span>
    `).join('');
    const swatches = this.ui['wardrobe-swatches'];
    swatches.innerHTML = PLAYER_COLORWAYS.map((colorway) => `
      <button class="wardrobe-swatch${colorway.id === this.playerColorwayId ? ' selected' : ''}" type="button" data-colorway="${colorway.id}" aria-label="${colorway.label}" title="${colorway.label}" style="--swatch:#${colorway.tint.toString(16).padStart(6, '0')}"></button>
    `).join('');
  }

  rebuildPlayerAppearance() {
    if (!this.player) return false;
    const previous = this.player;
    const next = createDetailedCharacter({
      ...PLAYER_CHARACTER_OPTIONS,
      appearance: this.playerAppearance,
      colorwayId: this.playerColorwayId,
    });
    if (next.userData.rig?.type !== 'gltf') return false;
    next.position.copy(previous.position);
    next.rotation.copy(previous.rotation);
    next.rotation.order = previous.rotation.order;
    next.visible = previous.visible;
    this.scene.add(next);
    releaseBlobShadows(previous);
    this.scene.remove(previous);
    disposeCharacterGeometry(previous);
    this.player = next;
    if (this.weapon.equipped) {
      const rig = this.player.userData.rig;
      if (rig?.weapon) rig.weapon.group.visible = true;
    }
    this.syncWeaponVisual();
    return true;
  }

  persistAppearance(checkpoint = 'appearance') {
    this.playerOutfitId = this.playerAppearance.top;
    this.writeJsonSetting(PLAYER_APPEARANCE_STORAGE_KEY, this.playerAppearance);
    this.writeSetting(PLAYER_OUTFIT_STORAGE_KEY, this.playerAppearance.top);
    this.writeSetting(PLAYER_COLORWAY_STORAGE_KEY, this.playerColorwayId);
    this.persistWardrobeUnlocks();
    this.scheduleSave(checkpoint, 120);
  }

  async applyWardrobeItem(slot, itemId) {
    if (this.wardrobeBusy) return;
    const item = this.wardrobeItem(slot, itemId);
    if (!item) return;
    const lock = this.wardrobeLockState(slot, itemId);
    if (lock.locked && !this.tryUnlockWardrobeItem(slot, itemId)) return;
    if (this.playerAppearance[slot] === itemId) return;
    const sourceId = slot === 'top' || slot === 'head' || slot === 'bottom' || slot === 'shoes'
      ? itemId
      : item.sourceOutfitId;
    this.wardrobeBusy = true;
    this.setWardrobeStatus(`正在组合 ${item.label ?? item.name}…`);
    if (sourceId) await loadPlayerOutfit(sourceId).catch(() => null);
    this.playerAppearancePrevious = { ...this.playerAppearance };
    this.playerAppearance = normalizeAppearance({ ...this.playerAppearance, [slot]: itemId });
    const applied = this.rebuildPlayerAppearance();
    this.wardrobeBusy = false;
    this.persistAppearance('wardrobe-item');
    this.renderWardrobe();
    this.setWardrobeStatus(applied ? `${item.label ?? item.name} 已装备 · 服装组合已保存` : '服装组合已保存');
    this.audio.tone(520, 0.07, 'triangle', 0.022);
  }

  async applyPlayerOutfit(outfitId) {
    const outfit = getPlayerOutfit(outfitId);
    if (!outfit) return;
    this.playerAppearancePrevious = { ...this.playerAppearance };
    this.playerAppearance = normalizeAppearance({
      head: outfit.id,
      top: outfit.id,
      outer: this.playerAppearance.outer,
      bottom: outfit.id,
      shoes: outfit.id,
      accessory: this.playerAppearance.accessory,
    });
    const applied = this.rebuildPlayerAppearance();
    this.wardrobeSlot = 'top';
    this.persistAppearance('wardrobe-look');
    this.renderWardrobe();
    this.setWardrobeStatus(applied ? `${outfit.name} 四部位已同步 · 自动保存` : '造型已保存');
  }

  applyPlayerColorway(colorwayId) {
    const colorway = PLAYER_COLORWAYS.find((entry) => entry.id === colorwayId) ?? PLAYER_COLORWAYS[0];
    if (colorway.id === this.playerColorwayId) return;
    this.playerColorwayId = colorway.id;
    const applied = this.rebuildPlayerAppearance();
    this.persistAppearance('wardrobe-colorway');
    this.renderWardrobe();
    this.setWardrobeStatus(applied ? `${colorway.label} 已应用 · 自动保存` : '配色已保存');
    this.audio.tone(430, 0.06, 'triangle', 0.02);
  }

  randomizeWardrobe() {
    this.playerAppearancePrevious = { ...this.playerAppearance };
    const pick = (items) => items[Math.floor(Math.random() * items.length)];
    this.playerAppearance = normalizeAppearance({
      head: pick(wardrobeItemsForSlot('head')).id,
      top: pick(wardrobeItemsForSlot('top')).id,
      outer: pick(wardrobeItemsForSlot('outer')).id,
      bottom: pick(wardrobeItemsForSlot('bottom')).id,
      shoes: pick(wardrobeItemsForSlot('shoes')).id,
      accessory: pick(wardrobeItemsForSlot('accessory')).id,
    });
    this.rebuildPlayerAppearance();
    this.persistAppearance('wardrobe-random');
    this.renderWardrobe();
    this.setWardrobeStatus('随机搭配已应用 · 可点“恢复上次”撤销');
  }

  undoWardrobe() {
    if (!this.playerAppearancePrevious) return;
    const previous = { ...this.playerAppearance };
    this.playerAppearance = normalizeAppearance(this.playerAppearancePrevious);
    this.playerAppearancePrevious = previous;
    this.rebuildPlayerAppearance();
    this.persistAppearance('wardrobe-undo');
    this.renderWardrobe();
    this.setWardrobeStatus('已恢复上一次服装组合');
  }

  saveWardrobePreset() {
    const preset = {
      id: `look-${Date.now()}`,
      name: `LOOK ${String(this.playerPresets.length + 1).padStart(2, '0')}`,
      appearance: { ...this.playerAppearance },
      colorway: this.playerColorwayId,
    };
    this.playerPresets = [preset, ...this.playerPresets].slice(0, 5);
    this.writeJsonSetting(PLAYER_PRESETS_STORAGE_KEY, this.playerPresets);
    this.setWardrobeStatus(`已保存方案 ${preset.name} · 当前共 ${this.playerPresets.length}/5 套`);
  }

  toggleUxSetting(key) {
    this.uxSettings[key] = !this.uxSettings[key];
    if (key === 'subtitles' && !this.uxSettings.subtitles) this.ui.subtitle.classList.remove('visible');
    this.writeJsonSetting(UX_STORAGE_KEY, this.uxSettings);
    this.updateUxSettingsUi();
  }

  cycleTextScale() {
    const scales = [1, 1.1, 1.2];
    const index = Math.max(0, scales.indexOf(Number(this.uxSettings.textScale)));
    this.uxSettings.textScale = scales[(index + 1) % scales.length];
    document.documentElement.style.setProperty('--ui-text-scale', String(this.uxSettings.textScale));
    this.writeJsonSetting(UX_STORAGE_KEY, this.uxSettings);
    this.updateUxSettingsUi();
  }

  updateUxSettingsUi() {
    const scale = Number(this.uxSettings.textScale) || 1;
    document.documentElement.style.setProperty('--ui-text-scale', String(scale));
    const shell = document.getElementById('game-shell');
    shell?.classList.toggle('text-medium', scale > 1.05 && scale <= 1.15);
    shell?.classList.toggle('text-large', scale > 1.15);
    shell?.classList.toggle('motion-off', !this.uxSettings.motion);
    const bindToggle = (id, label, active, title) => {
      const button = this.ui[id];
      if (!button) return;
      button.textContent = `${label}：${active ? '开启' : '关闭'}`;
      button.setAttribute('aria-pressed', String(active));
      button.title = title;
    };
    bindToggle('setting-subtitles', '字幕', this.uxSettings.subtitles, '控制任务、室内与广播对白字幕');
    bindToggle('setting-shake', '镜头震动', this.uxSettings.cameraShake, '关闭后爆炸、枪击和碰撞不再推动镜头');
    bindToggle('setting-motion', '动态效果', this.uxSettings.motion, '关闭后减弱动态镜头反馈');
    if (this.ui['setting-text']) {
      const textLabel = scale > 1.15 ? '大' : scale > 1.05 ? '中' : '标准';
      this.ui['setting-text'].textContent = `文字大小：${textLabel}`;
      this.ui['setting-text'].title = '依次切换标准、中、大字号';
    }
  }

  handleProgressResetRequest() {
    const button = this.ui['reset-button'];
    if (!button) return;
    const now = performance.now();
    if (now >= (this.resetConfirmUntil ?? 0)) {
      this.resetConfirmUntil = now + 4000;
      button.textContent = '再次点击确认重置';
      button.classList.add('confirming');
      this.toast('重置会清空生涯进度 · 4 秒内再次点击确认');
      window.clearTimeout(this.resetConfirmTimer);
      this.resetConfirmTimer = window.setTimeout(() => {
        this.resetConfirmUntil = 0;
        button.classList.remove('confirming');
        button.textContent = '重置进度并回到出生点';
      }, 4000);
      return;
    }
    window.clearTimeout(this.resetConfirmTimer);
    this.resetConfirmUntil = 0;
    button.classList.remove('confirming');
    button.textContent = '重置进度并回到出生点';
    this.resetCareerProgress();
  }

  getActiveModal() {
    for (const id of ['wardrobe-screen', 'world-map-screen', 'interior-screen', 'pause-screen', 'pose-studio']) {
      const modal = document.getElementById(id);
      if (modal && !modal.hidden) return modal;
    }
    return null;
  }

  focusModal(id, selector = null) {
    const modal = typeof id === 'string' ? document.getElementById(id) : id;
    if (!modal || modal.hidden) return;
    if (!this.getActiveModal()?.contains(document.activeElement)) {
      this.modalReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    const target = (selector && modal.querySelector(selector))
      ?? modal.querySelector('button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
      ?? modal;
    window.requestAnimationFrame(() => {
      if (!modal.hidden) target.focus({ preventScroll: true });
    });
  }

  restoreModalFocus() {
    const target = this.modalReturnFocus;
    this.modalReturnFocus = null;
    if (target && target.isConnected && !target.closest('[hidden]')) target.focus({ preventScroll: true });
  }

  trapModalFocus(event) {
    const modal = this.getActiveModal();
    if (!modal) return false;
    const focusable = [...modal.querySelectorAll('button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
      .filter((element) => {
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      });
    if (!focusable.length) {
      event.preventDefault();
      modal.focus?.();
      return true;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (!modal.contains(active)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus({ preventScroll: true });
      return true;
    }
    if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus({ preventScroll: true });
      return true;
    }
    if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus({ preventScroll: true });
      return true;
    }
    return true;
  }

  toggleWardrobe(force = null) {
    if (!this.started) return;
    const active = force ?? !this.wardrobeMode;
    if (active === this.wardrobeMode) return;
    if (active) {
      this.wardrobeOpenedFromPause = this.paused && !this.mapMode && !this.interiorSystem?.activeId;
      if (this.studioMode) this.togglePoseStudio(false);
      if (this.mapMode) {
        this.mapMode = false;
        this.ui['world-map-screen'].hidden = true;
      }
      if (!this.paused) this.setPaused(true);
      this.wardrobeMode = true;
      this.ui['pause-screen'].hidden = true;
      if (this.interiorSystem?.activeId) this.ui['interior-screen'].hidden = true;
      this.ui['wardrobe-screen'].hidden = false;
      this.renderWardrobe();
      this.focusModal('wardrobe-screen', '#wardrobe-close');
      this.setWardrobeStatus(`当前造型：${this.wardrobeItemLabel('top', this.playerAppearance.top)} · 6 部位可组合`);
      this.keys = {};
      this.resetTouchInputs();
      if (!this.isMobile && document.pointerLockElement) document.exitPointerLock();
      return;
    }
    this.wardrobeMode = false;
    this.ui['wardrobe-screen'].hidden = true;
    if (this.interiorSystem?.activeId) {
      this.ui['interior-screen'].hidden = false;
      this.interiorSystem.setStatus('换装完成 · 服装组合已保存');
      this.focusModal('interior-screen', '.interior-action, #interior-exit');
      return;
    }
    if (this.wardrobeOpenedFromPause) {
      this.wardrobeOpenedFromPause = false;
      this.ui['pause-screen'].hidden = false;
      this.focusModal('pause-screen', '#resume-button');
      return;
    }
    this.setPaused(false);
  }

  setupInput() {
    window.addEventListener('keydown', (event) => {
      if (!this.started) return;
      if (event.code === 'Tab' && this.trapModalFocus(event)) return;
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.code)) event.preventDefault();
      if (event.code === 'KeyM' && !event.repeat && !this.studioMode) {
        event.preventDefault();
        this.toggleWorldMap();
        return;
      }
      if (event.code === 'KeyO' && !event.repeat && !this.studioMode) {
        event.preventDefault();
        this.toggleWardrobe();
        return;
      }
      if (this.mapMode) {
        if (event.code === 'Escape' && !event.repeat) this.toggleWorldMap(false);
        return;
      }
      if (this.interiorSystem?.activeId) {
        if (event.code === 'Escape' && !event.repeat) this.interiorSystem.leave();
        return;
      }
      if (this.wardrobeMode) {
        if (event.code === 'Escape' && !event.repeat) this.toggleWardrobe(false);
        return;
      }
      if (event.code === 'KeyP' && !event.repeat && !this.paused) {
        event.preventDefault();
        this.togglePoseStudio();
        return;
      }
      if (this.studioMode) {
        if (event.code === 'Escape' && !event.repeat) this.togglePoseStudio(false);
        return;
      }
      this.keys[event.code] = true;
      if (event.repeat) return;
      if (event.code === 'KeyE') this.interact();
      if (event.code === 'Digit1') this.toggleWeapon();
      if (event.code === 'Digit2') this.cycleWeapon();
      if (event.code === 'KeyF') {
        if (this.weapon.equipped) this.fireWeapon();
        else this.melee();
      }
      if (event.code === 'KeyQ') this.melee();
      if (event.code === 'KeyC') this.toggleCrouch();
      if (event.code === 'KeyV') this.toggleCameraView();
      if (event.code === 'KeyX') this.cycleRadio();
      if (event.code === 'KeyT') this.environment.cycleTimePreset();
      if (event.code === 'KeyY') this.environment.cycleWeather();
      if (this.debugMode && event.code === 'KeyL') {
        const px = this.player.position.x + Math.sin(this.cameraYaw) * 6;
        const pz = this.player.position.z + Math.cos(this.cameraYaw) * 6;
        this.effects?.explosion(new THREE.Vector3(px, this.city.getGroundHeight(px, pz) + 0.5, pz), this.city.getGroundHeight(px, pz));
      }
      if (this.debugMode && event.code === 'KeyK') {
        const car = this.findNearestVehicle(80);
        if (car) {
          this.toast('DEBUG · 车辆起火测试');
          this.damageVehicle(car, 150, 'debug', new THREE.Vector3(car.position.x, car.position.y + 0.62, car.position.z));
        } else {
          this.toast('DEBUG · 80 米内没有车辆');
        }
      }
      if (event.code === 'KeyR') this.startReload();
      if (event.code === 'Space') this.jump();
      if (event.code === 'KeyM') this.toggleMute();
      if (event.code === 'KeyH' && !this.paused) this.setPaused(true);
      if (event.code === 'Escape') {
        this.setPaused(!this.paused);
      }
    });
    window.addEventListener('keyup', (event) => {
      this.keys[event.code] = false;
    });
    window.addEventListener('blur', () => {
      this.keys = {};
      this.resetTouchInputs();
      if (this.studioMode) this.togglePoseStudio(false);
      if (this.started && !this.paused) this.setPaused(true);
      this.releaseWakeLock();
    });
    document.addEventListener('pointerlockchange', () => {
      if (!this.started || this.isMobile || this.studioMode) return;
      if (document.pointerLockElement !== this.renderer.domElement && !this.paused) {
        this.setPaused(true);
      } else if (document.pointerLockElement === this.renderer.domElement && this.paused) {
        this.setPaused(false);
      }
    });
    document.addEventListener('mousemove', (event) => {
      if (this.studioMode || document.pointerLockElement !== this.renderer.domElement || this.paused) return;
      this.cameraYaw -= event.movementX * 0.00235;
      // Free look is decoupled from the orbit elevation. Positive cameraTilt
      // means looking up, so mouse-up (negative movementY) raises the view.
      this.cameraTilt = clamp(this.cameraTilt - event.movementY * 0.0018, -0.82, 0.72);
      this.lastLookTime = this.elapsed;
    });
    this.renderer.domElement.addEventListener('wheel', (event) => {
      if (this.studioMode || !this.started || this.paused) return;
      event.preventDefault();
      this.cameraDistance = clamp(this.cameraDistance + event.deltaY * 0.0035, 3.5, this.mode === 'vehicle' ? 12 : 8.5);
    }, { passive: false });
    this.renderer.domElement.addEventListener('click', () => {
      if (this.studioMode || !this.started || this.paused || this.isMobile) return;
      if (document.pointerLockElement !== this.renderer.domElement) this.lockPointer();
    });
    // In-app browsers and embedded webviews sometimes reject Pointer Lock.
    // Right-drag remains a precise camera control instead of degrading to a
    // horizontal-only or completely frozen view.
    this.renderer.domElement.addEventListener('contextmenu', (event) => event.preventDefault());
    this.renderer.domElement.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'touch') this.setTouchMode(true);
      if (this.studioMode || event.pointerType !== 'mouse' || event.button !== 2 || !this.started || this.paused) return;
      this.pointerLook.active = true;
      this.pointerLook.id = event.pointerId;
      this.pointerLook.lastX = event.clientX;
      this.pointerLook.lastY = event.clientY;
      this.renderer.domElement.setPointerCapture(event.pointerId);
    });
    this.renderer.domElement.addEventListener('pointermove', (event) => {
      if (this.studioMode || !this.pointerLook.active || event.pointerId !== this.pointerLook.id || this.paused) return;
      const dx = event.clientX - this.pointerLook.lastX;
      const dy = event.clientY - this.pointerLook.lastY;
      this.pointerLook.lastX = event.clientX;
      this.pointerLook.lastY = event.clientY;
      this.cameraYaw -= dx * 0.0042;
      this.cameraTilt = clamp(this.cameraTilt - dy * 0.0038, -0.82, 0.72);
      this.lastLookTime = this.elapsed;
    });
    const endPointerLook = (event) => {
      if (event.pointerId !== this.pointerLook.id) return;
      this.pointerLook.active = false;
      this.pointerLook.id = null;
    };
    this.renderer.domElement.addEventListener('pointerup', endPointerLook);
    this.renderer.domElement.addEventListener('pointercancel', endPointerLook);
    this.renderer.domElement.addEventListener('pointerdown', (event) => {
      if (this.studioMode || event.button !== 0 || event.pointerType === 'touch' || !this.started || this.paused || this.isMobile) return;
      if (document.pointerLockElement === this.renderer.domElement) {
        if (this.weapon.equipped) this.fireWeapon();
        else this.melee();
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.studioMode) this.togglePoseStudio(false);
      if (document.hidden && this.started && !this.paused) this.setPaused(true);
    });
    window.addEventListener('pagehide', () => {
      if (this.studioMode) this.togglePoseStudio(false);
      this.saveSynchronously('pagehide');
      if (this.started && !this.paused) this.setPaused(true);
      this.releaseWakeLock();
    });
  }

  setTouchMode(active) {
    if (this.touchMode === active) {
      this.updateTouchHud();
      this.updateActionLabels();
      this.updateOrientationHint();
      return;
    }
    this.touchMode = active;
    this.isMobile = active;
    document.getElementById('game-shell')?.classList.toggle('touch-active', active);
    const mapWrap = document.getElementById('map-wrap');
    const mapToggle = this.ui?.['map-toggle'];
    if (active && mapWrap && !mapWrap.classList.contains('map-user-expanded')) {
      mapWrap.classList.add('compact');
      if (mapToggle) {
        mapToggle.textContent = 'MAP';
        mapToggle.setAttribute('aria-label', '展开小地图');
      }
    }
    if (active) {
      this.ui['touch-knob'].style.transform = 'translate(-50%,-50%)';
      this.enterTouchImmersive();
    }
    if (this.renderer) this.resize();
    this.updateTouchHud();
    this.updateActionLabels();
    this.updateOrientationHint();
  }

  refreshTouchMode() {
    if (isMobileInput()) this.setTouchMode(true);
  }

  updateActionLabels() {
    if (!this.ui['help-button']) return;
    this.ui['help-button'].textContent = this.touchMode ? '暂停' : 'H 帮助';
    const poseButton = document.getElementById('pose-button');
    if (poseButton) poseButton.textContent = this.touchMode ? '镜头' : 'P 镜头';
    const mapButton = document.getElementById('map-button');
    if (mapButton) mapButton.textContent = this.touchMode ? '地图' : 'M 地图';
    const wardrobeButton = this.ui['wardrobe-button'];
    if (wardrobeButton) wardrobeButton.textContent = this.touchMode ? '衣橱' : 'O 衣橱';
    this.ui['sound-button'].textContent = this.audio.muted
      ? (this.touchMode ? '静音' : 'MUTED')
      : (this.touchMode ? '声音' : 'SOUND');
  }

  updateTouchHud() {
    const action = this.ui['touch-action'];
    const jumpBrake = this.ui['touch-brake'];
    const fire = this.ui['touch-fire'];
    const weapon = this.ui['touch-weapon'];
    const crouch = this.ui['touch-crouch'];
    if (!action || !jumpBrake || !fire || !weapon || !crouch) return;
    const onFoot = this.mode === 'foot';
    const busy = Boolean(this.carjackState);
    action.textContent = busy
      ? (this.carjackState.timer < this.carjackState.grabAt ? 'GRAB' : 'IN')
      : onFoot ? 'E' : 'EXIT';
    action.classList.toggle('busy', busy);
    jumpBrake.textContent = onFoot ? 'JUMP' : 'BRAKE';
    jumpBrake.hidden = busy;
    fire.textContent = this.weapon.equipped ? 'FIRE' : 'HIT';
    fire.classList.toggle('visible', this.touchMode && onFoot && !busy);
    weapon.hidden = !(this.touchMode && onFoot && !busy);
    weapon.textContent = `${this.weaponId === 'smg' ? 'SMG' : 'GUN'} ${this.weapon.ammo}`;
    weapon.classList.toggle('armed', this.weapon.equipped);
    weapon.setAttribute('aria-pressed', String(this.weapon.equipped));
    crouch.hidden = !(this.touchMode && onFoot && !busy);
    crouch.textContent = this.crouching ? 'STAND' : 'CROUCH';
    crouch.classList.toggle('active', this.crouching);
  }

  updateOrientationHint() {
    const hint = this.ui['orientation-hint'];
    if (!hint) return;
    const portrait = window.innerHeight > window.innerWidth;
    const visible = this.touchMode && this.started && !this.paused && !this.orientationHintDismissed && portrait;
    hint.classList.toggle('visible', visible);
  }

  dismissOrientationHint() {
    if (this.orientationHintDismissed) return;
    this.orientationHintDismissed = true;
    this.ui['orientation-hint']?.classList.remove('visible');
  }

  haptic(pattern = 10) {
    if (!this.touchMode || !this.hapticsEnabled || typeof navigator.vibrate !== 'function') return;
    navigator.vibrate(pattern);
  }

  showDamageDirection(source) {
    const indicator = this.ui['damage-direction'];
    if (!indicator || !source) return;
    const target = this.mode === 'vehicle' && this.playerCar ? this.playerCar.position : this.player.position;
    const angle = Math.atan2(source.x - target.x, source.z - target.z) - this.cameraYaw;
    indicator.style.setProperty('--damage-angle', `${angle * (180 / Math.PI)}deg`);
    indicator.classList.remove('active');
    void indicator.offsetWidth;
    indicator.classList.add('active');
  }

  toggleHaptics() {
    this.hapticsEnabled = !this.hapticsEnabled;
    this.writeSetting(HAPTICS_STORAGE_KEY, this.hapticsEnabled ? 'on' : 'off');
    this.updateHapticsButton();
    if (this.hapticsEnabled) {
      if (typeof navigator.vibrate === 'function') navigator.vibrate(12);
      this.toast('触控震动已开启');
    } else {
      this.toast('触控震动已关闭');
    }
  }

  updateHapticsButton() {
    const button = this.ui['haptic-button'];
    if (!button) return;
    button.hidden = typeof navigator.vibrate !== 'function';
    button.textContent = `震动：${this.hapticsEnabled ? '开启' : '关闭'}`;
    button.setAttribute('aria-pressed', String(this.hapticsEnabled));
  }

  async enterTouchImmersive() {
    if (!this.touchMode) return;
    try {
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      }
    } catch {
      // iOS Safari and in-app browsers may not expose fullscreen.
    }
    try {
      if (screen.orientation?.lock && window.innerHeight > window.innerWidth) {
        await screen.orientation.lock('landscape');
      }
    } catch {
      // Orientation locking is optional; the visible landscape hint remains.
    }
  }

  async requestWakeLock() {
    if (!this.touchMode || typeof navigator.wakeLock?.request !== 'function' || this.wakeLock) return;
    try {
      this.wakeLock = await navigator.wakeLock.request('screen');
      this.wakeLock.addEventListener('release', () => { this.wakeLock = null; });
    } catch {
      // Wake lock is optional and may be denied in low-power mode.
    }
  }

  releaseWakeLock() {
    this.wakeLock?.release?.().catch?.(() => {});
    this.wakeLock = null;
  }

  resetTouchInputs() {
    this.touch.x = 0;
    this.touch.y = 0;
    this.touch.active = false;
    this.touch.brake = false;
    this.touch.lookId = null;
    this.stopTouchFire?.();
    this.ui['touch-stick']?.classList.remove('active');
    if (this.ui['touch-knob']) this.ui['touch-knob'].style.transform = 'translate(-50%,-50%)';
    for (const id of ['touch-action', 'touch-fire', 'touch-brake', 'touch-weapon', 'touch-crouch']) {
      this.ui[id]?.classList.remove('is-pressed');
    }
  }

  setupTouchControls() {
    const stick = this.ui['touch-stick'];
    const knob = this.ui['touch-knob'];
    let stickPointer = null;

    const resetStick = (event = null) => {
      if (event && stickPointer !== null && event.pointerId !== stickPointer) return;
      stickPointer = null;
      this.touch.x = 0;
      this.touch.y = 0;
      this.touch.active = false;
      stick.classList.remove('active');
      knob.style.transform = 'translate(-50%,-50%)';
    };

    stick.addEventListener('pointerdown', (event) => {
      if (!this.started || this.paused || this.studioMode) return;
      event.preventDefault();
      if (stickPointer !== null) return;
      this.setTouchMode(true);
      this.dismissOrientationHint();
      stickPointer = event.pointerId;
      stick.setPointerCapture(event.pointerId);
      this.touch.active = true;
      stick.classList.add('active');
      this.updateTouchStick(event, stick, knob);
    });
    stick.addEventListener('pointermove', (event) => {
      if (event.pointerId !== stickPointer || this.paused || this.studioMode) return;
      event.preventDefault();
      this.updateTouchStick(event, stick, knob);
    });
    stick.addEventListener('pointerup', resetStick);
    stick.addEventListener('pointercancel', resetStick);
    stick.addEventListener('lostpointercapture', resetStick);

    const action = this.ui['touch-action'];
    action.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      if (!this.started || this.paused || this.studioMode) return;
      this.dismissOrientationHint();
      action.classList.add('is-pressed');
      this.interact();
      this.haptic(8);
    });
    action.addEventListener('pointerup', () => action.classList.remove('is-pressed'));
    action.addEventListener('pointercancel', () => action.classList.remove('is-pressed'));

    const fire = this.ui['touch-fire'];
    let firePointer = null;
    let fireRepeat = null;
    const stopFire = () => {
      firePointer = null;
      if (fireRepeat !== null) window.clearInterval(fireRepeat);
      fireRepeat = null;
      fire.classList.remove('is-pressed');
    };
    this.stopTouchFire = stopFire;
    const attack = () => {
      if (!this.started || this.paused || this.studioMode || this.mode !== 'foot' || this.carjackState) return;
      if (this.weapon.equipped) this.fireWeapon();
      else this.melee();
    };
    fire.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      if (!this.started || this.paused || this.studioMode) return;
      if (firePointer !== null) return;
      this.dismissOrientationHint();
      firePointer = event.pointerId;
      fire.setPointerCapture(event.pointerId);
      fire.classList.add('is-pressed');
      attack();
      this.haptic(9);
      fireRepeat = window.setInterval(attack, this.weapon.equipped ? Math.max(75, this.weapon.fireInterval * 1000) : 480);
    });
    fire.addEventListener('pointerup', stopFire);
    fire.addEventListener('pointercancel', stopFire);
    fire.addEventListener('lostpointercapture', stopFire);

    const weapon = this.ui['touch-weapon'];
    weapon.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      if (!this.started || this.paused || this.studioMode || this.mode !== 'foot' || this.carjackState) return;
      this.dismissOrientationHint();
      weapon.classList.add('is-pressed');
      this.toggleWeapon();
      this.haptic(8);
      this.updateTouchHud();
    });
    weapon.addEventListener('pointerup', () => weapon.classList.remove('is-pressed'));
    weapon.addEventListener('pointercancel', () => weapon.classList.remove('is-pressed'));

    const crouch = this.ui['touch-crouch'];
    crouch.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      if (!this.started || this.paused || this.studioMode || this.mode !== 'foot' || this.carjackState) return;
      this.dismissOrientationHint();
      crouch.classList.add('is-pressed');
      this.toggleCrouch();
      this.haptic(7);
      this.updateTouchHud();
    });
    crouch.addEventListener('pointerup', () => crouch.classList.remove('is-pressed'));
    crouch.addEventListener('pointercancel', () => crouch.classList.remove('is-pressed'));

    const brake = this.ui['touch-brake'];
    let secondaryPointer = null;
    brake.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      if (!this.started || this.paused || this.studioMode || this.carjackState) return;
      this.dismissOrientationHint();
      if (this.mode === 'foot') {
        this.jump();
        brake.classList.add('is-pressed');
        window.setTimeout(() => brake.classList.remove('is-pressed'), 110);
        this.haptic(8);
        return;
      }
      if (secondaryPointer !== null) return;
      secondaryPointer = event.pointerId;
      this.touch.brake = this.mode === 'vehicle';
      brake.setPointerCapture(event.pointerId);
      brake.classList.add('is-pressed');
    });
    const endBrake = (event) => {
      if (event && secondaryPointer !== null && event.pointerId !== secondaryPointer) return;
      secondaryPointer = null;
      this.touch.brake = false;
      brake.classList.remove('is-pressed');
    };
    brake.addEventListener('pointerup', endBrake);
    brake.addEventListener('pointercancel', endBrake);
    brake.addEventListener('lostpointercapture', endBrake);

    this.renderer.domElement.addEventListener('pointerdown', (event) => {
      if (event.pointerType !== 'touch' || !this.started || this.paused || this.studioMode) return;
      if (this.touch.lookId !== null) return;
      this.dismissOrientationHint();
      this.touch.lookId = event.pointerId;
      this.touch.lastX = event.clientX;
      this.touch.lastY = event.clientY;
      this.renderer.domElement.setPointerCapture(event.pointerId);
    });
    this.renderer.domElement.addEventListener('pointermove', (event) => {
      if (event.pointerId !== this.touch.lookId || this.paused || this.studioMode) return;
      const dx = event.clientX - this.touch.lastX;
      const dy = event.clientY - this.touch.lastY;
      this.touch.lastX = event.clientX;
      this.touch.lastY = event.clientY;
      this.cameraYaw -= dx * 0.006;
      this.cameraTilt = clamp(this.cameraTilt - dy * 0.0032, -0.82, 0.72);
      this.lastLookTime = this.elapsed;
    });
    const endLook = (event) => {
      if (event.pointerId === this.touch.lookId) this.touch.lookId = null;
    };
    this.renderer.domElement.addEventListener('pointerup', endLook);
    this.renderer.domElement.addEventListener('pointercancel', endLook);
    this.renderer.domElement.addEventListener('lostpointercapture', endLook);
  }

  updateTouchStick(event, stick, knob) {
    const rect = stick.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    let dx = event.clientX - cx;
    let dy = event.clientY - cy;
    const length = Math.hypot(dx, dy);
    const radius = rect.width * 0.34;
    if (length > radius) {
      dx = dx / length * radius;
      dy = dy / length * radius;
    }
    const rawX = dx / radius;
    const rawY = dy / radius;
    const magnitude = Math.hypot(rawX, rawY);
    const deadzone = 0.12;
    if (magnitude <= deadzone) {
      this.touch.x = 0;
      this.touch.y = 0;
    } else {
      const adjusted = Math.min(1, (magnitude - deadzone) / (1 - deadzone));
      const scale = adjusted / magnitude;
      this.touch.x = rawX * scale;
      this.touch.y = rawY * scale;
    }
    knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
  }

  startGame(options = {}) {
    if (this.started) return;
    this.started = true;
    const saveToRestore = options.loadSave === false ? null : this.pendingSave;
    this.qualityWarmupUntil = performance.now() + 10000;
    this.renderScale = 1;
    this.resize();
    this.ui['start-screen'].classList.add('gone');
    document.getElementById('game-shell')?.classList.remove('not-started');
    const restored = saveToRestore ? this.applySaveData(saveToRestore) : false;
    this.updateHud();
    this.drawMinimap();
    this.audio.start().then(() => {
      this.audio.enter();
      if (this.mode === 'vehicle') this.audio.startRadio();
    });
    if (!this.isMobile) {
      this.lockPointer();
    }
    if (this.touchMode) this.enterTouchImmersive();
    this.updateActionLabels();
    this.updateTouchHud();
    this.updateOrientationHint();
    this.requestWakeLock();
    if (restored) {
      if (this.touchMode) {
        this.toast(`生涯已恢复 · LEVEL ${this.career.level} · $${formatMoney(this.cash)}`);
      } else {
        this.showSubtitle(`<b>生涯已恢复</b> · LEVEL ${this.career.level} · 城市还在等你。`, 4.5);
        this.toast(`继续生涯 · 完成 ${this.career.completedContracts} 单 · $${formatMoney(this.cash)}`);
      }
    } else if (this.touchMode) {
      // Keep one compact onboarding message on phones. The persistent objective
      // card already carries the destination, so a second location banner only
      // obscures the playfield.
      this.toast('左侧轮盘移动 · 推满冲刺 · 拖动画面转向');
    } else {
      this.showSubtitle('<b>日落大道</b> · 抢下街边那辆车，接第一单海滨快递。', 6.5);
      this.toast('城市已解锁 · 第一单在等你');
    }
    this.updateCareerHud();
    this.scheduleSave('session-start', 900);
  }

  togglePoseStudio(force) {
    if (!this.started) return;
    const active = force ?? !this.studioMode;
    if (active === this.studioMode) return;
    if (active) {
      if (this.paused) this.setPaused(false);
      if (this.carjackState) {
        this.toast('完成当前夺车动作后再进入 POSE STUDIO');
        return;
      }
      if (this.mode !== 'foot') {
        this.toast('先下车再进入 POSE STUDIO');
        return;
      }
      this.studioMode = true;
      this.keys = {};
      this.resetTouchInputs();
      this.pointerLook.active = false;
      this.pointerLook.id = null;
      this.audio.updateVehicle(0, 0, false);
      this.poseStudio?.activate();
      this.showSubtitle('<b>POSE / CAMERA</b> · 拖动关节调整姿势，拖拽画面环绕机位。', 3.2);
      return;
    }
    this.studioMode = false;
    this.poseStudio?.deactivate();
    this.lastRenderTime = 0;
    this.lastFrameTime = performance.now();
    if (!this.isMobile) this.lockPointer();
  }

  setPaused(paused) {
    if (!this.started) return;
    if (paused === this.paused) return;
    this.paused = paused;
    this.ui['pause-screen'].hidden = !paused;
    this.ui['cinematic-bars'].classList.toggle('active', paused);
    if (paused) {
      this.lastRenderTime = performance.now();
      this.keys = {};
      this.resetTouchInputs();
      this.audio.updateVehicle(0, 0, false);
      this.audio.stopRadio();
      this.releaseWakeLock();
      if (!this.isMobile && document.pointerLockElement) document.exitPointerLock();
      this.focusModal('pause-screen', '#resume-button');
      this.scheduleSave('pause', 120);
    } else {
      this.lastRenderTime = 0;
      this.lastFrameTime = performance.now();
      if (!this.isMobile) this.lockPointer();
      this.audio.enter();
      if (this.mode === 'vehicle') this.audio.startRadio();
      this.requestWakeLock();
      this.restoreModalFocus();
    }
    this.updateOrientationHint();
  }

  lockPointer() {
    if (this.isMobile || !this.renderer?.domElement?.requestPointerLock) return;
    try {
      const result = this.renderer.domElement.requestPointerLock();
      if (result?.catch) result.catch(() => {});
    } catch {
      // Pointer lock is an enhancement; keyboard and drag input remain available.
    }
  }

  toggleMute() {
    this.audio.setMuted(!this.audio.muted);
    this.ui['sound-button'].classList.toggle('muted', this.audio.muted);
    this.updateActionLabels();
  }

  toggleWorldMap(force = null) {
    if (!this.started) return;
    const active = force ?? !this.mapMode;
    if (active === this.mapMode) return;
    if (active) {
      this.mapOpenedFromPause = this.paused && !this.wardrobeMode && !this.interiorSystem?.activeId;
      if (this.wardrobeMode) this.toggleWardrobe(false);
      if (!this.paused) this.setPaused(true);
      this.mapMode = true;
      this.ui['pause-screen'].hidden = true;
      if (this.interiorSystem?.activeId) this.ui['interior-screen'].hidden = true;
      this.ui['world-map-screen'].hidden = false;
      this.renderWorldMap();
      this.focusModal('world-map-screen', '#world-map-close');
      this.keys = {};
      this.resetTouchInputs();
      if (!this.isMobile && document.pointerLockElement) document.exitPointerLock();
      return;
    }
    this.mapMode = false;
    this.ui['world-map-screen'].hidden = true;
    if (this.interiorSystem?.activeId) {
      this.ui['interior-screen'].hidden = false;
      return;
    }
    if (this.mapOpenedFromPause) {
      this.ui['pause-screen'].hidden = false;
      this.focusModal('pause-screen', '#resume-button');
      return;
    }
    this.setPaused(false);
  }

  mapViewport() {
    const canvas = this.ui['world-map-canvas'];
    if (!canvas) return null;
    const width = canvas.width;
    const height = canvas.height;
    const padding = 34;
    const bounds = this.city?.bounds ?? this.worldBounds;
    const worldWidth = Math.max(1, bounds.maxX - bounds.minX);
    const worldHeight = Math.max(1, bounds.maxZ - bounds.minZ);
    const scale = Math.min((width - padding * 2) / worldWidth, (height - padding * 2) / worldHeight);
    const offsetX = (width - worldWidth * scale) * 0.5;
    const offsetY = (height - worldHeight * scale) * 0.5;
    const toCanvas = (x, z) => ({
      x: offsetX + (x - bounds.minX) * scale,
      y: offsetY + (bounds.maxZ - z) * scale,
    });
    const toWorld = (px, py) => ({
      x: bounds.minX + (px - offsetX) / scale,
      z: bounds.maxZ - (py - offsetY) / scale,
    });
    return { width, height, bounds, scale, offsetX, offsetY, toCanvas, toWorld };
  }

  visibleInteriors() {
    if (this.mapFilter === 'nightlife') return INTERIORS.filter((interior) => interior.id === 'club');
    if (this.mapFilter === 'services') return INTERIORS.filter((interior) => interior.id !== 'club');
    return INTERIORS;
  }

  renderWorldMap() {
    const canvas = this.ui['world-map-canvas'];
    const ctx = this.mapCtx;
    const view = this.mapViewport();
    if (!canvas || !ctx || !view) return;
    const { width, height, bounds, toCanvas } = view;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#090e16';
    ctx.fillRect(0, 0, width, height);

    const water = toCanvas(this.waterEdgeX, bounds.maxZ);
    const waterWidth = Math.max(0, width - water.x);
    const waterGradient = ctx.createLinearGradient(water.x, 0, width, 0);
    waterGradient.addColorStop(0, '#163945');
    waterGradient.addColorStop(1, '#0b2434');
    ctx.fillStyle = waterGradient;
    ctx.fillRect(water.x, 0, waterWidth, height);
    if (waterWidth > 20) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(water.x, 0, waterWidth, height);
      ctx.clip();
      ctx.strokeStyle = 'rgba(123,215,221,.08)';
      ctx.lineWidth = 1;
      for (let x = water.x - height; x < width + height; x += 34) {
        ctx.beginPath();
        ctx.moveTo(x, height);
        ctx.lineTo(x + height * 0.42, 0);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(182,232,233,.18)';
      ctx.font = '800 34px Arial Narrow, sans-serif';
      ctx.letterSpacing = '8px';
      ctx.save();
      ctx.translate(water.x + Math.max(34, waterWidth * 0.5), height * 0.51);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText('ATLANTIC OCEAN', 0, 0);
      ctx.restore();
      ctx.restore();
    }
    ctx.strokeStyle = 'rgba(98,232,207,.38)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(water.x, 0);
    ctx.lineTo(water.x, height);
    ctx.stroke();

    for (const block of this.city.mapBlocks ?? []) {
      const a = toCanvas(block.minX, block.maxZ);
      const b = toCanvas(block.maxX, block.minZ);
      const w = Math.max(1, b.x - a.x);
      const h = Math.max(1, b.y - a.y);
      ctx.fillStyle = block.park ? '#31563f' : block.landmark ? '#56313d' : block.height > 40 ? '#333945' : '#29313c';
      ctx.fillRect(a.x, a.y, w, h);
      ctx.strokeStyle = 'rgba(255,255,255,.045)';
      ctx.strokeRect(a.x + .5, a.y + .5, Math.max(.5, w - 1), Math.max(.5, h - 1));
    }

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const segment of this.city.mapRoadSegments ?? []) {
      const a = toCanvas(segment.a[0], segment.a[1]);
      const b = toCanvas(segment.b[0], segment.b[1]);
      ctx.strokeStyle = '#121820';
      ctx.lineWidth = Math.max(1.2, segment.w * view.scale * .96);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.strokeStyle = '#8d8579';
      ctx.lineWidth = Math.max(.75, segment.w * view.scale * .58);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    if (this.routePoints.length > 1) {
      ctx.save();
      ctx.strokeStyle = 'rgba(98,232,207,.82)';
      ctx.lineWidth = 3;
      ctx.shadowColor = 'rgba(98,232,207,.58)';
      ctx.shadowBlur = 10;
      ctx.setLineDash([9, 7]);
      ctx.lineDashOffset = -this.elapsed * 8;
      ctx.beginPath();
      this.routePoints.forEach((point, index) => {
        const p = toCanvas(point.x, point.z);
        if (index === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.stroke();
      ctx.restore();
    }

    if (this.heat > 0 && this.policePhase === 'search') {
      const search = toCanvas(this.policeSearchCenter.x, this.policeSearchCenter.z);
      ctx.fillStyle = 'rgba(255,79,135,.1)';
      ctx.strokeStyle = 'rgba(255,79,135,.55)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(search.x, search.y, this.policeSearchRadius * view.scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    for (const interior of this.visibleInteriors()) {
      const point = toCanvas(interior.entry.x, interior.entry.z);
      ctx.save();
      ctx.translate(point.x, point.y);
      ctx.fillStyle = interior.accent;
      ctx.shadowColor = interior.accent;
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.arc(0, 0, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = 'rgba(255,245,232,.76)';
      ctx.font = '700 11px SFMono-Regular, monospace';
      ctx.fillText(interior.label, point.x + 9, point.y + 3);
    }

    if (this.objectiveTarget) {
      const point = toCanvas(this.objectiveTarget.x, this.objectiveTarget.z);
      ctx.fillStyle = '#ffc85a';
      ctx.strokeStyle = 'rgba(255,200,90,.45)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(point.x, point.y, 11, 0, Math.PI * 2);
      ctx.stroke();
      ctx.save();
      ctx.translate(point.x, point.y);
      ctx.rotate(Math.PI / 4);
      ctx.fillRect(-5, -5, 10, 10);
      ctx.restore();
    }

    if (this.waypointTarget) {
      const point = toCanvas(this.waypointTarget.x, this.waypointTarget.z);
      ctx.strokeStyle = '#62e8cf';
      ctx.fillStyle = 'rgba(98,232,207,.16)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(point.x, point.y, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#62e8cf';
      ctx.font = '700 11px SFMono-Regular, monospace';
      ctx.fillText('WAYPOINT', point.x + 13, point.y + 4);
    }

    const cityCenter = toCanvas((bounds.minX + bounds.maxX) * 0.5, bounds.maxZ - 185);
    ctx.save();
    ctx.fillStyle = 'rgba(255,245,232,.09)';
    ctx.font = '900 54px Arial Narrow, sans-serif';
    ctx.letterSpacing = '10px';
    ctx.fillText('SOUTH BEACH', cityCenter.x - 190, cityCenter.y);
    ctx.restore();

    const player = this.mode === 'vehicle' && this.playerCar ? this.playerCar.position : this.player.position;
    const playerPoint = toCanvas(player.x, player.z);
    const yaw = this.mode === 'vehicle' && this.playerCar ? this.playerCar.rotation.y : this.player.rotation.y;
    ctx.save();
    ctx.translate(playerPoint.x, playerPoint.y);
    ctx.rotate(-yaw);
    ctx.fillStyle = '#fff5e8';
    ctx.shadowColor = 'rgba(255,255,255,.65)';
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.moveTo(0, -10);
    ctx.lineTo(7, 8);
    ctx.lineTo(0, 4);
    ctx.lineTo(-7, 8);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.letterSpacing = '0px';
    ctx.strokeStyle = 'rgba(255,245,232,.52)';
    ctx.fillStyle = 'rgba(255,245,232,.72)';
    ctx.lineWidth = 1.5;
    const compassX = width - 62;
    const compassY = 62;
    ctx.beginPath();
    ctx.arc(compassX, compassY, 24, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(compassX, compassY - 16);
    ctx.lineTo(compassX + 6, compassY + 9);
    ctx.lineTo(compassX, compassY + 4);
    ctx.lineTo(compassX - 6, compassY + 9);
    ctx.closePath();
    ctx.fill();
    ctx.font = '700 11px SFMono-Regular, monospace';
    ctx.fillText('N', compassX - 4, compassY - 30);

    const scaleMeters = 500;
    const scalePixels = scaleMeters * view.scale;
    const scaleX = width - scalePixels - 34;
    const scaleY = height - 34;
    ctx.strokeStyle = 'rgba(255,245,232,.5)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(scaleX, scaleY);
    ctx.lineTo(scaleX + scalePixels, scaleY);
    ctx.moveTo(scaleX, scaleY - 5);
    ctx.lineTo(scaleX, scaleY + 5);
    ctx.moveTo(scaleX + scalePixels, scaleY - 5);
    ctx.lineTo(scaleX + scalePixels, scaleY + 5);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,245,232,.58)';
    ctx.font = '700 11px SFMono-Regular, monospace';
    ctx.fillText('500 M', scaleX + scalePixels * 0.5 - 22, scaleY - 10);
    ctx.restore();

    this.renderWorldMapAside(player);
  }

  renderWorldMapAside(player) {
    const waypoint = this.waypointTarget;
    if (waypoint) {
      const distance = Math.hypot(player.x - waypoint.x, player.z - waypoint.z);
      this.ui['world-map-waypoint'].textContent = `${Math.round(distance)} M`;
      this.ui['world-map-waypoint-copy'].textContent = `导航点 ${waypoint.x.toFixed(1)}, ${waypoint.z.toFixed(1)} · 小地图会持续显示路线。`;
    } else {
      this.ui['world-map-waypoint'].textContent = '未设置';
      this.ui['world-map-waypoint-copy'].textContent = '点击地图任意位置设置导航点。';
    }
    const pois = this.visibleInteriors().map((interior) => ({
      ...interior,
      distance: Math.hypot(player.x - interior.entry.x, player.z - interior.entry.z),
    })).sort((a, b) => a.distance - b.distance);
    this.ui['world-map-pois'].innerHTML = pois.map((poi) => `
      <button type="button" class="world-map-poi" data-map-interior="${poi.id}">
        <span>${poi.label} · ${poi.name}</span><small>${Math.round(poi.distance)} M</small>
      </button>
    `).join('') || '<p>当前筛选没有地点。</p>';
    this.ui['world-map-filters'].querySelectorAll('[data-map-filter]').forEach((button) => {
      button.classList.toggle('active', button.dataset.mapFilter === this.mapFilter);
    });
  }

  handleMapClick(event) {
    const canvas = this.ui['world-map-canvas'];
    const view = this.mapViewport();
    if (!canvas || !view) return;
    const rect = canvas.getBoundingClientRect();
    const x = (event.clientX - rect.left) * (canvas.width / rect.width);
    const y = (event.clientY - rect.top) * (canvas.height / rect.height);
    const point = view.toWorld(x, y);
    point.x = clamp(point.x, this.worldBounds.minX, this.waterEdgeX - 2);
    point.z = clamp(point.z, this.worldBounds.minZ, this.worldBounds.maxZ);
    this.setWaypoint(point);
  }

  setWaypoint(point) {
    this.waypointTarget = point ? { x: point.x, z: point.z } : null;
    if (point) this.writeJsonSetting(WAYPOINT_STORAGE_KEY, this.waypointTarget);
    else {
      try { window.localStorage.removeItem(WAYPOINT_STORAGE_KEY); } catch { /* optional */ }
    }
    this.routeKey = '';
    this.updateNavigationRoute(true);
    this.renderWorldMap();
    if (point) this.toast(`导航点已设置 · <b>${Math.round(Math.hypot((this.mode === 'vehicle' && this.playerCar ? this.playerCar.position.x : this.player.position.x) - point.x, (this.mode === 'vehicle' && this.playerCar ? this.playerCar.position.z : this.player.position.z) - point.z))} M</b>`);
  }

  focusMapObjective() {
    if (!this.objectiveTarget) {
      this.toast('当前没有可定位的任务目标');
      return;
    }
    this.setWaypoint({ x: this.objectiveTarget.x, z: this.objectiveTarget.z });
  }

  toggleMapSize() {
    const wrap = document.getElementById('map-wrap');
    const button = this.ui['map-toggle'];
    if (!wrap) return;
    const compact = wrap.classList.toggle('compact');
    wrap.classList.toggle('map-user-expanded', !compact);
    if (button) {
      button.textContent = compact ? 'MAP' : 'HIDE';
      button.setAttribute('aria-label', compact ? '展开小地图' : '收起小地图');
    }
  }

  toggleQuality() {
    if (this.postDisabled) {
      this.toast('当前使用性能调试参数，后期处理已停用');
      return;
    }
    this.quality = this.qualityManager.cycle();
    this.writeSetting(QUALITY_STORAGE_KEY, this.quality);
    this.renderScale = 1;
    this.frameCostMs = 16.67;
    this.qualityWarmupUntil = performance.now() + 2500;
    this.updateQualityButton();
    this.resize();
    const preset = this.qualityManager.preset;
    this.toast(`画质：${preset.label} · <b>${preset.bloom ? 'Bloom + 湿地反射' : '高帧率模式'}</b>`);
  }

  updateQualityButton() {
    const preset = this.qualityManager.preset;
    this.ui['quality-button'].textContent = `画质：${preset.label}`;
    this.ui['quality-button'].title = '依次切换 电影级 / 均衡 / 流畅优先；手机默认电影级，动态分辨率不会替换低清资产';
    if (this.ui['quality-status']) {
      const dpr = this.basePixelRatio || this.qualityManager.dprCap;
      const msaa = this.renderer?.capabilities?.isWebGL2 ? (this.isMobile ? 'MSAA 2x' : 'MSAA 4x') : 'WebGL AA';
      this.ui['quality-status'].textContent = `${dpr.toFixed(2)}× DPR · ${msaa} · ${preset.bloom ? 'Bloom' : '无 Bloom'} · 湿地反射`;
    }
  }

  resize() {
    const width = window.innerWidth;
    const height = window.innerHeight;
    const pixelCap = new URLSearchParams(window.location.search).has('lowres')
      ? 1.45
      : this.qualityManager.dprCap;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.basePixelRatio = Math.min(window.devicePixelRatio || 1, pixelCap);
    const ratio = this.basePixelRatio * this.renderScale;
    this.canvasPixelRatio = ratio;
    this.renderPipeline.resize(width, height, ratio);
    this.updateQualityButton();
  }

  updateAdaptiveResolution(frameMs) {
    // Keep the full artistic resolution for the first ten seconds. Beyond that,
    // step down only after a sustained slow period and recover slowly. The DOM
    // HUD stays sharp at every scale, and the cinematic preset never removes
    // Bloom or swaps in lower-quality assets.
    if (!this.started || this.paused || this.studioMode || frameMs <= 0 || frameMs > 120) return;
    if (performance.now() < this.qualityWarmupUntil) return;
    // Native-resolution displays already render at the artistic target. Only
    // high-DPI targets can recover meaningful GPU time without visibly
    // softening the 3D scene, so leave 1x displays at their exact resolution.
    if (this.basePixelRatio <= 1.05) return;
    this.frameCostMs += (frameMs - this.frameCostMs) * 0.075;
    this.adaptiveFrameCount += 1;
    if (this.adaptiveFrameCount < 90) return;
    this.adaptiveFrameCount = 0;
    const now = performance.now();
    if (now - this.lastResolutionAdjustAt < 2600) return;
    const minScale = this.qualityManager.minScale;
    let nextScale = this.renderScale;
    if (this.frameCostMs > 22.5 && this.renderScale > minScale) {
      nextScale = Math.max(minScale, this.renderScale - 0.04);
    } else if (this.frameCostMs < 18.6 && this.renderScale < 1) {
      nextScale = Math.min(1, this.renderScale + 0.025);
    }
    if (Math.abs(nextScale - this.renderScale) < 0.001) return;
    this.renderScale = nextScale;
    this.lastResolutionAdjustAt = now;
    this.resize();
  }

  setupRuntimeDiagnostics() {
    const node = this.ui['runtime-diag'];
    if (!node) return;
    node.hidden = !this.diagMode;
    document.getElementById('game-shell')?.classList.toggle('diag-active', this.diagMode);
  }

  updateRuntimeDiagnostics(dt, updateMs, renderMs) {
    if (!this.diagMode || !this.ui['runtime-diag']) return;
    this.diagAccumulator += dt;
    this.diagFrames += 1;
    this.diagFrameCost += dt * 1000;
    this.diagUpdateMs += updateMs;
    this.diagRenderMs += renderMs;
    if (this.diagAccumulator < 0.5) return;
    const fps = this.diagFrames / this.diagAccumulator;
    const frameMs = this.diagFrameCost / this.diagFrames;
    const update = this.diagUpdateMs / this.diagFrames;
    const render = this.diagRenderMs / this.diagFrames;
    const canvas = this.renderer.domElement;
    const rigType = this.player?.userData?.rig?.type ?? 'loading';
    const sw = navigator.serviceWorker?.controller ? 'active' : ('serviceWorker' in navigator ? 'waiting' : 'off');
    const errors = window.__VH_ERRORS__?.length ? ` · ERR ${window.__VH_ERRORS__.length}` : '';
    const rendererName = (this.rendererName || 'WebGL').replace(/\s+/g, ' ').slice(0, 54);
    const bootMs = window.__VH_BOOT_DURATION_MS__;
    this.ui['runtime-diag'].textContent = [
      `${window.__VH_VERSION__ ?? 'dev'} · ${QUALITY_PRESETS[this.quality]?.label ?? this.quality} · ${fps.toFixed(0)} FPS`,
      `${frameMs.toFixed(1)}ms · U ${update.toFixed(1)} / R ${render.toFixed(1)} · ${this.renderScale.toFixed(2)}×`,
      `DPR ${(window.devicePixelRatio || 1).toFixed(2)} · render ${this.canvasPixelRatio.toFixed(2)}× · ${canvas.width}×${canvas.height}`,
      `Bloom ${this.bloomPass?.enabled ? 'on' : 'off'} · ${rigType} · SW ${sw}${errors}`,
      `ENV ${this.environment?.clockLabel() ?? '--:--'} · ${this.environment?.weatherLabel() ?? '--'} · rain ${((this.environment?.rainBlend ?? 0) * 100).toFixed(0)}% · heat ${this.heat}`,
      bootMs ? `boot ${(bootMs / 1000).toFixed(1)}s · ${rendererName}` : rendererName,
    ].join('\n');
    this.diagAccumulator = 0;
    this.diagFrames = 0;
    this.diagFrameCost = 0;
    this.diagUpdateMs = 0;
    this.diagRenderMs = 0;
  }

  startReminder() {
    document.getElementById('loading')?.classList.add('gone');
  }

  interact() {
    if (!this.started || this.paused || this.carjackState) return;
    if (this.mode === 'vehicle') {
      this.exitVehicle();
      return;
    }
    const nearbyInterior = this.interiorSystem?.findNearby(this.player.position);
    if (nearbyInterior) {
      this.interiorSystem.enter(nearbyInterior.id);
      return;
    }

    let car = this.nearVehicle;
    if (car && (!car.visible || car.userData.vehicle.destroyed)) car = null;
    if (car && this.vehicleInteractionGap(car) > 5.0) car = null;
    car ??= this.findNearestVehicleByGap(5.0);
    if (!car) {
      const nearby = this.findNearestVehicle(10);
      if (nearby) {
        this.toast(`再靠近一点 · <b>${nearby.userData.vehicle.label}</b>`);
      } else {
        this.toast('附近没有可夺取的车辆');
      }
      return;
    }

    const data = car.userData.vehicle;
    // A car chosen for a carjack must stop before the approach animation,
    // otherwise path traffic drives away underneath the interaction.
    car.userData.traffic = false;
    car.userData.route = null;
    data.speed = 0;
    data.chasing = false;
    const right = new THREE.Vector3(Math.cos(car.rotation.y), 0, -Math.sin(car.rotation.y));
    const forward = new THREE.Vector3(Math.sin(car.rotation.y), 0, Math.cos(car.rotation.y));
    const side = Math.sign((this.player.position.x - car.position.x) * right.x + (this.player.position.z - car.position.z) * right.z) || 1;
    const sideName = side < 0 ? 'left' : 'right';
    const hasOccupant = Boolean(data.driver || (car.userData.traffic && !car.userData.parked));
    const door = car.position.clone()
      .addScaledVector(right, side * (data.config.width * 0.5 + 0.58))
      .addScaledVector(forward, data.type === 'truck' ? 0.22 : 0.42);
    door.y = this.city.getGroundHeight(door.x, door.z);
    setVehicleDoorOpen(car, 'left', 0);
    setVehicleDoorOpen(car, 'right', 0);
    const enterAt = hasOccupant ? 1.16 : 0.42;
    const enterDuration = hasOccupant ? 0.68 : 0.5;
    this.carjackState = {
      car,
      timer: 0,
      total: enterAt + enterDuration + 0.04,
      enterAt,
      enterDuration,
      approachDuration: hasOccupant ? 0.42 : 0.28,
      grabAt: hasOccupant ? 0.54 : Infinity,
      side,
      sideName,
      hasOccupant,
      door,
      right,
      forward,
      start: this.player.position.clone(),
      driverPulled: false,
      ejectedDriver: null,
      grabbed: false,
    };
    this.footSpeed = 0;
    this.player.rotation.y = Math.atan2(car.position.x - this.player.position.x, car.position.z - this.player.position.z);
    this.cameraYaw = Math.atan2(car.position.x - this.player.position.x, car.position.z - this.player.position.z);
    this.cameraDistance = Math.min(this.cameraDistance, data.type === 'truck' ? 6.1 : 4.9);
    playCharacterAction(this.player, 'Interact', { fade: 0.08, timeScale: 1.18 });
    this.audio.carjack();
    this.ui.prompt.classList.add('visible');
    this.ui.prompt.classList.add('busy');
    this.ui['prompt-copy'].textContent = hasOccupant ? '拉下司机…' : '上车中…';
    this.ui.prompt.querySelector('kbd').textContent = '…';
  }

  vehicleInteractionGap(car) {
    const data = car.userData.vehicle;
    const dx = this.player.position.x - car.position.x;
    const dz = this.player.position.z - car.position.z;
    const rightX = Math.cos(car.rotation.y);
    const rightZ = -Math.sin(car.rotation.y);
    const forwardX = Math.sin(car.rotation.y);
    const forwardZ = Math.cos(car.rotation.y);
    const localX = dx * rightX + dz * rightZ;
    const localZ = dx * forwardX + dz * forwardZ;
    const halfWidth = data.config.width * 0.5;
    const halfLength = data.config.length * 0.5;
    const closestX = clamp(localX, -halfWidth, halfWidth);
    const closestZ = clamp(localZ, -halfLength, halfLength);
    return Math.hypot(localX - closestX, localZ - closestZ);
  }

  findNearestVehicleByGap(maxGap = 5.0) {
    let best = null;
    let bestGap = maxGap;
    for (const car of this.vehicles) {
      if (car === this.playerCar || !car.visible || car.userData.vehicle.destroyed) continue;
      const dx = car.position.x - this.player.position.x;
      const dz = car.position.z - this.player.position.z;
      if (dx * dx + dz * dz > 12 * 12) continue;
      const gap = this.vehicleInteractionGap(car);
      if (gap < bestGap) {
        best = car;
        bestGap = gap;
      }
    }
    return best;
  }

  findNearestVehicle(maxDistance = 7.2) {
    const origin = this.player.position;
    let best = null;
    let bestDist = maxDistance;
    for (const car of this.vehicles) {
      if (car === this.playerCar || !car.visible || car.userData.vehicle.destroyed) continue;
      const dx = car.position.x - origin.x;
      const dz = car.position.z - origin.z;
      const dist = Math.hypot(dx, dz);
      if (dist < bestDist) {
        best = car;
        bestDist = dist;
      }
    }
    return best;
  }

  enterVehicle(car, options = {}) {
    const data = car.userData.vehicle;
    if (!data || data.destroyed) return;
    cancelCharacterAction(this.player, 0.08);
    const wasTraffic = Boolean(car.userData.traffic && !car.userData.parked);
    if (wasTraffic && !options.driverPulled) this.ejectDriver(car, { animated: false, fromSeat: true });
    car.userData.route = null;
    car.userData.traffic = false;
    car.userData.parked = false;
    data.isPlayer = true;
    data.occupied = true;
    data.chasing = false;
    this.crouching = false;
    setVehicleDoorOpen(car, 'left', 0);
    setVehicleDoorOpen(car, 'right', 0);
    this.playerCar = car;
    this.effects?.setPlayerVehicle(car);
    if (!this.rememberVehicleSafePose(car)) {
      this.recoverVehicleFromWorld(car, data.config.width * 0.5, data.config.length * 0.5);
    }
    const motorcycle = data.type === 'motorcycle';
    this.player.visible = motorcycle;
    this.mode = 'vehicle';
    this.stopTouchFire?.();
    if (motorcycle) {
      this.player.rotation.order = 'YXZ';
      this.syncMotorcycleRider(car, 0);
      playCharacterAction(this.player, 'DriveLoop', { fade: 0.12, loop: true });
    }
    const rig = this.player.userData.rig;
    if (rig?.weapon) rig.weapon.group.visible = false;
    car.userData.vehicle.wheels.forEach((wheel) => { wheel.steer.visible = true; });
    this.ui['weapon-hud'].classList.remove('visible');
    this.ui.reticle.classList.remove('armed');
    this.updateTouchHud();
    this.vehicleSpeed = Math.abs(data.speed) < 2 ? 0 : data.speed;
    this.cameraYaw = car.rotation.y;
    this.cameraTilt = 0.02;
    this.cameraDistance = data.type === 'motorcycle' ? (this.isMobile ? 4.5 : 4.8) : (this.isMobile ? 7.2 : 7.6);
    this.audio.carjack();
    this.audio.startRadio();
    this.updateRadioHud();
    const firstSteal = this.objectiveState === 'steal';
    this.ui.prompt.classList.remove('busy');
    if (firstSteal) {
      this.startContract(this.mission.nextIndex);
      this.toast(`已夺取 <b>${data.label}</b> · ${this.mission.active?.title ?? '新合同'}`);
    } else {
      this.toast(`已夺取 <b>${data.label}</b> · 合约继续进行`);
    }
    // Taking a street car is the core fantasy here. It must not create heat;
    // violence, gunfire and lethal driving are the crimes that summon police.
    this.ui['drive-hud'].classList.add('visible');
    this.cinematicBars(0.7);
    this.scheduleSave('vehicle-entered', 500);
  }

  ejectDriver(car, options = {}) {
    car.userData.driverEjected = true;
    if (car.userData.vehicle.driver) car.userData.vehicle.driver.visible = false;
    const npc = createDetailedCharacter({ seed: this.rng(), modular: true });
    const right = new THREE.Vector3(Math.cos(car.rotation.y), 0, -Math.sin(car.rotation.y));
    const forward = new THREE.Vector3(Math.sin(car.rotation.y), 0, Math.cos(car.rotation.y));
    const side = right.clone().multiplyScalar(options.side ?? 1);
    const seat = car.position.clone().addScaledVector(right, -0.28);
    const outside = car.position.clone()
      .addScaledVector(side, car.userData.vehicle.config.width * 0.5 + 1.05)
      .addScaledVector(forward, 0.5);
    outside.y = this.city.getGroundHeight(outside.x, outside.z);
    npc.position.copy(options.fromSeat ? seat : outside);
    npc.position.y = this.city.getGroundHeight(npc.position.x, npc.position.z);
    npc.rotation.y = Math.atan2(side.x, side.z);
    npc.userData.route = null;
    npc.userData.flee = options.animated ? null : { timer: 3.8, direction: side.clone() };
    npc.userData.carjackEject = options.animated
      ? {
        elapsed: 0,
        duration: 0.72,
        from: npc.position.clone(),
        to: outside,
        direction: side.clone(),
        tumbleSign: side.x >= 0 ? 1 : -1,
      }
      : null;
    npc.userData.health = 100;
    npc.userData.dead = false;
    if (options.animated) playCharacterAction(npc, 'Hit', { fade: 0.05, timeScale: 1.08, hold: true });
    this.scene.add(npc);
    this.pedestrians.push(npc);
    this.showSubtitle(options.animated ? '拽住司机 · 拉出驾驶位。' : '驾驶员被赶下了车。', 2.1);
    return npc;
  }

  exitVehicle() {
    if (!this.playerCar) return;
    const car = this.playerCar;
    const data = car.userData.vehicle;
    this.vehicleSpeed = 0;
    data.speed = 0;
    data.isPlayer = false;
    data.occupied = false;
    const right = this.temp.right.set(Math.cos(car.rotation.y), 0, -Math.sin(car.rotation.y));
    const forward = new THREE.Vector3(Math.sin(car.rotation.y), 0, Math.cos(car.rotation.y));
    const sideOffset = data.config.width * 0.5 + 1.35;
    const endOffset = data.config.length * 0.5 + 1.15;
    const exitOffsets = [
      [sideOffset, 0],
      [-sideOffset, 0],
      [0, endOffset],
      [0, -endOffset],
      [sideOffset, 1.25],
      [-sideOffset, 1.25],
      [sideOffset, -1.25],
      [-sideOffset, -1.25],
    ];
    const isClear = (point) => {
      if (point.x < this.worldBounds.minX || point.x > this.waterEdgeX - 0.4
        || point.z < this.worldBounds.minZ || point.z > this.worldBounds.maxZ) return false;
      for (const collider of this.queryColliders(this.walkingColliderIndex, point.x, point.z, 1.2)) {
        const hit = collider.polygon
          ? circleVsPolygon(point, 0.45, collider.polygon)
          : circleVsAABB(point, 0.45, collider);
        if (hit) return false;
      }
      for (const other of this.vehicles) {
        if (other === car || !other.visible) continue;
        const otherData = other.userData.vehicle;
        if (circleVsOBB(
          point,
          0.45,
          other.position.x,
          other.position.z,
          otherData.config.width * 0.5 + 0.06,
          otherData.config.length * 0.5 + 0.06,
          other.rotation.y,
        )) return false;
      }
      return true;
    };
    let candidate = car.position.clone().addScaledVector(right, sideOffset);
    candidate.y = 0;
    let foundClearExit = false;
    for (const [side, depth] of exitOffsets) {
      const test = car.position.clone().addScaledVector(right, side).addScaledVector(forward, depth);
      test.y = 0;
      if (isClear(test)) {
        candidate = test;
        foundClearExit = true;
        break;
      }
    }
    // If the vehicle itself is wedged against a wall or partially inside a
    // collision volume, the fixed door offsets can all fail. Search outward in
    // rings so the player is still placed on a walkable point instead of being
    // ejected into the facade.
    if (!foundClearExit) {
      for (let radius = 1.8; radius <= 7.2 && !foundClearExit; radius += 0.9) {
        for (let step = 0; step < 12; step += 1) {
          const angle = (step / 12) * Math.PI * 2;
          const test = new THREE.Vector3(
            car.position.x + Math.cos(angle) * radius,
            0,
            car.position.z + Math.sin(angle) * radius,
          );
          if (isClear(test)) {
            candidate = test;
            foundClearExit = true;
            break;
          }
        }
      }
    }
    candidate.x = clamp(candidate.x, this.worldBounds.minX, this.waterEdgeX - 0.4);
    candidate.z = clamp(candidate.z, this.worldBounds.minZ, this.worldBounds.maxZ);
    candidate.y = this.city.getGroundHeight(candidate.x, candidate.z);
    cancelCharacterAction(this.player, 0.12);
    this.player.position.copy(candidate);
    this.player.visible = true;
    this.player.rotation.set(0, car.rotation.y + Math.PI / 2, 0, 'YXZ');
    this.playerCar = null;
    this.effects?.setPlayerVehicle(null);
    this.mode = 'foot';
    this.crouching = false;
    if (this.weapon.equipped) {
      const rig = this.player.userData.rig;
      if (rig?.weapon) rig.weapon.group.visible = true;
      this.ui['weapon-hud'].classList.add('visible');
      this.ui.reticle.classList.add('armed');
    }
    this.footSpeed = 0;
    this.verticalVelocity = 0;
    this.onGround = true;
    this.ui['drive-hud'].classList.remove('visible');
    this.audio.stopRadio();
    this.audio.exit();
    this.updateTouchHud();
    if (this.playerUpgradePending) this.tryUpgradePlayerModel();
    this.toast('已下车');
    this.scheduleSave('vehicle-exited', 500);
  }

  updateRadioHud() {
    const station = this.audio.getRadioStation();
    if (!station) return;
    this.ui['radio-station'].textContent = station.name;
    this.ui['radio-track'].textContent = station.track;
  }

  cycleRadio() {
    if (!this.started || this.paused) return;
    if (this.mode !== 'vehicle') {
      this.toast('车载电台仅能在驾驶时使用');
      return;
    }
    const station = this.audio.nextRadio();
    this.updateRadioHud();
    this.audio.startRadio();
    this.toast(`<b>${station.name}</b> · ${station.track}`);
  }

  toggleCameraView() {
    if (!this.started || this.paused) return;
    if (this.mode !== 'vehicle' || !this.playerCar) {
      this.toast('驾驶时才能切换车内视角');
      return;
    }
    this.cameraMode = this.cameraMode === 'cockpit' ? 'chase' : 'cockpit';
    this.cameraYaw = this.playerCar.rotation.y;
    this.cameraTilt = 0;
    this.lastLookTime = this.elapsed;
    this.toast(this.cameraMode === 'cockpit' ? '车内视角开启 · V 返回追尾视角' : '追尾视角开启');
  }

  hasCrimeWitness(position, range = 34) {
    const origin = position ?? this.player.position;
    const rangeSq = range * range;
    for (const npc of this.pedestrians) {
      if (!npc.visible || npc.userData.dead || npc.userData.removed) continue;
      const dx = npc.position.x - origin.x;
      const dz = npc.position.z - origin.z;
      if (dx * dx + dz * dz <= rangeSq) return true;
    }
    return false;
  }

  hasPoliceNearby(position, range = 65) {
    const origin = position ?? this.player.position;
    return this.policeCars.some((car) => car.visible && car.position.distanceTo(origin) <= range);
  }

  reportCrime(severity = 1, position = null, options = {}) {
    const origin = position ?? this.player.position;
    const witnessed = options.force || this.hasCrimeWitness(origin, options.witnessRange ?? 34);
    const policeNearby = this.hasPoliceNearby(origin, options.policeRange ?? 65);
    if (!witnessed && !policeNearby && this.heat <= 0) return false;
    const next = Math.min(5, Math.max(this.heat, severity));
    this.setWanted(next);
    if (!options.silent) {
      this.toast(witnessed ? `犯罪已被目击 · <b>HEAT ${Math.ceil(next)}</b>` : `警方收到报告 · <b>HEAT ${Math.ceil(next)}</b>`);
    }
    return true;
  }

  isPlayerSpottedByPolice() {
    if (this.heat <= 0 || !this.policeActive) return false;
    const target = this.mode === 'vehicle' && this.playerCar ? this.playerCar.position : this.player.position;
    for (const car of this.policeCars) {
      const data = car.userData.vehicle;
      if (!data?.chasing || !car.visible) continue;
      const distance = car.position.distanceTo(target);
      if (distance > (this.heat >= 4 ? 92 : 76)) continue;
      const origin = this.temp.v1.set(car.position.x, car.position.y + 1.1, car.position.z);
      const end = this.temp.v2.set(target.x, target.y + 0.9, target.z);
      const direction = this.temp.v3.copy(end).sub(origin);
      const length = direction.length();
      if (length < 0.01) return true;
      direction.multiplyScalar(1 / length);
      if (this.shotObstacleDistance(origin, direction, length + 1) >= length - 1) return true;
    }
    return false;
  }

  setWanted(level) {
    const previous = this.heat;
    this.heat = clamp(level, 0, 5);
    this.starElements.forEach((star, index) => star.classList.toggle('on', index < this.heat));
    this.ui.wanted.classList.toggle('active', this.heat > 0);
    if (this.heat > 0) {
      const target = this.mode === 'vehicle' && this.playerCar ? this.playerCar.position : this.player.position;
      this.policePhase = 'pursuit';
      this.policeSearchTimer = 0;
      this.policeSearchDuration = 0;
      this.policeSearchRadius = 50 + this.heat * 12;
      this.policeLastKnown.copy(target);
      this.policeSearchCenter.copy(target);
      this.heatTimer = 42 + this.heat * 12;
      if (previous === 0) {
        this.policeActive = false;
        this.policeRespondAt = this.elapsed + Math.max(2.8, 6.2 - this.heat * 0.55);
        this.audio.setHeat(0);
      } else if (this.policeActive) {
        this.refreshPoliceResponse();
      }
      if (this.heat >= 3 && !this.nextRoadblockAt) {
        this.nextRoadblockAt = this.elapsed + Math.max(12, 25 - this.heat * 2);
      }
      if (this.heat < 3) this.clearPoliceRoadblock();
    } else {
      this.heatTimer = 0;
      this.policePhase = 'clear';
      this.policeSearchTimer = 0;
      this.policeSearchDuration = 0;
      this.clearPoliceResponse();
    }
    this.updateWantedHud();
  }

  policeUnitsForHeat() {
    return [0, 2, 3, 5, 6, 7][clamp(Math.ceil(this.heat), 0, 5)] ?? 0;
  }

  ensurePoliceUnits(count) {
    while (this.policeCars.length < count) {
      const index = this.policeCars.length;
      const car = this.createCarAt('police', 0xe9edf2, this.city.spawn.x - 90 - index * 6, this.city.spawn.z - 180, Math.PI, true);
      car.userData.police = true;
      car.userData.policeIndex = index;
      car.userData.traffic = false;
      car.userData.route = null;
      car.userData.vehicle.speed = 0;
      car.userData.vehicle.chasing = false;
      car.visible = false;
      this.policeCars.push(car);
    }
  }

  refreshPoliceResponse() {
    if (!this.policeActive) return;
    const activeCount = this.policeUnitsForHeat();
    this.ensurePoliceUnits(activeCount);
    const playerTarget = this.mode === 'vehicle' && this.playerCar ? this.playerCar.position : this.player.position;
    const target = this.policePhase === 'search' ? this.policeSearchCenter : playerTarget;
    const heading = this.mode === 'vehicle' && this.playerCar ? this.playerCar.rotation.y : this.cameraYaw;
    const behindX = target.x - Math.sin(heading) * 92;
    const behindZ = target.z - Math.cos(heading) * 92;
    this.policeCars.forEach((car, index) => {
      const data = car.userData.vehicle;
      const active = index < activeCount;
      const wasChasing = Boolean(data.chasing);
      car.userData.policeUnitActive = active;
      data.chasing = active;
      if (!active) {
        data.speed = 0;
        car.visible = false;
        return;
      }
      car.visible = true;
      car.userData.traffic = false;
      car.userData.route = null;
      if (!wasChasing) {
        const lane = (index % 2 === 0 ? -1 : 1) * (4.8 + Math.floor(index / 2) * 2.8);
        car.position.set(
          clamp(behindX + Math.cos(heading) * lane, this.worldBounds.minX + 10, this.waterEdgeX - 10),
          0.16,
          clamp(behindZ + Math.floor(index / 2) * 12, this.worldBounds.minZ + 10, this.worldBounds.maxZ - 10),
        );
        car.rotation.y = heading;
        data.speed = 15;
      }
    });
    this.updateWantedHud();
  }

  clearPoliceResponse() {
    this.policeActive = false;
    this.policeRespondAt = 0;
    this.nextRoadblockAt = 0;
    this.audio.setHeat(0);
    for (const car of this.policeCars) {
      car.userData.vehicle.chasing = false;
      car.userData.policeUnitActive = false;
      car.userData.vehicle.speed = 0;
      car.visible = false;
    }
    this.clearPoliceRoadblock();
    this.updateWantedHud();
  }

  activatePolice() {
    if (this.policeActive) return;
    this.policeActive = true;
    this.audio.setHeat(this.heat);
    if (this.heat >= 3) this.nextRoadblockAt = this.elapsed + Math.max(12, 25 - this.heat * 2);
    this.refreshPoliceResponse();
    this.toast(`<b>通缉 ${this.heat} 星</b> · ${this.policeUnitsForHeat()} 辆警车响应`);
  }

  updateWantedHud() {
    if (!this.ui['wanted-copy']) return;
    const units = this.policeCars.filter((car) => car.userData.vehicle.chasing).length;
    if (this.heat <= 0) {
      this.ui['wanted-copy'].textContent = 'CLEAR';
      this.ui.wanted.dataset.phase = 'clear';
      return;
    }
    this.ui.wanted.dataset.phase = this.policePhase;
    if (this.policePhase === 'search') {
      const remaining = Math.max(0, Math.ceil(this.policeSearchDuration - this.policeSearchTimer));
      this.ui['wanted-copy'].textContent = `SEARCH · ${remaining}s · BREAK SIGHT`;
    } else {
      const label = this.roadblockCars.length ? 'ROADBLOCK' : this.heat >= 4 ? 'PURSUIT' : 'PATROL';
      this.ui['wanted-copy'].textContent = `${label} · ${units} UNITS`;
    }
  }

  spawnPoliceRoadblock() {
    if (this.heat < 3 || this.roadblockCars.length) return;
    const target = this.mode === 'vehicle' && this.playerCar ? this.playerCar.position : this.player.position;
    const heading = this.mode === 'vehicle' && this.playerCar ? this.playerCar.rotation.y : this.cameraYaw;
    const forward = new THREE.Vector3(Math.sin(heading), 0, Math.cos(heading));
    const right = new THREE.Vector3(Math.cos(heading), 0, -Math.sin(heading));
    const center = target.clone().addScaledVector(forward, 78);
    for (let i = 0; i < 2; i += 1) {
      const position = center.clone().addScaledVector(right, i ? 3.5 : -3.5);
      position.x = clamp(position.x, this.worldBounds.minX + 4, this.waterEdgeX - 4);
      position.z = clamp(position.z, this.worldBounds.minZ + 4, this.worldBounds.maxZ - 4);
      const car = this.createCarAt('police', 0xe9edf2, position.x, position.z, heading + Math.PI / 2, true);
      car.userData.police = true;
      car.userData.roadblock = true;
      car.userData.traffic = false;
      car.userData.parked = true;
      car.userData.route = null;
      car.userData.vehicle.chasing = false;
      car.userData.vehicle.speed = 0;
      this.roadblockCars.push(car);
    }
    this.nextRoadblockAt = this.elapsed + 24;
    this.audio.tone(72, 0.2, 'square', 0.04);
    this.toast('<b>POLICE ROADBLOCK</b> · 前方道路封锁');
    this.updateWantedHud();
  }

  clearPoliceRoadblock() {
    if (!this.roadblockCars.length) {
      this.nextRoadblockAt = this.heat >= 3 ? this.elapsed + 18 : 0;
      this.updateWantedHud();
      return;
    }
    const blocked = new Set(this.roadblockCars);
    for (const car of this.roadblockCars) {
      releaseBlobShadows(car);
      disposeVehicleGeometry(car);
      this.scene.remove(car);
    }
    this.vehicles = this.vehicles.filter((car) => !blocked.has(car));
    this.roadblockCars = [];
    this.nextRoadblockAt = this.heat >= 3 ? this.elapsed + 18 : 0;
    this.updateWantedHud();
  }

  formatContractTime(seconds) {
    const safe = Math.max(0, Math.ceil(seconds));
    return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`;
  }

  startContract(index = this.mission.nextIndex) {
    if (!this.contracts?.length) return;
    const contract = this.contracts[index % this.contracts.length];
    this.contractIndex = contract.index;
    this.mission.active = contract;
    this.mission.phase = 'pickup';
    this.mission.deadline = 0;
    this.mission.remaining = 0;
    this.mission.phaseTimer = 0;
    this.mission.lastResult = 'active';
    this.objectiveCompleted = false;
    this.setObjectiveState('pickup');
    this.updateContractHud();
    this.showSubtitle(`<b>新合同 · ${contract.title}</b> · ${contract.client} 在 ${contract.pickup.road} 等你。`, 4.2);
    this.scheduleSave('contract-start', 400);
  }

  beginContractDelivery() {
    const contract = this.mission.active;
    if (!contract || this.mission.phase !== 'pickup') return;
    this.mission.phase = 'deliver';
    this.mission.deadline = this.elapsed + contract.time;
    this.mission.remaining = contract.time;
    this.objectiveCompleted = false;
    this.setObjectiveState('deliver');
    this.updateContractHud();
    this.audio.tone(530, 0.11, 'triangle', 0.035);
    this.toast(`已接货 · <b>${this.formatContractTime(contract.time)}</b> 内送达`);
    this.showSubtitle(`<b>${contract.title}</b> · 货已上车，沿导航驶向 ${contract.dropoff.road}。`, 4.2);
    this.scheduleSave('cargo-picked-up', 350);
  }

  completeContract() {
    const contract = this.mission.active;
    if (!contract || this.mission.phase !== 'deliver') return;
    const remaining = Math.max(0, this.mission.deadline - this.elapsed);
    const timeBonus = Math.floor(remaining * 7);
    const streakBonus = this.mission.streak * 180;
    const reward = contract.reward + timeBonus + streakBonus;
    this.cash += reward;
    this.contractTotalEarned += reward;
    const careerResult = this.career.recordContractCompleted(reward);
    this.mission.streak += 1;
    this.mission.lastResult = 'complete';
    this.mission.nextIndex = (contract.index + 1) % this.contracts.length;
    this.mission.phase = 'intermission';
    this.mission.phaseTimer = 3.1;
    this.objectiveCompleted = true;
    this.ui.wallet.querySelector('b').textContent = `$${formatMoney(this.cash)}`;
    this.setObjectiveState('intermission');
    this.updateContractHud();
    this.audio.tone(660, 0.12, 'triangle', 0.04);
    setTimeout(() => this.audio.tone(880, 0.16, 'triangle', 0.035), 110);
    this.toast(`合同完成 · <b>+$${formatMoney(reward)}</b> · 连送 x${this.mission.streak}${careerResult.leveledUp ? ' · <b>LEVEL UP</b>' : ''}`);
    this.showSubtitle(`<b>DELIVERY COMPLETE</b> · ${contract.client} 已签收。剩余时间奖励 $${formatMoney(timeBonus)}。`, 4.2);
    this.updateCareerHud();
    this.scheduleSave('contract-complete', 250);
    this.cinematicBars(0.8);
  }

  failContract() {
    const contract = this.mission.active;
    if (!contract || this.mission.phase !== 'deliver') return;
    this.mission.streak = 0;
    this.career.recordContractFailed();
    this.mission.lastResult = 'expired';
    this.mission.nextIndex = (contract.index + 1) % this.contracts.length;
    this.mission.phase = 'intermission';
    this.mission.phaseTimer = 2.8;
    this.mission.remaining = 0;
    this.setObjectiveState('intermission');
    this.updateContractHud();
    this.audio.tone(95, 0.22, 'sawtooth', 0.035);
    this.toast('合同超时 · <b>连送中断</b>');
    this.showSubtitle('<b>DELIVERY EXPIRED</b> · 客户取消了订单，准备接下一单。', 3.8);
    this.updateCareerHud();
    this.scheduleSave('contract-failed', 250);
  }

  resetMission() {
    this.mission.phase = 'steal';
    this.mission.active = null;
    this.mission.nextIndex = 0;
    this.mission.deadline = 0;
    this.mission.remaining = 0;
    this.mission.phaseTimer = 0;
    this.mission.streak = 0;
    this.mission.lastResult = 'reset';
    this.objectiveCompleted = false;
    this.setObjectiveState('steal');
    this.updateContractHud();
  }

  updateMission(dt) {
    if (this.mission.phase === 'intermission') {
      this.mission.phaseTimer -= dt;
      if (this.mission.phaseTimer <= 0) this.startContract(this.mission.nextIndex);
      return;
    }
    if (this.mission.phase !== 'deliver') return;
    this.mission.remaining = Math.max(0, this.mission.deadline - this.elapsed);
    if (this.mission.remaining <= 0) this.failContract();
  }

  setObjectiveState(state) {
    this.objectiveState = state;
    const active = this.mission.active;
    const objective = this.ui['objective-card'];
    if (objective) objective.dataset.state = state;
    if (this.objectiveMarker) {
      const deliver = state === 'deliver';
      this.objectiveMarker.userData.ring.material.color.setHex(deliver ? 0xff4f87 : 0xffc85a);
      this.objectiveMarker.userData.beam.material.color.setHex(deliver ? 0xff4f87 : 0xffb93d);
      this.objectiveMarker.userData.diamond.material.color.setHex(deliver ? 0xff86ab : 0xffcf75);
      this.objectiveMarker.userData.diamond.material.emissive.setHex(deliver ? 0xff245f : 0xff9d32);
    }
    if (state === 'steal') {
      this.objectiveTarget = this.spawnCar ? this.spawnCar.position.clone() : null;
      this.ui['objective-eyebrow'].textContent = 'STREET HUSTLE';
      this.ui['objective-title'].textContent = '抢下街边的车';
      this.ui['objective-copy'].textContent = this.touchMode ? '靠近车辆，点按 E 夺取方向盘' : '靠近车辆，按 E 夺取方向盘';
      this.ui['objective-distance'].textContent = '目标就在前方';
    } else if (state === 'pickup' && active) {
      this.objectiveTarget = new THREE.Vector3(active.pickup.x, active.pickup.y, active.pickup.z);
      this.ui['objective-eyebrow'].textContent = `JOB ${String(active.index + 1).padStart(2, '0')} · PICKUP`;
      this.ui['objective-title'].textContent = `取件 · ${active.title}`;
      this.ui['objective-copy'].textContent = `${active.client} · 驶入 ${active.pickup.road} 的金色接货点`;
      this.ui['objective-distance'].textContent = '等待导航';
    } else if (state === 'deliver' && active) {
      this.objectiveTarget = new THREE.Vector3(active.dropoff.x, active.dropoff.y, active.dropoff.z);
      this.ui['objective-eyebrow'].textContent = `JOB ${String(active.index + 1).padStart(2, '0')} · DELIVERY`;
      this.ui['objective-title'].textContent = `送往 ${active.title}`;
      this.ui['objective-copy'].textContent = `${active.client} · 在计时结束前抵达粉色交付点`;
      this.ui['objective-distance'].textContent = '等待导航';
    } else if (state === 'intermission') {
      this.objectiveTarget = null;
      this.ui['objective-eyebrow'].textContent = 'CONTRACT STATUS';
      this.ui['objective-title'].textContent = this.mission.lastResult === 'complete' ? '合同完成' : '合同超时';
      this.ui['objective-copy'].textContent = this.mission.lastResult === 'complete'
        ? `本单已结算 · 连送 x${this.mission.streak} · 下一单即将派发`
        : '连送已中断 · 下一单即将派发';
      this.ui['objective-distance'].textContent = 'NEXT JOB';
      if (this.objectiveMarker) this.objectiveMarker.visible = false;
    } else {
      this.objectiveTarget = null;
      this.ui['objective-eyebrow'].textContent = 'FREEROAM';
      this.ui['objective-title'].textContent = '城市属于你';
      this.ui['objective-copy'].textContent = '自由探索，随时抢下另一辆车';
      this.ui['objective-distance'].textContent = '∞';
    }
  }

  updateObjective() {
    if (!this.objectiveTarget) return;
    const position = this.mode === 'vehicle' && this.playerCar ? this.playerCar.position : this.player.position;
    const dist = Math.hypot(position.x - this.objectiveTarget.x, position.z - this.objectiveTarget.z);
    this.ui['objective-distance'].textContent = dist < (this.objectiveState === 'steal' ? 7.5 : 14) ? '就在附近' : `${Math.round(dist)} M`;
    this.objectiveMarker.position.set(this.objectiveTarget.x, this.city.getGroundHeight(this.objectiveTarget.x, this.objectiveTarget.z) + 0.03, this.objectiveTarget.z);
    this.objectiveMarker.visible = true;
    const driving = this.mode === 'vehicle' && this.playerCar;
    if (dist < 13 && !this.objectiveCompleted && this.mission.phase === 'pickup') {
      if (driving) {
        this.beginContractDelivery();
        return;
      }
      if (this.elapsed > (this.mission.lastHintAt ?? 0) + 4) {
        this.mission.lastHintAt = this.elapsed;
        this.showSubtitle('<b>需要车辆</b> · 取件和交付都必须驾驶车辆完成。', 2.8);
      }
    }
    if (dist < 14 && !this.objectiveCompleted && this.mission.phase === 'deliver') {
      if (driving) this.completeContract();
      else if (this.elapsed > (this.mission.lastHintAt ?? 0) + 4) {
        this.mission.lastHintAt = this.elapsed;
        this.showSubtitle('<b>需要车辆</b> · 返回车上完成本次交付。', 2.8);
      }
    }
    if (this.objectiveState === 'steal' && this.spawnCar) {
      this.objectiveMarker.position.set(this.spawnCar.position.x, this.spawnCar.position.y + 0.03, this.spawnCar.position.z);
    }
  }

  updateContractHud() {
    const strip = this.ui['contract-strip'];
    if (!strip) return;
    const active = this.mission.active;
    const visible = Boolean(active) && ['pickup', 'deliver', 'intermission'].includes(this.mission.phase);
    strip.hidden = !visible;
    if (!visible) return;
    this.ui['contract-number'].textContent = String(active.index + 1).padStart(2, '0');
    this.ui['contract-reward'].textContent = `$${formatMoney(active.reward)}`;
    this.ui['contract-streak'].textContent = `x${this.mission.streak}`;
    const delivering = this.mission.phase === 'deliver';
    this.ui['contract-timer'].textContent = delivering
      ? this.formatContractTime(this.mission.remaining)
      : this.mission.phase === 'intermission' ? '--:--' : 'READY';
    strip.classList.toggle('urgent', delivering && this.mission.remaining <= 15);
    const fill = this.ui['contract-timer-fill'];
    fill.style.width = delivering ? `${clamp(this.mission.remaining / active.time, 0, 1) * 100}%` : '0%';
  }

  update(dt) {
    if (this.worldResetPending) {
      this.worldResetPending = false;
      this.resetWorldForRespawn();
    }
    if (this.mode === 'foot') this.updateFoot(dt);
    else this.updateDriving(dt);
    this.updateStreetRace(dt);
    this.updateWeapon(dt);
    this.updatePickups(dt);
    this.updateTraffic(dt);
    this.updateHeroVehicleLod();
    this.updateVehicleDamage(dt);
    this.effects?.update(dt, this.vehicles, this.camera.position);
    this.updatePedestrians(dt);
    this.updateAmbientPopulation(dt);
    this.updatePolice(dt);
    if (this.health <= 0) {
      this.respawn('WASTED');
      return;
    }
    this.updateHeat(dt);
    this.updateMission(dt);
    this.updateInteractionPrompt();
    this.updateObjective();
    this.updateMarker(dt);
    this.updateInteriorMarkers();
    this.routeAccumulator += dt;
    if (this.routeAccumulator > 0.55) {
      this.routeAccumulator = 0;
      this.updateNavigationRoute();
    }

    this.heatTimer = Math.max(0, this.heatTimer);
    this.meleeCooldown = Math.max(0, this.meleeCooldown - dt);
    this.damageFlash = Math.max(0, this.damageFlash - dt * 2.8);
    this.ui['damage-vignette'].style.opacity = String(this.damageFlash * 0.72);
    this.audio.updateVehicle(this.vehicleSpeed, this.getThrottle(), this.mode === 'vehicle');

    this.saveAccumulator += dt;
    if (this.saveAccumulator >= 20) {
      this.saveAccumulator = 0;
      this.scheduleSave('autosave', 0);
    }

    this.hudAccumulator += dt;
    this.mapAccumulator += dt;
    if (this.hudAccumulator > 0.08) {
      this.hudAccumulator = 0;
      this.updateHud();
    }
    if (this.mapAccumulator > 0.07) {
      this.mapAccumulator = 0;
      this.drawMinimap();
    }
  }

  getMoveInput(target = new THREE.Vector2()) {
    const forward = (this.keys.KeyW ? 1 : 0) - (this.keys.KeyS ? 1 : 0) - this.touch.y;
    const right = (this.keys.KeyD ? 1 : 0) - (this.keys.KeyA ? 1 : 0) + this.touch.x;
    target.set(right, forward, 0);
    if (target.lengthSq() > 1) target.normalize();
    return target;
  }

  getThrottle() {
    return clamp((this.keys.KeyW ? 1 : 0) - (this.keys.KeyS ? 1 : 0) - this.touch.y, -1, 1);
  }

  getSteering() {
    return clamp((this.keys.KeyD ? 1 : 0) - (this.keys.KeyA ? 1 : 0) + this.touch.x, -1, 1);
  }

  updateFoot(dt) {
    if (this.carjackState) {
      const state = this.carjackState;
      state.timer += dt;
      const car = state.car;
      const data = car?.userData.vehicle;
      this.footSpeed = damp(this.footSpeed, 0, 14, dt);
      if (!car?.visible || !data || data.destroyed) {
        if (car) {
          setVehicleDoorOpen(car, 'left', 0);
          setVehicleDoorOpen(car, 'right', 0);
        }
        cancelCharacterAction(this.player, 0.08);
        this.carjackState = null;
        return;
      }

      // Door, grab and entry are deliberately staged. The old single 1.5s
      // interpolation read as one rigid lunge; separating anticipation, pull
      // and seat entry gives the action readable weight and timing.
      const openAmount = smooth01((state.timer - 0.05) / (state.hasOccupant ? 0.28 : 0.18));
      setVehicleDoorOpen(car, state.sideName, openAmount);
      const approach = smooth01(state.timer / state.approachDuration);
      const right = state.right;
      const forward = state.forward;
      const pullOffset = smooth01((state.timer - state.grabAt) / 0.58);
      const enterOffset = smooth01((state.timer - state.enterAt) / state.enterDuration);
      this.player.position.lerpVectors(state.start, state.door, approach);
      if (state.hasOccupant && state.timer >= state.grabAt - 0.03) {
        this.player.position.addScaledVector(right, state.side * 0.16 * pullOffset);
        this.player.position.addScaledVector(forward, 0.11 * pullOffset);
      }
      if (enterOffset > 0) {
        const seatSide = car.position.clone()
          .addScaledVector(right, state.side * (data.config.width * 0.5 - 0.42))
          .addScaledVector(forward, data.type === 'truck' ? 0.12 : 0.28);
        this.player.position.lerp(seatSide, enterOffset * 0.82);
      }
      this.player.position.y = this.city.getGroundHeight(this.player.position.x, this.player.position.z)
        + Math.sin(Math.min(1, enterOffset) * Math.PI) * 0.045;
      this.player.rotation.y = dampAngle(
        this.player.rotation.y,
        Math.atan2(car.position.x - this.player.position.x, car.position.z - this.player.position.z),
        14,
        dt,
      );

      // At the apex of the pull, the arm solve follows the ejected driver so
      // the hand stays attached instead of continuing a canned animation.
      if (!state.grabbed && state.timer >= state.grabAt && state.hasOccupant) {
        state.grabbed = true;
        state.driverPulled = true;
        state.ejectedDriver = this.ejectDriver(car, { animated: true, fromSeat: true, side: state.side });
        this.cameraShake = Math.max(this.cameraShake, 0.045);
      }

      const entering = state.timer >= state.enterAt;
      const motionSpeed = entering ? 1.55 : 0.34;
      animateCharacter(this.player, motionSpeed, dt, this.elapsed, {
        aim: false,
        crouching: false,
        turnRate: 0,
      });

      if (state.hasOccupant && state.timer < state.enterAt - 0.08) {
        const reachTarget = new THREE.Vector3();
        if (state.ejectedDriver?.visible) {
          reachTarget.copy(state.ejectedDriver.position).add(new THREE.Vector3(0, 0.92, 0));
        } else {
          reachTarget.copy(car.position)
            .addScaledVector(right, state.side * (data.config.width * 0.5 + 0.02))
            .addScaledVector(forward, data.type === 'truck' ? 0.18 : 0.34);
          reachTarget.y += 0.9;
        }
        poseCharacterReach(this.player, reachTarget, { side: 'R', bend: 0.17 });
        const braceTarget = car.position.clone()
          .addScaledVector(right, state.side * (data.config.width * 0.5 + 0.08))
          .addScaledVector(forward, data.type === 'truck' ? 0.62 : 0.72);
        braceTarget.y += 1.02;
        poseCharacterReach(this.player, braceTarget, { side: 'L', bend: 0.12 });
      }

      this.vehicleSpeed = 0;
      if (state.timer >= state.total) {
        setVehicleDoorOpen(car, state.sideName, 0);
        this.carjackState = null;
        this.enterVehicle(car, { driverPulled: state.driverPulled });
      }
      return;
    }
    const input = this.getMoveInput(this.temp.v1);
    const sprinting = !this.crouching && Boolean(this.keys.ShiftLeft || this.keys.ShiftRight || (this.touch.active && Math.hypot(this.touch.x, this.touch.y) > 0.78));
    const desired = this.crouching ? 1.35 : sprinting ? PLAYER_RUN_SPEED : PLAYER_WALK_SPEED;
    const moving = input.lengthSq() > 0.01;

    const cameraForward = this.temp.forward.set(Math.sin(this.cameraYaw), 0, Math.cos(this.cameraYaw));
    // Screen-right is the negative local X axis for this camera convention.
    const cameraRight = this.temp.right.set(-Math.cos(this.cameraYaw), 0, Math.sin(this.cameraYaw));
    const moveDir = this.temp.v2.set(0, 0, 0)
      .addScaledVector(cameraForward, input.y)
      .addScaledVector(cameraRight, input.x);
    if (moveDir.lengthSq() > 0.001) moveDir.normalize();

    const targetSpeed = moving ? desired : 0;
    this.footSpeed = damp(this.footSpeed, targetSpeed, moving ? 8.2 : 10.5, dt);
    const previousYaw = this.player.rotation.y;
    if (moving) {
      const targetYaw = this.weapon.equipped ? this.cameraYaw : Math.atan2(moveDir.x, moveDir.z);
      this.player.rotation.y = dampAngle(this.player.rotation.y, targetYaw, this.weapon.equipped ? 10.5 : 8.8, dt);
      this.player.position.addScaledVector(moveDir, this.footSpeed * dt);
    } else if (this.weapon.equipped) {
      this.player.rotation.y = dampAngle(this.player.rotation.y, this.cameraYaw, 9.5, dt);
    }
    const turnRate = dt > 0.0001 ? shortestAngle(previousYaw, this.player.rotation.y) / dt : 0;

    let blocked = false;
    for (const collider of this.queryColliders(this.walkingColliderIndex, this.player.position.x, this.player.position.z, 1.0)) {
      const hit = collider.polygon
        ? circleVsPolygon(this.player.position, 0.42, collider.polygon)
        : circleVsAABB(this.player.position, 0.42, collider);
      if (hit) blocked = true;
    }
    for (const car of this.vehicles) {
      if (!car.visible) continue;
      const data = car.userData.vehicle;
      const dx = car.position.x - this.player.position.x;
      const dz = car.position.z - this.player.position.z;
      const reach = data.config.length * 0.5 + 1.0;
      if (dx * dx + dz * dz > reach * reach) continue;
      if (circleVsOBB(
        this.player.position,
        0.4,
        car.position.x,
        car.position.z,
        data.config.width * 0.5 + 0.05,
        data.config.length * 0.5 + 0.05,
        car.rotation.y,
      )) blocked = true;
    }
    for (const npc of this.pedestrians) {
      if (!npc.visible || npc === this.player || npc.userData.dead || npc.userData.removed) continue;
      const dx = this.player.position.x - npc.position.x;
      const dz = this.player.position.z - npc.position.z;
      const distSq = dx * dx + dz * dz;
      if (distSq > 0.0001 && distSq < 0.58 * 0.58) {
        const dist = Math.sqrt(distSq);
        const push = 0.58 - dist;
        this.player.position.x += (dx / dist) * push;
        this.player.position.z += (dz / dist) * push;
        blocked = true;
      }
    }
    if (blocked) this.footSpeed *= 0.22;
    this.updateCoverState();
    this.player.position.x = clamp(this.player.position.x, this.worldBounds.minX, this.waterEdgeX - 0.4);
    this.player.position.z = clamp(this.player.position.z, this.worldBounds.minZ, this.worldBounds.maxZ);

    const ground = this.city.getGroundHeight(this.player.position.x, this.player.position.z);
    const wasOnGround = this.onGround;
    if (!this.onGround || this.verticalVelocity > 0) {
      this.verticalVelocity -= 18 * dt;
      this.player.position.y += this.verticalVelocity * dt;
      if (this.player.position.y <= ground) {
        this.player.position.y = ground;
        this.verticalVelocity = 0;
        this.onGround = true;
        if (!wasOnGround) {
          this.cameraShake = Math.max(this.cameraShake, 0.018);
          this.audio.tone(92, 0.055, 'triangle', 0.016);
        }
      }
    } else {
      this.player.position.y = damp(this.player.position.y, ground, 18, dt);
    }

    animateCharacter(this.player, this.footSpeed, dt, this.elapsed, {
      sprint: sprinting,
      maxSpeed: PLAYER_RUN_SPEED,
      aim: this.weapon.equipped,
      crouching: this.crouching,
      turnRate,
      onFootstep: (intensity) => this.audio.footstep(intensity),
    });
    this.player.userData.character.walking = this.footSpeed > 0.1;
    if (this.playerUpgradePending && this.footSpeed <= 0.5) this.tryUpgradePlayerModel();
    this.vehicleSpeed = 0;
  }

  syncMotorcycleRider(car, dt) {
    const data = car.userData.vehicle;
    if (!this.player || !data) return;
    const forwardX = Math.sin(car.rotation.y);
    const forwardZ = Math.cos(car.rotation.y);
    this.player.position.set(
      car.position.x - forwardX * 0.22,
      car.position.y + 0.015,
      car.position.z - forwardZ * 0.22,
    );
    this.player.rotation.set(
      data.bodyRoot.rotation.x,
      car.rotation.y,
      data.bodyRoot.rotation.z,
      'YXZ',
    );
    animateCharacter(this.player, 0, dt, this.elapsed, {
      aim: false,
      crouching: false,
      turnRate: 0,
    });
  }

  updateDriving(dt) {
    const car = this.playerCar;
    if (!car) {
      this.mode = 'foot';
      return;
    }
    const data = car.userData.vehicle;
    const config = data.config;
    this.setCoverState(false);
    if (this.race?.phase === 'countdown') {
      this.vehicleSpeed = 0;
      data.speed = 0;
      updateVehicleVisual(car, 0, 0, dt);
      return;
    }
    const upgrades = this.career.stats().driving;
    const rainGrip = this.environment?.rainBlend ?? 0;
    const acceleration = config.acceleration * upgrades.acceleration;
    const brakePower = config.brakePower * upgrades.braking * (1 - rainGrip * 0.12);
    const maxSpeed = config.maxSpeed * upgrades.maxSpeed * (1 - rainGrip * 0.025);
    const handling = config.handling * upgrades.handling * (1 - rainGrip * 0.14);
    const throttle = this.getThrottle();
    const steering = this.getSteering();
    const handbrake = Boolean(this.keys.Space || this.touch.brake);
    const oldSpeed = this.vehicleSpeed;

    if (throttle > 0) {
      if (this.vehicleSpeed < 0) this.vehicleSpeed += brakePower * dt;
      else this.vehicleSpeed += acceleration * throttle * dt;
    } else if (throttle < 0) {
      if (this.vehicleSpeed > 0) this.vehicleSpeed += brakePower * throttle * dt;
      else this.vehicleSpeed += acceleration * 0.46 * throttle * dt;
    } else {
      this.vehicleSpeed = damp(this.vehicleSpeed, 0, handbrake ? 4.8 : 0.82, dt);
    }
    if (handbrake) this.vehicleSpeed = damp(this.vehicleSpeed, 0, 2.5, dt);
    this.vehicleSpeed = clamp(this.vehicleSpeed, -maxSpeed * 0.34, maxSpeed);
    data.speed = this.vehicleSpeed;
    data.steering = steering;

    const previousYaw = car.rotation.y;
    if (Math.abs(this.vehicleSpeed) > 0.4) {
      const turnRate = handling * 0.52 * clamp(Math.abs(this.vehicleSpeed) / 5, 0.16, 1.25);
      car.rotation.y -= steering * turnRate * dt * Math.sign(this.vehicleSpeed) * (handbrake ? 1.42 : 1);
    }
    // A steering-only rotation must be rejected independently from translation.
    // Otherwise a car resting against a facade can rotate its corners through
    // the wall and the old code would keep the new yaw after reverting x/z.
    if (this.vehicleWorldOverlaps(car)) {
      car.rotation.y = previousYaw;
      this.vehicleSpeed = damp(this.vehicleSpeed, 0, 9, dt);
      data.speed = this.vehicleSpeed;
    }

    const forward = horizontalDirection(car.rotation.y, this.temp.forward);
    const previousX = car.position.x;
    const previousZ = car.position.z;
    let worldBlocked = false;
    let vehicleContact = false;
    const halfWidth = config.width * 0.5;
    const halfLength = config.length * 0.5;
    const travel = this.vehicleSpeed * dt;
    const substeps = Math.min(12, Math.max(1, Math.ceil(Math.abs(travel) / 0.35)));
    const stepTravel = travel / substeps;
    for (let step = 0; step < substeps; step += 1) {
      car.position.addScaledVector(forward, stepTravel);
      const resolution = this.resolveVehicleWorldOverlap(car, halfWidth, halfLength);
      if (!resolution.hit) continue;
      worldBlocked = true;
      if (!resolution.clear || this.vehicleWorldOverlaps(car)) {
        this.recoverVehicleFromWorld(car, halfWidth, halfLength, {
          x: previousX,
          z: previousZ,
          yaw: previousYaw,
        });
      }
      // Static contact consumes the remaining translation for this frame. The
      // multi-iteration resolver has already pushed the body clear so the next
      // frame starts from a valid pose instead of wedged inside a facade.
      break;
    }

    for (const npc of this.pedestrians) {
      if (!npc.visible || npc.userData.dead || npc.userData.removed) continue;
      if (npc.userData.lastVehicleHit && this.elapsed - npc.userData.lastVehicleHit < 0.7) continue;
      const dx = npc.position.x - car.position.x;
      const dz = npc.position.z - car.position.z;
      const reach = halfLength + 1.25;
      if (dx * dx + dz * dz > reach * reach) continue;
      if (!circleVsOBB(npc.position, 0.38, car.position.x, car.position.z, halfWidth + 0.04, halfLength + 0.04, car.rotation.y)) continue;
      const impact = Math.abs(this.vehicleSpeed);
      if (impact < 1.8) continue;
      npc.userData.lastVehicleHit = this.elapsed;
      const knockback = this.temp.v3.copy(forward).multiplyScalar(Math.max(3, impact));
      if (impact > 4.2) this.damagePedestrian(npc, 250, 'vehicle', knockback);
      else this.damagePedestrian(npc, impact * 16, 'vehicle', knockback);
      this.vehicleSpeed *= 0.965;
      this.cameraShake = Math.max(this.cameraShake, Math.min(0.22, impact * 0.014));
    }

    for (const other of this.vehicles) {
      if (other === car || !other.visible) continue;
      if (other.userData.raceAI) continue;
      const otherData = other.userData.vehicle;
      const reach = halfLength + otherData.config.length * 0.5 + 2;
      const dx = other.position.x - car.position.x;
      const dz = other.position.z - car.position.z;
      if (dx * dx + dz * dz > reach * reach) continue;
      const hit = obbVsOBB(
        { centerX: car.position.x, centerZ: car.position.z, halfWidth, halfLength, yaw: car.rotation.y },
        {
          centerX: other.position.x,
          centerZ: other.position.z,
          halfWidth: otherData.config.width * 0.5,
          halfLength: otherData.config.length * 0.5,
          yaw: other.rotation.y,
        },
      );
      if (!hit) continue;
      const slam = Math.abs(this.vehicleSpeed);
      const push = hit.depth + 0.025;
      const playerShare = clamp(otherData.config.mass / (otherData.config.mass + config.mass), 0.24, 0.72);
      car.position.x -= hit.normalX * push * playerShare;
      car.position.z -= hit.normalZ * push * playerShare;
      other.position.x += hit.normalX * push * (1 - playerShare);
      other.position.z += hit.normalZ * push * (1 - playerShare);
      if (slam > 1.2) {
        const transfer = clamp(
          slam * clamp(config.mass / (config.mass + otherData.config.mass), 0.28, 0.82) * 0.72,
          1.2,
          12,
        );
        otherData.impactVelocity.x += hit.normalX * transfer;
        otherData.impactVelocity.z += hit.normalZ * transfer;
        const sideImpulse = hit.normalX * forward.z - hit.normalZ * forward.x;
        otherData.impactSpin = clamp((otherData.impactSpin ?? 0) + sideImpulse * transfer * 0.035, -0.9, 0.9);
      }
      if (slam > 4.2 && this.elapsed - data.lastCollisionTime > 0.3) {
        data.lastCollisionTime = this.elapsed;
        const impactPoint = new THREE.Vector3(
          (car.position.x + other.position.x) * 0.5,
          (car.position.y + other.position.y) * 0.5 + 0.62,
          (car.position.z + other.position.z) * 0.5,
        );
        this.audio.tone(clamp(138 - slam * 2.2, 62, 112), 0.11, 'square', 0.026);
        this.damageVehicle(car, slam * 0.9, 'impact', impactPoint);
        this.damageVehicle(other, slam * 1.15, 'impact', impactPoint);
      }
      // Traffic keeps enough momentum to clear the contact instead of becoming
      // a stationary invisible wall after the first bumper tap.
      otherData.speed = Math.min(otherData.speed, slam > 5 ? 2.2 : 3.6);
      other.userData.staggerUntil = this.elapsed + 0.32;
      if (other.userData.route?.path) {
        other.userData.route.progress = closestPathProgress(other.userData.route.path, other.position.x, other.position.z).progress;
        other.userData.route.currentSpeed = Math.max(1.1, otherData.speed);
      } else if (other.userData.route) {
        other.userData.route.along = other.userData.route.axis === 'z' ? other.position.z : other.position.x;
      }
      this.vehicleSpeed *= slam > 5.5 ? 0.28 : 0.58;
      data.speed = this.vehicleSpeed;
      car.userData.collisionGraceUntil = this.elapsed + 0.12;
      vehicleContact = true;
    }

    // Traffic separation can push the player sideways after the movement sweep.
    // Validate the final pose again and recover to the last known clear position
    // if an unusually tight corner still defeats the iterative resolver.
    const postVehicleResolution = this.resolveVehicleWorldOverlap(car, halfWidth, halfLength);
    if (postVehicleResolution.hit) {
      worldBlocked = true;
      if (!postVehicleResolution.clear || this.vehicleWorldOverlaps(car)) {
        this.recoverVehicleFromWorld(car, halfWidth, halfLength, {
          x: previousX,
          z: previousZ,
          yaw: previousYaw,
        });
      }
    }

    if (worldBlocked) {
      const impact = Math.abs(this.vehicleSpeed);
      // At parking speeds a wall should simply stop the car. The old fixed
      // reverse impulse bounced the player back and made tight spaces feel stuck.
      this.vehicleSpeed = impact > 3.2 ? -Math.min(2.4, impact * 0.16) : 0;
      data.speed = this.vehicleSpeed;
      car.userData.worldCollisionUntil = this.elapsed + 0.14;
      if (impact > 4.5 && this.elapsed - data.lastCollisionTime > 0.45) {
        data.lastCollisionTime = this.elapsed;
        this.cameraShake = Math.min(0.65, impact * 0.027);
        this.damageFlash = Math.min(1, impact * 0.06);
        this.audio.tone(clamp(132 - impact * 2, 58, 108), 0.1, 'square', 0.024);
        this.damageVehicle(
          car,
          impact * 1.15,
          'impact',
          new THREE.Vector3(car.position.x, car.position.y + 0.62, car.position.z),
        );
        if (impact > 6.5) {
          this.health = clamp(this.health - impact * 0.44, 0, 100);
          this.showDamageDirection(new THREE.Vector3(car.position.x + forward.x * 5, car.position.y, car.position.z + forward.z * 5));
          this.audio.tone(70, 0.12, 'square', 0.05);
        }
      }
    }

    if (car.position.x > this.waterEdgeX - 1.0) {
      car.position.x = this.waterEdgeX - 1.0;
      this.vehicleSpeed *= -0.16;
      this.cameraShake = Math.max(this.cameraShake, 0.12);
    }
    if (car.position.x < this.worldBounds.minX || car.position.z < this.worldBounds.minZ || car.position.z > this.worldBounds.maxZ) {
      car.position.x = clamp(car.position.x, this.worldBounds.minX, this.waterEdgeX - 1.0);
      car.position.z = clamp(car.position.z, this.worldBounds.minZ, this.worldBounds.maxZ);
      this.vehicleSpeed *= -0.2;
    }
    car.position.y = damp(car.position.y, this.city.getGroundHeight(car.position.x, car.position.z), 12, dt);
    if (!worldBlocked && !this.vehicleWorldOverlaps(car)) this.rememberVehicleSafePose(car);
    updateVehicleVisual(car, this.vehicleSpeed, steering, dt, throttle < 0 || handbrake);
    this.effects?.updateDrivingEffects(car, {
      speed: this.vehicleSpeed,
      steering,
      throttle,
      handbrake,
      dt,
    });
    if (data.type === 'motorcycle') this.syncMotorcycleRider(car, dt);
    if ((vehicleContact || worldBlocked) && Math.abs(oldSpeed) > 12 && Math.abs(this.vehicleSpeed - oldSpeed) > 3) {
      this.cameraShake = Math.max(this.cameraShake, 0.08);
    }

    if (this.health <= 0) this.respawn('WASTED');
  }

  updateHeroVehicleLod() {
    for (const car of this.vehicles) {
      const detail = car.userData.vehicle.heroDetails;
      if (!detail) continue;
      const distanceSq = car.position.distanceToSquared(this.camera.position);
      detail.visible = car.visible && !car.userData.vehicle.destroyed && distanceSq < 92 * 92;
    }
  }

  applyVehicleImpact(car, data, dt) {
    const velocity = data.impactVelocity;
    if (!velocity) return;
    if (velocity.lengthSq() < 0.0025) {
      velocity.set(0, 0, 0);
      data.impactSpin = 0;
      return;
    }
    car.position.x += velocity.x * dt;
    car.position.z += velocity.z * dt;
    car.rotation.y += (data.impactSpin ?? 0) * dt;
    car.position.y = this.city.getGroundHeight(car.position.x, car.position.z);
    velocity.multiplyScalar(Math.exp(-3.35 * dt));
    data.impactSpin = (data.impactSpin ?? 0) * Math.exp(-4.6 * dt);
  }

  updatePathTraffic(car, data, route, dt) {
    const sample = samplePath(route.path, route.progress);
    const direction = route.direction ?? 1;
    const forwardX = sample.dx * direction;
    const forwardZ = sample.dz * direction;
    const targetPoint = this.mode === 'vehicle' && this.playerCar ? this.playerCar.position : this.player.position;
    const px = targetPoint.x - car.position.x;
    const pz = targetPoint.z - car.position.z;
    const ahead = px * forwardX + pz * forwardZ;
    const lateral = Math.abs(px * forwardZ - pz * forwardX);
    let targetSpeed = route.speed;
    if (ahead > 0 && ahead < 9 && lateral < 2.8) targetSpeed = 0;

    for (const other of this.vehicles) {
      if (other === car || !other.visible || other.userData.staggerUntil > this.elapsed) continue;
      const ox = other.position.x - car.position.x;
      const oz = other.position.z - car.position.z;
      const otherAhead = ox * forwardX + oz * forwardZ;
      const otherLateral = Math.abs(ox * forwardZ - oz * forwardX);
      if (otherAhead > 0 && otherAhead < 9.5 && otherLateral < 2.15) {
        targetSpeed = 0;
        break;
      }
    }

    route.currentSpeed = damp(route.currentSpeed ?? route.speed, targetSpeed, targetSpeed < route.currentSpeed ? 7.5 : 2.2, dt);
    data.brakeIntensity = targetSpeed < 0.65 ? 0.95 : targetSpeed < route.speed * 0.7 ? 0.52 : 0.22;
    const nextProgress = route.progress + direction * route.currentSpeed * dt;
    // OSM road polylines are open segments. Wrapping from the end back to
    // progress 0 teleported traffic to the same endpoint and made the
    // separation pass shove older cars aside. Ping-pong at the endpoints keeps
    // each vehicle on its own route and avoids both pile-ups and starvation.
    if (nextProgress >= route.length) {
      route.progress = route.length;
      route.direction = -1;
    } else if (nextProgress <= 0) {
      route.progress = 0;
      route.direction = 1;
    } else {
      route.progress = nextProgress;
    }
    const next = samplePath(route.path, route.progress);
    const nx = Math.cos(next.yaw);
    const nz = -Math.sin(next.yaw);
    car.position.x = next.x - nx * route.laneOffset;
    car.position.z = next.z - nz * route.laneOffset;
    car.position.y = this.city.getGroundHeight(car.position.x, car.position.z);
    car.rotation.y = next.yaw + ((route.direction ?? 1) < 0 ? Math.PI : 0);
    this.applyVehicleImpact(car, data, dt);
    updateVehicleVisual(car, route.currentSpeed, 0, dt);
  }

  updateTraffic(dt) {
    for (const car of this.vehicles) {
      if (car.userData.raceHidden) continue;
      if (car.userData.raceAI) continue;
      if (car === this.playerCar) continue;
      const data = car.userData.vehicle;
      if (data.destroyed) {
        updateVehicleVisual(car, 0, 0, dt);
        if (data.driver) data.driver.visible = false;
        continue;
      }
      if (data.chasing) {
        this.applyVehicleImpact(car, data, dt);
        continue;
      }
      const cameraDx = car.position.x - this.camera.position.x;
      const cameraDz = car.position.z - this.camera.position.z;
      const cameraDistanceSq = cameraDx * cameraDx + cameraDz * cameraDz;
      if (car !== this.playerCar && !car.userData.police && cameraDistanceSq > 190 * 190) {
        car.visible = false;
        continue;
      }
      car.visible = true;
      const wheelDetail = cameraDistanceSq < 105 * 105;
      for (const wheel of data.wheels) wheel.steer.visible = wheelDetail;
      if (data.driver) data.driver.visible = !data.destroyed && !car.userData.driverEjected && cameraDistanceSq < 72 * 72;
      const route = car.userData.route;
      if (car.userData.staggerUntil && car.userData.staggerUntil > this.elapsed) {
        this.applyVehicleImpact(car, data, dt);
        updateVehicleVisual(car, 0, 0, dt);
        continue;
      }
      if (!route) {
        this.applyVehicleImpact(car, data, dt);
        if (car.userData.police) updateVehicleVisual(car, 0, 0, dt);
        continue;
      }
      if (route.path) {
        this.updatePathTraffic(car, data, route, dt);
        continue;
      }
      const forwardX = route.axis === 'z' ? 0 : route.dir;
      const forwardZ = route.axis === 'z' ? route.dir : 0;
      const targetPoint = this.mode === 'vehicle' && this.playerCar ? this.playerCar.position : this.player.position;
      const px = targetPoint.x - car.position.x;
      const pz = targetPoint.z - car.position.z;
      const ahead = px * forwardX + pz * forwardZ;
      const lateral = Math.abs(px * forwardZ - pz * forwardX);
      let targetSpeed = route.speed;
      if (ahead > 0 && ahead < 9 && lateral < 2.4) targetSpeed = 0;

      for (const other of this.vehicles) {
        if (other === car || !other.visible || other.userData.staggerUntil > this.elapsed) continue;
        const ox = other.position.x - car.position.x;
        const oz = other.position.z - car.position.z;
        const otherAhead = ox * forwardX + oz * forwardZ;
        const otherLateral = Math.abs(ox * forwardZ - oz * forwardX);
        if (otherAhead > 0 && otherAhead < 10 && otherLateral < 1.9) {
          targetSpeed = 0;
          break;
        }
      }
      let blockedDistance = false;
      for (const other of this.vehicles) {
        if (other === car || !other.visible) continue;
        const ox = other.position.x - car.position.x;
        const oz = other.position.z - car.position.z;
        if (ox * ox + oz * oz < 6.0 * 6.0) {
          blockedDistance = true;
          break;
        }
      }
      if (blockedDistance) targetSpeed = 0;

      const alongPosition = route.axis === 'z' ? car.position.z : car.position.x;
      let intersection = null;
      let intersectionDistance = Infinity;
      for (const cross of this.city.roadCenters ?? []) {
        const signedDistance = (cross - alongPosition) * route.dir;
        if (signedDistance > -5.5 && signedDistance < 16 && signedDistance < intersectionDistance) {
          intersection = cross;
          intersectionDistance = signedDistance;
        }
      }
      if (intersection !== null) {
        if (signedDistance > 0 && signedDistance < 15 && !this.trafficSignalAllows(route.axis, intersection)) {
          targetSpeed = 0;
        }
        const key = route.axis === 'z' ? `${route.center}:${intersection}` : `${intersection}:${route.center}`;
        const holder = this.intersectionReservations.get(key);
        if (holder && holder !== car && this.elapsed - holder.userData.reservationTime < 7.5) {
          targetSpeed = 0;
        } else {
          this.intersectionReservations.set(key, car);
          car.userData.reservationKey = key;
          car.userData.reservationTime = this.elapsed;
        }
      }
      if (car.userData.reservationKey) {
        const [ix, iz] = car.userData.reservationKey.split(':').map(Number);
        const cross = route.axis === 'z' ? iz : ix;
        const passed = (alongPosition - cross) * route.dir;
        if (passed > 7 || intersection === null) {
          this.intersectionReservations.delete(car.userData.reservationKey);
          car.userData.reservationKey = null;
        }
      }

      route.currentSpeed = damp(route.currentSpeed ?? route.speed, targetSpeed, targetSpeed < route.currentSpeed ? 7 : 2.4, dt);
      data.brakeIntensity = targetSpeed < 0.7 ? 0.95 : targetSpeed < route.speed * 0.7 ? 0.52 : 0.22;
      route.along += route.dir * route.currentSpeed * dt;
      if (route.along > 318) route.along = -318;
      if (route.along < -318) route.along = 318;
      if (route.axis === 'z') {
        car.position.set(route.center + route.offset, car.position.y, route.along);
        car.rotation.y = route.dir > 0 ? 0 : Math.PI;
      } else {
        car.position.set(route.along, car.position.y, route.center + route.offset);
        car.rotation.y = route.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
      }
      car.position.y = this.city.getGroundHeight(car.position.x, car.position.z);
      this.applyVehicleImpact(car, data, dt);
      updateVehicleVisual(car, route.currentSpeed, 0, dt);
    }

    // Include the player in the dynamic separation pass as well. Without
    // this, police and path traffic can slide through the player's car for a
    // frame, which lets the chase camera clip inside their light bars.
    const traffic = this.vehicles.filter((vehicle) => vehicle.visible && (vehicle === this.playerCar || vehicle.userData.route));
    for (let i = 0; i < traffic.length; i += 1) {
      const a = traffic[i];
      const aData = a.userData.vehicle;
      for (let j = i + 1; j < traffic.length; j += 1) {
        const b = traffic[j];
        const bData = b.userData.vehicle;
        const dx = b.position.x - a.position.x;
        const dz = b.position.z - a.position.z;
        if (dx * dx + dz * dz > 8 * 8) continue;
        if (
          (a === this.playerCar && this.elapsed < (a.userData.collisionGraceUntil ?? 0))
          || (b === this.playerCar && this.elapsed < (b.userData.collisionGraceUntil ?? 0))
        ) continue;
        const hit = obbVsOBB(
          { centerX: a.position.x, centerZ: a.position.z, halfWidth: aData.config.width * 0.5, halfLength: aData.config.length * 0.5, yaw: a.rotation.y },
          { centerX: b.position.x, centerZ: b.position.z, halfWidth: bData.config.width * 0.5, halfLength: bData.config.length * 0.5, yaw: b.rotation.y },
        );
        if (!hit) continue;
        const push = Math.min(0.24, hit.depth * 0.5 + 0.018);
        if (a !== this.playerCar) {
          a.position.x -= hit.normalX * push;
          a.position.z -= hit.normalZ * push;
          aData.speed = Math.min(aData.speed, 2.8);
        }
        if (b !== this.playerCar) {
          b.position.x += hit.normalX * push;
          b.position.z += hit.normalZ * push;
          bData.speed = Math.min(bData.speed, 2.8);
        }
        a.userData.staggerUntil = Math.max(a.userData.staggerUntil ?? 0, this.elapsed + 0.22);
        b.userData.staggerUntil = Math.max(b.userData.staggerUntil ?? 0, this.elapsed + 0.22);
        if (a.userData.route) {
          if (a.userData.route.path) {
            a.userData.route.progress = closestPathProgress(a.userData.route.path, a.position.x, a.position.z).progress;
          } else {
            a.userData.route.along = a.userData.route.axis === 'z' ? a.position.z : a.position.x;
          }
          a.userData.route.currentSpeed = Math.max(1.0, Math.min(a.userData.route.currentSpeed ?? 1, 2.8));
        }
        if (b.userData.route) {
          if (b.userData.route.path) {
            b.userData.route.progress = closestPathProgress(b.userData.route.path, b.position.x, b.position.z).progress;
          } else {
            b.userData.route.along = b.userData.route.axis === 'z' ? b.position.z : b.position.x;
          }
          b.userData.route.currentSpeed = Math.max(1.0, Math.min(b.userData.route.currentSpeed ?? 1, 2.8));
        }
      }
    }
  }

  trafficSignalAllows(axis, intersection) {
    const phase = (this.elapsed + Math.abs(intersection * 0.013)) % 18;
    if (phase < 7.5) return axis === 'z';
    if (phase < 9.5) return false;
    if (phase < 16.5) return axis === 'x';
    return false;
  }

  resumePedestrianWalk(npc) {
    const start = npc.position.clone();
    const forwardX = Math.sin(npc.rotation.y);
    const forwardZ = Math.cos(npc.rotation.y);
    const rightX = Math.cos(npc.rotation.y);
    const rightZ = -Math.sin(npc.rotation.y);
    const side = 3.2 + this.rng() * 2.4;
    const ahead = 4.5 + this.rng() * 3.5;
    const safePoint = (x, z) => [
      clamp(x, this.worldBounds.minX + 2, this.waterEdgeX - 2),
      clamp(z, this.worldBounds.minZ + 2, this.worldBounds.maxZ - 2),
    ];
    const points = [
      safePoint(start.x, start.z),
      safePoint(start.x + rightX * side, start.z + rightZ * side),
      safePoint(start.x + rightX * side + forwardX * ahead, start.z + rightZ * side + forwardZ * ahead),
      safePoint(start.x + forwardX * ahead, start.z + forwardZ * ahead),
    ];
    npc.userData.route = {
      points,
      index: 1,
      length: pathLength(points),
      progress: 0,
      direction: 1,
    };
    npc.userData.walkSpeed = 0.88 + this.rng() * 0.5;
    npc.userData.behavior = {
      pauseTimer: 0.65 + this.rng() * 0.8,
      nextPauseAt: this.elapsed + 4 + this.rng() * 7,
      scanPhase: this.rng() * Math.PI * 2,
    };
    npc.userData.flee = null;
    npc.userData.removed = false;
    npc.visible = true;
    npc.position.y = this.city.getGroundHeight(npc.position.x, npc.position.z);
  }

  isWorldPointVisible(x, z, padding = 1.0) {
    if (!this.camera) return true;
    const point = this.temp.v3.set(x, this.city.getGroundHeight(x, z) + 1.0, z).project(this.camera);
    return point.z >= -1 && point.z <= 1
      && Math.abs(point.x) <= padding
      && Math.abs(point.y) <= padding;
  }

  ambientSpawnClear(x, z, radius, ignored = null) {
    const radiusSq = radius * radius;
    for (const car of this.vehicles) {
      if (car === ignored || car === this.playerCar || car.userData.vehicle.destroyed) continue;
      const dx = car.position.x - x;
      const dz = car.position.z - z;
      if (dx * dx + dz * dz < radiusSq) return false;
    }
    for (const npc of this.pedestrians) {
      if (npc === ignored || npc.userData.dead || npc.userData.removed) continue;
      const dx = npc.position.x - x;
      const dz = npc.position.z - z;
      if (dx * dx + dz * dz < Math.min(radiusSq, 12)) return false;
    }
    return true;
  }

  pickAmbientRoute(routes, focus, minDistance, maxDistance, accept = null) {
    if (!routes?.length) return null;
    // Reject on-camera placements and occupied lanes. Recycling a hidden car
    // must happen behind the camera or well outside the view cone, otherwise it
    // reads as the same vehicle popping into the world at one fixed spot.
    for (let attempt = 0; attempt < 48; attempt += 1) {
      const route = routes[Math.floor(this.rng() * routes.length)];
      const length = route.length ?? pathLength(route.points);
      if (length < 8) continue;
      const progress = randRange(this.rng, 3, Math.max(4, length - 3));
      const sample = samplePath(route.points, progress);
      const distance = Math.hypot(sample.x - focus.x, sample.z - focus.z);
      if (distance < minDistance || distance > maxDistance) continue;
      if (this.isWorldPointVisible(sample.x, sample.z, 1.08)) continue;
      if (accept && !accept(route, sample, length, progress)) continue;
      return { route, length, progress, sample };
    }
    return null;
  }

  updateAmbientPopulation(dt) {
    this.ambientAccumulator += dt;
    if (this.ambientAccumulator < 0.85) return;
    this.ambientAccumulator = 0;
    if (!this.city || !this.player) return;
    const focus = this.mode === 'vehicle' && this.playerCar ? this.playerCar.position : this.player.position;

    const pedestrianRoutes = this.city.pedestrianRoutes ?? [];
    const nearPedestrians = this.pedestrians.reduce((count, npc) => {
      if (npc.userData.dead || npc.userData.removed) return count;
      const dx = npc.position.x - focus.x;
      const dz = npc.position.z - focus.z;
      return count + (dx * dx + dz * dz < 92 * 92 ? 1 : 0);
    }, 0);
    let pedestrianBudget = Math.min(4, Math.max(0, 12 - nearPedestrians));
    if (pedestrianBudget > 0) {
      const candidates = this.pedestrians.filter((npc) => {
        if (npc.visible || npc.userData.dead || npc.userData.removed || npc.userData.flee || npc.userData.carjackEject) return false;
        const dx = npc.position.x - this.camera.position.x;
        const dz = npc.position.z - this.camera.position.z;
        return dx * dx + dz * dz > 140 * 140;
      });
      for (const npc of candidates) {
        if (pedestrianBudget <= 0) break;
        const placement = this.pickAmbientRoute(pedestrianRoutes, focus, 26, 105,
          (_route, sample) => this.ambientSpawnClear(sample.x, sample.z, 3.1, npc));
        if (!placement) continue;
        const { route, length, progress, sample } = placement;
        const direction = this.rng() > 0.5 ? 1 : -1;
        npc.position.set(sample.x, this.city.getGroundHeight(sample.x, sample.z), sample.z);
        npc.rotation.y = sample.yaw + (direction < 0 ? Math.PI : 0);
        npc.userData.route = {
          path: route.points,
          length,
          progress,
          direction,
          crossing: Boolean(route.crossing),
          signalAxis: route.signalAxis,
          intersection: route.intersection,
        };
        npc.userData.walkSpeed = 0.88 + this.rng() * 0.58;
        npc.userData.phase = this.rng() * 10;
        npc.userData.behavior = null;
        npc.userData.flee = null;
        npc.userData.carjackEject = null;
        npc.userData.health = 100;
        npc.userData.dead = false;
        npc.userData.removed = false;
        npc.visible = false;
        cancelCharacterAction(npc, 0.08);
        pedestrianBudget -= 1;
      }
    }

    const trafficRoutes = this.city.trafficRoutes ?? [];
    const nearTraffic = this.vehicles.reduce((count, car) => {
      if (car === this.playerCar || car.userData.parked || car.userData.police || car.userData.vehicle.destroyed) return count;
      const dx = car.position.x - focus.x;
      const dz = car.position.z - focus.z;
      return count + (dx * dx + dz * dz < 175 * 175 ? 1 : 0);
    }, 0);
    let trafficBudget = Math.min(2, Math.max(0, 9 - nearTraffic));
    if (trafficBudget > 0) {
      const candidates = this.vehicles.filter((car) => {
        if (car === this.playerCar || car.userData.parked || car.userData.police) return false;
        if (car.visible) return false;
        const data = car.userData.vehicle;
        if (data.destroyed || data.chasing || car.userData.driverEjected) return false;
        if ((car.userData.ambientCooldown ?? 0) > this.elapsed) return false;
        const dx = car.position.x - this.camera.position.x;
        const dz = car.position.z - this.camera.position.z;
        return dx * dx + dz * dz > 245 * 245;
      });
      for (const car of candidates) {
        if (trafficBudget <= 0) break;
        const placement = this.pickAmbientRoute(trafficRoutes, focus, 58, 172, (_route, sample) => {
          const laneOffset = this.rng() > 0.5 ? 2.25 : -2.25;
          const nx = Math.cos(sample.yaw);
          const nz = -Math.sin(sample.yaw);
          sample.laneOffset = laneOffset;
          sample.spawnX = sample.x - nx * laneOffset;
          sample.spawnZ = sample.z - nz * laneOffset;
          return !this.isWorldPointVisible(sample.spawnX, sample.spawnZ, 1.08)
            && this.ambientSpawnClear(sample.spawnX, sample.spawnZ, 13.5, car);
        });
        if (!placement) continue;
        const { route, length, progress, sample } = placement;
        const laneOffset = sample.laneOffset;
        car.position.set(
          sample.spawnX,
          this.city.getGroundHeight(sample.spawnX, sample.spawnZ),
          sample.spawnZ,
        );
        car.rotation.y = sample.yaw;
        car.userData.traffic = true;
        car.userData.parked = false;
        car.userData.staggerUntil = 0;
        car.userData.collisionGraceUntil = 0;
        car.userData.route = {
          path: route.points,
          length,
          progress,
          direction: 1,
          laneOffset,
          speed: 7 + this.rng() * 6,
          currentSpeed: 7 + this.rng() * 6,
        };
        car.userData.vehicle.speed = car.userData.route.speed;
        car.userData.vehicle.brakeIntensity = 0.22;
        car.userData.ambientCooldown = this.elapsed + 18 + this.rng() * 14;
        car.visible = false;
        trafficBudget -= 1;
      }
    }
  }

  updatePedestrians(dt) {
    for (const npc of this.pedestrians) {
      if (npc.userData.removed) continue;
      if (!Number.isFinite(npc.position.x) || !Number.isFinite(npc.position.z)) {
        npc.position.copy(this.city.spawn);
        npc.userData.route = null;
        npc.userData.flee = null;
        npc.userData.behavior = null;
        npc.userData.removed = false;
        npc.visible = false;
        continue;
      }
      if (npc.userData.dead) {
        this.updateDeadPedestrian(npc, dt);
        continue;
      }
      if (npc.userData.carjackEject) {
        const eject = npc.userData.carjackEject;
        eject.elapsed += dt;
        const t = clamp(eject.elapsed / eject.duration, 0, 1);
        const eased = t * t * (3 - 2 * t);
        npc.position.lerpVectors(eject.from, eject.to, eased);
        npc.position.y = this.city.getGroundHeight(npc.position.x, npc.position.z)
          + Math.sin(t * Math.PI) * 0.32 + (t > 0.68 ? Math.sin((t - 0.68) / 0.32 * Math.PI) * 0.04 : 0);
        npc.rotation.y = dampAngle(npc.rotation.y, Math.atan2(eject.direction.x, eject.direction.z), 12, dt);
        npc.visible = true;
        animateCharacter(npc, 0, dt, this.elapsed, { lookYaw: 0 });
        const npcRig = npc.userData.rig;
        if (npcRig?.visual) {
          npcRig.visual.rotation.z = Math.sin(t * Math.PI) * -0.62 * eject.tumbleSign;
          npcRig.visual.rotation.x = Math.sin(t * Math.PI) * 0.18;
        }
        if (t >= 1) {
          npc.userData.carjackEject = null;
          npc.userData.flee = { timer: 3.8, direction: eject.direction.clone() };
          npc.position.y = this.city.getGroundHeight(npc.position.x, npc.position.z);
          if (npcRig?.visual) {
            npcRig.visual.rotation.z = 0;
            npcRig.visual.rotation.x = 0;
          }
          cancelCharacterAction(npc, 0.1);
        }
        continue;
      }
      const dxCamera = npc.position.x - this.camera.position.x;
      const dzCamera = npc.position.z - this.camera.position.z;
      const nearCamera = dxCamera * dxCamera + dzCamera * dzCamera < 96 * 96;
      let speed = 0;
      let facing = null;

      if (npc.userData.flee) {
        npc.userData.flee.timer -= dt;
        const dir = npc.userData.flee.direction;
        npc.position.addScaledVector(dir, dt * 3.4);
        facing = Math.atan2(dir.x, dir.z);
        speed = 3.4;
        if (npc.userData.flee.timer <= 0) {
          this.resumePedestrianWalk(npc);
          continue;
        }
      } else {
        const route = npc.userData.route;
        const behavior = npc.userData.behavior ?? (npc.userData.behavior = {
          pauseTimer: 0,
          nextPauseAt: this.elapsed + 6 + Math.abs(Math.sin(npc.userData.phase ?? npc.position.x * 0.03)) * 14,
          scanPhase: (npc.userData.phase ?? 0) * 0.8,
        });
        behavior.pauseTimer = Math.max(0, behavior.pauseTimer - dt);
        if (route && behavior.pauseTimer <= 0 && this.elapsed >= behavior.nextPauseAt) {
          behavior.pauseTimer = 1.5 + Math.abs(Math.sin(behavior.scanPhase + this.elapsed * 0.13)) * 3.2;
          behavior.nextPauseAt = this.elapsed + behavior.pauseTimer + 7 + Math.abs(Math.cos(behavior.scanPhase)) * 13;
        }
        const paused = behavior.pauseTimer > 0;
        if (paused) {
          speed = 0;
          facing = npc.rotation.y + Math.sin(this.elapsed * 0.45 + behavior.scanPhase) * 0.002;
          npc.position.y = damp(npc.position.y, this.city.getGroundHeight(npc.position.x, npc.position.z), 10, dt);
        } else if (route?.path) {
          const dir = route.direction;
          const walkSpeed = npc.userData.walkSpeed;
          const walk = samplePath(route.path, route.progress);
          const atEdge = (dir > 0 && route.progress < 1.25) || (dir < 0 && route.progress > route.length - 1.25);
          const waitingForSignal = route.crossing && atEdge
            && this.trafficSignalAllows(route.signalAxis, route.intersection ?? walk.x);
          if (waitingForSignal) {
            speed = 0;
            facing = walk.yaw + (dir < 0 ? Math.PI : 0);
          } else {
            route.progress += dir * walkSpeed * dt;
            if (route.progress >= route.length) {
              route.progress = route.length - 0.01;
              route.direction = -1;
            } else if (route.progress <= 0) {
              route.progress = 0.01;
              route.direction = 1;
            }
            const advanced = samplePath(route.path, route.progress);
            npc.position.x = advanced.x;
            npc.position.z = advanced.z;
            facing = advanced.yaw + (route.direction < 0 ? Math.PI : 0);
            speed = walkSpeed;
          }
          npc.position.y = damp(npc.position.y, this.city.getGroundHeight(walk.x, walk.z), 10, dt);
          if (waitingForSignal) {
            npc.position.x = walk.x;
            npc.position.z = walk.z;
          }
        } else if (route) {
          const target = route.points[route.index];
          const targetX = Array.isArray(target) ? target[0] : target.x;
          const targetZ = Array.isArray(target) ? target[1] : target.z;
          const dx = targetX - npc.position.x;
          const dz = targetZ - npc.position.z;
          const dist = Math.hypot(dx, dz);
          if (dist < 1.25) {
            route.index = (route.index + 1) % route.points.length;
          } else {
            speed = npc.userData.walkSpeed;
            const dirX = dx / dist;
            const dirZ = dz / dist;
            npc.position.x += dirX * speed * dt;
            npc.position.z += dirZ * speed * dt;
            npc.position.y = damp(npc.position.y, this.city.getGroundHeight(npc.position.x, npc.position.z), 10, dt);
            facing = Math.atan2(dirX, dirZ);
          }
        }
      }

      if (facing !== null) npc.rotation.y = dampAngle(npc.rotation.y, facing, 8, dt);
      npc.visible = nearCamera;
      if (nearCamera) {
        const playerRef = this.mode === 'vehicle' && this.playerCar ? this.playerCar.position : this.player.position;
        const toPlayerX = playerRef.x - npc.position.x;
        const toPlayerZ = playerRef.z - npc.position.z;
        const playerDistance = Math.hypot(toPlayerX, toPlayerZ);
        const lookYaw = playerDistance < 11
          ? clamp(shortestAngle(npc.rotation.y, Math.atan2(toPlayerX, toPlayerZ)), -0.65, 0.65)
          : 0;
        animateCharacter(npc, speed, dt, this.elapsed, { lookYaw });
      }
    }
  }

  damagePedestrian(npc, amount, source = 'gun', impulse = null) {
    if (!npc || npc.userData.dead || npc.userData.removed) return;
    npc.userData.health = Math.max(0, (npc.userData.health ?? 100) - amount);
    if (npc.userData.health <= 0) {
      this.killPedestrian(npc, source, impulse);
      return;
    }
    const knockback = impulse ? impulse.clone() : new THREE.Vector3(0, 0, 1);
    knockback.y = 0;
    if (knockback.lengthSq() < 0.01) knockback.set(0, 0, 1);
    knockback.normalize();
    npc.userData.flee = { timer: 5.2, direction: knockback };
    npc.userData.hitTimer = 0.38;
    playCharacterAction(npc, 'Hit', { fade: 0.04, timeScale: 1.15 });
    this.cameraShake = Math.max(this.cameraShake, 0.025);
  }

  killPedestrian(npc, source = 'gun', impulse = null) {
    if (!npc || npc.userData.dead) return;
    npc.userData.dead = true;
    npc.userData.health = 0;
    npc.userData.route = null;
    npc.userData.flee = null;
    npc.userData.behavior = null;
    const knockback = impulse ? impulse.clone() : new THREE.Vector3(0, 0, 1);
    knockback.y = 0;
    if (knockback.lengthSq() < 0.01) knockback.set(0, 0, 1);
    const vehicleHit = source === 'vehicle';
    const strength = Math.min(13, knockback.length() + (vehicleHit ? 3 : 0));
    npc.userData.death = {
      age: 0,
      vx: knockback.x * 0.42,
      vz: knockback.z * 0.42,
      vy: vehicleHit ? 1.9 + Math.min(2.2, strength * 0.18) : 0.7,
      roll: 0,
      pitch: 0,
      animated: true,
    };
    npc.rotation.x = 0;
    npc.rotation.z = 0;
    playCharacterAction(npc, 'Death', { fade: 0.07, hold: true, timeScale: 1 });
    const ground = this.city.getGroundHeight(npc.position.x, npc.position.z);
    if (!this.bloodMaterial) {
      this.bloodMaterial = new THREE.MeshBasicMaterial({
        color: 0x2b080d,
        transparent: true,
        opacity: 0.66,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -4,
      });
    }
    const stain = new THREE.Mesh(new THREE.CircleGeometry(vehicleHit ? 0.62 : 0.46, 14), this.bloodMaterial);
    stain.rotation.x = -Math.PI / 2;
    stain.position.set(npc.position.x, ground + 0.012, npc.position.z);
    stain.renderOrder = 2;
    stain.userData.worldStain = true;
    this.scene.add(stain);
    npc.userData.stain = stain;
    this.reportCrime(vehicleHit ? 1 : 2, npc.position, { witnessRange: vehicleHit ? 48 : 42, policeRange: 85, silent: true });
    this.cameraShake = Math.max(this.cameraShake, vehicleHit ? 0.09 : 0.035);
    this.audio.tone(vehicleHit ? 58 : 86, 0.16, 'sawtooth', 0.04);
    if (this.elapsed - this.lastPedDeathToast > 2.4) {
      this.lastPedDeathToast = this.elapsed;
      this.toast(vehicleHit ? '致命车祸 · <b>HEAT +1</b>' : '街头枪击 · <b>HEAT +2</b>');
    }
  }

  updateDeadPedestrian(npc, dt) {
    const death = npc.userData.death;
    if (!death) return;
    death.age += dt;
    death.vy -= 18 * dt;
    npc.position.x += death.vx * dt;
    npc.position.z += death.vz * dt;
    npc.position.y += death.vy * dt;
    const ground = this.city.getGroundHeight(npc.position.x, npc.position.z);
    if (npc.position.y <= ground + 0.045) {
      npc.position.y = ground + 0.045;
      if (death.vy < 0) death.vy = Math.abs(death.vy) > 1.35 ? -death.vy * 0.16 : 0;
      death.vx *= Math.pow(0.025, dt);
      death.vz *= Math.pow(0.025, dt);
    }
    // The professional death clip owns the full-body fall. Do not also rotate
    // the whole character container, which caused the old stiff mannequin fall.
    npc.rotation.x = damp(npc.rotation.x, 0, 12, dt);
    npc.rotation.z = damp(npc.rotation.z, 0, 12, dt);
    animateCharacter(npc, 0, dt, this.elapsed, { lookYaw: 0 });
    if (npc.userData.stain) {
      npc.userData.stain.position.x = npc.position.x;
      npc.userData.stain.position.z = npc.position.z;
      npc.userData.stain.position.y = ground + 0.012;
    }
    if (death.age > 14) {
      npc.visible = false;
      npc.userData.removed = true;
      if (npc.userData.stain) npc.userData.stain.visible = false;
    }
  }

  updatePolice(dt) {
    if (this.heat <= 0) {
      this.bustedTimer = 0;
      return;
    }
    if (!this.policeActive) {
      if (this.elapsed >= this.policeRespondAt) this.activatePolice();
      else return;
    }
    const playerTarget = this.mode === 'vehicle' && this.playerCar ? this.playerCar.position : this.player.position;
    const searching = this.policePhase === 'search';
    if (this.heat >= 3 && !searching) {
      if (this.roadblockCars.length && this.roadblockCars.every((car) => car.position.distanceTo(playerTarget) > 235)) {
        this.clearPoliceRoadblock();
      }
      if (!this.roadblockCars.length && this.elapsed >= this.nextRoadblockAt) this.spawnPoliceRoadblock();
    }
    let nearest = Infinity;
    for (const car of this.policeCars) {
      const data = car.userData.vehicle;
      if (!data.chasing) continue;
      const index = car.userData.policeIndex ?? 0;
      const searchOffsetX = searching ? Math.cos(this.elapsed * 0.22 + index * 1.7) * (12 + index * 2.5) : 0;
      const searchOffsetZ = searching ? Math.sin(this.elapsed * 0.22 + index * 1.7) * (12 + index * 2.5) : 0;
      const target = searching ? {
        x: this.policeSearchCenter.x + searchOffsetX,
        z: this.policeSearchCenter.z + searchOffsetZ,
        y: this.policeSearchCenter.y,
      } : playerTarget;
      const dx = target.x - car.position.x;
      const dz = target.z - car.position.z;
      const distance = Math.hypot(dx, dz);
      nearest = Math.min(nearest, car.position.distanceTo(playerTarget));
      if (distance > 150) {
        car.position.set(
          clamp(target.x - 35 + index * 18, this.worldBounds.minX + 10, this.waterEdgeX - 10),
          0.16,
          clamp(target.z - 105, this.worldBounds.minZ + 10, this.worldBounds.maxZ - 10),
        );
        data.speed = 20;
        continue;
      }
      const desiredYaw = Math.atan2(dx, dz);
      car.rotation.y = dampAngle(car.rotation.y, desiredYaw, distance < 16 ? 2.8 : 1.25, dt);
      const desiredSpeed = distance < 7 ? 5 : 20 + Math.min(this.heat, 4) * 2.2;
      data.speed = damp(data.speed, desiredSpeed, 2.2, dt);
      const forward = horizontalDirection(car.rotation.y, this.temp.forward);
      const previous = this.temp.v1.copy(car.position);
      car.position.addScaledVector(forward, data.speed * dt);
      let blocked = false;
      for (const collider of this.queryColliders(this.drivingColliderIndex, car.position.x, car.position.z, 2.8)) {
        const probe = this.temp.v2.copy(car.position);
        const hit = collider.polygon
          ? circleVsPolygon(probe, 1.45, collider.polygon)
          : circleVsAABB(probe, 1.45, collider);
        if (hit) {
          car.position.x += probe.x - car.position.x;
          car.position.z += probe.z - car.position.z;
          blocked = true;
        }
      }
      if (blocked) {
        car.position.x = damp(car.position.x, previous.x, 8, dt);
        car.position.z = damp(car.position.z, previous.z, 8, dt);
        data.speed *= 0.45;
        car.rotation.y += 0.65 * dt * (car.position.x > target.x ? 1 : -1);
      }
      car.position.y = this.city.getGroundHeight(car.position.x, car.position.z);
      updateVehicleVisual(car, data.speed, 0, dt);
      if (!searching && distance < 34) this.policeShoot(car, distance);
    }
    for (const car of this.roadblockCars) {
      const distance = car.position.distanceTo(playerTarget);
      if (!searching && distance < 38) this.policeShoot(car, distance);
    }

    if (this.mode === 'foot' && nearest < 4.4) this.bustedTimer += dt;
    else this.bustedTimer = Math.max(0, this.bustedTimer - dt * 1.8);
    if (this.bustedTimer > 2.4) {
      this.bustedTimer = 0;
      this.arrestPlayer();
    }
  }

  policeShoot(car, distance) {
    if (this.heat < 2 || this.policePhase !== 'pursuit' || this.elapsed < (car.userData.nextPoliceShotAt ?? 0)) return;
    const data = car.userData.vehicle;
    car.userData.nextPoliceShotAt = this.elapsed + Math.max(0.72, 1.48 - this.heat * 0.1 - (car.userData.roadblock ? 0.18 : 0));
    const target = this.mode === 'vehicle' && this.playerCar ? this.playerCar.position : this.player.position;
    const origin = this.temp.v1.set(car.position.x, car.position.y + 0.92, car.position.z);
    const end = this.temp.v2.set(target.x, target.y + (this.mode === 'vehicle' ? 0.72 : 1.05), target.z);
    const direction = this.temp.v3.copy(end).sub(origin);
    const targetDistance = direction.length();
    if (targetDistance < 1) return;
    direction.multiplyScalar(1 / targetDistance);
    if (this.shotObstacleDistance(origin, direction, targetDistance + 1) < targetDistance - 1) return;
    const positions = this.policeTracer.geometry.attributes.position;
    positions.setXYZ(0, origin.x, origin.y, origin.z);
    positions.setXYZ(1, end.x, end.y, end.z);
    positions.needsUpdate = true;
    this.policeTracer.geometry.computeBoundingSphere();
    this.policeTracer.visible = true;
    this.policeTracerTimer = 0.075;
    this.audio.tone(68 + this.heat * 3, 0.055, 'square', 0.012);
    const coverMultiplier = this.mode === 'foot' && this.inCover ? 0.42 : 1;
    const chance = clamp(0.42 + this.heat * 0.085 - distance * 0.005, 0.28, 0.86) * coverMultiplier;
    if (this.rng() > chance) {
      this.effects?.emitImpact(end, direction.clone().negate(), 0xff8b72, 3);
      return;
    }
    let damage = 1.7 + this.heat * 0.85;
    const absorbed = Math.min(this.armor, damage);
    this.armor = Math.max(0, this.armor - absorbed);
    damage -= absorbed;
    this.health = clamp(this.health - damage, 0, 100);
    this.damageFlash = Math.max(this.damageFlash, 0.62);
    this.cameraShake = Math.max(this.cameraShake, 0.09);
    this.showDamageDirection(car.position);
    this.effects?.emitImpact(end, direction.clone().negate(), 0xff405d, 7);
    if (this.playerCar) this.damageVehicle(this.playerCar, 1.2 + this.heat * 0.35, 'gun', end);
    this.updateHud();
    this.haptic(22);
  }

  updateHeat(dt) {
    if (this.heat <= 0) return;
    const player = this.mode === 'vehicle' && this.playerCar ? this.playerCar.position : this.player.position;
    const spotted = this.isPlayerSpottedByPolice();
    this.policeSpotted = spotted;
    if (spotted) {
      if (this.policePhase !== 'pursuit') {
        this.policePhase = 'pursuit';
        this.policeSearchTimer = 0;
        this.policeSearchDuration = 0;
        this.policeSearchRadius = 50 + this.heat * 12;
        this.audio.tone(340, 0.1, 'square', 0.025);
        this.toast('<b>警方锁定</b> · 立即脱离视野');
      }
      this.policeLastKnown.copy(player);
      this.policeSearchCenter.copy(player);
      this.heatTimer = 42 + this.heat * 12;
      this.updateWantedHud();
      return;
    }

    if (this.policePhase === 'pursuit') {
      this.policePhase = 'search';
      this.policeSearchTimer = 0;
      this.policeSearchDuration = 20 + this.heat * 6;
      this.policeSearchRadius = 52 + this.heat * 13;
      this.policeSearchCenter.copy(this.policeLastKnown);
      this.audio.tone(180, 0.16, 'triangle', 0.02);
      this.toast('<b>搜索阶段</b> · 离开粉色搜索区并保持隐蔽');
      this.updateWantedHud();
      return;
    }

    if (this.policePhase === 'search') {
      this.policeSearchTimer += dt;
      const nearestCop = this.policeCars.reduce((min, car) => Math.min(min, car.position.distanceTo(player)), Infinity);
      const outsideSearch = player.distanceTo(this.policeSearchCenter) > this.policeSearchRadius;
      if (this.policeSearchTimer >= this.policeSearchDuration && (outsideSearch || nearestCop > 42)) {
        const escapedHeat = this.heat;
        this.setWanted(0);
        this.cameraShake = Math.max(this.cameraShake, 0.04);
        this.audio.tone(620, 0.16, 'triangle', 0.03);
        this.showSubtitle(`<b>EVADED</b> · 已摆脱 ${escapedHeat} 星通缉。`, 3.2);
        this.toast('<b>成功逃脱</b> · 通缉清除');
        this.scheduleSave('wanted-evaded', 260);
      }
      this.updateWantedHud();
    }
  }

  arrestPlayer() {
    const fine = Math.min(this.cash, 300 + this.heat * 150);
    this.bustedCount += 1;
    if (this.race) this.abortStreetRace('', { silent: true });
    if (this.playerCar) {
      const car = this.playerCar;
      car.userData.vehicle.isPlayer = false;
      car.userData.vehicle.occupied = false;
      car.userData.vehicle.speed = 0;
      this.playerCar = null;
      this.effects?.setPlayerVehicle(null);
    }
    this.mode = 'foot';
    this.player.visible = true;
    this.player.position.copy(this.city.spawn);
    this.player.position.y = this.city.getGroundHeight(this.city.spawn.x, this.city.spawn.z);
    this.player.rotation.y = this.city.spawnYaw;
    this.cash = Math.max(0, this.cash - fine);
    this.career.recordSpending(fine);
    this.health = Math.max(60, Math.min(this.health, 80));
    this.armor = Math.max(0, this.armor * 0.5);
    this.vehicleSpeed = 0;
    this.footSpeed = 0;
    this.crouching = false;
    this.setCoverState(false);
    this.carjackState = null;
    this.bustedTimer = 0;
    this.weapon.equipped = false;
    const rig = this.player.userData.rig;
    if (rig?.weapon) rig.weapon.group.visible = false;
    this.ui['weapon-hud'].classList.remove('visible');
    this.ui.reticle.classList.remove('armed');
    this.setWanted(0);
    this.resetMission();
    this.cameraYaw = this.city.spawnYaw;
    this.cameraTilt = 0;
    this.ui['drive-hud'].classList.remove('visible');
    this.audio.stopRadio();
    this.ui.wallet.querySelector('b').textContent = `$${formatMoney(this.cash)}`;
    this.updateWeaponHud();
    this.updateCareerHud();
    this.updateHud();
    this.damageFlash = 0.65;
    this.showSubtitle(`<b>BUSTED</b> · 罚款 $${formatMoney(fine)} · 生涯与解锁内容保留。`, 4.5);
    this.toast(`你被逮捕了 · 罚款 <b>$${formatMoney(fine)}</b> · 第 ${this.bustedCount} 次`);
    this.scheduleSave('busted', 280);
  }

  updateInteractionPrompt() {
    if (!this.started || this.paused) {
      this.ui.prompt.classList.remove('visible', 'busy');
      return;
    }
    if (this.carjackState) {
      const state = this.carjackState;
      this.ui['prompt-copy'].textContent = state.hasOccupant && state.timer < state.grabAt
        ? '拉下司机…'
        : '上车中…';
      this.ui.prompt.querySelector('kbd').textContent = '…';
      this.ui.prompt.classList.add('visible', 'busy');
      return;
    }
    this.ui.prompt.classList.remove('busy');
    if (this.mode === 'vehicle') {
      this.ui['prompt-copy'].textContent = '下车';
      this.ui.prompt.querySelector('kbd').textContent = this.touchMode ? 'TAP' : 'E';
      this.ui.prompt.classList.add('visible');
      return;
    }
    const interior = this.interiorSystem?.findNearby(this.player.position);
    this.interiorSystem.nearbyId = interior?.id ?? null;
    if (interior) {
      this.ui['prompt-copy'].textContent = `进入 ${interior.label} · ${interior.name}`;
      this.ui.prompt.querySelector('kbd').textContent = this.touchMode ? 'TAP' : 'E';
      this.ui.prompt.classList.add('visible');
      return;
    }
    const car = this.findNearestVehicleByGap(5.0);
    this.nearVehicle = car;
    if (car) {
      this.ui['prompt-copy'].textContent = car.userData.vehicle.driver?.visible ? `拉下司机 · ${car.userData.vehicle.label}` : `夺取 ${car.userData.vehicle.label}`;
      this.ui.prompt.querySelector('kbd').textContent = this.touchMode ? 'TAP' : 'E';
      this.ui.prompt.classList.add('visible');
    } else {
      this.ui.prompt.classList.remove('visible');
    }
  }

  updateMarker(dt) {
    if (!this.objectiveMarker.visible) return;
    const { ring, beam, diamond } = this.objectiveMarker.userData;
    const pulse = 1 + Math.sin(this.elapsed * 3.4) * 0.09;
    ring.scale.setScalar(pulse);
    ring.material.opacity = 0.55 + Math.sin(this.elapsed * 3.4) * 0.25;
    beam.material.opacity = 0.045 + Math.sin(this.elapsed * 2.1) * 0.018;
    diamond.rotation.y += dt * 1.8;
    diamond.position.y = 3.12 + Math.sin(this.elapsed * 2.4) * 0.11;
  }

  updateHud() {
    const position = this.mode === 'vehicle' && this.playerCar ? this.playerCar.position : this.player.position;
    if (this.touchMode) this.updateTouchHud();
    const district = this.city.districtAt(position.x, position.z);
    const street = this.city.nearestStreet(position.x, position.z);
    this.ui['location-name'].textContent = district;
    const clock = this.environment?.clockLabel() ?? '18:42';
    const weather = this.environment?.weatherLabel() ?? '晴朗';
    this.ui['district-line'].textContent = `VICE HORIZON · ${clock} · ${weather} · ${street}`;
    this.ui['map-district'].textContent = district;
    this.ui['map-street'].textContent = street;
    this.ui['health-fill'].style.width = `${this.health}%`;
    this.ui['armor-fill'].style.width = `${this.armor}%`;

    if (this.mode === 'vehicle' && this.playerCar) {
      const config = this.playerCar.userData.vehicle.config;
      const mph = Math.abs(this.vehicleSpeed) * 2.23694;
      const ratio = clamp(mph / (config.maxSpeed * 2.23694), 0, 1);
      this.ui['speed-value'].textContent = String(Math.round(mph));
      this.ui['speed-ring'].style.strokeDashoffset = String(301.59 * (1 - ratio));
      this.ui.gear.textContent = this.vehicleSpeed > 0.5 ? 'D' : this.vehicleSpeed < -0.5 ? 'R' : 'N';
      this.ui['car-label'].textContent = this.playerCar.userData.vehicle.label;
      const condition = this.playerCar.userData.vehicle.health ?? 100;
      this.ui['car-health-fill'].style.width = `${condition}%`;
      this.ui['car-condition'].setAttribute('aria-valuenow', String(Math.round(condition)));
      this.ui['car-health-fill'].style.background = condition < 28 ? 'var(--danger)' : condition < 58 ? 'var(--amber)' : 'var(--mint)';
      this.ui['drive-hud'].classList.add('visible');
    } else {
      this.ui['drive-hud'].classList.remove('visible');
    }

    if (this.heat !== Number(this.ui.wanted.dataset.level || 0)) {
      this.ui.wanted.dataset.level = String(this.heat);
    }
    this.updateContractHud();
  }

  buildMinimapBase() {
    if (!this.city || this.minimapBase) return;
    const mapScale = 0.82;
    const margin = 90;
    const oceanMargin = 260;
    const minX = this.worldBounds.minX - margin;
    const maxX = this.waterEdgeX + oceanMargin;
    const minZ = this.worldBounds.minZ - margin;
    const maxZ = this.worldBounds.maxZ + margin;
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil((maxX - minX) * mapScale);
    canvas.height = Math.ceil((maxZ - minZ) * mapScale);
    const ctx = canvas.getContext('2d');
    const toX = (x) => (x - minX) * mapScale;
    const toY = (z) => (maxZ - z) * mapScale;

    ctx.fillStyle = '#171d24';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // The water and beach are painted once into the atlas. Per-frame minimap
    // updates then become a single crop plus moving blips instead of redrawing
    // the full road and building network fourteen times per second.
    const oceanX = toX(this.waterEdgeX);
    const ocean = ctx.createLinearGradient(oceanX, 0, canvas.width, 0);
    ocean.addColorStop(0, '#2f7482');
    ocean.addColorStop(0.22, '#1c5d73');
    ocean.addColorStop(1, '#103e58');
    ctx.fillStyle = ocean;
    ctx.fillRect(oceanX, 0, canvas.width - oceanX, canvas.height);
    ctx.fillStyle = '#bba67d';
    ctx.fillRect(toX(this.waterEdgeX - 92), 0, 92 * mapScale, canvas.height);

    ctx.save();
    ctx.globalAlpha = 0.11;
    ctx.strokeStyle = '#d8efef';
    ctx.lineWidth = 1;
    for (let x = oceanX + 18; x < canvas.width; x += 34) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x - 13, canvas.height);
      ctx.stroke();
    }
    ctx.restore();

    for (const block of this.city.mapBlocks) {
      const x = toX(block.minX);
      const y = toY(block.maxZ);
      const width = Math.max(1, (block.maxX - block.minX) * mapScale);
      const height = Math.max(1, (block.maxZ - block.minZ) * mapScale);
      ctx.fillStyle = 'rgba(4,7,10,0.5)';
      ctx.fillRect(x + 1.4, y + 1.4, width, height);
      if (block.park) ctx.fillStyle = '#3e6951';
      else if (block.landmark) ctx.fillStyle = '#b4546b';
      else if (block.height > 40) ctx.fillStyle = '#77777d';
      else if (block.height > 20) ctx.fillStyle = '#5a5d66';
      else ctx.fillStyle = '#4a4f59';
      ctx.fillRect(x, y, width, height);
      ctx.strokeStyle = 'rgba(255,239,218,0.08)';
      ctx.lineWidth = 0.75;
      ctx.strokeRect(x + 0.35, y + 0.35, Math.max(0.5, width - 0.7), Math.max(0.5, height - 0.7));
    }

    // Tiny deterministic stippling reads as tree canopy without any runtime
    // texture or additional image request.
    ctx.save();
    for (let i = 0; i < this.city.mapBlocks.length; i += 1) {
      const block = this.city.mapBlocks[i];
      if (!block.park) continue;
      const width = Math.max(1, (block.maxX - block.minX) * mapScale);
      const height = Math.max(1, (block.maxZ - block.minZ) * mapScale);
      const x = toX(block.minX);
      const y = toY(block.maxZ);
      ctx.fillStyle = 'rgba(207,235,178,0.28)';
      for (let j = 0; j < 18; j += 1) {
        const px = x + ((j * 37 + i * 19) % 97) / 97 * width;
        const py = y + ((j * 61 + i * 13) % 89) / 89 * height;
        ctx.beginPath();
        ctx.arc(px, py, 0.8 + (j % 3) * 0.35, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const drawRoadPass = (roadWidthScale, color) => {
      ctx.strokeStyle = color;
      for (const segment of this.city.mapRoadSegments ?? []) {
        ctx.lineWidth = Math.max(0.7, segment.w * mapScale * roadWidthScale);
        ctx.beginPath();
        ctx.moveTo(toX(segment.a[0]), toY(segment.a[1]));
        ctx.lineTo(toX(segment.b[0]), toY(segment.b[1]));
        ctx.stroke();
      }
    };
    drawRoadPass(0.98, '#20262d');
    drawRoadPass(0.68, '#8d847d');

    ctx.beginPath();
    ctx.moveTo(oceanX, 0);
    ctx.lineTo(oceanX, canvas.height);
    ctx.strokeStyle = 'rgba(239,220,183,0.46)';
    ctx.lineWidth = 1.25;
    ctx.stroke();

    this.minimapBase = { canvas, minX, maxX, minZ, maxZ, scale: mapScale };
  }

  navigationTarget() {
    if (this.objectiveTarget) return { x: this.objectiveTarget.x, z: this.objectiveTarget.z, kind: 'objective' };
    if (this.waypointTarget) return { x: this.waypointTarget.x, z: this.waypointTarget.z, kind: 'waypoint' };
    return null;
  }

  updateNavigationRoute(force = false) {
    if (!this.navigation || !this.player) return;
    const target = this.navigationTarget();
    if (!target) {
      this.routePoints = [];
      this.routeKey = '';
      this.routeComputedAt = -Infinity;
      return;
    }
    const player = this.mode === 'vehicle' && this.playerCar ? this.playerCar.position : this.player.position;
    const key = `${target.kind}:${Math.round(target.x)}:${Math.round(target.z)}`;
    let nearestRoutePoint = Infinity;
    for (const point of this.routePoints) {
      nearestRoutePoint = Math.min(nearestRoutePoint, Math.hypot(point.x - player.x, point.z - player.z));
    }
    const routeFresh = this.elapsed - this.routeComputedAt < 12;
    if (!force && key === this.routeKey && this.routePoints.length > 1 && nearestRoutePoint < 22 && routeFresh) return;
    const cacheKey = `${target.kind}:${Math.round(target.x)}:${Math.round(target.z)}`;
    this.routePoints = this.navigation.route(player, target, cacheKey);
    this.routeKey = key;
    this.routeComputedAt = this.elapsed;
  }

  drawMinimap() {
    const ctx = this.minimap;
    const size = 256;
    const center = size / 2;
    const range = 175;
    const scale = (size / 2) / range;
    const target = this.mode === 'vehicle' && this.playerCar ? this.playerCar.position : this.player.position;
    const objectiveRgb = this.mission.phase === 'deliver' ? '255,79,135' : '255,200,90';
    const objectiveHex = this.mission.phase === 'deliver' ? '#ff4f87' : '#ffc85a';
    if (!this.minimapFocus.lengthSq()) this.minimapFocus.copy(target);
    this.minimapFocus.lerp(target, this.mode === 'vehicle' ? 0.34 : 0.42);
    const p = this.minimapFocus;
    if (!this.minimapBase) this.buildMinimapBase();
    ctx.clearRect(0, 0, size, size);
    ctx.save();
    ctx.beginPath();
    ctx.arc(center, center, center - 2, 0, Math.PI * 2);
    ctx.clip();

    if (this.minimapBase) {
      const base = this.minimapBase;
      const sourceSize = range * 2 * base.scale;
      const sourceX = (p.x - range - base.minX) * base.scale;
      const sourceY = (base.maxZ - (p.z + range)) * base.scale;
      ctx.fillStyle = '#171d24';
      ctx.fillRect(0, 0, size, size);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(base.canvas, sourceX, sourceY, sourceSize, sourceSize, 0, 0, size, size);
    }

    if (this.routePoints.length > 1) {
      ctx.save();
      ctx.strokeStyle = this.navigationTarget()?.kind === 'waypoint' ? 'rgba(98,232,207,.58)' : `rgba(${objectiveRgb},0.46)`;
      ctx.lineWidth = 4.2;
      ctx.shadowColor = this.navigationTarget()?.kind === 'waypoint' ? 'rgba(98,232,207,.68)' : `rgba(${objectiveRgb},0.72)`;
      ctx.shadowBlur = 7;
      ctx.setLineDash([3, 6]);
      ctx.lineDashOffset = -this.elapsed * 12;
      ctx.beginPath();
      this.routePoints.forEach((point, index) => {
        const px = center + (point.x - p.x) * scale;
        const py = center - (point.z - p.z) * scale;
        if (index === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.restore();
    }

    if (this.heat > 0 && this.policePhase === 'search') {
      ctx.save();
      ctx.fillStyle = 'rgba(255,79,135,.1)';
      ctx.strokeStyle = 'rgba(255,79,135,.58)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(
        center + (this.policeSearchCenter.x - p.x) * scale,
        center - (this.policeSearchCenter.z - p.z) * scale,
        Math.max(8, this.policeSearchRadius * scale),
        0,
        Math.PI * 2,
      );
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    for (const interior of this.visibleInteriors()) {
      const ix = center + (interior.entry.x - p.x) * scale;
      const iy = center - (interior.entry.z - p.z) * scale;
      if (ix < 10 || ix > size - 10 || iy < 10 || iy > size - 10) continue;
      ctx.fillStyle = interior.accent;
      ctx.beginPath();
      ctx.arc(ix, iy, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }

    if (this.waypointTarget) {
      const wx = center + (this.waypointTarget.x - p.x) * scale;
      const wy = center - (this.waypointTarget.z - p.z) * scale;
      if (wx > 4 && wx < size - 4 && wy > 4 && wy < size - 4) {
        ctx.strokeStyle = '#62e8cf';
        ctx.fillStyle = 'rgba(98,232,207,.2)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(wx, wy, 6.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    if (this.objectiveTarget) {
      const ox = center + (this.objectiveTarget.x - p.x) * scale;
      const oy = center - (this.objectiveTarget.z - p.z) * scale;
      if (ox > 0 && ox < size && oy > 0 && oy < size) {
        ctx.save();
        ctx.translate(ox, oy);
        ctx.rotate(Math.PI / 4);
        ctx.fillStyle = objectiveHex;
        ctx.shadowColor = `rgba(${objectiveRgb},0.9)`;
        ctx.shadowBlur = 10;
        ctx.fillRect(-3.4, -3.4, 6.8, 6.8);
        ctx.restore();
        ctx.strokeStyle = `rgba(${objectiveRgb},0.4)`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(ox, oy, 8, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    for (const car of this.vehicles) {
      if (car === this.playerCar) continue;
      const cx = center + (car.position.x - p.x) * scale;
      const cy = center - (car.position.z - p.z) * scale;
      if (cx < 4 || cx > 252 || cy < 4 || cy > 252) continue;
      ctx.beginPath();
      ctx.fillStyle = car.userData.vehicle.isPolice ? '#6fa8ff' : 'rgba(255,234,202,0.68)';
      ctx.arc(cx, cy, car.userData.vehicle.isPolice ? 2.5 : 1.7, 0, Math.PI * 2);
      ctx.fill();
    }

    const yaw = this.mode === 'vehicle' && this.playerCar ? this.playerCar.rotation.y : this.player.rotation.y;
    const sx = Math.sin(yaw);
    const sy = -Math.cos(yaw);
    ctx.save();
    ctx.translate(center, center);
    ctx.rotate(Math.atan2(sy, sx) + Math.PI / 2);
    ctx.shadowColor = 'rgba(0,0,0,0.65)';
    ctx.shadowBlur = 7;
    ctx.fillStyle = 'rgba(8,8,12,0.82)';
    ctx.beginPath();
    ctx.moveTo(0, -10.5);
    ctx.lineTo(7.2, 7.5);
    ctx.lineTo(0, 4.4);
    ctx.lineTo(-7.2, 7.5);
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#fff5e8';
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.lineTo(5.4, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-5.4, 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.fillRect(0, 0, size, 18);
    ctx.restore();
  }

  toast(message) {
    const node = document.createElement('div');
    node.className = 'toast';
    node.innerHTML = message;
    this.ui['toast-stack'].appendChild(node);
    setTimeout(() => {
      node.classList.add('out');
      setTimeout(() => node.remove(), 330);
    }, 2800);
  }

  showSubtitle(message, duration = 3.5) {
    if (!this.uxSettings.subtitles) return;
    // Mobile playfields are too short for a second wide text layer between the
    // objective card and controls. Use the compact toast stack instead.
    if (this.touchMode) {
      this.toast(message);
      return;
    }
    this.ui.subtitle.innerHTML = message;
    this.ui.subtitle.classList.add('visible');
    clearTimeout(this.subtitleTimer);
    this.subtitleTimer = setTimeout(() => this.ui.subtitle.classList.remove('visible'), duration * 1000);
  }

  cinematicBars(duration = 1) {
    this.ui['cinematic-bars'].classList.add('active');
    clearTimeout(this.cinematicTimer);
    this.cinematicTimer = setTimeout(() => {
      if (!this.paused) this.ui['cinematic-bars'].classList.remove('active');
    }, duration * 1000);
  }

  tryUpgradePlayerModel() {
    if (!this.player || this.player.userData.rig?.type === 'gltf') return false;
    if (this.mode !== 'foot' || this.carjackState || this.studioMode || this.footSpeed > 0.5) {
      this.playerUpgradePending = true;
      return false;
    }
    const previous = this.player;
    const upgraded = createDetailedCharacter({
      ...PLAYER_CHARACTER_OPTIONS,
      appearance: this.playerAppearance,
      colorwayId: this.playerColorwayId,
    });
    if (upgraded.userData.rig?.type !== 'gltf') return false;
    upgraded.position.copy(previous.position);
    upgraded.rotation.copy(previous.rotation);
    upgraded.visible = previous.visible;
    this.scene.add(upgraded);
    releaseBlobShadows(previous);
    this.scene.remove(previous);
    disposeCharacterGeometry(previous);
    this.player = upgraded;
    this.playerUpgradePending = false;
    if (this.weapon.equipped) {
      const rig = this.player.userData.rig;
      if (rig?.weapon) rig.weapon.group.visible = true;
    }
    return true;
  }

  respawn(message) {
    if (this.race) this.abortStreetRace('', { silent: true });
    if (this.playerCar) {
      const car = this.playerCar;
      car.userData.vehicle.isPlayer = false;
      car.userData.vehicle.occupied = false;
      car.userData.vehicle.speed = 0;
      this.playerCar = null;
      this.effects?.setPlayerVehicle(null);
    }
    this.mode = 'foot';
    this.player.visible = true;
    this.player.position.copy(this.city.spawn);
    this.player.position.y = this.city.getGroundHeight(this.city.spawn.x, this.city.spawn.z);
    this.player.rotation.y = this.city.spawnYaw;
    this.footSpeed = 0;
    this.vehicleSpeed = 0;
    this.crouching = false;
    this.setCoverState(false);
    this.meleeCooldown = 0;
    this.meleeAlternate = false;
    this.carjackState = null;
    this.verticalVelocity = 0;
    this.onGround = true;
    this.health = 100;
    this.armor = 0;
    for (const [id, weapon] of Object.entries(this.weapons)) {
      weapon.equipped = false;
      weapon.ammo = weapon.magazineSize;
      weapon.reserve = id === 'smg' ? 96 : 72;
      weapon.reloading = 0;
      weapon.cooldown = 0;
    }
    this.weaponId = 'pistol';
    this.weapon = this.weapons.pistol;
    this.syncWeaponVisual();
    const playerRig = this.player.userData.rig;
    cancelCharacterAction(this.player, 0.08);
    if (playerRig?.weapon) playerRig.weapon.group.visible = false;
    this.ui['weapon-hud'].classList.remove('visible', 'reloading');
    this.ui.reticle.classList.remove('armed');
    this.updateWeaponHud();
    this.updateTouchHud();
    this.setWanted(0);
    this.bustedTimer = 0;
    this.cameraYaw = this.city.spawnYaw;
    this.cameraTilt = 0;
    this.ui['drive-hud'].classList.remove('visible');
    this.audio.stopRadio();
    this.damageFlash = 0.8;
    this.cash = 25480;
    this.contractTotalEarned = 0;
    this.ui.wallet.querySelector('b').textContent = `$${formatMoney(this.cash)}`;
    this.resetMission();
    this.worldResetPending = true;
    if (this.playerUpgradePending) this.tryUpgradePlayerModel();
    this.toast(message === 'BUSTED' ? '你被逮捕了 · 存档已重置' : '你被送回了 SOUTH BEACH · 世界已重置');
    this.showSubtitle(message === 'BUSTED' ? '<b>BUSTED</b> · 这次算你走运。' : '<b>WASTED</b> · 城市不会为你停下。', 3.2);
  }

  resetWorldForRespawn() {
    this.effects?.setPlayerVehicle(null);
    this.effects?.reset?.();

    for (const car of this.vehicles) {
      releaseBlobShadows(car);
      disposeVehicleGeometry(car);
      this.scene.remove(car);
    }
    for (const npc of this.pedestrians) {
      releaseBlobShadows(npc);
      this.scene.remove(npc);
    }
    for (const child of [...this.scene.children]) {
      if (!child.userData.worldStain) continue;
      child.geometry?.dispose();
      this.scene.remove(child);
    }

    this.vehicles = [];
    this.pedestrians = [];
    this.policeCars = [];
    this.spawnCar = null;
    this.playerCar = null;
    this.carjackState = null;
    this.intersectionReservations.clear();
    this.policeActive = false;
    this.policeRespondAt = 0;
    this.heatTimer = 0;
    this.bustedTimer = 0;
    this.heat = 0;
    this.policePhase = 'clear';
    this.policeSearchTimer = 0;
    this.policeSearchDuration = 0;
    this.policeSpotted = false;
    this.starElements.forEach((star) => star.classList.remove('on'));
    this.ui.wanted.classList.remove('active');
    this.ui.wanted.dataset.level = '0';

    // Rebuild the dynamic layer from the same deterministic seed. This removes
    // wrecks, fire, dead pedestrians, displaced traffic and stale impact state.
    this.rng = mulberry32(0x51c3a9);
    this.createVehicles();
    this.createPedestrians();

    for (const pickup of this.pickups) {
      const data = pickup.userData.pickup;
      data.active = true;
      data.respawnAt = 0;
      pickup.visible = true;
      pickup.position.y = data.baseY;
    }

    this.resetMission();
    this.updateHud();
    this.updateCareerHud();
    this.drawMinimap();
    this.scheduleSave('respawn', 450);
  }

  getCameraTarget() {
    if (this.mode === 'vehicle' && this.playerCar) {
      const type = this.playerCar.userData.vehicle.type;
      const height = type === 'truck' ? 1.92 : type === 'motorcycle' ? 1.08 : 1.35;
      return this.temp.v1.copy(this.playerCar.position).add(new THREE.Vector3(0, height, 0));
    }
    return this.temp.v1.copy(this.player.position).add(new THREE.Vector3(0, this.crouching ? 0.82 : 1.12, 0));
  }

  cameraClearance(target, desired) {
    this.cameraDirection.copy(desired).sub(target);
    const distance = this.cameraDirection.length();
    if (distance < 0.001) return 0;
    this.cameraDirection.multiplyScalar(1 / distance);
    this.cameraRay.set(target, this.cameraDirection);
    let nearest = distance;
    // Camera clearance runs every frame and used to scan all 1,800+ building
    // boxes. Query only the 2D bounds crossed by the short chase-camera ray;
    // large buildings are registered in every grid cell they overlap.
    const minX = Math.min(target.x, desired.x) - 0.6;
    const maxX = Math.max(target.x, desired.x) + 0.6;
    const minZ = Math.min(target.z, desired.z) - 0.6;
    const maxZ = Math.max(target.z, desired.z) + 0.6;
    for (const box of this.queryBoxIndex(this.cameraColliderIndex, minX, minZ, maxX, maxZ)) {
      const hit = this.cameraRay.intersectBox(box, this.cameraHitPoint);
      if (!hit) continue;
      const hitDistance = hit.distanceTo(target);
      if (hitDistance > 0.15 && hitDistance < nearest) nearest = hitDistance;
    }
    // Vehicles are dynamic and therefore not in the static building index.
    // Without this local OBB test the chase camera can slide inside a parked
    // car or traffic vehicle that is behind the player.
    for (const car of this.vehicles) {
      const data = car.userData.vehicle;
      if (car === this.playerCar || !car.visible || data.destroyed) continue;
      const dxWorld = car.position.x - target.x;
      const dzWorld = car.position.z - target.z;
      if (dxWorld * dxWorld + dzWorld * dzWorld > 24 * 24) continue;
      const cos = Math.cos(car.rotation.y);
      const sin = Math.sin(car.rotation.y);
      const originX = target.x - car.position.x;
      const originZ = target.z - car.position.z;
      const rayX = this.cameraDirection.x;
      const rayZ = this.cameraDirection.z;
      const localOriginX = cos * originX - sin * originZ;
      const localOriginZ = sin * originX + cos * originZ;
      const localRayX = cos * rayX - sin * rayZ;
      const localRayZ = sin * rayX + cos * rayZ;
      const localOriginY = target.y - car.position.y;
      const halfWidth = (data.config?.width ?? 2) * 0.5 + 0.12;
      const halfLength = (data.config?.length ?? 4.6) * 0.5 + 0.14;
      let enter = 0.08;
      let exit = nearest;
      let valid = true;
      for (const [origin, direction, min, max] of [
        [localOriginX, localRayX, -halfWidth, halfWidth],
        [localOriginZ, localRayZ, -halfLength, halfLength],
        [localOriginY, this.cameraDirection.y, 0.12, 2.05],
      ]) {
        if (Math.abs(direction) < 1e-6) {
          if (origin < min || origin > max) valid = false;
          continue;
        }
        let near = (min - origin) / direction;
        let far = (max - origin) / direction;
        if (near > far) [near, far] = [far, near];
        enter = Math.max(enter, near);
        exit = Math.min(exit, far);
        if (enter > exit) {
          valid = false;
          break;
        }
      }
      if (valid && enter < nearest) nearest = enter;
    }
    return nearest;
  }

  clipCameraToWorld(target, desired) {
    let nearest = this.cameraClearance(target, desired);
    const horizontal = Math.hypot(desired.x - target.x, desired.z - target.z);
    const vertical = desired.y - target.y;

    // If a wall forces the chase camera uncomfortably close, orbit to a nearby
    // clear shoulder instead of filling the screen with the player's back.
    if (nearest < 2.35 && horizontal > 2.2) {
      let bestDesired = null;
      let bestScore = nearest;
      for (const offset of [0.55, -0.55, 1.0, -1.0, 1.45, -1.45]) {
        const yaw = this.cameraYaw + offset;
        const candidate = new THREE.Vector3(
          target.x - Math.sin(yaw) * horizontal,
          target.y + vertical,
          target.z - Math.cos(yaw) * horizontal,
        );
        const clearance = this.cameraClearance(target, candidate);
        const score = clearance - Math.abs(offset) * 0.42;
        if (score > bestScore + 0.8) {
          bestScore = score;
          bestDesired = candidate;
        }
      }
      if (bestDesired) {
        desired.copy(bestDesired);
        nearest = this.cameraClearance(target, desired);
      }
    }

    const distance = desired.distanceTo(target);
    if (nearest < distance) {
      const safeDistance = Math.max(0.72, nearest - 0.38);
      this.cameraDirection.copy(desired).sub(target).normalize();
      desired.copy(target).addScaledVector(this.cameraDirection, safeDistance);
      if (safeDistance < 1.55) desired.y += (1.55 - safeDistance) * 0.62;
    }
  }

  updateCamera(dt) {
    if (!this.uxSettings.cameraShake || !this.uxSettings.motion) this.cameraShake = 0;
    if (this.studioMode) {
      this.poseStudio?.updateCamera(dt);
      return;
    }
    if (this.started && !this.paused) {
      const lookSpeed = 1.55;
      if (this.keys.ArrowLeft) this.cameraYaw += lookSpeed * dt;
      if (this.keys.ArrowRight) this.cameraYaw -= lookSpeed * dt;
      if (this.keys.ArrowUp) this.cameraTilt = clamp(this.cameraTilt + lookSpeed * dt, -0.82, 0.72);
      if (this.keys.ArrowDown) this.cameraTilt = clamp(this.cameraTilt - lookSpeed * dt, -0.82, 0.72);
      if (this.keys.ArrowLeft || this.keys.ArrowRight || this.keys.ArrowUp || this.keys.ArrowDown) {
        this.lastLookTime = this.elapsed;
      }
    }
    if (!this.started) {
      const orbit = this.elapsed * 0.075;
      const target = this.temp.v1.copy(this.player.position).add(new THREE.Vector3(0, 1.15, 0));
      const desired = this.temp.v2.set(
        target.x + Math.sin(orbit) * 7.2,
        target.y + 2.4,
        target.z + Math.cos(orbit) * 7.2,
      );
      this.camera.position.lerp(desired, 1 - Math.exp(-2.6 * dt));
      this.camera.lookAt(target.x, 1.05, target.z - 1.2);
      this.cameraTarget.copy(target);
      this.camera.fov = damp(this.camera.fov, 54, 2, dt);
      this.camera.updateProjectionMatrix();
      return;
    }

    if (this.mode === 'vehicle' && this.playerCar) {
      if (this.elapsed - this.lastLookTime > 1.15 && Math.abs(this.vehicleSpeed) > 2.5) {
        this.cameraYaw = dampAngle(this.cameraYaw, this.playerCar.rotation.y, 1.7, dt);
      }
    }

    if (this.mode === 'vehicle' && this.playerCar && this.cameraMode === 'cockpit') {
      const car = this.playerCar;
      const data = car.userData.vehicle;
      const yaw = car.rotation.y;
      const forwardX = Math.sin(yaw);
      const forwardZ = Math.cos(yaw);
      const rightX = Math.cos(yaw);
      const rightZ = -Math.sin(yaw);
      const isMotorcycle = data.type === 'motorcycle';
      const isTruck = data.type === 'truck';
      // A near plane that is safe for the chase camera clips the cabin shell
      // into ugly bars when the eye sits inside. Cockpit view uses a 3 cm near
      // plane and a slightly raised eye point so the windshield/roof frame is
      // readable without slicing through the camera.
      if (this.camera.near !== 0.03) {
        this.camera.near = 0.03;
        this.camera.updateProjectionMatrix();
      }
      const eyeHeight = isMotorcycle ? 1.54 : isTruck ? 2.05 : 1.58;
      const lateral = isMotorcycle ? 0 : -0.29;
      const eyeForward = isMotorcycle ? 0.02 : isTruck ? 0.38 : 0.16;
      const eye = this.temp.v1.set(
        car.position.x + rightX * lateral + forwardX * eyeForward,
        car.position.y + eyeHeight,
        car.position.z + rightZ * lateral + forwardZ * eyeForward,
      );
      const lookForward = this.temp.forward.set(Math.sin(this.cameraYaw), 0, Math.cos(this.cameraYaw));
      const eyeLerp = 1 - Math.exp(-22 * dt);
      this.camera.position.lerp(eye, eyeLerp);
      this.cameraTarget.copy(eye);
      this.camera.lookAt(
        eye.x + lookForward.x * 28,
        eye.y + 0.06,
        eye.z + lookForward.z * 28,
      );
      if (Math.abs(this.cameraTilt) > 0.001) this.camera.rotateX(this.cameraTilt);
      if (this.cameraShake > 0.001) {
        const shake = this.cameraShake * 0.48;
        this.camera.position.x += (Math.random() - 0.5) * shake;
        this.camera.position.y += (Math.random() - 0.5) * shake * 0.7;
        this.camera.position.z += (Math.random() - 0.5) * shake;
        this.cameraShake = damp(this.cameraShake, 0, 8, dt);
      }
      const speedRatio = clamp(Math.abs(this.vehicleSpeed) / data.config.maxSpeed, 0, 1);
      this.camera.fov = damp(this.camera.fov, 67 + speedRatio * 8, 4, dt);
      this.camera.updateProjectionMatrix();
      return;
    }
    if (this.camera.near !== 0.25) {
      this.camera.near = 0.25;
      this.camera.updateProjectionMatrix();
    }
    if (this.carjackState?.car) {
      const car = this.carjackState.car;
      const faceCar = Math.atan2(car.position.x - this.player.position.x, car.position.z - this.player.position.z);
      this.cameraYaw = dampAngle(this.cameraYaw, faceCar, 4.2, dt);
      this.cameraTilt = damp(this.cameraTilt, 0.12, 3.4, dt);
    }
    const target = this.getCameraTarget();
    const vehicleType = this.playerCar?.userData.vehicle.type;
    const distance = this.mode === 'vehicle'
      ? Math.max(vehicleType === 'motorcycle' ? 5.7 : 6.4, this.cameraDistance + (vehicleType === 'truck' ? 2.25 : 1.1))
      : this.cameraDistance;
    const horizontal = distance * Math.cos(this.cameraPitch);
    const forward = this.temp.forward.set(Math.sin(this.cameraYaw), 0, Math.cos(this.cameraYaw));
    const desired = this.temp.v2.set(
      target.x - forward.x * horizontal,
      target.y + Math.sin(this.cameraPitch) * distance + 0.55,
      target.z - forward.z * horizontal,
    );
    if (this.mode === 'foot') {
      // Shoulder framing keeps the character out of the dead center and opens
      // up the street, storefronts and traffic ahead. The offset is camera-only;
      // movement and aiming still use the true player origin.
      desired.x += forward.z * 0.42;
      desired.z -= forward.x * 0.42;
    }

    this.clipCameraToWorld(target, desired);
    desired.y = Math.max(desired.y, 0.72);
    const lerpFactor = 1 - Math.exp(-(this.mode === 'vehicle' ? 5.2 : 8.5) * dt);
    this.camera.position.lerp(desired, lerpFactor);
    this.cameraTarget.lerp(target, 1 - Math.exp(-11 * dt));

    if (this.cameraShake > 0.001) {
      const shake = this.cameraShake;
      this.camera.position.x += (Math.random() - 0.5) * shake;
      this.camera.position.y += (Math.random() - 0.5) * shake * 0.65;
      this.camera.position.z += (Math.random() - 0.5) * shake;
      this.cameraShake = damp(this.cameraShake, 0, 8, dt);
    }
    const lookAhead = this.mode === 'vehicle' ? 2.2 : 1.15;
    this.camera.lookAt(
      this.cameraTarget.x + forward.x * lookAhead,
      this.cameraTarget.y + (this.mode === 'vehicle' ? 0.15 : 0.16),
      this.cameraTarget.z + forward.z * lookAhead,
    );
    // lookAt keeps the chase framing stable; this local pitch is the actual
    // free-look axis used for looking up at towers or down at the pavement.
    if (Math.abs(this.cameraTilt) > 0.001) this.camera.rotateX(this.cameraTilt);
    const config = this.playerCar?.userData.vehicle.config;
    const speedRatio = config ? clamp(Math.abs(this.vehicleSpeed) / config.maxSpeed, 0, 1) : 0;
    const footRatio = clamp(this.footSpeed / PLAYER_RUN_SPEED, 0, 1);
    const targetFov = (this.mode === 'vehicle' ? 60 : 61 + footRatio * 5.5) + speedRatio * 9;
    this.camera.fov = damp(this.camera.fov, targetFov, 3, dt);
    this.camera.updateProjectionMatrix();
  }

  frame(time = performance.now()) {
    if (document.hidden || this.paused) {
      this.lastRenderTime = time;
      this.lastFrameTime = time;
      return;
    }

    // Keep the play experience at a stable 60 FPS while avoiding the extra heat
    // caused by rendering two invisible frames on 120/144 Hz displays.
    const targetInterval = 1000 / (this.started ? this.targetFrameRate : 30);
    if (this.lastRenderTime && time - this.lastRenderTime < targetInterval - 1.2) return;
    const dt = this.lastFrameTime
      ? Math.min((time - this.lastFrameTime) / 1000, 0.05)
      : Math.min(this.clock.getDelta(), 0.05);
    this.lastRenderTime = time;
    const frameMs = this.lastFrameTime ? time - this.lastFrameTime : 0;
    this.lastFrameTime = time;
    this.elapsed += dt;

    const updateStart = performance.now();
    if (this.started && !this.studioMode) this.update(dt);
    else {
      if (!this.started) {
        this.updateTraffic(dt);
        this.updatePedestrians(dt);
        this.audio.updateVehicle(0, 0, false);
      }
    }
    this.updateCamera(dt);
    const updateEnd = performance.now();
    const focusPosition = this.mode === 'vehicle' && this.playerCar ? this.playerCar.position : this.player.position;
    this.city.update(this.elapsed, focusPosition);
    this.environment?.update(dt);
    // Wet surfaces gather more image-based light at night; cars and storefront
    // glass benefit from the same HDR environment without adding real lights.
    this.scene.environmentIntensity = 0.78 + (this.environment?.rainBlend ?? 0) * 0.26 + (this.environment?.nightBlend ?? 0) * 0.05;
    updateBlobShadows(this.camera);
    this.scene.userData.cameraPosition = this.camera.position;
    let sunVisibility = 0;
    const sunScreen = this.temp.v2.set(0.5, 0.5);
    if (this.city?.sunDirection) {
      this.camera.getWorldDirection(this.temp.v3);
      sunVisibility = clamp(this.temp.v3.dot(this.city.sunDirection) * 1.85 - 0.42, 0, 1);
      const sunProjected = this.temp.v1.copy(this.camera.position).addScaledVector(this.city.sunDirection, 1000).project(this.camera);
      if (sunProjected.z < 1.0) sunScreen.set(sunProjected.x * 0.5 + 0.5, sunProjected.y * 0.5 + 0.5);
      else sunVisibility = 0;
    }
    const environmentExposure = this.environment?.targetExposure ?? 1.05;
    const studioExposure = this.poseStudio?.active ? this.poseStudio.exposure : 0;
    this.renderer.toneMappingExposure = damp(this.renderer.toneMappingExposure, environmentExposure + studioExposure - sunVisibility * 0.045 + this.damageFlash * 0.3, 3, dt);
    this.renderer.info.reset();
    this.renderPipeline.render({
      elapsed: this.elapsed,
      exposure: this.renderer.toneMappingExposure,
      sunScreen,
      sunVisible: sunVisibility,
      damageFlash: this.damageFlash,
      rainBlend: this.environment?.rainBlend ?? 0,
      nightMix: this.environment?.nightBlend ?? 0,
    });
    this.updateAdaptiveResolution(frameMs);
    const renderMs = performance.now() - updateEnd;
    this.updateRuntimeDiagnostics(dt, updateEnd - updateStart, renderMs);
    if (this.debugMode && this.ui['debug-stats']) {
      this.perfFrames += 1;
      this.perfTime += dt;
      this.perfFrameSum += dt;
      this.perfUpdateSum += updateEnd - updateStart;
      this.perfRenderSum += renderMs;
      if (this.perfTime > 0.75) {
        const fps = this.perfFrames / this.perfTime;
        const frameMs = (this.perfFrameSum / this.perfFrames) * 1000;
        const info = this.renderer.info.render;
        const playerPos = this.mode === 'vehicle' && this.playerCar ? this.playerCar.position : this.player.position;
        const updateMs = this.perfUpdateSum / this.perfFrames;
        const renderAvg = this.perfRenderSum / this.perfFrames;
        this.ui['debug-stats'].textContent = `${fps.toFixed(0)} FPS · ${frameMs.toFixed(1)} ms · U ${updateMs.toFixed(1)} / R ${renderAvg.toFixed(1)} · S ${this.renderScale.toFixed(2)} · ${info.calls} calls · ${(info.triangles / 1000).toFixed(0)}k tris · ${playerPos.x.toFixed(0)},${playerPos.z.toFixed(0)}${this.city?.osm ? ' · OSM/ODbL' : ''}`;
        this.perfFrames = 0;
        this.perfTime = 0;
        this.perfFrameSum = 0;
        this.perfUpdateSum = 0;
        this.perfRenderSum = 0;
      }
    }
    this.startReminder();
  }
}
