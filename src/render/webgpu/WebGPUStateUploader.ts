/**
 * WebGPUStateUploader - Pack InternalShaderState into per-stage uniform buffers.
 *
 * Maps InternalShaderState fields to per-stage WebGPU uniform buffers with
 * proper std140-like alignment (WGSL uses the same alignment rules):
 *   - scalar (f32/i32/u32): 4 bytes, aligned to 4
 *   - vec2f: 8 bytes, aligned to 8
 *   - vec3f: 12 bytes, aligned to 16
 *   - vec4f: 16 bytes, aligned to 16
 *   - mat3x3f: 3 x vec4f (padded) = 48 bytes, aligned to 16
 *
 * Also handles texture uploads for LUTs (curves, false color, film,
 * inline, file3D, look3D, display3D).
 */

import type { InternalShaderState } from '../ShaderStateTypes';
import type { StageId } from '../ShaderStage';
import { TONE_MAPPING_OPERATOR_CODES } from '../ShaderConstants';
import { OUTPUT_ENCODING_DISPLAY, type OutputEncodingCode } from '../../config/RenderConfig';
import { DEFAULT_DRAGO_BRIGHTNESS } from '../../core/types/effects';
import { getHueRotationMatrix, isIdentityHueRotation } from '../../color/HueRotation';
import type { WGPUDevice, WGPUBuffer, WGPUTexture } from './WebGPUTypes';
import { GPUBufferUsage, GPUTextureUsage } from './WebGPUTypes';

// ---------------------------------------------------------------------------
// Per-stage field definitions
// ---------------------------------------------------------------------------

/**
 * Defines which InternalShaderState fields each stage needs.
 * This enables uploading only the relevant uniforms for each stage.
 */
const SOURCE_GAMUT_FIELDS = [
  'inputPrimariesEnabled',
  'inputPrimariesMatrix',
  'inputPrimariesInverse',
  'fileLUT3DEnabled',
] as const;

export const STAGE_FIELDS: Record<StageId, readonly string[]> = {
  inputDecode: [
    'deinterlaceEnabled',
    'deinterlaceMethod',
    'deinterlaceFieldOrder',
    'perspectiveEnabled',
    'perspectiveInvH',
    'perspectiveQuality',
    'sphericalEnabled',
    'sphericalFov',
    'sphericalAspect',
    'sphericalYaw',
    'sphericalPitch',
    'channelSwizzle',
    'premultMode',
    'texelSize',
  ],
  linearize: [
    'linearizeLogType',
    'linearizeSRGB2linear',
    'linearizeRec709ToLinear',
    'linearizeFileGamma',
    'linearizeInputTransfer',
    'linearizeAlphaType',
  ],
  primaryGrade: [
    'colorAdjustments',
    'inlineLUTEnabled',
    'inlineLUTChannels',
    'inlineLUTSize',
    'curvesEnabled',
    ...SOURCE_GAMUT_FIELDS,
  ],
  secondaryGrade: [
    'hsEnabled',
    'highlightsValue',
    'shadowsValue',
    'whitesValue',
    'blacksValue',
    'vibranceEnabled',
    'vibranceValue',
    'vibranceSkinProtection',
    'colorAdjustments',
    ...SOURCE_GAMUT_FIELDS,
  ],
  spatialEffects: ['clarityEnabled', 'clarityValue', 'texelSize', ...SOURCE_GAMUT_FIELDS],
  colorPipeline: [
    'colorWheelsEnabled',
    'wheelLift',
    'wheelGamma',
    'wheelGain',
    'cdlEnabled',
    'cdlSlope',
    'cdlOffset',
    'cdlPower',
    'cdlSaturation',
    'cdlColorspace',
    'inputPrimariesEnabled',
    'inputPrimariesMatrix',
    'lut3DEnabled',
    'lut3DIntensity',
    'lut3DSize',
    'lookLUT3DDomainMin',
    'lookLUT3DDomainMax',
    'hslQualifierEnabled',
    'hslHueCenter',
    'hslHueWidth',
    'hslHueSoftness',
    'hslSatCenter',
    'hslSatWidth',
    'hslSatSoftness',
    'hslLumCenter',
    'hslLumWidth',
    'hslLumSoftness',
    'hslCorrHueShift',
    'hslCorrSatScale',
    'hslCorrLumScale',
    'hslInvert',
    'hslMattePreview',
    'filmEnabled',
    'filmIntensity',
    'filmSaturation',
    'filmGrainIntensity',
    'filmGrainSeed',
    'fileLUT3DEnabled',
    'fileLUT3DIntensity',
    'fileLUT3DSize',
    'fileLUT3DDomainMin',
    'fileLUT3DDomainMax',
  ],
  sceneAnalysis: [
    'outOfRange',
    'toneMappingState',
    'gamutMappingEnabled',
    'gamutMappingModeCode',
    'gamutSourceCode',
    'gamutTargetCode',
    'gamutHighlightEnabled',
    ...SOURCE_GAMUT_FIELDS,
  ],
  spatialEffectsPost: ['sharpenEnabled', 'sharpenAmount', 'texelSize', ...SOURCE_GAMUT_FIELDS],
  displayOutput: [
    'colorAdjustments',
    'outputPrimariesEnabled',
    'outputPrimariesMatrix',
    'displayTransferCode',
    'displayGammaOverride',
    'displayBrightnessMultiplier',
    'displayCustomGamma',
    'colorInversionEnabled',
    'displayLUT3DEnabled',
    'displayLUT3DIntensity',
    'displayLUT3DSize',
    'displayLUT3DDomainMin',
    'displayLUT3DDomainMax',
  ],
  diagnostics: [
    'channelModeCode',
    'falseColorEnabled',
    'zebraEnabled',
    'zebraHighThreshold',
    'zebraLowThreshold',
    'zebraHighEnabled',
    'zebraLowEnabled',
    'zebraTime',
    'ditherMode',
    'quantizeBits',
    'contourEnabled',
    'contourLevels',
    'contourDesaturate',
    'contourLineColor',
    'texelSize',
  ],
  compositing: ['premultMode', 'bgPatternCode', 'bgColor1', 'bgColor2', 'bgCheckerSize'],
};

