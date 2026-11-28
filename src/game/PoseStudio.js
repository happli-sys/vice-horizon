import * as THREE from 'three';
import { poseCharacterLimb, resetCharacterAnimation, setCharacterPose } from '../world/characters.js';

const PRESETS = [
  { label: '自然', animation: 'Idle', time: 0.34 },
  { label: '持枪', animation: 'Aim', time: 0.22 },
  { label: '射击', animation: 'Shoot', time: 0.2 },
  { label: '蹲伏', animation: 'CrouchIdle', time: 0.48 },
  { label: '出拳', animation: 'PunchCross', time: 0.34 },
  { label: '受击', animation: 'Hit', time: 0.22 },
  { label: '驾驶', animation: 'DriveLoop', time: 0.24 },
];

const HANDLE_DEFINITIONS = [
  { limb: 'handL', label: '左手', color: 0xff7da8 },
  { limb: 'handR', label: '右手', color: 0xff4f87 },
  { limb: 'footL', label: '左脚', color: 0x8af2df },
  { limb: 'footR', label: '右脚', color: 0x62e8cf },
];

const BONE_BY_LIMB = {
  handL: 'handL',
  handR: 'handR',
  footL: 'footL',
  footR: 'footR',
};

const DEG = Math.PI / 180;
const _cameraDirection = new THREE.Vector3();
const _planeHit = new THREE.Vector3();
const _target = new THREE.Vector3();
const _desired = new THREE.Vector3();
const _projected = new THREE.Vector3();

/**
 * A compact pose/camera studio adapted from Fisher-Pose-3D's MIT-licensed
 * editor ideas: orbit framing, frozen pose presets, draggable limb joints and
 * a clean pose capture. It is intentionally independent of ComfyUI and keeps
 * the normal open-world simulation untouched while active.
 */
export class PoseStudio {
  constructor(game) {
    this.game = game;
    this.active = false;
    this.azimuth = 0;
    this.elevation = 9;
    this.distance = 4.15;
    this.fov = 47;
    this.exposure = 0;
    this.presetIndex = 0;
    this.drag = null;
    this.hovered = null;
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.dragPlane = new THREE.Plane();
    this.handleGroup = new THREE.Group();
    this.handleGroup.name = 'PoseStudioHandles';
    this.handleGroup.visible = false;
    this.handles = [];
    this.baseScale = new Map();
    this.weaponWasVisible = false;
    this.makeHandles();
    game.scene.add(this.handleGroup);
    this.setupUI();
    this.setupInput();
  }

