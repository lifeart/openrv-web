#version 300 es
      precision highp float;
      precision highp sampler3D;
      in vec2 v_texCoord;
      out vec4 fragColor;
      uniform sampler2D u_texture;

      // Color adjustments (per-channel vec3: scalar broadcast when uniform)
      uniform vec3 u_exposureRGB;    // -5 to +5 stops per channel
      uniform vec3 u_gammaRGB;       // 0.1 to 4.0 per channel
      uniform float u_saturation;    // 0 to 2
      uniform vec3 u_contrastRGB;    // 0 to 2 per channel
      uniform vec3 u_scaleRGB;       // per-channel multiplicative scale (default 1,1,1)
      uniform vec3 u_offsetRGB;      // per-channel additive offset (default 0,0,0)
      uniform float u_brightness;    // -1 to +1
      uniform float u_temperature;   // -100 to +100
      uniform float u_tint;          // -100 to +100

      // Hue rotation: luminance-preserving 3x3 matrix
      uniform mat3 u_hueRotationMatrix;
      uniform bool u_hueRotationEnabled;

      // Tone mapping
      uniform int u_toneMappingOperator;  // 0=off, 1=reinhard, 2=filmic, 3=aces, 4=agx, 5=pbrNeutral, 6=gt, 7=acesHill
      uniform float u_tmReinhardWhitePoint;  // Reinhard white point (default 4.0)
      uniform float u_tmFilmicExposureBias;  // Filmic exposure bias (default 2.0)
      uniform float u_tmFilmicWhitePoint;    // Filmic white point (default 11.2)

      // Color inversion
      uniform bool u_invert;

      // HDR output mode: 0=SDR (clamp), 1=HDR passthrough
      uniform int u_outputMode;

      // Input transfer function: 0=sRGB/linear, 1=HLG, 2=PQ
      uniform int u_inputTransfer;

      // HDR headroom: 1.0 for SDR, >1.0 for HDR (e.g. 3.0 = display peak is 3x SDR white)
      uniform float u_hdrHeadroom;

      // Output encoding for the surface the pixels land on (see RenderConfig OUTPUT_ENCODING_*):
      // 0=display transfer (SDR, user-selected u_displayTransfer), 1=linear (srgb-linear canvas),
      // 2=extended sRGB (float16 srgb/display-p3 canvas), 3=PQ (rec2100-pq), 4=HLG (rec2100-hlg)
      uniform int u_outputEncoding;

      // Scope analysis readback (histogram/waveform/vectorscope). When true the
      // shader outputs the graded scene-referred signal: tone mapping, gamut
      // mapping, output primaries, display LUT, display gamma/brightness,
      // channel isolation, diagnostic overlays and the background are skipped.
      uniform bool u_scopeAnalysis;

      // --- Phase 3: Effect uniforms ---

      // CDL (Color Decision List)
      uniform bool u_cdlEnabled;
      uniform vec3 u_cdlSlope;
      uniform vec3 u_cdlOffset;
      uniform vec3 u_cdlPower;
      uniform float u_cdlSaturation;
      uniform int u_cdlColorspace;  // 0=rec709/direct, 1=ACEScct

      // Curves (1D LUT texture)
      uniform sampler2D u_curvesLUT;    // 256x1 RGBA (R=red, G=green, B=blue, A=master)
      uniform bool u_curvesEnabled;

      // Color Wheels (Lift/Gamma/Gain)
      uniform bool u_colorWheelsEnabled;
      uniform vec4 u_wheelLift;   // r, g, b, luminance
      uniform vec4 u_wheelGamma;  // r, g, b, luminance
      uniform vec4 u_wheelGain;   // r, g, b, luminance

      // False Color (1D LUT texture)
      uniform sampler2D u_falseColorLUT; // 256x1 RGB texture
      uniform bool u_falseColorEnabled;

      // Contour iso-lines (luminance visualization)
      // NOTE: Visualization operates on display-referred SDR-range values.
      // Super-white (>1.0) and negative values are clamped. For HDR content,
      // enable tone mapping before activating visualization modes.
      uniform bool u_log2Enabled;     // log2 view
      uniform vec2 u_log2Range;       // stops shown as black and white, log2(value)
      uniform bool u_displayReferred; // the source is sRGB-encoded and was not linearized
      uniform bool u_contourEnabled;
      uniform float u_contourLevels;      // 2.0 to 50.0
      uniform bool u_contourDesaturate;   // desaturate non-contour pixels
      uniform vec3 u_contourLineColor;    // normalized RGB

      // Zebra Stripes
      uniform bool u_zebraEnabled;
      uniform float u_zebraHighThreshold;
      uniform float u_zebraLowThreshold;
      uniform float u_zebraTime;
      uniform bool u_zebraHighEnabled;
      uniform bool u_zebraLowEnabled;
      uniform bool u_invalidPixelsEnabled;  // mark NaN and infinity in the source
      uniform bool u_negativePixelsEnabled; // mark negative values in the source

      // Channel Isolation
      uniform int u_channelMode; // 0=rgb, 1=red, 2=green, 3=blue, 4=alpha, 5=luminance

      // File LUT (per-source, applied after EOTF, before/instead-of input primaries)
      uniform sampler3D u_fileLUT3D;
      uniform bool u_fileLUT3DEnabled;
      uniform float u_fileLUT3DIntensity;
      uniform float u_fileLUT3DSize;
      uniform vec3 u_fileLUT3DDomainMin;
      uniform vec3 u_fileLUT3DDomainMax;

      // Look LUT (per-source, creative grade -- renamed from u_lut3D)
      uniform sampler3D u_lookLUT3D;
      uniform bool u_lookLUT3DEnabled;
      uniform float u_lookLUT3DIntensity;
      uniform float u_lookLUT3DSize;
      uniform vec3 u_lookLUT3DDomainMin;
      uniform vec3 u_lookLUT3DDomainMax;

      // OCIO display transform for HDR / float sources (stage 7b'). Float 3D LUT
      // indexed through a log2 shaper; outputs display-linear BT.709 light
      // (1.0 = reference white). See src/color/OCIODisplayLUT.ts.
      uniform sampler3D u_ocioLUT3D;
      uniform bool u_ocioLUT3DEnabled;
      uniform float u_ocioLUT3DSize;
      uniform vec2 u_ocioShaper;          // x = linear toe epsilon, y = 1 / log2(1 + max / epsilon)

      // Display LUT (session-wide, applied after output primaries, before display transfer)
      uniform sampler3D u_displayLUT3D;
      uniform bool u_displayLUT3DEnabled;
      uniform float u_displayLUT3DIntensity;
      uniform float u_displayLUT3DSize;
      uniform vec3 u_displayLUT3DDomainMin;
      uniform vec3 u_displayLUT3DDomainMax;

      // Display transfer function
      uniform int u_displayTransfer;    // 0=linear, 1=sRGB, 2=rec709, 3=gamma2.2, 4=gamma2.4, 5=custom
      uniform float u_displayGamma;     // display gamma override (1.0 = no override)
      uniform float u_displayBrightness; // display brightness multiplier (1.0 = no change)
      uniform float u_displayCustomGamma; // custom gamma value (only used when u_displayTransfer == 5)

      // Background pattern
      uniform int u_backgroundPattern;    // 0=none, 1=solid, 2=checker, 3=crosshatch
      uniform vec3 u_bgColor1;            // primary color
      uniform vec3 u_bgColor2;            // secondary color (checker/crosshatch)
      uniform float u_bgCheckerSize;      // checker size in pixels
      uniform vec2 u_resolution;          // canvas resolution

      // --- Phase 1B: New GPU shader effect uniforms ---

      // Highlights/Shadows/Whites/Blacks
      uniform bool u_hsEnabled;
      uniform float u_highlights;     // -1.0 to +1.0
      uniform float u_shadows;        // -1.0 to +1.0
      uniform float u_whites;         // -1.0 to +1.0
      uniform float u_blacks;         // -1.0 to +1.0

      // Vibrance
      uniform bool u_vibranceEnabled;
      uniform float u_vibrance;                // -1.0 to +1.0
      uniform bool u_vibranceSkinProtection;

      // Clarity (local contrast enhancement)
      uniform bool u_clarityEnabled;
      uniform float u_clarity;     // -1.0 to +1.0
      uniform vec2 u_texelSize;    // 1.0 / textureResolution

      // Sharpen (unsharp mask) - reuses u_texelSize
      uniform bool u_sharpenEnabled;
      uniform float u_sharpenAmount;   // 0.0 to 1.0

      // HSL Qualifier (secondary color correction)
      uniform bool u_hslQualifierEnabled;
      uniform float u_hslHueCenter;        // 0-360
      uniform float u_hslHueWidth;         // degrees
      uniform float u_hslHueSoftness;      // 0-100
      uniform float u_hslSatCenter;        // 0-100
      uniform float u_hslSatWidth;         // percent
      uniform float u_hslSatSoftness;      // 0-100
      uniform float u_hslLumCenter;        // 0-100
      uniform float u_hslLumWidth;         // percent
      uniform float u_hslLumSoftness;      // 0-100
      uniform float u_hslCorrHueShift;     // -180 to +180
      uniform float u_hslCorrSatScale;     // multiplier
      uniform float u_hslCorrLumScale;     // multiplier
      uniform bool u_hslInvert;
      uniform bool u_hslMattePreview;

      // Drago tone mapping parameters
      uniform float u_tmDragoBias;       // default 0.85
      uniform float u_tmDragoLmax;       // scene max luminance
      uniform float u_tmDragoLwa;        // scene average luminance
      uniform float u_tmDragoBrightness; // post-Drago brightness multiplier (default log2(10): scene peak = white)

      // Gamut mapping
      uniform bool u_gamutMappingEnabled;
      uniform int u_gamutMappingMode;  // 0=clip, 1=compress
      uniform int u_sourceGamut;       // 0=sRGB, 1=Rec.2020, 2=Display-P3
      uniform int u_targetGamut;       // 0=sRGB, 1=Rec.2020, 2=Display-P3
      uniform bool u_gamutHighlightEnabled; // highlight out-of-gamut pixels

      // Automatic color primaries conversion (separate from creative gamut mapping)
      uniform bool u_inputPrimariesEnabled;   // source primaries → BT.709 working space
      uniform mat3 u_inputPrimariesMatrix;
      uniform mat3 u_inputPrimariesInverse;   // BT.709 working space → source primaries
      uniform bool u_outputPrimariesEnabled;  // BT.709 working space → display gamut
      uniform mat3 u_outputPrimariesMatrix;

      // Linearize (RVLinearize log-to-linear conversion)
      uniform int u_linearizeLogType;    // 0=none, 1=cineon, 2=viper, 3=logc3
      uniform float u_linearizeFileGamma; // 1.0 = no-op
      uniform int u_linearizeSRGB2linear; // 0=no, 1=yes
      uniform int u_linearizeRec709ToLinear; // 0=no, 1=yes

      // Deinterlace
      uniform int u_deinterlaceEnabled;    // 0=off, 1=on
      uniform int u_deinterlaceMethod;     // 0=bob, 1=weave, 2=blend
      uniform int u_deinterlaceFieldOrder; // 0=tff, 1=bff

      // Film Emulation
      uniform int u_filmEnabled;
      uniform float u_filmIntensity;        // 0.0-1.0
      uniform float u_filmSaturation;       // stock saturation multiplier
      uniform float u_filmGrainIntensity;   // pre-multiplied: grainIntensity * stock.grainAmount
      uniform float u_filmGrainSeed;        // per-frame seed
      uniform sampler2D u_filmLUT;          // 256x1 RGB LUT texture

      // Perspective Correction
      uniform int u_perspectiveEnabled;    // 0=off, 1=on
      uniform mat3 u_perspectiveInvH;     // Inverse homography (column-major)
      uniform int u_perspectiveQuality;   // 0=bilinear, 1=bicubic

      // Inline 1D LUT (from RVColor luminanceLUT)
      uniform int u_inlineLUTEnabled;     // 0=off, 1=on
      uniform int u_inlineLUTChannels;    // 1=luminance, 3=per-channel RGB
      uniform float u_inlineLUTSize;      // entries per channel (e.g., 256)
      uniform sampler2D u_inlineLUT;      // 1D LUT stored as texture

      // Out-of-range visualization: 0=off, 1=clamp-to-black, 2=highlight (red>1, blue<0)
      uniform int u_outOfRange;

      // Channel swizzle (RVChannelMap remapping)
      // Each element specifies which source channel for the output position:
      //   0=R, 1=G, 2=B, 3=A, 4=constant 0.0, 5=constant 1.0
      // Default: ivec4(0, 1, 2, 3) = identity (no remapping)
      uniform ivec4 u_channelSwizzle;

      // Premultiply/unpremultiply alpha: 0=off, 1=premultiply, 2=unpremultiply
      uniform int u_premult;

      // Spherical (equirectangular 360) projection
      uniform int u_sphericalEnabled;   // 0=off, 1=on
      uniform float u_sphericalFov;     // horizontal FOV in radians
      uniform float u_sphericalAspect;  // canvas width / height
      uniform float u_sphericalYaw;     // yaw in radians
      uniform float u_sphericalPitch;   // pitch in radians

      // Dither + Quantize visualization
      uniform int u_ditherMode;      // 0=off, 1=ordered Bayer 8x8, 2=blue noise (future)
      uniform int u_quantizeBits;    // 0=off, 2-16 = target bit depth for quantize/posterize

      // Luminance coefficients (Rec. 709)
      const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

      // Whether the source → BT.709 primaries conversion ran (step 0e).
      // A File LUT replaces it and is assumed to output the working space.
      bool sourcePrimariesApplied() {
        return u_inputPrimariesEnabled || u_fileLUT3DEnabled;
      }

      // Non-negative clamp in the source primaries.
      // The working space is linear BT.709. A wide-gamut source (P3, BT.2020)
      // has legitimately negative BT.709 components there, so max(c, 0) in
      // BT.709 would clip it to the 709 gamut long before the output-primaries
      // conversion (step 7c). Clamping in the source primaries removes only
      // values no source pixel can have (e.g. a negative brightness offset);
      // whatever is outside the output gamut is clipped after step 7c.
      // For BT.709 sources and File LUT inputs this is exactly max(c, 0).
      vec3 clampToSourceGamut(vec3 c) {
        if (u_inputPrimariesEnabled && !u_fileLUT3DEnabled) {
          return u_inputPrimariesMatrix * max(u_inputPrimariesInverse * c, vec3(0.0));
        }
        return max(c, vec3(0.0));
      }

      // Temperature/tint adjustment (simplified Kelvin shift)
      vec3 applyTemperature(vec3 color, float temp, float tint) {
        // Temperature shifts blue-orange
        // Tint shifts green-magenta
        float t = temp / 100.0;
        float g = tint / 100.0;

        color.r += t * 0.1;
        color.b -= t * 0.1;
        color.g += g * 0.1;
        color.r -= g * 0.05;
        color.b -= g * 0.05;

        // Clamp negative values: negative color is physically meaningless and
        // corrupts downstream stages (HSL conversion in vibrance, contrast
        // amplification, etc.). Values > 1.0 are preserved for HDR headroom.
        // Clamped in the source primaries so wide-gamut colours survive (H7).
        return clampToSourceGamut(color);
      }

      // ----- HDR headroom semantics (MED-52) -----
      // All tone mapping operators (except Drago, see below) use a UNIFORM
      // headroom convention: the input is scene-referred linear with peak
      // white at u_hdrHeadroom (i.e. SDR diffuse white = 1.0, display peak
      // = u_hdrHeadroom). Each operator follows the pattern
      //
      //   scaled = color / hdrHeadroom        // normalize so peak = 1.0
      //   mapped = <operator-specific curve>(scaled)
      //   result = mapped * hdrHeadroom        // re-scale so result peak = headroom
      //
      // Why: this guarantees that
      //   (a) at hdrHeadroom == 1.0 (SDR display) every operator reduces to
      //       its canonical [0,1]→[0,1] curve and outputs in the display
      //       range expected by downstream stages (display LUT, transfer,
      //       gamma, then SDR clamp). All operators are A/B comparable.
      //   (b) at hdrHeadroom > 1.0 (HDR display) every operator produces
      //       output up to hdrHeadroom, preserving display-side headroom in
      //       the same way for every operator. Output range is [0, headroom]
      //       and downstream stages (HDR pass-through, no clamp) preserve it.
      //
      // Drago is a physically-parameterized operator (Lwa, Lmax) and does
      // not fit this normalize/rescale pattern; it scales Lmax by headroom
      // and uses dragoBrightness as its own post-multiplier instead.

      // Reinhard tone mapping operator
      // Simple global operator that preserves detail in highlights.
      // Reference: Reinhard et al., "Photographic Tone Reproduction for Digital Images"
      // Uniform headroom convention (see comment block above): normalize by
      // hdrHeadroom, apply extended Reinhard with curve white-point wp, then
      // re-scale by hdrHeadroom. The curve identity (wp) is preserved.
      vec3 tonemapReinhard(vec3 color) {
        // Defensive: floor headroom away from zero so divisions never blow up
        // even if a caller manages to slip a non-finite/zero value past the
        // CPU-side sanitization in Renderer.setHDRHeadroom.
        float headroom = max(u_hdrHeadroom, 1e-6);
        float wp = u_tmReinhardWhitePoint;
        float wp2 = wp * wp;
        vec3 scaled = color / headroom;
        vec3 mapped = scaled * (1.0 + scaled / wp2) / (1.0 + scaled);
        return mapped * headroom;
      }

      // Filmic tone mapping (Uncharted 2 style)
      // S-curve response similar to film stock.
      // Reference: John Hable, "Uncharted 2: HDR Lighting"
      vec3 filmic(vec3 x) {
        float A = 0.15;  // Shoulder strength
        float B = 0.50;  // Linear strength
        float C = 0.10;  // Linear angle
        float D = 0.20;  // Toe strength
        float E = 0.02;  // Toe numerator
        float F = 0.30;  // Toe denominator
        return ((x * (A * x + C * B) + D * E) / (x * (A * x + B) + D * F)) - E / F;
      }

      // Uniform headroom convention (see comment block above): normalize by
      // hdrHeadroom, apply Hable filmic curve with normalized white-point,
      // re-scale by hdrHeadroom. Curve identity (whitePoint, exposureBias)
      // is preserved.
      vec3 tonemapFilmic(vec3 color) {
        float headroom = max(u_hdrHeadroom, 1e-6);
        vec3 scaled = color / headroom;
        vec3 curr = filmic(u_tmFilmicExposureBias * scaled);
        vec3 whiteScale = vec3(1.0) / filmic(vec3(u_tmFilmicWhitePoint));
        // Clamp to non-negative (filmic curve can produce slightly negative values)
        return max(curr * whiteScale, vec3(0.0)) * headroom;
      }

      // ACES (Academy Color Encoding System) tone mapping
      // Industry standard for cinema.
      // Reference: Academy ACES Output Transform (Narkowicz fit)
      // Uniform headroom convention (see comment block above): normalize by
      // hdrHeadroom, apply Narkowicz fit which maps [0,1]→[0,1], re-scale by
      // hdrHeadroom. The curve clamp to [0,1] is part of the operator
      // identity (saturation behavior) and preserved.
      vec3 tonemapACES(vec3 color) {
        // ACES fitted curve by Krzysztof Narkowicz
        float a = 2.51;
        float b = 0.03;
        float c = 2.43;
        float d = 0.59;
        float e = 0.14;
        float headroom = max(u_hdrHeadroom, 1e-6);
        vec3 scaled = color / headroom;
        vec3 mapped = clamp((scaled * (a * scaled + b)) / (scaled * (c * scaled + d) + e), 0.0, 1.0);
        return mapped * headroom;
      }

      // AgX tone mapping (Troy Sobotka / Blender 4.x)
      // Best hue preservation in saturated highlights.
      // Uniform headroom convention (see comment block above): the AgX curve
      // expects log2 input in [AgxMinEv, AgxMaxEv]; normalize by hdrHeadroom
      // before the log2 step so the curve operates on the same dynamic range
      // regardless of headroom. Re-scale by hdrHeadroom on output.
      vec3 agxDefaultContrastApprox(vec3 x) {
        vec3 x2 = x * x;
        vec3 x4 = x2 * x2;
        return + 15.5     * x4 * x2
               - 40.14    * x4 * x
               + 31.96    * x4
               - 6.868    * x2 * x
               + 0.4298   * x2
               + 0.1191   * x
               - 0.00232;
      }

      vec3 tonemapAgX(vec3 color) {
        // AgX inset/outset matrices.
        // Working space: BT.709/sRGB linear (in the OpenRV pipeline AgX runs
        // AFTER input primaries normalization, i.e. on BT.709 working space).
        // These are NOT classical primary-conversion matrices: they are an
        // "inset" (gamut compression toward white) and its near-inverse
        // "outset" used to gently contract saturated values into the curve's
        // sigmoid domain and restore them on output. The pair is sometimes
        // called the AgX "inner/outer gamut" transforms. Source: Troy
        // Sobotka's AgX (Blender 4.x / Filmic-2 pipeline). Reference values
        // from MJP/Three.js port of the canonical AgX 0.13.5 LUT-free fit.
        // Column-major for GLSL: each `vec3(...)` is one column.
        // Mirrored in:
        //   - src/render/webgpu/shaders/common.wgsl (column-major)
        //   - src/utils/effects/effectProcessing.shared.ts (row-major reinterpretation)
        const mat3 AgXInsetMatrix = mat3(
          vec3(0.842479062253094, 0.0423282422610123, 0.0423756549057051),
          vec3(0.0784335999999992, 0.878468636469772, 0.0784336),
          vec3(0.0792237451477643, 0.0791661274605434, 0.879142973793104)
        );
        const mat3 AgXOutsetMatrix = mat3(
          vec3(1.19687900512017, -0.0528968517574562, -0.0529716355144438),
          vec3(-0.0980208811401368, 1.15190312990417, -0.0980434501171241),
          vec3(-0.0990297440797205, -0.0989611768448433, 1.15107367264116)
        );
        const float AgxMinEv = -12.47393;
        const float AgxMaxEv = 4.026069;

        float headroom = max(u_hdrHeadroom, 1e-6);
        vec3 scaled = color / headroom;
        scaled = AgXInsetMatrix * scaled;
        scaled = max(scaled, vec3(1e-10));
        scaled = log2(scaled);
        scaled = (scaled - AgxMinEv) / (AgxMaxEv - AgxMinEv);
        scaled = clamp(scaled, 0.0, 1.0);
        scaled = agxDefaultContrastApprox(scaled);
        scaled = AgXOutsetMatrix * scaled;
        // The sigmoid's output is display-encoded (gamma 2.2). Linearize it:
        // the display transfer is applied later (step 8a).
        scaled = pow(clamp(scaled, 0.0, 1.0), vec3(2.2));
        return scaled * headroom;
      }

      // PBR Neutral tone mapping (Khronos)
      // Minimal hue/saturation shift, ideal for color-critical work.
      // Uniform headroom convention (see comment block above).
      vec3 tonemapPBRNeutral(vec3 color) {
        const float startCompression = 0.8 - 0.04;
        const float desaturation = 0.15;

        float headroom = max(u_hdrHeadroom, 1e-6);
        vec3 scaled = color / headroom;

        float x = min(scaled.r, min(scaled.g, scaled.b));
        float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
        scaled -= offset;

        float peak = max(scaled.r, max(scaled.g, scaled.b));
        if (peak < startCompression) return scaled * headroom;

        float d = 1.0 - startCompression;
        float newPeak = 1.0 - d * d / (peak + d - startCompression);
        scaled *= newPeak / peak;

        float g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
        return mix(scaled, vec3(newPeak), g) * headroom;
      }

      // GT tone mapping per-channel (Hajime Uchimura / Gran Turismo Sport)
      // Smooth highlight rolloff with toe and shoulder regions.
      // The channel function expects input in [0, P=1.0]; tonemapGT applies
      // the uniform headroom convention (see comment block above) by
      // normalizing/rescaling around the channel function.
      float gt_tonemap_channel(float x) {
        const float P = 1.0;
        const float a = 1.0;
        const float m = 0.22;
        const float l = 0.4;
        const float c = 1.33;
        const float b = 0.0;

        float l0 = ((P - m) * l) / a;
        float S0 = m + l0;
        float S1 = m + a * l0;
        float C2 = (a * P) / (P - S1);
        float CP = -C2 / P;

        float w0 = 1.0 - smoothstep(0.0, m, x);
        float w2 = step(m + l0, x);
        float w1 = 1.0 - w0 - w2;

        float T = m * pow(x / m, c) + b;
        float L = m + a * (x - m);
        float S = P - (P - S1) * exp(CP * (x - S0));

        return T * w0 + L * w1 + S * w2;
      }

      vec3 tonemapGT(vec3 color) {
        float headroom = max(u_hdrHeadroom, 1e-6);
        vec3 scaled = color / headroom;
        vec3 mapped = vec3(
          gt_tonemap_channel(scaled.r),
          gt_tonemap_channel(scaled.g),
          gt_tonemap_channel(scaled.b)
        );
        return mapped * headroom;
      }

      // ACES Hill tone mapping (Stephen Hill)
      // More accurate RRT+ODT fit than Narkowicz.
      // Uniform headroom convention (see comment block above): normalize by
      // hdrHeadroom before the AP1 input matrix so the rational fit operates
      // on the same dynamic range regardless of headroom; re-scale on output.
      vec3 RRTAndODTFit(vec3 v) {
        vec3 a = v * (v + 0.0245786) - 0.000090537;
        vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
        return a / b;
      }

      vec3 tonemapACESHill(vec3 color) {
        // ACES Hill input/output matrices.
        // ACESInputMat: BT.709 linear → ACES AP1 (ACEScg) — NOT a pure primary
        //   conversion; it is the Stephen Hill "ODT-tuned" composite matrix
        //   that combines BT.709→AP0→AP1 with a slight desaturation pre-bake
        //   so the rational RRT+ODT fit on the next line matches the
        //   reference ACES 1.0 Output Transform output for BT.709 displays.
        // ACESOutputMat: AP1 → BT.709 linear, the inverse companion (also
        //   Stephen Hill's tuned form, not a strict mathematical inverse).
        // Working space at the call site is BT.709 linear (post input-primaries
        // normalization, MED-52 headroom convention applied).
        // Reference: Stephen Hill, "ACES Filmic Tone Mapping Curve",
        //   https://github.com/TheRealMJP/BakingLab/blob/master/BakingLab/ACES.hlsl
        //   (originally derived from ACES 1.0 reference RRT+ODT in CTL).
        // Column-major for GLSL: each `vec3(...)` is one column.
        // Mirrored in:
        //   - src/render/webgpu/shaders/common.wgsl (column-major)
        //   - src/utils/effects/effectProcessing.shared.ts (row-major reinterpretation)
        const mat3 ACESInputMat = mat3(
          vec3(0.59719, 0.07600, 0.02840),
          vec3(0.35458, 0.90834, 0.13383),
          vec3(0.04823, 0.01566, 0.83777)
        );
        const mat3 ACESOutputMat = mat3(
          vec3( 1.60475, -0.10208, -0.00327),
          vec3(-0.53108,  1.10813, -0.07276),
          vec3(-0.07367, -0.00605,  1.07602)
        );

        float headroom = max(u_hdrHeadroom, 1e-6);
        vec3 scaled = color / headroom;
        scaled = ACESInputMat * scaled;
        scaled = RRTAndODTFit(scaled);
        scaled = ACESOutputMat * scaled;
        scaled = clamp(scaled, 0.0, 1.0);
        return scaled * headroom;
      }

      // Drago adaptive logarithmic tone mapping (per-channel)
      // Reference: Drago et al., "Adaptive Logarithmic Mapping For Displaying High Contrast Scenes"
      // Drago is physically-parameterized: Lwa=scene avg luminance,
      // Lmax=scene peak. Headroom is folded into Lmax (display peak) and the
      // post-multiplier u_tmDragoBrightness scales output. Drago therefore
      // does NOT use the normalize/rescale convention shared by the other
      // operators, by design — its own parameters express the headroom.
      float tonemapDragoChannel(float L) {
        float Lwa = max(u_tmDragoLwa, 1e-6);
        float Lmax = max(u_tmDragoLmax, 1e-6) * u_hdrHeadroom;
        float Ln = L / Lwa;
        float biasP = log(u_tmDragoBias) / log(0.5);
        float denom = log2(1.0 + Lmax / Lwa);
        float num = log(1.0 + Ln) / log(2.0 + 8.0 * pow(Ln / (Lmax / Lwa), biasP));
        return num / max(denom, 1e-6);
      }

      vec3 tonemapDrago(vec3 color) {
        vec3 mapped = vec3(
          tonemapDragoChannel(color.r),
          tonemapDragoChannel(color.g),
          tonemapDragoChannel(color.b)
        );
        return mapped * max(u_tmDragoBrightness, 0.0);
      }

      // --- Gamut mapping matrices and functions ---
      //
      // These matrices convert linear-light scene-referred RGB between RGB
      // working spaces sharing the D65 white point. They are pure 3x3 primary
      // conversions (no chromatic adaptation needed, since all three spaces
      // are D65); each row of the math matrix gives the destination primary
      // contribution from each source primary.
      //
      // Storage convention: GLSL `mat3(...)` is COLUMN-MAJOR. The literal
      // groups of 3 below are columns of the storage matrix, which means the
      // numbers as you read them across each VISUAL row form one COLUMN of
      // the math matrix. Thus `M * v` produces:
      //   r' = m[0][0]*r + m[1][0]*g + m[2][0]*b
      // where m[col][row] is the GLSL column-major access. Verified by the
      // tests in src/render/__tests__/shaderMathColorPipeline.test.ts
      // (XE-MATRIX-002..006) that pin matrix values against documented intent.
      //
      // These matrices are mirrored byte-for-byte in:
      //   - src/render/webgpu/shaders/scene_analysis.wgsl (column-major)
      //   - src/utils/effects/effectProcessing.shared.ts (row-major, see notes there)
      //   - src/render/ShaderConstants.ts (COLOR_PRIMARIES_MATRICES, column-major)

      // Rec.2020 (ITU-R BT.2020) → sRGB / BT.709 (D65 → D65)
      // Source primaries: BT.2020 (R: 0.708,0.292; G: 0.170,0.797; B: 0.131,0.046)
      // Dest primaries:   BT.709 (R: 0.640,0.330; G: 0.300,0.600; B: 0.150,0.060)
      // Both spaces share D65 (0.3127, 0.3290), so derivation is RGB→XYZ→RGB
      // without chromatic adaptation. Reference: ITU-R BT.2020-2 Table 4 and
      // ITU-R BT.709-6 Item 1.4. Column-major for GLSL: each group of 3 is one column.
      const mat3 REC2020_TO_SRGB = mat3(
         1.6605, -0.1246, -0.0182,
        -0.5876,  1.1329, -0.1006,
        -0.0728, -0.0083,  1.1187
      );
      // Display-P3 (D65) → sRGB / BT.709 (D65)
      // Source primaries: Display-P3. Dest primaries: BT.709. Both D65.
      // Reference: SMPTE EG 432-1 (Display-P3) and ITU-R BT.709-6.
      // Column-major for GLSL: each group of 3 is one column.
      const mat3 P3_TO_SRGB = mat3(
         1.2249, -0.0420, -0.0197,
        -0.2247,  1.0419, -0.0786,
        -0.0002,  0.0001,  1.0983
      );
      // sRGB / BT.709 (D65) → Display-P3 (D65) and → Rec.2020 (D65).
      // Mirrors COLOR_PRIMARIES_MATRICES.SRGB_TO_P3 / SRGB_TO_REC2020 in
      // ShaderConstants.ts. Column-major for GLSL: each group of 3 is one column.
      const mat3 SRGB_TO_P3 = mat3(
         0.8225,  0.0332,  0.0171,
         0.1774,  0.9669,  0.0724,
         0.0001, -0.0001,  0.9105
      );
      const mat3 SRGB_TO_REC2020 = mat3(
         0.6274,  0.0691,  0.0164,
         0.3293,  0.9195,  0.0880,
         0.0433,  0.0114,  0.8956
      );


      vec3 gamutSoftClip(vec3 color) {
        vec3 result;
        for (int i = 0; i < 3; i++) {
          float x = color[i];
          if (x <= 0.0) {
            result[i] = 0.0;
          } else if (x <= 0.8) {
            result[i] = x;
          } else {
            result[i] = 0.8 + 0.2 * tanh((x - 0.8) / 0.2);
          }
        }
        return result;
      }

      // Gamut mapping takes and returns BT.709 working-space values; the
      // output-primaries step (7c) converts the result to the surface.
      vec3 applyGamutMapping(vec3 color) {
        // Bring the pixel into BT.709. Step 0e already did this for tagged
        // sources; only untagged pixels still carry the declared source gamut.
        if (!sourcePrimariesApplied()) {
          if (u_sourceGamut == 1) { // Rec.2020
            color = REC2020_TO_SRGB * color;
          } else if (u_sourceGamut == 2) { // Display-P3
            color = P3_TO_SRGB * color;
          }
        }
        // Express it in the target gamut, where out-of-gamut means < 0.
        if (u_targetGamut == 2) {
          color = SRGB_TO_P3 * color;
        } else if (u_targetGamut == 1) {
          color = SRGB_TO_REC2020 * color;
        }
        // Range ceiling: SDR white, or the display headroom on HDR outputs so
        // gamut mapping does not clip highlights above 1.0.
        float peak = max(u_hdrHeadroom, 1.0);
        // Detect out-of-gamut pixels BEFORE clipping/compressing
        bool highlighted = false;
        if (u_gamutHighlightEnabled) {
          bool outOfGamut = color.r < 0.0 || color.r > peak
                         || color.g < 0.0 || color.g > peak
                         || color.b < 0.0 || color.b > peak;
          if (outOfGamut) {
            // Blend with magenta at ~50% opacity
            color = clamp(color, 0.0, peak);
            color = mix(color, vec3(peak, 0.0, peak), 0.5);
            highlighted = true;
          }
        }
        // Apply clipping or soft compression
        if (!highlighted) {
          if (u_gamutMappingMode == 1) {
            color = gamutSoftClip(color / peak) * peak;
          } else {
            color = clamp(color, 0.0, peak);
          }
        }
        // Back to the BT.709 working space.
        if (u_targetGamut == 2) {
          color = P3_TO_SRGB * color;
        } else if (u_targetGamut == 1) {
          color = REC2020_TO_SRGB * color;
        }
        return color;
      }

      // Apply selected tone mapping operator
      vec3 applyToneMapping(vec3 color, int op) {
        if (op == 1) {
          return tonemapReinhard(color);
        } else if (op == 2) {
          return tonemapFilmic(color);
        } else if (op == 3) {
          return tonemapACES(color);
        } else if (op == 4) {
          return tonemapAgX(color);
        } else if (op == 5) {
          return tonemapPBRNeutral(color);
        } else if (op == 6) {
          return tonemapGT(color);
        } else if (op == 7) {
          return tonemapACESHill(color);
        } else if (op == 8) {
          return tonemapDrago(color);
        }
        return color;  // op == 0 (off)
      }

      // --- Input EOTF functions (signal to linear) ---

      // HLG OETF^-1 (Rec. 2100 HLG, signal -> relative scene light)
      // Reference: ITU-R BT.2100-2, Table 5
      float hlgOETFInverse(float e) {
        const float a = 0.17883277;
        const float b = 0.28466892; // 1.0 - 4.0 * a
        const float c = 0.55991073; // 0.5 - a * ln(4.0 * a)
        if (e <= 0.5) {
          return (e * e) / 3.0;
        } else {
          return (exp((e - c) / a) + b) / 12.0;
        }
      }

      // HDR reference levels shared by the HLG/PQ input decode and the output
      // encode stages. Linear working values use 1.0 = HDR reference white
      // (203 cd/m², ITU-R BT.2408), so HLG and PQ sources land on the same scale.
      const float HDR_REFERENCE_WHITE_NITS = 203.0;
      // BT.2100 HLG nominal display peak used for the OOTF (gamma 1.2 at 1000 cd/m²).
      const float HLG_NOMINAL_PEAK_NITS = 1000.0;
      // BT.2100 luminance coefficients (HLG signals are defined on BT.2020 primaries).
      const vec3 LUMA_BT2020 = vec3(0.2627, 0.6780, 0.0593);
      // Near-black OOTF linear ramp: below OOTF_THRESH, ys^0.2 is replaced by
      // ys * OOTF_SLOPE so shadow noise is not amplified. C0-continuous at the
      // threshold (OOTF_THRESH^(-0.8) = 10^1.6).
      const float HLG_OOTF_THRESH = 0.01;
      const float HLG_OOTF_SLOPE  = 39.810717;

      vec3 hlgToLinear(vec3 signal) {
        // Apply inverse OETF per channel, then the OOTF (gamma 1.2 for a
        // 1000 cd/m² display), then scale so HLG reference white (signal 0.75,
        // ~203 cd/m² on a 1000 cd/m² display) maps to 1.0 like PQ does.
        vec3 scene = vec3(
          hlgOETFInverse(signal.r),
          hlgOETFInverse(signal.g),
          hlgOETFInverse(signal.b)
        );
        // HLG OOTF: Fd = Lw * Ys^(gamma-1) * scene, where gamma = 1.2
        float ys = dot(scene, LUMA_BT2020);
        float ootfGain = (ys < HLG_OOTF_THRESH)
          ? ys * HLG_OOTF_SLOPE   // linear ramp: ys * T^(0.2-1)
          : pow(ys, 0.2);         // normal power curve
        return scene * ootfGain * (HLG_NOMINAL_PEAK_NITS / HDR_REFERENCE_WHITE_NITS);
      }

      // PQ EOTF (SMPTE ST 2084, signal -> linear cd/m² normalized to 1.0 = 10000 cd/m²)
      // Reference: SMPTE ST 2084:2014
      float pqEOTF(float n) {
        const float m1 = 0.1593017578125;  // 2610/16384
        const float m2 = 78.84375;          // 2523/32 * 128
        const float c1 = 0.8359375;         // 3424/4096
        const float c2 = 18.8515625;        // 2413/128
        const float c3 = 18.6875;           // 2392/128

        float nm1 = pow(max(n, 0.0), 1.0 / m2);
        float num = max(nm1 - c1, 0.0);
        float den = c2 - c3 * nm1;
        return pow(num / max(den, 1e-6), 1.0 / m1);
      }

      vec3 pqToLinear(vec3 signal) {
        // PQ encodes absolute luminance; 1.0 = 10000 cd/m²
        // Normalize so HDR reference white (203 cd/m²) → 1.0
        const float pqNormFactor = 10000.0 / HDR_REFERENCE_WHITE_NITS;
        return vec3(
          pqEOTF(signal.r),
          pqEOTF(signal.g),
          pqEOTF(signal.b)
        ) * pqNormFactor;
      }

      // --- Output encoding functions (display linear -> output signal) ---
      // Inputs use the working scale (1.0 = HDR reference white, 203 cd/m²)
      // and must already be on BT.2020 primaries for PQ/HLG outputs.

      // PQ inverse EOTF (SMPTE ST 2084, absolute linear normalized to 10000 cd/m² -> signal)
      float pqInverseEOTF(float l) {
        const float m1 = 0.1593017578125;
        const float m2 = 78.84375;
        const float c1 = 0.8359375;
        const float c2 = 18.8515625;
        const float c3 = 18.6875;
        float lm1 = pow(clamp(l, 0.0, 1.0), m1);
        return pow((c1 + c2 * lm1) / (1.0 + c3 * lm1), m2);
      }

      vec3 linearToPQ(vec3 color) {
        vec3 l = max(color, 0.0) * (HDR_REFERENCE_WHITE_NITS / 10000.0);
        return vec3(pqInverseEOTF(l.r), pqInverseEOTF(l.g), pqInverseEOTF(l.b));
      }

      // HLG OETF (Rec. 2100 HLG, relative scene light -> signal)
      float hlgOETF(float e) {
        const float a = 0.17883277;
        const float b = 0.28466892;
        const float c = 0.55991073;
        if (e <= 1.0 / 12.0) {
          return sqrt(3.0 * max(e, 0.0));
        }
        return a * log(12.0 * e - b) + c;
      }

      // Exact inverse of hlgToLinear(): display linear -> HLG signal.
      // Undo the 203 cd/m² scaling, invert the OOTF (gamma 1.2 at 1000 cd/m²,
      // with the same near-black ramp), then apply the HLG OETF.
      vec3 linearToHLG(vec3 color) {
        vec3 fd = max(color, 0.0) * (HDR_REFERENCE_WHITE_NITS / HLG_NOMINAL_PEAK_NITS);
        float yd = dot(fd, LUMA_BT2020);
        // Display luminance at the ramp threshold: T * (T * SLOPE) = T^1.2
        const float YD_THRESH = HLG_OOTF_THRESH * HLG_OOTF_THRESH * HLG_OOTF_SLOPE;
        vec3 scene;
        if (yd <= 0.0) {
          scene = vec3(0.0);
        } else if (yd < YD_THRESH) {
          // Ramp branch: yd = ys^2 * SLOPE  ->  gain = ys * SLOPE = sqrt(yd * SLOPE)
          scene = fd / sqrt(yd * HLG_OOTF_SLOPE);
        } else {
          // Power branch: yd = ys^1.2  ->  gain = ys^0.2 = yd^(1/6)
          scene = fd / pow(yd, 1.0 / 6.0);
        }
        scene = clamp(scene, 0.0, 1.0);
        return vec3(hlgOETF(scene.r), hlgOETF(scene.g), hlgOETF(scene.b));
      }

      // Extended-range sRGB encode (sign-preserving, no clamp above 1.0) for
      // float16 'srgb' / 'display-p3' canvases in extended tone-mapping mode.
      float extendedSRGBEncode(float c) {
        float a = abs(c);
        float e = (a <= 0.0031308) ? a * 12.92 : 1.055 * pow(a, 1.0 / 2.4) - 0.055;
        return sign(c) * e;
      }

      vec3 linearToExtendedSRGB(vec3 color) {
        return vec3(extendedSRGBEncode(color.r), extendedSRGBEncode(color.g), extendedSRGBEncode(color.b));
      }

      // Extended-range sRGB EOTF (sign-preserving, no clamp above 1.0)
      vec3 extendedSRGBToLinear(vec3 c) {
        vec3 a = abs(c);
        vec3 lo = a / 12.92;
        vec3 hi = pow((a + 0.055) / 1.055, vec3(2.4));
        return sign(c) * mix(lo, hi, step(vec3(0.04045), a));
      }

      // SMPTE 240M EOTF (inverse OETF, signal -> linear)
      // Reference: SMPTE ST 240:1999
      float smpte240mEOTF(float v) {
        const float threshold = 4.0 * 0.0228; // = 0.0912
        if (v < threshold) {
          return v / 4.0;
        } else {
          return pow((v + 0.1115) / 1.1115, 1.0 / 0.45);
        }
      }

      vec3 smpte240mToLinear(vec3 signal) {
        return vec3(
          smpte240mEOTF(signal.r),
          smpte240mEOTF(signal.g),
          smpte240mEOTF(signal.b)
        );
      }

      // Generic 3D LUT application with domain mapping, trilinear interpolation, and intensity blend
      vec3 applyLUT3DGeneric(sampler3D lut, vec3 color, float lutSize, float intensity,
                             vec3 domainMin, vec3 domainMax) {
        vec3 normalized = (color - domainMin) / (domainMax - domainMin);
        normalized = clamp(normalized, 0.0, 1.0);
        float offset = 0.5 / lutSize;
        float scale = (lutSize - 1.0) / lutSize;
        vec3 lutCoord = normalized * scale + offset;
        vec3 lutColor = texture(lut, lutCoord).rgb;
        return mix(color, lutColor, intensity);
      }

      // OCIO display transform: log2 shaper, then trilinear 3D LUT lookup.
      // Negative input is clamped to 0 and input above the shaper's maximum to
      // the last LUT cell.
      vec3 applyOCIOLUT3D(vec3 color) {
        vec3 shaped = clamp(log2(1.0 + max(color, 0.0) / u_ocioShaper.x) * u_ocioShaper.y, 0.0, 1.0);
        float offset = 0.5 / u_ocioLUT3DSize;
        float scale = (u_ocioLUT3DSize - 1.0) / u_ocioLUT3DSize;
        return texture(u_ocioLUT3D, shaped * scale + offset).rgb;
      }

      // Display transfer functions (linear -> display encoded)
      float displayTransferSRGB(float c) {
        if (c <= 0.0031308) return c * 12.92;
        return 1.055 * pow(c, 1.0 / 2.4) - 0.055;
      }

      float displayTransferRec709(float c) {
        if (c < 0.018) return 4.5 * c;
        return 1.099 * pow(c, 0.45) - 0.099;
      }

      vec3 applyDisplayTransfer(vec3 color, int tf) {
        vec3 c = max(color, 0.0);
        if (tf == 1) { // sRGB
          return vec3(displayTransferSRGB(c.r), displayTransferSRGB(c.g), displayTransferSRGB(c.b));
        } else if (tf == 2) { // Rec.709
          return vec3(displayTransferRec709(c.r), displayTransferRec709(c.g), displayTransferRec709(c.b));
        } else if (tf == 3) { // gamma 2.2
          return pow(c, vec3(1.0 / 2.2));
        } else if (tf == 4) { // gamma 2.4
          return pow(c, vec3(1.0 / 2.4));
        } else if (tf == 5) { // custom gamma
          return pow(c, vec3(1.0 / u_displayCustomGamma));
        }
        return c; // tf == 0 (linear)
      }

      // Signal level (Y', 1.0 = 100 IRE) that false color and zebra classify.
      // Taken from the graded scene-referred value, before tone mapping, the
      // display stages and the SDR clamp, so a highlight above reference white
      // stays above 100 IRE however the display compresses it. The value is
      // expressed on the SDR video scale the palettes and thresholds are
      // defined on: the user's display transfer on SDR surfaces (linear for
      // display-referred SDR sources), the sRGB curve, extended above 1.0, on
      // HDR surfaces and readbacks. Creative gamma is part of the grade.
      float diagnosticSignalLevel(vec3 scene, float alpha) {
        vec3 s = applyDisplayTransfer(scene, u_outputEncoding == 0 ? u_displayTransfer : 1);
        s = pow(s, 1.0 / u_gammaRGB);
        if (u_channelMode == 1) return s.r;
        if (u_channelMode == 2) return s.g;
        if (u_channelMode == 3) return s.b;
        if (u_channelMode == 4) return alpha;
        return dot(s, LUMA);
      }

      // --- Linearize functions (RVLinearize log-to-linear conversion) ---

      // Cineon log-to-linear: refBlack=95, refWhite=685 (out of 1023), softClip=0
      float cineonLogToLinear(float x) {
        float refBlack = 95.0;
        float refWhite = 685.0;
        float gain = 1.0 / (1.0 - pow(10.0, (refBlack - refWhite) * 0.002 / 0.6));
        float offset = gain - 1.0;
        return (gain * pow(10.0, (x * 1023.0 - refWhite) * 0.002 / 0.6)) - offset;
      }

      // Thomson Viper log-to-linear: refBlack=16, refWhite=1000 (out of 1023)
      // Proprietary log encoding with different reference levels and gamma from Cineon
      float viperLogToLinear(float x) {
        float refBlack = 16.0 / 1023.0;
        float refWhite = 1000.0 / 1023.0;
        float displayGamma = 0.6;
        if (x <= refBlack) return 0.0;
        if (x >= refWhite) return 1.0;
        float normalized = (x - refBlack) / (refWhite - refBlack);
        float blackOffset = pow(10.0, -displayGamma);
        return max(0.0, (pow(10.0, (normalized - 1.0) * displayGamma) - blackOffset) / (1.0 - blackOffset));
      }

      // ARRI LogC3-to-linear (EI 800)
      float logC3ToLinear(float x) {
        float cut = 0.010591;
        float a = 5.555556;
        float b = 0.052272;
        float c = 0.247190;
        float d = 0.385537;
        float e = 5.367655;
        float f = 0.092809;
        if (x > e * cut + f) {
          return (pow(10.0, (x - d) / c) - b) / a;
        } else {
          return (x - f) / e;
        }
      }

      // sRGB EOTF (sRGB signal -> linear light)
      float srgbEOTF(float x) {
        if (x <= 0.04045) {
          return x / 12.92;
        } else {
          return pow((x + 0.055) / 1.055, 2.4);
        }
      }

      // Rec.709 EOTF (Rec.709 signal -> linear light)
      float rec709EOTF(float x) {
        if (x < 0.081) {
          return x / 4.5;
        } else {
          return pow((x + 0.099) / 1.099, 1.0 / 0.45);
        }
      }

      // Apply linearize step: log/gamma-to-linear conversion
      // When active, this OVERRIDES the auto-detected u_inputTransfer.
      vec3 applyLinearize(vec3 color, out bool linearizeActive) {
        linearizeActive = false;

        // Log type conversion (Cineon, Viper, or LogC3)
        if (u_linearizeLogType == 1) {
          // Cineon (type 1)
          color = vec3(
            cineonLogToLinear(color.r),
            cineonLogToLinear(color.g),
            cineonLogToLinear(color.b)
          );
          linearizeActive = true;
        } else if (u_linearizeLogType == 2) {
          // Thomson Viper (type 2) — proprietary log, NOT Cineon
          color = vec3(
            viperLogToLinear(color.r),
            viperLogToLinear(color.g),
            viperLogToLinear(color.b)
          );
          linearizeActive = true;
        } else if (u_linearizeLogType == 3) {
          // ARRI LogC3
          color = vec3(
            logC3ToLinear(color.r),
            logC3ToLinear(color.g),
            logC3ToLinear(color.b)
          );
          linearizeActive = true;
        }

        // sRGB-to-linear EOTF
        if (u_linearizeSRGB2linear == 1) {
          color = vec3(
            srgbEOTF(color.r),
            srgbEOTF(color.g),
            srgbEOTF(color.b)
          );
          linearizeActive = true;
        }

        // Rec.709-to-linear EOTF
        if (u_linearizeRec709ToLinear == 1) {
          color = vec3(
            rec709EOTF(color.r),
            rec709EOTF(color.g),
            rec709EOTF(color.b)
          );
          linearizeActive = true;
        }

        // File gamma (pow(color, fileGamma))
        if (u_linearizeFileGamma != 1.0) {
          color = pow(max(color, vec3(0.0)), vec3(u_linearizeFileGamma));
          linearizeActive = true;
        }

        return color;
      }

      // Apply inline 1D LUT (from RVColor luminanceLUT)
      vec3 applyInlineLUT(vec3 color) {
        if (u_inlineLUTEnabled == 0) return color;
        float invSize = 1.0 / u_inlineLUTSize;
        float halfTexel = 0.5 * invSize;

        if (u_inlineLUTChannels == 3) {
          // 3-channel: R table in row 0, G table in row 1, B table in row 2
          color.r = texture(u_inlineLUT, vec2(clamp(color.r, 0.0, 1.0) * (1.0 - invSize) + halfTexel, (0.5 / 3.0))).r;
          color.g = texture(u_inlineLUT, vec2(clamp(color.g, 0.0, 1.0) * (1.0 - invSize) + halfTexel, (1.5 / 3.0))).r;
          color.b = texture(u_inlineLUT, vec2(clamp(color.b, 0.0, 1.0) * (1.0 - invSize) + halfTexel, (2.5 / 3.0))).r;
        } else {
          // 1-channel luminance: single row
          color.r = texture(u_inlineLUT, vec2(clamp(color.r, 0.0, 1.0) * (1.0 - invSize) + halfTexel, 0.5)).r;
          color.g = texture(u_inlineLUT, vec2(clamp(color.g, 0.0, 1.0) * (1.0 - invSize) + halfTexel, 0.5)).r;
          color.b = texture(u_inlineLUT, vec2(clamp(color.b, 0.0, 1.0) * (1.0 - invSize) + halfTexel, 0.5)).r;
        }
        return color;
      }

      // --- RGB↔HSL conversion helpers (used by vibrance and HSL qualifier) ---

      // Convert RGB (0-1 each) to HSL (h: 0-360, s: 0-1, l: 0-1)
      vec3 rgbToHsl(vec3 c) {
        float maxC = max(max(c.r, c.g), c.b);
        float minC = min(min(c.r, c.g), c.b);
        float l = (maxC + minC) * 0.5;
        float delta = maxC - minC;

        if (delta < 0.00001) {
          return vec3(0.0, 0.0, l);
        }

        float s = (l > 0.5) ? delta / (2.0 - maxC - minC) : delta / (maxC + minC);

        float h;
        if (maxC == c.r) {
          h = mod((c.g - c.b) / delta, 6.0);
        } else if (maxC == c.g) {
          h = (c.b - c.r) / delta + 2.0;
        } else {
          h = (c.r - c.g) / delta + 4.0;
        }
        h *= 60.0;

        return vec3(h, s, l);
      }

      // HSL to RGB helper
      float hueToRgb(float p, float q, float t) {
        float tt = t;
        if (tt < 0.0) tt += 1.0;
        if (tt > 1.0) tt -= 1.0;
        if (tt < 1.0 / 6.0) return p + (q - p) * 6.0 * tt;
        if (tt < 0.5) return q;
        if (tt < 2.0 / 3.0) return p + (q - p) * (2.0 / 3.0 - tt) * 6.0;
        return p;
      }

      // Convert HSL (h: 0-360, s: 0-1, l: 0-1) to RGB (0-1 each)
      vec3 hslToRgb(float h, float s, float l) {
        if (s < 0.00001) {
          return vec3(l);
        }

        float q = (l < 0.5) ? l * (1.0 + s) : l + s - l * s;
        float p = 2.0 * l - q;
        float hNorm = h / 360.0;

        return vec3(
          hueToRgb(p, q, hNorm + 1.0 / 3.0),
          hueToRgb(p, q, hNorm),
          hueToRgb(p, q, hNorm - 1.0 / 3.0)
        );
      }

      // --- ACEScct conversion functions (for CDL colorspace wrapping) ---
      // NOTE: ACEScct is formally defined in AP1. We apply the log encoding
      // directly in the working colorspace (Rec.709) to match OpenRV behavior.

      // Linear (ACES) to ACEScct
      // Reference: ACES Technical Bulletin TB-2014-004.2
      float linearToACEScctChannel(float x) {
        const float CUT = 0.0078125;  // 2^(-7)
        if (x <= CUT) {
          return x * 10.5402377416545 + 0.0729055341958355;
        } else {
          return (log2(x) + 9.72) / 17.52;
        }
      }

      vec3 linearToACEScct(vec3 color) {
        return vec3(
          linearToACEScctChannel(color.r),
          linearToACEScctChannel(color.g),
          linearToACEScctChannel(color.b)
        );
      }

      // ACEScct to linear (ACES)
      float ACEScctToLinearChannel(float x) {
        const float CUT_OUT = 0.155251141552511;  // (log2(0.0078125) + 9.72) / 17.52
        if (x <= CUT_OUT) {
          return (x - 0.0729055341958355) / 10.5402377416545;
        } else {
          return pow(2.0, x * 17.52 - 9.72);
        }
      }

      vec3 ACEScctToLinear(vec3 color) {
        return vec3(
          ACEScctToLinearChannel(color.r),
          ACEScctToLinearChannel(color.g),
          ACEScctToLinearChannel(color.b)
        );
      }

      // Catmull-Rom spline weight for bicubic perspective interpolation
      float catmullRom(float x) {
        float ax = abs(x);
        if (ax < 1.0) return 1.5*ax*ax*ax - 2.5*ax*ax + 1.0;
        if (ax < 2.0) return -0.5*ax*ax*ax + 2.5*ax*ax - 4.0*ax + 2.0;
        return 0.0;
      }

      // Log2 view: every stop takes the same share of the screen range, so deep
      // shadows and bright HDR values are visible together. Taken from the graded
      // scene value, before tone mapping and the display stages.
      vec3 log2View(vec3 scene, float alpha) {
        vec3 v = max(scene, vec3(0.0));
        if (u_displayReferred) v = vec3(srgbEOTF(v.r), srgbEOTF(v.g), srgbEOTF(v.b));
        if (u_channelMode == 1) v = vec3(v.r);
        else if (u_channelMode == 2) v = vec3(v.g);
        else if (u_channelMode == 3) v = vec3(v.b);
        else if (u_channelMode == 4) v = vec3(alpha);
        else if (u_channelMode == 5) v = vec3(dot(v, LUMA));
        vec3 stops = log2(max(v, vec3(1e-30)));
        vec3 level = clamp((stops - u_log2Range.x) / (u_log2Range.y - u_log2Range.x), 0.0, 1.0);
        // The level is an sRGB code value. Express it in what the surface expects.
        if (u_outputEncoding == 0 || u_outputEncoding == 2) return level;
        vec3 light = vec3(srgbEOTF(level.r), srgbEOTF(level.g), srgbEOTF(level.b));
        if (u_outputEncoding == 3) return linearToPQ(light);
        if (u_outputEncoding == 4) return linearToHLG(light);
        return light;
      }

      // Worst value among the source texels under this fragment:
      // 0 = fine, 1 = negative, 2 = infinity, 3 = NaN.
      // NaN and infinity are told apart by their bits: a compiler may assume that
      // neither occurs and remove isnan(), isinf() and comparisons like x != x.
      int sourcePixelDefect() {
        ivec2 size = textureSize(u_texture, 0);
        // When the image is shown smaller, one fragment covers several texels and
        // a single bad one must not get lost. Beyond 8x8 texels it is a sample.
        vec2 footprint = max(fwidth(v_texCoord) * vec2(size), vec2(1.0));
        ivec2 count = ivec2(min(ceil(footprint), vec2(8.0)));
        vec2 texelStep = footprint / vec2(count);
        vec2 first = v_texCoord * vec2(size) - 0.5 * footprint + 0.5 * texelStep;
        int worst = 0;
        for (int y = 0; y < count.y; y++) {
          for (int x = 0; x < count.x; x++) {
            ivec2 at = clamp(ivec2(floor(first + vec2(x, y) * texelStep)), ivec2(0), size - 1);
            highp uvec3 bits = floatBitsToUint(texelFetch(u_texture, at, 0).rgb);
            for (int c = 0; c < 3; c++) {
              highp uint magnitude = bits[c] & 0x7fffffffu;
              int defect = 0;
              if (magnitude > 0x7f800000u) defect = 3;
              else if (magnitude == 0x7f800000u) defect = 2;
              else if (magnitude != 0u && bits[c] != magnitude) defect = 1;
              if (defect == 1 && !u_negativePixelsEnabled) defect = 0;
              if (defect > 1 && !u_invalidPixelsEnabled) defect = 0;
              worst = max(worst, defect);
            }
          }
        }
        return worst;
      }

      // Bayer 8x8 dither matrix (normalized to [0,1] range)
      // The 8x8 Bayer matrix values divided by 64
      float bayerDither8x8(ivec2 pos) {
        int x = pos.x & 7;
        int y = pos.y & 7;
        // Standard 8x8 Bayer matrix
        int bayer[64] = int[64](
           0, 32,  8, 40,  2, 34, 10, 42,
          48, 16, 56, 24, 50, 18, 58, 26,
          12, 44,  4, 36, 14, 46,  6, 38,
          60, 28, 52, 20, 62, 30, 54, 22,
           3, 35, 11, 43,  1, 33,  9, 41,
          51, 19, 59, 27, 49, 17, 57, 25,
          15, 47,  7, 39, 13, 45,  5, 37,
          63, 31, 55, 23, 61, 29, 53, 21
        );
        return (float(bayer[y * 8 + x]) + 0.5) / 64.0;
      }

      // Compute equirectangular UV from screen-space UV for 360 content
      vec2 sphericalProject(vec2 screenUV) {
        // screenUV.y=0 is at the top of the screen (image row 0), but NDC y=+1
        // is at the top, so we must flip the y component to avoid an upside-down image.
        vec2 ndc = vec2(screenUV.x * 2.0 - 1.0, 1.0 - screenUV.y * 2.0);
        float halfFov = u_sphericalFov * 0.5;
        float tanHalfFov = tan(halfFov);
        vec3 viewDir = normalize(vec3(
          ndc.x * tanHalfFov * u_sphericalAspect,
          ndc.y * tanHalfFov,
          -1.0
        ));
        float cp = cos(u_sphericalPitch);
        float sp = sin(u_sphericalPitch);
        vec3 pitchDir = vec3(viewDir.x, viewDir.y * cp - viewDir.z * sp, viewDir.y * sp + viewDir.z * cp);
        float cy = cos(u_sphericalYaw);
        float sy = sin(u_sphericalYaw);
        vec3 worldDir = vec3(pitchDir.x * cy + pitchDir.z * sy, pitchDir.y, -pitchDir.x * sy + pitchDir.z * cy);

        float theta = atan(worldDir.z, worldDir.x);
        float phi = asin(clamp(worldDir.y, -1.0, 1.0));

        float u = 0.5 + theta / (2.0 * 3.14159265359);
        float v = 0.5 - phi / 3.14159265359;

        // Stabilize u near poles: atan2(~0, ~0) is numerically unstable,
        // causing adjacent fragments to compute wildly different u values
        // which creates a visible spike artifact from pole to seam.
        // Near the pole all longitudes converge, so u doesn't matter;
        // blend it smoothly toward a stable value (0.5).
        float horizLen = length(vec2(worldDir.x, worldDir.z));
        float poleStability = smoothstep(0.0, 0.05, horizLen);
        u = mix(0.5, u, poleStability);

        return vec2(u, v);
      }

      void main() {
        // Out-of-bounds check: discard pixels outside [0,1] texture range
        // (occurs with non-cardinal rotation angles)
        if (v_texCoord.x < 0.0 || v_texCoord.x > 1.0 || v_texCoord.y < 0.0 || v_texCoord.y > 1.0) {
          fragColor = vec4(0.0, 0.0, 0.0, 0.0);
          return;
        }

        vec4 color = texture(u_texture, v_texCoord);

        // 0a. Deinterlace (before EOTF, operates on raw texels)
        if (u_deinterlaceEnabled == 1 && u_deinterlaceMethod != 1) { // not weave
          float row = v_texCoord.y / u_texelSize.y;
          int rowInt = int(floor(row));
          bool isEvenRow = (rowInt - 2 * (rowInt / 2)) == 0; // modulo 2 without bitwise
          if (u_deinterlaceMethod == 0) { // bob
            bool interpolate = (u_deinterlaceFieldOrder == 0) ? !isEvenRow : isEvenRow;
            if (interpolate) {
              vec4 above = texture(u_texture, v_texCoord - vec2(0.0, u_texelSize.y));
              vec4 below = texture(u_texture, v_texCoord + vec2(0.0, u_texelSize.y));
              color = (above + below) * 0.5;
            }
          } else if (u_deinterlaceMethod == 2) { // blend
            float offset = isEvenRow ? u_texelSize.y : -u_texelSize.y;
            vec4 neighbor = texture(u_texture, v_texCoord + vec2(0.0, offset));
            color = (color + neighbor) * 0.5;
          }
        }

        // 0a2. Perspective correction (geometric warp, after deinterlace, before EOTF)
        // Interpolation happens in texture's native space (PQ/HLG/sRGB),
        // consistent with other texture sampling in this shader.
        if (u_perspectiveEnabled == 1) {
          vec3 srcH = u_perspectiveInvH * vec3(v_texCoord, 1.0);
          if (abs(srcH.z) < 1e-6) {
            color = vec4(0.0, 0.0, 0.0, 0.0); // singularity guard
          } else {
            vec2 srcUV = srcH.xy / srcH.z;
            if (srcUV.x < 0.0 || srcUV.x > 1.0 || srcUV.y < 0.0 || srcUV.y > 1.0) {
              color = vec4(0.0, 0.0, 0.0, 0.0); // out of bounds
            } else if (u_perspectiveQuality == 1) {
              // Bicubic Catmull-Rom 4x4
              vec2 texSize = 1.0 / u_texelSize;
              vec2 fCoord = srcUV * texSize - 0.5;
              vec2 f = fract(fCoord);
              vec2 iCoord = floor(fCoord);
              vec4 result = vec4(0.0);
              for (int j = -1; j <= 2; j++) {
                float wy = catmullRom(float(j) - f.y);
                for (int i = -1; i <= 2; i++) {
                  float wx = catmullRom(float(i) - f.x);
                  vec2 sc = clamp((iCoord + vec2(float(i), float(j)) + 0.5) / texSize, vec2(0.0), vec2(1.0));
                  result += texture(u_texture, sc) * wx * wy;
                }
              }
              color = result;
            } else {
              color = texture(u_texture, srcUV); // bilinear (hardware)
            }
          }
        }

        // 0a3. Spherical (equirectangular 360) projection
        if (u_sphericalEnabled == 1) {
          vec2 eqUV = sphericalProject(v_texCoord);
          color = texture(u_texture, eqUV);
        }

        // 0b. Channel swizzle (RVChannelMap remapping, before any color processing)
        if (u_channelSwizzle != ivec4(0, 1, 2, 3)) {
          vec4 src = color;
          float channels[6];
          channels[0] = src.r;
          channels[1] = src.g;
          channels[2] = src.b;
          channels[3] = src.a;
          channels[4] = 0.0;
          channels[5] = 1.0;
          color = vec4(
            channels[u_channelSwizzle.x],
            channels[u_channelSwizzle.y],
            channels[u_channelSwizzle.z],
            channels[u_channelSwizzle.w]
          );
        }

        // 0b2. Unpremultiply alpha (early, before any color processing)
        // Must happen before linearize so color math operates on straight alpha.
        // Skipped when channel isolation is active (single-channel views).
        if (u_premult == 2 && u_channelMode == 0) {
          if (color.a > 1e-5) {
            color.rgb /= color.a;
          }
        }

        // 0c. Linearize (RVLinearize log-to-linear conversion)
        // When active, overrides the auto-detected input transfer function.
        bool linearizeActive = false;
        color.rgb = applyLinearize(color.rgb, linearizeActive);

        // 0d. Input EOTF: convert from transfer function to linear light
        // Skipped when linearize is active (linearize already handled the conversion)
        if (!linearizeActive) {
          if (u_inputTransfer == 1) {
            color.rgb = hlgToLinear(color.rgb);
          } else if (u_inputTransfer == 2) {
            color.rgb = pqToLinear(color.rgb);
          } else if (u_inputTransfer == 7) {
            color.rgb = smpte240mToLinear(color.rgb);
          } else if (u_inputTransfer == 5) {
            // Extended-range sRGB curve (float16 display-p3 resize of HDR video)
            color.rgb = extendedSRGBToLinear(color.rgb);
          }
        }

        // 0e-alt. File LUT (per-source input device transform)
        // When active, bypasses automatic input primaries conversion
        if (u_fileLUT3DEnabled) {
          color.rgb = applyLUT3DGeneric(u_fileLUT3D, color.rgb, u_fileLUT3DSize,
                                         u_fileLUT3DIntensity, u_fileLUT3DDomainMin,
                                         u_fileLUT3DDomainMax);
          // Skip input primaries -- the File LUT handles the full IDT
        } else {
          // 0e. Input primaries normalization (source → BT.709 working space)
          if (u_inputPrimariesEnabled) {
              color.rgb = u_inputPrimariesMatrix * color.rgb;
          }
        }

        // 1. Exposure (in stops, applied in linear space, per-channel)
        color.rgb *= exp2(u_exposureRGB);

        // 1a. Per-channel scale and offset (after exposure, before contrast)
        // OpenRV pipeline: exposure -> scale -> offset -> contrast -> saturation
        color.rgb = color.rgb * u_scaleRGB + u_offsetRGB;

        // 1b. Inline 1D LUT (from RVColor luminanceLUT, applied after exposure, before contrast)
        color.rgb = applyInlineLUT(color.rgb);

        // 2. Temperature and tint
        color.rgb = applyTemperature(color.rgb, u_temperature, u_tint);

        // 3. Brightness (simple offset)
        color.rgb += u_brightness;

        // 3a. Clamp after brightness: negative values are physically meaningless
        // and would be amplified by contrast multiplication, producing artifacts.
        // Clamped in the source primaries so wide-gamut colours survive (H7).
        color.rgb = clampToSourceGamut(color.rgb);

        // 4. Contrast (pivot at 0.5, per-channel)
        color.rgb = (color.rgb - 0.5) * u_contrastRGB + 0.5;

        // 5. Saturation
        float luma = dot(color.rgb, LUMA);
        color.rgb = mix(vec3(luma), color.rgb, u_saturation);

        // 5b. Highlights/Shadows/Whites/Blacks (before CDL/curves, matching CPU order)
        // HDR-aware: scales masking and adjustments by peak luminance (u_hdrHeadroom)
        if (u_hsEnabled) {
          float hsPeak = max(u_hdrHeadroom, 1.0); // 1.0 for SDR, >1.0 for HDR

          // Whites/Blacks clipping (scaled to HDR range)
          if (u_whites != 0.0 || u_blacks != 0.0) {
            float whitePoint = hsPeak * (1.0 - u_whites * (55.0 / 255.0));
            float blackPoint = hsPeak * u_blacks * (55.0 / 255.0);
            float range = whitePoint - blackPoint;
            if (range > 0.0) {
              color.rgb = min(clampToSourceGamut((color.rgb - blackPoint) / range * hsPeak), vec3(hsPeak));
            }
          }

          // Luminance for highlight/shadow masks (normalized to 0-1 for masking)
          float hsLum = dot(color.rgb, vec3(0.2126, 0.7152, 0.0722));
          float hsLumNorm = hsLum / hsPeak;
          float highlightMask = smoothstep(0.5, 1.0, hsLumNorm);
          float shadowMask = 1.0 - smoothstep(0.0, 0.5, hsLumNorm);

          // Apply highlights (positive = darken highlights, scaled to HDR range)
          if (u_highlights != 0.0) {
            color.rgb -= u_highlights * highlightMask * hsPeak * (128.0 / 255.0);
          }
          // Apply shadows (positive = brighten shadows, scaled to HDR range)
          if (u_shadows != 0.0) {
            color.rgb += u_shadows * shadowMask * hsPeak * (128.0 / 255.0);
          }
          color.rgb = clampToSourceGamut(color.rgb);
        }

        // 5c. Vibrance (intelligent saturation - boosts less-saturated colors more)
        if (u_vibranceEnabled && u_vibrance != 0.0) {
          // HSL is defined on [0,1]: scale HDR values (> 1.0) down by their
          // largest channel and back up afterwards instead of clipping them.
          // SDR values use a scale of exactly 1.0. Negative components are
          // clamped for the hue math.
          vec3 vibIn = max(color.rgb, vec3(0.0));
          float vibScale = max(max(max(vibIn.r, vibIn.g), vibIn.b), 1.0);
          vec3 vibHsl = rgbToHsl(vibIn / vibScale);
          float vibH = vibHsl.x; // 0-360
          float vibS = vibHsl.y; // 0-1
          float vibL = vibHsl.z; // 0-1

          float skinProt = 1.0;
          if (u_vibranceSkinProtection && vibH >= 20.0 && vibH <= 50.0 && vibS < 0.6 && vibL > 0.2 && vibL < 0.8) {
            float hueDistance = abs(vibH - 35.0) / 15.0;
            skinProt = 0.3 + (hueDistance * 0.7);
          }

          float satFactor = 1.0 - (vibS * 0.5);
          float adjustment = u_vibrance * satFactor * skinProt;
          float newS = clamp(vibS + adjustment, 0.0, 1.0);

          if (abs(newS - vibS) > 0.001) {
            color.rgb = hslToRgb(vibH, newS, vibL) * vibScale;
          }
        }

        // 5d. Hue rotation (luminance-preserving matrix)
        if (u_hueRotationEnabled) {
          color.rgb = u_hueRotationMatrix * color.rgb;
        }

        // 5e. Clarity (local contrast enhancement via unsharp mask on midtones)
        //
        // TRADE-OFF (LOW-07): Clarity samples the raw input texture (u_texture)
        // for its 5x5 Gaussian blur kernel, NOT the post-color-pipeline color
        // value computed earlier in this fragment. This is intentional and is
        // the documented design for the single-pass GLSL renderer.
        //
        // Why raw texture sampling:
        //   - Sampling a "post-color-pipeline" value would require routing the
        //     intermediate pipeline result back through a texture, which is not
        //     possible inside a single fragment invocation. The only correct
        //     way to sample neighbours after color processing is to render the
        //     color pipeline into an offscreen FBO first, then run a SECOND
        //     pass that samples the FBO for the clarity blur kernel. That
        //     extra render pass + FBO allocation is exactly the cost we are
        //     avoiding here for performance and memory.
        //   - Quality implications: the blur kernel therefore operates on the
        //     INPUT encoding (whatever u_texture stores: sRGB/HLG/PQ-decoded
        //     linear with input primaries), not on display-referred values.
        //     For an unsharp-mask-style perceptual edge enhancer like clarity
        //     this is acceptable because the effect is dominated by local
        //     high-frequency differences, which survive the linear pipeline
        //     transformations well. The CPU path operates on display-referred
        //     8-bit pixels (it runs after color processing on the imageData
        //     buffer); GPU/CPU output therefore differs by a small, expected
        //     amount in heavily-graded scenes.
        //   - The center pixel for the blend (origCenter) and the blurred
        //     neighbours are sampled from the SAME texture so the high-freq
        //     subtraction (origCenter - blurred) is self-consistent.
        //
        // If you are tempted to "fix" this by sampling color.rgb here: don't.
        // The blur kernel needs neighbouring pixels, not the current pixel,
        // and there is no way to sample post-pipeline neighbours without an
        // additional render pass. Convert to a multi-pass pipeline (see the
        // WebGPU backend's spatialEffects stage) if a true post-pipeline
        // sample is required.
        if (u_clarityEnabled && u_clarity != 0.0) {
          // Compute blur and detail entirely in original texture space
          // to avoid cross-space artifacts between processed color and raw texture.
          vec3 origCenter = texture(u_texture, v_texCoord).rgb;

          // 5x5 Gaussian blur (separable weights: 1,4,6,4,1, total per axis = 16)
          vec3 blurred = vec3(0.0);
          float weights[5] = float[](1.0, 4.0, 6.0, 4.0, 1.0);
          float totalWeight = 0.0;
          for (int y = -2; y <= 2; y++) {
            for (int x = -2; x <= 2; x++) {
              float w = weights[x + 2] * weights[y + 2];
              blurred += texture(u_texture, v_texCoord + vec2(float(x), float(y)) * u_texelSize).rgb * w;
              totalWeight += w;
            }
          }
          blurred /= totalWeight;

          // Midtone mask based on processed luminance, normalized for HDR
          float clarityLum = dot(color.rgb, vec3(0.2126, 0.7152, 0.0722));
          float peakLum = max(clarityLum, 1.0);
          float normLum = clarityLum / peakLum;
          float deviation = abs(normLum - 0.5) * 2.0;
          float midtoneMask = 1.0 - deviation * deviation;

          // High-frequency detail from original texture (both terms in same space)
          vec3 highFreq = origCenter - blurred;
          float effectScale = u_clarity * 0.7; // CLARITY_EFFECT_SCALE
          float clarityCeil = max(max(color.r, max(color.g, color.b)), 1.0);
          color.rgb = min(clampToSourceGamut(color.rgb + highFreq * midtoneMask * effectScale), vec3(clarityCeil));
        }

        // --- Color grading effects ---

        // 6a. Color Wheels (Lift/Gamma/Gain)
        if (u_colorWheelsEnabled) {
          float cwLuma = dot(color.rgb, LUMA);
          // Zone weights using smooth falloff
          float shadowW = smoothstep(0.5, 0.0, cwLuma);
          float highW = smoothstep(0.5, 1.0, cwLuma);
          float midW = 1.0 - shadowW - highW;

          // Lift (shadows)
          color.rgb += u_wheelLift.rgb * shadowW;

          // Gain (highlights)
          color.rgb *= 1.0 + u_wheelGain.rgb * highW;

          // Gamma (midtones) - power function
          if (midW > 0.0) {
            vec3 gammaExp = 1.0 / max(1.0 + u_wheelGamma.rgb, vec3(0.01));
            color.rgb = mix(color.rgb, pow(max(color.rgb, vec3(0.0)), gammaExp), midW);
          }
        }

        // 6b. CDL (Color Decision List)
        if (u_cdlEnabled) {
          // Convert to ACEScct if colorspace requires it
          if (u_cdlColorspace == 1) {
            color.rgb = linearToACEScct(color.rgb);
          }
          // CDL SOP + Saturation
          color.rgb = pow(max(color.rgb * u_cdlSlope + u_cdlOffset, vec3(0.0)), u_cdlPower);
          float cdlLuma = dot(color.rgb, LUMA);
          color.rgb = mix(vec3(cdlLuma), color.rgb, u_cdlSaturation);
          // Convert back from ACEScct to linear
          if (u_cdlColorspace == 1) {
            color.rgb = ACEScctToLinear(color.rgb);
          }
        }

        // 6c. Curves (1D LUT)
        if (u_curvesEnabled) {
          vec3 cc = clamp(color.rgb, 0.0, 1.0);
          vec3 excess = color.rgb - cc; // preserve HDR headroom
          // Apply per-channel curves
          cc.r = texture(u_curvesLUT, vec2(cc.r, 0.5)).r;
          cc.g = texture(u_curvesLUT, vec2(cc.g, 0.5)).g;
          cc.b = texture(u_curvesLUT, vec2(cc.b, 0.5)).b;
          // Apply master curve (stored in alpha)
          cc.r = texture(u_curvesLUT, vec2(cc.r, 0.5)).a;
          cc.g = texture(u_curvesLUT, vec2(cc.g, 0.5)).a;
          cc.b = texture(u_curvesLUT, vec2(cc.b, 0.5)).a;
          color.rgb = cc + excess;
        }

        // 6d. Look LUT (per-source creative grade)
        if (u_lookLUT3DEnabled) {
          color.rgb = applyLUT3DGeneric(u_lookLUT3D, color.rgb, u_lookLUT3DSize,
                                         u_lookLUT3DIntensity, u_lookLUT3DDomainMin,
                                         u_lookLUT3DDomainMax);
        }

        // 6e. HSL Qualifier (secondary color correction)
        if (u_hslQualifierEnabled) {
          // Same HDR scaling as vibrance: qualify and correct the colour
          // normalised to its largest channel, then restore the level.
          vec3 qIn = max(color.rgb, vec3(0.0));
          float qScale = max(max(max(qIn.r, qIn.g), qIn.b), 1.0);
          vec3 hslQ = rgbToHsl(qIn / qScale);
          float qH = hslQ.x;
          float qS = hslQ.y * 100.0;
          float qL = hslQ.z * 100.0;

          // Hue match (circular distance)
          float hueDist = abs(qH - u_hslHueCenter);
          if (hueDist > 180.0) hueDist = 360.0 - hueDist;
          float hueInner = u_hslHueWidth / 2.0;
          float hueOuter = hueInner + (u_hslHueSoftness * u_hslHueWidth) / 100.0;
          float hueMatch = hueDist <= hueInner ? 1.0 : (hueDist >= hueOuter ? 0.0 : smoothstep(hueOuter, hueInner, hueDist));

          // Saturation match (linear distance)
          float satDist = abs(qS - u_hslSatCenter);
          float satInner = u_hslSatWidth / 2.0;
          float satOuter = satInner + (u_hslSatSoftness * u_hslSatWidth) / 100.0;
          float satMatch = satDist <= satInner ? 1.0 : (satDist >= satOuter ? 0.0 : smoothstep(satOuter, satInner, satDist));

          // Luminance match (linear distance)
          float lumDist = abs(qL - u_hslLumCenter);
          float lumInner = u_hslLumWidth / 2.0;
          float lumOuter = lumInner + (u_hslLumSoftness * u_hslLumWidth) / 100.0;
          float lumMatch = lumDist <= lumInner ? 1.0 : (lumDist >= lumOuter ? 0.0 : smoothstep(lumOuter, lumInner, lumDist));

          float matte = hueMatch * satMatch * lumMatch;
          if (u_hslInvert) matte = 1.0 - matte;

          if (u_hslMattePreview) {
            color.rgb = vec3(matte);
          } else if (matte > 0.001) {
            float newH = qH + u_hslCorrHueShift * matte;
            if (newH < 0.0) newH += 360.0;
            if (newH >= 360.0) newH -= 360.0;
            float newS = clamp((hslQ.y * (1.0 - matte)) + (hslQ.y * u_hslCorrSatScale * matte), 0.0, 1.0);
            float newL = clamp((hslQ.z * (1.0 - matte)) + (hslQ.z * u_hslCorrLumScale * matte), 0.0, 1.0);
            color.rgb = hslToRgb(newH, newS, newL) * qScale;
          }
        }

        // 6f. Film Emulation (after CDL/curves/HSL, before tone mapping)
        if (u_filmEnabled == 1) {
          vec3 origFilm = color.rgb;
          // Sample per-channel LUT (clamped to 0-1 for LUT lookup)
          vec3 cc = clamp(color.rgb, 0.0, 1.0);
          vec3 filmColor = vec3(
            texture(u_filmLUT, vec2(cc.r, 0.5)).r,
            texture(u_filmLUT, vec2(cc.g, 0.5)).g,
            texture(u_filmLUT, vec2(cc.b, 0.5)).b
          );
          // Apply stock saturation
          float filmLuma = dot(filmColor, LUMA);
          filmColor = mix(vec3(filmLuma), filmColor, u_filmSaturation);
          // Add grain (hash-based noise, luminance-dependent)
          if (u_filmGrainIntensity > 0.0) {
            float n = fract(sin(dot(gl_FragCoord.xy + u_filmGrainSeed, vec2(12.9898, 78.233))) * 43758.5453);
            float grain = (n * 2.0 - 1.0) * u_filmGrainIntensity;
            float envelope = 4.0 * filmLuma * (1.0 - filmLuma); // midtone peak
            filmColor += grain * envelope;
          }
          // Blend with original based on intensity
          color.rgb = mix(origFilm, filmColor, u_filmIntensity);
        }

        // Graded scene-referred value, before tone mapping and the display
        // stages: false color and zebra classify this (diagnosticSignalLevel).
        vec3 sceneColor = color.rgb;

        // 6g. Out-of-range visualization (before tone mapping, on scene-referred linear values)
        // Scopes measure the signal, not the overlay.
        if (u_scopeAnalysis) {
          // no overlay
        } else if (u_outOfRange == 2) {
          // Highlight mode: red where any channel > 1.0, blue where any channel < 0.0
          if (color.r > 1.0 || color.g > 1.0 || color.b > 1.0) {
            color.rgb = vec3(1.0, 0.0, 0.0);
          } else if (color.r < 0.0 || color.g < 0.0 || color.b < 0.0) {
            color.rgb = vec3(0.0, 0.0, 1.0);
          }
        } else if (u_outOfRange == 1) {
          // Clamp-to-black mode: out-of-range pixels become black
          if (color.r > 1.0 || color.g > 1.0 || color.b > 1.0 ||
              color.r < 0.0 || color.g < 0.0 || color.b < 0.0) {
            color.rgb = vec3(0.0, 0.0, 0.0);
          }
        }

        // 7. Tone mapping (applied before display transfer for proper HDR handling)
        // Display rendering only: scopes measure the scene-referred signal.
        // The per-channel curves run in the source primaries so a wide-gamut
        // source keeps its gamut (see clampToSourceGamut); BT.709 sources are
        // tone mapped in BT.709 exactly as before.
        if (u_scopeAnalysis) {
          // no tone mapping
        } else if (u_inputPrimariesEnabled && !u_fileLUT3DEnabled) {
          vec3 tmSource = max(u_inputPrimariesInverse * color.rgb, vec3(0.0));
          color.rgb = u_inputPrimariesMatrix * applyToneMapping(tmSource, u_toneMappingOperator);
        } else {
          color.rgb = applyToneMapping(max(color.rgb, 0.0), u_toneMappingOperator);
        }

        // 7a. Gamut mapping (after tone mapping, before display transfer)
        if (u_gamutMappingEnabled && !u_scopeAnalysis) {
          color.rgb = applyGamutMapping(color.rgb);
        }

        // 7b. Sharpen (unsharp mask, after tone mapping but before display transfer)
        //
        // TRADE-OFF (LOW-07): Sharpen samples the raw input texture (u_texture)
        // for its 4-tap Laplacian neighbours, NOT the post-color-pipeline
        // value. Same intentional design as clarity above; see that block for
        // the full rationale.
        //
        // Short version:
        //   - True post-color-pipeline neighbour sampling would require an
        //     extra FBO + render pass (run the whole color pipeline into a
        //     texture, then sample THAT texture for the Laplacian kernel).
        //     The single-pass GLSL renderer avoids that cost on purpose.
        //   - Operating on the input encoding rather than display-referred
        //     values is acceptable for an unsharp-mask edge enhancer:
        //     local high-frequency detail (origCenter - neighbours) is
        //     dominated by edges, which survive the linear transformations
        //     in the color pipeline well. The CPU path samples the same
        //     post-color buffer it writes back to, so it operates on
        //     display-referred values; GPU/CPU output differs by a small,
        //     expected amount in heavily-graded scenes.
        //   - The center sample (origCenter) and the four neighbours come
        //     from the SAME texture so the Laplacian (origCenter*4 - sum)
        //     is self-consistent.
        //
        // Do not change this to sample color.rgb: the Laplacian needs
        // NEIGHBOURING pixels, not the current pixel, and post-pipeline
        // neighbours are unavailable in a single pass. Use the WebGPU
        // multi-pass spatialEffectsPost stage if a true post-pipeline sample
        // is required.
        if (u_sharpenEnabled && u_sharpenAmount > 0.0) {
          // Compute Laplacian detail entirely in original texture space
          // to avoid cross-space artifacts between processed color and raw texture.
          vec3 origCenter = texture(u_texture, v_texCoord).rgb;
          vec3 neighbors = texture(u_texture, v_texCoord + vec2(-1.0, 0.0) * u_texelSize).rgb
            + texture(u_texture, v_texCoord + vec2(1.0, 0.0) * u_texelSize).rgb
            + texture(u_texture, v_texCoord + vec2(0.0, -1.0) * u_texelSize).rgb
            + texture(u_texture, v_texCoord + vec2(0.0, 1.0) * u_texelSize).rgb;
          // Laplacian: high-frequency edge detail (both terms in same space)
          vec3 detail = origCenter * 4.0 - neighbors;
          color.rgb = clampToSourceGamut(color.rgb + detail * u_sharpenAmount);
        }

        // 7b'. OCIO display transform (HDR / float sources). Input is the source
        // values the OCIO input space describes, in its primaries (input
        // primaries normalization is off while OCIO is active); output is
        // display-linear BT.709, so stages 7c and 8a below convert and encode it
        // for the surface exactly once.
        if (u_ocioLUT3DEnabled) {
          color.rgb = applyOCIOLUT3D(color.rgb);
        }

        // 7c. Output primaries conversion (BT.709 working space → display gamut)
        // Colours outside the output gamut become negative here and are
        // clipped by the display-output stage below, after the conversion.
        // Scopes stay in the BT.709 working space whatever the display gamut.
        if (u_outputPrimariesEnabled && !u_scopeAnalysis) {
            color.rgb = u_outputPrimariesMatrix * color.rgb;
        }

        // 7d. Display LUT (session-wide display calibration)
        if (u_displayLUT3DEnabled && !u_scopeAnalysis) {
          color.rgb = applyLUT3DGeneric(u_displayLUT3D, color.rgb, u_displayLUT3DSize,
                                         u_displayLUT3DIntensity, u_displayLUT3DDomainMin,
                                         u_displayLUT3DDomainMax);
        }

        // 8. Display output: display transfer function and creative gamma are
        // INDEPENDENT stages.  Creative gamma is ALWAYS applied regardless of
        // whether a display transfer (sRGB, Rec.709, etc.) is active.
        // Matches OpenRV ordering (DisplayIPNode.cpp):
        //   if (linear2sRGB)   shaderExpr = newColorLinearToSRGB(shaderExpr);
        //   if (linear2Rec709) shaderExpr = newColorLinearToRec709(shaderExpr);
        //   if (displayGamma != 1.0) shaderExpr = newColorGamma(shaderExpr, 1.0/displayGamma);

        // 8a. Display transfer function (linear to display-encoded, per-channel).
        // HDR surfaces replace it with the encoding the surface expects; the
        // user's SDR display transfer would otherwise double-encode the signal.
        if (u_outputEncoding == 0) {
          if (u_displayTransfer > 0) {
            color.rgb = applyDisplayTransfer(color.rgb, u_displayTransfer);
          }
        } else if (u_outputEncoding == 2) {
          color.rgb = linearToExtendedSRGB(color.rgb);
        } else if (u_outputEncoding == 3) {
          color.rgb = linearToPQ(color.rgb);
        } else if (u_outputEncoding == 4) {
          color.rgb = linearToHLG(color.rgb);
        }
        // u_outputEncoding == 1 (linear): pass through

        // 8b. Creative per-channel gamma (always applied independently of display transfer).
        // pow(x, 1.0) == x, so the identity case is a no-op but we apply it
        // unconditionally to guarantee users never lose per-channel gamma control.
        color.rgb = pow(max(color.rgb, vec3(0.0)), 1.0 / u_gammaRGB);

        // 8c/8d. Display gamma override and display brightness (display
        // calibration, not part of the measured signal).
        if (!u_scopeAnalysis) {
          if (u_displayGamma != 1.0) {
            color.rgb = pow(max(color.rgb, 0.0), vec3(1.0 / u_displayGamma));
          }
          color.rgb *= u_displayBrightness;
        }

        // 9. Color inversion (after all corrections, before channel isolation)
        if (u_invert) {
          color.rgb = 1.0 - color.rgb;
        }

        // Steps 10-12c and 13 are viewing aids and diagnostics: scope
        // readbacks skip them so scopes keep measuring the image.
        bool viewAids = !u_scopeAnalysis;

        // 10. Channel isolation
        if (viewAids) {
          if (u_channelMode == 1) { color.rgb = vec3(color.r); }
          else if (u_channelMode == 2) { color.rgb = vec3(color.g); }
          else if (u_channelMode == 3) { color.rgb = vec3(color.b); }
          else if (u_channelMode == 4) { color.rgb = vec3(color.a); }
          else if (u_channelMode == 5) { color.rgb = vec3(dot(color.rgb, LUMA)); }
        }

        // False color and zebra classify the graded scene-referred signal,
        // not the tone-mapped, display-encoded and clamped output.
        float diagLevel = 0.0;
        if (viewAids && (u_falseColorEnabled || u_zebraEnabled)) {
          diagLevel = diagnosticSignalLevel(sceneColor, color.a);
        }

        // 11. False Color (diagnostic overlay - replaces color)
        // NOTE: For HSV and Random Color luminance visualization modes, the
        // false color LUT is loaded with the appropriate luminance-to-color mapping.
        // Levels above 100 IRE land in the top (clipped) band, negatives in the bottom.
        if (viewAids && u_falseColorEnabled) {
          color.rgb = texture(u_falseColorLUT, vec2(clamp(diagLevel, 0.0, 1.0), 0.5)).rgb;
        }

        // 11a. Log2 view (luminance visualization - replaces color)
        if (viewAids && u_log2Enabled) {
          color.rgb = log2View(sceneColor, color.a);
        }

        // 11b. Contour iso-lines (luminance visualization - neighbor edge detection)
        // All five luminance samples (center + 4 neighbors) come from u_texture
        // to ensure consistency. Contour boundaries are detected in source-image
        // luminance space. Desaturation blend uses the processed color.rgb.
        if (viewAids && u_contourEnabled) {
          ivec2 texSize = textureSize(u_texture, 0);
          ivec2 pc = ivec2(v_texCoord * vec2(texSize));

          // Center pixel luminance from source texture (consistent with neighbors)
          float cLuma = dot(texelFetch(u_texture, pc, 0).rgb, LUMA);
          float quantC = floor(cLuma * u_contourLevels) / u_contourLevels;

          // Clamp neighbor coordinates to texture bounds
          ivec2 left  = ivec2(max(pc.x - 1, 0), pc.y);
          ivec2 right = ivec2(min(pc.x + 1, texSize.x - 1), pc.y);
          ivec2 up    = ivec2(pc.x, max(pc.y - 1, 0));
          ivec2 down  = ivec2(pc.x, min(pc.y + 1, texSize.y - 1));

          float qL = floor(dot(texelFetch(u_texture, left, 0).rgb, LUMA) * u_contourLevels) / u_contourLevels;
          float qR = floor(dot(texelFetch(u_texture, right, 0).rgb, LUMA) * u_contourLevels) / u_contourLevels;
          float qU = floor(dot(texelFetch(u_texture, up, 0).rgb, LUMA) * u_contourLevels) / u_contourLevels;
          float qD = floor(dot(texelFetch(u_texture, down, 0).rgb, LUMA) * u_contourLevels) / u_contourLevels;

          // Epsilon-based comparison to avoid floating-point precision artifacts
          float eps = 0.5 / u_contourLevels;
          bool isContour = (abs(qL - quantC) > eps) || (abs(qR - quantC) > eps) ||
                           (abs(qU - quantC) > eps) || (abs(qD - quantC) > eps);

          if (isContour) {
            color.rgb = u_contourLineColor;
          } else if (u_contourDesaturate) {
            // Use processed color.rgb luminance for display-referred desaturation
            float displayLuma = dot(color.rgb, LUMA);
            color.rgb = mix(color.rgb, vec3(displayLuma), 0.5);
          }
        }

        // 12. Zebra Stripes (diagnostic overlay)
        if (viewAids && u_zebraEnabled) {
          float zLuma = diagLevel;
          vec2 pixelPos = v_texCoord * u_resolution;
          if (u_zebraHighEnabled && zLuma >= u_zebraHighThreshold) {
            float stripe = mod(pixelPos.x + pixelPos.y + u_zebraTime, 12.0);
            if (stripe < 6.0) { color.rgb = mix(color.rgb, vec3(1.0, 0.3, 0.3), 0.5); }
          }
          if (u_zebraLowEnabled && zLuma <= u_zebraLowThreshold) {
            float stripe = mod(pixelPos.x - pixelPos.y + u_zebraTime, 12.0);
            if (stripe < 6.0) { color.rgb = mix(color.rgb, vec3(0.3, 0.3, 1.0), 0.5); }
          }

          // 12a. Invalid and negative source values: NaN magenta, infinity yellow,
          // negative cyan. Warped views sample other texels than v_texCoord says.
          bool warped = u_perspectiveEnabled == 1 || u_sphericalEnabled == 1;
          if ((u_invalidPixelsEnabled || u_negativePixelsEnabled) && !warped) {
            int defect = sourcePixelDefect();
            if (defect == 3) color = vec4(1.0, 0.0, 1.0, 1.0);
            else if (defect == 2) color = vec4(1.0, 1.0, 0.0, 1.0);
            else if (defect == 1) color = vec4(0.0, 1.0, 1.0, 1.0);
          }
        }

        // 12c. Dither + Quantize visualization (after false color/zebra, before SDR clamp)
        if (viewAids && u_quantizeBits > 0) {
          float levels = pow(2.0, float(u_quantizeBits)) - 1.0;

          if (u_ditherMode == 1) {
            // Ordered dither: add Bayer pattern before quantization
            ivec2 pixelPos = ivec2(gl_FragCoord.xy);
            float threshold = bayerDither8x8(pixelPos) - 0.5; // Center around 0
            float ditherAmount = 1.0 / levels;
            color.rgb += vec3(threshold * ditherAmount);
          }

          // Clamp before quantization to prevent overflow from dither noise
          color.rgb = clamp(color.rgb, 0.0, 1.0);

          // Quantize (posterize)
          color.rgb = floor(color.rgb * levels + 0.5) / levels;
        }

        // Final output
        if (u_outputMode == 0) {
          // SDR: clamp to [0,1] — identical to current behavior
          color.rgb = clamp(color.rgb, 0.0, 1.0);
        }
        // else: HDR — let values >1.0 pass through to the HDR drawing buffer

        // 12b. Premultiply alpha (late, after all color processing but before background blend)
        // Skipped when channel isolation is active (single-channel views).
        if (u_premult == 1 && u_channelMode == 0) {
          color.rgb *= color.a;
        }

        // 13. Background pattern blend (alpha compositing)
        if (viewAids && u_backgroundPattern > 0 && color.a < 1.0) {
          vec3 bgColor = u_bgColor1;
          if (u_backgroundPattern == 2) {
            // Checker pattern
            vec2 pxPos = gl_FragCoord.xy;
            float cx = floor(pxPos.x / u_bgCheckerSize);
            float cy = floor(pxPos.y / u_bgCheckerSize);
            bool isLight = mod(cx + cy, 2.0) < 1.0;
            bgColor = isLight ? u_bgColor1 : u_bgColor2;
          } else if (u_backgroundPattern == 3) {
            // Crosshatch pattern
            vec2 pxPos = gl_FragCoord.xy;
            float spacing = 12.0;
            float diag1 = mod(pxPos.x + pxPos.y, spacing);
            float diag2 = mod(pxPos.x - pxPos.y, spacing);
            bool onLine = diag1 < 1.0 || diag2 < 1.0;
            bgColor = onLine ? u_bgColor2 : u_bgColor1;
          }
          // u_backgroundPattern == 1 is solid, bgColor = u_bgColor1 already
          if (u_premult == 1) {
            // Premultiplied over: rgb is already multiplied by alpha
            color.rgb = bgColor * (1.0 - color.a) + color.rgb;
          } else {
            color.rgb = mix(bgColor, color.rgb, color.a);
          }
          color.a = 1.0;
        }

        fragColor = color;
      }