// ---------------------------------------------------------------------------
// Dirty flag -> stage mapping
// ---------------------------------------------------------------------------

/** Maps dirty flags to the stages that need re-upload. */
export const DIRTY_FLAG_TO_STAGES: Record<string, readonly StageId[]> = {
  color: ['primaryGrade', 'secondaryGrade', 'displayOutput'],
  toneMapping: ['sceneAnalysis'],
  cdl: ['colorPipeline'],
  colorWheels: ['colorPipeline'],
  hsl: ['colorPipeline'],
  zebra: ['diagnostics'],
  channels: ['diagnostics'],
  background: ['compositing'],
  display: ['displayOutput'],
  clarity: ['spatialEffects'],
  sharpen: ['spatialEffectsPost'],
  falseColor: ['diagnostics'],
  curves: ['primaryGrade'],
  vibrance: ['secondaryGrade'],
  highlightsShadows: ['secondaryGrade'],
  inversion: ['displayOutput'],
  lut3d: ['colorPipeline'],
  gamutMapping: ['sceneAnalysis'],
  deinterlace: ['inputDecode'],
  filmEmulation: ['colorPipeline'],
  perspective: ['inputDecode'],
  linearize: ['linearize'],
  inlineLUT: ['primaryGrade'],
  outOfRange: ['sceneAnalysis'],
  channelSwizzle: ['inputDecode'],
  premult: ['inputDecode', 'compositing'],
  dither: ['diagnostics'],
  spherical: ['inputDecode'],
  colorPrimaries: [
    'primaryGrade',
    'secondaryGrade',
    'spatialEffects',
    'colorPipeline',
    'sceneAnalysis',
    'spatialEffectsPost',
    'displayOutput',
  ],
  contour: ['diagnostics'],
  fileLut3d: [
    'colorPipeline',
    'primaryGrade',
    'secondaryGrade',
    'spatialEffects',
    'sceneAnalysis',
    'spatialEffectsPost',
  ],
  displayLut3d: ['displayOutput'],
  // The OCIO float stage is WebGL-only (viewer.frag.glsl 7b'); the WebGPU
  // stage pipeline is feature-flagged off and has no OCIO stage yet.
  ocioLut3d: ['displayOutput'],
};

// ---------------------------------------------------------------------------
// Alignment helpers
// ---------------------------------------------------------------------------

/** Align an offset to the given alignment boundary. */
function align(offset: number, alignment: number): number {
  return Math.ceil(offset / alignment) * alignment;
}

// ---------------------------------------------------------------------------
// Uniform data packing
// ---------------------------------------------------------------------------

/**
 * Pack a float value into a buffer at the given byte offset.
 */
function packFloat(view: DataView, offset: number, value: number): number {
  const aligned = align(offset, 4);
  view.setFloat32(aligned, value, true);
  return aligned + 4;
}

/**
 * Pack a signed 32-bit integer into a buffer at the given byte offset.
 * Use for WGSL fields declared as `i32`.
 */
function packI32(view: DataView, offset: number, value: number): number {
  const aligned = align(offset, 4);
  view.setInt32(aligned, value, true);
  return aligned + 4;
}

/**
 * Pack an unsigned 32-bit integer into a buffer at the given byte offset.
 * Use for WGSL fields declared as `u32`.
 */
function packU32(view: DataView, offset: number, value: number): number {
  const aligned = align(offset, 4);
  view.setUint32(aligned, value, true);
  return aligned + 4;
}

/**
 * Pack a vec2f into a buffer at the given byte offset.
 */
function packVec2(view: DataView, offset: number, x: number, y: number): number {
  const aligned = align(offset, 8);
  view.setFloat32(aligned, x, true);
  view.setFloat32(aligned + 4, y, true);
  return aligned + 8;
}

/**
 * Pack a vec3f into a buffer at the given byte offset (aligned to 16).
 */
function packVec3(view: DataView, offset: number, x: number, y: number, z: number): number {
  const aligned = align(offset, 16);
  view.setFloat32(aligned, x, true);
  view.setFloat32(aligned + 4, y, true);
  view.setFloat32(aligned + 8, z, true);
  return aligned + 16; // vec3f takes 16 bytes due to alignment padding
}

/**
 * Pack a vec4f into a buffer at the given byte offset.
 */
function packVec4(view: DataView, offset: number, x: number, y: number, z: number, w: number): number {
  const aligned = align(offset, 16);
  view.setFloat32(aligned, x, true);
  view.setFloat32(aligned + 4, y, true);
  view.setFloat32(aligned + 8, z, true);
  view.setFloat32(aligned + 12, w, true);
  return aligned + 16;
}

/**
 * Pack a mat3x3f into a buffer (3 x vec4f with padding, per WGSL rules).
 * Each column is padded to 16 bytes.
 */
function packMat3(view: DataView, offset: number, mat: Float32Array): number {
  const aligned = align(offset, 16);
  // Column 0
  view.setFloat32(aligned, mat[0]!, true);
  view.setFloat32(aligned + 4, mat[1]!, true);
  view.setFloat32(aligned + 8, mat[2]!, true);
  view.setFloat32(aligned + 12, 0, true); // padding
  // Column 1
  view.setFloat32(aligned + 16, mat[3]!, true);
  view.setFloat32(aligned + 20, mat[4]!, true);
  view.setFloat32(aligned + 24, mat[5]!, true);
  view.setFloat32(aligned + 28, 0, true); // padding
  // Column 2
  view.setFloat32(aligned + 32, mat[6]!, true);
  view.setFloat32(aligned + 36, mat[7]!, true);
  view.setFloat32(aligned + 40, mat[8]!, true);
  view.setFloat32(aligned + 44, 0, true); // padding
  return aligned + 48;
}

const IDENTITY_MAT3 = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);

