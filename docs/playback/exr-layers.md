# EXR Multi-Layer and AOV Workflow

OpenRV Web supports multi-layer EXR files with AOV (Arbitrary Output Variable) selection and channel remapping, allowing artists to inspect individual render passes without opening a compositing application.

![EXR file loaded in OpenRV Web](/assets/screenshots/22-exr-loaded.png)

![EXR layer selector with multiple render passes](/assets/screenshots/58-exr-layers.png)

## Multi-Layer EXR Overview

OpenRV Web decodes EXR files using a TypeScript decoder with Float32 HDR precision. Multi-layer EXR files contain multiple named layers, each representing a different render pass or data channel. Common layers include:

| Layer | Purpose |
|-------|---------|
| `beauty` or `rgba` | Final composited render |
| `diffuse` | Diffuse lighting pass |
| `specular` | Specular highlights |
| `reflection` | Mirror and glossy reflections |
| `refraction` | Transparent surface refraction |
| `emission` | Self-illuminating elements |
| `shadow` | Shadow contribution |
| `ambient_occlusion` | AO pass |
| `normal` | Surface normal directions |
| `depth` or `Z` | Depth buffer |
| `motion` | Motion vectors |
| `crypto_*` | Cryptomatte ID masks |

Each layer can contain multiple channels (typically R, G, B, and sometimes A), stored with the naming convention `layerName.channelName` (e.g., `diffuse.R`, `specular.G`).

## Layer Selection UI

When a multi-layer EXR file is loaded, a layer selection dropdown appears in the View tab toolbar. This dropdown lists all available layers extracted from the file.

Select a layer from the dropdown to view that render pass. The viewer updates immediately to display the selected layer's data. Single-channel layers (such as depth or alpha) are displayed as grayscale.

The dropdown works for image sequences too: the layers are read from the first frame, and the chosen layer applies to all frames, in playback, in the scopes and in exports. The picture changes as soon as the current frame is decoded. Sequences opened by URL pattern have no layer selection.

If a layer cannot be decoded, a message says why, and the dropdown goes back to the layer that is shown.

The layer selection dropdown only appears for EXR files with more than one layer. Standard RGB/RGBA EXR files display normally without the dropdown.

What counts as a layer:

- `R`, `G`, `B`, `A` and luminance/chroma channels without a layer name form the layer **RGBA**.
- Any other channel without a layer name, such as `Z` or an object ID, is a layer of its own.
- The same goes for the other channels of a named color layer: `left.Z` next to `left.R`, `left.G` and `left.B` is listed as **left.Z**. Vector layers such as `N.X`, `N.Y`, `N.Z` stay together.
- In a multi-part file, the layers of every part are listed. They are named after the part, followed by the layer name when the part holds several (`depth`, `tech.N`, `tech.P`). Deep tiled parts are left out because they cannot be shown.

The first entry is what the viewer shows when a file is opened: RGBA if there is one, otherwise the layer whose name looks like the finished image (`beauty`, `Combined`, `rgba`...), then any colour layer, then whatever the file has. Multi-part files open on the first part with a picture. This is how files with named layers only, like the multilayer files from Blender, and files with just a depth channel open.

## Channel Remapping

For multi-layer EXR files, OpenRV Web maps layer channels to the display RGBA channels automatically:

- A layer with R, G, B channels maps directly to display RGB
- A layer with R, G, B, A channels maps to display RGBA
- A single-channel layer maps to all three display RGB channels (grayscale display)
- A vector layer maps its components in order: `N.X`, `N.Y`, `N.Z` or `motion.u`, `motion.v` to Red, Green, Blue. Other names map in file order, the first three channels
- Such data layers skip the conversion from the file's color primaries, so their values stay as stored
- Integer (UINT) channels such as object IDs are shown as numbers. Read them with the pixel probe: most IDs are far above 1 and look white. IDs above 16,777,216 are rounded, because the image is stored as 32-bit float
- An alpha channel without any color is shown as a grayscale matte
- In a deep image, depth and ID layers hold the value of the nearest sample instead of a mix

Custom channel remapping is available through the `setChannelRemapping()` API for advanced workflows. This allows mapping arbitrary EXR channels to the display channels -- for example, mapping `specular.R` to Red and `diffuse.G` to Green.

```javascript
// Example: View normal map channels
// (API available for programmatic use)
```

