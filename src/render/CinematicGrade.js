/**
 * Lightweight cinematic finishing used after bloom. Grade, ACES tone mapping
 * and the display transfer are fused into one fullscreen pass, replacing the
 * separate grade + OutputPass read/write pair.
 */
export const CinematicGradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    toneMappingExposure: { value: 1 },
    time: { value: 0 },
    intensity: { value: 1 },
    resolution: { value: [1, 1] },
    saturation: { value: 1.03 },
    contrast: { value: 1.07 },
    grain: { value: 0.015 },
    chromatic: { value: 0.00025 },
    vignette: { value: 0.22 },
    sunScreen: { value: [0.5, 0.5] },
    sunVisible: { value: 0 },
    flare: { value: 0.52 },
    wetness: { value: 0 },
    nightMix: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    #include <tonemapping_pars_fragment>
    uniform float time;
    uniform float intensity;
    uniform vec2 resolution;
    uniform float saturation;
    uniform float contrast;
    uniform float grain;
    uniform float chromatic;
    uniform float vignette;
    uniform vec2 sunScreen;
    uniform float sunVisible;
    uniform float flare;
    uniform float wetness;
    uniform float nightMix;
    varying vec2 vUv;

    float hash21(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }

    void main() {
      vec2 centered = vUv - 0.5;
      float edge = smoothstep(0.18, 0.72, length(centered * vec2(1.0, 0.82)));
      // One center tap covers the entire frame. Chromatic separation only
      // needs the two extra shifted taps along the lens edge, where the effect
      // is actually visible. The previous unconditional three-tap fetch was
      // the dominant cost of this pass at high-DPI resolutions.
      vec3 color = texture2D(tDiffuse, vUv).rgb;
      if (edge > 0.035 && chromatic > 0.0) {
        vec2 fringe = normalize(centered + vec2(0.0001)) * chromatic * edge;
        color.r = texture2D(tDiffuse, vUv + fringe).r;
        color.b = texture2D(tDiffuse, vUv - fringe).b;
      }

      float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
      vec3 coolShadow = color * vec3(0.91, 0.975, 1.055);
      vec3 warmHighlight = color * vec3(1.04, 1.01, 0.95);
      color = mix(coolShadow, warmHighlight, smoothstep(0.025, 0.76, luma));

      // Rain and night push the grade toward a cooler, denser coastal look while
      // retaining warm sodium and coastal highlights. Keep the change restrained so
      // pedestrians, police lights and traffic stay readable.
      color *= mix(vec3(1.0), vec3(0.94, 0.985, 1.045), clamp(wetness * 0.40 + nightMix * 0.12, 0.0, 0.46));

      // Gentle filmic separation without crushing blacks or clipping bright coast light.
      color = mix(vec3(luma), color, saturation * (1.0 + wetness * 0.015));
      color = (color - 0.5) * (contrast + wetness * 0.015) + 0.5;
      color = max(color, vec3(0.0));

      float vig = smoothstep(0.92, 0.26, length(centered * vec2(1.12, 0.92)));
      color *= mix(1.0 - vignette, 1.0, vig);

      // A restrained screen-space lens response: halo, warm bloom and a few
      // chromatic ghosts on the sun-to-center axis. No extra render target.
      vec2 sunDelta = vUv - sunScreen;
      float sunDistance = length(sunDelta);
      // Cheap radial falloff preserves the soft core and wide atmospheric
      // haze while avoiding two full-screen exponentials.
      float flareCore = pow(max(0.0, 1.0 - sunDistance * 7.5), 5.0);
      float flareHaze = pow(max(0.0, 1.0 - sunDistance * 1.05), 2.0);
      float halo = flareCore * 0.55 + flareHaze * 0.052;
      vec2 flareAxis = vec2(0.5) - sunScreen;
      // Two larger ghosts retain the anamorphic read at a fraction of the
      // instruction count of the previous four-iteration lens loop.
      vec2 ghostA = sunScreen + flareAxis * 0.74;
      vec2 ghostB = sunScreen + flareAxis * 1.05;
      float ghosts = smoothstep(0.019, 0.006, length(vUv - ghostA)) * 0.72
                   + smoothstep(0.028, 0.009, length(vUv - ghostB)) * 0.43;
      vec3 flareColor = mix(vec3(1.0, 0.38, 0.16), vec3(0.38, 0.78, 1.0), smoothstep(0.1, 0.7, sunDistance));
      color += flareColor * (halo * 0.32 + ghosts * 0.024) * sunVisible * flare;

      float grainNoise = hash21(vUv * resolution + fract(time * 9.17) * 431.7) - 0.5;
      color += grainNoise * grain * (0.4 + (1.0 - smoothstep(0.0, 0.55, luma)) * 0.6);
      if (intensity < 0.999) {
        color = mix(color, texture2D(tDiffuse, vUv).rgb, 1.0 - clamp(intensity, 0.0, 1.0));
      }
      color = ACESFilmicToneMapping(color);
      #ifdef SRGB_TRANSFER
        gl_FragColor = sRGBTransferOETF(vec4(color, 1.0));
      #else
        gl_FragColor = vec4(color, 1.0);
      #endif
    }
  `,
};
