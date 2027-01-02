/**
 * LuminanceVisualization - Advanced luminance visualization modes
 *
 * Provides multiple luminance analysis modes:
 * - HSV Visualization: Maps luminance to HSV color wheel for perceptual analysis
 * - Random Colorization: Assigns distinct random colors to luminance bands
 * - Contour Visualization: Renders iso-luminance contour lines
 * - Log2: Shows every stop of a chosen range with the same step in brightness
 * - False Color: Delegates to existing FalseColor component
 *
 * Rec. 709 luminance coefficients: R=0.2126, G=0.7152, B=0.0722
 */

import { EventEmitter, type EventMap } from '../../utils/EventEmitter';
import { type FalseColor } from './FalseColor';
import { clamp } from '../../utils/math';
import { luminanceRec709 } from '../../color/ColorProcessingFacade';

export type LuminanceVisMode = 'off' | 'false-color' | 'hsv' | 'random-color' | 'contour' | 'log2';

export interface LuminanceVisState {
  mode: LuminanceVisMode;
  falseColorPreset: 'standard' | 'arri' | 'red' | 'custom';
  randomBandCount: number; // 4-64, default 16
  randomSeed: number; // default 42
  contourLevels: number; // 2-50, default 10
  contourDesaturate: boolean; // default true
  contourLineColor: [number, number, number]; // RGB, default [255, 255, 255]
  log2Min: number; // log2 of the value shown as black, default -10
  log2Max: number; // log2 of the value shown as white, default 4
}

export interface LuminanceVisEvents extends EventMap {
  stateChanged: LuminanceVisState;
  modeChanged: LuminanceVisMode;
}

export const DEFAULT_LUMINANCE_VIS_STATE: LuminanceVisState = {
  mode: 'off',
  falseColorPreset: 'standard',
  randomBandCount: 16,
  randomSeed: 42,
  contourLevels: 10,
  contourDesaturate: true,
  contourLineColor: [255, 255, 255],
  log2Min: -10,
  log2Max: 4,
};

/** Limits of the log2 view: the smallest half-float value and its largest one. */
export const LOG2_VIEW_LIMITS = { min: -24, max: 16 };

/** The range of the log2 view is at least this many stops wide. */
const LOG2_MIN_WIDTH = 1;

/** Linear light of each 8-bit sRGB code. */
export const SRGB_TO_LINEAR = Float32Array.from({ length: 256 }, (_, code) => {
  const x = code / 255;
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
});

/**
 * Range for the log2 view that fits an image: 0.5% of its color values are
 * darker and 0.1% are brighter. Zero, negative and invalid values do not count.
 *
 * @param pixels RGBA, linear light as floats or 8-bit sRGB codes
 * @returns log2 of the limits, or null when the image has no positive values
 */
export function findLog2Range(pixels: Float32Array | Uint8ClampedArray): [number, number] | null {
  const BINS_PER_STOP = 32;
  const { min, max } = LOG2_VIEW_LIMITS;
  const bins = new Uint32Array((max - min) * BINS_PER_STOP);
  const isLinear = pixels instanceof Float32Array;
  let total = 0;
  for (let i = 0; i < pixels.length; i++) {
    if (i % 4 === 3) continue;
    const stored = pixels[i] ?? 0;
    const value = isLinear ? stored : (SRGB_TO_LINEAR[stored] ?? 0);
    if (!(value > 0) || value === Infinity) continue;
    const bin = Math.floor((Math.log2(value) - min) * BINS_PER_STOP);
    const at = clamp(bin, 0, bins.length - 1);
    bins[at] = (bins[at] ?? 0) + 1;
    total++;
  }
  if (total === 0) return null;

  /** Edge of the first bin, counted from one end, at which `share` of the values is passed. */
  const passed = (share: number, fromTop: boolean): number => {
    let seen = 0;
    for (let n = 0; n < bins.length; n++) {
      seen += bins[fromTop ? bins.length - 1 - n : n] ?? 0;
      if (seen > total * share) return fromTop ? max - n / BINS_PER_STOP : min + n / BINS_PER_STOP;
    }
    return fromTop ? min : max;
  };
  const roundToTenth = (stops: number): number => Math.round(stops * 10) / 10; // as the sliders step
  return [roundToTenth(passed(0.005, false)), roundToTenth(passed(0.001, true))];
}