  makeHandles() {
    const geometry = new THREE.SphereGeometry(0.055, 14, 10);
    for (const definition of HANDLE_DEFINITIONS) {
      const material = new THREE.MeshBasicMaterial({
        color: definition.color,
        depthTest: false,
        depthWrite: false,
        transparent: true,
        opacity: 0.96,
        toneMapped: false,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.renderOrder = 1000;
      mesh.userData.poseLimb = definition.limb;
      mesh.userData.label = definition.label;
      mesh.userData.handle = true;
      this.handleGroup.add(mesh);
      this.handles.push(mesh);
      this.baseScale.set(mesh, 1);
    }
  }

  setupUI() {
    const byId = (id) => document.getElementById(id);
    this.ui = {
      panel: byId('pose-studio'),
      presets: byId('pose-presets'),
      azimuth: byId('pose-azimuth'),
      elevation: byId('pose-elevation'),
      distance: byId('pose-distance'),
      azimuthValue: byId('pose-azimuth-value'),
      elevationValue: byId('pose-elevation-value'),
      distanceValue: byId('pose-distance-value'),
      fov: byId('pose-fov'),
      fovValue: byId('pose-fov-value'),
      exposure: byId('pose-exposure'),
      exposureValue: byId('pose-exposure-value'),
      time: byId('pose-time'),
      weather: byId('pose-weather'),
      selected: byId('pose-selected'),
      shot: byId('pose-shot'),
      reset: byId('pose-reset'),
      close: byId('pose-close'),
      flash: byId('pose-flash'),
    };

    PRESETS.forEach((preset, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'pose-preset';
      button.textContent = preset.label;
      button.dataset.index = String(index);
      button.addEventListener('click', () => this.applyPreset(index));
      this.ui.presets.appendChild(button);
    });

    this.ui.azimuth.addEventListener('input', () => {
      this.azimuth = Number(this.ui.azimuth.value);
      this.syncCameraLabels();
      this.snapCamera();
    });
    this.ui.elevation.addEventListener('input', () => {
      this.elevation = Number(this.ui.elevation.value);
      this.syncCameraLabels();
      this.snapCamera();
    });
    this.ui.distance.addEventListener('input', () => {
      this.distance = Number(this.ui.distance.value);
      this.syncCameraLabels();
      this.snapCamera();
    });
    this.ui.fov.addEventListener('input', () => {
      this.fov = Number(this.ui.fov.value);
      this.syncCameraLabels();
      this.snapCamera();
    });
    this.ui.exposure.addEventListener('input', () => {
      this.exposure = Number(this.ui.exposure.value);
      this.syncCameraLabels();
    });
    this.ui.time.addEventListener('click', () => {
      this.game.environment.cycleTimePreset();
      this.syncEnvironmentLabels();
    });
    this.ui.weather.addEventListener('click', () => {
      this.game.environment.cycleWeather();
      this.syncEnvironmentLabels();
    });
    this.ui.shot.addEventListener('click', () => this.capture());
    this.ui.reset.addEventListener('click', () => this.reset());
    this.ui.close.addEventListener('click', () => this.game.togglePoseStudio(false));
    this.syncControls();
  }

  setupInput() {
    const canvas = this.game.renderer.domElement;
    canvas.addEventListener('pointerdown', (event) => this.onPointerDown(event), { capture: true });
    canvas.addEventListener('pointermove', (event) => this.onPointerMove(event), { capture: true });
    canvas.addEventListener('pointerup', (event) => this.onPointerUp(event), { capture: true });
    canvas.addEventListener('pointercancel', (event) => this.onPointerUp(event), { capture: true });
    canvas.addEventListener('wheel', (event) => this.onWheel(event), { capture: true, passive: false });
    canvas.addEventListener('click', (event) => {
      if (!this.active) return;
      event.preventDefault();
      event.stopPropagation();
    }, { capture: true });
  }

  activate() {
    if (this.active) return;
    this.active = true;
    this.game.keys = {};
    this.game.ui['cinematic-bars'].classList.remove('active');
    if (document.pointerLockElement) document.exitPointerLock();
    this.ui.panel.hidden = false;
    document.getElementById('game-shell')?.classList.add('pose-mode');
    this.handleGroup.visible = true;
    this.presetIndex = 0;
    this.weaponWasVisible = Boolean(this.game.player?.userData?.rig?.weapon?.group?.visible);
    this.applyPreset(0, false);
    this.snapCamera();
    this.syncCameraLabels();
    this.game.renderer.domElement.style.cursor = 'grab';
    this.syncControls();
  }

  deactivate() {
    if (!this.active) return;
    this.active = false;
    this.drag = null;
    this.hovered = null;
    this.handleGroup.visible = false;
    this.ui.panel.hidden = true;
    document.getElementById('game-shell')?.classList.remove('pose-mode');
    this.game.renderer.domElement.style.cursor = 'crosshair';
    resetCharacterAnimation(this.game.player);
    const weapon = this.game.player?.userData?.rig?.weapon?.group;
    if (weapon) weapon.visible = this.weaponWasVisible;
  }

  applyPreset(index, snap = true) {
    const preset = PRESETS[index] ?? PRESETS[0];
    this.presetIndex = index;
    setCharacterPose(this.game.player, preset.animation, preset.time);
    const weapon = this.game.player.userData.rig?.weapon?.group;
    if (weapon) weapon.visible = this.weaponWasVisible || ['Aim', 'Shoot'].includes(preset.animation);
    for (const button of this.ui.presets.querySelectorAll('button')) {
      const active = Number(button.dataset.index) === index;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    this.ui.selected.textContent = preset.label;
    this.updateHandles();
    if (snap) this.snapCamera();
  }

  reset() {
    this.azimuth = 0;
    this.elevation = 9;
    this.distance = 4.15;
    this.fov = 47;
    this.exposure = 0;
    this.syncControls();
    this.applyPreset(0);
    this.game.toast('POSE STUDIO · 已恢复自然站姿');
  }

  syncControls() {
    this.ui.azimuth.value = String(this.azimuth);
    this.ui.elevation.value = String(this.elevation);
    this.ui.distance.value = this.distance.toFixed(2);
    this.ui.fov.value = String(this.fov);
    this.ui.exposure.value = this.exposure.toFixed(1);
    this.syncEnvironmentLabels();
    this.syncCameraLabels();
  }

  syncEnvironmentLabels() {
    const environment = this.game.environment;
    if (!environment) return;
    if (this.ui.time) this.ui.time.textContent = `时间：${environment.clockLabel()}`;
    if (this.ui.weather) this.ui.weather.textContent = `天气：${environment.weatherLabel()}`;
  }

  syncCameraLabels() {
    this.ui.azimuthValue.value = `${Math.round(this.azimuth)}°`;
    this.ui.elevationValue.value = `${Math.round(this.elevation)}°`;
    this.ui.distanceValue.value = `${this.distance.toFixed(1)}m`;
    this.ui.fovValue.value = `${Math.round(this.fov)}°`;
    this.ui.exposureValue.value = `${this.exposure >= 0 ? '+' : ''}${this.exposure.toFixed(1)} EV`;
    this.syncEnvironmentLabels();
  }

  snapCamera() {
    this.updateTarget();
    const orbit = this.game.player.rotation.y + this.azimuth * DEG;
    const horizontal = this.distance * Math.cos(this.elevation * DEG);
    _desired.set(
      _target.x + Math.sin(orbit) * horizontal,
      _target.y + Math.sin(this.elevation * DEG) * this.distance + 0.18,
      _target.z + Math.cos(orbit) * horizontal,
    );
    this.game.camera.position.copy(_desired);
    this.game.camera.fov = this.fov;
    this.game.camera.lookAt(_target);
    this.game.camera.updateProjectionMatrix();
  }

  updateTarget() {
    _target.copy(this.game.player.position).add(new THREE.Vector3(0, 1.02, 0));
  }

  updateCamera(dt) {
    if (!this.active) return;
    this.updateTarget();
    const orbit = this.game.player.rotation.y + this.azimuth * DEG;
    const horizontal = this.distance * Math.cos(this.elevation * DEG);
    _desired.set(
      _target.x + Math.sin(orbit) * horizontal,
      _target.y + Math.sin(this.elevation * DEG) * this.distance + 0.18,
      _target.z + Math.cos(orbit) * horizontal,
    );
    this.game.camera.position.lerp(_desired, 1 - Math.exp(-18 * Math.min(dt, 0.05)));
    this.game.camera.fov = THREE.MathUtils.damp(this.game.camera.fov, this.fov, 12, dt);
    this.game.camera.lookAt(_target);
    this.game.camera.updateProjectionMatrix();
    this.updateHandles();
  }

  updateHandles() {
    if (!this.active) return;
    const rig = this.game.player?.userData?.rig;
    if (rig?.type !== 'gltf') return;
    for (const handle of this.handles) {
      const bone = rig.bones?.[BONE_BY_LIMB[handle.userData.poseLimb]];
      if (!bone) {
        handle.visible = false;
        continue;
      }
      handle.visible = true;
      bone.getWorldPosition(handle.position);
      handle.scale.setScalar(handle === this.hovered ? 1.45 : 1);
    }
  }

  setPointer(event) {
    const rect = this.game.renderer.domElement.getBoundingClientRect();
    this.pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
  }

  pickHandle() {
    this.raycaster.setFromCamera(this.pointer, this.game.camera);
    const direct = this.raycaster.intersectObjects(this.handles, false)[0]?.object;
    if (direct) return direct;
    // Joint markers are deliberately small. A screen-space fallback keeps
    // grabbing comfortable on high-DPI displays and touch-sized viewports.
    let nearest = null;
    let nearestDistance = 0.0028;
    for (const handle of this.handles) {
      if (!handle.visible) continue;
      handle.getWorldPosition(_projected).project(this.game.camera);
      if (_projected.z < -1 || _projected.z > 1) continue;
      const dx = _projected.x - this.pointer.x;
      const dy = _projected.y - this.pointer.y;
      const distance = dx * dx + dy * dy;
      if (distance < nearestDistance) {
        nearest = handle;
        nearestDistance = distance;
      }
    }
    return nearest;
  }

  onPointerDown(event) {
    if (!this.active || event.button > 2) return;
    event.preventDefault();
    event.stopPropagation();
    this.game.renderer.domElement.setPointerCapture?.(event.pointerId);
    this.setPointer(event);
    const hit = this.pickHandle();
    if (hit) {
      this.game.camera.getWorldDirection(_cameraDirection);
      this.dragPlane.setFromNormalAndCoplanarPoint(_cameraDirection, hit.position);
      this.drag = { type: 'joint', pointerId: event.pointerId, handle: hit, label: hit.userData.label };
      this.game.renderer.domElement.style.cursor = 'grabbing';
      return;
    }
    this.drag = {
      type: 'orbit',
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
    };
    this.game.renderer.domElement.style.cursor = 'grabbing';
  }

  onPointerMove(event) {
    if (!this.active) return;
    event.preventDefault();
    event.stopPropagation();
    this.setPointer(event);
    if (!this.drag) {
      this.hovered = this.pickHandle();
      this.updateHandles();
      this.game.renderer.domElement.style.cursor = this.hovered ? 'grab' : 'crosshair';
      return;
    }
    if (this.drag.pointerId !== event.pointerId) return;
    if (this.drag.type === 'joint') {
      this.raycaster.setFromCamera(this.pointer, this.game.camera);
      if (this.raycaster.ray.intersectPlane(this.dragPlane, _planeHit)) {
        poseCharacterLimb(this.game.player, this.drag.handle.userData.poseLimb, _planeHit);
        this.updateHandles();
      }
      return;
    }
    const dx = event.clientX - this.drag.x;
    const dy = event.clientY - this.drag.y;
    this.drag.x = event.clientX;
    this.drag.y = event.clientY;
    this.azimuth = THREE.MathUtils.clamp(this.azimuth - dx * 0.32, -180, 180);
    this.elevation = THREE.MathUtils.clamp(this.elevation + dy * 0.24, -22, 58);
    this.syncControls();
  }

  onPointerUp(event) {
    if (!this.active) return;
    event.preventDefault();
    event.stopPropagation();
    if (this.drag?.pointerId === event.pointerId) {
      this.drag = null;
      this.game.renderer.domElement.style.cursor = this.hovered ? 'grab' : 'crosshair';
    }
    if (this.game.renderer.domElement.hasPointerCapture?.(event.pointerId)) {
      this.game.renderer.domElement.releasePointerCapture(event.pointerId);
    }
  }

  onWheel(event) {
    if (!this.active) return;
    event.preventDefault();
    event.stopPropagation();
    this.distance = THREE.MathUtils.clamp(this.distance + event.deltaY * 0.0028, 2.2, 8.5);
    this.syncControls();
    this.snapCamera();
  }

  async capture() {
    if (!this.active) return;
    this.handleGroup.visible = false;
    this.ui.flash?.classList.add('active');
    try {
      const renderer = this.game.renderer;
      renderer.setRenderTarget(null);
      if (this.game.cinematicGradePass.enabled) this.game.composer.render();
      else renderer.render(this.game.scene, this.game.camera);
      const blob = await new Promise((resolve) => renderer.domElement.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('Unable to capture the current frame.');
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `vice-horizon-${this.game.environment.clockLabel().replace(':', '')}-${this.game.environment.weather}-${Date.now()}.png`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      this.game.toast('POSE STUDIO · 照片已保存');
    } catch (error) {
      console.error(error);
      this.game.toast('照片保存失败，请重试');
    } finally {
      setTimeout(() => {
        this.ui.flash?.classList.remove('active');
        if (this.active) this.handleGroup.visible = true;
      }, 170);
    }
  }
}