/**
 * Pack a common.wgsl `SourceGamutClamp` at `offset` (16-byte aligned).
 * Enabled when the input-primaries conversion ran and no File LUT replaced
 * it, mirroring the GLSL clampToSourceGamut condition.
 */
function packSourceGamutClamp(view: DataView, offset: number, state: Readonly<InternalShaderState>): void {
  const enabled = state.inputPrimariesEnabled && !state.fileLUT3DEnabled;
  packMat3(view, offset + SOURCE_GAMUT_CLAMP_OFFSETS.toWorking, enabled ? state.inputPrimariesMatrix : IDENTITY_MAT3);
  packMat3(view, offset + SOURCE_GAMUT_CLAMP_OFFSETS.toSource, enabled ? state.inputPrimariesInverse : IDENTITY_MAT3);
  packI32(view, offset + SOURCE_GAMUT_CLAMP_OFFSETS.enabled, enabled ? 1 : 0);
}

// ---------------------------------------------------------------------------
// Scene-analysis byte layout — pinned to scene_analysis.wgsl Uniforms struct.
//
// All fields are 4 bytes (i32 or f32) so byte offset = slot * 4. The named
// constants below MUST stay in sync with the WGSL `Uniforms` struct in
// src/render/webgpu/shaders/scene_analysis.wgsl. Tests reference these to
// pin the layout; bumping a slot here without bumping the WGSL counterpart
// will fail the regression test.
// ---------------------------------------------------------------------------

export const SCENE_ANALYSIS_OFFSETS = {
  outOfRange: 0,
  toneMappingEnabled: 4,
  toneMappingOperator: 8,
  hdrHeadroom: 12,
  tmReinhardWhitePoint: 16,
  _pad0: 20,
  tmFilmicExposureBias: 24,
  tmFilmicWhitePoint: 28,
  tmDragoBias: 32,
  tmDragoLwa: 36,
  tmDragoLmax: 40,
  tmDragoBrightness: 44,
  gamutMappingEnabled: 48,
  gamutMappingModeCode: 52,
  gamutSourceCode: 56,
  gamutTargetCode: 60,
  gamutHighlightEnabled: 64,
  sourcePrimariesApplied: 68,
  _pad2: 72,
  _pad3: 76,
  gamut: 80,
} as const;

// ---------------------------------------------------------------------------
// SourceGamutClamp — pinned to the struct in common.wgsl.
//   toWorking: mat3x3f (source -> BT.709), toSource: mat3x3f (BT.709 -> source),
//   enabled: i32, 3 x i32 padding. Stages that clamp negatives append it.
// ---------------------------------------------------------------------------

export const SOURCE_GAMUT_CLAMP_OFFSETS = {
  toWorking: 0,
  toSource: 48,
  enabled: 96,
} as const;

export const SOURCE_GAMUT_CLAMP_BYTE_SIZE = 112;

/** Total byte size of the scene-analysis uniform struct. */
export const SCENE_ANALYSIS_BYTE_SIZE = SCENE_ANALYSIS_OFFSETS.gamut + SOURCE_GAMUT_CLAMP_BYTE_SIZE;

/** Byte offsets of primary_grade.wgsl `Uniforms`. */
export const PRIMARY_GRADE_OFFSETS = {
  exposureRGB: 0,
  scaleRGB: 16,
  offsetRGB: 32,
  gammaRGB: 48,
  contrastRGB: 64,
  temperature: 80,
  tint: 84,
  brightness: 88,
  saturation: 92,
  inlineLUTEnabled: 96,
  inlineLUTChannels: 100,
  inlineLUTSize: 104,
  curvesEnabled: 108,
  gamut: 112,
} as const;

/** Byte offsets of secondary_grade.wgsl `Uniforms`. */
export const SECONDARY_GRADE_OFFSETS = {
  highlights: 0,
  shadows: 4,
  whites: 8,
  blacks: 12,
  vibrance: 16,
  vibranceSkinProtection: 20,
  hueRotationEnabled: 24,
  hueRotationMatrix: 32,
  gamut: 80,
} as const;

/** Byte offset of `gamut` in spatial_effects.wgsl / spatial_effects_post.wgsl `Uniforms`. */
export const SPATIAL_GAMUT_OFFSET = 16;

/** Byte offsets of display_output.wgsl `Uniforms`. */
export const DISPLAY_OUTPUT_OFFSETS = {
  outputPrimariesEnabled: 0,
  displayLUT3DEnabled: 4,
  displayTransferCode: 8,
  colorInversionEnabled: 12,
  displayGammaOverride: 16,
  displayBrightnessMultiplier: 20,
  displayCustomGamma: 24,
  displayLUT3DIntensity: 28,
  displayLUT3DSize: 32,
  outputEncoding: 36,
  displayLUT3DDomainMin: 48,
  displayLUT3DDomainMax: 64,
  outputPrimariesMatrix: 80,
  gammaRGB: 128,
} as const;

export const DISPLAY_OUTPUT_BYTE_SIZE = 144;

/** Byte offsets of input_decode.wgsl `Uniforms`. */
export const INPUT_DECODE_OFFSETS = {
  deinterlaceEnabled: 0,
  deinterlaceMethod: 4,
  deinterlaceFieldOrder: 8,
  perspectiveEnabled: 16,
  perspectiveQuality: 20,
  perspectiveInvH: 32,
  sphericalEnabled: 80,
  sphericalFov: 88,
  sphericalAspect: 92,
  sphericalYaw: 96,
  sphericalPitch: 100,
  channelSwizzle: 112,
  premultMode: 128,
  texelSize: 136,
} as const;