// Mode cycle order
const MODE_CYCLE: LuminanceVisMode[] = ['off', 'false-color', 'hsv', 'random-color', 'contour', 'log2'];

/**
 * Convert HSV to RGB.
 * @param h Hue in [0, 360)
 * @param s Saturation in [0, 1]
 * @param v Value in [0, 1]
 * @returns [r, g, b] each in [0, 1]
 */
export function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const hSector = (h / 60) % 6;
  const c = v * s;
  const x = c * (1 - Math.abs((hSector % 2) - 1));
  const m = v - c;

  let r: number, g: number, b: number;
  if (hSector < 1) {
    r = c;
    g = x;
    b = 0;
  } else if (hSector < 2) {
    r = x;
    g = c;
    b = 0;
  } else if (hSector < 3) {
    r = 0;
    g = c;
    b = x;
  } else if (hSector < 4) {
    r = 0;
    g = x;
    b = c;
  } else if (hSector < 5) {
    r = x;
    g = 0;
    b = c;
  } else {
    r = c;
    g = 0;
    b = x;
  }

  return [r + m, g + m, b + m];
}

/**
 * Build a pre-computed HSV LUT (256 entries mapping luminance 0-255 to RGB)
 * Luminance 0 -> hue 0 (red), luminance 0.5 -> hue 180 (cyan), luminance 1.0 -> hue 300 (magenta)
 */
function buildHsvLUT(): Uint8Array {
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const lum = i / 255;
    const hue = Math.min(lum, 1.0) * 300; // 0 to 300 degrees
    const [r, g, b] = hsvToRgb(hue, 1.0, 1.0);
    lut[i * 3] = Math.round(r * 255);
    lut[i * 3 + 1] = Math.round(g * 255);
    lut[i * 3 + 2] = Math.round(b * 255);
  }
  return lut;
}

/**
 * Build a random color palette using a seeded PRNG (mulberry32).
 * @param bandCount Number of bands (4-64)
 * @param seed Seed for deterministic output
 */
