import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WebGLLUTProcessor, getSharedLUTProcessor, disposeSharedLUTProcessor } from './WebGLLUT';
import type { LUT3D } from './LUTLoader';
import { createMockWebGL2Context } from '../../test/mocks';

// Create a mock LUT3D
function createMockLUT(): LUT3D {
  return {
    type: '3d',
    size: 2,
    data: new Float32Array(2 * 2 * 2 * 3).fill(0.5),
    title: 'Test LUT',
    domainMin: [0, 0, 0],
    domainMax: [1, 1, 1],
  };
}

describe('WebGLLUTProcessor', () => {
  let originalCreateElement: typeof document.createElement;
  let mockCanvas: HTMLCanvasElement;
  let mockGl: ReturnType<typeof createMockWebGL2Context>;

  beforeEach(() => {
    mockGl = createMockWebGL2Context();
    mockCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => mockGl),
    } as unknown as HTMLCanvasElement;

    originalCreateElement = document.createElement;
    document.createElement = vi.fn((tag: string) => {
      if (tag === 'canvas') {
        return mockCanvas;
      }
      return originalCreateElement.call(document, tag);
    });
  });

  afterEach(() => {
    document.createElement = originalCreateElement;
    disposeSharedLUTProcessor();
  });

  describe('constructor', () => {
    it('WLUT-001: creates WebGL2 context with correct options', () => {
      new WebGLLUTProcessor();

      expect(mockCanvas.getContext).toHaveBeenCalledWith('webgl2', {
        premultipliedAlpha: false,
        preserveDrawingBuffer: false,
      });
    });

    it('WLUT-002: throws error when WebGL2 is not supported', () => {
      mockCanvas.getContext = vi.fn(() => null);

      expect(() => new WebGLLUTProcessor()).toThrow('WebGL2 not supported');
    });
  });

  describe('setLUT', () => {
    it('WLUT-003: sets LUT and creates texture', () => {
      const processor = new WebGLLUTProcessor();
      const lut = createMockLUT();

      processor.setLUT(lut);

      expect(processor.hasLUT()).toBe(true);
      expect(processor.getLUT()).toBe(lut);
    });

    it('WLUT-004: clears LUT when set to null', () => {
      const processor = new WebGLLUTProcessor();
      processor.setLUT(createMockLUT());
      processor.setLUT(null);

      expect(processor.hasLUT()).toBe(false);
      expect(processor.getLUT()).toBe(null);
    });
  });

  describe('apply', () => {
    it('WLUT-005: returns original imageData when no LUT is loaded', () => {
      const processor = new WebGLLUTProcessor();
      const imageData = new ImageData(10, 10);

      const result = processor.apply(imageData, 1.0);

      expect(result).toBe(imageData);
    });

    it('WLUT-006: processes imageData when LUT is loaded', () => {
      const processor = new WebGLLUTProcessor();
      processor.setLUT(createMockLUT());
      const imageData = new ImageData(10, 10);

      const result = processor.apply(imageData, 1.0);

      expect(result).not.toBe(imageData);
      expect(mockGl.drawArrays).toHaveBeenCalled();
    });

    it('WLUT-007: sets correct uniform values', () => {
      const processor = new WebGLLUTProcessor();
      const lut = createMockLUT();
      processor.setLUT(lut);
      const imageData = new ImageData(100, 100);

      processor.apply(imageData, 0.75);

      expect(mockGl.uniform1f).toHaveBeenCalledWith(expect.anything(), 0.75);
      expect(mockGl.uniform1f).toHaveBeenCalledWith(expect.anything(), 2); // LUT size
    });
  });

  describe('dispose', () => {
    it('WLUT-008: cleans up WebGL resources', () => {
      const processor = new WebGLLUTProcessor();
      processor.setLUT(createMockLUT());
      processor.dispose();

      expect(mockGl.deleteProgram).toHaveBeenCalled();
      expect(mockGl.deleteBuffer).toHaveBeenCalledTimes(2);
    });
  });

  describe('singleton functions', () => {
    it('WLUT-009: getSharedLUTProcessor returns same instance', () => {
      const processor1 = getSharedLUTProcessor();
      const processor2 = getSharedLUTProcessor();

      expect(processor1).toBe(processor2);
    });

    it('WLUT-010: disposeSharedLUTProcessor disposes and clears singleton', () => {
      const processor1 = getSharedLUTProcessor();
      disposeSharedLUTProcessor();
      const processor2 = getSharedLUTProcessor();

      expect(processor1).not.toBe(processor2);
    });
  });

  describe('texture parameter caching', () => {
    it('WLUT-012: texParameteri is called on first apply', () => {
      const processor = new WebGLLUTProcessor();
      processor.setLUT(createMockLUT());
      const imageData = new ImageData(10, 10);

      processor.apply(imageData, 1.0);

      // texParameteri should have been called for both output texture and image texture
      const texParamCalls = mockGl.texParameteri.mock.calls;
      const minFilterCalls = texParamCalls.filter((call: number[]) => call[1] === mockGl.TEXTURE_MIN_FILTER);
      expect(minFilterCalls.length).toBeGreaterThan(0);
    });

    it('WLUT-013: texParameteri is skipped on subsequent apply with same dimensions', () => {
      const processor = new WebGLLUTProcessor();
      processor.setLUT(createMockLUT());

      const imageData1 = new ImageData(10, 10);
      processor.apply(imageData1, 1.0);

      // Clear call count after first apply
      mockGl.texParameteri.mockClear();

      const imageData2 = new ImageData(10, 10);
      processor.apply(imageData2, 1.0);

      // texParameteri should NOT be called again for image texture (same dimensions)
      // (output texture params are set in the resize block which also doesn't fire)
      const texParamCalls = mockGl.texParameteri.mock.calls;
      // Filter for TEXTURE_2D image texture param calls (not output texture which is in resize block)
      expect(texParamCalls.length).toBe(0);
    });

    it('WLUT-014: texParameteri is called again when dimensions change', () => {
      const processor = new WebGLLUTProcessor();
      processor.setLUT(createMockLUT());

      const imageData1 = new ImageData(10, 10);
      processor.apply(imageData1, 1.0);

      mockGl.texParameteri.mockClear();

      // Different dimensions
      const imageData2 = new ImageData(20, 20);
      processor.apply(imageData2, 1.0);

      // texParameteri should be called for new dimensions
      const texParamCalls = mockGl.texParameteri.mock.calls;
      expect(texParamCalls.length).toBeGreaterThan(0);
    });

    it('WLUT-015: filter mode is tracked between apply and applyFloat', () => {
      const processor = new WebGLLUTProcessor();
      processor.setLUT(createMockLUT());

      // apply() uses LINEAR
      const imageData = new ImageData(10, 10);
      processor.apply(imageData, 1.0);

      mockGl.texParameteri.mockClear();

      // applyFloat() uses NEAREST - should set params even with same dimensions
      const floatData = new Float32Array(10 * 10 * 4);
      processor.applyFloat(floatData, 10, 10, 1.0);

      // Since applyFloat uses NEAREST vs LINEAR, texParameteri must be called
      const texParamCalls = mockGl.texParameteri.mock.calls;
      const nearestCalls = texParamCalls.filter(
        (call: number[]) => call[1] === mockGl.TEXTURE_MIN_FILTER && call[2] === mockGl.NEAREST,
      );
      expect(nearestCalls.length).toBeGreaterThan(0);
    });

    it('WLUT-016: switching back from applyFloat to apply resets filter mode', () => {
      const processor = new WebGLLUTProcessor();
      processor.setLUT(createMockLUT());

      // apply (LINEAR) → applyFloat (NEAREST) → apply (LINEAR)
      const imageData = new ImageData(10, 10);
      processor.apply(imageData, 1.0);

      const floatData = new Float32Array(10 * 10 * 4);
      processor.applyFloat(floatData, 10, 10, 1.0);

      mockGl.texParameteri.mockClear();

      // apply again - should re-set LINEAR since last was NEAREST
      processor.apply(imageData, 1.0);

      const texParamCalls = mockGl.texParameteri.mock.calls;
      const linearCalls = texParamCalls.filter(
        (call: number[]) => call[1] === mockGl.TEXTURE_MIN_FILTER && call[2] === mockGl.LINEAR,
      );
      expect(linearCalls.length).toBeGreaterThan(0);
    });
  });

  describe('ShaderProgram integration', () => {
    it('WLUT-017: constructor probes KHR_parallel_shader_compile', () => {
      new WebGLLUTProcessor();

      expect(mockGl.getExtension).toHaveBeenCalledWith('KHR_parallel_shader_compile');
    });

    it('WLUT-018: apply() returns original when shader not ready', () => {
      // Make COMPLETION_STATUS_KHR return false to simulate compilation in progress
      const COMPLETION_STATUS_KHR = 0x91b1;
      mockGl.getShaderParameter.mockImplementation((_shader: unknown, pname: number) => {
        if (pname === COMPLETION_STATUS_KHR) return false;
        return true; // COMPILE_STATUS
      });
      mockGl.getProgramParameter.mockImplementation((_program: unknown, pname: number) => {
        if (pname === COMPLETION_STATUS_KHR) return false;
        return true; // LINK_STATUS
      });

      const processor = new WebGLLUTProcessor();
      processor.setLUT(createMockLUT());
      const imageData = new ImageData(10, 10);

      // Shader is still compiling, so apply should return original data
      const result = processor.apply(imageData, 1.0);
      expect(result).toBe(imageData);
    });

    it('WLUT-020: asks for a redraw once a LUT that came before the shader can be applied', () => {
      vi.useFakeTimers();
      let compiled = false;
      const status = (_object: unknown, pname: number) => (pname === 0x91b1 ? compiled : true);
      mockGl.getShaderParameter.mockImplementation(status);
      mockGl.getProgramParameter.mockImplementation(status);
      const processor = new WebGLLUTProcessor();
      const onReady = vi.fn();
      processor.onReady = onReady;
      processor.setLUT(createMockLUT());

      processor.applyToCanvas({} as CanvasRenderingContext2D, 4, 4);
      vi.advanceTimersByTime(1000);
      expect(onReady).not.toHaveBeenCalled();
      compiled = true;
      vi.advanceTimersByTime(1000);
      expect(onReady).toHaveBeenCalledTimes(1);

      processor.dispose();
      vi.useRealTimers();
    });

    it('WLUT-019: applyFloat() returns original data when shader not ready', () => {
      const COMPLETION_STATUS_KHR = 0x91b1;
      mockGl.getShaderParameter.mockImplementation((_shader: unknown, pname: number) => {
        if (pname === COMPLETION_STATUS_KHR) return false;
        return true;
      });
      mockGl.getProgramParameter.mockImplementation((_program: unknown, pname: number) => {
        if (pname === COMPLETION_STATUS_KHR) return false;
        return true;
      });

      const processor = new WebGLLUTProcessor();
      processor.setLUT(createMockLUT());
      const floatData = new Float32Array(10 * 10 * 4);
      floatData[0] = 0.5;

      const result = processor.applyFloat(floatData, 10, 10, 1.0);
      expect(result).toBe(floatData);
    });

    it('WLUT-020: dispose() cleans up ShaderProgram', () => {
      const processor = new WebGLLUTProcessor();

      // deleteProgram is called by ShaderProgram.dispose()
      mockGl.deleteProgram.mockClear();

      processor.dispose();

      // ShaderProgram.dispose() calls gl.deleteProgram
      expect(mockGl.deleteProgram).toHaveBeenCalled();
    });

    it('WLUT-021: apply() works after shader becomes ready', () => {
      const COMPLETION_STATUS_KHR = 0x91b1;
      let compilationComplete = false;

      mockGl.getShaderParameter.mockImplementation((_shader: unknown, pname: number) => {
        if (pname === COMPLETION_STATUS_KHR) return compilationComplete;
        return true; // COMPILE_STATUS
      });
      mockGl.getProgramParameter.mockImplementation((_program: unknown, pname: number) => {
        if (pname === COMPLETION_STATUS_KHR) return compilationComplete;
        return true; // LINK_STATUS
      });

      const processor = new WebGLLUTProcessor();
      processor.setLUT(createMockLUT());
      const imageData = new ImageData(10, 10);

      // Not ready yet
      expect(processor.apply(imageData, 1.0)).toBe(imageData);

      // Mark compilation as complete
      compilationComplete = true;

      // Now apply should process the image
      const result = processor.apply(imageData, 1.0);
      expect(result).not.toBe(imageData);
      expect(mockGl.drawArrays).toHaveBeenCalled();
    });

    it('WLUT-022: isReady() returns false after dispose()', () => {
      const processor = new WebGLLUTProcessor();
      expect(processor.isReady()).toBe(true);

      processor.dispose();
      expect(processor.isReady()).toBe(false);
    });
  });

  describe('deferred attribute setup', () => {
    it('WLUT-023: attributes are NOT set up during construction', () => {
      new WebGLLUTProcessor();

      // enableVertexAttribArray and vertexAttribPointer should NOT be called during init
      expect(mockGl.enableVertexAttribArray).not.toHaveBeenCalled();
      expect(mockGl.vertexAttribPointer).not.toHaveBeenCalled();
    });

    it('WLUT-024: attributes are set up on first apply() when ready', () => {
      const processor = new WebGLLUTProcessor();
      processor.setLUT(createMockLUT());
      const imageData = new ImageData(10, 10);

      processor.apply(imageData, 1.0);

      expect(mockGl.enableVertexAttribArray).toHaveBeenCalledTimes(2);
      expect(mockGl.vertexAttribPointer).toHaveBeenCalledTimes(2);
    });

    it('WLUT-025: attributes are set up only once across multiple apply calls', () => {
      const processor = new WebGLLUTProcessor();
      processor.setLUT(createMockLUT());
      const imageData = new ImageData(10, 10);

      processor.apply(imageData, 1.0);
      processor.apply(imageData, 0.5);

      // Should be called only 2 times total (once per attribute), not 4
      expect(mockGl.enableVertexAttribArray).toHaveBeenCalledTimes(2);
      expect(mockGl.vertexAttribPointer).toHaveBeenCalledTimes(2);
    });

    it('WLUT-026: attributes are NOT set up when shader is not ready', () => {
      const COMPLETION_STATUS_KHR = 0x91b1;
      mockGl.getShaderParameter.mockImplementation((_shader: unknown, pname: number) => {
        if (pname === COMPLETION_STATUS_KHR) return false;
        return true;
      });
      mockGl.getProgramParameter.mockImplementation((_program: unknown, pname: number) => {
        if (pname === COMPLETION_STATUS_KHR) return false;
        return true;
      });

      const processor = new WebGLLUTProcessor();
      processor.setLUT(createMockLUT());
      const imageData = new ImageData(10, 10);

      processor.apply(imageData, 1.0);

      expect(mockGl.enableVertexAttribArray).not.toHaveBeenCalled();
      expect(mockGl.vertexAttribPointer).not.toHaveBeenCalled();
    });
  });

  describe('lazy uniform resolution', () => {
    it('WLUT-027: uniforms are NOT resolved during construction', () => {
      new WebGLLUTProcessor();

      // getUniformLocation should NOT have been called with LUT-specific uniform names
      expect(mockGl.getUniformLocation).not.toHaveBeenCalledWith(expect.anything(), 'u_image');
    });

    it('WLUT-028: uniforms are resolved on first apply()', () => {
      const processor = new WebGLLUTProcessor();
      processor.setLUT(createMockLUT());
      const imageData = new ImageData(10, 10);

      processor.apply(imageData, 1.0);

      expect(mockGl.getUniformLocation).toHaveBeenCalledWith(expect.anything(), 'u_image');
      expect(mockGl.getUniformLocation).toHaveBeenCalledWith(expect.anything(), 'u_lut');
      expect(mockGl.getUniformLocation).toHaveBeenCalledWith(expect.anything(), 'u_intensity');
    });
  });

  describe('dispose and state reset', () => {
    it('WLUT-029: dispose resets attribute and uniform resolved flags', () => {
      const processor = new WebGLLUTProcessor();
      processor.setLUT(createMockLUT());
      const imageData = new ImageData(10, 10);

      // First apply sets up everything
      processor.apply(imageData, 1.0);

      processor.dispose();

      // After dispose, isReady should be false
      expect(processor.isReady()).toBe(false);
    });
  });

  describe('image orientation', () => {
    it('WLUT-011: preserves vertical orientation (top row stays at top)', () => {
      // Create a mock that returns a vertically asymmetric pattern
      let capturedImageData: ImageData | null = null;

      mockGl.texImage2D = vi.fn((_target, _level, _internalformat, _format, _type, imageData) => {
        if (imageData instanceof ImageData) {
          capturedImageData = imageData;
        }
      });

      mockGl.readPixels = vi.fn((_x, _y, _width, _height, _format, _type, pixels) => {
        // Simulate WebGL: copy the input data to output
        if (capturedImageData) {
          for (let i = 0; i < pixels.length && i < capturedImageData.data.length; i++) {
            pixels[i] = capturedImageData.data[i]!;
          }
        }
      });

      const processor = new WebGLLUTProcessor();
      processor.setLUT(createMockLUT());

      // Create 2x2 test image with distinct top and bottom rows
      // Top row (y=0): red pixels
      // Bottom row (y=1): blue pixels
      const imageData = new ImageData(2, 2);
      // Top-left (0,0): Red
      imageData.data[0] = 255;
      imageData.data[1] = 0;
      imageData.data[2] = 0;
      imageData.data[3] = 255;
      // Top-right (1,0): Red
      imageData.data[4] = 255;
      imageData.data[5] = 0;
      imageData.data[6] = 0;
      imageData.data[7] = 255;
      // Bottom-left (0,1): Blue
      imageData.data[8] = 0;
      imageData.data[9] = 0;
      imageData.data[10] = 255;
      imageData.data[11] = 255;
      // Bottom-right (1,1): Blue
      imageData.data[12] = 0;
      imageData.data[13] = 0;
      imageData.data[14] = 255;
      imageData.data[15] = 255;

      const result = processor.apply(imageData, 1.0);

      // Verify top row is still red (not flipped)
      expect(result.data[0]).toBe(255); // R at top-left
      expect(result.data[2]).toBe(0); // B at top-left

      // Verify bottom row is still blue (not flipped)
      expect(result.data[8]).toBe(0); // R at bottom-left
      expect(result.data[10]).toBe(255); // B at bottom-left
    });
  });

  describe('1D LUT support', () => {
    function createMock1DLUT(): import('./LUTLoader').LUT1D {
      // Identity 1D LUT: each channel maps input to same output
      const size = 4;
      const data = new Float32Array(size * 3);
      for (let i = 0; i < size; i++) {
        const v = i / (size - 1);
        data[i * 3] = v; // R
        data[i * 3 + 1] = v; // G
        data[i * 3 + 2] = v; // B
      }
      return {
        type: '1d',
        title: 'Test 1D LUT',
        size,
        domainMin: [0, 0, 0],
        domainMax: [1, 1, 1],
        data,
      };
    }

    it('WLUT-030: setLUT with 1D LUT marks ready', () => {
      const processor = new WebGLLUTProcessor();
      const lut = createMock1DLUT();

      processor.setLUT(lut);

      expect(processor.hasLUT()).toBe(true);
      expect(processor.getLUT()).toBe(lut);
      expect(processor.isReady()).toBe(true);
    });

    it('WLUT-031: apply() processes imageData with 1D LUT', () => {
      const processor = new WebGLLUTProcessor();
      processor.setLUT(createMock1DLUT());
      const imageData = new ImageData(10, 10);

      const result = processor.apply(imageData, 1.0);

      expect(result).not.toBe(imageData);
      expect(mockGl.drawArrays).toHaveBeenCalled();
    });

    it('WLUT-032: apply() sets 1D-specific uniforms', () => {
      const processor = new WebGLLUTProcessor();
      const lut = createMock1DLUT();
      processor.setLUT(lut);
      const imageData = new ImageData(10, 10);

      processor.apply(imageData, 0.5);

      // Verify intensity and LUT size uniforms were set
      expect(mockGl.uniform1f).toHaveBeenCalledWith(expect.anything(), 0.5);
      expect(mockGl.uniform1f).toHaveBeenCalledWith(expect.anything(), lut.size);
    });

    it('WLUT-033: dispose() cleans up 1D shader program', () => {
      const processor = new WebGLLUTProcessor();
      processor.setLUT(createMock1DLUT());

      mockGl.deleteProgram.mockClear();
      processor.dispose();

      // Both 3D and 1D shader programs are disposed
      expect(mockGl.deleteProgram).toHaveBeenCalledTimes(2);
      expect(processor.isReady()).toBe(false);
    });

    it('WLUT-034: switching from 3D to 1D LUT works', () => {
      const processor = new WebGLLUTProcessor();

      // Start with 3D
      processor.setLUT(createMockLUT());
      expect(processor.hasLUT()).toBe(true);

      // Switch to 1D
      const lut1d = createMock1DLUT();
      processor.setLUT(lut1d);
      expect(processor.getLUT()).toBe(lut1d);
      expect(processor.isReady()).toBe(true);

      const imageData = new ImageData(10, 10);
      const result = processor.apply(imageData, 1.0);
      expect(result).not.toBe(imageData);
    });

    it('WLUT-035: setLUT(null) after 1D LUT clears state', () => {
      const processor = new WebGLLUTProcessor();
      processor.setLUT(createMock1DLUT());
      processor.setLUT(null);

      expect(processor.hasLUT()).toBe(false);
      expect(processor.getLUT()).toBe(null);
    });

    it('WLUT-036: apply() returns original when 1D shader not ready', () => {
      const COMPLETION_STATUS_KHR = 0x91b1;
      mockGl.getShaderParameter.mockImplementation((_shader: unknown, pname: number) => {
        if (pname === COMPLETION_STATUS_KHR) return false;
        return true;
      });
      mockGl.getProgramParameter.mockImplementation((_program: unknown, pname: number) => {
        if (pname === COMPLETION_STATUS_KHR) return false;
        return true;
      });

      const processor = new WebGLLUTProcessor();
      processor.setLUT(createMock1DLUT());
      const imageData = new ImageData(10, 10);

      const result = processor.apply(imageData, 1.0);
      expect(result).toBe(imageData);
    });

    it('WLUT-037: 1D LUT creates 2D texture (not 3D)', () => {
      const processor = new WebGLLUTProcessor();
      const lut = createMock1DLUT();

      mockGl.texImage2D.mockClear();
      mockGl.texImage3D.mockClear();

      processor.setLUT(lut);

      // 1D LUT should use texImage2D for the LUT texture (not texImage3D)
      // The call comes from createLUT1DTexture in LUTLoader
      expect(mockGl.texImage2D).toHaveBeenCalled();
    });
  });
});
