import { describe, it, expect } from 'vitest';
import { AppControlRegistry } from './AppControlRegistry';
import { DEFAULT_CAPABILITIES } from './color/DisplayCapabilities';
import { createDefaultLook } from './core/session/ViewerLook';
import { Session } from './core/session/Session';
import { PaintEngine } from './paint/PaintEngine';
import { Viewer } from './ui/components/Viewer';

describe('AppControlRegistry.syncLook', () => {
  it('ACR-LOOK-001: the controls show a restored look, and then the defaults', () => {
    const session = new Session();
    const paintEngine = new PaintEngine();
    const viewer = new Viewer({ session, paintEngine });
    const controls = new AppControlRegistry({
      session,
      viewer,
      paintEngine,
      displayCapabilities: DEFAULT_CAPABILITIES,
    });
    const shown = () => ({
      curves: controls.curvesControl.getCurves(),
      colorInversion: controls.colorInversionToggle.getEnabled(),
      toneMapping: controls.toneMappingControl.getState(),
      gamutMapping: controls.gamutMappingControl.getState(),
      channelMode: controls.channelSelect.getChannel(),
      stereo: controls.stereoControl.getState(),
      stereoEyeTransforms: controls.stereoEyeTransformControl.getState(),
      stereoAlignMode: controls.stereoAlignControl.getMode(),
      ghostFrames: controls.ghostFrameControl.getState(),
      differenceMatte: controls.compareControl.getDifferenceMatteState(),
      blendMode: controls.compareControl.getBlendModeState(),
      deinterlace: controls.deinterlaceControl.getParams(),
      filmEmulation: controls.filmEmulationControl.getParams(),
      perspective: controls.perspectiveCorrectionControl.getParams(),
      stabilization: controls.stabilizationControl.getParams(),
      uncrop: controls.cropControl.getUncropState(),
    });

    const look = createDefaultLook();
    look.curves.red.points.splice(1, 0, { x: 0.5, y: 0.7 });
    look.colorInversion = true;
    look.toneMapping = { ...look.toneMapping, enabled: true, operator: 'agx' };
    look.gamutMapping = { ...look.gamutMapping, mode: 'compress', sourceGamut: 'rec2020' };
    look.channelMode = 'green';
    look.stereo = { mode: 'anaglyph', eyeSwap: true, offset: 3 };
    look.stereoEyeTransforms.left.rotation = 1.5;
    look.stereoAlignMode = 'grid';
    look.ghostFrames = { ...look.ghostFrames, enabled: true };
    // A difference matte and a blend mode exclude each other in the control
    look.blendMode = { ...look.blendMode, mode: 'onionskin', onionOpacity: 0.3 };
    look.differenceMatte = { enabled: false, gain: 4, heatmap: true };
    look.deinterlace = { method: 'weave', fieldOrder: 'bff', enabled: true };
    look.filmEmulation = { ...look.filmEmulation, enabled: true, intensity: 40 };
    look.perspective = { ...look.perspective, enabled: true, topLeft: { x: 0.1, y: 0.05 } };
    look.stabilization = { ...look.stabilization, enabled: true };
    look.uncrop = { ...look.uncrop, enabled: true, padding: 64 };

    controls.syncLook(look);
    expect(shown()).toEqual(look);

    controls.syncLook(createDefaultLook());
    expect(shown()).toEqual(createDefaultLook());

    controls.dispose();
    viewer.dispose();
  });
});