/** Byte offsets of color_pipeline.wgsl `Uniforms`. */
export const COLOR_PIPELINE_OFFSETS = {
  colorWheelsEnabled: 0,
  wheelLift: 16,
  wheelGamma: 32,
  wheelGain: 48,
  cdlEnabled: 64,
  cdlColorspace: 68,
  cdlSaturation: 72,
  cdlSlope: 80,
  cdlOffset: 96,
  cdlPower: 112,
  hslQualifierEnabled: 128,
  hslInvert: 132,
  hslMattePreview: 136,
  hslHueCenter: 144,
  hslHueWidth: 148,
  hslHueSoftness: 152,
  hslSatCenter: 156,
  hslSatWidth: 160,
  hslSatSoftness: 164,
  hslLumCenter: 168,
  hslLumWidth: 172,
  hslLumSoftness: 176,
  hslCorrHueShift: 180,
  hslCorrSatScale: 184,
  hslCorrLumScale: 188,
  filmEmulationEnabled: 192,
  filmIntensity: 200,
  filmSaturation: 204,
  filmGrainIntensity: 208,
  filmGrainSeed: 212,
  inputPrimariesEnabled: 224,
  inputPrimariesMatrix: 240,
  fileLUT3DEnabled: 288,
  fileLUT3DIntensity: 296,
  fileLUT3DSize: 300,
  fileLUT3DDomainMin: 304,
  fileLUT3DDomainMax: 320,
  lookLUT3DEnabled: 336,
  lookLUT3DIntensity: 344,
  lookLUT3DSize: 348,
  lookLUT3DDomainMin: 352,
  lookLUT3DDomainMax: 368,
} as const;

/** Byte offsets of diagnostics.wgsl `Uniforms`. */
export const DIAGNOSTICS_OFFSETS = {
  channelModeCode: 0,
  falseColorEnabled: 4,
  contourEnabled: 8,
  contourDesaturate: 12,
  ditherMode: 16,
  quantizeBits: 20,
  zebraEnabled: 24,
  zebraHighEnabled: 28,
  zebraLowEnabled: 32,
  zebraHighThreshold: 48,
  zebraLowThreshold: 52,
  zebraTime: 56,
  contourLevels: 60,
  contourLineColor: 64,
  resolution: 80,
  texelSize: 88,
} as const;

/** Apply `fn` to each channel of an RGB triple. */
function mapRGB(rgb: [number, number, number], fn: (v: number) => number): [number, number, number] {
  return [fn(rgb[0]), fn(rgb[1]), fn(rgb[2])];
}

/** Per-channel value from an optional RGB triple, else the scalar. */
function rgbOrScalar(rgb: readonly [number, number, number] | undefined, scalar: number): [number, number, number] {
  return rgb ? [rgb[0], rgb[1], rgb[2]] : [scalar, scalar, scalar];
}

// ---------------------------------------------------------------------------
// WebGPUStateUploader
// ---------------------------------------------------------------------------

export class WebGPUStateUploader {
  /** Cached per-stage GPU uniform buffers. */
  private buffers = new Map<StageId, WGPUBuffer>();

  /** Cached per-stage ArrayBuffers for CPU-side data assembly. */
  private cpuBuffers = new Map<StageId, ArrayBuffer>();

  /** LUT textures managed by the uploader. */
  private lutTextures = new Map<string, WGPUTexture>();

  /** Maximum uniform buffer size per stage (generous default). */
  private static readonly MAX_STAGE_BUFFER_SIZE = 512;

  /**
   * HDR headroom value used when packing the sceneAnalysis stage.
   *
   * `hdrHeadroom` lives in the per-stage `Uniforms` struct in
   * scene_analysis.wgsl but does not exist on InternalShaderState (it is
   * managed at the pipeline level — see WebGPUShaderPipeline.setGlobalHDRHeadroom).
   * Callers thread the runtime value in via setHDRHeadroom() so the WGSL
   * uniform has the correct value at upload time. Defaults to 1.0 (SDR).
   */
  private hdrHeadroom = 1.0;

  /**
   * Set the HDR headroom value used when packing the sceneAnalysis uniforms.
   * Mirrors the contract of WebGPUShaderPipeline.setGlobalHDRHeadroom:
   * non-finite values become 1.0; finite values are clamped to [1, 100].
   */
  setHDRHeadroom(headroom: number): void {
    if (!Number.isFinite(headroom)) {
      this.hdrHeadroom = 1.0;
      return;
    }
    this.hdrHeadroom = Math.min(100.0, Math.max(1.0, headroom));
  }

  /** Get the current HDR headroom value. */
  getHDRHeadroom(): number {
    return this.hdrHeadroom;
  }

  /**
   * Output encoding packed into the displayOutput stage (OUTPUT_ENCODING_*
   * in RenderConfig), the same contract as the GLSL `u_outputEncoding`.
   * Like hdrHeadroom it is a property of the output surface, not of
   * InternalShaderState, so the backend sets it from its canvas configuration.
   */
  private outputEncoding: OutputEncodingCode = OUTPUT_ENCODING_DISPLAY;

  setOutputEncoding(encoding: OutputEncodingCode): void {
    this.outputEncoding = encoding;
  }

  getOutputEncoding(): OutputEncodingCode {
    return this.outputEncoding;
  }

  /**
   * Size of the output surface in pixels, packed into the diagnostics stage
   * (the same contract as the GLSL `u_resolution`): zebra stripes are measured
   * in output pixels.
   */
  private resolution: [number, number] = [0, 0];

  setResolution(width: number, height: number): void {
    this.resolution = [width, height];
  }

  getResolution(): readonly [number, number] {
    return this.resolution;
  }

