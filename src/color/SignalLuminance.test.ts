import { describe, it, expect } from 'vitest';
import { encodingOfImage, encodingOfOutput, signalToNits } from './SignalLuminance';
import {
  OUTPUT_ENCODING_DISPLAY,
  OUTPUT_ENCODING_EXTENDED_SRGB,
  OUTPUT_ENCODING_HLG,
  OUTPUT_ENCODING_LINEAR,
  OUTPUT_ENCODING_PQ,
} from '../config/RenderConfig';
import { CHROMATICITIES } from './ColorPrimariesMath';

const grey = (v: number, encoding: Parameters<typeof signalToNits>[3]) => signalToNits(v, v, v, encoding);

describe('signalToNits', () => {
  it('NITS-001: linear 1.0 is reference white, 203 cd/m²', () => {
    expect(grey(1, { transfer: 'linear' })).toBeCloseTo(203, 3);
    expect(grey(0.18, { transfer: 'linear' })).toBeCloseTo(36.54, 2);
    expect(grey(5, { transfer: 'linear' })).toBeCloseTo(1015, 2);
  });

  it('NITS-002: an sRGB signal is decoded first', () => {
    expect(grey(1, { transfer: 'srgb' })).toBeCloseTo(203, 3);
    expect(grey(0.5, { transfer: 'srgb' })).toBeCloseTo(0.21404 * 203, 2);
    expect(grey(1.5, { transfer: 'srgb' })).toBeGreaterThan(203 * 2); // extended range
  });

  it('NITS-003: PQ codes give the luminance of ST 2084 (BT.2408 table)', () => {
    expect(grey(0.5807, { transfer: 'pq' })).toBeCloseTo(203, 0);
    expect(grey(0.7518, { transfer: 'pq' })).toBeCloseTo(1000, -1);
    expect(grey(1, { transfer: 'pq' })).toBeCloseTo(10000, 1);
  });

  it('NITS-004: HLG codes give the luminance on a 1000 cd/m² display (BT.2408 table)', () => {
    expect(grey(0.75, { transfer: 'hlg' })).toBeCloseTo(203, 0);
    expect(grey(1, { transfer: 'hlg' })).toBeCloseTo(1000, 0);
    expect(grey(0.38, { transfer: 'hlg' })).toBeCloseTo(26, 0);
    expect(grey(0, { transfer: 'hlg' })).toBe(0);
  });

  it('NITS-005: the weights follow the primaries, and grey does not depend on them', () => {
    const red = (primaries?: 'bt2020' | 'p3') => signalToNits(1, 0, 0, { transfer: 'linear', primaries }) / 203;
    expect(red()).toBeCloseTo(0.2126, 3);
    expect(red('bt2020')).toBeCloseTo(0.2627, 3);
    expect(red('p3')).toBeCloseTo(0.229, 3);
    expect(grey(1, { transfer: 'linear', primaries: CHROMATICITIES.acesAP0 })).toBeCloseTo(203, 3);
    expect(signalToNits(1, 0, 0, { transfer: 'linear', primaries: CHROMATICITIES.acesAP1 }) / 203).toBeCloseTo(
      0.2722,
      3,
    );
  });

  it('NITS-006: negative light reads as 0', () => {
    expect(grey(-0.5, { transfer: 'linear' })).toBe(0);
    expect(grey(-0.5, { transfer: 'srgb' })).toBe(0);
  });
});

describe('encodings', () => {
  it('NITS-010: output encodings', () => {
    expect(encodingOfOutput(OUTPUT_ENCODING_DISPLAY).transfer).toBe('srgb');
    expect(encodingOfOutput(OUTPUT_ENCODING_EXTENDED_SRGB).transfer).toBe('srgb');
    expect(encodingOfOutput(OUTPUT_ENCODING_LINEAR).transfer).toBe('linear');
    expect(encodingOfOutput(OUTPUT_ENCODING_PQ)).toEqual({ transfer: 'pq', primaries: 'bt2020' });
    expect(encodingOfOutput(OUTPUT_ENCODING_HLG)).toEqual({ transfer: 'hlg', primaries: 'bt2020' });
  });

  it('NITS-011: a source image follows its metadata, untagged files their sample type', () => {
    const pq = { dataType: 'uint16', metadata: { transferFunction: 'pq', colorPrimaries: 'bt2020' } } as const;
    expect(encodingOfImage(pq)).toEqual({ transfer: 'pq', primaries: 'bt2020' });
    expect(encodingOfImage({ dataType: 'float32', metadata: {} }).transfer).toBe('linear');
    expect(encodingOfImage({ dataType: 'uint8', metadata: {} }).transfer).toBe('srgb');
    const ap1 = { dataType: 'float32', metadata: { chromaticities: CHROMATICITIES.acesAP1 } } as const;
    expect(encodingOfImage(ap1).primaries).toBe(CHROMATICITIES.acesAP1);
  });
});
