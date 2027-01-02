import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { applyLook, captureLook, createDefaultLook, type ViewerLook } from './ViewerLook';
import { Viewer } from '../../ui/components/Viewer';
import { Session } from './Session';
import { PaintEngine } from '../../paint/PaintEngine';

/** A look in which no setting has its default value. */
function createCustomLook(): ViewerLook {
  const look = createDefaultLook();
  look.curves.red.points = [
    { x: 0, y: 0 },
    { x: 0.5, y: 0.7 },
    { x: 1, y: 1 },
  ];
  look.colorInversion = true;
  look.toneMapping = { ...look.toneMapping, enabled: true, operator: 'drago', dragoBias: 0.7 };
  look.gamutMapping = { ...look.gamutMapping, mode: 'compress', sourceGamut: 'rec2020', highlightOutOfGamut: true };
  look.channelMode = 'green';
  look.stereo = { mode: 'anaglyph', eyeSwap: true, offset: 3 };
  look.stereoEyeTransforms.left.rotation = 1.5;
  look.stereoAlignMode = 'grid';
  look.ghostFrames = { ...look.ghostFrames, enabled: true, framesBefore: 3 };
  look.differenceMatte = { enabled: true, gain: 4, heatmap: true };
  look.blendMode = { ...look.blendMode, mode: 'onionskin', onionOpacity: 0.3 };
  look.deinterlace = { method: 'weave', fieldOrder: 'bff', enabled: true };
  look.filmEmulation = { ...look.filmEmulation, enabled: true, intensity: 40 };
  look.perspective = { ...look.perspective, enabled: true, topLeft: { x: 0.1, y: 0.05 } };
  look.stabilization = { ...look.stabilization, enabled: true, cropAmount: 12 };
  look.uncrop = { ...look.uncrop, enabled: true, padding: 64 };
  return look;
}

describe('ViewerLook', () => {
  let viewer: Viewer;

  beforeEach(() => {
    viewer = new Viewer({ session: new Session(), paintEngine: new PaintEngine() });
  });

  afterEach(() => {
    viewer.dispose();
    vi.restoreAllMocks();
  });

  it('LOOK-001: every setting of a real viewer survives a save and a load', () => {
    const custom = createCustomLook();
    for (const [key, value] of Object.entries(createDefaultLook())) {
      expect(custom[key as keyof ViewerLook], key).not.toEqual(value);
    }
    applyLook(viewer, custom);
    const saved = JSON.parse(JSON.stringify(captureLook(viewer)));
    expect(saved).toEqual(custom);

    applyLook(viewer, createDefaultLook());
    applyLook(viewer, saved);
    expect(captureLook(viewer)).toEqual(custom);
  });

  it('LOOK-002: a new viewer has the default look', () => {
    expect(captureLook(viewer)).toEqual(createDefaultLook());
  });

  it('LOOK-003: a project of an older version has no look and gets the defaults', () => {
    applyLook(viewer, createCustomLook());
    applyLook(viewer, undefined);
    expect(captureLook(viewer)).toEqual(createDefaultLook());
  });

  it('LOOK-004: what a project leaves out, or has with a wrong type, is set to its default', () => {
    applyLook(viewer, createCustomLook());
    applyLook(viewer, {
      toneMapping: { enabled: true, operator: 'agx', dragoBias: 'high' },
      curves: { red: null, green: { points: 5 } },
      channelMode: 7,
      stereo: 'anaglyph',
      futureSetting: { a: 1 },
    });
    const expected = createDefaultLook();
    expected.toneMapping = { ...expected.toneMapping, enabled: true, operator: 'agx' };
    expect(captureLook(viewer)).toEqual(expected);
  });
});