export function buildRandomPalette(bandCount: number, seed: number): Uint8Array {
  const lut = new Uint8Array(bandCount * 3);
  let s = seed | 0;

  function rand(): number {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  for (let i = 0; i < bandCount; i++) {
    lut[i * 3] = Math.round(rand() * 255);
    lut[i * 3 + 1] = Math.round(rand() * 255);
    lut[i * 3 + 2] = Math.round(rand() * 255);
  }
  return lut;
}

export class LuminanceVisualization extends EventEmitter<LuminanceVisEvents> {
  private state: LuminanceVisState;
  private falseColor: FalseColor;
  private hsvLUT: Uint8Array;
  private randomLUT: Uint8Array;
  private randomLUT256: Uint8Array | null = null;

  constructor(falseColor: FalseColor) {
    super();
    this.falseColor = falseColor;
    this.state = { ...DEFAULT_LUMINANCE_VIS_STATE };

    // Pre-compute LUTs
    this.hsvLUT = buildHsvLUT();
    this.randomLUT = buildRandomPalette(this.state.randomBandCount, this.state.randomSeed);
  }

  /** Get the pre-computed HSV LUT (256*3 Uint8Array) for GPU upload. */
  getHsvLUT(): Uint8Array {
    return this.hsvLUT;
  }

  /** Get the pre-computed random palette (bandCount*3 Uint8Array) for GPU upload. */
  getRandomLUT(): Uint8Array {
    return this.randomLUT;
  }

  /**
   * Expand the random palette to a 256-entry LUT for GPU upload.
   * Maps each luminance index [0-255] to its band color.
   * Result is cached and invalidated when bandCount or seed changes.
   */
  buildRandomLUT256(): Uint8Array {
    if (this.randomLUT256) return this.randomLUT256;
    const lut = new Uint8Array(256 * 3);
    const bandCount = this.state.randomBandCount;
    const palette = this.randomLUT;
    for (let i = 0; i < 256; i++) {
      const lum = i / 255;
      const band = Math.min(Math.floor(lum * bandCount), bandCount - 1);
      lut[i * 3] = palette[band * 3]!;
      lut[i * 3 + 1] = palette[band * 3 + 1]!;
      lut[i * 3 + 2] = palette[band * 3 + 2]!;
    }
    this.randomLUT256 = lut;
    return lut;
  }

  // --- Mode control ---

  setMode(mode: LuminanceVisMode): void {
    if (this.state.mode === mode) return;
    this.state.mode = mode;

    // Sync FalseColor enabled state
    if (mode === 'false-color') {
      if (!this.falseColor.isEnabled()) {
        this.falseColor.enable();
      }
    } else {
      if (this.falseColor.isEnabled()) {
        this.falseColor.disable();
      }
    }

    this.emit('modeChanged', mode);
    this.emit('stateChanged', this.getState());
  }

  getMode(): LuminanceVisMode {
    return this.state.mode;
  }

  cycleMode(): void {
    const currentIndex = MODE_CYCLE.indexOf(this.state.mode);
    const nextIndex = (currentIndex + 1) % MODE_CYCLE.length;
    this.setMode(MODE_CYCLE[nextIndex]!);
  }

  // --- Random color settings ---

  setRandomBandCount(count: number): void {
    const clamped = clamp(Math.round(count), 4, 64);
    if (this.state.randomBandCount === clamped) return;
    this.state.randomBandCount = clamped;
    this.randomLUT = buildRandomPalette(clamped, this.state.randomSeed);
    this.randomLUT256 = null;
    this.emit('stateChanged', this.getState());
  }

  reseedRandom(): void {
    this.state.randomSeed = Math.floor(Math.random() * 2147483647);
    this.randomLUT = buildRandomPalette(this.state.randomBandCount, this.state.randomSeed);
    this.randomLUT256 = null;
    this.emit('stateChanged', this.getState());
  }

  // --- Contour settings ---

  setContourLevels(levels: number): void {
    const clamped = clamp(Math.round(levels), 2, 50);
    if (this.state.contourLevels === clamped) return;
    this.state.contourLevels = clamped;
    this.emit('stateChanged', this.getState());
  }

  setContourDesaturate(enabled: boolean): void {
    if (this.state.contourDesaturate === enabled) return;
    this.state.contourDesaturate = enabled;
    this.emit('stateChanged', this.getState());
  }

  setContourLineColor(color: [number, number, number]): void {
    this.state.contourLineColor = [...color] as [number, number, number];
    this.emit('stateChanged', this.getState());
  }

  // --- Log2 settings ---

  /**
   * Set the values shown as black and white, as log2 (0 is the value 1, 1 is 2, -1 is 0.5).
   * The range stays at least one stop wide: the limit that was not changed gives way.
   */
  setLog2Range(min: number, max: number): void {
    const limits = LOG2_VIEW_LIMITS;
    const maxChanged = max !== this.state.log2Max;
    let newMin = clamp(min, limits.min, limits.max - LOG2_MIN_WIDTH);
    let newMax = clamp(max, limits.min + LOG2_MIN_WIDTH, limits.max);
    if (newMax - newMin < LOG2_MIN_WIDTH) {
      if (maxChanged) newMin = newMax - LOG2_MIN_WIDTH;
      else newMax = newMin + LOG2_MIN_WIDTH;
    }
    if (newMin === this.state.log2Min && newMax === this.state.log2Max) return;
    this.state.log2Min = newMin;
    this.state.log2Max = newMax;
    this.emit('stateChanged', this.getState());
  }

  // --- Apply visualization ---

  apply(imageData: ImageData): void {
    switch (this.state.mode) {
      case 'off':
        return;
      case 'false-color':
        this.falseColor.apply(imageData);
        return;
      case 'hsv':
        this.applyHSV(imageData);
        return;
      case 'random-color':
        this.applyRandomColorization(imageData);
        return;
      case 'contour':
        this.applyContour(imageData);
        return;
      case 'log2':
        this.applyLog2(imageData);
        return;
    }
  }

  private applyHSV(imageData: ImageData): void {
    const data = imageData.data;
    const len = data.length;
    const lut = this.hsvLUT;

    for (let i = 0; i < len; i += 4) {
      const r = data[i]!;
      const g = data[i + 1]!;
      const b = data[i + 2]!;
      const lum = Math.round(luminanceRec709(r, g, b));
      const lutIdx = clamp(lum, 0, 255) * 3;

      data[i] = lut[lutIdx]!;
      data[i + 1] = lut[lutIdx + 1]!;
      data[i + 2] = lut[lutIdx + 2]!;
      // Alpha unchanged
    }
  }

  private applyRandomColorization(imageData: ImageData): void {
    const data = imageData.data;
    const len = data.length;
    const bandCount = this.state.randomBandCount;
    const palette = this.randomLUT;

    for (let i = 0; i < len; i += 4) {
      const r = data[i]!;
      const g = data[i + 1]!;
      const b = data[i + 2]!;
      const lum = luminanceRec709(r, g, b) / 255;
      const band = Math.min(Math.floor(lum * bandCount), bandCount - 1);

      data[i] = palette[band * 3]!;
      data[i + 1] = palette[band * 3 + 1]!;
      data[i + 2] = palette[band * 3 + 2]!;
      // Alpha unchanged
    }
  }

  private applyContour(imageData: ImageData): void {
    const { data, width, height } = imageData;
    const levels = this.state.contourLevels;
    const desaturate = this.state.contourDesaturate;
    const lineColor = this.state.contourLineColor;

    // Pre-compute luminance for all pixels
    const lum = new Float32Array(width * height);
    for (let i = 0; i < width * height; i++) {
      const idx = i * 4;
      lum[i] = luminanceRec709(data[idx]!, data[idx + 1]!, data[idx + 2]!) / 255;
    }

    // Quantize function
    const quantize = (v: number) => Math.floor(v * levels) / levels;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        const idx = i * 4;
        const qC = quantize(lum[i]!);

        let isContour = false;
        if (x > 0 && quantize(lum[i - 1]!) !== qC) isContour = true;
        if (x < width - 1 && quantize(lum[i + 1]!) !== qC) isContour = true;
        if (y > 0 && quantize(lum[i - width]!) !== qC) isContour = true;
        if (y < height - 1 && quantize(lum[i + width]!) !== qC) isContour = true;

        if (desaturate && !isContour) {
          const l = lum[i]! * 255;
          data[idx] = Math.round((data[idx]! + l) / 2);
          data[idx + 1] = Math.round((data[idx + 1]! + l) / 2);
          data[idx + 2] = Math.round((data[idx + 2]! + l) / 2);
        }

        if (isContour) {
          data[idx] = lineColor[0];
          data[idx + 1] = lineColor[1];
          data[idx + 2] = lineColor[2];
        }
      }
    }
  }

  /** 8-bit version of the log2 view: the values are sRGB codes, so they are linearized first. */
  private applyLog2(imageData: ImageData): void {
    const { data } = imageData;
    const { log2Min, log2Max } = this.state;
    const lut = new Uint8ClampedArray(256);
    for (let code = 1; code < 256; code++) {
      lut[code] = ((Math.log2(SRGB_TO_LINEAR[code] ?? 1) - log2Min) / (log2Max - log2Min)) * 255;
    }
    for (let i = 0; i < data.length; i++) {
      if (i % 4 !== 3) data[i] = lut[data[i] ?? 0] ?? 0;
    }
  }

  // --- State ---

  getState(): LuminanceVisState {
    return {
      ...this.state,
      contourLineColor: [...this.state.contourLineColor] as [number, number, number],
    };
  }

  dispose(): void {
    this.removeAllListeners();
  }
}