## Layer Parsing

The EXR decoder extracts layer information during decoding:

- `extractLayerInfo()` parses channel names to identify layers
- Layer names are deduced from the channel naming convention (e.g., `diffuse.R` belongs to the `diffuse` layer)
- The `FileSourceNode.getEXRLayers()` method returns the list of available layers
- `FileSourceNode.setEXRLayer()` switches the active layer

## Compression Support

OpenRV Web supports multiple EXR compression methods:

- **PIZ** -- wavelet compression using Huffman, Haar transform, and LUT encoding. Best for grainy or noisy images.
- **DWA** (DWAA/DWAB) -- lossy DCT-based compression of R, G, B and luminance/chroma channels. Alpha, depth and other channels stay lossless. Good for preview-quality images at smaller file sizes.
- **HTJ2K** (HTJ2K256/HTJ2K32) -- lossless JPEG 2000 compression from OpenEXR 3.4. 16-bit channels open; 32-bit ones, such as depth and object IDs, cannot be shown yet.
- **B44** and **B44A** -- lossy compression of half-float channels at a fixed rate. Float and integer channels stay lossless.
- **ZIP** and **ZIPS** -- standard deflate compression.
- **RLE** -- run-length encoding for images with large flat areas.
- **PXR24** -- lossy compression for float channels (lossless for half-float). Truncates 32-bit floats to 24 bits.
- **Uncompressed** (NONE) -- no compression, fastest decode.

## Multi-View EXR

Multi-view EXR files contain separate left and right eye views for stereo 3D workflows. OpenRV Web detects multi-view files and integrates with the stereo viewing system. Each view can contain its own set of layers and channels.

Select the stereo mode (`Shift+3`) to display multi-view EXR content in the available stereo display modes (side-by-side, over/under, anaglyph, etc.).

## Data and Display Windows

EXR files can define separate data windows and display windows:

- **Display window** -- the intended output resolution
- **Data window** -- the region containing actual pixel data (may be smaller or offset)

OpenRV Web visualizes this distinction with the EXR Window Overlay, which draws borders showing both windows. This is useful for compositing review where overscan or region-of-interest rendering produces data windows that differ from the display window.

::: info Pipeline Note
Multi-layer EXR files are the standard delivery format in VFX for render passes (AOVs). Lighting TDs output separate diffuse, specular, reflection, SSS, and utility passes so that compositors can adjust each contribution independently in Nuke. OpenRV Web lets supervisors review all AOVs without opening a comp application, catching issues like missing shadow passes, noisy specular, or incorrect depth ranges early in the pipeline.
:::

::: tip VFX Use Case
When reviewing CG lighting, cycle through the **diffuse** and **specular** layers to evaluate the balance between diffuse fill and specular highlights. Check the **depth** pass with the pixel probe to verify that Z-values are in the expected range for downstream defocus effects. Examine the **cryptomatte** layers to confirm that object/material IDs are correctly assigned before the comp artist builds mattes from them.
:::

## AOV Inspection Workflow

A typical AOV inspection workflow:

1. Load a multi-layer EXR file
2. Start with the beauty pass (usually the default layer)
3. Select different layers from the dropdown to inspect render passes
4. Use channel isolation (e.g., `Shift+G` for green, or the Channel Select dropdown for red/blue) to examine individual channels within a layer
5. Use the pixel probe (`Shift+I`) to read exact Float32 values
6. Compare layers with the A/B switching or wipe tools

## Compositing Use Cases

Multi-layer EXR review in OpenRV Web supports common compositing review tasks:

- **Lighting review** -- compare diffuse and specular passes to evaluate lighting balance
- **Look development** -- inspect beauty alongside reflection and refraction passes
- **Troubleshooting** -- check depth, normal, and motion vector passes for artifacts
- **Matte review** -- examine alpha and cryptomatte layers for holdout accuracy
- **Quality control** -- verify all required AOVs are present and correctly rendered

---

## Related Pages

- [Channel Isolation](channel-isolation.md) -- view individual R/G/B/A/Luminance channels
- [Image Sequences](image-sequences.md) -- play back EXR sequences
- [Pixel Probe](../scopes/pixel-probe.md) -- sample Float32 HDR values
- [File Formats Reference](../reference/file-formats.md) -- all supported formats
