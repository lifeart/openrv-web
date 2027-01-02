/**
 * The axes of a 3D LUT on a real GPU.
 *
 * The same LUT in files of different formats, some with red and some with blue
 * as the fastest axis, has to give the same picture, and the picture has to
 * agree with applyLUT3D on the CPU.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { WebGLLUTProcessor } from '../WebGLLUT';
import { applyLUT3D, isLUT3D } from '../LUTLoader';
import { parseLUT } from '../LUTFormatDetect';

type RGB = [number, number, number];

const PIXELS: RGB[] = [
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
  [200, 100, 40],
];

/** A grade that treats each channel in its own way, so mixed-up axes show. */
function grade([r, g, b]: RGB): RGB {
  return [r, g * 0.5 + b * 0.25, b * 0.2];
}

function rows(fastest: 'red' | 'blue', format: (v: number) => string): string[] {
  const out: string[] = [];
  for (const slow of [0, 1]) {
    for (const g of [0, 1]) {
      for (const fast of [0, 1]) {
        const input: RGB = fastest === 'red' ? [fast, g, slow] : [slow, g, fast];
        out.push(grade(input).map(format).join(' '));
      }
    }
  }
  return out;
}

const decimal = (v: number) => v.toFixed(6);
const code12 = (v: number) => String(Math.round(v * 4095));

const FILES: Record<string, string> = {
  'grade.cube': ['LUT_3D_SIZE 2', ...rows('red', decimal)].join('\n'),
  'grade.itx': ['LUT_3D_SIZE 2', ...rows('red', decimal)].join('\n'),
  'grade.csp': [
    'CSPLUTV100',
    '3D',
    ...[1, 2, 3].flatMap(() => ['2', '0.0 1.0', '0.0 1.0']),
    '2 2 2',
    ...rows('red', decimal),
  ].join('\n'),
  'grade.3dl': ['0 1023', ...rows('blue', code12)].join('\n'),
};

describe('3D LUT axis order (real GPU)', () => {
  let processor: WebGLLUTProcessor;

  afterEach(() => processor.dispose());

  it.each(Object.keys(FILES))('LAXIS-GPU-001: %s gives the graded colors', async (name) => {
    const lut = parseLUT(name, FILES[name]!);
    if (!isLUT3D(lut)) throw new Error('Expected 3D LUT');

    processor = new WebGLLUTProcessor();
    processor.setLUT(lut);
    // The shader may compile in the background; until then apply() returns its input
    await vi.waitFor(() => expect(processor.isReady()).toBe(true));
    const image = new ImageData(PIXELS.length, 1);
    PIXELS.forEach((rgb, i) => image.data.set([...rgb, 255], i * 4));
    const result = processor.apply(image);

    PIXELS.forEach((rgb, i) => {
      const input = rgb.map((v) => v / 255) as RGB;
      const onCPU = applyLUT3D(lut, ...input);
      grade(input).forEach((expected, c) => {
        expect(Math.abs(result.data[i * 4 + c]! - expected * 255), `pixel ${i}, channel ${c}`).toBeLessThan(2);
        expect(onCPU[c]!).toBeCloseTo(expected, 3);
      });
    });
  });
});
