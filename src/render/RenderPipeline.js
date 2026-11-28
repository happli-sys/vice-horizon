import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { CinematicGradeShader } from './CinematicGrade.js';

function makeComposerTarget(renderer, isMobile) {
  // EffectComposer renders the scene into its own HDR target. The canvas
  // antialias flag does not apply to that target, so request real MSAA here.
  const samples = renderer.capabilities.isWebGL2 ? (isMobile ? 2 : 4) : 0;
  const target = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    stencilBuffer: false,
    samples,
  });
  target.texture.name = 'ViceHorizon.HDR.Scene';
  return target;
}

export class RenderPipeline {
  constructor({ renderer, scene, camera, isMobile = false, postDisabled = false, qualityManager }) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.isMobile = isMobile;
    this.postDisabled = postDisabled;
    this.qualityManager = qualityManager;
    this.enabled = false;

    this.composer = new EffectComposer(renderer, makeComposerTarget(renderer, isMobile));
    this.renderPass = new RenderPass(scene, camera);
    const bloom = qualityManager.bloomSettings;
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth, window.innerHeight),
      bloom.strength,
      bloom.radius,
      bloom.threshold,
    );
    this.cinematicGradePass = new ShaderPass(CinematicGradeShader);
    this.cinematicGradePass.uniforms.resolution.value = new THREE.Vector2(window.innerWidth, window.innerHeight);
    this.cinematicGradePass.uniforms.sunScreen.value = new THREE.Vector2(0.5, 0.5);
    const grade = qualityManager.preset.grade;
    this.cinematicGradePass.uniforms.saturation.value = grade.saturation;
    this.cinematicGradePass.uniforms.contrast.value = grade.contrast;
    this.cinematicGradePass.uniforms.grain.value = grade.grain;
    this.cinematicGradePass.uniforms.chromatic.value = grade.chromatic;
    this.cinematicGradePass.uniforms.vignette.value = grade.vignette;
    // The final pass performs ACES and sRGB itself, so no second fullscreen
    // OutputPass is needed. toneMapped=false prevents Three from applying a
    // second automatic tone-mapping stage.
    this.cinematicGradePass.material.toneMapped = false;
    this.cinematicGradePass.material.defines = { SRGB_TRANSFER: '' };
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.cinematicGradePass);
    this.enabled = true;
  }

  get canRenderPost() {
    return this.enabled && !this.postDisabled && this.cinematicGradePass?.enabled;
  }

  applyQuality() {
    const preset = this.qualityManager.preset;
    const bloom = this.qualityManager.bloomSettings;
    this.bloomPass.strength = bloom.strength;
    this.bloomPass.radius = bloom.radius;
    this.bloomPass.threshold = bloom.threshold;
    this.bloomPass.enabled = !this.postDisabled && preset.bloom;
    this.cinematicGradePass.enabled = !this.postDisabled;
    this.cinematicGradePass.uniforms.saturation.value = preset.grade.saturation;
    this.cinematicGradePass.uniforms.contrast.value = preset.grade.contrast;
    this.cinematicGradePass.uniforms.grain.value = preset.grade.grain;
    this.cinematicGradePass.uniforms.chromatic.value = preset.grade.chromatic;
    this.cinematicGradePass.uniforms.vignette.value = preset.grade.vignette;
  }

  resize(width, height, pixelRatio) {
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height);
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(width, height);
    this.applyQuality();
    const resolution = this.cinematicGradePass.uniforms.resolution;
    if (resolution?.value) resolution.value.set(width * pixelRatio, height * pixelRatio);
  }

  updateAtmosphere({ elapsed = 0, exposure = 1.05, sunScreen = null, sunVisible = 0, damageFlash = 0, rainBlend = 0, nightMix = 0 } = {}) {
    const grade = this.cinematicGradePass;
    if (!grade) return;
    grade.uniforms.time.value = elapsed;
    grade.uniforms.intensity.value = 1 - Math.min(0.45, damageFlash * 0.3);
    grade.uniforms.toneMappingExposure.value = exposure;
    grade.uniforms.wetness.value = rainBlend;
    grade.uniforms.nightMix.value = nightMix;
    if (sunScreen) grade.uniforms.sunScreen.value.copy(sunScreen);
    grade.uniforms.sunVisible.value = sunVisible;
    if (this.bloomPass?.enabled) {
      const base = this.qualityManager.bloomSettings.strength;
      this.bloomPass.strength = base * (1 + rainBlend * 0.18 + nightMix * 0.12);
    }
  }

  render(options = {}) {
    this.updateAtmosphere(options);
    if (this.canRenderPost) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }
}
