/**
 * GTOGraphLoader Unit Tests
 *
 * Core loading, session parsing, node creation, connections, validation,
 * and getGraphSummary tests.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  loadGTOGraph,
  getGraphSummary,
  formatSkippedNodesWarning,
  formatDegradedModesWarning,
  resolveAvailableFile,
} from './GTOGraphLoader';
import type { GTOParseResult, SkippedNodeInfo } from './GTOGraphLoader';
import type { DegradedModeInfo } from '../../composite/BlendModes';
import desktopSession from '../../../sample/test_session.rv?raw';
import { GTODTO, SimpleReader } from 'gto-js';
import { NodeFactory } from '../../nodes/base/NodeFactory';

// Create a mock GTODTO object
function createMockDTO(config: {
  sessions?: Array<{
    name: string;
    viewNode?: string;
    frame?: number;
    currentFrame?: number;
    fps?: number;
    realtime?: number;
    range?: number[] | number[][];
    region?: number[] | number[][];
    marks?: number[];
    markerNotes?: string[];
    markerColors?: string[];
    markerEndFrames?: number[];
    inc?: number;
    version?: number;
    clipboard?: number;
    bgColor?: number[];
    root?: { name?: string; comment?: string };
    matte?: { show?: number; aspect?: number; opacity?: number; heightVisible?: number; centerPoint?: number[] };
    paintEffects?: { hold?: number; ghost?: number; ghostBefore?: number; ghostAfter?: number };
    internal?: { creationContext?: number };
    node?: { origin?: string };
    membership?: { contains?: string[] };
  }>;
  objects?: Array<{
    name: string;
    protocol: string;
    components?: Record<string, Record<string, unknown>>;
  }>;
}) {
  const sessions = config.sessions || [];
  const objects = config.objects || [];

  // Create mock component and property accessors
  const createMockComponent = (compData: Record<string, unknown> | undefined) => ({
    exists: () => compData !== undefined,
    property: (name: string) => ({
      value: () => compData?.[name],
    }),
  });

  const createMockObject = (obj: (typeof objects)[0]) => ({
    name: obj.name,
    protocol: obj.protocol,
    component: (name: string) => createMockComponent(obj.components?.[name]),
  });

  const mockObjects = objects.map(createMockObject);
  const mockSessions = sessions.map((s) => ({
    name: s.name,
    component: (name: string) => {
      if (name === 'session') {
        return {
          exists: () => true,
          property: (propName: string) => ({
            value: () => {
              if (propName === 'viewNode') return s.viewNode;
              if (propName === 'frame') return s.frame;
              if (propName === 'currentFrame') return s.currentFrame;
              if (propName === 'fps') return s.fps;
              if (propName === 'realtime') return s.realtime;
              if (propName === 'range') return s.range;
              if (propName === 'region') return s.region;
              if (propName === 'marks') return s.marks;
              if (propName === 'markerNotes') return s.markerNotes;
              if (propName === 'markerColors') return s.markerColors;
              if (propName === 'markerEndFrames') return s.markerEndFrames;
              if (propName === 'inc') return s.inc;
              if (propName === 'version') return s.version;
              if (propName === 'clipboard') return s.clipboard;
              if (propName === 'bgColor') return s.bgColor;
              return undefined;
            },
          }),
        };
      }
      if (name === 'root' && s.root) {
        return {
          exists: () => true,
          property: (propName: string) => ({
            value: () => {
              if (propName === 'name') return s.root?.name;
              if (propName === 'comment') return s.root?.comment;
              return undefined;
            },
          }),
        };
      }
      if (name === 'matte' && s.matte) {
        return {
          exists: () => true,
          property: (propName: string) => ({
            value: () => {
              if (propName === 'show') return s.matte?.show;
              if (propName === 'aspect') return s.matte?.aspect;
              if (propName === 'opacity') return s.matte?.opacity;
              if (propName === 'heightVisible') return s.matte?.heightVisible;
              if (propName === 'centerPoint') return s.matte?.centerPoint;
              return undefined;
            },
          }),
        };
      }
      if (name === 'paintEffects' && s.paintEffects) {
        return {
          exists: () => true,
          property: (propName: string) => ({
            value: () => {
              if (propName === 'hold') return s.paintEffects?.hold;
              if (propName === 'ghost') return s.paintEffects?.ghost;
              if (propName === 'ghostBefore') return s.paintEffects?.ghostBefore;
              if (propName === 'ghostAfter') return s.paintEffects?.ghostAfter;
              return undefined;
            },
          }),
        };
      }
      if (name === 'internal' && s.internal) {
        return {
          exists: () => true,
          property: (propName: string) => ({
            value: () => {
              if (propName === 'creationContext') return s.internal?.creationContext;
              return undefined;
            },
          }),
        };
      }
      if (name === 'node' && s.node) {
        return {
          exists: () => true,
          property: (propName: string) => ({
            value: () => {
              if (propName === 'origin') return s.node?.origin;
              return undefined;
            },
          }),
        };
      }
      if (name === 'membership' && s.membership) {
        return {
          exists: () => true,
          property: (propName: string) => ({
            value: () => {
              if (propName === 'contains') return s.membership?.contains;
              return undefined;
            },
          }),
        };
      }
      return { exists: () => false, property: () => ({ value: () => undefined }) };
    },
  }));

  return {
    byProtocol: (protocol: string) => ({
      length: protocol === 'RVSession' ? mockSessions.length : 0,
      first: () => mockSessions[0],
    }),
    objects: () => mockObjects,
  } as unknown as GTODTO;
}

describe('GTOGraphLoader', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('loadGTOGraph', () => {
    it('GTO-001: parses valid GTO and returns graph', () => {
      const mockNode = {
        type: 'RVSequenceGroup',
        name: 'defaultSequence',
        properties: {
          has: vi.fn().mockReturnValue(false),
          setValue: vi.fn(),
        },
        inputs: [],
        outputs: [],
      };

      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockReturnValue(mockNode as never);

      const dto = createMockDTO({
        sessions: [{ name: 'TestSession', frame: 1, fps: 24 }],
        objects: [
          {
            name: 'defaultSequence',
            protocol: 'RVSequenceGroup',
            components: {
              group: { ui_name: 'My Sequence' },
              mode: { inputs: [] },
            },
          },
        ],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.graph).toBeDefined();
      expect(result.nodes.size).toBe(1);
      expect(result.sessionInfo.name).toBe('TestSession');
    });

    it('GTO-002: extracts session info correctly', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'MySession',
            viewNode: 'defaultSequence',
            currentFrame: 42,
            fps: 30,
            realtime: 24,
            region: [[10, 20]],
            marks: [12, 18],
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.name).toBe('MySession');
      expect(result.sessionInfo.viewNode).toBe('defaultSequence');
      expect(result.sessionInfo.frame).toBe(42);
      expect(result.sessionInfo.inPoint).toBe(10);
      expect(result.sessionInfo.outPoint).toBe(20);
      expect(result.sessionInfo.marks).toEqual([12, 18]);
      // Should prefer realtime over fps
      expect(result.sessionInfo.fps).toBe(24);
    });

    it('GTO-MRK-U001: extracts marker notes and colors correctly', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'MarkerSession',
            marks: [10, 20, 30],
            markerNotes: ['First note', 'Second note', 'Third note'],
            markerColors: ['#ff0000', '#00ff00', '#0000ff'],
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.marks).toEqual([10, 20, 30]);
      expect(result.sessionInfo.markerNotes).toEqual(['First note', 'Second note', 'Third note']);
      expect(result.sessionInfo.markerColors).toEqual(['#ff0000', '#00ff00', '#0000ff']);
    });

    it('GTO-MRK-U010: extracts markerEndFrames from GTO data', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'DurationMarkerSession',
            marks: [10, 20, 30],
            markerNotes: ['First', 'Second', 'Third'],
            markerColors: ['#ff0000', '#00ff00', '#0000ff'],
            markerEndFrames: [25, -1, 50],
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.markerEndFrames).toEqual([25, -1, 50]);
    });

    it('GTO-MRK-U011: handles missing markerEndFrames gracefully (legacy files)', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'LegacySession',
            marks: [5, 15],
            markerNotes: ['A', 'B'],
            markerColors: ['#ff0000', '#00ff00'],
            // No markerEndFrames - legacy format
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.marks).toEqual([5, 15]);
      expect(result.sessionInfo.markerEndFrames).toBeUndefined();
    });

    it('GTO-MRK-U002: handles missing marker notes and colors gracefully', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'LegacySession',
            marks: [5, 15],
            // No markerNotes or markerColors - legacy format
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.marks).toEqual([5, 15]);
      expect(result.sessionInfo.markerNotes).toBeUndefined();
      expect(result.sessionInfo.markerColors).toBeUndefined();
    });

    it('GTO-003: creates RVFileSource nodes', () => {
      const mockNode = {
        type: 'RVFileSource',
        name: 'sourceNode',
        properties: {
          has: vi.fn((key: string) => ['url', 'width', 'height'].includes(key)),
          setValue: vi.fn(),
        },
        inputs: [],
        outputs: [],
      };

      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockReturnValue(mockNode as never);

      const dto = createMockDTO({
        sessions: [{ name: 'Test' }],
        objects: [
          {
            name: 'sourceNode',
            protocol: 'RVFileSource',
            components: {
              media: { movie: '/path/to/file.mov' },
              proxy: { size: [1920, 1080] },
            },
          },
        ],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.nodes.size).toBe(1);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('url', '/path/to/file.mov');
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('width', 1920);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('height', 1080);
    });

    it('GTO-004: creates RVSequenceGroup with connections', () => {
      const sourceNode = {
        id: 'source1-id',
        type: 'RVFileSource',
        name: 'source1',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [] as unknown[],
        outputs: [],
        connectInput: vi.fn(),
        disconnectInput: vi.fn(),
      };

      const sequenceNode = {
        id: 'sequence-id',
        type: 'RVSequenceGroup',
        name: 'sequence',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [] as unknown[],
        outputs: [],
        connectInput: vi.fn(),
        disconnectInput: vi.fn(),
      };

      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockImplementation((type: string) => {
        if (type === 'RVFileSource') return sourceNode as never;
        if (type === 'RVSequenceGroup') return sequenceNode as never;
        return null;
      });

      const dto = createMockDTO({
        sessions: [{ name: 'Test', viewNode: 'sequence' }],
        objects: [
          {
            name: 'source1',
            protocol: 'RVFileSource',
            components: {},
          },
          {
            name: 'sequence',
            protocol: 'RVSequenceGroup',
            components: {
              mode: { inputs: ['source1'] },
            },
          },
        ],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.nodes.size).toBe(2);
      expect(result.rootNode).toBe(sequenceNode);
    });

    it('GTO-005: establishes node connections', () => {
      const node1 = {
        id: 'input1-id',
        type: 'RVFileSource',
        name: 'input1',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [] as unknown[],
        outputs: [],
        connectInput: vi.fn(),
        disconnectInput: vi.fn(),
      };

      const node2 = {
        id: 'stack-id',
        type: 'RVStackGroup',
        name: 'stack',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [] as unknown[],
        outputs: [],
        connectInput: vi.fn(),
        disconnectInput: vi.fn(),
      };

      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockImplementation((type: string) => {
        if (type === 'RVFileSource') return node1 as never;
        if (type === 'RVStackGroup') return node2 as never;
        return null;
      });

      const dto = createMockDTO({
        sessions: [{ name: 'Test' }],
        objects: [
          { name: 'input1', protocol: 'RVFileSource', components: {} },
          {
            name: 'stack',
            protocol: 'RVStackGroup',
            components: {
              mode: { inputs: ['input1'] },
            },
          },
        ],
      });

      const result = loadGTOGraph(dto as never);

      // Both nodes should be in the graph
      expect(result.nodes.get('input1')).toBe(node1);
      expect(result.nodes.get('stack')).toBe(node2);
    });

    it('GTO-006: skips unknown protocols silently', () => {
      const dto = createMockDTO({
        sessions: [{ name: 'Test' }],
        objects: [{ name: 'unknownNode', protocol: 'UnknownProtocol', components: {} }],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.nodes.size).toBe(0);
    });

    it('GTO-007: identifies root/view node', () => {
      const mockNode = {
        type: 'RVSequenceGroup',
        name: 'viewNode',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [],
        outputs: [],
      };

      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockReturnValue(mockNode as never);

      const dto = createMockDTO({
        sessions: [{ name: 'Test', viewNode: 'viewNode' }],
        objects: [{ name: 'viewNode', protocol: 'RVSequenceGroup', components: {} }],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.rootNode).toBe(mockNode);
    });

    it('GTO-010: throws error for invalid GTO', () => {
      const badDTO = {
        byProtocol: () => {
          throw new Error('Invalid GTO structure');
        },
        objects: () => [],
      };

      expect(() => loadGTOGraph(badDTO as never)).toThrow('Failed to construct node graph from GTO');
    });

    it('uses default session name when none provided', () => {
      const dto = createMockDTO({
        sessions: [],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.name).toBe('Untitled Session');
    });

    it('prefers realtime fps over fps', () => {
      const dto = createMockDTO({
        sessions: [{ name: 'Test', fps: 30, realtime: 24 }],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.fps).toBe(24);
    });

    it('falls back to fps when realtime not available', () => {
      const dto = createMockDTO({
        sessions: [{ name: 'Test', fps: 30 }],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.fps).toBe(30);
    });

    it('stores realtime value in sessionInfo when realtime is set', () => {
      const dto = createMockDTO({
        sessions: [{ name: 'Test', fps: 24, realtime: 30 }],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.realtime).toBe(30);
      expect(result.sessionInfo.fps).toBe(30);
    });

    it('does not set realtime in sessionInfo when realtime is not available', () => {
      const dto = createMockDTO({
        sessions: [{ name: 'Test', fps: 24 }],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.realtime).toBeUndefined();
      expect(result.sessionInfo.fps).toBe(24);
    });

    it('uses matching local file for RVFileSource url if available', () => {
      const mockNode = {
        type: 'RVFileSource',
        name: 'sourceNode',
        properties: {
          has: vi.fn((key: string) => ['url', 'originalUrl'].includes(key)),
          setValue: vi.fn(),
        },
        inputs: [],
        outputs: [],
      };

      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockReturnValue(mockNode as never);

      // Mock URL.createObjectURL
      const originalCreateObjectURL = URL.createObjectURL;
      URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');

      const dto = createMockDTO({
        sessions: [{ name: 'Test' }],
        objects: [
          {
            name: 'sourceNode',
            protocol: 'RVFileSource',
            components: {
              media: { movie: '/path/to/myvideo.mp4' },
            },
          },
        ],
      });

      const availableFiles = new Map<string, File[]>();
      // @ts-ignore
      const mockFile = { name: 'myvideo.mp4' } as File;
      availableFiles.set('myvideo.mp4', [mockFile]);

      loadGTOGraph(dto as never, availableFiles);

      expect(mockNode.properties.setValue).toHaveBeenCalledWith('url', 'blob:mock-url');
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('originalUrl', '/path/to/myvideo.mp4');

      // Cleanup
      URL.createObjectURL = originalCreateObjectURL;
    });

    it('parses range as flat array [start, end]', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'Test',
            range: [1, 100],
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.inPoint).toBe(1);
      expect(result.sessionInfo.outPoint).toBe(100);
    });

    it('parses range as nested array [[start, end]]', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'Test',
            range: [[5, 50]],
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.inPoint).toBe(5);
      expect(result.sessionInfo.outPoint).toBe(50);
    });

    it('uses frame property when currentFrame is not available', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'Test',
            frame: 25,
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.frame).toBe(25);
    });

    it('prefers frame over currentFrame property', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'Test',
            frame: 10,
            currentFrame: 25,
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      // According to the code logic, frame is checked first
      expect(result.sessionInfo.frame).toBe(10);
    });

    it('parses session inc and version properties', () => {
      const dto = createMockDTO({
        sessions: [{ name: 'Test', inc: 2, version: 3 }],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.inc).toBe(2);
      expect(result.sessionInfo.version).toBe(3);
    });

    it('parses session root component (displayName and comment)', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'Test',
            root: {
              name: 'My Session Name',
              comment: 'This is a test session',
            },
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.displayName).toBe('My Session Name');
      expect(result.sessionInfo.comment).toBe('This is a test session');
    });

    it('parses session matte settings', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'Test',
            matte: {
              show: 1,
              aspect: 2.35,
              opacity: 0.8,
              heightVisible: 0.9,
              centerPoint: [0.1, 0.2],
            },
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.matte).toBeDefined();
      expect(result.sessionInfo.matte?.show).toBe(true);
      expect(result.sessionInfo.matte?.aspect).toBe(2.35);
      expect(result.sessionInfo.matte?.opacity).toBe(0.8);
      expect(result.sessionInfo.matte?.heightVisible).toBe(0.9);
      expect(result.sessionInfo.matte?.centerPoint).toEqual([0.1, 0.2]);
    });

    it('parses session paintEffects settings', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'Test',
            paintEffects: {
              hold: 1,
              ghost: 1,
              ghostBefore: 3,
              ghostAfter: 7,
            },
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.paintEffects).toBeDefined();
      expect(result.sessionInfo.paintEffects?.hold).toBe(true);
      expect(result.sessionInfo.paintEffects?.ghost).toBe(true);
      expect(result.sessionInfo.paintEffects?.ghostBefore).toBe(3);
      expect(result.sessionInfo.paintEffects?.ghostAfter).toBe(7);
    });

    it('parses session clipboard property', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'Test',
            clipboard: 42,
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.clipboard).toBe(42);
    });

    it('parses session internal creationContext', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'Test',
            internal: {
              creationContext: 1,
            },
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.creationContext).toBe(1);
    });

    it('parses session node origin', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'Test',
            node: {
              origin: 'OpenRV 2.0',
            },
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.origin).toBe('OpenRV 2.0');
    });

    it('parses session membership contains', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'Test',
            membership: {
              contains: ['sourceGroup000000', 'sourceGroup000001', 'defaultSequence'],
            },
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.membershipContains).toBeDefined();
      expect(result.sessionInfo.membershipContains).toEqual([
        'sourceGroup000000',
        'sourceGroup000001',
        'defaultSequence',
      ]);
    });

    it('creates RVImageSource nodes correctly', () => {
      const mockNode = {
        type: 'RVFileSource',
        name: 'imageSource',
        properties: {
          has: vi.fn((key: string) => ['url'].includes(key)),
          setValue: vi.fn(),
        },
        inputs: [],
        outputs: [],
      };

      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockReturnValue(mockNode as never);

      const dto = createMockDTO({
        sessions: [{ name: 'Test' }],
        objects: [
          {
            name: 'imageSource',
            protocol: 'RVImageSource',
            components: {
              media: { movie: '/path/to/image.exr' },
            },
          },
        ],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.nodes.size).toBe(1);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('url', '/path/to/image.exr');
    });

    it('handles nested size array format [[width, height]]', () => {
      const mockNode = {
        type: 'RVFileSource',
        name: 'sourceNode',
        properties: {
          has: vi.fn((key: string) => ['url', 'width', 'height'].includes(key)),
          setValue: vi.fn(),
        },
        inputs: [],
        outputs: [],
      };

      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockReturnValue(mockNode as never);

      const dto = createMockDTO({
        sessions: [{ name: 'Test' }],
        objects: [
          {
            name: 'sourceNode',
            protocol: 'RVFileSource',
            components: {
              media: { movie: '/path/to/file.mov' },
              proxy: { size: [[1920, 1080]] },
            },
          },
        ],
      });

      loadGTOGraph(dto as never);

      expect(mockNode.properties.setValue).toHaveBeenCalledWith('width', 1920);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('height', 1080);
    });

    it('parses RVFileSource group, cut, and request components', () => {
      const mockNode = {
        type: 'RVFileSource',
        name: 'sourceNode',
        properties: {
          has: vi.fn((key: string) =>
            [
              'url',
              'sourceFps',
              'sourceVolume',
              'sourceAudioOffset',
              'sourceBalance',
              'sourceCrossover',
              'sourceNoMovieAudio',
              'sourceRangeOffset',
              'sourceRangeStart',
              'sourceCutIn',
              'sourceCutOut',
              'sourceReadAllChannels',
            ].includes(key),
          ),
          setValue: vi.fn(),
        },
        inputs: [],
        outputs: [],
      };

      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockReturnValue(mockNode as never);

      const dto = createMockDTO({
        sessions: [{ name: 'Test' }],
        objects: [
          {
            name: 'sourceNode',
            protocol: 'RVFileSource',
            components: {
              media: { movie: '/path/to/file.mov' },
              group: {
                fps: 29.97,
                volume: 0.8,
                audioOffset: 0.5,
                balance: -0.3,
                crossover: 1000,
                noMovieAudio: 1,
                rangeOffset: 10,
                rangeStart: 5,
              },
              cut: {
                in: 100,
                out: 500,
              },
              request: {
                readAllChannels: 1,
              },
            },
          },
        ],
      });

      loadGTOGraph(dto as never);

      expect(mockNode.properties.setValue).toHaveBeenCalledWith('url', '/path/to/file.mov');
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('sourceFps', 29.97);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('sourceVolume', 0.8);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('sourceAudioOffset', 0.5);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('sourceBalance', -0.3);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('sourceCrossover', 1000);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('sourceNoMovieAudio', true);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('sourceRangeOffset', 10);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('sourceRangeStart', 5);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('sourceCutIn', 100);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('sourceCutOut', 500);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('sourceReadAllChannels', true);
    });

    it('parses RVFileSource proxy component properties', () => {
      const mockNode = {
        type: 'RVFileSource',
        name: 'sourceNode',
        properties: {
          has: vi.fn((key: string) =>
            [
              'width',
              'height',
              'proxyPath',
              'proxyScale',
              'proxyDepth',
              'proxyChannels',
              'proxyFloatingPoint',
              'proxyScanline',
              'proxyPlanar',
            ].includes(key),
          ),
          setValue: vi.fn(),
        },
        inputs: [],
        outputs: [],
      };

      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockReturnValue(mockNode as never);

      const dto = createMockDTO({
        sessions: [{ name: 'Test' }],
        objects: [
          {
            name: 'sourceNode',
            protocol: 'RVFileSource',
            components: {
              media: { movie: '/path/to/file.mov' },
              proxy: {
                size: [1920, 1080],
                path: '/path/to/proxy.mov',
                scale: 0.5,
                depth: 8,
                channels: 3,
                floatingPoint: 0,
                scanline: 1,
                planar: 0,
              },
            },
          },
        ],
      });

      loadGTOGraph(dto as never);

      expect(mockNode.properties.setValue).toHaveBeenCalledWith('width', 1920);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('height', 1080);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('proxyPath', '/path/to/proxy.mov');
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('proxyScale', 0.5);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('proxyDepth', 8);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('proxyChannels', 3);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('proxyFloatingPoint', false);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('proxyScanline', true);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('proxyPlanar', false);
    });

    it('parses RVImageSource image component properties', () => {
      const mockNode = {
        type: 'RVFileSource',
        name: 'imageSource',
        properties: {
          has: vi.fn((key: string) =>
            [
              'url',
              'imageWidth',
              'imageHeight',
              'imageUncropWidth',
              'imageUncropHeight',
              'imageUncropX',
              'imageUncropY',
              'imagePixelAspect',
              'imageFps',
              'imageStart',
              'imageEnd',
              'imageInc',
              'imageEncoding',
              'imageChannels',
              'imageBitsPerChannel',
              'imageIsFloat',
            ].includes(key),
          ),
          setValue: vi.fn(),
        },
        inputs: [],
        outputs: [],
      };

      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockReturnValue(mockNode as never);

      const dto = createMockDTO({
        sessions: [{ name: 'Test' }],
        objects: [
          {
            name: 'imageSource',
            protocol: 'RVImageSource',
            components: {
              media: { movie: '/path/to/image.exr' },
              image: {
                width: 1920,
                height: 1080,
                uncropWidth: 2048,
                uncropHeight: 1152,
                uncropX: 64,
                uncropY: 36,
                pixelAspect: 1.0,
                fps: 24,
                start: 1,
                end: 100,
                inc: 1,
                encoding: 'None',
                channels: 'RGBA',
                bitsPerChannel: 16,
                float: 1,
              },
            },
          },
        ],
      });

      loadGTOGraph(dto as never);

      expect(mockNode.properties.setValue).toHaveBeenCalledWith('url', '/path/to/image.exr');
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('imageWidth', 1920);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('imageHeight', 1080);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('imageUncropWidth', 2048);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('imageUncropHeight', 1152);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('imageUncropX', 64);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('imageUncropY', 36);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('imagePixelAspect', 1.0);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('imageFps', 24);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('imageStart', 1);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('imageEnd', 100);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('imageInc', 1);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('imageEncoding', 'None');
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('imageChannels', 'RGBA');
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('imageBitsPerChannel', 16);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('imageIsFloat', true);
    });

    it('parses RVMovieSource properties', () => {
      const mockNode = {
        type: 'RVVideoSource',
        name: 'movieSource',
        properties: { has: vi.fn().mockReturnValue(true), setValue: vi.fn() },
        inputs: [],
        outputs: [],
      };

      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockReturnValue(mockNode as never);

      const dto = createMockDTO({
        sessions: [{ name: 'Test', viewNode: 'movieSource' }],
        objects: [
          {
            name: 'movieSource',
            protocol: 'RVMovieSource',
            components: {
              media: { movie: '/path/to/movie.mov' },
              group: {
                fps: 29.97,
                volume: 0.8,
                audioOffset: 0.5,
                balance: 0.0,
                noMovieAudio: 0,
                rangeOffset: 10,
                rangeStart: 1,
              },
              cut: {
                in: 100,
                out: 500,
              },
            },
          },
        ],
      });

      loadGTOGraph(dto as never);

      expect(mockNode.properties.setValue).toHaveBeenCalledWith('url', '/path/to/movie.mov');
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('sourceFps', 29.97);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('sourceVolume', 0.8);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('sourceAudioOffset', 0.5);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('sourceBalance', 0.0);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('sourceNoMovieAudio', false);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('sourceRangeOffset', 10);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('sourceRangeStart', 1);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('sourceCutIn', 100);
      expect(mockNode.properties.setValue).toHaveBeenCalledWith('sourceCutOut', 500);
    });

    it('finds leaf node as root when viewNode not specified', () => {
      let nodeIdCounter = 0;

      const sourceNode = {
        id: `source-${nodeIdCounter++}`,
        type: 'RVFileSource',
        name: 'source',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [],
        outputs: [{ name: 'sequence' }], // Has outputs, not a leaf
      };

      const leafNode = {
        id: `sequence-${nodeIdCounter++}`,
        type: 'RVSequenceGroup',
        name: 'sequence',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [],
        outputs: [], // No outputs, is a leaf
      };

      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockImplementation((type: string) => {
        if (type === 'RVFileSource') return { ...sourceNode, id: `source-${Date.now()}` } as never;
        if (type === 'RVSequenceGroup') return { ...leafNode, id: `sequence-${Date.now()}` } as never;
        return null;
      });

      const dto = createMockDTO({
        sessions: [{ name: 'Test' }], // No viewNode specified
        objects: [
          { name: 'source', protocol: 'RVFileSource', components: {} },
          { name: 'sequence', protocol: 'RVSequenceGroup', components: {} },
        ],
      });

      const result = loadGTOGraph(dto as never);

      // Should find a leaf node (no outputs) as root
      expect(result.rootNode).not.toBeNull();
      expect(result.nodes.size).toBe(2);
    });

    it('skips RVSession protocol in objects iteration', () => {
      const dto = createMockDTO({
        sessions: [{ name: 'Test' }],
        objects: [{ name: 'session', protocol: 'RVSession', components: {} }],
      });

      const result = loadGTOGraph(dto as never);

      // RVSession should be skipped, no nodes created
      expect(result.nodes.size).toBe(0);
    });

    it('creates RVDisplayGroup node from protocol', () => {
      const mockNode = {
        type: 'RVDisplayGroup',
        name: 'displayGroup',
        properties: {
          has: vi.fn().mockReturnValue(false),
          setValue: vi.fn(),
        },
        inputs: [],
        outputs: [],
      };

      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockReturnValue(mockNode as never);

      const dto = createMockDTO({
        sessions: [{ name: 'Test' }],
        objects: [
          {
            name: 'displayGroup',
            protocol: 'RVDisplayGroup',
            components: {},
          },
        ],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.nodes.size).toBe(1);
      expect(result.nodes.has('displayGroup')).toBe(true);
      expect(NodeFactory.create).toHaveBeenCalledWith('RVDisplayGroup');
    });

    it('creates RVViewPipelineGroup node from protocol', () => {
      const mockNode = {
        type: 'RVViewPipelineGroup',
        name: 'viewGroup_viewPipeline',
        properties: {
          has: vi.fn().mockReturnValue(false),
          setValue: vi.fn(),
        },
        inputs: [],
        outputs: [],
      };

      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockReturnValue(mockNode as never);

      const dto = createMockDTO({
        sessions: [{ name: 'Test' }],
        objects: [
          {
            name: 'viewGroup_viewPipeline',
            protocol: 'RVViewPipelineGroup',
            components: {},
          },
        ],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.nodes.size).toBe(1);
      expect(result.nodes.has('viewGroup_viewPipeline')).toBe(true);
      expect(NodeFactory.create).toHaveBeenCalledWith('RVViewPipelineGroup');
    });

    it('existing protocols still map correctly alongside new ones', () => {
      const sequenceNode = {
        id: 'seq-id',
        type: 'RVSequenceGroup',
        name: 'defaultSequence',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [],
        outputs: [],
      };

      const displayNode = {
        id: 'disp-id',
        type: 'RVDisplayGroup',
        name: 'displayGroup',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [],
        outputs: [],
      };

      const pipelineNode = {
        id: 'pipe-id',
        type: 'RVViewPipelineGroup',
        name: 'viewGroup_viewPipeline',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [],
        outputs: [],
      };

      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockImplementation((type: string) => {
        if (type === 'RVSequenceGroup') return sequenceNode as never;
        if (type === 'RVDisplayGroup') return displayNode as never;
        if (type === 'RVViewPipelineGroup') return pipelineNode as never;
        return null;
      });

      const dto = createMockDTO({
        sessions: [{ name: 'Test', viewNode: 'defaultSequence' }],
        objects: [
          { name: 'defaultSequence', protocol: 'RVSequenceGroup', components: {} },
          { name: 'displayGroup', protocol: 'RVDisplayGroup', components: {} },
          { name: 'viewGroup_viewPipeline', protocol: 'RVViewPipelineGroup', components: {} },
        ],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.nodes.size).toBe(3);
      expect(result.nodes.has('defaultSequence')).toBe(true);
      expect(result.nodes.has('displayGroup')).toBe(true);
      expect(result.nodes.has('viewGroup_viewPipeline')).toBe(true);
      expect(result.rootNode).toBe(sequenceNode);
    });

    it('skips RVDisplayGroup gracefully when NodeFactory.create returns null', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockReturnValue(null);

      const dto = createMockDTO({
        sessions: [{ name: 'Test' }],
        objects: [
          {
            name: 'displayGroup',
            protocol: 'RVDisplayGroup',
            components: {},
          },
        ],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.nodes.size).toBe(0);
      expect(warnSpy).toHaveBeenCalledWith('Failed to create node: RVDisplayGroup');

      warnSpy.mockRestore();
    });

    it('handles connection failures gracefully', () => {
      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockImplementation((type: string) => {
        const id = `${type}-${Date.now()}-${Math.random()}`;
        if (type === 'RVFileSource') {
          return {
            id,
            type: 'RVFileSource',
            name: 'input1',
            properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
            inputs: [],
            outputs: [],
          } as never;
        }
        if (type === 'RVStackGroup') {
          return {
            id,
            type: 'RVStackGroup',
            name: 'stack',
            properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
            inputs: [],
            outputs: [],
          } as never;
        }
        return null;
      });

      // Create DTO where stack references a non-existent node
      const dto = createMockDTO({
        sessions: [{ name: 'Test' }],
        objects: [
          { name: 'input1', protocol: 'RVFileSource', components: {} },
          {
            name: 'stack',
            protocol: 'RVStackGroup',
            components: {
              mode: { inputs: ['nonExistentNode'] }, // This node doesn't exist
            },
          },
        ],
      });

      // Should not throw, just skip the connection
      const result = loadGTOGraph(dto as never);

      expect(result.nodes.size).toBe(2);
    });
  });

  describe('connections object parsing', () => {
    it('GTO-CONN-001: wires graph correctly with connections only (no mode.inputs)', () => {
      const sourceNode = {
        id: 'source1-id',
        type: 'RVFileSource',
        name: 'source1',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [] as unknown[],
        outputs: [] as unknown[],
        connectInput: vi.fn(),
        disconnectInput: vi.fn(),
      };

      const sequenceNode = {
        id: 'sequence-id',
        type: 'RVSequenceGroup',
        name: 'defaultSequence',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [] as unknown[],
        outputs: [] as unknown[],
        connectInput: vi.fn(),
        disconnectInput: vi.fn(),
      };

      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockImplementation((type: string) => {
        if (type === 'RVFileSource') return sourceNode as never;
        if (type === 'RVSequenceGroup') return sequenceNode as never;
        return null;
      });

      const dto = createMockDTO({
        sessions: [{ name: 'Test', viewNode: 'defaultSequence' }],
        objects: [
          // Source node - no mode.inputs
          { name: 'source1', protocol: 'RVFileSource', components: {} },
          // Sequence group - no mode.inputs (relies on connections)
          { name: 'defaultSequence', protocol: 'RVSequenceGroup', components: {} },
          // Connection object wiring source1 -> defaultSequence
          {
            name: 'connections',
            protocol: 'connection',
            components: {
              evaluation: {
                lhs: ['source1'],
                rhs: ['defaultSequence'],
              },
              top: {
                nodes: ['defaultSequence'],
              },
            },
          },
        ],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.nodes.size).toBe(2);
      expect(result.nodes.get('source1')).toBe(sourceNode);
      expect(result.nodes.get('defaultSequence')).toBe(sequenceNode);
      // The sequence should have source1 connected as input via connections fallback
      expect(result.rootNode).toBe(sequenceNode);
      // Verify source1 was actually wired as input to defaultSequence
      expect(sequenceNode.connectInput).toHaveBeenCalledWith(sourceNode);
      expect(sequenceNode.connectInput).toHaveBeenCalledTimes(1);
    });

    it('GTO-CONN-002: mode.inputs takes precedence over connections', () => {
      const source1 = {
        id: 'source1-id',
        type: 'RVFileSource',
        name: 'source1',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [] as unknown[],
        outputs: [] as unknown[],
        connectInput: vi.fn(),
        disconnectInput: vi.fn(),
      };

      const source2 = {
        id: 'source2-id',
        type: 'RVFileSource',
        name: 'source2',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [] as unknown[],
        outputs: [] as unknown[],
        connectInput: vi.fn(),
        disconnectInput: vi.fn(),
      };

      const sequenceNode = {
        id: 'sequence-id',
        type: 'RVSequenceGroup',
        name: 'defaultSequence',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [] as unknown[],
        outputs: [] as unknown[],
        connectInput: vi.fn(),
        disconnectInput: vi.fn(),
      };

      let fileSourceCallCount = 0;
      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockImplementation((type: string) => {
        if (type === 'RVFileSource') {
          fileSourceCallCount++;
          // Return different instances based on call order
          if (fileSourceCallCount === 1) {
            return source1 as never;
          }
          return source2 as never;
        }
        if (type === 'RVSequenceGroup') return sequenceNode as never;
        return null;
      });

      const dto = createMockDTO({
        sessions: [{ name: 'Test', viewNode: 'defaultSequence' }],
        objects: [
          { name: 'source1', protocol: 'RVFileSource', components: {} },
          { name: 'source2', protocol: 'RVFileSource', components: {} },
          // mode.inputs says sequence takes source1 only
          {
            name: 'defaultSequence',
            protocol: 'RVSequenceGroup',
            components: {
              mode: { inputs: ['source1'] },
            },
          },
          // connections says sequence takes source2 (should be ignored since mode.inputs exists)
          {
            name: 'connections',
            protocol: 'connection',
            components: {
              evaluation: {
                lhs: ['source2'],
                rhs: ['defaultSequence'],
              },
              top: {
                nodes: ['defaultSequence'],
              },
            },
          },
        ],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.nodes.size).toBe(3);
      // mode.inputs should take precedence: source1 is wired, source2 from connections is ignored
      expect(result.rootNode).toBe(sequenceNode);
      // Verify source1 was connected via mode.inputs (not source2 from connections)
      expect(sequenceNode.connectInput).toHaveBeenCalledWith(source1);
      expect(sequenceNode.connectInput).toHaveBeenCalledTimes(1);
    });

    it('GTO-CONN-003: RVSourceGroup membership via connections wires source-to-pipeline', () => {
      const source1 = {
        id: 'src1-id',
        type: 'RVFileSource',
        name: 'sourceGroup000000_source',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [] as unknown[],
        outputs: [] as unknown[],
        connectInput: vi.fn(),
        disconnectInput: vi.fn(),
      };

      const source2 = {
        id: 'src2-id',
        type: 'RVFileSource',
        name: 'sourceGroup000001_source',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [] as unknown[],
        outputs: [] as unknown[],
        connectInput: vi.fn(),
        disconnectInput: vi.fn(),
      };

      const sequenceNode = {
        id: 'seq-id',
        type: 'RVSequenceGroup',
        name: 'defaultSequence',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [] as unknown[],
        outputs: [] as unknown[],
        connectInput: vi.fn(),
        disconnectInput: vi.fn(),
      };

      let createCount = 0;
      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockImplementation((type: string) => {
        if (type === 'RVFileSource') {
          createCount++;
          if (createCount === 1) return source1 as never;
          return source2 as never;
        }
        if (type === 'RVSequenceGroup') return sequenceNode as never;
        return null;
      });

      const dto = createMockDTO({
        sessions: [{ name: 'Test', viewNode: 'defaultSequence' }],
        objects: [
          // RVSourceGroup containers (not in PROTOCOL_TO_NODE_TYPE, skipped as nodes)
          { name: 'sourceGroup000000', protocol: 'RVSourceGroup', components: {} },
          { name: 'sourceGroup000001', protocol: 'RVSourceGroup', components: {} },
          // Actual source nodes (children of source groups)
          { name: 'sourceGroup000000_source', protocol: 'RVFileSource', components: {} },
          { name: 'sourceGroup000001_source', protocol: 'RVFileSource', components: {} },
          // Sequence group - no mode.inputs
          { name: 'defaultSequence', protocol: 'RVSequenceGroup', components: {} },
          // Connections reference source GROUP names, not source node names
          {
            name: 'connections',
            protocol: 'connection',
            components: {
              evaluation: {
                lhs: ['sourceGroup000000', 'sourceGroup000001'],
                rhs: ['defaultSequence', 'defaultSequence'],
              },
              top: {
                nodes: ['defaultSequence'],
              },
            },
          },
        ],
      });

      const result = loadGTOGraph(dto as never);

      // Should have 3 nodes: 2 sources + 1 sequence (RVSourceGroup is not a node type)
      expect(result.nodes.size).toBe(3);
      expect(result.nodes.has('sourceGroup000000_source')).toBe(true);
      expect(result.nodes.has('sourceGroup000001_source')).toBe(true);
      expect(result.nodes.has('defaultSequence')).toBe(true);
      expect(result.rootNode).toBe(sequenceNode);
      // Verify both resolved source nodes were connected to the sequence
      expect(sequenceNode.connectInput).toHaveBeenCalledWith(source1);
      expect(sequenceNode.connectInput).toHaveBeenCalledWith(source2);
      expect(sequenceNode.connectInput).toHaveBeenCalledTimes(2);
    });

    it('GTO-CONN-004: malformed connections (missing lhs/rhs) gracefully skips with warning', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockImplementation((type: string) => {
        return {
          id: `${type}-${Date.now()}-${Math.random()}`,
          type,
          name: 'node',
          properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
          inputs: [],
          outputs: [],
        } as never;
      });

      const dto = createMockDTO({
        sessions: [{ name: 'Test' }],
        objects: [
          { name: 'source1', protocol: 'RVFileSource', components: {} },
          // Malformed connection: missing rhs
          {
            name: 'connections',
            protocol: 'connection',
            components: {
              evaluation: {
                lhs: ['source1'],
                // rhs is missing
              },
              top: {
                nodes: ['defaultSequence'],
              },
            },
          },
        ],
      });

      // Should not throw
      const result = loadGTOGraph(dto as never);

      expect(result.nodes.size).toBe(1);
      expect(warnSpy).toHaveBeenCalledWith(
        'connections object has malformed evaluation: missing or invalid lhs/rhs arrays',
      );

      warnSpy.mockRestore();
    });

    it('GTO-CONN-005: connections top.nodes used as root fallback when viewNode not set', () => {
      const sequenceNode = {
        id: 'seq-id',
        type: 'RVSequenceGroup',
        name: 'defaultSequence',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [] as unknown[],
        outputs: [{ name: 'some-output' }], // Has outputs, so leaf heuristic won't find it
        connectInput: vi.fn(),
        disconnectInput: vi.fn(),
      };

      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockImplementation((type: string) => {
        if (type === 'RVSequenceGroup') return sequenceNode as never;
        return {
          id: `other-${Date.now()}-${Math.random()}`,
          type,
          name: 'other',
          properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
          inputs: [],
          outputs: [{ name: 'out' }], // Also has outputs
        } as never;
      });

      const dto = createMockDTO({
        // No viewNode specified in session
        sessions: [{ name: 'Test' }],
        objects: [
          { name: 'source1', protocol: 'RVFileSource', components: {} },
          { name: 'defaultSequence', protocol: 'RVSequenceGroup', components: {} },
          {
            name: 'connections',
            protocol: 'connection',
            components: {
              evaluation: {
                lhs: ['source1'],
                rhs: ['defaultSequence'],
              },
              top: {
                nodes: ['defaultSequence'],
              },
            },
          },
        ],
      });

      const result = loadGTOGraph(dto as never);

      // top.nodes from connections should be used as root fallback
      expect(result.rootNode).toBe(sequenceNode);
    });

    it('GTO-CONN-006: connections with multiple edges wires all sources', () => {
      const sources: Record<string, unknown>[] = [];
      const sequenceNode = {
        id: 'seq-id',
        type: 'RVSequenceGroup',
        name: 'defaultSequence',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [] as unknown[],
        outputs: [] as unknown[],
        connectInput: vi.fn(),
        disconnectInput: vi.fn(),
      };

      let sourceCount = 0;
      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockImplementation((type: string) => {
        if (type === 'RVFileSource') {
          sourceCount++;
          const src = {
            id: `source${sourceCount}-id`,
            type: 'RVFileSource',
            name: `source${sourceCount}`,
            properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
            inputs: [] as unknown[],
            outputs: [] as unknown[],
            connectInput: vi.fn(),
            disconnectInput: vi.fn(),
          };
          sources.push(src);
          return src as never;
        }
        if (type === 'RVSequenceGroup') return sequenceNode as never;
        return null;
      });

      const dto = createMockDTO({
        sessions: [{ name: 'Test', viewNode: 'defaultSequence' }],
        objects: [
          { name: 'source1', protocol: 'RVFileSource', components: {} },
          { name: 'source2', protocol: 'RVFileSource', components: {} },
          { name: 'source3', protocol: 'RVFileSource', components: {} },
          // No mode.inputs on the sequence
          { name: 'defaultSequence', protocol: 'RVSequenceGroup', components: {} },
          // All three sources connected via connections object
          {
            name: 'connections',
            protocol: 'connection',
            components: {
              evaluation: {
                lhs: ['source1', 'source2', 'source3'],
                rhs: ['defaultSequence', 'defaultSequence', 'defaultSequence'],
              },
              top: {
                nodes: ['defaultSequence'],
              },
            },
          },
        ],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.nodes.size).toBe(4); // 3 sources + 1 sequence
      expect(result.rootNode).toBe(sequenceNode);
      // Verify all 3 sources were connected to the sequence
      expect(sequenceNode.connectInput).toHaveBeenCalledTimes(3);
      expect(sources).toHaveLength(3);
      for (const src of sources) {
        expect(sequenceNode.connectInput).toHaveBeenCalledWith(src);
      }
    });

    it('GTO-CONN-007: connection object with no evaluation component is handled gracefully', () => {
      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockImplementation((type: string) => {
        return {
          id: `${type}-${Date.now()}-${Math.random()}`,
          type,
          name: 'node',
          properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
          inputs: [],
          outputs: [],
        } as never;
      });

      const dto = createMockDTO({
        sessions: [{ name: 'Test' }],
        objects: [
          { name: 'source1', protocol: 'RVFileSource', components: {} },
          // Connection object with only top, no evaluation
          {
            name: 'connections',
            protocol: 'connection',
            components: {
              top: {
                nodes: ['source1'],
              },
            },
          },
        ],
      });

      // Should not throw
      const result = loadGTOGraph(dto as never);
      expect(result.nodes.size).toBe(1);
    });

    it('GTO-CONN-008: mismatched lhs/rhs array lengths uses minimum length', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const source1 = {
        id: 'source1-id',
        type: 'RVFileSource',
        name: 'source1',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [] as unknown[],
        outputs: [] as unknown[],
        connectInput: vi.fn(),
        disconnectInput: vi.fn(),
      };

      const sequenceNode = {
        id: 'seq-id',
        type: 'RVSequenceGroup',
        name: 'defaultSequence',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [] as unknown[],
        outputs: [] as unknown[],
        connectInput: vi.fn(),
        disconnectInput: vi.fn(),
      };

      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockImplementation((type: string) => {
        if (type === 'RVFileSource') return source1 as never;
        if (type === 'RVSequenceGroup') return sequenceNode as never;
        return null;
      });

      const dto = createMockDTO({
        sessions: [{ name: 'Test', viewNode: 'defaultSequence' }],
        objects: [
          { name: 'source1', protocol: 'RVFileSource', components: {} },
          { name: 'defaultSequence', protocol: 'RVSequenceGroup', components: {} },
          // lhs has 2 entries, rhs has 1 -- should only create 1 edge
          {
            name: 'connections',
            protocol: 'connection',
            components: {
              evaluation: {
                lhs: ['source1', 'nonexistent'],
                rhs: ['defaultSequence'],
              },
              top: {
                nodes: ['defaultSequence'],
              },
            },
          },
        ],
      });

      // Should not throw
      const result = loadGTOGraph(dto as never);

      expect(result.nodes.size).toBe(2);
      expect(result.rootNode).toBe(sequenceNode);
      // Only 1 edge should be created (min of lhs=2, rhs=1), wiring source1 -> defaultSequence
      expect(sequenceNode.connectInput).toHaveBeenCalledWith(source1);
      expect(sequenceNode.connectInput).toHaveBeenCalledTimes(1);
      // Verify warning about mismatched lengths was emitted
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('mismatched lhs/rhs lengths'));

      warnSpy.mockRestore();
    });
  });

  describe('getGraphSummary', () => {
    it('returns formatted summary string', () => {
      const mockResult: GTOParseResult = {
        graph: {} as never,
        nodes: new Map([
          ['node1', { name: 'Node 1', type: 'RVFileSource', inputs: [] } as never],
          ['node2', { name: 'Node 2', type: 'RVSequenceGroup', inputs: [{ name: 'Node 1' }] } as never],
        ]),
        rootNode: { name: 'Node 2' } as never,
        skippedNodes: [],
        degradedModes: [],
        sessionInfo: { name: 'TestSession' },
      };

      const summary = getGraphSummary(mockResult);

      expect(summary).toContain('Session: TestSession');
      expect(summary).toContain('Nodes: 2');
      expect(summary).toContain('Root: Node 2');
      expect(summary).toContain('node1 (RVFileSource)');
      expect(summary).toContain('node2 (RVSequenceGroup)');
    });

    it('handles no root node', () => {
      const mockResult: GTOParseResult = {
        graph: {} as never,
        nodes: new Map(),
        rootNode: null,
        skippedNodes: [],
        degradedModes: [],
        sessionInfo: { name: 'EmptySession' },
      };

      const summary = getGraphSummary(mockResult);

      expect(summary).toContain('Root: none');
    });
  });

  describe('bgColor parsing', () => {
    it('parses bgColor from session component', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'BgColorSession',
            bgColor: [0.5, 0.5, 0.5, 1.0],
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.bgColor).toEqual([0.5, 0.5, 0.5, 1.0]);
    });

    it('returns undefined bgColor when not present in session', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'NoBgColorSession',
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.bgColor).toBeUndefined();
    });

    it('ignores bgColor with fewer than 4 components', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'ShortBgColorSession',
            bgColor: [0.5, 0.5],
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.bgColor).toBeUndefined();
    });

    it('parses bgColor with custom RGBA values', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'CustomBgSession',
            bgColor: [0.1, 0.2, 0.3, 0.8],
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.bgColor).toEqual([0.1, 0.2, 0.3, 0.8]);
    });

    it('rejects bgColor containing NaN values', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'NaNBgColorSession',
            bgColor: [NaN, 0.5, 0.5, 1.0],
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.bgColor).toBeUndefined();
    });

    it('preserves bgColor values outside 0-1 range (HDR scene-referred)', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'HDRBgColorSession',
            bgColor: [1.5, -0.1, 0.5, 1.0],
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.bgColor).toEqual([1.5, -0.1, 0.5, 1.0]);
    });

    it('uses first 4 elements when bgColor array has more than 4', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'LongBgColorSession',
            bgColor: [0.5, 0.5, 0.5, 1.0, 0.5],
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.bgColor).toEqual([0.5, 0.5, 0.5, 1.0]);
    });

    it('returns undefined bgColor when property value is null', () => {
      const dto = createMockDTO({
        sessions: [
          {
            name: 'NullBgColorSession',
            bgColor: null as unknown as number[],
          },
        ],
        objects: [],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.sessionInfo.bgColor).toBeUndefined();
    });
  });

  describe('RVStackGroup per-layer opacity and visibility parsing', () => {
    function createStackNode() {
      const setValueCalls: Array<[string, unknown]> = [];
      const node = {
        id: 'stack-id',
        type: 'RVStackGroup',
        name: 'stack',
        properties: {
          has: vi.fn().mockReturnValue(true),
          setValue: vi.fn((key: string, value: unknown) => {
            setValueCalls.push([key, value]);
          }),
        },
        inputs: [] as unknown[],
        outputs: [],
        connectInput: vi.fn(),
        disconnectInput: vi.fn(),
      };
      return { node, setValueCalls };
    }

    it('parses per-layer opacities from layerOutput component', () => {
      const { node, setValueCalls } = createStackNode();
      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockReturnValue(node as never);

      const dto = createMockDTO({
        sessions: [{ name: 'TestSession' }],
        objects: [
          {
            name: 'stack',
            protocol: 'RVStackGroup',
            components: {
              layerOutput: { opacity: [1.0, 0.5, 0.75] },
            },
          },
        ],
      });

      loadGTOGraph(dto as never);

      const opacityCall = setValueCalls.find(([key]) => key === 'layerOpacities');
      expect(opacityCall).toBeDefined();
      expect(opacityCall![1]).toEqual([1.0, 0.5, 0.75]);
    });

    it('parses per-layer visibility from layerOutput component', () => {
      const { node, setValueCalls } = createStackNode();
      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockReturnValue(node as never);

      const dto = createMockDTO({
        sessions: [{ name: 'TestSession' }],
        objects: [
          {
            name: 'stack',
            protocol: 'RVStackGroup',
            components: {
              layerOutput: { visible: [1, 0, 1] },
            },
          },
        ],
      });

      loadGTOGraph(dto as never);

      const visibleCall = setValueCalls.find(([key]) => key === 'layerVisible');
      expect(visibleCall).toBeDefined();
      expect(visibleCall![1]).toEqual([true, false, true]);
    });

    it('does not read opacities from output component (regression)', () => {
      const { node, setValueCalls } = createStackNode();
      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockReturnValue(node as never);

      const dto = createMockDTO({
        sessions: [{ name: 'TestSession' }],
        objects: [
          {
            name: 'stack',
            protocol: 'RVStackGroup',
            components: {
              output: { opacity: [0.5, 0.3] },
            },
          },
        ],
      });

      loadGTOGraph(dto as never);

      const opacityCall = setValueCalls.find(([key]) => key === 'layerOpacities');
      expect(opacityCall).toBeUndefined();
    });

    it('parses both opacities and visibility together', () => {
      const { node, setValueCalls } = createStackNode();
      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockReturnValue(node as never);

      const dto = createMockDTO({
        sessions: [{ name: 'TestSession' }],
        objects: [
          {
            name: 'stack',
            protocol: 'RVStackGroup',
            components: {
              layerOutput: { opacity: [1.0, 0.5], visible: [1, 0] },
            },
          },
        ],
      });

      loadGTOGraph(dto as never);

      const opacityCall = setValueCalls.find(([key]) => key === 'layerOpacities');
      expect(opacityCall).toBeDefined();
      expect(opacityCall![1]).toEqual([1.0, 0.5]);

      const visibleCall = setValueCalls.find(([key]) => key === 'layerVisible');
      expect(visibleCall).toBeDefined();
      expect(visibleCall![1]).toEqual([true, false]);
    });
  });

  describe('skippedNodes tracking (Issue #20)', () => {
    it('GTO-SKIP-001: reports unregistered node types in skippedNodes', () => {
      // RVOCIO is mapped in PROTOCOL_TO_NODE_TYPE but not registered in NodeFactory
      vi.spyOn(NodeFactory, 'isRegistered').mockImplementation((type: string) => type === 'RVSequenceGroup');
      vi.spyOn(NodeFactory, 'create').mockReturnValue({
        type: 'RVSequenceGroup',
        name: 'seq',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [],
        outputs: [],
      } as never);

      const dto = createMockDTO({
        sessions: [{ name: 'TestSession' }],
        objects: [
          { name: 'seq', protocol: 'RVSequenceGroup', components: { mode: { inputs: [] } } },
          { name: 'ocio1', protocol: 'RVOCIO', components: { mode: { inputs: [] } } },
          { name: 'ocio2', protocol: 'RVOCIO', components: { mode: { inputs: [] } } },
          { name: 'clarity1', protocol: 'RVClarity', components: { mode: { inputs: [] } } },
        ],
      });

      const result = loadGTOGraph(dto as never);

      // Should have 3 skipped nodes (2 RVOCIO + 1 RVClarity)
      const unregistered = result.skippedNodes.filter((s) => s.reason === 'unregistered_type');
      expect(unregistered).toHaveLength(3);
      expect(unregistered.map((s) => s.protocol)).toContain('RVOCIO');
      expect(unregistered.map((s) => s.protocol)).toContain('RVClarity');

      // Should contain the node names
      expect(unregistered.map((s) => s.name)).toContain('ocio1');
      expect(unregistered.map((s) => s.name)).toContain('ocio2');
      expect(unregistered.map((s) => s.name)).toContain('clarity1');

      // mappedType should be set
      for (const s of unregistered) {
        expect(s.mappedType).toBeTruthy();
      }
    });

    it('GTO-SKIP-001b: nodes whose settings are read from the file are not reported as lost', () => {
      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(false);

      const dto = createMockDTO({
        sessions: [{ name: 'TestSession' }],
        objects: [
          { name: 'paint', protocol: 'RVPaint', components: { mode: { inputs: [] } } },
          { name: 'color', protocol: 'RVColor', components: { mode: { inputs: [] } } },
          { name: 'displayGroup', protocol: 'RVDisplayGroup', components: { mode: { inputs: [] } } },
          { name: 'ocio', protocol: 'RVOCIO', components: { mode: { inputs: [] } } },
        ],
      });

      const { skippedNodes } = loadGTOGraph(dto as never);

      expect(skippedNodes.map((s) => [s.name, s.reason])).toEqual([
        ['paint', 'read_as_settings'],
        ['color', 'read_as_settings'],
        ['displayGroup', 'read_as_settings'],
        ['ocio', 'unregistered_type'],
      ]);
      expect(formatSkippedNodesWarning(skippedNodes)).toBe('1 node(s) were skipped during import: 1 RVOCIO');
    });

    describe('a session saved by desktop RV', () => {
      const saved = desktopSession.replace(/\r\n/g, '\n');

      function warningAfter(protocol: string, from: string, to: string): string | null {
        const start = saved.indexOf(` : ${protocol} (`);
        const at = saved.indexOf(from, start);
        expect(start, protocol).toBeGreaterThan(-1);
        expect(at, from).toBeGreaterThan(start);

        const reader = new SimpleReader();
        reader.open(saved.slice(0, at) + to + saved.slice(at + from.length));
        const { skippedNodes } = loadGTOGraph(new GTODTO(reader.result));
        // Sources and groups are not registered in this file.
        return formatSkippedNodesWarning(skippedNodes.filter((s) => !/Group$|Source$/.test(s.protocol)));
      }

      it('GTO-SKIP-001c: nodes left at their defaults give no warning', () => {
        expect(warningAfter('RVRetime', 'float scale = 1', 'float scale = 1')).toBeNull();
      });

      it.each([
        ['RVRetime', 'float scale = 1', 'float scale = 2'],
        ['RVRetime', 'int active = 0', 'int active = 1'],
        ['RVLookLUT', 'int active = 0', 'int active = 1'],
        ['RVCacheLUT', 'int active = 0', 'int active = 1'],
        ['RVSourceStereo', 'float relativeOffset = 0', 'float relativeOffset = 0.1'],
        ['RVSourceStereo', 'int flop = 0', 'int flop = 1'],
        ['RVOverlay', 'overlay\n    {', 'matte { int show = 1 }\n    overlay\n    {'],
        ['RVDispTransform2D', '[ [ 0 0 ] ]', '[ [ 0.5 0 ] ]'],
        ['RVSoundTrack', 'int mute = 0', 'int mute = 1'],
      ])('GTO-SKIP-001d: a changed %s is reported (%s to %s)', (protocol, from, to) => {
        expect(warningAfter(protocol, from, to)).toBe(`1 node(s) were skipped during import: 1 ${protocol}`);
      });
    });

    it('GTO-SKIP-002: reports unmapped protocols in skippedNodes', () => {
      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(false);

      const dto = createMockDTO({
        sessions: [{ name: 'TestSession' }],
        objects: [{ name: 'custom1', protocol: 'SomeCustomPlugin', components: { mode: { inputs: [] } } }],
      });

      const result = loadGTOGraph(dto as never);

      const unmapped = result.skippedNodes.filter((s) => s.reason === 'unmapped_protocol');
      expect(unmapped).toHaveLength(1);
      expect(unmapped[0]!.protocol).toBe('SomeCustomPlugin');
      expect(unmapped[0]!.mappedType).toBeNull();
    });

    it('GTO-SKIP-003: returns empty skippedNodes when all nodes are supported', () => {
      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockReturnValue({
        type: 'RVSequenceGroup',
        name: 'seq',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [],
        outputs: [],
      } as never);

      const dto = createMockDTO({
        sessions: [{ name: 'TestSession' }],
        objects: [{ name: 'seq', protocol: 'RVSequenceGroup', components: { mode: { inputs: [] } } }],
      });

      const result = loadGTOGraph(dto as never);

      expect(result.skippedNodes).toEqual([]);
    });

    it('GTO-SKIP-004: console.warn is emitted for unregistered nodes', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(NodeFactory, 'isRegistered').mockImplementation((type: string) => type === 'RVSequenceGroup');
      vi.spyOn(NodeFactory, 'create').mockReturnValue({
        type: 'RVSequenceGroup',
        name: 'seq',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [],
        outputs: [],
      } as never);

      const dto = createMockDTO({
        sessions: [{ name: 'TestSession' }],
        objects: [
          { name: 'seq', protocol: 'RVSequenceGroup', components: { mode: { inputs: [] } } },
          { name: 'ocio1', protocol: 'RVOCIO', components: { mode: { inputs: [] } } },
        ],
      });

      loadGTOGraph(dto as never);

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Skipped 1 mapped-but-unimplemented node(s)'));
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('RVOCIO'));

      warnSpy.mockRestore();
    });

    it('GTO-SKIP-005: no console.warn when all nodes are supported', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(NodeFactory, 'isRegistered').mockReturnValue(true);
      vi.spyOn(NodeFactory, 'create').mockReturnValue({
        type: 'RVSequenceGroup',
        name: 'seq',
        properties: { has: vi.fn().mockReturnValue(false), setValue: vi.fn() },
        inputs: [],
        outputs: [],
      } as never);

      const dto = createMockDTO({
        sessions: [{ name: 'TestSession' }],
        objects: [{ name: 'seq', protocol: 'RVSequenceGroup', components: { mode: { inputs: [] } } }],
      });

      loadGTOGraph(dto as never);

      expect(warnSpy).not.toHaveBeenCalledWith(expect.stringContaining('mapped-but-unimplemented'));

      warnSpy.mockRestore();
    });

    it('GTO-SKIP-006: getGraphSummary includes skipped nodes section', () => {
      const mockResult: GTOParseResult = {
        graph: {} as never,
        nodes: new Map(),
        rootNode: null,
        skippedNodes: [
          { name: 'color1', protocol: 'RVColor', mappedType: 'RVColor', reason: 'unregistered_type' },
          { name: 'xform1', protocol: 'RVTransform2D', mappedType: 'RVTransform2D', reason: 'unregistered_type' },
        ],
        degradedModes: [],
        sessionInfo: { name: 'TestSession' },
      };

      const summary = getGraphSummary(mockResult);

      expect(summary).toContain('Skipped: 2');
      expect(summary).toContain('color1 (RVColor) - unregistered_type');
      expect(summary).toContain('xform1 (RVTransform2D) - unregistered_type');
    });
  });

  describe('formatSkippedNodesWarning', () => {
    it('GTO-WARN-001: returns null when no meaningful nodes skipped', () => {
      expect(formatSkippedNodesWarning([])).toBeNull();
    });

    it('GTO-WARN-002: returns null when only unmapped protocols skipped', () => {
      const skipped: SkippedNodeInfo[] = [
        { name: 'x', protocol: 'UnknownPlugin', mappedType: null, reason: 'unmapped_protocol' },
      ];
      expect(formatSkippedNodesWarning(skipped)).toBeNull();
    });

    it('GTO-WARN-003: returns summary for unregistered types', () => {
      const skipped: SkippedNodeInfo[] = [
        { name: 'c1', protocol: 'RVColor', mappedType: 'RVColor', reason: 'unregistered_type' },
        { name: 'c2', protocol: 'RVColor', mappedType: 'RVColor', reason: 'unregistered_type' },
        { name: 'x1', protocol: 'RVTransform2D', mappedType: 'RVTransform2D', reason: 'unregistered_type' },
      ];
      const msg = formatSkippedNodesWarning(skipped);
      expect(msg).toBe('3 node(s) were skipped during import: 2 RVColor, 1 RVTransform2D');
    });

    it('GTO-WARN-004: includes creation_failed nodes in warning', () => {
      const skipped: SkippedNodeInfo[] = [
        { name: 'f1', protocol: 'RVColor', mappedType: 'RVColor', reason: 'creation_failed' },
      ];
      const msg = formatSkippedNodesWarning(skipped);
      expect(msg).toContain('1 node(s) were skipped');
      expect(msg).toContain('RVColor');
    });
  });

  describe('formatDegradedModesWarning', () => {
    it('GTO-DEGRADE-001: returns null when no modes degraded', () => {
      expect(formatDegradedModesWarning([])).toBeNull();
    });

    it('GTO-DEGRADE-002: reports dissolve degradation', () => {
      const degraded: DegradedModeInfo[] = [
        { nodeName: 'stack_000', originalMode: 'dissolve', fallbackMode: 'normal' },
      ];
      const msg = formatDegradedModesWarning(degraded);
      expect(msg).toContain('1 composite mode(s) were degraded');
      expect(msg).toContain('"dissolve"');
      expect(msg).toContain('"normal"');
      expect(msg).toContain('Compositing may differ from OpenRV');
    });

    it('GTO-DEGRADE-003: reports topmost degradation', () => {
      const degraded: DegradedModeInfo[] = [{ nodeName: 'stack_001', originalMode: 'topmost', fallbackMode: 'normal' }];
      const msg = formatDegradedModesWarning(degraded);
      expect(msg).toContain('1 composite mode(s) were degraded');
      expect(msg).toContain('"topmost"');
      expect(msg).toContain('"normal"');
    });

    it('GTO-DEGRADE-004: deduplicates identical degradation descriptions', () => {
      const degraded: DegradedModeInfo[] = [
        { nodeName: 'stack_000', originalMode: 'dissolve', fallbackMode: 'normal' },
        { nodeName: 'stack_001', originalMode: 'dissolve', fallbackMode: 'normal' },
      ];
      const msg = formatDegradedModesWarning(degraded);
      expect(msg).toContain('2 composite mode(s) were degraded');
      // Should only list "dissolve" → "normal" once (deduplicated)
      const matches = msg!.match(/"dissolve"/g);
      expect(matches).toHaveLength(1);
    });

    it('GTO-DEGRADE-005: reports multiple different degraded modes', () => {
      const degraded: DegradedModeInfo[] = [
        { nodeName: 'stack_000', originalMode: 'dissolve', fallbackMode: 'normal' },
        { nodeName: 'stack_001', originalMode: 'topmost', fallbackMode: 'normal' },
      ];
      const msg = formatDegradedModesWarning(degraded);
      expect(msg).toContain('2 composite mode(s) were degraded');
      expect(msg).toContain('"dissolve"');
      expect(msg).toContain('"topmost"');
    });
  });

  // -------------------------------------------------------------------------
  // resolveAvailableFile — duplicate basename resolution (#414)
  // -------------------------------------------------------------------------
  describe('resolveAvailableFile', () => {
    it('RESOLVE-001: returns the single file when basename matches', () => {
      const file = new File(['data'], 'video.mp4');
      const map = new Map<string, File[]>();
      map.set('video.mp4', [file]);

      const result = resolveAvailableFile('/projects/shot01/video.mp4', map);
      expect(result).toBe(file);
    });

    it('RESOLVE-002: returns undefined when basename is not in the map', () => {
      const map = new Map<string, File[]>();
      map.set('other.mp4', [new File(['x'], 'other.mp4')]);

      const result = resolveAvailableFile('/path/to/video.mp4', map);
      expect(result).toBeUndefined();
    });

    it('RESOLVE-003: returns undefined for empty map', () => {
      const map = new Map<string, File[]>();
      const result = resolveAvailableFile('/path/to/video.mp4', map);
      expect(result).toBeUndefined();
    });

    it('RESOLVE-004: two files with different basenames both resolve correctly', () => {
      const fileA = new File(['a'], 'shot_a.exr');
      const fileB = new File(['b'], 'shot_b.exr');
      const map = new Map<string, File[]>();
      map.set('shot_a.exr', [fileA]);
      map.set('shot_b.exr', [fileB]);

      expect(resolveAvailableFile('/renders/shot_a.exr', map)).toBe(fileA);
      expect(resolveAvailableFile('/renders/shot_b.exr', map)).toBe(fileB);
    });

    it('RESOLVE-005: duplicate basenames — picks file with longest matching path suffix', () => {
      // Simulate two files with the same basename but different relative paths
      const fileFromShotA = new File(['a'], 'plate.exr');
      Object.defineProperty(fileFromShotA, 'webkitRelativePath', {
        value: 'project/shotA/plate.exr',
      });

      const fileFromShotB = new File(['b'], 'plate.exr');
      Object.defineProperty(fileFromShotB, 'webkitRelativePath', {
        value: 'project/shotB/plate.exr',
      });

      const map = new Map<string, File[]>();
      map.set('plate.exr', [fileFromShotA, fileFromShotB]);

      // Original GTO path references shotB
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const result = resolveAvailableFile('/mnt/renders/project/shotB/plate.exr', map);
      expect(result).toBe(fileFromShotB);

      // Should have warned about duplicate
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Duplicate basename "plate.exr"'));
      warnSpy.mockRestore();
    });

    it('RESOLVE-006: duplicate basenames — emits warning with count', () => {
      const file1 = new File(['a'], 'grade.cdl');
      const file2 = new File(['b'], 'grade.cdl');
      const map = new Map<string, File[]>();
      map.set('grade.cdl', [file1, file2]);

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      resolveAvailableFile('/some/path/grade.cdl', map);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('2 files share this name'));
      warnSpy.mockRestore();
    });

    it('RESOLVE-007: single candidate does not emit a warning', () => {
      const file = new File(['data'], 'video.mp4');
      const map = new Map<string, File[]>();
      map.set('video.mp4', [file]);

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      resolveAvailableFile('/path/video.mp4', map);
      expect(warnSpy).not.toHaveBeenCalled();
      warnSpy.mockRestore();
    });

    it('RESOLVE-008: Windows-style original path resolves correctly against webkitRelativePath', () => {
      const fileA = new File(['a'], 'plate.exr');
      Object.defineProperty(fileA, 'webkitRelativePath', {
        value: 'project/shotA/plate.exr',
      });
      const fileB = new File(['b'], 'plate.exr');
      Object.defineProperty(fileB, 'webkitRelativePath', {
        value: 'project/shotB/plate.exr',
      });

      const map = new Map<string, File[]>();
      map.set('plate.exr', [fileA, fileB]);

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      // Windows-style path in the GTO
      const result = resolveAvailableFile('C:\\renders\\project\\shotA\\plate.exr', map);
      expect(result).toBe(fileA);
      warnSpy.mockRestore();
    });
  });
});
