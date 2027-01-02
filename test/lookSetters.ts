import { vi } from 'vitest';
import { DEFAULT_UNCROP_STATE } from '../src/ui/components/CropControl';

/** What a mock viewer needs for saving and restoring a look, besides the getters of its state. */
export function createLookSetters() {
  return {
    getUncropState: vi.fn().mockReturnValue({ ...DEFAULT_UNCROP_STATE }),
    setCurves: vi.fn(),
    setColorInversion: vi.fn(),
    setToneMappingState: vi.fn(),
    setGamutMappingState: vi.fn(),
    setChannelMode: vi.fn(),
    setStereoState: vi.fn(),
    setStereoEyeTransforms: vi.fn(),
    setStereoAlignMode: vi.fn(),
    setGhostFrameState: vi.fn(),
    setDifferenceMatteState: vi.fn(),
    setBlendModeState: vi.fn(),
    setDeinterlaceParams: vi.fn(),
    setFilmEmulationParams: vi.fn(),
    setPerspectiveParams: vi.fn(),
    setStabilizationParams: vi.fn(),
    setUncropState: vi.fn(),
  };
}
