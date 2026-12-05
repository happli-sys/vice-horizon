export const QUALITY_STORAGE_KEY = 'vice-horizon-quality-v1';
export const QUALITY_ORDER = ['cinematic', 'balanced', 'performance'];

export const QUALITY_PRESETS = {
  cinematic: {
    label: '电影级',
    mobileDpr: 2.25,
    desktopDpr: 1.8,
    bloom: true,
    mobileBloom: { strength: 0.22, radius: 0.52, threshold: 0.97 },
    desktopBloom: { strength: 0.27, radius: 0.58, threshold: 0.95 },
    mobileMinScale: 0.7,
    desktopMinScale: 0.85,
    shadows: 'high',
    reflectionQuality: 1,
    grade: { saturation: 1.03, contrast: 1.07, grain: 0.015, chromatic: 0.00025, vignette: 0.22 },
  },
  balanced: {
    label: '均衡',
    mobileDpr: 1.65,
    desktopDpr: 1.5,
    bloom: true,
    mobileBloom: { strength: 0.18, radius: 0.48, threshold: 0.98 },
    desktopBloom: { strength: 0.22, radius: 0.52, threshold: 0.97 },
    mobileMinScale: 0.72,
    desktopMinScale: 0.82,
    shadows: 'medium',
    reflectionQuality: 0.75,
    grade: { saturation: 1.02, contrast: 1.055, grain: 0.012, chromatic: 0.00018, vignette: 0.20 },
  },
  performance: {
    label: '流畅优先',
    mobileDpr: 1.15,
    desktopDpr: 1.25,
    bloom: false,
    mobileBloom: { strength: 0, radius: 0, threshold: 1 },
    desktopBloom: { strength: 0, radius: 0, threshold: 1 },
    mobileMinScale: 0.75,
    desktopMinScale: 0.76,
    shadows: 'low',
    reflectionQuality: 0.45,
    grade: { saturation: 1.01, contrast: 1.04, grain: 0.009, chromatic: 0.0001, vignette: 0.18 },
  },
};

export class QualityManager {
  constructor({ isMobile = false, postDisabled = false, requestedQuality = null, storedQuality = null } = {}) {
    this.isMobile = isMobile;
    this.postDisabled = postDisabled;
    const requested = QUALITY_PRESETS[requestedQuality] ? requestedQuality : null;
    const stored = QUALITY_PRESETS[storedQuality] ? storedQuality : null;
    this.quality = postDisabled ? 'performance' : (requested ?? stored ?? 'cinematic');
    this.userSelected = Boolean(requested || stored);
    this.lastChangeReason = this.userSelected ? 'saved' : 'default';
  }

  get preset() {
    return QUALITY_PRESETS[this.quality] ?? QUALITY_PRESETS.cinematic;
  }

  get dprCap() {
    return this.isMobile ? this.preset.mobileDpr : this.preset.desktopDpr;
  }

  get minScale() {
    return this.isMobile ? this.preset.mobileMinScale : this.preset.desktopMinScale;
  }

  get bloomSettings() {
    return this.isMobile ? this.preset.mobileBloom : this.preset.desktopBloom;
  }

  get reflectionStrength() {
    return this.preset.reflectionQuality;
  }

  cycle() {
    const currentIndex = Math.max(0, QUALITY_ORDER.indexOf(this.quality));
    this.quality = QUALITY_ORDER[(currentIndex + 1) % QUALITY_ORDER.length];
    this.userSelected = true;
    this.lastChangeReason = 'user';
    return this.quality;
  }

  setQuality(quality, reason = 'external') {
    if (!QUALITY_PRESETS[quality]) return this.quality;
    this.quality = quality;
    this.lastChangeReason = reason;
    return this.quality;
  }

  describe() {
    const preset = this.preset;
    return {
      id: this.quality,
      label: preset.label,
      dprCap: this.dprCap,
      minScale: this.minScale,
      bloom: preset.bloom && !this.postDisabled,
      shadows: preset.shadows,
      reflectionQuality: preset.reflectionQuality,
      userSelected: this.userSelected,
    };
  }
}