  /**
   * Upload uniform data for a specific stage.
   *
   * @param device - GPU device
   * @param stageId - Which pipeline stage to upload for
   * @param state - The current shader state
   * @returns The GPUBuffer containing the stage's uniforms
   */
  uploadStageUniforms(device: WGPUDevice, stageId: StageId, state: Readonly<InternalShaderState>): WGPUBuffer {
    const bufferSize = WebGPUStateUploader.MAX_STAGE_BUFFER_SIZE;

    // Ensure GPU buffer exists
    let gpuBuffer = this.buffers.get(stageId);
    if (!gpuBuffer) {
      gpuBuffer = device.createBuffer({
        size: bufferSize,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.buffers.set(stageId, gpuBuffer);
    }

    // Ensure CPU staging buffer exists
    let cpuBuffer = this.cpuBuffers.get(stageId);
    if (!cpuBuffer) {
      cpuBuffer = new ArrayBuffer(bufferSize);
      this.cpuBuffers.set(stageId, cpuBuffer);
    }

    // Pack data based on stage
    const view = new DataView(cpuBuffer);
    this.packStageData(view, stageId, state);

    // Upload to GPU — use Uint8Array to preserve raw bytes (mixed f32/i32/u32)
    device.queue.writeBuffer(gpuBuffer, 0, new Uint8Array(cpuBuffer));

    return gpuBuffer;
  }

  /**
   * Upload a 1D LUT texture (curves, false color, film, inline).
   */
  uploadLUT1D(
    device: WGPUDevice,
    key: string,
    data: Uint8Array | Float32Array,
    width: number,
    channels: number,
  ): WGPUTexture {
    // Destroy old texture if exists
    const existing = this.lutTextures.get(key);
    if (existing) {
      existing.destroy();
    }

    const isFloat = data instanceof Float32Array;
    const format = isFloat ? 'rgba32float' : 'rgba8unorm';
    const bytesPerPixel = isFloat ? 16 : 4;

    const texture = device.createTexture({
      size: { width, height: 1 },
      format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });

    // Pad data to RGBA if needed
    let uploadData: ArrayBufferView = data;
    if (channels < 4) {
      if (isFloat) {
        const rgba = new Float32Array(width * 4);
        for (let i = 0; i < width; i++) {
          for (let c = 0; c < channels; c++) {
            rgba[i * 4 + c] = (data as Float32Array)[i * channels + c]!;
          }
          rgba[i * 4 + 3] = 1.0;
        }
        uploadData = rgba;
      } else {
        const rgba = new Uint8Array(width * 4);
        for (let i = 0; i < width; i++) {
          for (let c = 0; c < channels; c++) {
            rgba[i * 4 + c] = (data as Uint8Array)[i * channels + c]!;
          }
          rgba[i * 4 + 3] = 255;
        }
        uploadData = rgba;
      }
    }

    device.queue.writeTexture(
      { texture },
      uploadData,
      { bytesPerRow: width * bytesPerPixel, rowsPerImage: 1 },
      { width, height: 1 },
    );

    this.lutTextures.set(key, texture);
    return texture;
  }

  /**
   * Upload a 3D LUT texture.
   */
  uploadLUT3D(device: WGPUDevice, key: string, data: Float32Array, size: number): WGPUTexture {
    const existing = this.lutTextures.get(key);
    if (existing) {
      existing.destroy();
    }

    // 3D LUTs are stored as a 2D texture atlas (size x size*size)
    const texture = device.createTexture({
      size: { width: size * size, height: size },
      format: 'rgba32float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });

    // Pack RGB data into RGBA
    const pixelCount = size * size * size;
    const rgba = new Float32Array(pixelCount * 4);
    for (let i = 0; i < pixelCount; i++) {
      rgba[i * 4] = data[i * 3]!;
      rgba[i * 4 + 1] = data[i * 3 + 1]!;
      rgba[i * 4 + 2] = data[i * 3 + 2]!;
      rgba[i * 4 + 3] = 1.0;
    }

    device.queue.writeTexture(
      { texture },
      rgba,
      { bytesPerRow: size * size * 16, rowsPerImage: size },
      { width: size * size, height: size },
    );

    this.lutTextures.set(key, texture);
    return texture;
  }

  /** Get a cached LUT texture by key. */
  getLUTTexture(key: string): WGPUTexture | null {
    return this.lutTextures.get(key) ?? null;
  }

  /** Release all GPU resources. */
  dispose(): void {
    for (const buf of this.buffers.values()) {
      buf.destroy();
    }
    this.buffers.clear();
    this.cpuBuffers.clear();

    for (const tex of this.lutTextures.values()) {
      tex.destroy();
    }
    this.lutTextures.clear();
  }

  // ─── Private: Stage data packing ─────────────────────────────────────

  private packStageData(view: DataView, stageId: StageId, state: Readonly<InternalShaderState>): void {
    // Zero out buffer first
    for (let i = 0; i < view.byteLength; i += 4) {
      view.setUint32(i, 0, true);
    }

    switch (stageId) {
      case 'inputDecode':
        this.packInputDecode(view, state);
        break;
      case 'linearize':
        this.packLinearize(view, state);
        break;
      case 'primaryGrade':
        this.packPrimaryGrade(view, state);
        break;
      case 'secondaryGrade':
        this.packSecondaryGrade(view, state);
        break;
      case 'spatialEffects':
        this.packSpatialEffects(view, state);
        break;
      case 'colorPipeline':
        this.packColorPipeline(view, state);
        break;
      case 'sceneAnalysis':
        this.packSceneAnalysis(view, state);
        break;
      case 'spatialEffectsPost':
        this.packSpatialEffectsPost(view, state);
        break;
      case 'displayOutput':
        this.packDisplayOutput(view, state);
        break;
      case 'diagnostics':
        this.packDiagnostics(view, state);
        break;
      case 'compositing':
        this.packCompositing(view, state);
        break;
    }
  }

  // Layout MUST match input_decode.wgsl Uniforms (INPUT_DECODE_OFFSETS).
  private packInputDecode(view: DataView, state: Readonly<InternalShaderState>): void {
    const o = INPUT_DECODE_OFFSETS;
    packI32(view, o.deinterlaceEnabled, state.deinterlaceEnabled ? 1 : 0);
    packI32(view, o.deinterlaceMethod, state.deinterlaceMethod);
    packI32(view, o.deinterlaceFieldOrder, state.deinterlaceFieldOrder);
    packI32(view, o.perspectiveEnabled, state.perspectiveEnabled ? 1 : 0);
    packI32(view, o.perspectiveQuality, state.perspectiveQuality);
    packMat3(view, o.perspectiveInvH, state.perspectiveInvH);
    packI32(view, o.sphericalEnabled, state.sphericalEnabled ? 1 : 0);
    packFloat(view, o.sphericalFov, state.sphericalFov);
    packFloat(view, o.sphericalAspect, state.sphericalAspect);
    packFloat(view, o.sphericalYaw, state.sphericalYaw);
    packFloat(view, o.sphericalPitch, state.sphericalPitch);
    state.channelSwizzle.forEach((source, i) => packI32(view, o.channelSwizzle + i * 4, source));
    packI32(view, o.premultMode, state.premultMode);
    packVec2(view, o.texelSize, state.texelSize[0], state.texelSize[1]);
  }

  // WGSL struct: logType: i32, sRGB2linear: i32, rec709ToLinear: i32, fileGamma: f32,
  //   inputTransfer: i32, alphaType: i32
  private packLinearize(view: DataView, state: Readonly<InternalShaderState>): void {
    let off = 0;
    off = packI32(view, off, state.linearizeLogType);
    off = packI32(view, off, state.linearizeSRGB2linear ? 1 : 0);
    off = packI32(view, off, state.linearizeRec709ToLinear ? 1 : 0);
    off = packFloat(view, off, state.linearizeFileGamma);
    off = packI32(view, off, state.linearizeInputTransfer);
    packI32(view, off, state.linearizeAlphaType);
  }

  // Layout MUST match primary_grade.wgsl Uniforms (PRIMARY_GRADE_OFFSETS).
  // Per-channel values follow the WebGL ShaderUniformUploader.
  private packPrimaryGrade(view: DataView, state: Readonly<InternalShaderState>): void {
    const ca = state.colorAdjustments;
    const o = PRIMARY_GRADE_OFFSETS;
    const exposure = mapRGB(rgbOrScalar(ca.exposureRGB, ca.exposure), (v) => (Number.isFinite(v) ? v : 0));
    const gamma = mapRGB(rgbOrScalar(ca.gammaRGB, ca.gamma), (v) => (v <= 0 ? 1e-4 : v));
    const contrast = rgbOrScalar(ca.contrastRGB, ca.contrast);
    const scale = rgbOrScalar(ca.scaleRGB, ca.scale ?? 1);
    const offset = rgbOrScalar(ca.offsetRGB, ca.offset ?? 0);
    packVec4(view, o.exposureRGB, exposure[0], exposure[1], exposure[2], 0);
    packVec4(view, o.scaleRGB, scale[0], scale[1], scale[2], 0);
    packVec4(view, o.offsetRGB, offset[0], offset[1], offset[2], 0);
    packVec4(view, o.gammaRGB, gamma[0], gamma[1], gamma[2], 0);
    packVec4(view, o.contrastRGB, contrast[0], contrast[1], contrast[2], 0);
    packFloat(view, o.temperature, ca.temperature);
    packFloat(view, o.tint, ca.tint);
    packFloat(view, o.brightness, ca.brightness);
    packFloat(view, o.saturation, ca.saturation);
    packI32(view, o.inlineLUTEnabled, state.inlineLUTEnabled ? 1 : 0);
    packI32(view, o.inlineLUTChannels, state.inlineLUTChannels);
    packFloat(view, o.inlineLUTSize, state.inlineLUTSize);
    packI32(view, o.curvesEnabled, state.curvesEnabled ? 1 : 0);
    packSourceGamutClamp(view, o.gamut, state);
  }

  // Layout MUST match secondary_grade.wgsl Uniforms (SECONDARY_GRADE_OFFSETS).
  // The WGSL stage has no enable flags, so disabled effects pack as 0.
  private packSecondaryGrade(view: DataView, state: Readonly<InternalShaderState>): void {
    const o = SECONDARY_GRADE_OFFSETS;
    const hs = state.hsEnabled;
    packFloat(view, o.highlights, hs ? state.highlightsValue : 0);
    packFloat(view, o.shadows, hs ? state.shadowsValue : 0);
    packFloat(view, o.whites, hs ? state.whitesValue : 0);
    packFloat(view, o.blacks, hs ? state.blacksValue : 0);
    packFloat(view, o.vibrance, state.vibranceEnabled ? state.vibranceValue : 0);
    packI32(view, o.vibranceSkinProtection, state.vibranceSkinProtection ? 1 : 0);
    const hueDegrees = state.colorAdjustments.hueRotation;
    const hueEnabled = !isIdentityHueRotation(hueDegrees);
    packI32(view, o.hueRotationEnabled, hueEnabled ? 1 : 0);
    packMat3(view, o.hueRotationMatrix, hueEnabled ? getHueRotationMatrix(hueDegrees) : IDENTITY_MAT3);
    packSourceGamutClamp(view, o.gamut, state);
  }

  // WGSL struct: clarityEnabled: u32, clarityValue: f32, texelSize: vec2f,
  //   gamut: SourceGamutClamp (at SPATIAL_GAMUT_OFFSET)
  private packSpatialEffects(view: DataView, state: Readonly<InternalShaderState>): void {
    let off = 0;
    off = packU32(view, off, state.clarityEnabled ? 1 : 0);
    off = packFloat(view, off, state.clarityValue);
    packVec2(view, off, state.texelSize[0], state.texelSize[1]);
    packSourceGamutClamp(view, SPATIAL_GAMUT_OFFSET, state);
  }

  // Layout MUST match color_pipeline.wgsl Uniforms (COLOR_PIPELINE_OFFSETS).
  // `lut3D*` in the state is the Look LUT of the shader. Curves are applied by
  // primaryGrade, so this stage has no field for them.
  private packColorPipeline(view: DataView, state: Readonly<InternalShaderState>): void {
    const o = COLOR_PIPELINE_OFFSETS;
    packI32(view, o.colorWheelsEnabled, state.colorWheelsEnabled ? 1 : 0);
    packVec4(view, o.wheelLift, state.wheelLift[0], state.wheelLift[1], state.wheelLift[2], state.wheelLift[3]);
    packVec4(view, o.wheelGamma, state.wheelGamma[0], state.wheelGamma[1], state.wheelGamma[2], state.wheelGamma[3]);
    packVec4(view, o.wheelGain, state.wheelGain[0], state.wheelGain[1], state.wheelGain[2], state.wheelGain[3]);
    packI32(view, o.cdlEnabled, state.cdlEnabled ? 1 : 0);
    packI32(view, o.cdlColorspace, state.cdlColorspace);
    packFloat(view, o.cdlSaturation, state.cdlSaturation);
    packVec4(view, o.cdlSlope, state.cdlSlope[0], state.cdlSlope[1], state.cdlSlope[2], 0);
    packVec4(view, o.cdlOffset, state.cdlOffset[0], state.cdlOffset[1], state.cdlOffset[2], 0);
    packVec4(view, o.cdlPower, state.cdlPower[0], state.cdlPower[1], state.cdlPower[2], 0);
    packI32(view, o.hslQualifierEnabled, state.hslQualifierEnabled ? 1 : 0);
    packI32(view, o.hslInvert, state.hslInvert ? 1 : 0);
    packI32(view, o.hslMattePreview, state.hslMattePreview ? 1 : 0);
    packFloat(view, o.hslHueCenter, state.hslHueCenter);
    packFloat(view, o.hslHueWidth, state.hslHueWidth);
    packFloat(view, o.hslHueSoftness, state.hslHueSoftness);
    packFloat(view, o.hslSatCenter, state.hslSatCenter);
    packFloat(view, o.hslSatWidth, state.hslSatWidth);
    packFloat(view, o.hslSatSoftness, state.hslSatSoftness);
    packFloat(view, o.hslLumCenter, state.hslLumCenter);
    packFloat(view, o.hslLumWidth, state.hslLumWidth);
    packFloat(view, o.hslLumSoftness, state.hslLumSoftness);
    packFloat(view, o.hslCorrHueShift, state.hslCorrHueShift);
    packFloat(view, o.hslCorrSatScale, state.hslCorrSatScale);
    packFloat(view, o.hslCorrLumScale, state.hslCorrLumScale);
    packI32(view, o.filmEmulationEnabled, state.filmEnabled ? 1 : 0);
    packFloat(view, o.filmIntensity, state.filmIntensity);
    packFloat(view, o.filmSaturation, state.filmSaturation);
    packFloat(view, o.filmGrainIntensity, state.filmGrainIntensity);
    packFloat(view, o.filmGrainSeed, state.filmGrainSeed);
    packI32(view, o.inputPrimariesEnabled, state.inputPrimariesEnabled ? 1 : 0);
    packMat3(view, o.inputPrimariesMatrix, state.inputPrimariesMatrix);
    packI32(view, o.fileLUT3DEnabled, state.fileLUT3DEnabled ? 1 : 0);
    packFloat(view, o.fileLUT3DIntensity, state.fileLUT3DIntensity);
    packFloat(view, o.fileLUT3DSize, state.fileLUT3DSize);
    packVec4(
      view,
      o.fileLUT3DDomainMin,
      state.fileLUT3DDomainMin[0],
      state.fileLUT3DDomainMin[1],
      state.fileLUT3DDomainMin[2],
      0,
    );
    packVec4(
      view,
      o.fileLUT3DDomainMax,
      state.fileLUT3DDomainMax[0],
      state.fileLUT3DDomainMax[1],
      state.fileLUT3DDomainMax[2],
      0,
    );
    packI32(view, o.lookLUT3DEnabled, state.lut3DEnabled ? 1 : 0);
    packFloat(view, o.lookLUT3DIntensity, state.lut3DIntensity);
    packFloat(view, o.lookLUT3DSize, state.lut3DSize);
    packVec4(
      view,
      o.lookLUT3DDomainMin,
      state.lookLUT3DDomainMin[0],
      state.lookLUT3DDomainMin[1],
      state.lookLUT3DDomainMin[2],
      0,
    );
    packVec4(
      view,
      o.lookLUT3DDomainMax,
      state.lookLUT3DDomainMax[0],
      state.lookLUT3DDomainMax[1],
      state.lookLUT3DDomainMax[2],
      0,
    );
  }

  // Layout MUST match scene_analysis.wgsl Uniforms struct exactly:
  //   outOfRange: i32, toneMappingEnabled: i32, toneMappingOperator: i32,
  //   hdrHeadroom: f32, tmReinhardWhitePoint: f32, _pad0: f32,
  //   tmFilmicExposureBias: f32, tmFilmicWhitePoint: f32,
  //   tmDragoBias: f32, tmDragoLwa: f32, tmDragoLmax: f32, tmDragoBrightness: f32,
  //   gamutMappingEnabled: i32, gamutMappingModeCode: i32, gamutSourceCode: i32,
  //   gamutTargetCode: i32, gamutHighlightEnabled: i32, sourcePrimariesApplied: i32,
  //   _pad2: i32, _pad3: i32, gamut: SourceGamutClamp
  //
  // Named offsets are exported as SCENE_ANALYSIS_OFFSETS — pinned by tests.
  // hdrHeadroom is sourced from this.hdrHeadroom because it is not a member
  // of InternalShaderState — see setHDRHeadroom() above.
  private packSceneAnalysis(view: DataView, state: Readonly<InternalShaderState>): void {
    const tm = state.toneMappingState;
    // Convert string operator to int code; force 0 when disabled so the
    // shader can dispatch on the operator alone (matches WebGL ShaderUniformUploader).
    const operatorCode = tm.enabled ? TONE_MAPPING_OPERATOR_CODES[tm.operator] : 0;
    let off = 0;
    off = packI32(view, off, state.outOfRange);
    off = packI32(view, off, tm.enabled ? 1 : 0);
    off = packI32(view, off, operatorCode);
    off = packFloat(view, off, this.hdrHeadroom);
    off = packFloat(view, off, tm.reinhardWhitePoint ?? 4.0);
    off = packFloat(view, off, 0); // _pad0
    off = packFloat(view, off, tm.filmicExposureBias ?? 2.0);
    off = packFloat(view, off, tm.filmicWhitePoint ?? 11.2);
    off = packFloat(view, off, tm.dragoBias ?? 0.85);
    off = packFloat(view, off, tm.dragoLwa ?? 0.2);
    off = packFloat(view, off, tm.dragoLmax ?? 1.5);
    off = packFloat(view, off, tm.dragoBrightness ?? DEFAULT_DRAGO_BRIGHTNESS);
    off = packI32(view, off, state.gamutMappingEnabled ? 1 : 0);
    off = packI32(view, off, state.gamutMappingModeCode);
    off = packI32(view, off, state.gamutSourceCode);
    off = packI32(view, off, state.gamutTargetCode);
    off = packI32(view, off, state.gamutHighlightEnabled ? 1 : 0);
    off = packI32(view, off, state.inputPrimariesEnabled || state.fileLUT3DEnabled ? 1 : 0); // sourcePrimariesApplied
    off = packI32(view, off, 0); // _pad2
    packI32(view, off, 0); // _pad3
    packSourceGamutClamp(view, SCENE_ANALYSIS_OFFSETS.gamut, state);
  }

  // WGSL struct: sharpenEnabled: u32, sharpenAmount: f32, texelSize: vec2f,
  //   gamut: SourceGamutClamp (at SPATIAL_GAMUT_OFFSET)
  private packSpatialEffectsPost(view: DataView, state: Readonly<InternalShaderState>): void {
    let off = 0;
    off = packU32(view, off, state.sharpenEnabled ? 1 : 0);
    off = packFloat(view, off, state.sharpenAmount);
    packVec2(view, off, state.texelSize[0], state.texelSize[1]);
    packSourceGamutClamp(view, SPATIAL_GAMUT_OFFSET, state);
  }

  // Layout MUST match display_output.wgsl Uniforms (DISPLAY_OUTPUT_OFFSETS).
  // outputEncoding comes from setOutputEncoding() (surface property); the
  // creative per-channel gamma (GLSL step 8b) is applied here, after 8a.
  private packDisplayOutput(view: DataView, state: Readonly<InternalShaderState>): void {
    const o = DISPLAY_OUTPUT_OFFSETS;
    const ca = state.colorAdjustments;
    const gamma = mapRGB(rgbOrScalar(ca.gammaRGB, ca.gamma), (v) => (v <= 0 ? 1e-4 : v));
    packI32(view, o.outputPrimariesEnabled, state.outputPrimariesEnabled ? 1 : 0);
    packI32(view, o.displayLUT3DEnabled, state.displayLUT3DEnabled ? 1 : 0);
    packI32(view, o.displayTransferCode, state.displayTransferCode);
    packI32(view, o.colorInversionEnabled, state.colorInversionEnabled ? 1 : 0);
    packFloat(view, o.displayGammaOverride, state.displayGammaOverride);
    packFloat(view, o.displayBrightnessMultiplier, state.displayBrightnessMultiplier);
    packFloat(view, o.displayCustomGamma, state.displayCustomGamma);
    packFloat(view, o.displayLUT3DIntensity, state.displayLUT3DIntensity);
    packFloat(view, o.displayLUT3DSize, state.displayLUT3DSize);
    packI32(view, o.outputEncoding, this.outputEncoding);
    const dMin = state.displayLUT3DDomainMin;
    const dMax = state.displayLUT3DDomainMax;
    packVec3(view, o.displayLUT3DDomainMin, dMin[0], dMin[1], dMin[2]);
    packVec3(view, o.displayLUT3DDomainMax, dMax[0], dMax[1], dMax[2]);
    packMat3(view, o.outputPrimariesMatrix, state.outputPrimariesMatrix);
    packVec4(view, o.gammaRGB, gamma[0], gamma[1], gamma[2], 0);
  }

  // Layout MUST match diagnostics.wgsl Uniforms (DIAGNOSTICS_OFFSETS).
  // resolution comes from setResolution() (a property of the output surface).
  private packDiagnostics(view: DataView, state: Readonly<InternalShaderState>): void {
    const o = DIAGNOSTICS_OFFSETS;
    packI32(view, o.channelModeCode, state.channelModeCode);
    packI32(view, o.falseColorEnabled, state.falseColorEnabled ? 1 : 0);
    packI32(view, o.contourEnabled, state.contourEnabled ? 1 : 0);
    packI32(view, o.contourDesaturate, state.contourDesaturate ? 1 : 0);
    packI32(view, o.ditherMode, state.ditherMode);
    packI32(view, o.quantizeBits, state.quantizeBits);
    packI32(view, o.zebraEnabled, state.zebraEnabled ? 1 : 0);
    packI32(view, o.zebraHighEnabled, state.zebraHighEnabled ? 1 : 0);
    packI32(view, o.zebraLowEnabled, state.zebraLowEnabled ? 1 : 0);
    packFloat(view, o.zebraHighThreshold, state.zebraHighThreshold);
    packFloat(view, o.zebraLowThreshold, state.zebraLowThreshold);
    packFloat(view, o.zebraTime, state.zebraTime);
    packFloat(view, o.contourLevels, state.contourLevels);
    packVec3(view, o.contourLineColor, state.contourLineColor[0], state.contourLineColor[1], state.contourLineColor[2]);
    packVec2(view, o.resolution, this.resolution[0], this.resolution[1]);
    packVec2(view, o.texelSize, state.texelSize[0], state.texelSize[1]);
  }

  // WGSL struct: premultMode: u32, bgPatternCode: u32, bgCheckerSize: f32,
  //   _pad0: f32, bgColor1: vec4f, bgColor2: vec4f
  private packCompositing(view: DataView, state: Readonly<InternalShaderState>): void {
    let off = 0;
    off = packU32(view, off, state.premultMode);
    off = packU32(view, off, state.bgPatternCode);
    off = packFloat(view, off, state.bgCheckerSize);
    off = packFloat(view, off, 0); // padding
    off = packVec3(view, off, state.bgColor1[0], state.bgColor1[1], state.bgColor1[2]);
    packVec3(view, off, state.bgColor2[0], state.bgColor2[1], state.bgColor2[2]);
  }
}
