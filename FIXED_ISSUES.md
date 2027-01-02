# Fixed Issues

## Issue #1: Histogram shortcut is broken while the UI still advertises it
## Issue #2: Gamut diagram shortcut is broken while the UI still advertises it
## Issue #3: Scope shortcut hints are stale for waveform as well

**Root cause**: `KeyH`, `KeyW`, and `KeyG` were assigned to both view actions (fit-to-height, fit-to-width, goto-frame) and scope toggles (histogram, waveform, gamut diagram). To avoid conflicts, the scope bindings were placed in a `panel` context that never activates in production, making them permanently dead. The UI still advertised the old single-key shortcuts.

**Fix**: Restored bare H/W/G shortcuts using the context-aware dispatch system. On the QC tab (panel context), H/W/G toggle scopes. On other tabs, H/W/G perform their original actions (fit-to-height/width, goto-frame). Registered in `ContextualKeyboardManager` alongside the existing global bindings.

**Tests added**: 10 new regression tests in `AppKeyboardHandler.test.ts` covering binding definitions, conflict-free verification, direct registration, label generation, and UI hint accuracy.

**Files changed**:
- `src/utils/input/KeyBindings.ts`
- `src/AppKeyboardHandler.ts`
- `src/AppKeyboardHandler.test.ts`
- `src/App.ts`
- `src/ui/components/ScopesControl.ts`
- `features/keyboard-shortcuts.md`

## Issue #10: The context system has production-dead branches that tests and bindings still rely on

**Root cause**: The `BindingContext` type included dead contexts (`timeline`, `channel`, `annotate`) that no production tab switching ever activated. Bindings referencing these contexts could never fire, and tests used them freely, diverging from real app behavior.

**Fix**:
- Removed `timeline`, `channel`, and `annotate` from the `BindingContext` type union
- Removed dead `context: 'timeline'` from `timeline.setOutPoint` and `timeline.resetInOut` (they should work globally)
- Changed `context: 'annotate'` to `context: 'paint'` on `notes.addNote` (Annotate tab maps to `paint` in production)
- Updated all tests to use only production-valid contexts
- Added documentation mapping production tabs to contexts

**Tests added**: 5 regression tests (`KB-U090` through `KB-U094`) verifying no binding references a dead context and specific bindings have correct context restrictions.

**Files changed**:
- `src/utils/input/KeyBindings.ts`
- `src/utils/input/ActiveContextManager.ts`
- `src/utils/input/ContextualKeyboardManager.ts`
- `src/utils/input/ActiveContextManager.test.ts`
- `src/utils/input/ContextualKeyboardManager.test.ts`
- `src/__e2e__/ActiveContextManager.e2e.test.ts`
- `src/KeyboardWiring.test.ts`

## Issue #17: DCC media loading derives the display name with POSIX-only path splitting
## Issue #21: POSIX-only basename extraction also exists in the core source nodes

**Root cause**: Path basename extraction used `.split('/').pop()` which doesn't handle Windows paths, URLs with query strings/fragments, or trailing separators.

**Fix**: Enhanced the shared `basename()` utility in `src/utils/path.ts` to strip URL query/fragment, handle both POSIX and Windows separators, and skip trailing separators. Replaced remaining inline split patterns in `Session.ts` and `GTOGraphLoader.ts` with the shared utility.

**Tests added**: 8 new tests in `src/utils/path.test.ts` covering Windows paths, URLs with query strings/fragments, trailing slashes, edge cases.

**Files changed**:
- `src/utils/path.ts`
- `src/utils/path.test.ts`
- `src/core/session/Session.ts`
- `src/core/session/GTOGraphLoader.ts`

## Issue #224: HDR output mode UI can claim a mode change even when the renderer rejects it

**Root cause**: `ToneMappingControl.setHDROutputMode()` optimistically updated internal state and UI before emitting `hdrModeChanged`. The wiring logged a warning on renderer rejection but never reverted the UI.

**Fix**: Changed `hdrModeChanged` event to include `previousMode`. Added `syncHDROutputMode()` method to ToneMappingControl (following existing `sync*` pattern). Wiring now reverts UI via `syncHDROutputMode(previousMode)` when the renderer rejects the mode.

**Tests added**: 6 new ToneMappingControl tests + 1 new AppViewWiring test covering success/failure paths.

## Issue #225: Changing HDR output mode does not schedule a viewer redraw

**Status**: Already fixed in the codebase. `Viewer.setHDROutputMode()` already calls `scheduleRender()` on success. Verified by existing tests VWR-HDR-004 and VWR-HDR-005.

**Files changed**:
- `src/ui/components/ToneMappingControl.ts`
- `src/ui/components/ToneMappingControl.test.ts`
- `src/AppViewWiring.ts`
- `src/AppViewWiring.test.ts`
- `src/hdr-acceptance-criteria.test.ts`

## Issue #281: MXF is still registered as a decoder even though the decode result is only a 1x1 placeholder

**Root cause**: `'mxf'` was listed in the `BuiltinFormatName` type union and `DecoderOptionsMap` even though the MXF "decoder" only returned a dummy 1x1 image. This made `decodeAs('mxf')` compile but produce fake frames.

**Fix**: Removed `'mxf'` from `BuiltinFormatName` and `DecoderOptionsMap`. MXF metadata parsing via `MXFDemuxer` (isMXFFile, parseMXFHeader, demuxMXF) remains fully functional.

**Tests added**: 4 regression tests verifying MXF is excluded from the decode path.

**Files changed**:
- `src/formats/DecoderRegistry.ts`
- `src/formats/DecoderRegistry.test.ts`

## Issue #280: Published scripting docs expose `openrv.color` LUT methods that don't exist
## Issue #282: Multiple shipped color scripting pages document methods that don't exist

**Root cause**: Docs documented planned API methods (loadLUT, resetCDL, setDisplayProfile, setOCIOState, setToneMapping, exportCurvesJSON, etc.) as if they were available on `window.openrv.color`, but ColorAPI only exposes adjustments, CDL, and curves.

**Fix**: Updated all 6 color doc files to clearly mark unimplemented methods as "Planned API (not yet available)" with banners, and added available methods lists and workarounds where possible.

**Tests added**: 1 regression test verifying the exact public surface of ColorAPI (9 real methods exist, 13 documented-but-unimplemented are undefined).

**Files changed**:
- `docs/color/lut.md`
- `docs/color/cdl.md`
- `docs/color/display-profiles.md`
- `docs/color/ocio.md`
- `docs/color/tone-mapping.md`
- `docs/color/curves.md`
- `src/api/OpenRVAPI.test.ts`

## Issue #284: Overlays docs publish `openrv.matte.enable()` but it doesn't exist in public API

**Fix**: Implemented matte overlay API on `ViewAPI` with `setMatte()`, `clearMatte()`, `getMatte()` methods. Wired through Viewer to existing MatteOverlay. Updated docs with working examples.

**Tests added**: 14 regression tests (API-U060M through API-U073M) covering enable/disable/query, validation, clamping, dispose.

**Files changed**:
- `src/api/ViewAPI.ts`
- `src/api/types.ts`
- `src/ui/components/Viewer.ts`
- `src/api/OpenRVAPI.test.ts`
- `docs/advanced/overlays.md`

## Issue #285: Scripting guide's `exposureCheck()` can hang due to seek-before-subscribe race

**Fix**: Rewrote example in `docs/advanced/scripting-api.md` to subscribe to `frameChange` before calling `seek()`.

## Issue #286: Plugin examples don't match the actual plugin registration API shape

**Fix**: Updated all 6 plugin examples to use `manifest: { ... }` wrapper and correct `registerExporter(name, exporter)` two-arg signature. Added 3 regression tests.

**Files changed**:
- `docs/advanced/overlays.md`
- `docs/advanced/scripting-api.md`
- `src/plugin/PluginRegistry.test.ts`

## Issue #297: Session docs overclaim `.orvproject` captures complete state

**Fix**: Changed "captures every aspect" to "captures most of" and added Known Omissions section listing all 17 viewer states the serializer does not persist.

## Issue #298: Session-compatibility guide claims graph persistence that doesn't exist

**Fix**: Clarified that graph serialization is implemented but only present for multi-source/imported sessions, not simple single-file viewing.

## Issue #299: `AutoSaveManager` emits `recoveryAvailable` but production never subscribes

**Fix**: Added JSDoc annotation explaining the event is emitted but production uses polling instead. Updated docs to not reference the event as user-facing.

## Issue #300: Save-project shortcut guidance is inconsistent

**Fix**: Removed false `Ctrl+S`/`Ctrl+Shift+S` save-project claims from docs and header tooltip. No project-save shortcut exists — documented accurately.

**Tests added**: 4 keybinding tests (KB-U100-103) + 1 header tooltip test (HDR-U201).

**Files changed**:
- `docs/advanced/session-management.md`
- `docs/guides/session-compatibility.md`
- `features/session-management.md`
- `src/core/session/AutoSaveManager.ts`
- `src/ui/components/layout/HeaderBar.ts`
- `src/utils/input/KeyBindings.test.ts`
- `src/ui/components/layout/HeaderBar.test.ts`

## Issue #295: Plugin `app:stop` and `app:error` events never fire

**Root cause**: Both events ARE fully wired end-to-end in production — the original annotations were incorrect.
- `app:stop`: PlaybackAPI.stop() → Session.stop() → emit('playbackStopped') → EventsAPI → PluginEventBus
- `app:error`: SessionPlayback/Media/PlaybackEngine emit audioError/unsupportedCodec/representationError/frameDecodeTimeout → Session → EventsAPI.emitError() → PluginEventBus

**Fix**: Removed all "planned/not yet emitted" annotations. Marked both events as Active in docs. Added 5 tests proving the full event chain works.

## Issue #296: Generated API reference leaks dev-only `HotReloadManager`

**Fix**: Marked HotReloadManager section as "Dev-only / Internal" in `docs/api/index.md` with a warning blockquote. Added test verifying it's not exported from the public API.

**Tests added**: 2 forward-compatibility tests for plugin events + 1 export test for HotReloadManager.

**Files changed**:
- `src/plugin/PluginEventBus.ts`
- `src/plugin/PluginEventBus.test.ts`
- `src/api/exports.test.ts` (new)
- `docs/api/index.md`

## Issue #292: Docs advertise `playlistEnded` event not exposed in public API

**Root cause**: `PlaylistManager` emitted `playlistEnded` internally but it was never bridged to the public `EventsAPI`.

**Fix**: Added `playlistEnded` to `OpenRVEventName` type, `VALID_EVENTS` set, and `wireInternalEvents()`. Forwarded PlaylistManager event through Session to EventsAPI.

**Tests added**: 6 regression tests (API-U292a-f) covering event name validity, subscribe/unsubscribe, firing, dispose cleanup, once().

**Files changed**:
- `src/api/EventsAPI.ts`
- `src/api/OpenRVAPI.test.ts`
- `src/core/session/SessionTypes.ts`
- `src/AppPlaybackWiring.ts`

## Issue #294: `window.openrv.version` is hardcoded to `1.0.0`

**Root cause**: `OpenRVAPI.version` was hardcoded `'1.0.0'` while `package.json` declares `0.1.0`.

**Fix**: Both `ENGINE_VERSION` and `OpenRVAPI.version` now derive from `package.json` via `resolveJsonModule`. Single source of truth.

**Tests added**: 1 regression test verifying ENGINE_VERSION matches package.json.

**Files changed**:
- `src/api/OpenRVAPI.ts`
- `src/api/OpenRVAPI.test.ts`
- `src/plugin/version.ts`
- `src/plugin/version.test.ts`
- `tsconfig.json`

## Issue #293: `window.openrv.plugins.list()` includes disposed plugins

**Root cause**: `getRegisteredIds()` returned all keys without filtering by state.

**Fix**: Filter out entries with `state === 'disposed'` in `getRegisteredIds()`.

**Tests added**: 3 regression tests (PREG-031a/b/c) for disposed, registered-only, and active plugins.

**Files changed**:
- `src/plugin/PluginRegistry.ts`
- `src/plugin/PluginRegistry.test.ts`

## Issue #288: Plugin scripting guide omits required `activate(id)` step

**Fix**: Added `openrv.plugins.activate(id)` calls after every `register()` example in `docs/advanced/scripting-api.md`.

## Issue #289: AI docs-generation templates use nonexistent API methods

**Fix**: Replaced `media.loadFiles()`, `view.setCompareMode()`, `loop.setRange()`, `loop.enable()` with real API methods in `docs/scripts/lib/templates.ts`.

**Files changed**:
- `docs/advanced/scripting-api.md`
- `docs/scripts/lib/templates.ts`

## Issue #290: Plugin `engineVersion` is declared but never enforced

**Root cause**: `PluginRegistry.register()` never checked `manifest.engineVersion` against the host version.

**Fix**: Added `ENGINE_VERSION` constant and `satisfiesMinVersion()` helper in new `src/plugin/version.ts`. Registration now rejects plugins requiring a newer host version.

**Tests added**: 12 tests for semver parsing/comparison + 6 tests for engineVersion validation in registration.

**Files changed**:
- `src/plugin/version.ts` (new)
- `src/plugin/version.test.ts` (new)
- `src/plugin/PluginRegistry.ts`
- `src/plugin/PluginRegistry.test.ts`
- `src/plugin/index.ts`

## Issue #291: Plugin `processor` contribution type has no registration path

**Root cause**: `'processor'` was in `PluginContributionType` but `PluginContext` had no `registerProcessor()` method.

**Fix**: Removed `'processor'` from the type union with a comment noting it's planned. Updated docs and examples.

**Files changed**:
- `src/plugin/types.ts`
- `docs/api/index.md`
- `docs/advanced/scripting-api.md`

## Issue #287: `openrv.isReady()` can return true before mount-time initialization has finished

**Root cause**: `OpenRVAPI` constructor set `_ready = true` synchronously, while `App.mount()` is async with tail work (persistence init, URL bootstrap). `main.ts` didn't await mount.

**Fix**: Constructor no longer sets `_ready`. Added `markReady()` method called after `app.mount()` completes. Added `onReady(callback)` for external consumers. Separated `_disposed` flag from readiness.

**Tests added**: 9 regression tests covering the two-step lifecycle, onReady callbacks, dispose interaction, and sub-API usability before ready.

**Files changed**:
- `src/api/OpenRVAPI.ts`
- `src/api/OpenRVAPI.test.ts`
- `src/main.ts`

## Issue #283: `openrv.dispose()` advertises the API as unusable afterward, but only the event module is torn down

**Status**: Already fixed in codebase. `OpenRVAPI.dispose()` already calls `dispose()` on all sub-APIs, and all methods call `assertNotDisposed()`. Added regression test coverage to verify.

**Tests added**: 9 regression tests verifying all sub-APIs are disposed, double-dispose is idempotent, and no method can mutate state after disposal.

**Files changed**:
- `src/api/OpenRVAPI.test.ts`

## Issue #377: Crash-recovery detection leaves auto-save half-initialized

**Root cause**: `AutoSaveManager.initialize()` returned early when recovery entries were found, skipping session arming (active marking, timer start, beforeunload handler).

**Fix**: Extracted `armSession()` method. `initialize()` now always calls `armSession()` after recovery detection, ensuring auto-save is fully operational regardless of recovery state.

**Tests added**: 7 regression tests in `AutoSaveManager.issue377.test.ts`.

**Files changed**:
- `src/core/session/AutoSaveManager.ts`
- `src/core/session/AutoSaveManager.issue377.test.ts` (new)

## Issue #379: Turning auto-save off does not actually stop writes

**Root cause**: `markDirty()` scheduled a 2-second debounce save unconditionally; `saveWithGetter()`/`save()` didn't check `config.enabled`; disabling only stopped the interval timer.

**Fix**: `markDirty()` checks `config.enabled` before scheduling. `saveWithGetter()` guards against disabled state. `setConfig()` clears debounce timer on disable.

**Tests added**: 5 regression tests (AUTOSAVE-U035 through U039).

**Files changed**:
- `src/core/session/AutoSaveManager.ts`
- `src/core/session/AutoSaveManager.test.ts`

## Issue #566: `step(Infinity)` poisons playback with NaN frames

**Root cause**: `PlaybackAPI.step()` and `seek()` used `!isNaN()` instead of `Number.isFinite()`, allowing Infinity through. Loop-mode modular arithmetic on Infinity produces NaN.

**Fix**: Changed to `Number.isFinite()` in both `step()` and `seek()`. Added belt-and-suspenders guard in `PlaybackEngine.currentFrame` setter.

**Tests added**: 5 regression tests (API-U026b, API-U029b update, PE-007b/c/d).

**Files changed**:
- `src/api/PlaybackAPI.ts`
- `src/core/session/PlaybackEngine.ts`
- `src/core/session/PlaybackEngine.test.ts`
- `src/api/OpenRVAPI.test.ts`

## Issue #567: `setZoom()`/`setPan()` accept non-finite numbers

**Root cause**: `ViewAPI.setZoom()` and `setPan()` used `isNaN()` not `Number.isFinite()`, allowing Infinity into live transform state.

**Fix**: Changed to `Number.isFinite()` in both methods.

**Tests added**: 2 regression tests (API-U044b, API-U044c).

**Files changed**:
- `src/api/ViewAPI.ts`
- `src/api/OpenRVAPI.test.ts`

## Issue #568: `setCDL()` accepts non-finite values

**Root cause**: `ColorAPI.setCDL()` validated with `isNaN()` not `Number.isFinite()`, allowing Infinity into CDL grading pipeline.

**Fix**: Changed `validateRGB()` and saturation validation to use `Number.isFinite()`.

**Tests added**: 4 regression tests (API-U069e-inf through API-U069h-inf).

**Files changed**:
- `src/api/ColorAPI.ts`
- `src/api/OpenRVAPI.test.ts`

## Issue #277: Unified preferences import/reset doesn't apply live subsystems

**Status**: Already fixed in codebase (commit `5943340`). `importAll()` calls `applySubsystemsFromStorage()`, `resetAll()` calls `resetSubsystems()`. Each subsystem has `reloadFromStorage()`. Verified with 10 regression tests.

## Issue #384: Reloading a saved local image sequence collapses to single image

**Root cause**: Reload path used single-file picker with `accept='image/*'` and `loadFile()` for all non-video types, including sequences.

**Fix**: Sequence media now uses multi-file picker (`showSequenceReloadPrompt()`) and `loadSequence()`. Accept filter uses `SUPPORTED_MEDIA_ACCEPT` for all non-video reloads.

**Tests added**: 7 regression tests + 1 updated existing test.

**Files changed**:
- `src/core/session/SessionSerializer.ts`
- `src/ui/components/shared/Modal.ts`
- `src/core/session/SessionSerializer.test.ts`
- `src/core/session/SessionSerializer.issue384.test.ts` (new)

## Issue #405: Changing playlist transitions doesn't recalculate clip global start frames

**Root cause**: `PlaylistManager.setTransitionManager()` never subscribed to transition events, so `recalculateGlobalFrames()` never ran when transitions changed.

**Fix**: Subscribe to `transitionChanged` and `transitionsReset` in `setTransitionManager()`, recalculate frames and emit `clipsChanged`. Clean up old subscriptions on reassignment.

**Tests added**: 9 regression tests.

**Files changed**:
- `src/core/session/PlaylistManager.ts`
- `src/core/session/PlaylistManager.issue405.test.ts` (new)

## Issue #407: Removing/replacing clips leaves stale transitions shortening duration

**Root cause**: Clip-changing methods never called `transitionManager.resizeToClips()` to trim excess transitions.

**Fix**: Call `resizeToClips(this.clips.length)` in `addClip()`, `replaceClips()`, `removeClip()`, and `moveClip()`.

**Tests added**: 9 regression tests.

**Files changed**:
- `src/core/session/PlaylistManager.ts`
- `src/core/session/PlaylistManager.issue407.test.ts` (new)

## Issue #410: Partial restore doesn't remap currentSourceIndex

**Root cause**: `fromJSON()` built `mediaIndexMap` but only used it for representation restore. Playback state applied saved `currentSourceIndex` verbatim.

**Fix**: Remap `currentSourceIndex`, `sourceAIndex`, `sourceBIndex` through `mediaIndexMap`. Falls back to nearest valid index when saved source was skipped. Preserves `-1` sentinel values.

**Tests added**: 6 regression tests.

**Files changed**:
- `src/core/session/SessionSerializer.ts`
- `src/core/session/SessionSerializer.issue410.test.ts` (new)

## Issue #249: Mu compat ND properties lose their declared shape after any set or insert operation

**Status**: Already fixed in codebase. Write paths (`setStringProperty`, `_setNumericProperty`, insert helpers) now preserve the original `prop.dimensions` instead of flattening to `[values.length]`.

**Tests added**: Regression tests verifying ND property shape is preserved after set and insert operations.

**Files changed**:
- `src/compat/MuPropertyBridge.ts`
- `src/compat/__tests__/MuPropertyBridge.test.ts`

## Issue #250: Mu compat `closestNodesOfType()` returns farther matches too

**Status**: Already fixed in codebase. BFS now stops at the first matching depth, excluding farther-depth matches. Regression test added.

**Tests added**: 1 regression test verifying farther-depth matches are excluded in branched graphs.

**Files changed**:
- `src/compat/__tests__/MuEvalBridge.test.ts`

## Issue #252: Mu compat source-list fallbacks can return phantom source names

**Status**: Already fixed with `_ensureFallbackSourceRegistered`. Fallback sources from `sources()` and `sourcesAtFrame()` are now registered in the local `_sources` map so follow-up source queries can resolve them.

**Tests added**: Regression tests verifying fallback source names are resolvable by other source API methods.

**Files changed**:
- `src/compat/MuSourceBridge.ts`
- `src/compat/__tests__/MuSourceBridge.test.ts`

## Issue #253: Mu compat `properties('#TypeName')` does not honor hash-path semantics

**Root cause**: `properties(nodeName)` stripped `#` and did `key.startsWith(prefix + '.')` instead of using `_resolveKey()` three-tier priority logic (exact match, type-token match, substring match).

**Fix**: Aligned `properties('#TypeName')` with the same resolution logic used by `get*`, `propertyInfo`, and `propertyExists`.

**Tests added**: Regression tests covering `properties('#TypeName')` resolution with exact, type-token, and substring matches.

**Files changed**:
- `src/compat/MuPropertyBridge.ts`
- `src/compat/__tests__/MuPropertyBridge.test.ts`

## Issue #256: Mu compat hash-path property resolution is insertion-order dependent

**Status**: Already fixed with deterministic sorting. When multiple node names contain the same type token, resolution now uses stable ordering instead of depending on `Map` insertion order.

**Tests added**: Regression tests verifying deterministic hash-path resolution across insertion orders.

**Files changed**:
- `src/compat/__tests__/MuPropertyBridge.test.ts`

## Issue #310: Editing a multi-cut timeline collapses session pingpong looping

**Root cause**: `PlaylistManager` only supported `none`, `single`, and `all` loop modes. `TimelineEditorService` mapped `pingpong` to `all`, silently losing the bounce behavior.

**Fix**: Added `pingpong` to `PlaylistManager`'s loop mode type and implementation. Updated `TimelineEditorService` to pass `pingpong` through.

**Tests added**: Regression tests in `PlaylistManager.issue310.test.ts` and `TimelineEditorService.issue310.test.ts`.

**Files changed**:
- `src/core/session/PlaylistManager.ts`
- `src/core/session/PlaylistManager.issue310.test.ts` (new)
- `src/services/TimelineEditorService.ts`
- `src/services/TimelineEditorService.issue310.test.ts` (new)

## Issue #311: RVEDL entries with unmatched source paths are silently rebound to loaded source 0

**Root cause**: `buildEDLFromRVEDLEntries()` fell back to `sourceIndex = 0` for unmatched paths without any warning, making the timeline look resolved when it was not.

**Fix**: Return `unresolvedPaths` array from the builder and log warnings for each unresolved RVEDL source path.

**Tests added**: Regression tests verifying unresolved paths are surfaced and logged.

**Files changed**:
- `src/services/TimelineEditorService.ts`
- `src/services/TimelineEditorService.test.ts`

## Issue #312: Imported RVEDL cuts are ignored whenever the session already has playlist clips

**Root cause**: `syncFromGraph()` checked playlist clips before RVEDL entries. If any playlist clips existed, the RVEDL branch was unreachable.

**Fix**: Reordered `syncFromGraph()` to check RVEDL entries before playlist clips, giving imported EDLs priority.

**Tests added**: Regression tests verifying RVEDL entries take precedence over existing playlist clips.

**Files changed**:
- `src/services/TimelineEditorService.ts`
- `src/services/TimelineEditorService.test.ts`

## Issue #315: Project restore does not clear old RVEDL state when the new project has no EDL entries

**Root cause**: `fromJSON()` only called `session.setEdlEntries()` when the saved project had entries (`length > 0`). Loading a project with no EDL after one that had EDL left stale entries in session state.

**Fix**: Unconditionally call `setEdlEntries()` during restore, passing an empty array when the project has no EDL data.

**Tests added**: Regression tests verifying EDL state is cleared on restore.

**Files changed**:
- `src/core/session/SessionSerializer.ts`
- `src/core/session/SessionSerializer.test.ts`

## Issue #534: Representation fallback and removal can change active media without emitting representationChanged

**Root cause**: `removeRepresentation()` picked the next ready representation but emitted no `representationChanged` event. Error fallback emitted only `fallbackActivated`, not `representationChanged`.

**Fix**: Emit `representationChanged` event in both the removal fallback and error fallback paths.

**Tests added**: Regression tests verifying the event is emitted on both removal and error fallback.

**Files changed**:
- `src/core/session/MediaRepresentationManager.ts`
- `src/core/session/MediaRepresentationManager.test.ts`

## Issue #541: Adding a new representation corrupts activeRepresentationIndex after priority sort

**Root cause**: `addRepresentation()` sorted representations by priority but never remapped the existing `activeRepresentationIndex` to track the same representation object.

**Fix**: After sorting, remap `activeRepresentationIndex` to the new position of the previously active representation.

**Tests added**: Regression tests verifying active representation identity is preserved after sort.

**Files changed**:
- `src/core/session/MediaRepresentationManager.ts`
- `src/core/session/MediaRepresentationManager.test.ts`

## Issue #553: Public `openrv.media.getStartFrame()` coerces 0 to 1

**Root cause**: `MediaAPI.getStartFrame()` used `return startFrame || 1`, which treated `0` as falsy and replaced it with `1`.

**Fix**: Changed to explicit null check (`startFrame != null ? startFrame : 1`) so legitimate frame-0 media is preserved.

**Tests added**: Regression tests verifying `getStartFrame()` returns `0` for 0-based media.

**Files changed**:
- `src/api/MediaAPI.ts`
- `src/api/OpenRVAPI.test.ts`

## Issue #254: Mu compat `fileKind()` misclassifies URLs with query strings

**Status**: Already fixed. `getExtension()` in `MuUtilsBridge.ts` already strips `?` query strings and `#` fragments before extracting the extension.

**Tests added**: 8 regression tests in `MuUtilsBridge.test.ts` covering URLs with query strings, fragments, signed URLs, and normal filenames.

**Files changed**:
- `src/compat/__tests__/MuUtilsBridge.test.ts`

## Issue #260: Mu compat `wireDOMEvents()` double-registers listeners

**Status**: Already fixed. `MuEventBridge` uses a `WeakSet<EventTarget>` to track wired targets and returns early on duplicate calls. `dispose()` resets the set.

**Tests added**: 3 regression tests already existed covering double-wire, re-wire after dispose.

## Issue #269: Mu compat `setNodeInputs()` non-atomic partial rewire

**Status**: Already fixed. `setNodeInputs()` saves `originalInputs` before disconnecting and restores them in a `catch` block on connection failure.

## Issue #273: Mu settings helpers throw in blocked-storage environments

**Status**: Already fixed. All `localStorage` calls in `MuSettingsBridge.ts` are wrapped in `try/catch` with sensible defaults.

**Tests added**: 14 normal-operation regression tests in `MuSettingsBridge.test.ts`.

**Files changed**:
- `src/compat/__tests__/MuSettingsBridge.test.ts`

## Issue #274: Mu compat `sendInternalEvent()` discards `returnContents`

**Status**: Already fixed. `sendInternalEvent()` returns `string` (the `event.returnContents` after dispatch). Tests already exist covering handler-written return values.

## Issue #275: `registerMuCompat()` returns fresh objects on repeat calls

**Status**: Already fixed. Uses `_cachedResult` guard to return the same instances on repeat calls.

## Issue #276: Mu compat `fullScreenMode` marked async but returns void

**Status**: Already fixed. `fullScreenMode()` is declared `async` and returns `Promise<void>`.

## Issue #278: `MediaCacheManager` OPFS fallback fails noisily

**Status**: Already fixed. `initialize()` calls `probeCreateWritable()` and stores `_writableSupported` flag. Writes check this flag before attempting `createWritable()`.

## Issue #255: Mu compat `remoteConnect()` forces `wss` for non-local hosts

**Status**: Already fixed. `remoteConnect()` now inspects `location.protocol` and supports explicit `ws://`/`wss://` prefixes.

**Tests added**: 7 regression tests in `MuNetworkBridge.test.ts`.

**Files changed**:
- `src/compat/__tests__/MuNetworkBridge.test.ts`

## Issue #263: Mu compat `imagesAtPixel()` returns all images, not just under point

**Status**: Already fixed. Added `if (inside || edge)` guard to filter out non-hit images.

## Issue #266: Mu compat `sourcesAtFrame()` ignores frame on fallback

**Status**: Already fixed. Fallback path now checks frame against source duration range.

## Issue #267: Mu compat `sourceMediaInfoList()` omits fallback source

**Status**: Already fixed. `sourceMediaInfoList()` now calls `_ensureFallbackSourceRegistered()` before mapping.

## Issue #268: Mu compat fallback `sources()` puts name in media field

**Root cause**: Fallback source creation used `current.url || current.name`, putting the source identifier name in the `media` field when no URL was available.

**Fix**: Changed to `current.url || ''` in both `sources()` and `_ensureFallbackSourceRegistered()`.

**Tests added**: Updated existing test to verify `media` is empty string (not source name) when no URL available.

**Files changed**:
- `src/compat/MuSourceBridge.ts`
- `src/compat/__tests__/MuSourceBridge.test.ts`

## Issue #375: Auto-save max versions UI caps at 50 instead of 100

**Root cause**: `AutoSaveIndicator` max versions range input had `max = '50'` while `AutoSaveManager` supports 1-100.

**Fix**: Changed `max = '50'` to `max = '100'`.

**Tests added**: 2 regression tests (AUTOSAVE-U043, U044) verifying slider max attribute and value 75.

**Files changed**:
- `src/ui/components/AutoSaveIndicator.ts`
- `src/ui/components/AutoSaveIndicator.test.ts`

## Issue #381: Snapshot import bypasses retention limits

**Root cause**: `importSnapshot()` stored snapshots without calling the prune logic used by `createSnapshot()`.

**Fix**: Added `pruneSnapshots()` call after `putSnapshot()` in `importSnapshot()`, using the same limits as create paths (50 manual / 10 auto-checkpoints).

**Tests added**: 3 regression tests (SNAP-I001 through I003) verifying prune calls for manual, auto-checkpoint, and unconditional invocation.

**Files changed**:
- `src/core/session/SnapshotManager.ts`
- `src/core/session/SnapshotManager.test.ts`

## Issue #385: Restore-time file picker uses `image/*` instead of full supported set

**Root cause**: Session restore picker hardcoded `'video/*'` for video media instead of using the full `SUPPORTED_MEDIA_ACCEPT` constant.

**Fix**: Changed to always use `SUPPORTED_MEDIA_ACCEPT` for all media types.

**Tests added**: 4 regression tests verifying restore picker uses full supported media accept string.

**Files changed**:
- `src/core/session/SessionSerializer.ts`
- `src/core/session/SessionSerializer.issue385.test.ts` (new)
- `src/core/session/SessionSerializer.test.ts`
- `src/core/session/SessionSerializer.issue384.test.ts`

## Issue #386: `.orvproject` drag-drop not supported in viewer

**Root cause**: Viewer drop handler only handled `.rvedl`, `.rv`, `.gto` — `.orvproject` fell through to generic media loader which rejected it.

**Fix**: Added `.orvproject` detection in `ViewerInputHandler.onDrop`, with `onProjectFileDrop` callback. Wired through `Viewer` to `AppPlaybackWiring` calling `persistenceManager.openProject()`.

**Tests added**: 7 regression tests (PROJ-DROP-001 through 007).

**Files changed**:
- `src/ui/components/ViewerInputHandler.ts`
- `src/ui/components/ViewerInputHandler.test.ts`
- `src/ui/components/Viewer.ts`
- `src/AppPlaybackWiring.ts`
- `src/AppPlaybackWiring.test.ts`

## Issue #390: `SnapshotManager` `snapshotRestored` event never emitted

**Root cause**: `SnapshotManagerEvents` declared `snapshotRestored` but no code emitted it. Restore logic lived in `AppPersistenceManager` without notifying the manager.

**Fix**: Added `notifyRestored(snapshot)` method to `SnapshotManager`. Called from `AppPersistenceManager.restoreSnapshot()` after successful restore.

**Tests added**: 5 regression tests (2 unit in SnapshotManager, 3 integration in AppPersistenceManager) covering event emission on success and non-emission on failure.

**Files changed**:
- `src/core/session/SnapshotManager.ts`
- `src/core/session/SnapshotManager.test.ts`
- `src/AppPersistenceManager.ts`
- `src/AppPersistenceManager.test.ts`
- `src/AppPersistenceManager.issue191.test.ts`

## Issue #564: Marker API accepts non-integer frame numbers

**Root cause**: `MarkersAPI.add()` accepted float frames (e.g., `10.7`) and stored them verbatim, but playback is integer-frame based.

**Fix**: Added `Math.round()` for `frame` and `endFrame` in `add()`, `remove()`, and `get()`. Added `isFinite()` check to reject `Infinity`/`-Infinity`.

**Tests added**: 9 regression tests (API-U096 through U104) covering float rounding and non-finite rejection.

**Files changed**:
- `src/api/MarkersAPI.ts`
- `src/api/OpenRVAPI.test.ts`

## Issue #565: Loop-range API accepts fractional frame numbers

**Root cause**: `LoopAPI.setInPoint()` and `setOutPoint()` forwarded raw float values to the session.

**Fix**: Added `Math.round()` and `isFinite()` validation in both methods.

**Tests added**: 4 regression tests (API-U064 through U067).

**Files changed**:
- `src/api/LoopAPI.ts`
- `src/api/OpenRVAPI.test.ts`

## Issue #569: Marker API accepts non-finite frame/endFrame values

**Root cause**: Same as #564 — `isFinite()` check was missing. Fixed together with #564.

## Issue #570: `setAdjustments()` silently ignores invalid numeric values

**Root cause**: `ColorAPI.setAdjustments()` skipped `NaN` fields silently and let `Infinity` through. Downstream `ColorControls` then quietly reset non-finite values to defaults.

**Fix**: Added `Number.isFinite()` validation that throws `ValidationError` for any non-finite numeric field, consistent with `setCDL()` and other validated setters.

**Tests added**: 4 regression tests (API-U067 through U067d) covering NaN, Infinity, and valid value handling.

**Files changed**:
- `src/api/ColorAPI.ts`
- `src/api/OpenRVAPI.test.ts`

## Issue #372: Production 360 auto-detection throws away spherical metadata and falls back to aspect ratio only

**Root cause**: `LayoutOrchestrator` called `detect360Content({}, width, height)` with an empty metadata object, ignoring `isSpherical` and `projectionType` metadata on the loaded source.

**Fix**: Added `isSpherical` and `projectionType` fields to the `MediaSource` interface. Updated `LayoutOrchestrator.onSourceLoaded360` to extract and forward these metadata fields to `detect360Content()`.

**Tests added**: 3 regression tests (LO-044 through LO-046) covering metadata-based 360 detection, projectionType detection, and metadata override of aspect-ratio heuristic.

**Files changed**:
- `src/core/session/SessionTypes.ts`
- `src/services/LayoutOrchestrator.ts`
- `src/services/LayoutOrchestrator.test.ts`

## Issue #373: Plain media loads leave the header title at `Untitled` unless the user manually renames the session

**Root cause**: The `sourceLoaded` handler never assigned a display name from the loaded source. Fresh sessions stayed at `Untitled` until manually renamed.

**Fix**: Added auto-naming in `handleSourceLoaded()` — when the session has no display name and the loaded source has a name, the session display name is set from the source name. Manually set names are never overridden.

**Tests added**: 3 regression tests (SLH-DN001 through SLH-DN003) covering auto-naming, manual name preservation, and nameless source handling.

**Files changed**:
- `src/handlers/sourceLoadedHandlers.ts`
- `src/handlers/sourceLoadedHandlers.test.ts`

## Issue #392: Auto-save failure feedback self-clears after five seconds even when the failure is unresolved

**Root cause**: `AutoSaveIndicator` scheduled a 5-second auto-reset from error state back to idle, removing the retry affordance before the failure was resolved.

**Fix**: Removed the `scheduleStatusReset('idle', 5000)` call from the error handler. Error state now persists until a successful save occurs or a retry succeeds.

**Tests added**: 3 regression tests (AUTOSAVE-UI-060 through AUTOSAVE-UI-062) covering error persistence, clearing on subsequent save, and clearing on successful retry.

**Files changed**:
- `src/ui/components/AutoSaveIndicator.ts`
- `src/ui/components/AutoSaveIndicator.test.ts`

## Issue #396: Discarding crash recovery wipes the entire auto-save history, not just the recovered entry

**Root cause**: On discard, `AppPersistenceManager` called `autoSaveManager.clearAll()` instead of deleting just the prompted entry.

**Fix**: Changed to `autoSaveManager.deleteAutoSave(mostRecent.id)` to only remove the specific entry the user was asked about.

**Tests added**: 2 regression tests (APM-396a, APM-396b) verifying only the prompted entry is deleted and other entries survive.

**Files changed**:
- `src/AppPersistenceManager.ts`
- `src/AppPersistenceManager.test.ts`

## Issue #397: Clean auto-save recovery has no success state when the recovered session contains no media

**Root cause**: `recoverAutoSave()` only showed a success alert when `loadedMedia > 0`, with no feedback for state-only recovery.

**Fix**: Added an else branch showing an info alert "Session recovered (no media files — state only)" for zero-media recoveries, matching the pattern used by project load and snapshot restore.

**Tests added**: 2 regression tests (APM-397a, APM-397b) covering state-only and media recovery feedback.

**Files changed**:
- `src/AppPersistenceManager.ts`
- `src/AppPersistenceManager.test.ts`

## Issue #398: `SnapshotManager` advertises an `error` event, but production never emits it

**Root cause**: `SnapshotManagerEvents` declared an `error` event but no code ever called `emit('error', ...)`. Errors were only logged or thrown.

**Fix**: In `notifySnapshotsChanged()`, the catch block now emits `error` event after logging, with the caught value normalized to an `Error` instance. This is the only place where errors are swallowed without being thrown to callers.

**Tests added**: 3 regression tests (SNAP-ERR001 through SNAP-ERR003) covering error emission on snapshot list refresh failure, non-Error wrapping, and auto-checkpoint paths.

**Files changed**:
- `src/core/session/SnapshotManager.ts`
- `src/core/session/SnapshotManager.test.ts`

## Issue #402: GTO import can keep the previous session title/comment when the new file leaves them blank

**Root cause**: `SessionGraph.loadFromGTO()` did not reset `_metadata` before parsing, so a GTO file with no title/comment inherited stale metadata from the previous session.

**Fix**: Added metadata reset to default values at the beginning of `loadFromGTO()`, before any GTO parsing occurs.

**Tests added**: 4 regression tests (ISS-402-001 through ISS-402-004) covering metadata clearing, setting, sequential loads, and reset-on-failure.

**Files changed**:
- `src/core/session/SessionGraph.ts`
- `src/core/session/SessionGraph.issue402.test.ts` (new)

## Issue #404: Project/snapshot restore can leave stale playlist transitions active when the incoming state has none

**Root cause**: `PlaylistManager.clear()` didn't clear the linked `TransitionManager`, and `setState()` didn't clear transitions when the incoming state had none.

**Fix**: Added `transitionManager?.clear()` call in `clear()`. Changed `setState()` to call `transitionManager.clear()` when no transitions are provided, and `transitionManager.setState()` when they are.

**Tests added**: 5 regression tests covering clear-with-transitions, setState-without-transitions, setState-with-undefined-transitions, setState-with-transitions, and transition replacement.

**Files changed**:
- `src/core/session/PlaylistManager.ts`
- `src/core/session/PlaylistManager.issue404.test.ts` (new)

## Issue #409: Timeline/EDL edits that rebuild the playlist ignore transition-adjusted clip start frames

**Root cause**: `PlaylistManager.replaceClips()` rebuilt clips with sequential `globalStartFrame` values but never called `recalculateGlobalFrames()` to apply transition overlap adjustments.

**Fix**: Added `recalculateGlobalFrames()` call in `replaceClips()` after assigning clips and resizing the transition manager, but before clamping `currentFrame` and emitting `clipsChanged`.

**Tests added**: 5 regression tests covering single transition overlap, multiple transitions, no-transition-manager path, total duration correctness, and currentFrame clamping.

**Files changed**:
- `src/core/session/PlaylistManager.ts`
- `src/core/session/PlaylistManager.issue409.test.ts` (new)

## Issue #415: RV/GTO import cannot explicitly restore the "all scopes off" state

**Root cause**: `parseScopes()` returned `null` when all four scopes were `false`, making it impossible to distinguish "GTO has scopes with all off" from "GTO has no scopes data". The `settingsLoaded` handler only acted when `settings.scopes` existed.

**Fix**: Changed `parseScopes()` to track whether any scope protocol node exists in the GTO data and return the `ScopesState` object (even with all `false` values) when at least one node is found.

**Tests added**: 5 regression tests (3 in Session.graph.test.ts, 2 in persistenceHandlers.test.ts) covering all-off with nodes, nodes with no active property, no scope nodes, handler hiding all scopes, and handler skipping when no scopes property.

**Files changed**:
- `src/core/session/GTOSettingsParser.ts`
- `src/core/session/Session.graph.test.ts`
- `src/handlers/persistenceHandlers.test.ts`

## Issue #303: Network Sync ignores `roomLeft`, so disconnect-driven room exits can leave stale room info in the panel

**Root cause**: `AppNetworkBridge` subscribed to `connectionStateChanged`, `roomCreated`, `roomJoined`, `usersChanged`, `error`, and `rttUpdated` from `NetworkSyncManager`, but not `roomLeft`. When a room ended due to a remote/serverless disconnect (not the local "Leave" button), the Network Sync UI retained stale room code, users, and share-link state while showing a disconnected connection state.

**Fix**: Added a `roomLeft` event subscription in `AppNetworkBridge.setup()` that clears all room-related UI state in `NetworkControl` when fired — setting connection to `disconnected`, clearing host flag, share link kind, response token, room info, users list, hiding the info panel, and clearing `paintEngine.idPrefix`. This mirrors exactly what the manual `leaveRoom` click handler does.

**Tests added**: 5 regression tests (ANB-130 through ANB-134) covering: event subscription verification, full room state clearing on `roomLeft`, paint engine prefix clearing, manual `leaveRoom` independence, and post-dispose safety.

**Files changed**:
- `src/AppNetworkBridge.ts`
- `src/AppNetworkBridge.test.ts`

## Issue #363: Shortcut cheat sheet has no outside-click dismissal despite docs promising it

**Root cause**: The `ShortcutCheatSheet` component only supported dismissal via the Escape key path in `KeyboardActionMap`. It had no click-outside/backdrop-dismiss handler, so clicking outside the overlay content had no effect.

**Fix**: Added an outside-click dismiss handler to `ShortcutCheatSheet`. When `show()` is called, a `mousedown` listener is registered on `document`. The `onClickOutside()` method checks if the click target is inside `.cheatsheet-columns` (the content area) — if yes, does nothing; if no (click on backdrop), calls `hide()`. The listener is cleaned up in `hide()` and `dispose()`.

**Tests added**: 6 regression tests (CS-023 through CS-028) covering: outside-click dismissal, inside-click non-dismissal, backdrop click dismissal, re-show after dismissal, listener cleanup on hide, and listener cleanup on dispose.

**Files changed**:
- `src/ui/components/ShortcutCheatSheet.ts`
- `src/ui/components/ShortcutCheatSheet.test.ts`

## Issue #304: Playback buffering and decode-timeout diagnostics not surfaced to users

**Root cause**: `PlaybackEngine` emits `buffering` and `frameDecodeTimeout` events (forwarded by `SessionPlayback` onto the session), but `AppSessionBridge` never subscribed to them, so users got no feedback during playback stalls or decode timeouts.

**Fix**: Added `buffering` and `frameDecodeTimeout` subscriptions in `AppSessionBridge.bindSessionEvents()`. Created new `bufferingHandlers.ts` module with: `handleBufferingChanged(isBuffering)` that shows/hides a fixed-position overlay with spinner and "Buffering..." label (with ARIA accessibility), and `handleFrameDecodeTimeout(frame)` that shows a warning alert via the existing Modal system.

**Tests added**: 17 tests — 5 in AppSessionBridge.test.ts (ASB-007 through ASB-009, ASB-048, ASB-049) verifying event subscription/forwarding/unsubscription, and 12 in bufferingHandlers.test.ts covering overlay show/hide, idempotency, cycle behavior, decode timeout alerts, and cleanup.

**Files changed**:
- `src/AppSessionBridge.ts`
- `src/AppSessionBridge.test.ts`
- `src/handlers/bufferingHandlers.ts` (new)
- `src/handlers/bufferingHandlers.test.ts` (new)

## Issue #332: Compare overlays show hardcoded A/B labels instead of real source names

**Root cause**: Split-screen overlay hardcoded labels to `A`/`B`, wipe overlay hardcoded to `Original`/`Graded`. The existing `setWipeLabels()` API existed on Viewer but was never called from runtime wiring. Source names were available but never passed through.

**Fix**: Added `deriveCompareLabels(session)` helper in `AppViewWiring.ts` that reads `session.sourceA?.name` and `session.sourceB?.name`, falling back to `A`/`B` when unavailable. Wired label updates into the `wipeModeChanged` handler. Extended `WipeManager.setLabels()` to set labels on both wipe and split-screen elements simultaneously, added `getSplitScreenLabels()` method.

**Tests added**: 14 tests — 10 in AppViewWiring.test.ts (VW-030 through VW-039) covering source name labels, fallbacks, all compare modes, partial availability, and `deriveCompareLabels` unit tests; 4 in WipeManager.test.ts (WM-U016 through WM-U019) verifying split-screen label propagation.

**Files changed**:
- `src/AppViewWiring.ts`
- `src/AppViewWiring.test.ts`
- `src/ui/components/WipeManager.ts`
- `src/ui/components/WipeManager.test.ts`

## Issue #353: EXR window overlay doesn't auto-activate on mismatched data/display windows

**Root cause**: On source load, production called `setWindows()` to store EXR data/display window bounds but never called `enable()`. The overlay defaulted to `enabled: false` and required manual toggle. The documentation promised auto-activation on mismatched windows.

**Fix**: Added mismatch detection in `EXRWindowOverlay.setWindows()` — compares all four bounds (xMin, yMin, xMax, yMax) and auto-enables when they differ, auto-disables when they match. `clearWindows()` now also sets `enabled: false`. Added explicit `enable()`/`disable()` calls in `sourceLoadedHandlers.ts` for defense-in-depth.

**Tests added**: 6 regression tests (EXR-120 through EXR-125) covering auto-enable on mismatch, stays disabled on match, disables on clear, stateChanged events, and mismatch-to-match transitions.

**Files changed**:
- `src/ui/components/EXRWindowOverlay.ts`
- `src/ui/components/EXRWindowOverlay.test.ts`
- `src/handlers/sourceLoadedHandlers.ts`

## Issue #358: Clipboard denial during frame export shows no error message to users

**Root cause**: `FrameExporter.copyToClipboard()` caught clipboard errors, logged them, and returned `false`. The keyboard action handler in `KeyboardActionMap` did not check the return value, so clipboard failures were silent.

**Fix**: Updated the `export.copyFrame` handler in `KeyboardActionMap` to `await` the clipboard result. When it returns `false`, shows a user-visible error alert via `showAlert()` with "Clipboard Error" title explaining access was denied.

**Tests added**: 2 tests verifying: failed clipboard copy triggers `showAlert` with error type, successful copy does not show any alert.

**Files changed**:
- `src/services/KeyboardActionMap.ts`
- `src/services/KeyboardActionMap.test.ts`

## Issue #380: Auto-save interval setting bypassed by hardcoded 2-second debounce

**Root cause**: `AutoSaveManager.markDirty()` contained a hardcoded `2000ms` debounce that directly called `saveWithGetter()`, completely bypassing the user-configured auto-save interval (1-30 minutes). Every routine interaction triggered saves every ~2 seconds regardless of configuration.

**Fix**: Removed the hardcoded 2-second debounce from `markDirty()`. It now only sets `isDirty = true` and stores the `stateGetter`, letting the configured interval timer handle saves. Removed the `debounceTimer` field and cleanup code from `saveNow()` and `dispose()`.

**Tests added**: 6 regression tests (AUTOSAVE-R001 through AUTOSAVE-R006) verifying: no immediate save on markDirty, interval is respected, rapid marks are batched, data saved within configured interval, no save when not dirty, and no timer creation from markDirty.

**Files changed**:
- `src/core/session/AutoSaveManager.ts`
- `src/core/session/AutoSaveManager.test.ts`

## Issue #391: Snapshot backend initialization failures swallowed while snapshot UI stays enabled

**Root cause**: When `snapshotManager.initialize()` failed, the error was caught and only logged. The snapshot panel and all actions remained fully enabled, causing confusing failures at use time when users tried to create or restore snapshots.

**Fix**: Added `_snapshotBackendAvailable` flag to `AppPersistenceManager`. On init failure: sets flag to false, calls `snapshotPanel.setDisabled()` with a reason, and shows a user-visible warning alert. `createQuickSnapshot()` and `restoreSnapshot()` check the flag and show clear error alerts instead of proceeding. `createAutoCheckpoint()` silently returns early (best-effort). Added `setDisabled(reason)` and `renderDisabledState()` to `SnapshotPanel`.

**Tests added**: 11 tests — 7 in AppPersistenceManager.test.ts (init failure warning, flag states, create/restore/checkpoint guards) and 4 in SnapshotPanel.test.ts (disabled state, rendering, open/close behavior).

**Files changed**:
- `src/AppPersistenceManager.ts`
- `src/AppPersistenceManager.test.ts`
- `src/ui/components/SnapshotPanel.ts`
- `src/ui/components/SnapshotPanel.test.ts`

## Issue #399: Auto-save recovery silently fails if chosen entry disappears before load

**Root cause**: `recoverAutoSave()` only handled the `if (state)` branch when reading an auto-save entry. When `getAutoSave()` returned `null` (entry vanished between listing and loading), nothing happened — no alert, no retry. By contrast, snapshot restore already showed a "Snapshot not found" error for the same condition.

**Fix**: Added an `else` branch in `recoverAutoSave()` that calls `showAlert()` with "Auto-save entry not found. Recovery data may have been lost." using error type and "Recovery Error" title, following the snapshot restore pattern.

**Tests added**: 3 regression tests (APM-100 through APM-102) verifying: normal recovery works, missing entry shows error alert, error message is user-friendly.

**Files changed**:
- `src/AppPersistenceManager.ts`
- `src/AppPersistenceManager.test.ts`

## Issue #548: Network Sync copy-link button stuck in "Copying..." state

**Root cause**: When the copy-link button was clicked, `NetworkControl` changed to "Copying..." state. The clipboard operation in `AppNetworkBridge` performed the copy but never reported success/failure back to the control, leaving the button stuck.

**Fix**: Added `reportCopyResult(success, errorMessage?)` method to `NetworkControl` that resets button state on success (with brief "Copied!" feedback) or shows error on failure. Updated `AppNetworkBridge` clipboard operations to call `reportCopyResult(true)` on success and `reportCopyResult(false, message)` on failure.

**Tests added**: ~10 tests across AppNetworkBridge.test.ts and NetworkControl.test.ts verifying: successful copy resets state, failed copy resets and shows error, button never stays stuck.

**Files changed**:
- `src/AppNetworkBridge.ts`
- `src/AppNetworkBridge.test.ts`
- `src/ui/components/NetworkControl.ts`
- `src/ui/components/NetworkControl.test.ts`

## Issue #261: Mu compat fullscreen helpers do not track the Safari/WebKit fullscreen path that the main app supports

**Root cause**: `MuCommands.fullScreenMode()` and `MuUtilsBridge.fullScreenMode()` only used the standard `requestFullscreen`/`exitFullscreen` APIs without WebKit-prefixed fallbacks. `isFullScreen()` only checked `document.fullscreenElement`. The main app's `FullscreenManager` already handled `webkitRequestFullscreen`, `webkitExitFullscreen`, and `webkitFullscreenElement`. Additionally, `MuCommands.fullScreenMode()` did not catch rejected fullscreen promises.

**Fix**:
- Added WebKit-prefixed fallback paths (`webkitRequestFullscreen`, `webkitExitFullscreen`) to both `MuCommands.fullScreenMode()` and `MuUtilsBridge.fullScreenMode()`
- Updated `isFullScreen()` in both classes to check `document.webkitFullscreenElement` via nullish coalescing
- Wrapped all fullscreen calls in proper error handling (try/catch in MuCommands, Promise.resolve().catch() in MuUtilsBridge)

**Tests added**: 11 new regression tests across both test files covering WebKit enter/exit fullscreen, WebKit isFullScreen state detection, standard-over-WebKit preference, and rejection handling for both standard and WebKit APIs.

**Files changed**:
- `src/compat/MuCommands.ts`
- `src/compat/MuUtilsBridge.ts`
- `src/compat/__tests__/MuCommands.test.ts`
- `src/compat/__tests__/MuUtilsBridge.test.ts`

## Issue #251: Mu compat `metaEvaluateClosestByType()` chooses DFS match instead of closest match in branched graphs

**Root cause**: `_traverseEvalChainUntilType()` used a depth-first recursive walk over `node.inputs`, returning as soon as any branch found the target type. In branched graphs this meant the result depended on input iteration order, not on which matching node was topologically closest to the start node.

**Fix**: Replaced the DFS traversal with a BFS (breadth-first search) implementation that explores nodes level by level. The BFS uses a visited set and a parent-pointer map to find the truly closest match, then reconstructs the path from start to the matched node. When no match is found, falls back to collecting all reachable nodes (preserving existing behavior).

**Tests added**: Regression test for branched graph verifying that the near-branch target (depth 1) is returned instead of the deep-branch target (depth 3). Additional test for correct path reconstruction from start to target across a multi-node chain.

**Files changed**:
- `src/compat/MuEvalBridge.ts`
- `src/compat/__tests__/MuEvalBridge.test.ts`

## Issue #265: Mu compat `eventToImageSpace()` ignores its `useLocalCoords` flag

**Root cause**: The method parameter was named `_useLocalCoords` (underscore prefix) and the implementation never branched on it, following the same code path regardless of the flag value. Callers passing `true` still received global/default coordinate behavior.

**Fix**: Renamed the parameter to `useLocalCoords` and added conditional logic: when `false` (default), the method returns the raw screen-space event coordinates directly; when `true`, it looks up the named image in the rendered-images list and converts screen coordinates to image-local pixel coordinates via `_screenToImage()`, falling back to `_screenToImageCoords()` if the image is not found.

**Tests added**: 7 regression tests covering screen-center-to-image-center conversion, top-left corner mapping, scaled-view handling, fallback for unknown images, `useLocalCoords=false` returning screen coordinates, `useLocalCoords=true` returning image-local coordinates, and default (no flag) matching `false` behavior.

**Files changed**:
- `src/compat/MuEvalBridge.ts`
- `src/compat/__tests__/MuEvalBridge.test.ts`

## Issue #270: Mu compat `nodeConnections(..., traverseGroups)` ignores the `traverseGroups` flag

**Root cause**: The method parameter was named `_traverseGroups` (underscore prefix) and the implementation never branched on it, always returning the direct `node.inputs` and `node.outputs` lists regardless of the caller's traversal request.

**Fix**: Renamed the parameter to `traverseGroups` and added conditional logic: when `false` (default), returns direct connections as before; when `true`, passes connection names through `_resolveGroups()`, which recursively replaces group nodes with their non-group leaf members via `_collectLeafNodes()`. Each top-level name gets its own visited set to correctly handle duplicates that appear both directly and via a group.

**Tests added**: 7 regression tests covering `traverseGroups=false` preserving group nodes, `traverseGroups=true` replacing groups with leaf members, identity behavior when no groups exist, duplicate leaf preservation (direct + via group), nested group resolution, group resolution in the outputs list, and empty group pass-through as leaf.

**Files changed**:
- `src/compat/MuNodeBridge.ts`
- `src/compat/__tests__/MuNodeBridge.test.ts`

## Issue #259: Mu compat event-table BBox `tag` is accepted and stored but never participates in dispatch

**Root cause**: `dispatchEvent(...)` in `ModeManager.ts` only checked the numeric bounding-box rectangle for pointer events but never read or compared `bbox.tag`, so the `tag` parameter passed to `setEventTableBBox()` had no effect on event filtering.

**Fix**: Added tag-scoped hit-testing logic inside the BBox constraint check in `dispatchEvent()`: after the rectangle test passes, if the bbox has a non-empty `tag`, the event must carry a matching `tag` or dispatch is skipped. Also added an optional `tag` field to the `MuEvent` interface in `types.ts`.

**Tests added**: 4 regression tests in `MuEventBridge.test.ts` covering: BBox tag matches event tag (fires), BBox tag mismatches event tag (blocks), no-tag BBox matches any event (backward compat), and no-tag event does not match tagged BBox (blocks).

**Files changed**:
- `src/compat/ModeManager.ts`
- `src/compat/types.ts`
- `src/compat/__tests__/MuEventBridge.test.ts`

## Issue #271: Mu compat `imagesAtPixel()` ignores its `useStencil` flag
**Root cause**: The `useStencil` parameter was prefixed with an underscore (`_useStencil`) and never branched on. The method always performed geometry-only hit testing regardless of the flag value, making stencil-accurate hit testing a silent no-op.

**Fix**: Renamed `_useStencil` to `useStencil` and added stencil-based alpha testing. When `useStencil` is true and a `PixelReadbackProvider` is available, `imagesAtPixel()` reads the source pixel alpha at the hit coordinate and skips fully transparent images (alpha <= 0). Falls back to geometry-only when no provider is set or the provider returns null.

**Tests added**: 9 tests in `MuEvalBridge.test.ts` covering: geometry-only default, explicit false, opaque pixel inclusion, transparent pixel exclusion, fallback when no provider, fallback when provider returns null, per-image independent filtering, correct image-local coordinate forwarding, alpha just above zero, point outside geometry, and useStencil=false ignoring provider.

**Files changed**:
- `src/compat/MuEvalBridge.ts`
- `src/compat/__tests__/MuEvalBridge.test.ts`

## Issue #272: Mu compat `eventToCameraSpace()` ignores the supplied view-node argument
**Root cause**: The `viewNodeName` parameter was prefixed with an underscore (`_viewNodeName`) and the implementation computed camera coordinates solely from the global `_viewTransform`, ignoring any per-node transform even when one was registered.

**Fix**: Renamed `_viewNodeName` to `viewNodeName` and added per-node transform lookup via `_viewNodeTransforms` map. When `viewNodeName` is non-empty and a matching transform exists, that transform is used; otherwise falls back to the global view transform. Also added `setViewNodeTransform()`, `clearViewNodeTransform()`, and `getViewNodeTransform()` methods to manage per-node transforms.

**Tests added**: 7 tests in `MuEvalBridge.test.ts` covering: global transform for empty name, per-node transform when name matches, fallback to global for unknown name, multiple independent view nodes, clearViewNodeTransform causing fallback, and integration with resetState clearing all node transforms.

**Files changed**:
- `src/compat/MuEvalBridge.ts`
- `src/compat/__tests__/MuEvalBridge.test.ts`

## Issue #338: Doc says F for fullscreen, real is F11

**Root cause**: The review workflow doc (`docs/advanced/review-workflow.md`) told users to press `F` for fullscreen, but the shipped fullscreen binding is `F11` (matching the header tooltip and keyboard-shortcuts reference).

**Fix**: Updated the review workflow doc to say `F11` instead of `F`.

**Tests added**: None (documentation-only change).

**Files changed**:
- `docs/advanced/review-workflow.md`

## Issue #367: FAQ says L for loop, real is Ctrl+L

**Root cause**: The FAQ (`docs/reference/faq.md`) and quick-start guide (`docs/getting-started/quick-start.md`) told users to press plain `L` to cycle loop modes, but the real binding is `Ctrl+L`.

**Fix**: Updated the FAQ and quick-start guide to use `Ctrl+L`.

**Tests added**: None (documentation-only change).

**Files changed**:
- `docs/reference/faq.md`
- `docs/getting-started/quick-start.md`

## Issue #400: Selecting .rvedl with media files ignores the media

**Root cause**: Both the header file-picker and the viewer drag-and-drop paths checked for `.rvedl` first and returned immediately after loading just the EDL, discarding any accompanying media files the user had also selected.

**Fix**: Removed the early return after EDL loading in both `HeaderBar.ts` and `ViewerInputHandler.ts`. After loading the EDL, remaining non-EDL files are now filtered out of the array and passed through to the normal media-loading path. The success alert dynamically indicates whether accompanying media files will also be loaded.

**Tests added**: None (behavioral fix in UI wiring; EDL + media co-selection now falls through to normal file loading).

**Files changed**:
- `src/ui/components/layout/HeaderBar.ts`
- `src/ui/components/ViewerInputHandler.ts`

## Issue #406: Restored playlist playhead position ignored

**Root cause**: In `PlaylistManager.setState()`, enabling playlist mode (`setEnabled`) was called before `currentFrame` was assigned. The production `enabledChanged` handler in `AppPlaybackWiring.ts` then synced the runtime to a frame derived from the current session state instead of the saved playlist position.

**Fix**: Reordered `setState()` so that `currentFrame` is restored before `setEnabled()` is called, ensuring the `enabledChanged` handler sees the correct saved playhead position.

**Tests added**: 1 regression test in `PlaylistManager.test.ts` verifying that `currentFrame` is set before the `enabledChanged` event fires during `setState()`.

**Files changed**:
- `src/core/session/PlaylistManager.ts`
- `src/core/session/PlaylistManager.test.ts`

## Issue #408: Restored playlist transitions don't trigger redraw

**Root cause**: `TransitionManager.setState()` replaced internal state silently without emitting any event. The playlist panel and timeline only redraw from `transitionChanged` or `transitionsReset` events, so restored transitions were invisible until an unrelated action forced a repaint.

**Fix**: Added `this.emit('transitionsReset', undefined)` at the end of `TransitionManager.setState()`.

**Tests added**: 2 tests in `TransitionManager.test.ts` verifying that `setState()` emits `transitionsReset` for both populated and empty transition arrays.

**Files changed**:
- `src/core/session/TransitionManager.ts`
- `src/core/session/TransitionManager.test.ts`

## Issue #412: Auto-save labels use source name not session name

**Root cause**: Auto-save, snapshot, and checkpoint labels were derived from `session.currentSource?.name` instead of the session's display name, so recovery entries were labeled by whichever source happened to be active.

**Fix**: Introduced a private `getSessionLabel()` method in `AppPersistenceManager` that prefers `session.metadata?.displayName`, falls back to `session.currentSource?.name`, then to `'Untitled'`. All save-label call sites now use this method.

**Tests added**: Dedicated test file `AppPersistenceManager.issue412.test.ts` verifying that auto-save, snapshot, and checkpoint labels reflect the session display name when set.

**Files changed**:
- `src/AppPersistenceManager.ts`
- `src/AppPersistenceManager.issue412.test.ts`

## Issue #413: RV/GTO export filenames use source name not session name

**Root cause**: `saveRvSession()` used `session.currentSource?.name` as the export filename base, ignoring the user-visible session display name even though the GTO exporter itself wrote `metadata.displayName` into the file.

**Fix**: Changed `saveRvSession()` to use the shared `getSessionLabel()` method, so the exported filename matches the session identity.

**Tests added**: Dedicated test file `AppPersistenceManager.issue413.test.ts` verifying that RV/GTO export filenames use the session display name.

**Files changed**:
- `src/AppPersistenceManager.ts`
- `src/AppPersistenceManager.issue413.test.ts`

## Issue #414: RV/GTO companion-file resolution silently collapses duplicate basenames

**Root cause**: `openProject()` built `availableFiles` as a `Map<string, File>` keyed by `f.name`, so when two companion files shared the same basename (common in production packages with per-shot directories), the later entry silently overwrote the earlier one. The `resolveAvailableFile()` helper then had no way to distinguish them.

**Fix**: Changed the map type to `Map<string, File[]>`, grouping all files that share a basename. Updated `resolveAvailableFile()` to pick the best match by longest path-suffix overlap with the original GTO reference path, and to emit a `console.warn` when multiple candidates exist. Updated all call sites in `HeaderBar.ts`, `ViewerInputHandler.ts`, and `GTOGraphLoader.ts`.

**Tests added**: 8 tests in `GTOGraphLoader.test.ts` under the `resolveAvailableFile` describe block, covering single match, missing basename, empty map, multiple distinct basenames, duplicate basename with path-suffix disambiguation, warning emission, single-candidate no-warning, and Windows-style path handling.

**Files changed**:
- `src/core/session/GTOGraphLoader.ts`
- `src/core/session/GTOGraphLoader.test.ts`
- `src/ui/components/layout/HeaderBar.ts`
- `src/ui/components/ViewerInputHandler.ts`
- `src/AppPersistenceManager.ts`

## Issue #435: Inbound WebSocket `ping` messages never send the `pong` response

**Root cause**: `handleMessage()` in WebSocketClient had a comment saying "responding with pong" but only called `resetHeartbeatTimeout()` without actually sending a pong. `createPongMessage()` existed but was never imported/called.

**Fix**: Added import of `createPongMessage`, extracted `sentAt` from ping payload, created and sent pong message before resetting heartbeat timeout.

**Tests added**: 5 new regression tests (WSC-060 through WSC-064) covering pong response, sentAt preservation, missing sentAt handling, non-propagation, and timeout reset.

**Files changed**:
- `src/network/WebSocketClient.ts`
- `src/network/WebSocketClient.test.ts`

## Issue #437: Auto-save failure alert points to nonexistent `File > Save Project` path

**Root cause**: The auto-save init failure catch block logged to console but showed no user-facing alert. The error message referenced a nonexistent menu path.

**Fix**: Added `showAlert()` call with correct guidance referencing the toolbar Save button.

**Tests added**: 5 new tests (ISS-437-001 through ISS-437-005) in AppPersistenceManager.issue437.test.ts.

**Files changed**:
- `src/AppPersistenceManager.ts`
- `src/AppPersistenceManager.issue437.test.ts`

## Issue #438: DCC `loadMedia` misroutes signed or query-string video URLs through the image path

**Root cause**: Extension extraction used `path.split('.').pop()` which doesn't strip URL query strings or fragments. `shot.mov?token=abc` yields extension `mov?token=abc` which fails VIDEO_EXTENSIONS check.

**Fix**: Strip query strings and fragments before extension extraction; preserve full URL for actual loading.

**Tests added**: 4 new tests (DCCFIX-055 through DCCFIX-058) in AppWiringFixes.test.ts.

**Files changed**:
- `src/AppDCCWiring.ts`
- `src/AppWiringFixes.test.ts`

## Issue #442: DCC bridge heartbeat timeout dead + unsolicited pong

**Root cause**: Heartbeat timer sent `pong` instead of `ping`. No timeout mechanism existed to detect dead connections.

**Fix**: Changed keepalive to send `ping`. Added inbound `pong` handling. Added heartbeat timeout that fires when no response received, emitting error and closing WebSocket.

**Tests added**: 6 new tests (DCC-HB-001 through DCC-HB-006).

**Files changed**:
- `src/integrations/DCCBridge.ts`
- `src/integrations/DCCBridge.test.ts`

## Issue #489: Zebra controls hard-stop at 100 IRE for HDR

**Root cause**: Threshold setters used `Math.min(100, value)` and slider max was hardcoded to 100. HDR content needs values up to 10000 IRE.

**Fix**: Added `MAX_ZEBRA_THRESHOLD_IRE = 10000` constant. Updated clamping and slider max. Added step=1 for usable granularity.

**Tests added**: Updated existing tests + 5 new HDR-specific tests (ZEB-U045/U046, ZEBRA-U055/U056/U057).

**Files changed**:
- `src/core/types/effects.ts`
- `src/ui/components/ZebraStripes.ts`
- `src/ui/components/ZebraStripes.test.ts`
- `src/ui/components/ZebraControl.ts`
- `src/ui/components/ZebraControl.test.ts`

## Issue #495: HDR pixel probe clamps IRE to 0-100 range

**Root cause**: `updateFromHDRValues` used `clamp(luminanceFloat * 100, 0, 100)` which capped IRE at 100, but HDR content can exceed 100 IRE.

**Fix**: Changed to `Math.max(luminanceFloat * 100, 0)` removing upper clamp while keeping lower bound at 0.

**Tests added**: 5 new tests (HDR-IRE-001 through HDR-IRE-005).

**Files changed**:
- `src/ui/components/PixelProbe.ts`
- `src/ui/components/PixelProbe.test.ts`

## Issue #496: Pixel probe reports display-canvas coordinates instead of source image space

**Root cause**: Both `updateFromCanvas` and `updateFromHDRValues` stored display-canvas coordinates directly as displayed X/Y without transforming to source image space.

**Fix**: Added `displayToSourceCoordinates()` utility. Updated both methods to accept optional source dimensions and convert reported coordinates. Pixel sampling still uses display coordinates.

**Tests added**: 10 tests for displayToSourceCoordinates (DSC-001 through DSC-010), 9 tests for PixelProbe integration (COORD-001 through COORD-009).

**Files changed**:
- `src/ui/components/ViewerInteraction.ts`
- `src/ui/components/ViewerInteraction.test.ts`
- `src/ui/components/PixelProbe.ts`
- `src/ui/components/PixelProbe.test.ts`
- `src/ui/components/PixelSamplingManager.ts`
- `src/ui/components/PixelSamplingManager.test.ts`
- `src/ui/components/Viewer.ts`

## Issue #512: File classification omits JPEG 2000 / HTJ2K extensions

**Root cause**: `SUPPORTED_IMAGE_EXTENSIONS` was missing `jp2`, `j2k`, `j2c`, `jph`, `jhc` even though the decoder stack handles them.

**Fix**: Added all five extensions to the supported extensions array.

**Tests added**: Extended existing test + 6 new JPEG 2000-specific regression tests.

**Files changed**:
- `src/utils/media/SupportedMediaFormats.ts`
- `src/utils/media/SupportedMediaFormats.test.ts`

## Issue #513: File classification omits `.mxf` extension

**Root cause**: `MEDIABUNNY_VIDEO_EXTENSIONS` was missing `mxf`, causing MXF files to be classified as unknown/rejected.

**Fix**: Added `mxf` to the video extensions array.

**Tests added**: Extended existing test + 3 MXF-specific regression tests.

**Files changed**:
- `src/utils/media/SupportedMediaFormats.ts`
- `src/utils/media/SupportedMediaFormats.test.ts`

## Issue #555: `isSupported()` returns `'stub'` outside type contract

**Root cause**: `SUPPORT_MAP` included `'stub'` values for `setViewSize`, `setMargins`, `margins`, but the documented type contract only allows `true`, `false`, or `'partial'`.

**Fix**: Changed `'stub'` to `'partial'` (semantically correct since these commands exist but provide local-only behavior). Removed `'stub'` from types.

**Tests added**: 2 new regression tests verifying no command returns `'stub'`.

**Files changed**:
- `src/compat/MuCommands.ts`
- `src/compat/__tests__/MuCommands.test.ts`

## Issue #339: The session-management guide gives the snapshot panel the history panel's shortcut

**Root cause**: The session-management guide (`docs/advanced/session-management.md`) documented `Shift+Alt+H` as the Snapshot Panel shortcut, but that key combo is actually mapped to `panel.history`. The real Snapshot Panel shortcut is `Ctrl+Shift+Alt+S` as defined in `KeyBindings.ts`.

**Fix**: Updated `docs/advanced/session-management.md` to use the correct shortcut `Ctrl+Shift+Alt+S` for the Snapshot Panel. Verified all other doc files already had the correct shortcuts.

**Tests added**: 3 new regression tests in `KeyBindings.test.ts`:
- KB-U104: Asserts `panel.snapshots` shortcut is `Ctrl+Shift+Alt+S`
- KB-U105: Asserts `panel.history` shortcut is `Shift+Alt+H`
- KB-U106: Asserts the two panel shortcuts are different from each other

**Files changed**:
- `docs/advanced/session-management.md`
- `src/utils/input/KeyBindings.test.ts`

## Issue #343: The stereo documentation disagrees with itself and with the shipped mode list

**Root cause**: The practical stereo guide (`docs/advanced/stereo-3d.md`) claimed 7 active modes + Off (8 total), omitting `left-only` and `right-only`. The technical guide (`docs/guides/stereo-3d-viewing.md`) correctly stated 10 modes. The runtime has exactly 10 `StereoMode` values including `off`.

**Fix**: Updated `docs/advanced/stereo-3d.md` to consistently reference 10 total modes (9 active + Off). Added `Left Only` and `Right Only` to the mode descriptions, keyboard cycle list, and comparison table.

**Tests added**: 5 new regression tests in `StereoControl.test.ts`:
- STEREO-REG001: Verifies exactly 10 stereo modes via cycle traversal
- STEREO-REG002: Verifies `left-only` and `right-only` are valid active modes
- STEREO-REG003: Verifies offset slider HTML attributes (min=-20, max=20, step=0.5)
- STEREO-REG004: Verifies `setOffset` clamps to -20..+20
- STEREO-REG005: Verifies dropdown contains exactly 10 mode options in correct order

**Files changed**:
- `docs/advanced/stereo-3d.md`
- `docs/guides/stereo-3d-viewing.md`
- `src/ui/components/StereoControl.test.ts`

## Issue #344: The stereo guides publish the wrong convergence-offset range for the shipped UI

**Root cause**: `docs/guides/stereo-3d-viewing.md` documented the convergence offset range as `-50 to +50`, but the shipped `StereoControl.ts` slider is clamped to `-20` through `20` with `0.5` steps.

**Fix**: Updated the convergence offset range in `docs/guides/stereo-3d-viewing.md` to `-20 to +20 with a step size of 0.5`.

**Tests added**: Covered by STEREO-REG003 and STEREO-REG004 above.

**Files changed**:
- `docs/guides/stereo-3d-viewing.md`
- `src/ui/components/StereoControl.test.ts`

## Issue #455: The installation guide still says Node 18+ is enough, but the current toolchain declares Node 20.19+ or 22.12+

**Root cause**: The installation guide (`docs/getting-started/installation.md`) listed "Node.js 18 or later" as a prerequisite, but `package.json` `engines.node` was updated to `^20.19.0 || >=22.12.0` when the toolchain (Vite 7, Vitest 4) was upgraded.

**Fix**: Updated `docs/getting-started/installation.md` to state "Node.js 20.19+ or 22.12+" matching the actual `package.json` engines constraint.

**Tests added**: 1 new regression test in `tests/docs.consistency.test.ts` that reads `engines.node` from `package.json`, extracts version numbers, and verifies the installation doc mentions them while not mentioning outdated versions (14, 16, 18).

**Files changed**:
- `docs/getting-started/installation.md`
- `tests/docs.consistency.test.ts`

## Issue #450: The FAQ still says URL-based loading is not implemented, but production already loads media from `sourceUrl` share links

**Root cause**: The FAQ answer to "Can I load files from a URL?" stated "URL-based loading is not currently implemented", but `SessionURLService` already serializes `sourceUrl` into shared state and `session.loadSourceFromUrl()` works in share-link/bootstrap flows.

**Fix**: Updated the FAQ answer in `docs/reference/faq.md` to accurately describe the current `sourceUrl` share-link loading capability, noting there's no standalone "paste a URL" UI yet.

**Tests added**: 1 regression test in `tests/docs.consistency.test.ts` asserting the FAQ doesn't claim URL loading is unimplemented.

**Files changed**:
- `docs/reference/faq.md`
- `tests/docs.consistency.test.ts`

## Issue #451: The FAQ describes collaboration as peer-to-peer WebRTC, but the normal room lifecycle is WebSocket-based

**Root cause**: The FAQ described collaboration as using "peer-to-peer WebRTC connections" in multiple places, but the actual primary transport is WebSocket (via `WebSocketClient`) for room create/join and sync. WebRTC is an optional additional channel.

**Fix**: Updated three sections in `docs/reference/faq.md` to accurately describe WebSocket as the primary collaboration transport with WebRTC as an optional peer-to-peer channel.

**Tests added**: 1 regression test in `tests/docs.consistency.test.ts` verifying the FAQ mentions WebSocket and doesn't describe collaboration as purely WebRTC.

**Files changed**:
- `docs/reference/faq.md`
- `tests/docs.consistency.test.ts`

## Issue #320: Dailies reports flatten notes to raw text and lose per-note frame/timecode context

**Root cause**: `buildReportRows()` in `ReportExporter.ts` only extracted `n.text` from notes, discarding frame ranges, authors, statuses, and timecodes. CSV and HTML exports serialized notes as flat text strings with no per-note context.

**Fix**: 
- Added `StructuredNote` interface carrying `text`, `author`, `status`, `frameStart`, `frameEnd`, `timecodeStart`, `timecodeEnd`
- Extended `ReportRow` with `structuredNotes: StructuredNote[]` alongside existing `notes: string[]` (backward-compatible)
- Updated `buildReportRows()` to populate structured notes with frame/timecode/author context
- Updated CSV export to render `[TC_START-TC_END] author: text` format
- Updated HTML export with styled timecode spans and bold authors

**Tests added**: 17 new tests in `ReportExporter.test.ts` covering structured notes with frames, without frames, multiple notes, author info, CSV/HTML output formatting, and XSS escaping.

**Files changed**:
- `src/export/ReportExporter.ts`
- `src/export/ReportExporter.test.ts`

## Issue #366: The annotation-export docs say the export items appear only when annotations exist, but the shipped menu shows them all the time

**Root cause**: `ExportControl` built annotation export menu items (`Export Annotations (JSON)`, `Export Annotations (PDF)`) unconditionally with no visibility guard based on annotation count.

**Fix**:
- Added `annotationSectionElements` tracking for annotation section DOM elements
- Added `setAnnotationCount(count)` public method and `annotationCount` getter
- Added `updateAnnotationSectionVisibility()` that shows/hides annotation section based on count > 0
- Updated `docs/annotations/export.md` to describe the correct conditional behavior

**Tests added**: 9 new tests in `ExportControl.test.ts` (EXPORT-ANN01 through EXPORT-ANN09) covering hidden/visible states, transitions, header visibility, and edge cases.

**Files changed**:
- `src/ui/components/ExportControl.ts`
- `src/ui/components/ExportControl.test.ts`
- `docs/annotations/export.md`

## Issue #488: The false-color docs say ARRI skin tones appear green, but the shipped ARRI palette maps that range to grey/yellow instead

**Root cause**: The ARRI false color palette in `FalseColor.ts` incorrectly mapped the 40-50 IRE range (skin tones) to grey instead of green. The ARRI false color standard universally maps skin tones to green.

**Fix**: Restructured the ARRI palette entries:
- 78-89 (~30-35 IRE): teal-green "Low-mid"
- 90-128 (~35-50 IRE): green "Skin tones" — now correctly covers the skin tone range
- 129-153 (50-60 IRE): pink "High-mid" — matches ARRI's pink for upper midtones
- 154-179 (60-70 IRE): yellow "Bright" — yellow moved to highlights where it belongs

**Tests added**: 7 new tests in `FalseColor.test.ts` (FC-110 through FC-116) verifying skin tone IRE range maps to green, legend includes "Skin tones" label, LUT consistency across the range, and non-ARRI palettes unaffected.

**Files changed**:
- `src/ui/components/FalseColor.ts`
- `src/ui/components/FalseColor.test.ts`

## Issue #551: Public `viewTransformChanged` always reports `pixelAspect: 1`, even though non-square-pixel workflows exist and compat consumers use that field

**Root cause**: `EventsAPI` hardcoded `pixelAspect: 1` in every `viewTransformChanged` payload, ignoring the viewer's actual pixel aspect ratio state.

**Fix**:
- Extended `ViewerProvider.getSourceDimensions()` return type in `src/api/types.ts` to include optional `pixelAspect`
- Updated `Viewer.getSourceDimensions()` to return `pixelAspect: this.parState.par`
- Replaced hardcoded `pixelAspect: 1` in `EventsAPI.ts` with `pixelAspect: source.pixelAspect ?? 1`

**Tests added**: 3 new tests in `OpenRVAPI.test.ts`:
- API-U064d: Square pixels (1.0) emits correctly
- API-U064e: Anamorphic source (2.0) emits correct value
- API-U064f: Missing pixelAspect defaults to 1

**Files changed**:
- `src/api/EventsAPI.ts`
- `src/api/types.ts`
- `src/ui/components/Viewer.ts`
- `src/api/OpenRVAPI.test.ts`

## Issue #471: The UI overview advertises snapshots as named captures, but the shipped create flow does not prompt for a snapshot name

**Root cause**: The `SnapshotPanel` had no create button with a naming flow — `createRequested` event carried no name payload. Users couldn't name snapshots during creation.

**Fix**:
- Added "Create Snapshot" button and inline name input row to `SnapshotPanel`
- Input appears when button is clicked, with placeholder "Snapshot name (optional)"
- Enter/Save creates with entered name; Escape creates with auto-generated name
- Auto-generated names use "Snapshot N" pattern with incrementing counter
- Updated `createRequested` event to carry `{ name: string }`
- Updated `AppPlaybackWiring` and `AppPersistenceManager` to pass name through to `createQuickSnapshot()`

**Tests added**: 8 new tests in `SnapshotPanel.test.ts` (SNAP-090 through SNAP-097) covering inline input flow, custom names, auto-generated names, Enter/Escape/Save key handling, name display, and counter incrementing.

**Files changed**:
- `src/ui/components/SnapshotPanel.ts`
- `src/ui/components/SnapshotPanel.test.ts`
- `src/AppPlaybackWiring.ts`
- `src/AppPlaybackWiring.test.ts`
- `src/AppPersistenceManager.ts`
- `src/services/KeyboardActionMap.ts`

## Issue #331: The shipped note UI cannot create or edit frame-range notes even though the note system supports them

**Root cause**: `NotePanel.addNoteAtCurrentFrame()` always created notes with `frameStart === frameEnd === currentFrame`. `NoteManager.updateNote()` only accepted `text`, `status`, and `color` updates — frame range fields were not updatable.

**Fix**:
- Extended `NoteManager.updateNote()` to accept `frameStart` and `frameEnd` in the updates parameter
- Added frame range input fields (start/end) to the NotePanel's note editing UI
- When editing a note, frame range inputs are pre-populated with the note's current values
- When creating a note, frame range defaults to current frame (preserving backward compat) but can be modified

**Tests added**: 9 new tests — 4 in `NoteManager.test.ts` (updateNote with frameStart/frameEnd) and 5 in `NotePanel.test.ts` (frame range UI rendering, editing, creation).

**Files changed**:
- `src/core/session/NoteManager.ts`
- `src/core/session/NoteManager.test.ts`
- `src/ui/components/NotePanel.ts`
- `src/ui/components/NotePanel.test.ts`
- `docs/advanced/review-workflow.md`

## Issue #328: The shipped note workflow only exports JSON, despite the UI/docs presenting HTML and CSV note exports

**Root cause**: `NotePanel` had a single "Export" button hardcoded to JSON serialization. The review-workflow docs promised HTML, CSV, and JSON export formats.

**Fix**:
- Replaced the single Export button with a dropdown menu offering JSON, CSV, and HTML export options
- Added `notesToCSV()` method with proper RFC 4180 escaping (commas, quotes, newlines)
- Added `notesToHTML()` method producing a styled HTML table with XSS-safe content escaping
- Updated review-workflow docs to describe the export dropdown and each format

**Tests added**: 8 new tests covering dropdown menu rendering, CSV format/escaping, HTML format/escaping, empty notes, and backward compatibility.

**Files changed**:
- `src/ui/components/NotePanel.ts`
- `src/ui/components/NotePanel.test.ts`
- `docs/advanced/review-workflow.md`

## Issue #360: The crash-recovery docs say the UI offers restore on `recoveryAvailable`, but production never consumes that event

**Root cause**: `AutoSaveManager` emitted `recoveryAvailable` during startup recovery detection, but `AppPersistenceManager.initAutoSave()` never subscribed to it. Instead it used a separate `listAutoSaves()` call that was disconnected from the event flow.

**Fix**:
- Wired `recoveryAvailable` event subscription in `AppPersistenceManager.initAutoSave()` before calling `initialize()`
- The event handler captures auto-save entries and shows the recovery prompt to the user
- When accepted, restores from the most recent auto-save entry
- When declined, clears all auto-save data

**Tests added**: 6 new regression tests in `AppPersistenceManager.issue360.test.ts` covering event subscription ordering, prompt display, restore flow, dismiss flow, no-data case, and most-recent-entry selection.

**Files changed**:
- `src/AppPersistenceManager.ts`
- `src/AppPersistenceManager.test.ts`
- `src/AppPersistenceManager.issue360.test.ts`

## Issue #301: RV/GTO import diagnostics for skipped nodes and degraded modes are emitted internally but never surfaced to users

**Root cause**: `SessionGraph` emitted `skippedNodes` and `degradedModes` events during RV/GTO import, but `persistenceHandlers.ts` never subscribed to them. Users received no UI indication of lossy imports.

**Fix**:
- Added `skippedNodes` and `degradedModes` event subscriptions in `bindPersistenceHandlers()`
- Uses existing `formatSkippedNodesWarning()` and `formatDegradedModesWarning()` from `GTOGraphLoader.ts` to format messages
- Shows warning alerts via `showAlert()` (filters out `unmapped_protocol` nodes which are expected)

**Tests added**: 4 new tests covering skipped nodes notification, degraded modes notification, filtered unmapped_protocol nodes, and clean import (no warnings).

**Files changed**:
- `src/handlers/persistenceHandlers.ts`
- `src/handlers/persistenceHandlers.test.ts`

## Issue #347: The channel-isolation docs still advertise `Shift+L` as the normal luminance shortcut even though production routes that combo to the LUT panel

**Root cause**: `Shift+L` was assigned to both `channel.luminance` and `lut.togglePanel`, creating a conflict. `AppKeyboardHandler` treated both as contextual defaults, so neither was registered normally.

**Fix**:
- Removed `channel.luminance` from default key bindings entirely (redundant with `channel.grayscale` at `Shift+Y`)
- `Shift+L` now exclusively owned by `lut.togglePanel`, registered without context restriction
- Simplified `channel.luminance` handler and added explicit `lut.togglePanel` handler
- Removed contextual keyboard manager registrations for the Shift+L conflict from `App.ts`

**Tests added/updated**: Updated tests in `AppKeyboardHandler.test.ts` and `KeyboardActionMap.test.ts` to verify conflict resolution. Updated E2E tests to use `Shift+Y`.

**Files changed**:
- `src/utils/input/KeyBindings.ts`
- `src/AppKeyboardHandler.ts`
- `src/services/KeyboardActionMap.ts`
- `src/App.ts`
- `src/AppKeyboardHandler.test.ts`
- `src/services/KeyboardActionMap.test.ts`
- `docs/playback/channel-isolation.md`
- `docs/reference/keyboard-shortcuts.md`
- `features/channel-isolation.md`
- `features/keyboard-shortcuts.md`
- `e2e/grayscale.spec.ts`
- `e2e/channel-select.spec.ts`
- `e2e/screenshots/features.screenshot.ts`

## Issue #349: The published shortcut reference assigns several key combos to different actions in the same table

**Root cause**: The shortcut reference doc listed `Shift+B`, `Shift+R`, and `Shift+N` for channel actions even though those combos are owned by background cycling, rotate-left, and network sync respectively. The channel actions are suppressed by `AppKeyboardHandler.CONTEXTUAL_DEFAULTS`.

**Fix**:
- Removed the three conflicting channel shortcuts from the Channel View table in the shortcut reference
- Added an explanatory note directing users to the Shortcut Editor for reassignment

**Tests added**: 3 new tests in `KeyBindings.test.ts` verifying no duplicate assignments within doc sections, suppressed shortcuts not listed as active, and no cross-section modifier key collisions.

**Files changed**:
- `docs/reference/keyboard-shortcuts.md`
- `src/utils/input/KeyBindings.test.ts`

## Issue #350: Multiple docs still teach `Shift+R` / `Shift+B` / `Shift+N` channel shortcuts that production reserves for other actions

**Root cause**: Channel-isolation, troubleshooting, EXR-layers, and histogram docs all referenced `Shift+R`, `Shift+B`, and `Shift+N` as working channel shortcuts, but these are reserved by rotate-left, background-pattern cycling, and network sync.

**Fix**:
- Updated `channel-isolation.md`: replaced dead shortcuts with "toolbar or custom binding", added warning block
- Updated `troubleshooting.md`: replaced `Shift+N` with Channel Select dropdown reference
- Updated `exr-layers.md`: replaced `Shift+R`/`Shift+B` with `Shift+G` and Channel Select dropdown
- Updated `histogram.md`: replaced `Shift+R` with `Shift+G` and Channel Select dropdown

**Tests added**: 1 new test in `docs.consistency.test.ts` scanning the four doc files for the conflicting shortcuts.

**Files changed**:
- `docs/playback/channel-isolation.md`
- `docs/reference/troubleshooting.md`
- `docs/playback/exr-layers.md`
- `docs/scopes/histogram.md`
- `tests/docs.consistency.test.ts`

## Issue #336: The documentation repeatedly sends users to a `View menu` that the shipped app does not actually have

**Root cause**: Multiple docs referenced a "View menu" for accessing presentation mode, playlist, stereo modes, spherical projection, and stereo alignment. The shipped app has no View menu — these features are accessed via the View tab toolbar or header buttons.

**Fix**:
- `review-workflow.md`: "View menu" → "Presentation Mode button in the header bar"
- `playlist.md`: removed "selecting it from the View menu"
- `stereo-3d-viewing.md`: "View menu" → "Stereo dropdown in the View tab toolbar"
- `viewer-navigation.md`: "View menu" → "360 View button in the View tab toolbar"
- `stereo-3d.md`: "View menu" → "View tab toolbar"

**Tests added**: 5 new tests in `docs-ui-references.test.ts` verifying each doc file doesn't reference "View menu".

**Files changed**:
- `docs/advanced/review-workflow.md`
- `docs/advanced/playlist.md`
- `docs/guides/stereo-3d-viewing.md`
- `docs/playback/viewer-navigation.md`
- `docs/advanced/stereo-3d.md`
- `src/docs-ui-references.test.ts`

## Issue #337: The documentation also relies on a non-existent `Settings panel` for several real workflows

**Root cause**: Docs referenced a "Settings panel" for shortcut editing, client mode enablement, and ShotGrid API key configuration. No such panel exists in the shipped UI.

**Fix**:
- `keyboard-shortcuts.md`: "Settings panel" → "Help menu in the header bar by clicking Custom Key Bindings"
- `review-workflow.md`: removed "from the Settings panel or" (client mode uses URL parameter)
- `dcc-integration.md`: "OpenRV Web settings panel" → "ShotGrid panel's config section"

**Tests added**: 1 new test in `docs.consistency.test.ts` verifying the three doc files don't reference "Settings panel".

**Files changed**:
- `docs/reference/keyboard-shortcuts.md`
- `docs/advanced/review-workflow.md`
- `docs/advanced/dcc-integration.md`
- `tests/docs.consistency.test.ts`

## Issue #357: The session export docs tell users to save `.orvproject` files from the Export menu, but production only exposes RV/GTO exports there

**Root cause**: `docs/export/sessions.md` said users could save sessions from the Export menu, but the Export dropdown only has RV/GTO options. `.orvproject` save is triggered from the header Save button.

**Fix**:
- Clarified that `.orvproject` save uses the header Save button (or Ctrl+S)
- Clarified that RV/GTO exports use the Export menu's Session section
- Removed false claim that GTO sessions are read-only imports

**Tests added**: 1 new test in `docs.consistency.test.ts` verifying the doc doesn't claim `.orvproject` is in the Export menu.

**Files changed**:
- `docs/export/sessions.md`
- `tests/docs.consistency.test.ts`

## Issue #426: RV/GTO import cannot clear notes, version groups, or shot statuses when the incoming session data is empty

**Root cause**: `GTOGraphLoader` only assigned `sessionInfo.notes` when `notes.length > 0`, `sessionInfo.versionGroups` when `versionGroups.length > 0`, and `sessionInfo.statuses` when `parsedStatuses.length > 0`. This meant importing an RV/GTO session with empty review data could never clear existing data, despite `SessionGraph.loadFromGTO()` commenting that it "always calls, even for empty arrays, to clear old data."

**Fix**: Changed `GTOGraphLoader` to always assign the arrays when the relevant GTO component/section exists, even when empty. When the section does not exist at all, the field remains `undefined` (backward compat). Specifically:
- Notes: Always assign when `notesComp.exists()` is true
- Version groups: Always assign when `versionsComp.exists()` is true
- Statuses: Track `hasSourceGroups` flag and assign when any `RVSourceGroup` exists

**Tests added**: 8 regression tests in `GTOGraphLoader.issue426.test.ts` covering empty arrays, missing sections, and edge cases.

**Files changed**:
- `src/core/session/GTOGraphLoader.ts`
- `src/core/session/GTOGraphLoader.issue426.test.ts` (new)

## Issue #420: RV/GTO import ignores inactive RVColor and RVDisplayColor flags, so disabled grading can still be applied

**Root cause**: `parseColorAdjustments()` in `GTOSettingsParser.ts` read color values from RVColor and RVDisplayColor nodes without checking their `active` flag. `parseOutOfRange()` similarly ignored the flag. The serializer properly wrote `active=0` for disabled nodes, but the parser never honored it, causing disabled grading to be applied on import.

**Fix**: Added `active` flag checks in `parseColorAdjustments()` and `parseOutOfRange()`:
- RVColor with `active=0`: Skip exposure, gamma, contrast, scale, offset, saturation (luminanceLUT still parsed independently)
- RVDisplayColor with `active=0`: Skip brightness/gamma
- `parseOutOfRange()` returns `0` (off) when RVDisplayColor is inactive

**Tests added**: 15 regression tests in `GTOSettingsParser.test.ts` covering all active/inactive combinations.

**Files changed**:
- `src/core/session/GTOSettingsParser.ts`
- `src/core/session/GTOSettingsParser.test.ts`

## Issue #419: RV/GTO import cannot explicitly clear CDL, transform, or lens state when those nodes are present but inactive

**Root cause**: `parseCDL()`, `parseTransform()`, and `parseLens()` all returned `null` when their respective nodes had `active=0`. The restore handler only applied settings when non-null (`if (settings.cdl)`), so stale state from the current session was never cleared on import of a session with explicitly disabled CDL/transform/lens.

**Fix**: When a CDL/transform/lens node EXISTS but is inactive (`active=0`), return default/reset values instead of `null`:
- CDL: `DEFAULT_CDL` (slope=[1,1,1], offset=[0,0,0], power=[1,1,1], saturation=1)
- Transform: `DEFAULT_TRANSFORM` (no flip/flop/rotation)
- Lens: `DEFAULT_LENS_PARAMS` (all coefficients zero)
When the node does not exist at all, `null` is still returned (backward compat).

**Tests added**: 10 regression tests in `GTOSettingsParser.test.ts` covering inactive, missing, and active cases for all three node types.

**Files changed**:
- `src/core/session/GTOSettingsParser.ts`
- `src/core/session/GTOSettingsParser.test.ts`

## Issue #416: RV/GTO settings parsing extracts `linearize`, `outOfRange`, and `channelSwizzle`, but production never applies them

**Root cause**: `parseInitialSettings()` properly parsed `linearize`, `outOfRange`, and `channelSwizzle` from GTO files, but `handleSettingsLoaded()` in `persistenceHandlers.ts` had no branches to apply them. The parsed values were silently dropped.

**Fix**: Added full plumbing from persistence handler to viewer:
- Added `setLinearize`, `setOutOfRange`, `setChannelSwizzle` methods through the render pipeline (StateAccessor → Renderer → ViewerGLRenderer → Viewer)
- Added three restore branches in `handleSettingsLoaded()` for the missing settings
- Updated test mocks to include the new methods

**Tests added**: 5 regression tests in `persistenceHandlers.test.ts` covering linearize, outOfRange modes, channelSwizzle, and backward compatibility.

**Files changed**:
- `src/render/StateAccessor.ts`
- `src/render/Renderer.ts`
- `src/ui/components/ViewerGLRenderer.ts`
- `src/ui/components/Viewer.ts`
- `src/handlers/persistenceHandlers.ts`
- `src/handlers/persistenceHandlers.test.ts`
- `test/mocks.ts`

## Issue #423: RV/GTO import cannot clear markers when the file carries an empty marks array

**Root cause**: `GTOGraphLoader` only assigned `sessionInfo.marks` when the filtered array had `length > 0`. Same pattern as Issue #426. `MarkerManager.setFromFrameNumbers([])` properly supports clearing all markers, but the empty array never reached it.

**Fix**: Removed the `marks.length > 0` guard so empty arrays flow through when the marks property exists. Changed `SessionGraph` check to `marks !== undefined` for explicit intent. Applied the fix to both code paths that parse marks.

**Tests added**: 7 regression tests in `GTOGraphLoader.issue423.test.ts` covering empty arrays, missing properties, filtering, and edge cases.

**Files changed**:
- `src/core/session/GTOGraphLoader.ts`
- `src/core/session/SessionGraph.ts`
- `src/core/session/GTOGraphLoader.issue423.test.ts` (new)

## Issue #428: Share-link compare state cannot explicitly clear an unassigned B source

**Root cause**: `applySessionURLState()` only called `setSourceB()` when `sourceBIndex` was present, but never called `clearSourceB()` when it was absent. A share link from a session with no B assignment left the recipient's stale B assignment intact.

**Fix**: Added `clearSourceB()` to the `URLSession` interface. In `applySessionURLState()`, when `sourceAIndex` is present (compare-aware link) but `sourceBIndex` is absent, explicitly call `clearSourceB()`. Links without any compare state leave B untouched (backward compat).

**Tests added**: 4 regression tests in `SessionURLService.test.ts` covering clear-on-absent-B, set-on-present-B, no-compare-state, and round-trip.

**Files changed**:
- `src/services/SessionURLService.ts`
- `src/services/SessionURLService.test.ts`
- `test/mocks.ts`

## Issue #430: Share-link media load failures are silent to users

**Root cause**: When `loadSourceFromUrl()` failed in `applySessionURLState()`, only `console.warn()` was called. The same file already surfaced user-facing messages for malformed WebRTC links via `networkControl.showInfo()`, but not for media load failures.

**Fix**: Added `networkControl.showInfo('Failed to load shared media: <reason>')` in the catch block, matching the pattern used for WebRTC errors. Console.warn preserved for debugging.

**Tests added**: 3 regression tests covering Error rejections, non-Error rejections, and success (no false notification).

**Files changed**:
- `src/services/SessionURLService.ts`
- `src/services/SessionURLService.test.ts`

## Issue #432: Share-link parsing validates `sourceIndex`, but not A/B compare indices

**Root cause**: `applySessionURLState()` clamped the primary `sourceIndex` before applying, but forwarded `sourceAIndex` and `sourceBIndex` raw to the session. Out-of-range indices were silently ignored by ABCompareManager, leaving stale local assignments.

**Fix**: Added validation/clamping before applying A/B indices:
- `sourceAIndex`: Clamped to `[0, sourceCount-1]`
- `sourceBIndex`: If out of range (negative, >= sourceCount, or sourceCount is 0), calls `clearSourceB()` instead

**Tests added**: 8 regression tests covering out-of-range, negative, boundary, and zero-source-count scenarios.

**Files changed**:
- `src/services/SessionURLService.ts`
- `src/services/SessionURLService.test.ts`

## Issue #433: Malformed normal session share links fail silently during URL bootstrap

**Root cause**: `handleURLBootstrap()` did nothing when `decodeSessionState()` returned null for a malformed `#s=...` hash. By contrast, malformed WebRTC links got user-facing messages via `networkControl.showInfo()`.

**Fix**: Added an `else if` branch: when the hash contains a `s=` parameter but decode returns null, calls `networkControl.showInfo('Could not restore shared session state: the link may be corrupted or incomplete.')`. Added a private helper `hashContainsSessionParam()` so the notification only fires for malformed share links, not normal app opens.

**Tests added**: 4 regression tests covering malformed hash, no hash, valid hash, and truncated base64.

**Files changed**:
- `src/services/SessionURLService.ts`
- `src/services/SessionURLService.test.ts`

## Issue #411: Partial project/snapshot restore replays source-indexed review state without remapping it to surviving sources

**Root cause**: `SessionSerializer.fromJSON()` computed `mediaIndexMap` (old→new source index mapping when some media fails to load) but only used it for representations. Playlist clips, notes, version groups, and statuses were restored with their original source indices, causing review data to attach to wrong sources during partial restore.

**Fix**: Added `remapSubsystemSourceIndices()` method that remaps source indices through `mediaIndexMap` for all four subsystems:
- Playlist clips: Remap `sourceIndex`, drop clips whose source was lost
- Notes: Remap `sourceIndex`, drop notes whose source was lost
- Version groups: Remap each entry's `sourceIndex`, drop lost entries, remove empty groups, clamp `activeVersionIndex`
- Statuses: Remap `sourceIndex`, drop entries whose source was lost
Called from `fromJSON()` inside the existing `if (mediaIndexMap.size > 0)` block.

**Tests added**: 15 regression tests in `SessionSerializer.issue411.test.ts` covering all subsystem remapping, lost source handling, identity case, and combined scenarios.

**Files changed**:
- `src/core/session/SessionSerializer.ts`
- `src/core/session/SessionSerializer.issue411.test.ts` (new)

## Issue #369: Network badge hidden for solo host
## Issue #370: Host labeled "Host" instead of "You (Host)"

**Root cause (369)**: `NetworkControl.updateBadge()` used `count > 1` to show the badge, hiding it when only the host was in the room (count=1). The docs said it should always show participant count.

**Root cause (370)**: `NetworkControl.updateUserList()` only checked `user.isHost` to show a "Host" badge, with no concept of which user is the local user. The docs said the local host should be labeled "You (Host)".

**Fix**:
- Changed badge visibility condition from `count > 1` to `count >= 1`
- Added `localUserId` tracking to `NetworkControlState`
- Added `setLocalUserId()` method to `NetworkControl`
- Rewrote badge logic: local host → "You (Host)", local non-host → "You", remote host → "Host"
- Wired `setLocalUserId()` in `AppNetworkBridge` on `roomCreated`, `roomJoined`, and `roomLeft` events

**Tests added**: 6 new regression tests in `NetworkControl.test.ts` (NCC-022b, NCC-022c, NCC-023 through NCC-027) covering solo host badge, empty user badge, and all four "You/Host" badge combinations. Updated `AppNetworkBridge.test.ts` mock.

**Files changed**:
- `src/ui/components/NetworkControl.ts`
- `src/ui/components/NetworkControl.test.ts`
- `src/AppNetworkBridge.ts`
- `src/AppNetworkBridge.test.ts`
- `docs/advanced/network-sync.md`

## Issue #302: Media representation failures and automatic fallbacks are emitted internally, but the app never surfaces them

**Root cause**: `MediaRepresentationManager` emits `representationError` and `fallbackActivated` events, forwarded through `SessionMedia` to the session. But `AppPlaybackWiring` only subscribed to `representationChanged`, not the error/fallback events. Users got no visible indication when playback quality degraded.

**Fix**: Added subscriptions in `AppPlaybackWiring.ts` for both events, surfacing them to users via the existing `showAlert()` notification system:
- `representationError`: shows warning (system-initiated) or error (user-initiated) alert
- `fallbackActivated`: shows info alert with the fallback representation's label

**Tests added**: 3 regression tests in `AppPlaybackWiring.test.ts` (PW-016, PW-017, PW-018) covering system error, user-initiated error, and fallback activation.

**Files changed**:
- `src/AppPlaybackWiring.ts`
- `src/AppPlaybackWiring.test.ts`

## Issue #305: `NetworkSyncManager` emits toast-style collaboration feedback, but the production app never consumes it

**Root cause**: `NetworkSyncManager` emits `toastMessage` events for state-sync timeouts, reconnect progress, peer join/leave, etc. `AppNetworkBridge` only subscribed to `connectionStateChanged`, `roomCreated`, `roomJoined`, `usersChanged`, `error`, and `rttUpdated` — never `toastMessage`.

**Fix**: Added `toastMessage` event subscription in `AppNetworkBridge.ts` that routes messages to `networkControl.showError()` (for error type) or `networkControl.showInfo()` (for info/success/warning types).

**Tests added**: 4 regression tests in `AppNetworkBridge.test.ts` (ANB-140 through ANB-143) covering info, success, error types and disposal cleanup.

**Files changed**:
- `src/AppNetworkBridge.ts`
- `src/AppNetworkBridge.test.ts`

## Issue #306: Media-cache failures are emitted internally, but the shipped app never surfaces them

**Root cause**: `MediaCacheManager` emits `error` events for OPFS cache failures during init, writes, and clearing. The app only fire-and-forget initialized the cache with a debug log. No production subscriber existed for cache error events.

**Fix**:
- Subscribed to `cacheManager.on('error')` in `App.ts` wiring
- Routes errors to `CacheIndicator.showError()` for visual display in the cache bar
- Shows `showAlert` warning dialog for init failures (caching unavailable)
- Logs all cache errors to `console.warn`
- Added `showError(message)` method to `CacheIndicator` with error/clear state

**Tests added**: 5 regression tests in `CacheIndicator.test.ts` (CACHE-U120 through CACHE-U124) + 8 tests in new `MediaCacheErrorSurfacing.test.ts`.

**Files changed**:
- `src/App.ts`
- `src/ui/components/CacheIndicator.ts`
- `src/ui/components/CacheIndicator.test.ts`
- `src/cache/MediaCacheErrorSurfacing.test.ts` (new)

## Issue #374: Snapshot creation is hardwired to anonymous quick-save behavior instead of the documented name-and-description flow

**Root cause**: The Snapshot panel's `Create Snapshot` button emitted a bare `createRequested` event, wired directly to `createQuickSnapshot()` which auto-generated a timestamp name. No UI prompted the user for a name or description.

**Fix**:
- Added `showPrompt` dialog when clicking "Create Snapshot" in `SnapshotPanel`
- Updated `createRequested` event payload to `{ name?: string; description?: string }`
- Added `createSnapshot(name?, description?)` to `AppPersistenceManager`
- Falls back to auto-generated timestamp name when user leaves name blank

**Tests added**: 5 tests in `SnapshotPanel.test.ts` (SNAP-080 through SNAP-084), 4 tests in `AppPersistenceManager.test.ts` (APM-044 through APM-047), 2 tests in `AppPlaybackWiring.test.ts` (PW-050, PW-051).

**Files changed**:
- `src/ui/components/SnapshotPanel.ts`
- `src/ui/components/SnapshotPanel.test.ts`
- `src/AppPlaybackWiring.ts`
- `src/AppPlaybackWiring.test.ts`
- `src/AppPersistenceManager.ts`
- `src/AppPersistenceManager.test.ts`

## Issue #378: Snapshot descriptions are searchable and displayable, but the shipped UI never lets users author or edit them

**Root cause**: The Snapshot panel supports searching by description and renders description text on cards, but no "edit description" action existed. `SnapshotManager.updateDescription()` had no live caller.

**Fix**:
- Added "Edit Description" button (note icon) to each snapshot card's action row
- Shows `showPrompt` dialog pre-populated with current description
- Emits `descriptionUpdated` event wired to `snapshotManager.updateDescription()`

**Tests added**: 4 tests in `SnapshotPanel.test.ts` (SNAP-044 through SNAP-047) covering edit prompt, cancellation, empty description, and unchanged description.

**Files changed**:
- `src/ui/components/SnapshotPanel.ts`
- `src/ui/components/SnapshotPanel.test.ts`
- `src/AppPlaybackWiring.ts`
- `src/AppPlaybackWiring.test.ts`

## Issue #382: The session export docs say RV/GTO sessions are import-only, but the shipped Export menu still saves `.rv` and `.gto`

**Root cause**: Documentation bug. `docs/export/sessions.md` incorrectly stated "GTO sessions are read-only imports -- they are not re-exported in GTO format." The shipped Export control has working "Save RV Session (.rv)" and "Save RV Session (.gto)" menu items wired to `persistenceManager.saveRvSession()`.

**Fix**: Updated `docs/export/sessions.md` to accurately document both import and export capabilities for RV/GTO session formats.

**Tests added**: 4 regression tests in `ExportControl.test.ts` (EXPORT-U080 through EXPORT-U083) verifying the RV/GTO export menu items exist and emit the correct events.

**Files changed**:
- `docs/export/sessions.md`
- `src/ui/components/ExportControl.test.ts`

## Issue #348: The shortcut docs still advertise `H` and `W` for histogram and waveform even though those defaults are hidden by conflicts
## Issue #464: The UI overview still teaches `H` and `W` as direct Histogram/Waveform shortcuts even though those defaults are hidden by conflicts

**Root cause**: Documentation bug across multiple doc files. After Issues #1-3 moved H/W/G to context-aware dispatch, the docs still advertised H/W as direct scope shortcuts.

**Fix**: Updated 8 documentation files to remove incorrect H/W scope shortcut references:
- `docs/reference/keyboard-shortcuts.md` — removed H/W from scopes table, added fit shortcuts section
- `docs/getting-started/ui-overview.md` — changed to "*(none by default)*"
- `docs/scopes/histogram.md`, `docs/scopes/waveform.md` — updated toggle instructions
- `docs/color/primary-controls.md`, `docs/color/tone-mapping.md`, `docs/advanced/filters-effects.md` — removed parenthetical shortcuts
- `UI.md` — updated shortcut table

**Tests added**: 4 documentation consistency tests in `tests/docs.consistency.test.ts`.

**Files changed**: 8 doc files + `tests/docs.consistency.test.ts`

## Issue #371: The playback docs describe a labeled loop-mode button, but production renders an icon-only compact control

**Root cause**: Docs described a 70px wide button with visible "Loop"/"Ping"/"Once" labels. The shipped button is intentionally compact (28px, icon-only) with mode name only in aria-label.

**Fix**:
- Added `title` attribute (tooltip) to loop button showing current mode name on hover
- Updated `docs/playback/loop-modes-stepping.md` to describe icon-only control with tooltip
- Updated `docs/getting-started/ui-overview.md` to match

**Tests added**: 2 regression tests in `HeaderBar.test.ts` (HDR-U052, HDR-U053) verifying tooltip text updates across all loop modes.

**Files changed**:
- `src/ui/components/layout/HeaderBar.ts`
- `src/ui/components/layout/HeaderBar.test.ts`
- `docs/playback/loop-modes-stepping.md`
- `docs/getting-started/ui-overview.md`

## Issue #264: Mu compat `imageGeometryByTag()` ignores the tag argument entirely

**Root cause**: `imageGeometryByTag(imageName, _tag)` in `MuEvalBridge.ts` explicitly ignored the `tag` parameter and forwarded directly to `imageGeometry(imageName)`. The `RenderedImageInfo` type also had no `tag` field, so there was no way to associate tags with rendered images.

**Fix**:
- Added optional `tag?: string` field to `RenderedImageInfo` in `types.ts`
- Implemented tag-based lookup in `imageGeometryByTag()`: first searches for an image matching both `imageName` and `tag`, then falls back to name-only lookup via `imageGeometry()` when tag is empty or no match is found

**Tests added**: 9 regression tests in `MuEvalBridge.test.ts` covering:
- Tag-based lookup returns correct geometry when name+tag match (with dimension assertions)
- Different tags on same image name return different geometry
- Fallback to name-based lookup when tag is not found
- Fallback when tag is empty string
- Fallback when image has no tag set
- Returns empty array when neither name nor tag match
- Tag matches but name does not (requires both)
- First-match-wins when multiple images share same name+tag
- Empty rendered images list returns empty array

**Files changed**:
- `src/compat/types.ts`
- `src/compat/MuEvalBridge.ts`
- `src/compat/__tests__/MuEvalBridge.test.ts`

## Issue #317: Review-status semantics are lossy: several documented production states collapse into unrelated local values

**Root cause**: `ShotStatus` type only had 5 values (`pending`, `approved`, `needs-work`, `cbb`, `omit`), while the review workflow required 8 distinct states. ShotGrid integration collapsed `fin -> approved`, `ip -> pending`, `hld -> pending`, making statuses lossy across round-trips.

**Fix**:
- Extended `ShotStatus` from 5 to 8 values: added `in-review`, `final`, `on-hold`
- Added colors: blue for `in-review`, amber/gold for `final`, red for `on-hold`; moved `omit` from red to slate
- Fixed ShotGrid mappings: `fin -> final`, `ip -> in-review`, `hld -> on-hold` (with reverse mappings)
- Added `fromSerializable` validation: unknown statuses default to `pending`
- Updated `VALID_STATUSES` array and `getStatusCounts` initializer
- Updated review-workflow docs to list all 8 statuses

**Tests added**: 9 regression tests across StatusManager.test.ts and ShotGridBridge.test.ts:
- New status values can be set/retrieved/counted
- All 8 statuses survive ShotGrid round-trip (`local -> SG -> local`)
- Colors defined for all 8 statuses
- VALID_STATUSES has correct length
- Old 5-status serialized data loads correctly (migration test)
- Unknown/corrupted statuses default to `pending` on deserialization
- ShotGrid mapping updated for all new statuses

**Files changed**:
- `src/core/session/StatusManager.ts`
- `src/integrations/ShotGridBridge.ts`
- `src/core/session/StatusManager.test.ts`
- `src/integrations/ShotGridBridge.test.ts`
- `docs/advanced/review-workflow.md`

## Issue #333: Reference `toggle` mode doesn't actually toggle between live and reference

**Root cause**: `ReferenceManager` had no toggle state mechanism. The Viewer's toggle mode branch unconditionally drew the reference image over the full frame, making it a permanent replacement rather than a switchable comparison.

**Fix**:
- Added `showingReference: boolean` to `ReferenceState` (defaults to `false`, showing live)
- Added `toggleView()` method (guarded: only works in toggle mode) and `isShowingReference()` getter
- `disable()` and `setViewMode()` reset `showingReference` to `false`
- Viewer's `setReferenceImage()` gains a 5th `showingReference` parameter (default `true` for backward compat)
- Toggle mode now only draws reference when `showingReference` is true; otherwise live frame shows through
- `buildViewTab.ts` passes `state.showingReference` through to the Viewer

**Tests added**: 10 regression tests (REF-030 through REF-039) covering:
- Initial state is false (showing live)
- toggleView() flips state in toggle mode
- Multiple toggles alternate correctly
- setViewMode resets showingReference
- toggleView() emits stateChanged
- State exposed in getState()
- No-op after dispose
- Switching modes and back resets state
- toggleView() is no-op in non-toggle modes
- disable() resets showingReference

**Files changed**:
- `src/ui/components/ReferenceManager.ts`
- `src/ui/components/ReferenceManager.test.ts`
- `src/ui/components/Viewer.ts`
- `src/services/tabContent/buildViewTab.ts`

## Issue #434: Malformed WebSocket sync messages are dropped silently with no error path

**Root cause**: `WebSocketClient.handleMessage()` silently returned when `deserializeMessage()` failed, with no event emission. `NetworkSyncManager` never learned about protocol corruption, so users saw random state drift with no explanation.

**Fix**:
- Added `warning` event to `WebSocketClientEvents` (separate from `error` to avoid triggering reconnection)
- `handleMessage()` now calls `emitMalformedMessageWarning()` which emits a `warning` with code `MALFORMED_MESSAGE`, descriptive message, and truncated raw data preview (max 120 chars)
- Rate-limited to 5 warnings per 10-second window to prevent flooding
- Rate-limit counters reset on disconnect and reconnect (`cleanup()` and `onopen`)
- `NetworkSyncManager` subscribes to `warning` and forwards it as a `toastMessage` for user visibility

**Tests added**: 7 regression tests across WebSocketClient.test.ts and NetworkSyncManager.test.ts:
- Warning emitted on malformed JSON and structurally invalid messages
- Warning payload includes code, message, and truncated detail
- Long messages truncated in detail field
- Rate limiting at boundary (5 of 10 messages emit)
- Rate limit resets after time window elapses
- Rate limit resets after disconnect/reconnect cycle
- NetworkSyncManager forwards warning as toastMessage

**Files changed**:
- `src/network/types.ts`
- `src/network/WebSocketClient.ts`
- `src/network/WebSocketClient.test.ts`
- `src/network/NetworkSyncManager.ts`
- `src/network/NetworkSyncManager.test.ts`

## Issue #439: DCC LUT sync requests can apply out of order when multiple LUT URLs arrive quickly

**Root cause**: `fetchAndApplyLUT()` was async with no ordering mechanism. Multiple concurrent calls could complete in any order, and a slow old request could overwrite a newer LUT.

**Fix**: Added "latest request wins" pattern using a `lutGeneration` counter on `DCCWiringState`:
- Each `fetchAndApplyLUT()` call increments `state.lutGeneration` at start
- After each `await`, checks if generation still matches before proceeding
- Stale results are logged and discarded
- No changes to existing interfaces or caller signatures (only added a `state` parameter to `fetchAndApplyLUT`)

**Tests added**: 6 regression tests in `AppDCCWiring.test.ts`:
- Single request applies normally
- Slow first request discarded when fast second completes
- Three rapid requests — only last applies
- Fetch failure doesn't apply LUT
- HTTP error doesn't apply LUT
- Generation counter starts at 0

**Files changed**:
- `src/AppDCCWiring.ts`
- `src/AppDCCWiring.test.ts` (new)

## Issue #477: Clipping overlay hardcodes trigger values instead of allowing configurable thresholds

**Root cause**: `ClippingOverlayState` had no threshold fields. Shadow detection was hardcoded to `<= 1` and highlight detection to `>= 254` in 0-255 space, with no way to adjust.

**Fix**:
- Added `shadowThreshold` (default 0.0) and `highlightThreshold` (default 1.0) to `ClippingOverlayState` as normalized 0.0-1.0 values
- Updated `apply()` to compute pixel limits from thresholds: `floor(t * 253 + 1)` for shadow, `ceil(t * 253 + 1)` for highlight
- Added `setShadowThreshold()` and `setHighlightThreshold()` setters with 0-1 clamping
- Default thresholds produce identical detection to original hardcoded values (backward compatible)

**Tests added**: 10 regression tests (CLIP-U110 through CLIP-U119):
- Default thresholds match existing behavior
- Custom thresholds detect near-clipping pixels
- Threshold clamping to 0-1 range
- Setter idempotency
- setState with thresholds
- Reset restores defaults
- Backward compatibility equivalence

**Files changed**:
- `src/ui/components/ClippingOverlay.ts`
- `src/ui/components/ClippingOverlay.test.ts`

## Issue #484: Clipping overlay has no "both clipped" distinct highlight color

**Root cause**: The overlay only had two branches (highlight → highlightColor, shadow → shadowColor). Pixels clipped in both directions got the highlight color, with no way to distinguish them.

**Fix**:
- Added `bothColor` to `ClippingOverlayState` (default: yellow `{ r: 250, g: 204, b: 21 }`)
- Added `setBothColor()` setter with idempotency check
- Updated `apply()` detection priority: both-clipped > highlight-clipped > shadow-clipped
- Backward compatible: existing highlight/shadow behavior unchanged

**Tests added**: 8 regression tests (CLIP-U100 through CLIP-U107):
- Both-clipped pixel gets bothColor
- Highlight-only and shadow-only still get correct colors
- bothColor customizable via setter and setState
- Default included in state
- Idempotency and reset behavior

**Files changed**:
- `src/ui/components/ClippingOverlay.ts`
- `src/ui/components/ClippingOverlay.test.ts`

## Issue #518: `isAvifFile()` returns true for gainmap AVIFs, relying on registry ordering

**Root cause**: `isAvifFile()` only checked the ftyp brand and returned true for all AVIF files including gainmap AVIFs. Correct behavior depended on decoder registry ordering (gainmap decoder placed first), not the detector itself.

**Fix**:
- Imported `isGainmapAVIF` from `AVIFGainmapDecoder.ts` into `avif.ts`
- After brand check passes, calls `isGainmapAVIF(buffer)` and returns false if it matches
- The detector is now self-contained and correct regardless of registry ordering
- No circular dependency (one-way import)

**Tests added**: 3 regression tests in `avif.test.ts`:
- Gainmap AVIF (avif brand) returns false
- Gainmap AVIF (avis brand) returns false
- Gainmap AVIF (mif1 brand) returns false

**Files changed**:
- `src/formats/avif.ts`
- `src/formats/avif.test.ts`

## Issue #538: Switching representations while playing pauses playback and never resumes it

**Root cause**: `SessionMedia.switchRepresentation()` paused playback before delegating to the representation manager, but never resumed it after a successful switch. No production subscriber on representation events restarted playback either.

**Fix**:
- Save `wasPlaying` state before pausing in `switchRepresentation()`
- After a successful switch (`switchRepresentation` returns `true`), call `this._host!.play()` to resume
- Added `play(): void` to `SessionMediaHost` interface and wired it in `Session.ts`
- If the switch fails (returns `false`) or throws, playback stays paused

**Tests added**: 4 regression tests in `SessionMedia.test.ts` (SM-048 through SM-051):
- SM-048: Resumes playback after successful switch when was playing
- SM-049: Does not resume playback after failed switch
- SM-050: Does not resume playback when was not playing before switch
- SM-051: Does not resume playback when switch throws an error

**Files changed**:
- `src/core/session/SessionMedia.ts`
- `src/core/session/Session.ts`
- `src/core/session/SessionMedia.test.ts`

## Issue #522: ShotGrid media loading only recognizes `mp4|mov|webm|mkv` as video
## Issue #523: DCC media loading uses a narrower hardcoded video-extension list than the rest of the app

**Root cause**: Both `ShotGridIntegrationBridge` and `AppDCCWiring` had their own hardcoded video extension lists (a regex and a constant array respectively) instead of using the canonical `SupportedMediaFormats` module. This meant supported video containers like `.m4v`, `.3gp`, `.ogv`, `.mxf`, etc. were misrouted into `loadImage()`.

**Fix**:
- Added `isVideoExtension(ext)` to `SupportedMediaFormats.ts` as the single source of truth for video extension classification
- Replaced the hardcoded regex in `ShotGridIntegrationBridge.ts` with extension extraction + `isVideoExtension()`, also adding query string/fragment stripping
- Removed the `VIDEO_EXTENSIONS` constant from `AppDCCWiring.ts` and replaced `VIDEO_EXTENSIONS.includes(ext)` with `isVideoExtension(ext)`

**Tests added**: 8 new tests:
- 6 in `SupportedMediaFormats.test.ts` (SMF-V001 through SMF-V006): exhaustive coverage of `isVideoExtension()`
- 2 in `ShotGridIntegrationBridge.test.ts` (SG-INT-004b, SG-INT-004c): extended format recognition and query string stripping

**Files changed**:
- `src/utils/media/SupportedMediaFormats.ts`
- `src/utils/media/SupportedMediaFormats.test.ts`
- `src/integrations/ShotGridIntegrationBridge.ts`
- `src/integrations/ShotGridIntegrationBridge.test.ts`
- `src/AppDCCWiring.ts`

## Issue #552: Mu compat `remoteContacts()` returns local labels instead of peer contact names

**Root cause**: `MuNetworkBridge.remoteContacts()` mapped `connectionInfo.values()` to `info.name`, which was the caller-supplied local label from `remoteConnect(name, host, port)`. The actual peer identity stored in `peerContactName` (set during handshake) was never used.

**Fix**: Changed `remoteContacts()` to return `info.peerContactName ?? info.name`, returning the peer's identity received via handshake with a fallback to the local label if handshake hasn't occurred. Added `peerContactName` and `peerPermission` to the `RemoteConnectionInfo` interface type.

**Tests added**: 4 regression tests in `MuNetworkBridge.test.ts` covering pre-handshake fallback, post-handshake peer name, mixed connections, and `remoteApplications()` still returning local labels.

**Files changed**:
- `src/compat/MuNetworkBridge.ts`
- `src/compat/types.ts`
- `src/compat/__tests__/MuNetworkBridge.test.ts`

## Issue #542: Async idle-fallbacks reported as successful before they actually load

**Root cause**: `handleRepresentationError()` in `MediaRepresentationManager` used fire-and-forget (`void this.switchRepresentation(...)`) for the idle-fallback path and returned `true` optimistically. `SessionSerializer.fromJSON()` relied on this return value to decide whether to warn about failed representation restores.

**Fix**: Made `handleRepresentationError()` async, replacing the fire-and-forget with `return this.switchRepresentation(...)` so it properly awaits the fallback switch and returns the actual result.

**Tests added**: Updated existing tests from sync to async, changed the "optimistically true" test to verify actual results, added 2 regression tests for cascading fallback failures.

**Files changed**:
- `src/core/session/MediaRepresentationManager.ts`
- `src/core/session/MediaRepresentationManager.test.ts`

## Issue #537: Removing last active representation leaves source shim pointing at disposed node

**Root cause**: `removeRepresentation()` disposed the loader for the removed representation but when it was active with no fallback, only set `activeRepresentationIndex` to `-1` without clearing source-level node fields. The disposed loader's nodes remained referenced by the source.

**Fix**: Updated `applyRepresentationShim()` to accept `null` representation (clearing all source node fields), and called it in `removeRepresentation()` when the removed rep was active with no fallback.

**Tests added**: 3 regression tests verifying stale field clearing on last-rep removal, no-ready-fallback clearing, and non-active removal preservation.

**Files changed**:
- `src/core/session/MediaRepresentationManager.ts`
- `src/core/session/SessionMedia.ts`
- `src/core/session/MediaRepresentationManager.test.ts`

## Issue #364: Annotation import always replaces; merge and frame-offset never exposed

**Root cause**: The lower-level `applyAnnotationsJSON()` already supported `mode: 'merge'` and `frameOffset`, but `AppPlaybackWiring.ts` hardcoded `{ mode: 'replace' }` and `ExportControl.ts` offered no options dialog.

**Fix**: Added `showAnnotationImportDialog()` to the Modal system (consistent with existing dialog patterns), presenting radio buttons for import mode (Replace/Merge) and a number input for frame offset. Updated the import flow to show this dialog before applying annotations, with success messages reflecting the chosen options.

**Tests added**: 4 regression tests in `AppPlaybackWiring.test.ts` covering dialog opening, merge mode, frame offset, and default replace behavior.

**Files changed**:
- `src/ui/components/shared/Modal.ts`
- `src/AppPlaybackWiring.ts`
- `src/AppPlaybackWiring.test.ts`

## Issue #533: Representation switching never calls `mapFrame()` for frame-accurate remapping

**Root cause**: `MediaRepresentationManager` implemented `mapFrame()` for frame-accurate switching between editorial-offset variants, but `switchRepresentation()` never called it or updated the host's current frame.

**Fix**: Added `_computeMappedFrame()` that checks if two representations have different `startFrame` values, and calls `mapFrame()`. Both switch paths now compute and include `mappedFrame` in the `representationChanged` event. `SessionMedia` applies the mapped frame via `setCurrentFrame()`.

**Tests added**: 5 regression tests for frame remapping on switch: different startFrame, same startFrame, clamping, idle-rep loading, and no-previous-rep cases. Added `mappedFrame` to `RepresentationManagerEvents` and `SessionMediaEvents`.

**Files changed**:
- `src/core/session/MediaRepresentationManager.ts`
- `src/core/types/representation.ts`
- `src/core/session/SessionMedia.ts`
- `src/core/session/MediaRepresentationManager.test.ts`

## Issue #536: Representation switches leave duration/FPS stale

**Root cause**: `applyRepresentationShim()` only copied width/height from the representation, never updating `source.duration`, `source.fps`, or emitting host playback events. Normal media loads update all of these.

**Fix**: Added `duration` and `fps` fields to representation types, loader results, and serialization. `VideoRepresentationLoader` and `SequenceRepresentationLoader` now detect and return these values. `applyRepresentationShim()` updates source duration/fps and emits appropriate events (durationChanged, fpsChanged, inOutChanged).

**Tests added**: 8 regression tests (SM-087 through SM-094) covering duration/fps updates, event emission, value preservation, and non-current source behavior.

**Files changed**:
- `src/core/types/representation.ts`
- `src/core/session/loaders/RepresentationLoader.ts`
- `src/core/session/loaders/VideoRepresentationLoader.ts`
- `src/core/session/loaders/SequenceRepresentationLoader.ts`
- `src/core/session/MediaRepresentationManager.ts`
- `src/core/session/SessionMedia.ts`
- `src/core/session/SessionMedia.test.ts`
- `src/core/session/loaders/RepresentationLoaderFactory.test.ts`

## Issue #540: Representation switches leave `source.name` and `source.url` pinned to base media

**Root cause**: `applyRepresentationShim()` updated only resolution and node-specific fields, never rewriting `source.name` or `source.url` from the active representation's label/path/url.

**Fix**: Added an `_originalSourceIdentity` map to save original name/url before first overwrite. On representation apply, updates `source.name` from `representation.label` and `source.url` from `loaderConfig.url`/`loaderConfig.path`. On null representation (clearing), restores originals.

**Tests added**: 7 regression tests (SM-095 through SM-101) covering label update, url update, path fallback, empty label preservation, original restoration, multi-switch stability, and no-url preservation.

**Files changed**:
- `src/core/session/SessionMedia.ts`
- `src/core/session/SessionMedia.test.ts`

## Issue #545: Public source/rendered-image events stay stale across representation switches

**Root cause**: `EventsAPI` subscribed to `representationError` but not `representationChanged` or `fallbackActivated`. Representation switches didn't update `_lastLoadedSource` or trigger `renderedImagesChanged`.

**Fix**: Added `representationChanged` and `fallbackActivated` to `OpenRVEventName`. Added subscriptions that extract resolution/label from the representation, update `_lastLoadedSource`, emit the public event, and call `emitCurrentRenderedImages()`. Updated `docs/api/index.md` event reference.

**Tests added**: 6 regression tests (API-U545a through API-U545f) covering event name presence, _lastLoadedSource updates, renderedImagesChanged emission, stale overwrite, and unsubscribe.

**Files changed**:
- `src/api/EventsAPI.ts`
- `src/api/OpenRVAPI.test.ts`
- `docs/api/index.md`

## Issue #546: `currentSourceChanged` not emitted for representation switches

**Root cause**: `SessionMedia` emitted `currentSourceChanged` only from `setCurrentSource()` on index change. Representation switches emitted `representationChanged`/`fallbackActivated` but not `currentSourceChanged`, leaving downstream listeners (QC state clearing, API bridge) with stale state.

**Fix**: After forwarding `representationChanged` and `fallbackActivated` events, added a check: if the event's `sourceIndex` matches the current source index, also emit `currentSourceChanged`. This preserves correct event ordering (representation event fires first).

**Tests added**: 5 regression tests (SM-102 through SM-106) covering emission on current source, non-emission on non-current source, fallback variants, and event ordering guarantee.

**Files changed**:
- `src/core/session/SessionMedia.ts`
- `src/core/session/SessionMedia.test.ts`

## Issue #560: `openrv.dispose()` doesn't detach plugin registry

**Root cause**: `OpenRVAPI.dispose()` only marked the API unready and disposed submodules. It never informed `PluginRegistry`, cleared `apiRef`/`eventsAPI`, or reset the plugin event bus. Active plugin contexts kept stale references to the disposed API.

**Fix**: Added `detach()` method to `PluginRegistry` that clears `apiRef`, `paintEngineRef`, and calls `eventBus.dispose()`. Called from `OpenRVAPI.dispose()`. After disposal, `context.api` throws "OpenRV API not yet initialized" instead of returning a stale reference.

**Tests added**: 4 API-level tests (API-U560a through API-U560d), 4 registry-level tests (PREG-070 through PREG-073), and 3 event bus tests (PEVT-061 through PEVT-063) covering stale reference prevention, subscription cleanup, re-initialization, and idempotency.

**Files changed**:
- `src/api/OpenRVAPI.ts`
- `src/plugin/PluginRegistry.ts`
- `src/api/OpenRVAPI.test.ts`
- `src/plugin/PluginRegistry.test.ts`
- `src/plugin/PluginEventBus.test.ts`

## Issue #424: RV/GTO crop restore fails for still-image sessions (RVImageSource)

**Root cause**: `SessionGraph.parseSession()` only extracted `sourceWidth`/`sourceHeight` from `RVFileSource` protocol nodes. Still-image sessions exported as `RVImageSource` were missed, leaving dimensions at 0. This caused `parseCrop()` to fall back to `{ x: 0, y: 0, width: 1, height: 1 }` (full-frame), discarding the authored crop.

**Fix**: After the `RVFileSource` loop, if dimensions are still 0, now also iterates `RVImageSource` protocol nodes using the same proxy-size extraction logic. `RVFileSource` always takes precedence.

**Tests added**: 4 regression tests (ISS-424-001 through ISS-424-004) covering RVImageSource crop, precedence, fallback, and crash safety.

**Files changed**:
- `src/core/session/SessionGraph.ts`
- `src/core/session/SessionGraph.issue424.test.ts` (new)

## Issue #425: RV/GTO paint annotation aspect ratio wrong for RVImageSource sessions

**Root cause**: Same as #424 — `aspectRatio` was only computed from `RVFileSource`. Already resolved by the #424 fix which also computes aspect ratio in the `RVImageSource` fallback path.

**Fix**: Covered by #424 fix. Regression tests added to verify correct aspect ratio is passed to `parsePaintAnnotations()`.

**Tests added**: 6 regression tests (ISS-425-001 through ISS-425-006) covering aspect ratio from RVImageSource, RVFileSource, precedence, defaults, non-square, and square sources.

**Files changed**:
- `src/core/session/SessionGraph.issue425.test.ts` (new)

## Issue #427: Multi-source RV/GTO imports use inconsistent dimensions for crop vs annotations

**Root cause**: The `RVFileSource` loop overwrote `aspectRatio` on every source while `sourceWidth`/`sourceHeight` were only set from the first. Crop used first source's dimensions; annotations used last source's aspect ratio.

**Fix**: Moved `aspectRatio` computation inside the `if (sourceWidth === 0 && sourceHeight === 0)` guard in both the `RVFileSource` and `RVImageSource` loops. Now both crop and annotation geometry consistently use the first source's dimensions.

**Tests added**: 5 regression tests (ISS-427-001 through ISS-427-005) covering multi-source aspect ratio, multi-source crop, single-source regression, multi-source RVImageSource, and 3-source consistency.

**Files changed**:
- `src/core/session/SessionGraph.ts`
- `src/core/session/SessionGraph.issue427.test.ts` (new)

## Issue #417: RV/GTO parser never populates filterSettings despite contract

**Root cause**: `parseInitialSettings()` in `GTOSettingsParser.ts` had no `parseFilterSettings()` step, even though the `GTOViewSettings` type defined `filterSettings` and the live restore handler had a corresponding branch.

**Fix**: Added `parseFilterSettings()` that reads `RVFilterGaussian` (radius → blur) and `RVUnsharpMask` (amount → sharpen) protocol nodes with proper clamping, rounding, and active-flag handling. Wired into `parseInitialSettings()`.

**Tests added**: 12 regression tests covering no nodes, individual parsing, combined, clamping, rounding, inactive, zero, negative, and missing properties.

**Files changed**:
- `src/core/session/GTOSettingsParser.ts`
- `src/core/session/GTOSettingsParser.test.ts`

## Issue #418: RV/GTO parser never populates stereo eye transforms and align mode

**Root cause**: `parseInitialSettings()` never parsed `stereoEyeTransform` or `stereoAlignMode` from GTO data, even though the settings type and restore handler supported them.

**Fix**: Added `parseStereoEyeTransform()` and `parseStereoAlignMode()` that read from `RVDisplayStereo` protocol nodes. Extended `SessionGTOExporter` to serialize eye transforms and align mode for round-trip support.

**Tests added**: 18 regression tests covering eye transform parsing (left/right/both/linked/defaults/clamping/partial) and align mode (all valid modes, invalid, missing).

**Files changed**:
- `src/core/session/GTOSettingsParser.ts`
- `src/core/session/SessionGTOExporter.ts`
- `src/core/session/GTOSettingsParser.test.ts`

## Issue #421: RV/GTO settings restore ignores standalone RVColorCDL nodes

**Root cause**: `parseCDL()` only read CDL from `RVColor` and `RVLinearize` nodes. Standalone `RVColorCDL` and `RVColorACESLogCDL` nodes (used by the repo's own serializer/exporter/loader) were ignored.

**Fix**: Added `readCDLFromStandaloneNodes()` that reads from the `node` component of `RVColorCDL`/`RVColorACESLogCDL` protocols. Uses proper precedence chain: `RVColor >> RVLinearize >> RVColorCDL >> RVColorACESLogCDL`.

**Tests added**: 7 regression tests covering both standalone protocols, inactive nodes, no-node case, precedence, and fallback behavior.

**Files changed**:
- `src/core/session/GTOSettingsParser.ts`
- `src/core/session/GTOSettingsParser.test.ts`

## Issue #422: RV/GTO settings restore ignores standalone color-node protocols (exposure, saturation, etc.)

**Root cause**: Color adjustment parsing only read from `RVColor`/`RVDisplayColor`. Standalone nodes like `RVColorExposure`, `RVColorSaturation`, `RVColorVibrance`, `RVColorShadow`, `RVColorHighlight` were ignored despite being recognized by the loader and serializer.

**Fix**: Added `applyStandaloneColorNode()` helper that reads from standalone color-node protocols as fallbacks. Only fills gaps — `RVColor`/`RVDisplayColor` values always take precedence.

**Tests added**: 14 regression tests covering each standalone node, inactive skipping, precedence, combined parsing, and mixed scenarios.

**Files changed**:
- `src/core/session/GTOSettingsParser.ts`
- `src/core/session/GTOSettingsParser.test.ts`

## Issue #383: File-reload dialog has no real Cancel path (Escape/X treated as Skip)

**Root cause**: The file-reload dialog only had Browse, Load, and Skip buttons. Escape and X resolved `null` (same as Skip), so there was no way to abort the restore flow.

**Fix**: Added `FILE_RELOAD_CANCEL` sentinel. Added Cancel button. Changed Escape/X to resolve as cancel instead of skip. Updated `SessionSerializer.fromJSON()` to throw on cancel, aborting the restore. Skip button still works as before.

**Tests added**: 6 regression tests covering cancel sentinel, cancel on file/sequence reload, skip still works, cancel mid-restore aborts, and non-blob sequence cancel.

**Files changed**:
- `src/ui/components/shared/Modal.ts`
- `src/core/session/SessionSerializer.ts`
- `src/core/session/SessionSerializer.issue383.test.ts` (new)
- `docs/export/sessions.md`

## Issue #389: Open Project picker accepts .rvedl (EDL is not a project)

**Root cause**: The project input accepted `.orvproject,.rv,.gto,.rvedl`, but `.rvedl` only imports an EDL timeline — it doesn't restore project state. Including it in "Open project" was misleading.

**Fix**: Removed `.rvedl` from the project input's accept list. EDL import remains available via the `Open media file` path.

**Tests added**: 1 regression test (HDR-U027) verifying no file input includes `.rvedl`.

**Files changed**:
- `src/ui/components/layout/HeaderBar.ts`
- `src/ui/components/layout/HeaderBar.test.ts`

## Issue #436: Outbound collaboration updates silently dropped on send failure

**Root cause**: `NetworkSyncManager.dispatchRealtimeMessage()` tried WebSocket then serverless peer but ignored whether the fallback succeeded. Failed sends were never surfaced.

**Fix**: `dispatchRealtimeMessage()` now returns `boolean`, tracks `_droppedMessageCount`, and emits `syncMessageDropped` event when both transports fail.

**Tests added**: 6 regression tests (NSM-130 through NSM-135) covering failure tracking, event emission, accumulation, and success cases.

**Files changed**:
- `src/network/NetworkSyncManager.ts`
- `src/network/types.ts`
- `src/network/NetworkSyncManager.test.ts`

## Issue #443: Outbound DCC sync events silently dropped when bridge not writable

**Root cause**: `DCCBridge.send()` returned `false` when not writable, but `AppDCCWiring.ts` ignored the return value for all outbound sync paths.

**Fix**: `DCCBridge` now tracks `_droppedMessageCount` and emits `messageDropped` event. `AppDCCWiring` checks return values and logs warnings via `Logger.warn`.

**Tests added**: 4 DCCBridge tests (DCC-OUT-006 through DCC-OUT-008) and 4 AppDCCWiring tests (DCCFIX-070 through DCCFIX-073).

**Files changed**:
- `src/integrations/DCCBridge.ts`
- `src/AppDCCWiring.ts`
- `src/integrations/DCCBridge.test.ts`
- `src/AppWiringFixes.test.ts`

## Issue #394: Locally loaded image sequences don't round-trip through project save/load

**Root cause**: Sequences created from local files have `url: ''`. `serializeMedia()` only checked for blob URLs to set `requiresReload`, so empty-URL sequences were saved without the flag and couldn't trigger the reload dialog on load.

**Fix**: Extended the `requiresReload` condition to also check for empty URLs: `const needsReload = isBlob || source.url === '';`.

**Tests added**: 8 regression tests (ISS-394-001 through ISS-394-008) covering serialization flag, reload prompt, cancel, skip variants, load failure, round-trip, and blob URL regression.

**Files changed**:
- `src/core/session/SessionSerializer.ts`
- `src/core/session/SessionSerializer.issue394.test.ts` (new)

## Issue #431: Media-bearing share links only load the shared media on an empty session

**Root cause**: `applySessionURLState()` in `SessionURLService` only attempted to load `sourceUrl` when `session.sourceCount === 0`. When the recipient already had media loaded, the shared media URL was silently ignored and the sender's view/compare state was applied to whatever local media the recipient had — potentially the wrong content entirely.

**Fix**: Restructured media resolution into a three-tier strategy that runs regardless of session state:
1. Check if the shared URL is already loaded (navigate to it, avoiding duplication)
2. Empty session: use `session.loadSourceFromUrl()` as before
3. Non-empty session: use a new `deps.loadSourceFromUrl()` callback to add the shared media as a new source
4. All subsequent state (frame, compare, transform, OCIO) uses the resolved source index

The `URLSession` interface gained `allSources` for URL-based lookup. `SessionURLDeps` gained an optional `loadSourceFromUrl` callback for non-empty-session loading.

**Tests added**: 5 regression tests (SU-023 through SU-027) covering: empty session load, non-empty session add, already-loaded dedup, no-callback fallback, and load-failure fallback.

**Files changed**:
- `src/services/SessionURLService.ts`
- `src/services/SessionURLService.test.ts`
- `test/mocks.ts`

## Issue #321: Version-manager navigation is a no-op at runtime because active-version changes never switch the session source

**Root cause**: `SessionAnnotations` wired `VersionManager`'s `onActiveVersionChanged` callback to an explicit no-op with a "future" comment. No production code translated active-version changes into `session.setCurrentSource()`.

**Fix**:
- `SessionAnnotations` now emits `activeVersionChanged` event with `{ groupId, entry }` payload
- `SessionTypes` `SessionEvents` interface gained `activeVersionChanged` event
- `Session` forwards the annotation event and wires a listener that calls `setCurrentSource(entry.sourceIndex)` when a version is activated

**Tests added**: 6 regression tests — 3 in `SessionAnnotations.test.ts` (SA-034 through SA-036) verifying event emission; 3 in `Session.state.test.ts` (SES-VER-001 through SES-VER-003) verifying actual source switching.

**Files changed**:
- `src/core/session/SessionAnnotations.ts`
- `src/core/session/SessionTypes.ts`
- `src/core/session/Session.ts`
- `src/core/session/SessionAnnotations.test.ts`
- `src/core/session/Session.state.test.ts`

## Issue #262: Mu compat active media-representation selection never changes what `sourceMedia()` or `sourceMediaInfo()` report

**Root cause**: `sourceMedia()` and `sourceMediaInfo()` always returned the base source's `mediaPaths`, ignoring the `activeRep` field even after `setActiveSourceMediaRep()` was called.

**Fix**: Already resolved via `_getActiveMediaPaths()` helper that checks `activeRep` and returns the matching representation's media paths (falling back to base paths). Both `sourceMedia()` and `sourceMediaInfo()` were updated to use this helper.

**Tests added**: 7 regression tests covering: base paths with no rep, rep paths after switching, auto-activated first rep, fallback for empty rep paths, and sourceMediaInfo reflecting the active rep.

**Files changed**:
- `src/compat/MuSourceBridge.ts` (previously fixed)
- `src/compat/__tests__/MuSourceBridge.test.ts`

## Issue #257: Mu compat playback-health commands are marked supported but only expose hardcoded or never-updated local state

**Root cause**: `skipped()`, `mbps()`, `isBuffering()`, `isCurrentFrameIncomplete()`, and `isCurrentFrameError()` all returned hardcoded or never-updated local state instead of querying the real playback engine.

**Fix**:
- `skipped()` now delegates to `playback.getDroppedFrameCount()` (real `PlaybackEngine.droppedFrameCount`)
- `isBuffering()` now delegates to `playback.isBuffering()` (real `PlaybackEngine.isBuffering`)
- `mbps()`/`resetMbps()`/`isCurrentFrameIncomplete()`/`isCurrentFrameError()` honestly marked as unsupported since the web engine doesn't track those metrics
- Added `isBuffering()` and `getDroppedFrameCount()` to `PlaybackAPI`

**Tests added**: Updated existing tests + added support status verification tests.

**Files changed**:
- `src/api/PlaybackAPI.ts`
- `src/compat/MuCommands.ts`
- `src/compat/__tests__/MuCommands.test.ts`

## Issue #395: `.rv` / `.gto` imports behave differently depending on whether users choose `Open media file` or `Open project`

**Root cause**: "Open media file" called `session.loadFromGTO()` directly, bypassing `AppPersistenceManager.openProject()` which creates a safety checkpoint and performs control resync.

**Fix**: "Open media file" now emits `openProject` event with `{ file, availableFiles }` for `.rv`/`.gto` files, routing through the same `AppPersistenceManager.openProject()` path. The event type was updated to carry optional companion files. `openProject()` gained an optional `availableFiles` parameter.

**Tests added**: 4 regression tests — 3 in `HeaderBar.test.ts` (HDR-U027 through HDR-U029) verifying `.rv`/`.gto` files emit `openProject` instead of direct `loadFromGTO`; 1 in `AppPersistenceManager.test.ts` (APM-088b) verifying `availableFiles` forwarding.

**Files changed**:
- `src/ui/components/layout/HeaderBar.ts`
- `src/AppPersistenceManager.ts`
- `src/AppPlaybackWiring.ts`
- `src/ui/components/layout/HeaderBar.test.ts`
- `src/AppPersistenceManager.test.ts`

## Issue #403: Mixed `.rvedl` plus `.rv` or `.gto` selections always load only the EDL and silently ignore the session file

**Root cause**: Both the file picker and drop handler checked for `.rvedl` before `.rv`/`.gto` and returned early after the EDL branch, silently dropping the session file.

**Fix**: Added mixed-selection detection in both ingest paths. When both `.rvedl` and `.rv`/`.gto` files are present, a warning alert is shown informing the user that the EDL was loaded and the session file was skipped.

**Tests added**: 2 regression tests — HDR-U030 in `HeaderBar.test.ts` verifying mixed selection loads EDL only; DROP-MIX-001 in `ViewerInputHandler.test.ts` verifying same for drag-and-drop.

**Files changed**:
- `src/ui/components/layout/HeaderBar.ts`
- `src/ui/components/ViewerInputHandler.ts`
- `src/ui/components/layout/HeaderBar.test.ts`
- `src/ui/components/ViewerInputHandler.test.ts`

## Issue #448: Cursor sharing is active in the collaboration stack, but the shipped sync-settings UI gives users no cursor toggle

**Root cause**: The sync-settings UI in `NetworkControl` only rendered checkboxes for `playback`, `view`, `color`, and `annotations`, omitting the `cursor` category despite it being defined in the sync model and enabled by default.

**Fix**: Added `{ key: 'cursor', label: 'Cursor' }` to the sync settings checkbox array in `NetworkControl`, following the exact same pattern as existing settings.

**Tests added**: 2 regression tests (NCC-030b, NCC-030c) verifying the cursor checkbox renders checked by default and toggles correctly.

**Files changed**:
- `src/ui/components/NetworkControl.ts`
- `src/ui/components/NetworkControl.test.ts`

## Issue #441: URL-based media loading cannot detect extensionless or routed video URLs and falls back to the image path

**Root cause**: Both `loadSourceFromUrl` and DCC `loadMedia` determined media type solely from file extension. URLs without recognizable extensions (e.g., CDN routes, signed URLs) were always treated as images.

**Fix**: Added `detectMediaTypeFromUrl()` in `SupportedMediaFormats.ts` that: (1) fast-returns for recognized extensions, (2) performs a HEAD request with 3s timeout to sniff Content-Type for extensionless URLs, (3) falls back to `'image'` on failure. Applied in DCC `loadMedia` and ShotGrid version loading.

**Tests added**: 25 tests in `SupportedMediaFormats.test.ts` covering extension extraction, MIME detection, HEAD request sniffing, network error fallback, and unrecognized content-type handling.

**Files changed**:
- `src/utils/media/SupportedMediaFormats.ts`
- `src/utils/media/SupportedMediaFormats.test.ts` (new)
- `src/AppDCCWiring.ts`
- `src/integrations/ShotGridIntegrationBridge.ts`

## Issue #393: The `Open media file` control is also a session and EDL importer, not just a media picker

**Root cause**: The header button was labeled "Open media file" but actually handles media, `.rv`/`.gto` sessions, and `.rvedl` EDLs — making the label misleading.

**Fix**: Renamed the button tooltip/aria-label from "Open media file" to "Open file". Updated e2e test selectors and documentation references.

**Files changed**:
- `src/ui/components/layout/HeaderBar.ts`
- `e2e/app-initialization.spec.ts`
- `e2e/header-bar-mobile-scroll.spec.ts`
- `features/drag-drop-loading.md`

## Issue #387: The RV/GTO companion-file resolution path is effectively unreachable from the shipped Open Project picker

**Root cause**: The project file input only accepted `.orvproject` files, making it impossible to multi-select `.rv`/`.gto` files alongside companion media/CDL sidecar files.

**Fix**: Expanded the project input's `accept` attribute to `SUPPORTED_PROJECT_ACCEPT` (includes project formats + all supported media extensions + `.cdl`). Enabled multi-select. Updated `handleProjectOpen` to separate the project file from companion files and pass them through the `openProject` event.

**Tests added**: Updated HDR-U024 to verify expanded accept attribute and multi-select. Updated HDR-U131 for new accept string.

**Files changed**:
- `src/utils/media/SupportedMediaFormats.ts`
- `src/ui/components/layout/HeaderBar.ts`
- `src/ui/components/layout/HeaderBar.test.ts`

## Issue #482: Safe area percentages mismatch

**Root cause**: Docs stated Action Safe 93% and Title Safe 90%, but the code used 90%/80%.

**Fix**: Updated `SafeAreasOverlay.ts` and `SafeAreasControl.ts` to use industry-standard SMPTE RP 2046-2:2018 percentages (Action Safe 93%, Title Safe 90%). Added 9 new regression tests.

**Files changed**: `src/ui/components/SafeAreasOverlay.ts`, `src/ui/components/SafeAreasControl.ts`

## Issue #490: Histogram docs claim GPU pixel analysis

**Root cause**: Docs said "Pixel analysis runs on the GPU" but analysis is CPU-based; only bar rendering uses GPU.

**Fix**: Updated `docs/scopes/histogram.md` to accurately describe CPU analysis with optional GPU rendering.

**Files changed**: `docs/scopes/histogram.md`

## Issue #456: Docs say Presentation Mode depends on Fullscreen API

**Root cause**: Browser-requirements page incorrectly listed Presentation Mode under Fullscreen API dependencies.

**Fix**: Removed incorrect dependency claim, clarified that fullscreen and presentation mode are separate features.

**Files changed**: `docs/getting-started/browser-requirements.md`

## Issue #453: FAQ claims files never leave machine

**Root cause**: FAQ said files "never leave the machine" but collaboration media sync can transmit them to other participants.

**Fix**: Updated FAQ to accurately disclose collaboration media sync behavior.

**Files changed**: `docs/reference/faq.md`

## Issue #452: FAQ claims all peer-to-peer collaboration

**Root cause**: FAQ said "No media passes through any server" but WebSocket fallback exists for state and media transfer.

**Fix**: Updated FAQ to describe the dual WebRTC/WebSocket transport model.

**Files changed**: `docs/reference/faq.md`

## Issue #461: Browser requirements overstate WebRTC as required

**Root cause**: Docs said WebRTC is "Required only for network sync features" but normal sync uses WebSocket.

**Fix**: Updated docs to describe WebRTC as an optional optimization, not a baseline requirement.

**Files changed**: `docs/getting-started/browser-requirements.md`

## Issue #459: Image-sequences guide incomplete FPS API

**Root cause**: Docs showed only `getFPS()` but not the real `getPlaybackFPS()`/`setPlaybackFPS()` setters.

**Fix**: Added correct API method names and examples to the image-sequences documentation.

**Files changed**: `docs/playback/image-sequences.md`

## Issue #388: Open Project picker allows multiple files

**Root cause**: Project input had `multiple=true` but only the first file was used; extra files were silently ignored.

**Fix**: Removed `multiple` attribute from the project file input. Added 1 new regression test.

**Files changed**: `src/ui/components/layout/HeaderBar.ts`, `src/ui/components/layout/HeaderBar.test.ts`

## Issue #401: Multi-select session import silently demotes extra .rv/.gto

**Root cause**: Extra `.rv`/`.gto` files in multi-select were silently added to the companion/sidecar map instead of being rejected or prompting the user.

**Fix**: Filter out extra session files from the companion map in both the file picker and drag-drop paths. Added 4 new regression tests.

**Files changed**: `src/ui/components/layout/HeaderBar.ts`, `src/ui/components/ViewerInputHandler.ts`

## Issue #335: Presentation mode lacks documented HUD

**Root cause**: Docs described a transient play/pause + frame counter HUD in presentation mode that does not exist in the shipped app.

**Fix**: Removed false HUD claim from `docs/advanced/review-workflow.md`, kept accurate description of actual presentation mode features.

**Files changed**: `docs/advanced/review-workflow.md`

## Issue #501: The file-format guide advertises `.ico` support, but the shipped supported-format lists and picker accept string do not include it

**Root cause**: `SUPPORTED_IMAGE_EXTENSIONS` in `SupportedMediaFormats.ts` did not include `ico`, so the extension-based classifier, file picker accept string, and all downstream consumers rejected `.ico` files.

**Fix**: Added `'ico'` to `SUPPORTED_IMAGE_EXTENSIONS`, which automatically propagates to `IMAGE_EXTENSION_SET`, `ALL_KNOWN_EXTENSIONS`, and `SUPPORTED_MEDIA_ACCEPT`.

**Tests added**: 5 regression tests verifying `.ico` detection from extension, MIME type, presence in extension list, presence in accept string, and `detectMediaTypeFromFile` classification.

**Files changed**: `src/utils/media/SupportedMediaFormats.ts`, `src/utils/media/SupportedMediaFormats.test.ts`

## Issue #502: The JPEG gainmap guide documents the wrong HDR reconstruction formula for the shipped decoder

**Root cause**: The docs described `hdr = sdr_linear * (1 + gainMap * headroom)` (multiplicative), but the shipped decoder implements the ISO 21496-1 exponential model `HDR_linear = sRGB_to_linear(base) * exp2(gainmap * headroom)`.

**Fix**: Corrected the formula in `docs/guides/file-formats.md` to match the actual implementation.

**Files changed**: `docs/guides/file-formats.md`

## Issue #514: The image-sequence workflow only recognizes a narrow legacy extension subset, even though the docs say sequences can use any supported image format

**Root cause**: `IMAGE_EXTENSIONS` in `SequenceLoader.ts` was a hardcoded set of only 12 legacy extensions, while `SupportedMediaFormats.ts` defines 33 supported image extensions. Formats like AVIF, HEIC, JXL, JP2, HDR were excluded from sequence detection.

**Fix**: Replaced the hardcoded `IMAGE_EXTENSIONS` set with `new Set<string>(SUPPORTED_IMAGE_EXTENSIONS)`, deriving from the single source of truth in `SupportedMediaFormats.ts`.

**Tests added**: 4 regression tests covering JXL/JP2/AVIF/HEIC acceptance, HDR/ICO/SVG/PIC/SXR/RAW acceptance, sequence discovery with new extensions, and non-image rejection.

**Files changed**: `src/utils/media/SequenceLoader.ts`, `src/utils/media/SequenceLoader.test.ts`

## Issue #516: Sequence loads collapse the numeric frame range down to `frames.length`, so missing-frame positions are not preserved as real timeline frames

**Root cause**: Both `SessionMedia.loadSequence()` and `MediaManager.loadSequence()` set source duration/out-point to `sequenceInfo.frames.length` (count of actual files) instead of the numeric frame range (`endFrame - startFrame + 1`). Frame lookups used direct array indexing which only worked for dense sequences.

**Fix**: Added `buildFrameNumberMap()` for O(1) frame lookups by frame number, and `getSequenceFrameRange()` to compute the correct numeric range. Updated `SessionMedia`, `MediaManager`, `Viewer`, and `ViewerExport` to use the frame number map and correct range for duration. A gapped sequence like 1001, 1002, 1004 now correctly becomes a 4-frame timeline with frame 1003 as a missing-frame slot.

**Tests added**: 7 regression tests for `buildFrameNumberMap` and `getSequenceFrameRange`, plus integration test verifying gapped sequence duration and frame lookup.

**Files changed**: `src/utils/media/SequenceLoader.ts`, `src/core/session/SessionTypes.ts`, `src/core/session/SessionMedia.ts`, `src/core/session/MediaManager.ts`, `src/ui/components/Viewer.ts`, `src/ui/components/ViewerExport.ts`, `src/utils/media/SequenceLoader.test.ts`, `src/core/session/Session.media.test.ts`, `src/core/session/SessionMedia.test.ts`, `src/core/session/MediaManager.test.ts`, `src/ui/components/Viewer.render.test.ts`, `src/ui/components/ViewerExport.test.ts`

## Issue #506: The top-level file-format reference presents HEIC/HEIF as a pure WASM decode path, but the shipped runtime uses native Safari decode first and WASM only as fallback

**Root cause**: The format reference table labeled HEIC/HEIF decoder as just "libheif WASM", omitting that Safari uses native decode with WASM as fallback only on other browsers.

**Fix**: Updated the decoder column from "libheif WASM" to "Native (Safari) / libheif WASM (other browsers)".

**Files changed**: `docs/reference/file-formats.md`

## Issue #511: The EXR docs still describe a WASM / compiled OpenEXR decoder, but the shipped `EXRDecoder.ts` is a pure TypeScript implementation

**Root cause**: Docs described EXR as using a "WebAssembly-compiled OpenEXR library" and labeled it "WASM decoder", but the actual implementation is a pure TypeScript EXR parser with TypeScript codec modules (EXRPIZCodec.ts, EXRDWACodec.ts).

**Fix**: Updated `docs/guides/file-formats.md` to say "Pure TypeScript EXR parser" and `docs/reference/file-formats.md` to say "TypeScript decoder".

**Files changed**: `docs/guides/file-formats.md`, `docs/reference/file-formats.md`

## Issue #340: The session-management guide describes the History panel as snapshot/autosave recovery, but the shipped panel is only undo/redo action history

**Root cause**: Docs described the History Panel as providing "a unified view of both manual snapshots and auto-save entries" with filtering and restore, but the shipped `HistoryPanel` is an undo/redo action history viewer built on `HistoryManager`.

**Fix**: Updated `docs/advanced/session-management.md` to accurately describe the History Panel as an undo/redo action history panel and directs users to the Snapshot Panel for snapshot/auto-save recovery.

**Files changed**: `docs/advanced/session-management.md`

## Issue #352: The overlays guide relies on a non-existent `Overlays` submenu and a non-existent `Clear All Overlays` action

**Root cause**: Docs referenced an "Overlays menu" and "Clear All Overlays" action that don't exist. The actual overlay controls are individual toggle buttons in the View tab toolbar and watermark in the Effects tab.

**Fix**: Replaced all references to the non-existent "Overlays menu" with accurate descriptions of the individual toggle buttons in the View tab toolbar, and removed the "Clear All Overlays" claim.

**Files changed**: `docs/advanced/overlays.md`

## Issue #355: The overlays guide documents a tiled text watermark system, but the shipped watermark is only a single positioned image overlay

**Root cause**: Docs described the watermark as tiling "a text string or image across the entire frame" with text, rotation, and color controls. The shipped `WatermarkOverlay` is a single positioned image overlay with image upload, position, scale, opacity, and margin controls.

**Fix**: Updated the watermark section to accurately describe the single positioned image overlay with its actual controls.

**Files changed**: `docs/advanced/overlays.md`

## Issue #354: The overlays guide documents a viewer note overlay, but production `NoteOverlay` is only a timeline note-bar helper

**Root cause**: Docs described a bottom-of-viewer note panel with frame text, authors, stacked notes, and navigation arrows. The shipped `NoteOverlay` draws colored bars on the timeline canvas to indicate frame ranges with notes.

**Fix**: Updated the note overlay section to accurately describe timeline-canvas colored bars filtered by source and note status, not a viewer-level text panel.

**Files changed**: `docs/advanced/overlays.md`

## Issue #527: Sequence-style media representations can never use SequenceRepresentationLoader because the live switch path never passes the isSequence flag

**Root cause**: `MediaRepresentationManager.switchRepresentation()` called `createRepresentationLoader(representation.kind, hdrResizeTier)` without the third `isSequence` parameter, so it always defaulted to `false`. This meant any `frames`-kind representation on a sequence source would incorrectly receive `FileRepresentationLoader` (which expects a single file) instead of `SequenceRepresentationLoader` (which handles multi-file sequences).

**Fix**: Added `isSequenceSource(sourceIndex: number): boolean` to the `RepresentationSourceAccessor` interface. The `SessionMedia` accessor wiring implements it by checking `source?.type === 'sequence'`. The `switchRepresentation` method now queries this before calling the factory, passing the result as the third argument.

**Tests added**: 3 regression tests in `MediaRepresentationManager.test.ts`:
- Verifies `isSequence=true` is passed for sequence sources
- Verifies `isSequence=false` is passed for non-sequence sources
- Full integration path with sequence source switching from `movie` to `frames` representation

**Files changed**:
- `src/core/session/MediaRepresentationManager.ts`
- `src/core/session/SessionMedia.ts`
- `src/core/session/MediaRepresentationManager.test.ts`

## Issue #376: Auto-checkpoints are documented as broad safety nets before major operations, but production only creates them for restore and project-load flows

**Root cause**: `AppPersistenceManager.createAutoCheckpoint()` was only called before snapshot restore and project/session load. No other destructive operations (media loading, clearing annotations, clearing sources) triggered checkpoints, despite documentation stating they would.

**Fix**: Added three new checkpoint methods to `AppPersistenceManager`:
- `checkpointBeforeMediaLoad()` — creates checkpoint when session already has sources (guards on `session.allSources.length > 0`)
- `checkpointBeforeClearAnnotations()` — creates checkpoint when annotations exist (guards on `paintEngine.getAnnotatedFrames().size > 0`)
- `checkpointBeforeClearSources()` — creates checkpoint when sources exist

Wired these into: viewer drag-and-drop media loading (`ViewerInputHandler`), annotation import in replace mode (`AppPlaybackWiring`), and `MediaAPI.clearSources()`.

**Tests added**: 10 regression tests in `AppPersistenceManager.issue376.test.ts` covering all three methods, including guard logic and error resilience.

**Files changed**:
- `src/AppPersistenceManager.ts`
- `src/ui/components/ViewerInputHandler.ts`
- `src/ui/components/Viewer.ts`
- `src/AppPlaybackWiring.ts`
- `src/api/MediaAPI.ts`
- `src/api/OpenRVAPI.ts`
- `src/App.ts`
- `src/AppPlaybackWiring.test.ts`
- `src/AppPersistenceManager.issue376.test.ts` (new)

## Issue #346: The accessibility overview overclaims live announcements for frame navigation and tool selection

**Root cause**: The `AriaAnnouncer` wiring in `LayoutOrchestrator` only announced tab changes, file loads, playback start/pause, and speed changes. Frame navigation and tool selection announcements were missing despite being documented as supported.

**Fix**: Added ARIA announcements in `KeyboardActionMap.ts` at the keyboard action handler level (not session events), ensuring they only fire for user-initiated discrete navigation, not during continuous playback:
- **Frame navigation**: stepForward/backward, goToStart/End, mark/boundary/shot navigation, annotation next/prev, notes next/prev — all announce the current frame number
- **Tool selection**: All 8 paint tools (pan, pen, eraser, text, rectangle, ellipse, line, arrow) plus 3 context-sensitive tool activations — announce tool name

**Tests added**: 26 regression tests in `KeyboardActionMap.test.ts` covering frame announcements for all navigation actions, tool selection announcements for all paint tools, and null-announcer safety.

**Files changed**:
- `src/services/KeyboardActionMap.ts`
- `src/services/KeyboardActionMap.test.ts`

## Issue #449: Remote cursor sync is transported and tracked, but the shipped app never renders or consumes it

**Root cause**: `NetworkSyncManager` handled incoming `sync.cursor` messages, sanitized and stored them in `_remoteCursors`, and emitted `syncCursor` events, but no production code subscribed to render them. The FAQ claimed collaboration syncs cursor position.

**Fix**: Created `RemoteCursorsOverlay` — a DOM-based overlay component that renders colored cursor indicators for each remote participant on the viewer canvas. Features:
- SVG cursor arrows colored with participant's assigned color, plus name labels
- Normalized 0-1 coordinate mapping to viewer display pixels
- Fade at 5s of inactivity, full removal at 7s
- Color sanitization (hex-only regex) and XSS-safe name rendering (textContent)
- Activated/deactivated based on collaboration connection state

Wired into `AppNetworkBridge` (subscribes to syncCursor, usersChanged, userLeft, connection events) and `App.ts` (creates, mounts, resizes, disposes overlay).

**Tests added**: 28 regression tests in `RemoteCursorsOverlay.test.ts` covering activation, cursor rendering, coordinate mapping, fade/hide timing, disconnect behavior, user info updates, disposal, and color sanitization.

**Files changed**:
- `src/ui/components/RemoteCursorsOverlay.ts` (new)
- `src/ui/components/RemoteCursorsOverlay.test.ts` (new)
- `src/AppNetworkBridge.ts`
- `src/App.ts`

## Issue #334: Comparison annotations are tied to the A/B slot, not to the underlying source they were drawn on

**Root cause**: The paint annotation model had no source identity field — only `version?: 'A' | 'B' | 'all'`. Annotations were created and filtered based on the A/B slot, so when users reassigned sources to different slots, annotations followed the slot rather than the original source.

**Fix**: Added `sourceIndex?: number` field to all annotation types (`PenStroke`, `TextAnnotation`, `ShapeAnnotation`). When creating annotations during A/B compare mode, the actual source index (from `ABCompareManager`) is recorded. Display filtering now prefers matching by `sourceIndex` when available, falling back to `version` tag for legacy annotations without `sourceIndex`. Backward compatible — old annotations without `sourceIndex` continue to work via version-based filtering.

**Tests added**: 12 regression tests (COMP-008a through COMP-008l) covering source index stamping on all annotation types, source-following after A/B swap, backward compatibility, `all`-version annotations, ghost mode filtering, and serialization roundtrip.

**Files changed**:
- `src/paint/types.ts`
- `src/paint/PaintEngine.ts`
- `src/services/LayoutOrchestrator.ts`
- `src/ui/components/Viewer.ts`
- `src/paint/ComparisonAnnotations.test.ts`

## Issue #429: Share links claim to share comparison state, but clean recipients can only reconstruct one media source

**Root cause**: `SessionURLState` carried only a single `sourceUrl` field. Capture only saved `session.currentSource?.url`. On the receiving end, at most one URL was loaded before restoring compare state, making A/B comparison reconstruction impossible since it requires at least two sources.

**Fix**: Added `sourceUrls?: string[]` to `SessionURLState` (compact key `sus`). Capture now collects all source URLs when multiple sources are loaded. Apply loads all sources sequentially before restoring compare state, with `findSourceIndexByUrl` to skip already-loaded sources. Backward compatible — old single-`sourceUrl` links still work via fallback path.

**Tests added**: 13 regression tests across `SessionURLManager.test.ts` (5 encoding tests) and `SessionURLService.test.ts` (8 capture/apply tests) covering multi-source round-trip, empty arrays, backward compatibility, already-loaded deduplication, and full capture-encode-decode-apply A/B reconstruction.

**Files changed**:
- `src/core/session/SessionURLManager.ts`
- `src/services/SessionURLService.ts`
- `src/core/session/SessionURLManager.test.ts`
- `src/services/SessionURLService.test.ts`

## Issue #521: `.orvproject` still serializes `sequencePattern` and `frameRange` for sequences, but the restore path never consumes them

**Root cause**: `SessionSerializer.fromJSON()` wrote sequence metadata to project files but the restore path for `ref.type === 'sequence'` only emitted a warning message and silently dropped the source entry. The serialized `sequencePattern` and `frameRange` were never consumed.

**Fix**: Updated both sequence restore paths (requiresReload and non-requiresReload) to create placeholder sources via `createSequencePlaceholder()` that preserve name, dimensions, frame range, pattern, and fps. Placeholders have empty frames (user must re-select files for pixel data). Warning messages now include pattern and frame range via `formatSequenceDetail()` so users know what files to locate.

**Tests added**: 5 regression tests (SER-SEQ-001 through SER-SEQ-005) covering metadata roundtrip, placeholder frame range/pattern preservation, backward compatibility, failed reload fallback, and non-requiresReload placeholder creation.

**Files changed**:
- `src/core/session/SessionSerializer.ts`
- `src/core/session/Session.ts`
- `src/core/session/SessionSerializer.test.ts`

## Issue #440: URL-based media loading bypasses the app's decoder stack and breaks remote EXR or other decoder-backed images

**Root cause**: `Session.loadSourceFromUrl()` classified URLs as "video extension" vs "everything else" and routed all non-video URLs through `loadImage()` which uses a plain `HTMLImageElement`. This bypassed the `FileSourceNode` decoder pipeline, breaking remote EXR, DPX, TIFF, HDR, JXL, HEIC, JP2, and RAW-preview formats.

**Fix**: Added a third routing branch in `loadSourceFromUrl()` for decoder-backed format extensions. When the URL matches a decoder-backed format (EXR, DPX, Cineon, HDR, TIFF, JXL, HEIC, JP2, RAW, etc.), the URL is fetched as a `File` object via `fetchUrlAsFile()` and routed through `loadImageFile()` (the FileSourceNode pipeline). Browser-native formats (PNG, JPEG, GIF, WebP, plain AVIF) still use the fast `HTMLImageElement` path. Video URLs still use `loadVideo()`.

**Tests added**: 42 tests across `Session.loadSourceFromUrl.test.ts` (38 tests: decoder-backed routing, browser-native fast path, video routing, error handling) and `fetchUrlAsFile.test.ts` (4 tests: File creation, MIME, HTTP/network errors).

**Files changed**:
- `src/core/session/Session.ts`
- `src/utils/media/SupportedMediaFormats.ts`
- `src/utils/media/fetchUrlAsFile.ts` (new)
- `src/utils/media/fetchUrlAsFile.test.ts` (new)
- `src/core/session/Session.loadSourceFromUrl.test.ts`

## Issue #515: The sequence-loading path bypasses the custom decoder stack and decodes frames with createImageBitmap(), so documented EXR/DPX/Cineon/HDR sequence workflows are not actually backed by the pro-format loaders

**Root cause**: `SequenceLoader.loadFrameImage()` always used `createImageBitmap(frame.file)` for all formats, bypassing the decoder registry (`decodeEXR`, `decodeDPX`, etc.). Professional format sequences were either decoded as browser-native (incorrect output) or failed silently.

**Fix**: Updated `loadFrameImage()` to check file extensions via `isDecoderBackedExtension()`. For decoder-backed formats (EXR, DPX, Cineon, HDR, TIFF, JXL, HEIC, JP2, RAW), the file is read as ArrayBuffer and routed through `decoderRegistry.detectAndDecode()`. The full-precision Float32Array result is stored in a new `decodedData` field on `SequenceFrame`, preserving HDR data for the render pipeline. `SequenceSourceNode.process()` creates float32 `IPImage` objects from decoded data, enabling the full HDR shader chain (EOTF, tone mapping, exposure). Browser-native formats (PNG, JPEG, GIF, WebP) continue using `createImageBitmap()`.

**Tests added**: 16 new tests covering decoder routing (EXR, DPX, Cineon, HDR, browser-native bypass), `decodedData` preservation, `float32ToImageBitmap` conversion, abort signal handling at all checkpoints, `isFrameLoaded()`, and cleanup.

**Files changed**:
- `src/utils/media/SequenceLoader.ts`
- `src/nodes/sources/SequenceSourceNode.ts`
- `src/utils/media/SequenceLoader.test.ts`

## Issue #345: Multi-view EXR and alternate stereo-input workflows are documented as integrated, but production hardcodes side-by-side stereo

**Root cause**: `Viewer.getStereoPair()` hardcoded `'side-by-side'` as the stereo input format. `StereoManager` called renderer helpers without any input format argument. The `MultiViewEXR` parser existed but had no production consumer. Multi-view EXR files with left/right views were decoded as single-view only.

**Fix**: 
1. **Detection**: `FileSourceNode.loadEXRFromBuffer()` now detects multi-view EXR files with left/right views and sets `stereoInputFormat` to `'separate'`
2. **Right-eye decoding**: When multi-view is detected, both left and right views are decoded. Right-eye data is stored as `cachedIPImage.rightEyeImage` (new `rightEyeImage` field on `IPImage`)
3. **Format propagation**: `Viewer.renderImage()` syncs stereo input format from source metadata into `StereoManager`. `getStereoPair()` reads from `StereoManager.getStereoInputFormat()` instead of hardcoding
4. **Rendering**: `StereoRenderer.extractStereoEyes()` accepts optional `rightEyeImageData` parameter. For `'separate'` format, uses actual right-eye data to produce genuine stereo disparity
5. **Backward compatible**: Default remains `'side-by-side'` for non-multi-view sources

**Tests added**: 28 regression tests across `StereoManager.inputFormat.test.ts` (11 tests) and `StereoInputFormat.test.ts` (17 tests) covering format detection, propagation, backward compat, separate-eye rendering with distinct left/right data, eye swap, and fallback behavior.

**Files changed**:
- `src/core/session/SessionTypes.ts`
- `src/core/image/Image.ts`
- `src/nodes/sources/FileSourceNode.ts`
- `src/ui/components/StereoManager.ts`
- `src/ui/components/Viewer.ts`
- `src/stereo/StereoRenderer.ts`
- `src/ui/components/StereoManager.inputFormat.test.ts` (new)
- `src/stereo/StereoInputFormat.test.ts` (new)

## Issue #529: The representation system still advertises a `streaming` kind, but the live loader factory throws for it

**Root cause**: `RepresentationKind` type union included `'streaming'` as a valid variant, and `getDefaultPriority()` assigned it priority 3. However, `RepresentationLoaderFactory` threw "Streaming representations are not yet supported" for this kind, making it accepted by the type system but rejected at runtime.

**Fix**: Removed `'streaming'` from the `RepresentationKind` type union entirely since it was never implemented. Cleaned up `getDefaultPriority()` to no longer include the dead case. Removed the throw branch from `RepresentationLoaderFactory` and added an exhaustive `default: never` guard so any future unhandled kind causes a compile-time error.

**Tests added**: 4 regression tests:
- `representation.test.ts`: 3 tests verifying only implemented kinds exist, `'streaming'` is rejected by TypeScript, and all valid kinds have distinct priorities
- `RepresentationLoaderFactory.test.ts`: 1 test verifying all valid kinds produce a loader without throwing

**Files changed**:
- `src/core/types/representation.ts`
- `src/core/session/loaders/RepresentationLoaderFactory.ts`
- `src/core/types/representation.test.ts`
- `src/core/session/loaders/RepresentationLoaderFactory.test.ts`

## Issue #532: Representation-level `opfsCacheKey` is serialized and tested, but no live representation loader or restore path ever uses it

**Root cause**: `RepresentationLoaderConfig` included an `opfsCacheKey` field documented as providing "resilience against File reference invalidation." However, no representation loader (`FileRepresentationLoader`, `VideoRepresentationLoader`) or restore path (`SessionSerializer.fromJSON`) ever read it. The top-level `MediaSource.opfsCacheKey` is a separate, working mechanism and was not affected.

**Fix**: Removed `opfsCacheKey` from `RepresentationLoaderConfig` and `SerializedRepresentation` types since no loader or restore path consumed it.

**Tests added**: 3 regression tests verifying `createRepresentation()`, `serializeRepresentation()`, and round-trip serialize/deserialize do not carry `opfsCacheKey` in `loaderConfig`.

**Files changed**:
- `src/core/types/representation.ts`
- `src/core/types/representation.test.ts`


## Issue #258: Mu compat media-representation node APIs return fabricated node names that are never created in a real graph

**Root cause**: `addSourceMediaRep()` synthesized fake node names like `${sourceName}_${repName}_source` and stored them in representation records regardless of whether a graph was attached. Query APIs then returned these unresolvable names, misleading callers.

**Fix**: Made node name generation conditional on graph availability. When no graph is attached, node names are empty strings. When a graph IS present, real `MediaRepNode` objects are created and their names are stored.

**Tests added**: 7 regression tests verifying empty node names without a graph, preserved metadata, and real resolvable node names with a graph.

**Files changed**:
- `src/compat/MuSourceBridge.ts`
- `src/compat/__tests__/MuSourceBridge.test.ts`

## Issue #326: The published DCC inbound command set overstates what the bridge actually understands

**Root cause**: The DCC integration guide documented inbound commands `load`, `seek`, `setFrameRange`, `setMetadata`, `setColorSpace` that don't exist in the actual protocol. The real bridge only supports `loadMedia`, `syncFrame`, `syncColor`, and `ping`. Outbound docs also listed `annotationCreated` (wrong name) and `statusChanged` (doesn't exist).

**Fix**: Updated `docs/advanced/dcc-integration.md` to accurately reflect the actual protocol types, schemas, and field names from `DCCBridge.ts`.

**Tests added**: 2 regression tests in `DCCBridge.test.ts` verifying all documented inbound types are accepted and the old/wrong types are rejected with `UNKNOWN_TYPE`.

**Files changed**:
- `docs/advanced/dcc-integration.md`
- `src/integrations/DCCBridge.test.ts`

## Issue #327: DCC status roundtrip is documented, but the shipped bridge has no `statusChanged` message path

**Root cause**: The DCC integration guide documented an outbound `statusChanged` message type that doesn't exist in the protocol. The actual outbound types are `frameChanged`, `colorChanged`, `annotationAdded`, `pong`, and `error`.

**Fix**: The docs were already corrected as part of Issue #326. Added 2 regression tests explicitly verifying `statusChanged` is not part of the inbound or outbound protocol.

**Tests added**: 2 regression tests in `DCCBridge.test.ts` verifying `statusChanged` is excluded from both inbound and outbound message type sets.

**Files changed**:
- `src/integrations/DCCBridge.test.ts`

## Issue #324: The ShotGrid panel does not support the advertised "paste a version URL" workflow

**Root cause**: The ShotGrid panel only accepted plain numeric IDs and supported two query modes (playlist, shot). ShotGrid URLs were rejected as invalid input, and there was no `version` query mode.

**Fix**: Added `parseShotGridInput()` that extracts entity type and ID from ShotGrid URLs (`/detail/Version/12345` and `#Version_12345` patterns). Added `version` query mode. Auto-detects entity type from pasted URLs. Plain numeric IDs remain backward compatible. Added `getVersionById()` to `ShotGridBridge` and wired the `loadVersionById` event through `ShotGridIntegrationBridge`.

**Tests added**: 19 tests — 8 panel integration tests (mode cycling, URL paste, auto-detection, backward compat) + 11 `parseShotGridInput` unit tests.

**Files changed**:
- `src/ui/components/ShotGridPanel.ts`
- `src/integrations/ShotGridBridge.ts`
- `src/integrations/ShotGridIntegrationBridge.ts`
- `src/ui/components/ShotGridPanel.test.ts`

## Issue #547: The public scripting event surface exposes representation failures, but not successful representation changes or fallbacks

**Root cause**: The public EventsAPI only bridged `representationError` from the internal session, leaving `representationChanged` and `fallbackActivated` invisible to external consumers.

**Fix**: Already integrated in prior work. `EventsAPI` now bridges both `representationChanged` and `fallbackActivated` events from the internal session to the public API with proper payload transformation (lines 391-422 of EventsAPI.ts). Event types are defined in `OpenRVEventName` and `OpenRVEventData`.

**Files**: `src/api/EventsAPI.ts` (already complete)

## Issue #322: ShotGrid version loading never feeds the app's own version-management system

**Root cause**: When ShotGrid versions were loaded, the integration bridge only stored panel-local `versionId → sourceIndex` mappings and applied status. It never called `session.versionManager` to create version groups, so version navigation, grouping, and report features were disconnected from ShotGrid.

**Fix**: Integrated ShotGrid version loading with VersionManager. After successfully loading a version, `registerVersionInManager()` now creates or finds a version group using the shot entity name as group key, adds the version with its ShotGrid code as label, and stores ShotGrid metadata. Multiple versions of the same shot are automatically grouped together. Includes a defensive null check on `versionManager`.

**Tests added**: 4 regression tests (SG-INT-023 through SG-INT-026) verifying single version creates group, multiple versions of same shot are grouped, labels match ShotGrid data, different shots create separate groups.

**Files changed**:
- `src/integrations/ShotGridIntegrationBridge.ts`
- `src/integrations/ShotGridIntegrationBridge.test.ts`

## Issue #519: ShotGrid frame-sequence paths are still routed through `session.loadImage(...)`, so `shot.####.exr` is treated like a single image URL instead of a sequence

**Root cause**: When ShotGrid provided `sg_path_to_frames` with a sequence pattern like `/renders/shot.####.exr`, the integration bridge detected it and logged it, but still routed it through `session.loadImage()` which created a single-frame source with `duration: 1`.

**Fix**: Integrated the existing sequence loading infrastructure with the ShotGrid loading path:
- Added `isSequencePattern()` to detect `####`/`%04d`/`@@@@` patterns in URLs
- Added `expandPatternToURLs()` to generate concrete frame URLs from patterns
- Added `loadImageSequenceFromPattern()` to `SessionMedia`/`Session` to load a URL-pattern-based sequence with proper frame count and timeline duration
- Updated `ShotGridIntegrationBridge` to route sequence patterns through the new method, using `sg_first_frame`/`sg_last_frame` or `frame_range` for bounds
- Added URL-based frame loading support in `getSequenceFrameImage()`

**Tests added**: 17 new tests — 6 bridge regression tests (SG-INT-027 through SG-INT-032) covering all pattern types, frame range fallback, non-sequence fallback, and VersionManager registration; 11 SequenceLoader unit tests for `isSequencePattern`, `expandPatternToURLs`, and `loadFrameImageFromURL`.

**Files changed**:
- `src/utils/media/SequenceLoader.ts`
- `src/utils/media/SequenceLoader.test.ts`
- `src/core/session/SessionMedia.ts`
- `src/core/session/Session.ts`
- `src/integrations/ShotGridIntegrationBridge.ts`
- `src/integrations/ShotGridIntegrationBridge.test.ts`

## Issue #308: Collaboration permission roles affect sync behavior, but the shipped UI never reflects or enforces them locally

**Root cause**: `NetworkSyncManager` tracked participant roles and emitted `participantPermissionChanged` events, but `NetworkControl` never subscribed to them. The UI only showed a `Host` badge. Users downgraded to `viewer` would silently stop syncing with no visual indication.

**Fix**: Integrated the permission system into the collaboration UI:
- Added role badges (Reviewer/Viewer) next to each participant in the user list
- Added "Your role: X" indicator in the connected panel
- Added "View Only" warning banner when the current user has `viewer` role (sync output disabled)
- Wired `participantPermissionChanged` from `NetworkSyncManager` through `AppNetworkBridge` to `NetworkControl`
- Permissions clear automatically on disconnect

**Tests added**: 14 regression tests (NCC-100 through NCC-113) covering role badges, role indicator, view-only banner, dynamic permission changes, bulk set, and cleanup on disconnect.

**Files changed**:
- `src/ui/components/NetworkControl.ts`
- `src/ui/components/NetworkControl.test.ts`
- `src/AppNetworkBridge.ts`

## Issue #539: Video representations lose HTMLVideoElement and audio wiring

**Root cause**: `applyRepresentationShim` in SessionMedia.ts only set `source.videoSourceNode` and `source.type = 'video'` for video representations, without creating an HTMLVideoElement or wiring audio. Large parts of playback and export branch on `source.element instanceof HTMLVideoElement`.

**Fix**: Added HTMLVideoElement creation, `initVideoPreservesPitch`, and `loadAudioFromVideo` calls inside the VideoSourceNode branch of `applyRepresentationShim`, matching the normal video load path.

**Tests added**: 5 regression tests (SM-107 through SM-111) covering video element creation, pitch preservation, audio wiring, URL fallback, and non-video representation verification.

**Files changed**:
- `src/core/session/SessionMedia.ts`
- `src/core/session/SessionMedia.test.ts`

## Issue #556: Generated API reference has dead links and stale commit hashes

**Root cause**: `docs/api/index.md` linked to non-existent `classes/*.md` and `interfaces/*.md` pages, and all "Defined in" source links pointed to a stale commit hash.

**Fix**: Replaced broken links with inline descriptions. Updated all commit hashes to current HEAD. Corrected OpenRVEventName listing to match actual 13-event API surface.

**Files changed**:
- `docs/api/index.md`

## Issue #561: Plugin settings accessor throws for schema-less plugins

**Root cause**: `PluginRegistry.createContext()` always injected a settings accessor, even for plugins without `settingsSchema`. The accessor's `set()` would throw "No settings schema registered" at runtime.

**Fix**: Added `createNoopAccessor()` to PluginSettingsStore that returns a safe no-op accessor (warns on set instead of throwing). `createContext()` now checks for `settingsSchema` and uses the noop accessor when absent.

**Tests added**: 5 regression tests (PSET-160 through PSET-164) covering noop get, getAll, set warning, onChange, and reset.

**Files changed**:
- `src/plugin/PluginSettingsStore.ts`
- `src/plugin/PluginRegistry.ts`
- `src/plugin/PluginSettingsStore.test.ts`

## Issue #470: OTIO import collapses editorial structure into plain clip list

**Root cause**: `PlaylistManager.fromOTIO()` used the single-track `parseOTIO()` helper which returned only clips, dropping transitions, gaps, markers, and metadata.

**Fix**: Rewired `fromOTIO()` to use `parseOTIOMultiTrack()` with single-track fallback. Added gap tracking, marker parsing, and transition wiring to TransitionManager. Editorial structure is preserved in `lastOTIOImportResult`.

**Tests added**: 19 regression tests in PlaylistManager.issue470.test.ts plus 8 new parser tests (OTIO-M027 through OTIO-M034).

**Files changed**:
- `src/utils/media/OTIOParser.ts`
- `src/utils/media/OTIOParser.test.ts`
- `src/core/session/PlaylistManager.ts`
- `src/core/session/PlaylistManager.issue470.test.ts` (new)

## Issue #313: Shot status tracking has no UI

**Root cause**: `StatusManager` was fully implemented but never wired to any UI. No header badge, no status selector.

**Fix**: Created `ShotStatusBadge` component with colored dot + label, dropdown selector for all 8 status values, wired to `session.statusManager.setStatus()`. Mounted in HeaderBar next to source name.

**Tests added**: 26 regression tests covering rendering, status display, StatusManager integration, source tracking, and disposal.

**Files changed**:
- `src/ui/components/ShotStatusBadge.ts` (new)
- `src/ui/components/ShotStatusBadge.test.ts` (new)
- `src/ui/components/layout/HeaderBar.ts`

## Issue #316: Review notes missing priority and category fields

**Root cause**: Note model only stored text, author, frame range, status, reply parent, and color. No priority or category support.

**Fix**: Added `NotePriority` type and `priority`/`category` fields to Note model. Updated NotePanel with color-coded priority badges and category tags. Updated ReportExporter with category-based statistics. Restored `externalId` field for ShotGrid integration.

**Tests added**: 19 new tests across NoteManager, NotePanel, and ReportExporter.

**Files changed**:
- `src/core/session/NoteManager.ts`
- `src/core/session/NoteManager.test.ts`
- `src/ui/components/NotePanel.ts`
- `src/ui/components/NotePanel.test.ts`
- `src/ui/components/NotePanel.e2e.test.ts`
- `src/export/ReportExporter.ts`
- `src/export/ReportExporter.test.ts`
- `src/core/session/GTOGraphLoader.ts`

## Issue #543: Representation subsystem unwired in shipped app

**Root cause**: No production UI, app-shell, or public API caller for representation management. Only reachable through session restore.

**Fix**: Created `RepresentationSelector` dropdown in header bar. Added `getRepresentations()`, `getActiveRepresentation()`, and `switchRepresentation()` to MediaAPI. Exported `RepresentationInfo` type.

**Tests added**: 16 regression tests for RepresentationSelector UI.

**Files changed**:
- `src/ui/components/RepresentationSelector.ts` (new)
- `src/ui/components/RepresentationSelector.test.ts` (new)
- `src/api/MediaAPI.ts`
- `src/api/index.ts`
- `src/ui/components/layout/HeaderBar.ts`

## Issue #307: FrameCacheController never instantiated in production

**Root cause**: `FrameCacheController` was fully implemented with region/lookahead modes, memory-pressure management, and pre-roll warm-up, but no production code ever called `new FrameCacheController(...)`. The shipped app only used the simpler passive `CacheIndicator`.

**Fix**: Instantiated `FrameCacheController` in `App.ts` with adaptive memory budget from `detectDefaultBudget()`. Wired session `frameChanged`, `playbackChanged`, and `sourceLoaded` events to the cache controller. Added `Shift+C` keyboard shortcut for cache mode cycling. Passed controller to `buildActionHandlers()`.

**Tests added**: 28 regression tests (FCCI-001 through FCCI-028) covering instantiation, cache mode cycling, session integration, memory pressure, visibility handling, multi-source budgets, and lifecycle.

**Files changed**:
- `src/App.ts`
- `src/utils/input/KeyBindings.ts`
- `src/cache/FrameCacheControllerIntegration.test.ts` (new)

## Issue #314: Version management not wired to UI or auto-detection

**Root cause**: `VersionManager` implemented grouping, navigation, and auto-detection, but `autoDetectGroups()` had no production caller and no UI existed for version navigation.

**Fix**: Added version auto-detection on source load via `AppSessionBridge.runVersionAutoDetection()`. Created version selector in the header bar with previous/next buttons and dropdown version list. Added `Alt+[` and `Alt+]` keyboard shortcuts for version navigation.

**Tests added**: 19 regression tests (VSEL-001 through VSEL-019) covering auto-detection, navigation with wrapping, group queries, display updates, and keyboard action wiring.

**Files changed**:
- `src/AppSessionBridge.ts`
- `src/ui/components/layout/HeaderBar.ts`
- `src/utils/input/KeyBindings.ts`
- `src/services/KeyboardActionMap.ts`
- `src/services/KeyboardActionMap.test.ts`
- `src/ui/components/layout/VersionSelector.test.ts` (new)

## Issue #342: Network-sync conflict/warning header state missing from UI

**Root cause**: The network-sync docs described a dedicated red warning state for conflicts, but the `ConnectionState` type only had `disconnected`, `connecting`, `connected`, `reconnecting`, and `error`. `SyncStateManager` had conflict detection logic (`hasPlaybackConflict()`, `hasViewConflict()`) but no UI consumer. `NetworkControl.updateButtonStyle()` only rendered three visual cases with no conflict distinction.

**Fix**:
- Added `'conflict'` to the `ConnectionState` union type in `src/network/types.ts`
- Added `hasConflict()` convenience method to `SyncStateManager` that checks both playback and view conflicts
- Added `emitConflictStateIfNeeded()` to `NetworkSyncManager` that transitions to `'conflict'` state when conflicts are detected and back to `'connected'` when cleared, wired into `handleSyncPlayback()` and `handleSyncView()`
- Updated `NetworkControl.updateButtonStyle()` with a distinct red visual for conflict state (red background, red border/color)
- Updated `updatePanelVisibility()` to show connected panel during conflicts (connection is still active)
- Updated `AppNetworkBridge` to preserve host state during conflicts

**Tests added**: 14 regression tests:
- `SyncStateManager.test.ts`: 4 tests (SSM-080 through SSM-083) for `hasConflict()` covering playback-only, view-only, both, and no conflicts
- `NetworkSyncManager.test.ts`: 4 tests (NSM-140 through NSM-143) for conflict state emission on playback sync, view sync, clearing, and disconnected guard
- `NetworkControl.test.ts`: 6 tests (NCC-120 through NCC-125) for distinct conflict button style vs connected/error/connecting, connected panel visibility, and type system

**Files changed**:
- `src/network/types.ts`
- `src/network/SyncStateManager.ts`
- `src/network/SyncStateManager.test.ts`
- `src/network/NetworkSyncManager.ts`
- `src/network/NetworkSyncManager.test.ts`
- `src/ui/components/NetworkControl.ts`
- `src/ui/components/NetworkControl.test.ts`
- `src/AppNetworkBridge.ts`

## Issue #368: Shot-status badge missing from header bar

**Root cause**: The review workflow docs described a shot-status badge in the header bar next to the source name, but no such UI existed. Status badges were only available in NotePanel and ShotGridPanel. The `StatusManager` had full status tracking, but the header bar had no consumer.

**Fix**: Added a shot-status badge to `HeaderBar` that reads from `session.statusManager.getStatus(currentSourceIndex)`. Badge displays a colored dot and status label (Pending, Approved, Needs Revision, Could Be Better, Omit) next to the source name. Wired to three session events: `sourceLoaded`, `statusChanged`, and `statusesChanged` for real-time updates during playlist playback and bulk restore.

**Tests added**: 14 regression tests (HDR-U030 through HDR-U043) covering badge rendering, visibility, status colors, all 5 statuses, source change updates, accessibility (aria-label), DOM positioning, sub-element structure, and bulk status restore.

**Files changed**:
- `src/ui/components/layout/HeaderBar.ts`
- `src/ui/components/layout/HeaderBar.test.ts`

## Issue #447: Manual reconnect option missing after retry exhaustion

**Root cause**: When `NetworkSyncManager` exhausted reconnect retries, it only emitted a toast/error message. `NetworkControl` had no dedicated reconnect button — the disconnected panel only offered create/join flows, leaving users with no way to retry the last room.

**Fix**:
- Added `reconnectExhausted` event to `NetworkSyncEvents` in types
- Added `isReconnectExhausted` getter, `manualReconnect()` method, and `_lastRoomCode`/`_lastRoomAction` tracking to `NetworkSyncManager`
- Added reconnect panel with a "Reconnect" button to `NetworkControl` (shown instead of the normal disconnected panel when retries are exhausted)
- Wired through `AppNetworkBridge`: `reconnectExhausted` event shows the panel, `reconnect` button click triggers `manualReconnect()`
- Exhaustion flag clears on successful `connecting`/`connected`/`reconnecting` state transitions

**Tests added**: 30 regression tests:
- `ReconnectExhausted.test.ts` (new): 15 tests for exhaustion state, event emission, manual reconnect behavior
- `NetworkControl.reconnect.test.ts` (new): 15 tests for panel visibility, button behavior, state transitions

**Files changed**:
- `src/network/types.ts`
- `src/network/NetworkSyncManager.ts`
- `src/network/ReconnectExhausted.test.ts` (new)
- `src/ui/components/NetworkControl.ts`
- `src/ui/components/NetworkControl.reconnect.test.ts` (new)
- `src/AppNetworkBridge.ts`

## Issue #463: Info panel only shows cursor-color, not full metadata

**Root cause**: The `InfoPanel` component was fully implemented to show filename, resolution, frame, FPS, timecode, and duration metadata, but `LayoutOrchestrator` only wired the cursor-color callback. No production event handler updated the panel with source or frame metadata.

**Fix**: Added `updateInfoPanelMetadata()` wiring in `LayoutOrchestrator` that feeds `InfoPanel.update()` with filename, width, height, currentFrame, totalFrames, timecode, duration, and fps. Wired to both `sourceLoaded` and `frameChanged` session events, properly tracked in `_sessionHandlers` for cleanup.

**Tests added**: 8 regression tests (LO-031 through LO-038) covering filename on source load, resolution, frame on frameChanged, FPS, source change updates, successive frame changes, timecode/totalFrames, and cursor-color non-regression.

**Files changed**:
- `src/services/LayoutOrchestrator.ts`
- `src/services/LayoutOrchestrator.test.ts`

## Issue #362: Display-profile viewer status indicator missing

**Root cause**: The `DisplayProfileControl` provided the `Shift+Alt+D` shortcut and dropdown UI, but no viewer-side HUD indicator displayed the active profile name. The docs promised "The active profile name appears in the viewer status area" which was not implemented.

**Fix**: Created `DisplayProfileIndicator` component — a semi-transparent HUD overlay at bottom-left of the viewer showing "Display: [profile]". Features flash-on-change (briefly goes fully opaque for 1.5s, then fades back). Integrated via `OverlayManager.getDisplayProfileIndicator()` (lazy creation pattern). Wired in `Viewer.setDisplayColorState()` and `resetDisplayColorState()` so the indicator updates on every profile change including keyboard cycling.

**Tests added**: 35 regression tests in `DisplayProfileIndicator.test.ts` covering rendering, accessibility (role/aria-label/aria-live), all 6 transfer function labels, reactivity on profile changes, flash behavior (opacity, timer reset), state management (enable/disable/toggle), dispose cleanup, and integration patterns.

**Files changed**:
- `src/ui/components/DisplayProfileIndicator.ts` (new)
- `src/ui/components/DisplayProfileIndicator.test.ts` (new)
- `src/ui/components/OverlayManager.ts`
- `src/ui/components/Viewer.ts`

## Issue #318: Dailies report export ignores playlist structure

**Root cause**: `buildReportRows()` always iterated `session.sourceCount` and built one row per loaded source. It had no playlist input, so reports couldn't honor playlist order, omitted shots, or curated subsets.

**Fix**: Added `ReportPlaylistClip` and `ReportPlaylist` interfaces. Modified `buildReportRows()` to accept optional `playlist` parameter — when provided with clips, iterates playlist clips in playlist order; otherwise falls back to all loaded sources. Extracted `buildRowForSource()` helper to avoid duplication. Updated `AppPlaybackWiring` to check `playlistManager.isEnabled()` and pass playlist data to `generateReport()`.

**Tests added**: 9 regression tests covering: all sources when no playlist, undefined playlist fallback, empty playlist fallback, playlist-only clips, exclusion of non-playlist clips, playlist order preservation, notes/status/version data preservation, duplicate source entries, and invalid source index skipping.

**Files changed**:
- `src/export/ReportExporter.ts`
- `src/export/ReportExporter.test.ts`
- `src/AppPlaybackWiring.ts`

## Issue #319: Dailies reports omit core session metadata and category statistics

**Root cause**: `ReportOptions` only carried `title` and `dateRange`. HTML/CSV output had no session metadata (date, supervisor, project) and no category-based statistics (total shots, approval rate, counts by status).

**Fix**: Extended `ReportOptions` with `sessionDate`, `supervisorName`, `projectId`. Added `ReportStatistics` interface and `computeReportStatistics()` function. Updated `generateCSV()` with metadata preamble and statistics rows before the data table. Updated `generateHTML()` with metadata div and statistics div. Wired `sessionDate` and `projectId` from `AppPlaybackWiring`.

**Tests added**: 8 new tests covering `computeReportStatistics` (totals, 0%, 100%), HTML metadata presence/absence/statistics, CSV preamble/statistics.

**Files changed**:
- `src/export/ReportExporter.ts`
- `src/export/ReportExporter.test.ts`
- `src/AppPlaybackWiring.ts`

## Issue #329: Dailies reports only show current version label, not version history

**Root cause**: `buildReportRows` only extracted the single `label` for the current source's version entry. Neither CSV nor HTML output included other version-group entries.

**Fix**: Added `ReportVersionHistoryEntry` interface and `versionHistory` field to `ReportRow`. Updated `buildRowForSource()` to populate all versions from the group with `isCurrent` markers. Added `formatVersionHistory()`/`formatVersionHistoryHTML()` helpers. Updated CSV with "Version History" column and HTML with bold-current-version display.

**Tests added**: 15 regression tests covering formatVersionHistory (empty/single/multi/middle-current), buildReportRows multi-version population, CSV/HTML header presence and data rendering.

**Files changed**:
- `src/export/ReportExporter.ts`
- `src/export/ReportExporter.test.ts`
- `src/export/index.ts`

## Issue #341: Network-sync participant avatars only in panel, not viewer

**Root cause**: `NetworkControl` rendered user avatars only inside the connection panel's `userListContainer`. No viewer-side presence overlay existed. The docs promised "avatar overlays in the viewer" at "the top-right corner."

**Fix**: Created `PresenceOverlay` component — colored circles (28px) with user initials positioned at top-right of the viewer. Integrated via `OverlayManager.getPresenceOverlay()`. Wired through `AppNetworkBridge` to show/hide on connection state changes and update on user join/leave events.

**Tests added**: 23 regression tests in `PresenceOverlay.test.ts` covering rendering, avatar display, user join/leave updates, hidden when disconnected, color/initials, state management, dispose cleanup.

**Files changed**:
- `src/ui/components/PresenceOverlay.ts` (new)
- `src/ui/components/PresenceOverlay.test.ts` (new)
- `src/ui/components/OverlayManager.ts`
- `src/ui/components/Viewer.ts`
- `src/AppNetworkBridge.ts`
- `src/AppNetworkBridge.test.ts`

## Issue #309: SessionManager never instantiated in production

**Root cause**: `SessionManager` was documented as the "central orchestrator for graph mutations, view history, tree model, and media-graph bridge" but was only used in tests. No production code ever called `new SessionManager()`.

**Fix**: Wired `SessionManager` into `Session` following the same pattern as other subsystems (`SessionAnnotations`, `SessionGraph`, `SessionMedia`). The `SessionManagerHost` provides `getGraph()` from `SessionGraph`. Connected to graph lifecycle: `onGraphCreated()` fires on `graphLoaded`, `onGraphCleared()` fires on `clearGraphData`. All three `SessionManager` events (`viewNodeChanged`, `graphStructureChanged`, `viewHistoryChanged`) are forwarded as `Session` events. Added public `sessionManager` getter and `dispose()` cleanup.

**Tests added**: 8 integration tests in `SessionManager.integration.test.ts` covering: instance creation, singleton access, host wiring, event forwarding (3 event types), dispose cleanup, and graph clearing lifecycle.

**Files changed**:
- `src/core/session/Session.ts`
- `src/core/session/SessionTypes.ts`
- `src/core/session/index.ts`
- `src/core/session/SessionManager.integration.test.ts` (new)

## Issue #457: Sequence pattern not surfaced in UI

**Root cause**: `sequenceInfo.pattern` was stored in session state and serialized to project files, but no UI component rendered it. The Info Panel overlay displayed filename, resolution, frame info, timecode, fps, and color values — but not the detected sequence pattern.

**Fix**: Added `sequencePattern` field to `InfoPanelFields` and `InfoPanelData`. Wired `source.sequenceInfo.pattern` through `infoPanelHandlers.ts` into the Info Panel, rendering the pattern (e.g., `frame_####.exr`) between resolution and frame info lines. Added the field to InfoPanelSettingsMenu for toggle control.

**Tests added**: 8 regression tests across InfoPanel.test.ts and infoPanelHandlers.test.ts covering rendering, toggling, undefined handling, defaults, and XSS prevention.

**Files changed**:
- `src/ui/components/InfoPanel.ts`
- `src/handlers/infoPanelHandlers.ts`
- `src/ui/components/InfoPanelSettingsMenu.ts`
- `src/ui/components/InfoPanel.test.ts`
- `src/handlers/infoPanelHandlers.test.ts`
- `docs/playback/image-sequences.md`

## Issue #458: Missing-frame detection helpers not in public API

**Root cause**: `detectMissingFrames()` and `isFrameMissing()` existed only as internal utilities in `src/utils/media/SequenceLoader.ts`. The public API surface at `window.openrv` had no sequence module exposing these helpers.

**Fix**: Created `SequenceAPI` class with `detectMissingFrames()`, `isFrameMissing()`, `isSequence()`, `getPattern()`, and `getFrameRange()` methods. Wired into `OpenRVAPI` as `window.openrv.sequence`. Added barrel export in `src/api/index.ts`.

**Tests added**: 17 regression tests covering no-source, non-sequence, missing frames, complete sequences, and out-of-range frames.

**Files changed**:
- `src/api/SequenceAPI.ts` (new)
- `src/api/SequenceAPI.test.ts` (new)
- `src/api/OpenRVAPI.ts`
- `src/api/index.ts`
- `docs/api/index.md`
- `docs/playback/image-sequences.md`
- `README.md`

## Issue #467: OTIO markers not imported

**Root cause**: The OTIO parser's `parseTrack()` only handled `Clip.1`, `Gap.1`, and `Transition.1` children. `Marker.1` items were ignored at all levels (timeline, track, clip). `PlaylistManager.fromOTIO()` had no marker consumption path.

**Fix**: Added `OTIOMarker` interface, `ParsedOTIOMarker` type with hex color mapping, and `parseMarkers()` helper. Updated `parseTrack()` to collect clip-level and track-level markers. Added `markers` field to `OTIOParseResult` and `OTIOMultiTrackParseResult`. Added optional `markerImporter` callback to `PlaylistManager.fromOTIO()`.

**Tests added**: 18 regression tests covering marker parsing at timeline/track/clip levels, color mapping, metadata preservation, and backward compatibility.

**Files changed**:
- `src/utils/media/OTIOParser.ts`
- `src/utils/media/OTIOParser.test.ts`
- `src/core/session/PlaylistManager.ts`
- `src/core/session/PlaylistManager.test.ts`
- `docs/export/edl-otio.md`

## Issue #468: OTIO metadata dropped during playlist import

**Root cause**: `OTIOParser` captured clip metadata, but `PlaylistManager.fromOTIO()` only imported clip names, source resolution, and frame ranges — `clip.metadata` was silently discarded.

**Fix**: Added `metadata?: Record<string, unknown>` to `PlaylistClip` and `PlaylistClipInput` interfaces. Wired metadata through `fromOTIO()`, `addClip()`, and `replaceClips()` so OTIO clip metadata is stored and accessible at runtime.

**Tests added**: 8 regression tests covering metadata preservation through import, addClip, replaceClips, and serialization.

**Files changed**:
- `src/core/session/PlaylistManager.ts`
- `src/core/session/PlaylistManager.issue468.test.ts` (new)
- `docs/export/edl-otio.md`

## Issue #485: Overlay states not persisted in session files

**Root cause**: `SessionSerializer.toJSON()` only serialized `watermark` among viewer overlays. TimecodeOverlay, SafeAreasOverlay, ClippingOverlay, InfoStripOverlay, SpotlightOverlay, BugOverlay, EXRWindowOverlay, and FPSIndicator states were all lost on save/load.

**Fix**: Added 8 overlay state types to `SessionState` interface. Extended `toJSON()` to serialize all overlay states via `viewer.getXxxOverlay().getState()`. Extended `fromJSON()` to restore via `setState()` with default fallbacks for legacy projects. Added migration support.

**Tests added**: 5 regression tests covering serialization, restoration, legacy migration, round-trip, and partial state handling. Updated 8 existing test files with overlay accessor mocks.

**Files changed**:
- `src/core/session/SessionSerializer.ts`
- `src/core/session/SessionState.ts`
- `src/core/session/SessionSerializer.issue485.test.ts` (new)
- `src/core/session/SessionSerializer.test.ts`
- 7 additional SessionSerializer test files (mock updates)

## Issue #531: Representation loaders don't support url/path configs

**Root cause**: `RepresentationLoaderConfig` documented `url` and `path` fields, and tests used them, but `FileRepresentationLoader` and `VideoRepresentationLoader` only checked for `loaderConfig.file` and threw immediately if missing.

**Fix**: Updated both loaders to fall back from `file` → `url` → `path`. File loader uses `fileSourceNode.load(url, path)` for URL/path cases. Video loader uses `videoSourceNode.load(url, path, fps, hdrResizeTier)`. Only throws when none of file/url/path are provided.

**Tests added**: 8 regression tests covering URL-based loading, path-based loading, and file-over-url preference in both loaders.

**Files changed**:
- `src/core/session/loaders/FileRepresentationLoader.ts`
- `src/core/session/loaders/VideoRepresentationLoader.ts`
- `src/core/session/loaders/RepresentationLoaderFactory.test.ts`

## Issue #550: renderedImagesChanged event hardcoded to single source

**Root cause**: `EventsAPI.emitCurrentRenderedImages()` always emitted a single-item `images` array from `_lastLoadedSource`, even when the viewer was in A/B compare mode with two sources visible.

**Fix**: Updated `emitCurrentRenderedImages()` to check `session.abCompareAvailable`. When A/B compare is active and `sourceB` exists, appends a second entry to the images array with `index: 1` and B source's name/dimensions.

**Tests added**: 2 regression tests for single-source and A/B compare emission.

**Files changed**:
- `src/api/EventsAPI.ts`
- `src/api/OpenRVAPI.test.ts`

## Issue #323: ShotGrid playlist loading not wired to playlist manager

**Root cause**: The `loadPlaylist` handler in `ShotGridIntegrationBridge` only fetched versions and called `panel.setVersions(versions)` to populate the side panel. It never built an OpenRV Web review playlist — users had to load versions manually one by one.

**Fix**: After setting versions on the panel (preserved), `loadPlaylist` now also calls `buildPlaylistFromVersions()` which: loads each version's media in order, maps source indices, applies SG status, registers in VersionManager, then calls `playlistManager.replaceClips()` and enables the playlist. Individual version load failures are handled gracefully with warnings.

**Tests added**: 13 regression tests covering playlist clip building, media loading, source mapping, error handling, backward compatibility, and race condition prevention.

**Files changed**:
- `src/integrations/ShotGridIntegrationBridge.ts`
- `src/integrations/ShotGridIntegrationBridge.test.ts`
- `src/integrations/ShotGridIntegrationBridge.issue323.test.ts` (new)
- `src/App.ts`

## Issue #444: DCC bridge endpoint not configurable from settings

**Root cause**: The DCC bridge only activated via a `?dcc=` URL query parameter. There was no persisted DCC endpoint preference or settings panel — users had to supply the endpoint out-of-band in the launch URL every time.

**Fix**: Created `DCCSettings` module with localStorage persistence (`openrv-dcc-endpoint` key). Added `resolveDCCEndpoint()` implementing priority: URL query param > persisted setting > no bridge. Wired into App.ts bootstrap and PreferencesManager for export/import/reset.

**Tests added**: 21 regression tests covering sanitization, persistence, and endpoint resolution priority.

**Files changed**:
- `src/integrations/DCCSettings.ts` (new)
- `src/integrations/DCCSettings.test.ts` (new)
- `src/App.ts`
- `src/core/PreferencesManager.ts`
- `docs/advanced/dcc-integration.md`

## Issue #445: DCC bridge missing note roundtrip

**Root cause**: The DCC outbound protocol had no note message type. Production wiring only forwarded `paintEngine.strokeAdded` as `annotationAdded`. There was no subscriber to NoteManager changes in the DCC path.

**Fix**: Added `noteAdded` outbound message type to DCCBridge with `sendNoteAdded()` helper. Added event subscription (`on()` method) to NoteManager. Wired `NoteManager.noteAdded` events through `AppDCCWiring` to the DCC bridge.

**Tests added**: 10 regression tests covering message format, wiring integration, event subscription, unsubscribe, and dispose cleanup.

**Files changed**:
- `src/core/session/NoteManager.ts`
- `src/integrations/DCCBridge.ts`
- `src/integrations/DCCBridge.test.ts`
- `src/AppDCCWiring.ts`
- `src/AppDCCWiring.test.ts`
- `docs/advanced/dcc-integration.md`

## Issue #351: The format-support reference overstates several partially supported formats as if they were fully usable

**Fix**: Corrected `docs/reference/file-formats.md` and `docs/reference/faq.md` to accurately reflect support levels. EXR multi-view stereo is wired to stereo renderer via separate input format (not "hardcoded to side-by-side"). Float TIFF described as float-only (16/32/64-bit) with JPEG compression unsupported. MXF marked as metadata-only with no pixel decode. MXF removed from FAQ supported video formats list.

**Files changed**:
- `docs/reference/file-formats.md`
- `docs/reference/faq.md`

## Issue #356: The overlays guide's Perspective Grid section describes composition guides, but production splits those features between Safe Areas and a perspective-correction mesh

**Fix**: Rewrote the Perspective Grid section in `docs/advanced/overlays.md` to accurately describe the perspective-correction mesh (4 draggable corner handles, 8x8 subdivision grid, fixed light blue color). Removed false claims about golden-ratio, arbitrary grid, diagonal-line, and line-width options. Added cross-reference to Safe Areas section for composition guides.

**Files changed**:
- `docs/advanced/overlays.md`

## Issue #361: The stabilization docs describe controls and viewer progress UI that the shipped stabilization panel does not provide

**Fix**: Replaced false claims about translation/rotation toggles and viewer progress indicator with the three actual shipped controls: Enabled, Smoothing Strength (0-100), and Crop Amount (0-64). Noted API-only params (`stabilizationAutoMotion`, `stabilizationDx`, `stabilizationDy`) for advanced users.

**Files changed**:
- `docs/advanced/filters-effects.md`

## Issue #365: The session-management docs tell users to delete auto-save entries from the Snapshot Panel, but that panel does not manage auto-saves

**Fix**: Corrected storage cleanup instructions: Snapshot Panel manages snapshots/auto-checkpoints only. Auto-save entries are pruned automatically by `AutoSaveManager.pruneOldVersions()` based on `maxVersions` config (default 10). Corrected History Panel section to separate snapshot management from auto-save crash recovery (startup recovery prompt via `recoveryAvailable` event).

**Files changed**:
- `docs/advanced/session-management.md`

## Issue #446: The DCC guide overstates app-specific Nuke, Maya, and Houdini workflows that the shipped bridge does not model

**Fix**: Clarified that OpenRV Web ships a generic WebSocket bridge protocol, not DCC-specific integrations. Renamed "Supported Applications" to "Example DCC Integration Patterns". Reframed Nuke/Maya/Houdini sections as example patterns pipeline teams would implement using the actual protocol messages (`loadMedia`, `syncFrame`, `syncColor`, etc.).

**Files changed**:
- `docs/advanced/dcc-integration.md`

## Issue #508: The file-format guide still says RV/GTO import reconstructs the complete node graph, but the live importer remains lossy

**Fix**: Replaced "complete node graph reconstruction" with accurate best-effort description. Documented that nodes are only reconstructed when a mapped implementation exists, others are skipped. Noted that blend mode downgrade infrastructure is scaffolded but not yet active. Added `skippedNodes` diagnostics reference.

**Files changed**:
- `docs/guides/file-formats.md`

## Issue #509: The file-format guide still describes `.orvproject` as complete viewer state with node-graph topology, but the serializer tracks known gaps

**Fix**: Replaced "complete viewer state" with "majority of the viewer state, though some subsystems are not yet serialized". Added comprehensive Known serialization gaps list: OCIO, display profile, gamut mapping, color inversion, curves, tone mapping, stereo state, compare state (difference matte, blend mode), ghost frames, channel isolation, and Effects-tab controls. Referenced `getSerializationGaps()` as authoritative source. Confirmed node graph topology IS actually wired.

**Files changed**:
- `docs/guides/file-formats.md`

## Issue #510: The file-format guide still presents OTIO import as clips, gaps, transitions, and track mapping, but the live app flattens it to the first video track's clip list

**Fix**: Documented that live import reads first video track only and linearizes clips. Accurately described transition import into TransitionManager, gap parsing (stored in metadata but not playlist-represented), marker support (timeline and clip-level), and that `parseOTIOMultiTrack()` API exists but only first track is used. Qualified NLE interchange as "single-track editorial workflows".

**Files changed**:
- `docs/guides/file-formats.md`

## Issue #524: `.orvproject` restore reloads saved image URLs through `session.loadImage(...)`, so remote decoder-backed images do not round-trip through the project path

**Fix**: Added `decoderBacked` flag to `MediaReference` interface. Save path sets flag when source has `fileSourceNode`. Restore path routes decoder-backed remote URLs (http/https) through `session.loadSourceFromUrl()` (FileSourceNode pipeline) instead of plain `loadImage()` (HTMLImageElement). Extension-based fallback detection for backward compatibility with older project files.

**Tests added**: 12 regression tests covering save/restore routing, extension detection, backward compatibility, mixed media, and round-trip serialization.

**Files changed**:
- `src/core/session/SessionState.ts`
- `src/core/session/SessionSerializer.ts`
- `src/core/session/SessionSerializer.issue524.test.ts`

## Issue #554: The public playback/event API stays clip-local in playlist mode and never exposes the global playlist timeline

**Fix**: Made `PlaybackAPI.getCurrentFrame()` and `getTotalFrames()` playlist-aware — they return global playlist frame/duration when playlist is active, clip-local otherwise. Added `isPlaylistActive()`, `getClipFrame()`, `getClipDuration()` for explicit access. Made `EventsAPI` `frameChange` event playlist-aware. Wired `PlaylistManager` through `OpenRVAPI` config. Fully backward compatible when no PlaylistManager is provided.

**Tests added**: 22 regression tests covering playlist-active, inactive, toggling, explicit clip-local accessors, no-playlist-manager, and event emission scenarios.

**Files changed**:
- `src/api/PlaybackAPI.ts`
- `src/api/EventsAPI.ts`
- `src/api/OpenRVAPI.ts`
- `src/api/PlaybackAPI.playlist.test.ts`
- `src/api/EventsAPI.playlist.test.ts`

## Issue #492: Pixel probe state not exposed in ViewAPI

**Root cause**: The pixel-probe documentation claimed probe state was accessible through `window.openrv.view`, but the `ViewAPI` class had no pixel-probe methods. The docs contained an empty placeholder code snippet.

**Fix**: Added a `PixelProbeProvider` interface and 11 new public methods to `ViewAPI`: `enableProbe()`, `disableProbe()`, `isProbeEnabled()`, `toggleProbeLock()`, `isProbeLocked()`, `getProbeState()`, `setProbeFormat()`, `setProbeSampleSize()`, `getProbeSampleSize()`, `setProbeSourceMode()`, `getProbeSourceMode()`. Wired through `OpenRVAPI` and `App.ts` bootstrap. All methods include input validation and dispose guards.

**Tests added**: 34 regression tests in `OpenRVAPI.test.ts` covering all probe methods, error cases, and dispose guards.

**Files changed**:
- `src/api/types.ts`
- `src/api/ViewAPI.ts`
- `src/api/OpenRVAPI.ts`
- `src/api/index.ts`
- `src/App.ts`
- `src/api/OpenRVAPI.test.ts`
- `docs/scopes/pixel-probe.md`
- `docs/advanced/scripting-api.md`

## Issue #479: Timecode overlay cannot switch to frame-only display

**Root cause**: `TimecodeOverlayState` had no format enum — it only had `showFrameCounter` alongside an always-rendered SMPTE timecode row. Users could not display frame numbers only.

**Fix**: Added `TimecodeDisplayFormat` type (`'smpte' | 'frame' | 'both'`) and `displayFormat` field to `TimecodeOverlayState` (default `'smpte'` for backward compat). Updated `update()` to switch on format. Added `setDisplayFormat()` method. Kept `showFrameCounter` as deprecated with automatic sync. Replaced the settings menu checkbox with a radio group. Updated `FrameburnCompositor` to respect the format.

**Tests added**: 14 regression tests in `TimecodeOverlay.test.ts` (TC-200–TC-213), 4 tests in `TimecodeOverlaySettingsMenu.test.ts`.

**Files changed**:
- `src/ui/components/TimecodeOverlay.ts`
- `src/ui/components/TimecodeOverlaySettingsMenu.ts`
- `src/ui/components/FrameburnCompositor.ts`
- `src/ui/components/TimecodeOverlay.test.ts`
- `src/ui/components/TimecodeOverlaySettingsMenu.test.ts`
- `src/ui/components/FrameburnCompositor.test.ts`
- `src/ui/components/ViewerExport.test.ts`
- `src/core/session/SessionSerializer.issue485.test.ts`
- `docs/advanced/overlays.md`

## Issue #476: TimecodeOverlay only shows one timecode, not source+session

**Root cause**: The overlay only rendered a single formatted timecode string. There was no field for source timecode metadata, no DOM element for it, and no wiring to read embedded timecode from `MediaSource`.

**Fix**: Added `sourceTimecode` and `showSourceTimecode` fields to `TimecodeOverlayState`. Added `sourceTimecode` to the `MediaSource` interface in `SessionTypes.ts`. Added a visually distinct source timecode DOM row. Wired the overlay to read source timecode from `session.currentSource` metadata on `sourceLoaded` and `currentSourceChanged` events. Added a settings menu toggle.

**Tests added**: 19 regression tests in `TimecodeOverlay.test.ts` (TC-300–TC-318), 3 tests in `TimecodeOverlaySettingsMenu.test.ts`.

**Files changed**:
- `src/ui/components/TimecodeOverlay.ts`
- `src/ui/components/TimecodeOverlaySettingsMenu.ts`
- `src/core/session/SessionTypes.ts`
- `src/ui/components/TimecodeOverlay.test.ts`
- `src/ui/components/TimecodeOverlaySettingsMenu.test.ts`
- `docs/advanced/overlays.md`

## Issue #474: Matte Overlay not exposed in View tab UI

**Root cause**: The matte overlay was already wired in `buildViewTab.ts` with a toggle button and settings menu, but the settings menu lacked preset aspect ratio buttons for common cinema/broadcast ratios that the documentation described.

**Fix**: Added preset aspect ratio buttons (2.39:1, 1.85:1, 16:9, 4:3, 1:1) to `MatteOverlaySettingsMenu`. Presets highlight to show the current match. Clicking a preset updates both the overlay and the numeric input. Updated documentation.

**Tests added**: 7 tests in `MatteOverlaySettingsMenu.test.ts` (MOSM-006–MOSM-012), 2 tests in `buildViewTab.test.ts`.

**Files changed**:
- `src/ui/components/MatteOverlaySettingsMenu.ts`
- `src/ui/components/MatteOverlaySettingsMenu.test.ts`
- `src/services/tabContent/buildViewTab.test.ts`
- `docs/compare/advanced-compare.md`

## Issue #480: Safe areas overlay ignores crop region

**Root cause**: `SafeAreasOverlay` drew guides against raw `offsetX/offsetY/displayWidth/displayHeight` with no crop-state input. `OverlayManager.updateDimensions()` always fed uncropped viewer dimensions. Crop was applied later in the pipeline without remapping overlay positions.

**Fix**: Added `cropRegion` field and `setCropRegion()`/`getCropRegion()` methods to `SafeAreasOverlay`. Added `getEffectiveBounds()` helper that computes drawing bounds based on crop region. Updated all drawing methods to use effective bounds. Wired `OverlayManager` and `ViewerCanvasSetup` to pass active crop region. Added per-frame sync in `Viewer.render()`.

**Tests added**: 13 regression tests in `SafeAreasOverlay.test.ts` (SAFE-300–SAFE-350).

**Files changed**:
- `src/ui/components/SafeAreasOverlay.ts`
- `src/ui/components/OverlayManager.ts`
- `src/ui/components/ViewerCanvasSetup.ts`
- `src/ui/components/Viewer.ts`
- `src/ui/components/SafeAreasOverlay.test.ts`
- `src/ui/components/ViewerCanvasSetup.test.ts`
- `docs/advanced/overlays.md`

## Issue #486: Bug overlay not burned into video export

**Root cause**: The bug overlay was only composited viewer-side. The export pipeline (`ViewerExport.ts`) never read bug-overlay state — export-side logo handling only existed for slate rendering in `SlateRenderer.ts`.

**Fix**: Added `getImage()` and `getImageDimensions()` to `BugOverlay`. Added `BugOverlayExportConfig` interface and `compositeBugOverlay()` function to `ViewerExport.ts`. Wired bug overlay config into both `createExportCanvas()` and `renderFrameToCanvas()`. Added `getExportBugOverlayConfig()` to `Viewer.ts`.

**Tests added**: 7 tests in `BugOverlay.test.ts` (BUG-140–BUG-152), 15 tests in `ViewerExport.test.ts`.

**Files changed**:
- `src/ui/components/BugOverlay.ts`
- `src/ui/components/ViewerExport.ts`
- `src/ui/components/Viewer.ts`
- `src/ui/components/BugOverlay.test.ts`
- `src/ui/components/ViewerExport.test.ts`
- `docs/advanced/overlays.md`

## Issue #465: EDL/OTIO not wired into main Export menu or file picker/drag-drop

**Root cause**: EDL/OTIO export was only available from the Playlist panel. The main `ExportControl` menu had no EDL/OTIO entries. OTIO import only worked through the Playlist panel's dedicated import button, not via the header file picker or viewer drag-and-drop.

**Fix**: Added "Export EDL (CMX 3600)" and "Export OTIO" to `ExportControl` under a new "Playlist" section. Added `importOTIOFile()`, `triggerEDLExport()`, `triggerOTIOExport()` public methods to `PlaylistPanel`. Added `.otio` to `HeaderBar` file picker accept list with routing callback. Added `.otio` detection in `ViewerInputHandler` drag-and-drop.

**Tests added**: 10 tests in `ExportControl.test.ts`, 6 in `PlaylistPanel.test.ts`, 5 in `ViewerInputHandler.test.ts`, 6 in `HeaderBar.test.ts` (27 total).

**Files changed**:
- `src/ui/components/ExportControl.ts`
- `src/ui/components/PlaylistPanel.ts`
- `src/ui/components/layout/HeaderBar.ts`
- `src/ui/components/ViewerInputHandler.ts`
- `src/ui/components/ExportControl.test.ts`
- `src/ui/components/PlaylistPanel.test.ts`
- `src/ui/components/ViewerInputHandler.test.ts`
- `src/ui/components/layout/HeaderBar.test.ts`
- `docs/export/edl-otio.md`

## Issue #466: ConformPanel browse events are unhandled stubs

**Root cause**: `ConformPanel`'s "Browse..." and "Re-link by Folder..." buttons only dispatched `conform-browse` and `conform-browse-folder` custom DOM events with no app-level handler to open file pickers and perform relinking.

**Fix**: Added `ConformFileHandler` type and `setFileHandler()` method to `ConformPanel`. Modified `browseForClip()` and `browseFolder()` to open real file pickers via hidden `<input type="file">` elements when a handler is set. `browseFolder()` uses fuzzy matching (score >= 80) against unresolved clips. Wired the handler in `createPanelControls.ts` using `session.loadImageFile()`. Falls back to old event dispatch when no handler is set.

**Tests added**: 9 regression tests in `ConformPanel.test.ts` (CONFORM-021–CONFORM-029).

**Files changed**:
- `src/ui/components/ConformPanel.ts`
- `src/services/controls/createPanelControls.ts`
- `src/ui/components/ConformPanel.test.ts`
- `docs/export/edl-otio.md`

## Issue #498: File loading rejects misnamed/extensionless files before magic-number sniffing

**Root cause**: `detectMediaTypeFromFile()` was MIME/extension-based only. When both were unrecognized, `SessionMedia.loadFile()` immediately rejected with "Unsupported file type" before any decoder could inspect the bytes.

**Fix**: Added `detectMediaTypeFromFileBytes()` to `SupportedMediaFormats.ts` — reads the first 16KB of a file and runs through `decoderRegistry.detectFormat()`. In `SessionMedia.loadFile()`, when the fast extension/MIME check returns `unknown`, the new function runs as a fallback before rejecting. Uses lazy dynamic import to avoid bundling decoder modules on the critical path.

**Tests added**: 16 regression tests in `SupportedMediaFormats.issue498.test.ts`.

**Files changed**:
- `src/utils/media/SupportedMediaFormats.ts`
- `src/core/session/SessionMedia.ts`
- `src/core/session/SessionMedia.test.ts`
- `src/utils/media/SupportedMediaFormats.issue498.test.ts` (new)
- `docs/guides/file-formats.md`

## Issue #544: Dead MediaManager code gives false test confidence

**Root cause**: `MediaManager` was a legacy media subsystem that was never instantiated in production code. The real app uses `SessionMedia` (instantiated in `Session.ts`). `MediaManager` had 1,097 lines of code and 1,447 lines of tests that passed but covered dead code paths.

**Fix**: Verified MediaManager had zero production imports/usages. Ported 16 valuable test scenarios from `MediaManager.test.ts` to `SessionMedia.test.ts` (SM-112–SM-127). Removed `MediaManager.ts` and `MediaManager.test.ts` (2,544 lines of dead code). Updated CODEMAP.md.

**Tests ported**: 16 tests covering preloadVideoFrames, getPendingFrames, getCacheStats, clearVideoCache, disposeVideoSource, dispose edge cases, multiple sources ordering, fetchSourceBVideoFrame, and video-to-image switching.

**Files changed**:
- `src/core/session/MediaManager.ts` (removed)
- `src/core/session/MediaManager.test.ts` (removed)
- `src/core/session/SessionMedia.test.ts`
- `src/utils/media/SupportedMediaFormats.ts`
- `CODEMAP.md`

## Issue #487: False-color custom presets — implemented user-definable color-to-exposure mappings

**Root cause**: The `custom` preset key existed in the `FalseColorPreset` type but was aliased to `STANDARD_PALETTE` with no UI or API to define custom ranges. The docs promised custom presets that didn't actually work.

**Fix**:
- Separated `BUILTIN_PALETTES` (standard/arri/red) from the custom palette, which is stored as mutable private state
- Added `setCustomPalette(ranges)` API to define user-specific color-to-exposure mappings with validation, deep copy, auto-switch to custom preset, LUT rebuild, and event emission
- Added `getCustomPalette()` API returning a deep copy of current custom ranges
- Updated `getPresets()` to include the Custom option
- Built a full custom editor UI in FalseColorControl: color pickers, min/max inputs, label inputs, add/delete range buttons — all editing immediately updates the LUT in real time

**Tests added**: 22 new tests
- 11 in `FalseColor.test.ts` (FC-200–FC-210): preset list, setCustomPalette behavior, deep copy safety, validation, LUT correctness, legend labels, round-trip switching
- 11 in `FalseColorControl.test.ts` (FALSE-C001–FALSE-C011): button existence, editor visibility, add/delete operations, preset switching, legend integration

**Files changed**:
- `src/ui/components/FalseColor.ts`
- `src/ui/components/FalseColorControl.ts`
- `src/ui/components/FalseColor.test.ts`
- `src/ui/components/FalseColorControl.test.ts`
- `docs/scopes/false-color-zebra.md`

## Issue #483: Safe areas — implemented custom per-zone safe areas with distinct colors

**Root cause**: The `SafeAreasState` only had `titleSafe` and `actionSafe` toggles with a single shared `guideColor`. No custom percentage zones existed. Docs promised features that weren't implemented.

**Fix**:
- Added `customSafeArea` toggle and `customSafeAreaPercentage` (1-99) to `SafeAreasState`
- Added `SAFE_ZONE_COLORS` constant with distinct per-zone colors: white (action), green (title), orange (custom)
- Smart color logic: distinct colors when multiple zones active, user's `guideColor` when only one zone shown
- Custom zone renders with unique dash pattern `[6, 3]` and percentage label
- Wired full UI: checkbox toggle + percentage number input in SafeAreasControl dropdown

**Tests added**: 20 new tests
- 11 in `SafeAreasOverlay.test.ts` (SAFE-400–SAFE-410): custom zone rendering, percentage, toggle, boundaries
- 4 in `SafeAreasOverlay.test.ts` (SAFE-420–SAFE-423): distinct zone color logic
- 5 in `SafeAreasControl.test.ts` (SAFE-U160–SAFE-U164): UI controls, input, active count

**Files changed**:
- `src/ui/components/SafeAreasOverlay.ts`
- `src/ui/components/SafeAreasControl.ts`
- `src/ui/components/SafeAreasOverlay.test.ts`
- `src/ui/components/SafeAreasControl.test.ts`
- `src/core/session/SessionSerializer.issue485.test.ts`
- `docs/advanced/overlays.md`

## Issue #473: Reference Image Manager — wired viewMode, opacity, and wipePosition to UI controls

**Root cause**: `ReferenceManager` already carried `viewMode`, `opacity`, and `wipePosition` state, but the View tab only exposed two actions (capture + binary toggle). The rich comparison modes were unreachable from the UI.

**Fix**:
- Added view mode dropdown in View tab listing all 5 modes (Split H, Split V, Overlay, Side by Side, Toggle)
- Added opacity slider (0-100%) for overlay/toggle modes
- Added wipe position slider (0-100%) for split-h/split-v modes
- Controls auto-show/hide based on active mode
- External state changes (e.g. context menu) sync the UI

**Tests added**: 10 new tests in `buildViewTab.test.ts`
- 3 for view mode dropdown (render, listing, selection)
- 3 for opacity slider (render, callback, conditional visibility)
- 3 for wipe position slider (render, callback, conditional visibility)
- 1 for external state sync

**Files changed**:
- `src/services/tabContent/buildViewTab.ts`
- `src/services/tabContent/buildViewTab.test.ts`
- `docs/compare/advanced-compare.md`

## Issue #481: Timeline — implemented missing-frame position highlighting

**Root cause**: The overlays guide said the timeline highlights missing-frame positions, but Timeline.ts had no missing-frame rendering path at all.

**Fix**:
- Added `drawMissingFrameMarkers()` helper in `timelineRenderHelpers.ts` — draws red vertical lines with semi-transparent background at each missing frame position
- Wired into `Timeline.draw()` — checks if current source is a sequence with `sequenceInfo.missingFrames`, renders before mark lines
- Added `missingFrame` color (`#ff6b6b`) to theme cache, matching MissingFrameOverlay's red
- Correctly converts absolute frame numbers to 1-based timeline indices using startFrame offset

**Tests added**: 11 new tests
- 6 in `timelineRenderHelpers.test.ts` (TRHELP-MF-001–006): basic rendering, empty array, out-of-range, globalAlpha, startFrame conversion, color
- 5 in `Timeline.test.ts` (TML-MF-001–005): integration with sequence sources, video exclusion, empty frames, theme cache, color correctness

**Files changed**:
- `src/ui/components/timelineRenderHelpers.ts`
- `src/ui/components/Timeline.ts`
- `src/ui/components/timelineRenderHelpers.test.ts`
- `src/ui/components/Timeline.test.ts`
- `docs/advanced/overlays.md`

## Issue #505: JXL decoder — implemented color-space metadata extraction for SDR path

**Root cause**: The SDR JXL decoder hardcoded `colorSpace: 'srgb'` and only returned `format`/`container` in metadata. The actual color space from the JXL container or codestream was never parsed for the SDR path.

**Fix**:
- Added `parseJXLColorSpace()` — unified entry point that parses both ISOBMFF container `colr(nclx)` boxes and bare JXL codestream `colour_encoding` headers per ISO 18181-1
- Added `mapCICPToColorSpace()` — maps CICP primaries/transfer codes to human-readable color space strings (srgb, linear, display-p3, rec2020, rec2020-pq, rec2020-hlg, etc.)
- Added `JXLBitReader` class for LSB-first bit reading of JXL codestream headers
- Modified `decodeJXL()` to use detected color space instead of hardcoded 'srgb'; metadata now includes `colorSpace`, `primaries`, and `transfer`
- Exported `parseJXLColorSpace`, `mapCICPToColorSpace`, and `JXLColorSpaceInfo` from public formats API

**Tests added**: 26 new tests in `JXLDecoder.test.ts`
- 11 for `mapCICPToColorSpace` covering all CICP mappings
- 11 for `parseJXLColorSpace` (codestream and ISOBMFF container formats)
- 4 for `decodeJXL` integration (colorSpace in result/metadata, fallback behavior)

**Files changed**:
- `src/formats/JXLDecoder.ts`
- `src/formats/JXLDecoder.test.ts`
- `src/formats/index.ts`
- `docs/guides/file-formats.md`

## Issue #469: OTIO import — implemented gap and transition preservation

**Root cause**: `PlaylistManager.fromOTIO()` used `addClip()` which rebuilt contiguous `globalStartFrame` values, dropping gap spacing. `OTIOParseResult` didn't expose transitions or gaps arrays.

**Fix**:
- Added `transitions` and `gaps` fields to `OTIOParseResult` interface
- Updated `parseOTIO()` to populate these from parsed track data
- Replaced `addClip()` calls in `fromOTIO()` with direct `PlaylistClip` construction using `timelineInFrame + 1` from OTIO, preserving gap spacing
- Fixed `getTotalDuration()` to compute max(globalStartFrame + duration - 1) instead of summing durations
- Single-track fallback now stores `_lastOTIOImportResult` and invokes `markerImporter` callback

**Tests added**: 18 new tests
- 4 in `OTIOParser.test.ts` (OTIO-U027–U030): transitions/gaps arrays in parse results
- 14 in `PlaylistManager.issue469.test.ts` (I469-001–I469-014): gap spacing, duration with gaps, null in gap regions, transitions/gaps/markers in import result, unresolved clips, single-track fallback

**Files changed**:
- `src/utils/media/OTIOParser.ts`
- `src/core/session/PlaylistManager.ts`
- `src/utils/media/OTIOParser.test.ts`
- `src/core/session/PlaylistManager.issue469.test.ts` (new)
- `docs/export/edl-otio.md`

## Issue #491: Waveform docs — documented CPU fallback alongside WebGL primary path

**Root cause**: Docs said "The waveform is computed using WebGL" but the shipped implementation has a full CPU fallback via Canvas 2D API when GPU scopes are unavailable.

**Fix**: Updated docs/scopes/waveform.md to describe the dual rendering architecture — WebGL GPU primary path with CPU Canvas 2D fallback for both standard and HDR float data.

**Tests added**: None (docs-only change)

**Files changed**:
- `docs/scopes/waveform.md`

## Issue #493: Vectorscope docs — documented CPU fallback alongside WebGL primary path

**Root cause**: Docs said "The vectorscope is rendered using WebGL for real-time performance" but the shipped implementation has a complete CPU fallback via `drawCPU()` when GPU scopes are unavailable.

**Fix**: Updated docs/scopes/vectorscope.md — replaced "GPU Acceleration" section with "Rendering Architecture" documenting WebGL primary path, CPU fallback (drawCPU with RGB-to-YCbCr), and conditions that trigger fallback.

**Tests added**: None (docs-only change)

**Files changed**:
- `docs/scopes/vectorscope.md`

## Issue #478: Missing-frame overlays docs — documented all 4 modes and correct visual appearance
## Issue #507: Missing-frame playback docs — updated to match 4-mode reality

**Root cause**: Docs described a single "red X pattern fills the viewer area" behavior, but the shipped app has four modes (Off, Frame, Hold, Black) with the default being Frame (warning icon overlay, not content replacement). Multiple doc files had the same inaccuracy.

**Fix**: Updated three doc files:
- `docs/advanced/overlays.md` — comprehensive rewrite of Missing Frame Indicator section with mode table, overlay appearance description, timeline marker subsection
- `docs/playback/image-sequences.md` — replaced "holds the last available frame" with 4-mode summary + cross-reference
- `docs/guides/file-formats.md` — updated Missing Frame Detection bullets with 4-mode system

**Tests added**: None (docs-only change)

**Files changed**:
- `docs/advanced/overlays.md`
- `docs/playback/image-sequences.md`
- `docs/guides/file-formats.md`

## Issue #517: Sequence guide — fixed blob-URL lifecycle description to match current direct-decode model

**Root cause**: Docs described a blob-URL create/revoke lifecycle for sequence frames, but the shipped loader decodes files directly via `createImageBitmap(frame.file)` with no intermediate blob URLs.

**Fix**: Updated docs/playback/image-sequences.md:
- Replaced "Blob URL lifecycle" with "Direct decode" describing `createImageBitmap` path
- Updated distance-based release to describe `ImageBitmap` handle cleanup
- Updated dispose description; noted `SequenceFrame.url` is vestigial

**Tests added**: None (docs-only change)

**Files changed**:
- `docs/playback/image-sequences.md`

## Issue #325: ShotGrid note publishing sends only plain note text, not annotations or thumbnails

**Root cause**: The `pushNotes` flow in `ShotGridIntegrationBridge` only sent `text` and `frameRange` to `ShotGridBridge.pushNote()`, which serialized only `subject`, `content`, and `frame_range`. No code path read from the annotation store, rendered thumbnails, or uploaded attachments.

**Fix**:
- Added `AnnotationProvider` and `ThumbnailRenderer` interfaces to decouple from paint engine internals
- Extended `ShotGridIntegrationContext` with optional providers for annotations and thumbnails
- Updated `pushNotes` handler to collect annotation summaries across frame ranges with deduplication, render thumbnails from first-frame annotations, and pass both to `pushNote()`
- Extended `ShotGridBridge.pushNote()` to append structured annotation summaries to note content and upload thumbnail blobs via `uploadAttachment()`
- Added `uploadAttachment()` method using ShotGrid REST API v1 upload endpoint with `image` form field
- Added `console.warn` logging for failed uploads (non-fatal)
- Backward compatible: without providers, behavior is identical to before

**Tests added**: 22 new regression tests:
- 15 in `ShotGridIntegrationBridge.issue325.test.ts` (annotation wiring, thumbnails, backward compat, edge cases)
- 7 in `ShotGridBridge.test.ts` (annotation content, attachment upload, error handling)

**Files changed**:
- `src/integrations/ShotGridBridge.ts`
- `src/integrations/ShotGridIntegrationBridge.ts`
- `src/integrations/ShotGridIntegrationBridge.issue325.test.ts` (new)
- `src/integrations/ShotGridBridge.test.ts`
- `docs/advanced/dcc-integration.md`

## Issue #330: ShotGrid note sync flattens local note threads and statuses into plain top-level comments

**Root cause**: The push flow only sent `text` and `frameRange`, ignoring `parentId` and `status`. The pull flow reconstructed notes without reply linkage or status restoration.

**Fix**:
- Added bidirectional status mapping between local `NoteStatus` (`open`/`resolved`/`wontfix`) and ShotGrid codes (`opn`/`clsd`). Note: `wontfix` maps to `clsd` with documented fidelity loss on round-trip.
- Push flow now includes `sg_status_list` in attributes and `reply_to_entity` in relationships
- Push flow topologically sorts notes (parents before children) so ShotGrid IDs are available for reply linkage
- Pull flow restores `parentId` from `reply_to_entity` and `status` from `sg_status_list`
- Pull flow topologically sorts incoming ShotGrid notes to handle out-of-order API responses
- `getNotesForVersion()` now requests `sg_status_list` and `reply_to_entity` fields

**Tests added**: 23 new regression tests in `ShotGridIntegrationBridge.issue330.test.ts` covering status mapping, push/pull threading, topological sort, orphaned replies, backward compatibility, and bridge payload verification.

**Files changed**:
- `src/integrations/ShotGridBridge.ts`
- `src/integrations/ShotGridIntegrationBridge.ts`
- `src/integrations/ShotGridIntegrationBridge.issue330.test.ts` (new)
- `src/integrations/ShotGridIntegrationBridge.test.ts`

## Issue #359: The network-sync guide overstates generic one-click joining from share URLs

**Root cause**: The network-sync documentation described share URL behavior in overly broad terms. It claimed that opening any shareable URL "automatically populates the room code and initiates a join" and described URL-based signaling as enabling "one-click joining without manual code entry." The code already supported auto-join for both room-only and room+pin URLs (via `handleURLBootstrap` calling `joinRoom` unconditionally when a room code is present) and already surfaced errors for malformed WebRTC links. However, the documentation did not distinguish between PIN-protected and unprotected rooms, nor did it mention error handling for malformed links.

**Fix**: Updated `docs/advanced/network-sync.md` to accurately describe the auto-join behavior:
- Clarified that room-only URLs auto-join immediately for unprotected rooms
- Clarified that room+pin URLs auto-join for PIN-protected rooms
- Clarified that room-only URLs for PIN-protected rooms prefill the room code and prompt for manual PIN entry
- Documented that malformed or corrupted share links (both room URLs and WebRTC signaling URLs) display error notifications to the user
- Removed the overstated "one-click joining without manual code entry" claim from the URL-Based Signaling section

**Tests added**: 8 new regression tests (SU-065 through SU-072) in `SessionURLService.test.ts` covering:
- Room-only URL auto-joins without PIN
- Room+PIN URL auto-joins with PIN
- Room code uppercasing for both UI prefill and join call
- No room params results in no auto-join and no error
- Malformed WebRTC token shows user-visible error
- Valid WebRTC offer URL processes correctly
- Unrecognized WebRTC signal type shows malformed error
- PIN-only URL (no room) does not auto-join

**Files changed**:
- `docs/advanced/network-sync.md`
- `src/services/SessionURLService.test.ts`

## Issue #520: Sequence pattern strings documented but not wired to production loader

**Root cause**: The pattern parsers (`parsePatternNotation`, `isSequencePattern`, etc.) existed in `SequenceLoader.ts` but had no production callers. The core loading paths could not accept pattern strings like `shot.####.exr`, `frame.%04d.exr`, or `render.@@@@.exr`.

**Fix**:
- Wired `isSequencePattern()` check into `Session.loadSourceFromUrl()` before URL parsing, with a `looksLikeUrl` guard to prevent false positives on URL fragments
- Added `loadSequenceFromPatternString()` to both `Session` and `SessionMedia` with display name derivation
- Added `addSourceFromPattern()` to the public `MediaAPI` with configurable frame range and FPS
- Updated `docs/playback/image-sequences.md` with programmatic API examples

**Tests added**: 33 new regression tests:
- 20 in `SequenceLoader.test.ts` (parsing, detection, generation, cross-notation conversion, integration)
- 13 in `Session.loadSourceFromUrl.test.ts` (pattern routing, false positive prevention, name derivation)

**Files changed**:
- `src/utils/media/SequenceLoader.ts`
- `src/core/session/Session.ts`
- `src/core/session/SessionMedia.ts`
- `src/api/MediaAPI.ts`
- `src/utils/media/SequenceLoader.test.ts`
- `src/core/session/Session.loadSourceFromUrl.test.ts` (new)
- `docs/playback/image-sequences.md`

## Issue #525: DCC `loadMedia` protocol advertises "file path or URL," but browser-side loader forwards raw paths

**Root cause**: `AppDCCWiring` forwarded the `loadMedia.path` string directly to session loaders without validation. Raw filesystem paths (e.g., `/mnt/renders/shot.exr`) were assigned to `img.src`/`video.src` where they silently failed in the browser sandbox.

**Fix**:
- Added `validateMediaPath()` in `AppDCCWiring.ts` that validates paths before forwarding to session loaders
- Accepted schemes: `http:`, `https:`, `blob:`, `data:`, `file:`; protocol-relative URLs upgraded to `https:`
- Rejected with actionable errors: empty strings, Unix paths, Windows drive paths, UNC paths, unsupported schemes
- Invalid paths send `INVALID_MEDIA_PATH` error back to DCC tool via `sendError()`
- Updated `LoadMediaMessage` JSDoc in `DCCBridge.ts` documenting supported URL schemes
- Added "Media Path Requirements" section to `docs/advanced/dcc-integration.md`
- Updated 8 existing tests in `AppWiringFixes.test.ts` to use valid HTTP URLs

**Tests added**: 20 new regression tests in `AppDCCWiring.test.ts` (DCCP-001 through DCCP-020): 15 unit tests for `validateMediaPath()` + 5 integration tests for the full loadMedia handler.

**Files changed**:
- `src/AppDCCWiring.ts`
- `src/integrations/DCCBridge.ts`
- `src/AppDCCWiring.test.ts`
- `src/AppWiringFixes.test.ts`
- `docs/advanced/dcc-integration.md`

## Issue #528: Sequence representations cannot round-trip through serialization

**Root cause**: `serializeRepresentation()` correctly strips non-serializable `File` objects, but `SequenceRepresentationLoader.load()` only supported loading from `File[]` objects — so deserialized representations always threw "no files provided."

**Fix**:
- Added URL/pattern-based loading path to `SequenceRepresentationLoader`: when `files` are absent but `pattern` and `frameRange` are present, uses `createSequenceInfoFromPattern()` to reconstruct the sequence from URLs
- After file-based load, auto-populates `pattern` and `frameRange` on loaderConfig (with no-overwrite guards) so future serialization captures them
- `pattern` and `frameRange` are plain serializable fields that survive `serializeRepresentation()` stripping

**Tests added**: 13 new regression tests in `SequenceRepresentationLoader.test.ts` covering file-based loading, pattern auto-population, pattern-based loading, error cases, serialization preservation, and full round-trip.

**Files changed**:
- `src/core/session/loaders/SequenceRepresentationLoader.ts`
- `src/core/session/loaders/SequenceRepresentationLoader.test.ts` (new)
- `src/core/session/loaders/RepresentationLoaderFactory.test.ts`

## Issue #530: Non-sequence file, movie, and proxy representations cannot round-trip through serialization

**Root cause**: Both `FileRepresentationLoader` and `VideoRepresentationLoader` already had URL fallback loading paths, but never populated `config.url` after file-based loading. When `serializeRepresentation()` stripped the `File` objects, the restored config had neither `file` nor `url`, causing "no file provided" errors.

**Fix**:
- After file-based loading, both loaders now call `URL.createObjectURL(file)` and store the result in `config.url` (with no-overwrite guard)
- The existing URL fallback paths then handle restoration from serialized state
- Minimal 3-line change per loader, following the same pattern as #528

**Tests added**: 22 new regression tests:
- 10 in `FileRepresentationLoader.test.ts` (file loading, URL population, URL loading, error cases, round-trip)
- 12 in `VideoRepresentationLoader.test.ts` (same coverage + video-specific: fps, proxy kind, duration)

**Files changed**:
- `src/core/session/loaders/FileRepresentationLoader.ts`
- `src/core/session/loaders/VideoRepresentationLoader.ts`
- `src/core/session/loaders/FileRepresentationLoader.test.ts` (new)
- `src/core/session/loaders/VideoRepresentationLoader.test.ts` (new)

## Issue #535: Sequence representation shim path discards sequence metadata

**Root cause**: `applyRepresentationShim` unconditionally cleared `sequenceInfo`, `sequenceFrames`, and `sequenceFrameMap` on the source. For `SequenceSourceNodeWrapper` nodes, it only copied `getElement(1)` and set `type = 'sequence'`, discarding the metadata that frame navigation, preloading, and disposal depend on.

**Fix**:
- Added `instanceof SequenceSourceNodeWrapper` branch in `applyRepresentationShim` that preserves `sequenceInfo`, `sequenceFrames`, and builds `sequenceFrameMap` via `buildFrameNumberMap()`
- Added `sequenceFrameMap = undefined` to the cleanup block to prevent stale references
- Duration/fps/out-point updates already handled by generic code above the branch

**Tests added**: 9 new regression tests (SM-100 through SM-108) in `SessionMedia.test.ts` covering metadata preservation, frame map construction, type setting, element extraction, duration/fps propagation, host timeline updates, backward compatibility, and cleanup on reset.

**Files changed**:
- `src/core/session/SessionMedia.ts`
- `src/core/session/SessionMedia.test.ts`

## Issue #549: URL/session sharing has no representation awareness

**Root cause**: `SessionURLService.captureSessionURLState()` only stored source index, sourceUrl, A/B indices, frame, transform, wipe, and OCIO state. No path existed to capture or restore active representation IDs or configs.

**Fix**:
- Added `RepresentationURLState` interface for compact, serializable per-source representation state
- Extended `captureSessionURLState()` to iterate sources, capture active representation data (stripping non-serializable File fields)
- Extended `applySessionURLState()` to restore representations via `addRepresentationToSource` + `activateRepresentation` with per-rep error handling
- Extended `URLSession` interface with 3 optional methods for representation access
- Extended `SessionURLManager` compact encoding with `reps` field and validation
- Fully backward compatible: URLs without representation data still work

**Tests added**: 11 new regression tests (SU-073 through SU-083) covering capture with/without reps, apply/restore, graceful degradation, full round-trip, multi-source, File stripping, and null handling.

**Files changed**:
- `src/services/SessionURLService.ts`
- `src/core/session/SessionURLManager.ts`
- `src/services/SessionURLService.test.ts`

## Issue #563: API reference pinned to old GitHub commit

**Root cause**: `docs/api/index.md` had all 8 "Defined in" source links hardcoded to a specific GitHub blob commit hash. As the repo evolved, these links pointed to stale code.

**Fix**:
- Replaced all 8 GitHub blob URLs with relative paths (`../../src/<path>#L<line>`) that always resolve to the current source
- Added `sourceLinkTemplate: "../../{path}#L{line}"` to `typedoc.json` so future `pnpm docs:api` regenerations produce relative links

**Tests added**: 4 regression tests in `docs-api-links.test.ts` verifying: no hardcoded commit hashes, all links are relative, all referenced source files exist on disk, and TypeDoc config uses relative template.

**Files changed**:
- `docs/api/index.md`
- `typedoc.json`
- `src/docs-api-links.test.ts` (new)

## Issue #454: Self-hosting docs present static hosting as sufficient without mentioning signaling infrastructure

**Root cause**: The FAQ and installation guide described the app as purely static-hosted without mentioning that collaborative review requires a WebSocket signaling server. Self-hosters could deploy successfully but be surprised when collaboration didn't work.

**Fix** (documentation-only):
- FAQ: Expanded "Can I self-host?" to distinguish static core viewer from collaboration requiring signaling server
- Installation guide: Added caveat to deployment section, expanded env var documentation for `VITE_NETWORK_SIGNALING_SERVERS`/TURN credentials, added dedicated "Collaboration and Signaling" section explaining server responsibilities, default URL, and serverless P2P fallback

**Tests added**: 10 regression tests in `docs-collaboration-signaling.test.ts` verifying FAQ and installation guide mention signaling requirements, env vars, default URL, WebSocket/WebRTC details, and preserve static-files claims.

**Files changed**:
- `docs/reference/faq.md`
- `docs/getting-started/installation.md`
- `src/docs-collaboration-signaling.test.ts` (new)

## Issue #460: The browser-support docs present External Presentation as a working BroadcastChannel feature, but the shipped feature is already broken at runtime

**Root cause**: The browser-requirements page, browser-compatibility matrix, review-workflow guide, and UI overview all described External Presentation as if it fully "synchronizes frame, playback, and color state" via BroadcastChannel. In reality, the shipped `ExternalPresentation` component only displays text/metadata overlays (frame number, playback state, color settings) — it does not render the actual viewer image. The presentation window contains a canvas element but has no WebGL context, no shader pipeline, and no image rendering code. The real limitation is the feature itself (issue #29), not browser API availability.

**Fix**: Updated all four documentation files to accurately describe External Presentation as providing text-only status information. Removed claims of full synchronization. Added explicit notes that the presentation window does not render the actual viewer image. Added references to issue #29 for the missing full viewer mirroring. Updated the browser-compatibility matrix to indicate the feature is partial/text-only. Updated `ExternalPresentation.ts` JSDoc to document the text-only limitation. Updated `README.md` with corrected feature description.

**Tests added**: 25 regression tests in `ExternalPresentation.docs.test.ts` covering documentation content accuracy (browser-requirements, review-workflow, ui-overview, browser-compatibility) and runtime behavior verification (BroadcastChannel usage, text-only presentation HTML, no WebGL/image rendering, JSDoc accuracy).

**Files changed**:
- `docs/getting-started/browser-requirements.md`
- `docs/reference/browser-compatibility.md`
- `docs/advanced/review-workflow.md`
- `docs/getting-started/ui-overview.md`
- `README.md`
- `src/ui/components/ExternalPresentation.ts`
- `src/ui/components/ExternalPresentation.docs.test.ts` (new)

## Issue #462: The UI overview says all interactive controls are semantic and properly labeled, but the shipped UI still has mouse-only/non-semantic interactions

**Root cause**: The docs claimed "All interactive controls use semantic HTML elements with appropriate ARIA labels and roles" but PixelProbe value rows use divs with ARIA roles (not semantic buttons), CollapsibleSection accordion headers use divs (not buttons), and history items are mouse-only with no keyboard support or ARIA roles.

**Fix**: Rewrote the Accessibility section in `ui-overview.md` to honestly describe what IS accessible and acknowledge known gaps. References issues #65 and #75.

**Tests added**: 17 regression tests in `src/ui/accessibility-docs-accuracy.test.ts`.

**Files changed**:
- `docs/getting-started/ui-overview.md`
- `src/ui/accessibility-docs-accuracy.test.ts` (new)

## Issue #472: The advanced-compare docs present Quad View as a shipped feature, but the live UI itself marks it as preview-only and unwired

**Root cause**: The advanced-compare documentation described Quad View in present tense as a working comparison mode where four quadrants each display a different source and stay in sync during playback. However, the shipped CompareControl UI labels Quad View with a "preview" badge and an explicit tooltip saying it is "not yet connected to the viewer rendering pipeline." Production view wiring (AppViewWiring) only subscribes to wipe, A/B, difference matte, and blend-mode events; quad-view changes only produce a warning log.

**Fix**: Rewrote the Quad View section in `advanced-compare.md` with a (Preview) qualifier, a status note clarifying it is not yet connected to the rendering pipeline, future tense throughout, and a workflow annotation. Updated the intro paragraph to signal preview status early so readers know before reaching the Quad View details.

**Tests added**: 12 regression tests in `src/issue472-quad-view-preview.test.ts` covering UI badge presence, wiring behavior (warning-only for quad-view events), and documentation accuracy (preview qualifier, future tense, status note).

**Files changed**:
- `docs/compare/advanced-compare.md`
- `src/issue472-quad-view-preview.test.ts` (new)

## Issue #475: The advanced-compare docs say comparison annotations follow the underlying source, but production still keys them to the active A/B slot

**Root cause**: Docs claimed annotations are "tied to the source they were drawn on" but production routes annotation display via `session.currentAB` (slot label `'A'`/`'B'`), not source identity. `ABCompareManager` only tracks slot state. A contradictory source comment in `LayoutOrchestrator` also said "follow the source — not the slot."

**Fix**: Rewrote the annotations section in `advanced-compare.md` to accurately describe slot-based annotation behavior. Fixed the contradictory comment in `LayoutOrchestrator.ts` to distinguish provenance recording (`sourceIndex`) from display routing (slot-based).

**Tests added**: 11 regression tests in `src/services/LayoutOrchestrator.issue475.test.ts`.

**Files changed**:
- `docs/compare/advanced-compare.md`
- `src/services/LayoutOrchestrator.ts`
- `src/services/LayoutOrchestrator.issue475.test.ts` (new)

## Issue #494: The gamut-diagram docs describe a target-gamut compliance tool, but the shipped diagram only overlays scatter against fixed input/working/display triangles

**Root cause**: Docs described a target-gamut compliance tool with inside/outside classification, clip/compress gamut mapping modes, and delivery-spec verification. The shipped GamutDiagram only draws pixel chromaticity scatter over three gamut triangles (input/working/display) with no target-gamut selection, compliance classification, or out-of-gamut marking.

**Fix**: Rewrote `docs/scopes/gamut-diagram.md` to accurately describe the scatter+triangles visualization. Removed all compliance/target-gamut language. Documented the three color space roles and their visual styles. Added explicit note that there is no target-gamut selector or compliance classification.

**Tests added**: 19 regression tests in `src/ui/components/GamutDiagram.issue494.test.ts`.

**Files changed**:
- `docs/scopes/gamut-diagram.md`

## Issue #497: The browser-compatibility guide overstates mobile support as "touch-optimized" even though parts of the shipped UI still depend on hover-only or non-touch interaction models

**Root cause**: Docs marked iOS Safari and Android Chrome as "Functional (touch-optimized)" but VolumeControl uses hover-only pointerenter/pointerleave to expose its slider (issue #116), and VirtualSliderController explicitly excludes pointerType === 'touch'.

**Fix**: Changed mobile status to "Functional with limitations (desktop-optimized)". Documented specific touch gaps (volume control hover dependency, virtual slider exclusion, keyboard shortcuts). Added Known Issues entries and cross-reference from browser-requirements.md.

**Tests added**: 6 behavioral tests in `src/ui/components/issue497-touch-limitations.test.ts`, 7 doc tests in `src/docs-mobile-touch-limitations.test.ts`.

**Files changed**:
- `docs/reference/browser-compatibility.md`
- `docs/getting-started/browser-requirements.md`
- `src/ui/components/issue497-touch-limitations.test.ts` (new)
- `src/docs-mobile-touch-limitations.test.ts` (new)

## Issue #499: The format docs overstate GIF and animated WebP support as if the app treated them like real animated media, but the shipped loader still models them as single-frame image sources

**Root cause**: Docs advertised "Animated GIF support" and described GIF/WebP as supporting "animation", but the shipped loader classifies both as plain image formats (not video/timeline media) and creates MediaSource entries with type: 'image' and hardcoded duration: 1.

**Fix**: Corrected GIF and WebP entries in both `docs/reference/file-formats.md` and `docs/guides/file-formats.md` to state "loaded as single-frame still (animated playback not supported)". Used consistent parenthetical punctuation.

**Tests added**: 14 tests in `src/utils/media/SupportedMediaFormats.issue499.test.ts`, 4 tests in `src/core/session/SessionMedia.issue499.test.ts`.

**Files changed**:
- `docs/reference/file-formats.md`
- `docs/guides/file-formats.md`
- `src/utils/media/SupportedMediaFormats.issue499.test.ts` (new)
- `src/core/session/SessionMedia.issue499.test.ts` (new)

## Issue #500: The file-format guide says browser-native images are handled at `Session.loadImage()` level, but real local-file opens route through `FileSourceNode` first

**Root cause**: Docs claimed browser-native formats are "handled at the `Session.loadImage()` level using the browser's `<img>` element, bypassing the `DecoderRegistry` entirely" but the real local-file path routes through `SessionMedia.loadImageFile()` → `FileSourceNode.loadFile()` with format-specific branching before falling through to standard image loading. `Session.loadImage()` is only used for the URL/HTMLImageElement path.

**Fix**: Rewrote the image loading architecture section in `docs/guides/file-formats.md` to accurately describe both entry points: local files through `FileSourceNode` and URL/HTMLImageElement through `loadImage()`.

**Tests added**: 6 behavioral tests in `src/core/session/SessionMedia.issue500.test.ts`, 4 doc tests in `src/docs-image-loading-architecture.test.ts`.

**Files changed**:
- `docs/guides/file-formats.md`
- `src/core/session/SessionMedia.issue500.test.ts` (new)
- `src/docs-image-loading-architecture.test.ts` (new)
- `src/ui/components/GamutDiagram.issue494.test.ts` (new)

## Issue #503: The file-format guide says all image decoding yields Float32Array RGBA data, but standard browser-native image loads still stay as HTMLImageElement sources

**Root cause**: Docs claimed "All image decoding produces Float32Array pixel data in RGBA layout" but standard browser-native images (PNG, JPEG, WebP, GIF, BMP, SVG, etc.) are loaded via HTMLImageElement and never converted to Float32Array. Only decoder-backed formats (EXR, DPX, Cineon, Float TIFF, JPEG gainmap HDR, etc.) produce Float32Array/IPImage output.

**Fix**: Rewrote the decode output section in `docs/guides/file-formats.md` to describe the dual-path architecture. Documented that browser-native formats stay as HTMLImageElement at load time, and are converted to uint8 IPImage (not float32) when flowing through `process()`. Clarified RAW preview hybrid nature. Added note to decoder registry section.

**Tests added**: 12 regression tests in `src/nodes/sources/FileSourceNode.issue503.test.ts`.

**Files changed**:
- `docs/guides/file-formats.md`
- `src/nodes/sources/FileSourceNode.issue503.test.ts` (new)

## Issue #504: The plain-AVIF docs promise a WASM fallback, but the shipped AVIF path is browser-native only

**Root cause**: Docs claimed plain AVIF uses "Browser-native decode via `createImageBitmap()` with WASM fallback (`avif.ts`)" but `avif.ts` only implements `createImageBitmap()` with no WASM decoder. `FileSourceNode`'s AVIF path uses blob URL + `Image` element, also with no WASM fallback. Browsers without native AVIF support cannot decode plain AVIF files.

**Fix**: Updated the plain AVIF section in `docs/guides/file-formats.md` to state "Browser-native only" and note that no alternate decoder is provided. Changed comparison table from "Native/WASM" to "Native" for AVIF.

**Tests added**: 13 regression tests in `src/formats/avif-browser-native-only.test.ts`.

**Files changed**:
- `docs/guides/file-formats.md`
- `src/formats/avif-browser-native-only.test.ts` (new)

## Issue VN-4/VN-5: `pnpm lint` fails with 35 errors across 15 files

**Root cause**: Recent commits introduced duplicate imports (same module imported on multiple lines), missing braces on `if` statements, a `let` that should be `const`, a constant ternary expression, and a string throw literal — all violating the project's ESLint rules.

**Fix**:
- Consolidated 30 duplicate import statements across 13 files (merging symbols from identical module paths)
- Added missing braces in `shaderMathToneMapping.test.ts` and `ClippingOverlay.ts`
- Changed `let outG` to `const outG` in `shaderMathReference.ts` (never reassigned)
- Simplified constant expression `(2 + 2) % 2 === 0 ? 50 : 200` to `50` in `ViewerEffects.test.ts`
- Added scoped `eslint-disable` for intentional string throw in `AppPersistenceManager.issue437.test.ts`

**Tests added**: No new tests needed — all changes are cosmetic lint fixes with no behavioral impact. Verified 247 tests across affected files still pass.

**Files changed**:
- `src/core/session/SessionSerializer.ts`
- `src/core/session/SessionSerializer.test.ts` + 8 issue-specific test files
- `src/cache/FrameCacheControllerIntegration.test.ts`
- `src/ui/components/WipeManager.ts`
- `src/render/__tests__/shaderMathReference.ts`
- `src/render/__tests__/shaderMathToneMapping.test.ts`
- `src/ui/components/ClippingOverlay.ts`
- `src/ui/components/ViewerEffects.test.ts`
- `src/AppPersistenceManager.issue437.test.ts`

## Issue VN-1: `G` key on QC tab opens goto-frame instead of gamut diagram (regression of #1-3)

**Root cause**: The tab-to-context map in `App.ts` mapped the QC tab to `'viewer'` context instead of `'panel'`. The `ContextualKeyboardManager.resolve()` found no `'viewer'`-context binding for `KeyG`, fell back to the `'global'` binding (`navigation.gotoFrame`), and the `panel.gamutDiagram` binding (registered under `'panel'` context) was never matched. Same issue affected `H` and `W` keys (histogram, waveform) on the QC tab.

**Fix**:
- Changed `qc: 'viewer'` to `qc: 'panel'` in the tab-to-context map
- Extracted the inline context map to an exported `TAB_CONTEXT_MAP` constant for testability
- Added missing contextual registrations for `KeyH` (fitToHeight/histogram) and `KeyW` (fitToWidth/waveform)

**Tests added**: 12 new regression tests:
- 5 `TABCTX` tests verifying all tab-to-context mappings including QC→panel
- 7 updated `CKM` tests importing production `TAB_CONTEXT_MAP` and verifying G/H/W resolve correctly on QC vs View tabs

**Files changed**:
- `src/App.ts`
- `src/AppKeyboardHandler.test.ts`
- `src/utils/input/ContextualKeyboardManager.test.ts`

## Issue VN-2: `Shift+R` / `Shift+B` / `Shift+N` don't activate red/blue/none channel selection

**Root cause**: Channel shortcuts (`channel.red`, `channel.blue`, `channel.none`) were registered with `'viewer'` context (View tab only), while their conflicting actions (`transform.rotateLeft`, `view.cycleBackgroundPattern`, `network.togglePanel`) were registered as `'global'`. Since `ContextualKeyboardManager.resolve()` falls back to global when no context match is found, the conflicting global actions always won on non-View tabs. `Shift+G` and `Shift+A` worked because they had no conflicting bindings.

**Fix**:
- Swapped context assignments: channel shortcuts are now global (work everywhere), conflicting actions are context-specific (only on their relevant tabs: transform, viewer, panel)
- Updated `KeyBindings.ts` context annotations to match
- Added conflicting actions to `CONTEXTUAL_DEFAULTS` set to prevent direct registration

**Tests added**: 5 new regression tests (KW-070 through KW-074) verifying channel shortcuts work from color, effects, and QC tabs, plus updates to 15+ existing tests.

**Files changed**:
- `src/App.ts`
- `src/AppKeyboardHandler.ts`
- `src/utils/input/KeyBindings.ts`
- `src/KeyboardWiring.test.ts`
- `src/utils/input/ContextualKeyboardManager.test.ts`
- `src/__e2e__/ActiveContextManager.e2e.test.ts`

## Issue VN-3: `Shift+L` on Color tab opens LUT pipeline panel instead of switching to luminance

**Root cause**: Multi-layered wiring failure: (1) `channel.luminance` had a handler but no key binding in `DEFAULT_KEY_BINDINGS`, (2) `lut.togglePanel` had a binding but no handler, (3) the `channel.luminance` handler had a workaround that checked `tabBar.activeTab === 'color'` and toggled LUT instead, mixing two unrelated concerns, (4) the Color tab had no entry in `TAB_CONTEXT_MAP`, falling back to `'global'`.

**Fix**:
- Added `'color'` to the `BindingContext` type union and `color: 'color'` to `TAB_CONTEXT_MAP`
- Added `channel.luminance` binding with `Shift+L` as global
- Added `lut.togglePanel` handler and registered it under `'color'` context
- Simplified `channel.luminance` handler to always select luminance (removed LUT conditional)
- Added both actions to `CONTEXTUAL_DEFAULTS` set

**Tests added**: CKM-017 and CKM-018 verifying Shift+L resolution per context, SCOPE-REG07b regression test, updated TABCTX and KeyboardActionMap tests.

**Files changed**:
- `src/utils/input/ActiveContextManager.ts`
- `src/App.ts`
- `src/utils/input/KeyBindings.ts`
- `src/AppKeyboardHandler.ts`
- `src/services/KeyboardActionMap.ts`
- `src/AppKeyboardHandler.test.ts`
- `src/services/KeyboardActionMap.test.ts`
- `src/utils/input/ContextualKeyboardManager.test.ts`
- `src/KeyboardWiring.test.ts`

## Issue #526: Image-sequences guide presents fixed caching policies that don't match the live runtime

**Root cause**: The documentation described a single fixed caching policy (5-frame preload, 20-frame retention), but the runtime actually uses two different caching paths with different policies depending on media type: the direct session path (SessionMedia) and the node-graph path (FramePreloadManager).

**Fix**:
- Replaced the single "Memory Management" section with three subsections: Direct Session Path, Node-Graph Path, and "Which Path Is Used?" table
- Direct session path: 10-frame initial preload, 5-frame symmetric per-frame preload, 20-frame retention
- Node-graph path: 100-frame LRU cache, 30-ahead/5-behind preloading, 10-frame scrub window, 3 concurrent requests
- Table mapping media types to their caching path

**Tests added**: 11 regression tests:
- 6 in `FramePreloadManager.test.ts` (FPM-053–058) asserting `DEFAULT_PRELOAD_CONFIG` values
- 2 in `SequenceLoader.test.ts` (SLD-600-001/002) asserting function default parameters
- 3 in `SessionMedia.test.ts` (SM-128–130) asserting call-site values (10, 5, 20)

**Files changed**:
- `docs/playback/image-sequences.md`
- `src/utils/media/FramePreloadManager.test.ts`
- `src/utils/media/SequenceLoader.test.ts`
- `src/core/session/SessionMedia.test.ts`

## Issue: HIGH-01 — No WebGL context loss recovery in Renderer

**Root cause**: The main-thread `Renderer` had no `webglcontextlost`/`webglcontextrestored` event listeners. When the browser reclaimed GPU resources, the WebGL context was lost silently with no recovery path, leaving the viewer in a permanently broken state.

**Fix**:
- Added `webglcontextlost` and `webglcontextrestored` event listeners in `initialize()`, removed in `dispose()`
- `webglcontextlost` handler calls `event.preventDefault()` (required by spec), sets `_contextLost` flag
- `webglcontextrestored` handler calls `reinitializeAfterContextRestore()` which nullifies all 21+ stale GL resources (textures, FBOs, PBOs, VAO, VBO, shader, fences, extensions), then re-creates shaders and geometry
- Added `_contextLost` guard to all 12 GL-calling methods (renderImage, renderTiledImages, renderSDRFrame, renderForScopes, renderImageToFloat, renderImageToFloatAsync, renderImageToFloatAsyncForScopes, readPixelFloat, ensureImageTexture, clear, resize, setViewport)
- Added `gl.isTexture()` checks to detect stale `IPImage.texture` handles after restore, forcing re-upload
- Exposed `isContextLost()` public method

**Tests added**: 19 regression tests in `src/render/Renderer.contextLoss.test.ts` covering flag management, preventDefault, all render no-ops during loss, GPU state reinit on restore, extension re-check, multiple loss/restore cycles, dispose cleanup, post-dispose immunity, stale texture re-upload.

**Files changed**:
- `src/render/Renderer.ts`
- `src/render/Renderer.contextLoss.test.ts` (new)
- `test/mocks.ts`

## Issue: MED-15 — LensDistortion edge pixels opaque black instead of transparent

**Root cause**: Out-of-bounds pixels from lens distortion were written as `[0,0,0,255]` (opaque black) instead of `[0,0,0,0]` (transparent). Additionally, boundary pixels (where bilinear neighbors straddle the image edge) were treated as fully OOB, creating a 1-pixel hard transparent border.

**Fix**:
- Changed OOB pixel alpha from 255 to 0 (line 300 → `[0,0,0,0]`)
- Added boundary interpolation path: when source coordinates are partially in-bounds, each bilinear neighbor is bounds-checked individually (OOB neighbors contribute 0 for all channels including alpha), producing a smooth alpha fade at edges
- Three-tier sampling: fast path (all 4 neighbors in-bounds) → boundary path (partial overlap) → fully OOB (`[0,0,0,0]`)
- Consistent with PerspectiveCorrection.ts pattern

**Tests added**: 7 tests (LENS-007 updated, LENS-013 through LENS-018 new) covering: OOB corners transparent, source alpha preservation, scale-only OOB, no old bug pattern under extreme distortion, boundary intermediate alpha, smooth alpha transition from center to edge.

**Files changed**:
- `src/transform/LensDistortion.ts`
- `src/transform/LensDistortion.test.ts`

## Issue: MED-53 — ColorWheels not wired through AppColorWiring

**Root cause**: ColorWheels `stateChanged` was wired directly in `Viewer.ts`, bypassing `AppColorWiring`'s persistence/history mechanisms. ColorWheels state was not serialized to session, not tracked in undo/redo history, and not restored on session load/auto-save recovery.

**Fix**:
- Wired ColorWheels through `AppColorWiring` following the same pattern as color adjustments (temperature, tint, saturation, etc.)
- Removed direct wiring in `Viewer.ts`, added `onColorWheelsChanged()` public method for rendering updates
- Added `colorWheels` field to `SessionState`, serialized/deserialized in `SessionSerializer`
- Added ColorWheels restore in `AppPersistenceManager.syncControlsFromState()`
- Implemented debounced history recording (500ms) with undo/redo support
- Timer cleared in `App.dispose()` to prevent memory leaks

**Tests added**: 10 new tests (CW-CW-001 through CW-CW-010) covering: event forwarding, side effects, initial state, debounce lifecycle, history recording, undo, redo, no-op skip, post-dispose silence, timer cleanup on dispose. Also updated SessionSerializer mock.

**Files changed**:
- `src/AppColorWiring.ts`
- `src/AppColorWiring.test.ts`
- `src/ui/components/Viewer.ts`
- `src/core/session/SessionState.ts`
- `src/core/session/SessionSerializer.ts`
- `src/core/session/SessionSerializer.test.ts`
- `src/AppPersistenceManager.ts`
- `src/App.ts`

## Issue: MED-17 — AppNetworkBridge media transfer timeout missing

**Root cause**: `incomingMediaTransfers` entries were created on offer and removed on completion, but had no timeout. If a sender disconnected mid-transfer, accumulated chunk data leaked indefinitely until `dispose()`.

**Fix**:
- Added `MEDIA_TRANSFER_TIMEOUT_MS` (30s) idle timeout for incoming media transfers
- Timeout starts on offer acceptance, resets on each chunk received, clears on completion
- Timeout callback cleans up transfer entry, pending state, and logs a warning
- `dispose()` clears all pending timeouts
- Race conditions verified safe: single-threaded JS + idempotent cleanup in `finally` blocks

**Tests added**: 6 regression tests (ANB-200 through ANB-205) covering: timeout fire and cleanup, reset on chunk, clear on completion, dispose cleanup, map emptiness after timeout, warning logging.

**Files changed**:
- `src/AppNetworkBridge.ts`
- `src/AppNetworkBridge.test.ts`

## Issue: MED-47 — Starvation pause indistinguishable from user pause

**Root cause**: When frame starvation caused playback to pause, only `playbackChanged: false` was emitted — indistinguishable from a user-initiated pause. No starvation-specific event or state existed.

**Fix**:
- Added `PauseReason` type (`'user' | 'starvation'`) and `PlaybackStarvedEvent` interface with `reason`, `frame`, `consecutiveStarvations` payload
- Added `_isStarved` flag, `isStarved` getter, and `pauseReason` getter to PlaybackEngine
- Emits new `playbackStarved` event on starvation pause (after `pause()`, preserving backward compat)
- Captured `consecutiveStarvations` before `resetStarvation()` call to avoid zero-count in event payload
- Forwarded event through SessionPlayback → Session for consumer access
- Exposed `isStarved` and `pauseReason` proxy getters on SessionPlayback and Session
- State cleared on play(), manual pause(), and dispose()

**Tests added**: 16 new tests — 11 in PlaybackEngine (PE-170 through PE-180) + 5 in Session (SES-STARV-001 through SES-STARV-005) covering: defaults, manual vs starvation pause, event payload, state lifecycle, forwarding, proxy getters.

**Files changed**:
- `src/core/session/PlaybackEngine.ts`
- `src/core/session/PlaybackEngine.test.ts`
- `src/core/session/SessionPlayback.ts`
- `src/core/session/Session.ts`
- `src/core/session/SessionTypes.ts`
- `src/core/session/Session.playback.test.ts`

## Issue: MED-01 — Scissor test state not fully restored in renderTiledImages

**Root cause**: `renderTiledImages()` enabled `gl.SCISSOR_TEST` unconditionally and always disabled it afterward, without checking or restoring the prior state. If scissor test was already enabled by the caller, it was incorrectly disabled. The scissor rect was also modified without save/restore.

**Fix**:
- Save `gl.isEnabled(gl.SCISSOR_TEST)` and `gl.getParameter(gl.SCISSOR_BOX)` before mutations
- Restore both in a `finally` block: only disable scissor test if it was previously disabled; always restore scissor rect and viewport
- Follows the same save/restore pattern already used for viewport

**Tests added**: 4 regression tests (MED-01-A through MED-01-D) covering: scissor disabled restore, scissor enabled preserve, scissor rect restore, viewport restore.

**Files changed**:
- `src/render/Renderer.ts`
- `src/render/Renderer.test.ts`
- `test/mocks.ts`

## Issue: MED-08 — StackGroupNode opacity clamping bypassed via direct property set

**Root cause**: `setLayerSettings()` clamped opacity to [0,1], but `properties.setValue('layerOpacities', ...)` bypassed the clamping. Direct property writes (e.g., via deserialization, undo/redo) could introduce unclamped values.

**Fix**:
- Added optional `transform` callback to the `Property` system (`PropertyInfo<T>`) — applied in the setter before equality check and min/max clamping
- Added `transform` to `layerOpacities` property definition that clamps each element to [0,1] and handles non-finite values (NaN, Infinity → 0)
- Preserved existing clamping in `setLayerSettings()` and `setLayerOpacities()` as defense-in-depth

**Tests added**: 9 regression tests covering: values > 1, values < 0, normal pass-through, NaN, Infinity/-Infinity, defense-in-depth via setLayerSettings/setLayerOpacities, mixed values, empty array.

**Files changed**:
- `src/core/graph/Property.ts`
- `src/nodes/groups/StackGroupNode.ts`
- `src/nodes/groups/StackGroupNode.test.ts`

## Issue: MED-43 — renderWorker protocol version mismatch only warns

**Root cause**: When the main thread sent a message with an incompatible protocol version, the worker only logged a `console.warn` and continued processing. Incompatible message formats could cause confusing runtime errors.

**Fix**:
- Changed protocol mismatch from `warn + continue` to `error + send error response + early return`
- Added `ProtocolMismatchResult` type to `RenderWorkerResult` union with `expectedVersion`, `actualVersion`, and `error` fields
- Backward compatibility preserved: missing `protocolVersion` (older main threads) still allows processing
- Refactored `onmessage` to named `handleMessage` function for testability

**Tests added**: 5 regression tests (RW-032 through RW-036) covering: matching version allows processing, mismatch rejects, missing version backward compat, error payload contents, version stamping on response.

**Files changed**:
- `src/workers/renderWorker.worker.ts`
- `src/render/renderWorker.messages.ts`
- `src/workers/renderWorker.worker.test.ts`

## Issue: MED-48 — Temperature/tint adjustments produce unclamped intermediates

**Root cause**: `applyTemperature()` added/subtracted from color channels without clamping. Negative values (physically meaningless) propagated to downstream stages (contrast, saturation, vibrance), producing incorrect colors. Values > 1.0 are valid for HDR and must be preserved.

**Fix**:
- Added `max(color, 0.0)` clamp at the return of `applyTemperature()` across all 5 backends:
  - WebGL2 GLSL (`viewer.frag.glsl`)
  - WebGPU WGSL (`primary_grade.wgsl`, `common.wgsl`)
  - CPU reference (`shaderMathReference.ts`)
  - LUT bake (`CacheLUTNode.ts`)
- Also fixed pre-existing CacheLUTNode coefficient mismatch: tint cross-channel effects on R and B channels were missing

**Tests added**: 6 cross-ecosystem unit tests (XE-073b through XE-073f) + 3 CacheLUTNode tests (ACT-010 through ACT-012) + 4 GPU tests covering: negative clamping, HDR preservation, cross-channel tint effects, combined temperature+tint.

**Files changed**:
- `src/render/shaders/viewer.frag.glsl`
- `src/render/webgpu/shaders/primary_grade.wgsl`
- `src/render/webgpu/shaders/common.wgsl`
- `src/render/__tests__/shaderMathReference.ts`
- `src/render/__tests__/shaderMathCrossEcosystem.test.ts`
- `src/render/__gpu__/primary-grade.gpu-test.ts`
- `src/nodes/CacheLUTNode.ts`
- `src/nodes/CacheLUTNode.test.ts`

## Issue: LOW-13 — Missing PAR/background default values in SessionSerializer.fromJSON

**Root cause**: `fromJSON()` used conditional `if` guards for PAR and background pattern fields. When loading older sessions that predate these features, the fields were missing, and the viewer inherited stale state from the previously-loaded session instead of clean defaults.

**Fix**:
- Changed conditional `if` to `??` with `DEFAULT_PAR_STATE` and `DEFAULT_BACKGROUND_PATTERN_STATE` defaults
- Matches the pattern used by all other optional state fields (noise reduction, watermark, overlays, etc.)
- `migrate()` and `fromJSON()` work complementarily: migrate fills in sub-field defaults, fromJSON handles entirely missing fields

**Tests added**: 5 regression tests (SER-011d through SER-011h) covering: missing PAR → default, missing background → default, explicit PAR preserved, explicit background preserved, old v1 session → both defaults.

**Files changed**:
- `src/core/session/SessionSerializer.ts`
- `src/core/session/SessionSerializer.test.ts`

## Issue: MED-09 — StackGroupNode wipe properties lack min/max

**Root cause**: The `wipeX` and `wipeY` property definitions in `StackGroupNode.ts` had no `min`/`max` constraints and no sanitization. Out-of-range values (negative, >1, NaN, Infinity) could propagate unchecked into the wipe shader, producing undefined rendering behavior.

**Fix**:
- Added `min: 0, max: 1` to both `wipeX` and `wipeY` property definitions so values are clamped to the valid [0, 1] range
- Added a `sanitizeWipe` transform that converts NaN to the default value of 0.5
- Infinity and -Infinity are handled by the min/max clamping

**Tests added**: 15 new tests covering property metadata validation, boundary values (0 and 1), over/under clamping, NaN handling, and Infinity handling for both wipeX and wipeY.

**Files changed**:
- `src/nodes/groups/StackGroupNode.ts`
- `src/nodes/groups/StackGroupNode.test.ts`

## Issue: MED-24 — Async file upload continues after component disposal

**Root cause**: The logo upload handler in `AppControlRegistry.ts` (~lines 895-925) performed async work (file reading, image decoding) without checking whether the component had been disposed mid-flight. If the user navigated away or the registry was torn down while an upload was in progress, the continuation would run against stale/destroyed state.

**Fix**:
- Added a `_disposed` flag to `AppControlRegistry`
- Inserted two guard checks in the async logo upload handler: one before the first `await` (pre-flight) and one after (post-await), both returning early if `_disposed` is true
- The `_disposed` flag is set at the top of `dispose()` so it takes effect before any other teardown

**Tests added**: 6 regression tests (ACR-030 through ACR-035) covering: normal upload succeeds, mid-flight disposal aborts upload, error during disposal is handled, empty file is rejected, pre-disposed registry rejects upload, and `_disposed` flag verification.

**Files changed**:
- `src/AppControlRegistry.ts`
- `src/AppControlRegistry.test.ts`

## Issue: MED-26 — EXR tile count overflow potential

**Root cause**: In `EXRDecoder.ts` (~lines 1348-1350), tile counts computed from image dimensions and tile sizes were not validated before use. Extremely large, zero, or negative tile counts could cause memory allocation failures, infinite loops, or integer overflow when multiplied to compute total tile offsets.

**Fix**:
- Added a `MAX_TILES_PER_LEVEL = 16_777_216` (2^24) constant as an upper bound
- Added a `validateTileCount()` helper that rejects zero, negative, and excessive tile counts with descriptive error messages
- Applied the validation at 5 call sites: `computeTotalTileOffsets` (3 code paths), `decodeTiledImage`, and `decodeMultiPartTiledImage`

**Tests added**: 8 regression tests (EXR-T030 through EXR-T037) covering normal tile counts, boundary values at the limit, overflow rejection for excessive counts, asymmetric dimensions, and error message verification.

**Files changed**:
- `src/formats/EXRDecoder.ts`
- `src/formats/EXRDecoder.test.ts`

## Issue: MED-27 — DPX negative dimension interpretation

**Root cause**: In `DPXDecoder.ts` (~lines 92-94), `getDPXInfo()` read image width and height as unsigned 32-bit integers but performed no validation on the values. Zero dimensions, extremely large dimensions, or values that could cause pixel-count overflow would propagate downstream, leading to allocation failures or out-of-bounds access.

**Fix**:
- Added dimension validation in `getDPXInfo()` that rejects zero dimensions, dimensions exceeding a maximum of 65536, and total pixel counts exceeding 268 million
- Uses shared `IMAGE_LIMITS` constants for consistent bounds across decoders
- Dimensions were already read as unsigned via `getUint32`, so negative interpretation via sign bit is not possible

**Tests added**: 13 regression tests covering zero width/height, oversized dimensions, uint32-max values, signed-bit values, normal dimensions, and boundary cases.

**Files changed**:
- `src/formats/DPXDecoder.ts`
- `src/formats/DPXDecoder.test.ts`

## Issue: MED-31 — TIFF IFD entry count unbounded

**Root cause**: In `TIFFFloatDecoder.ts` (~lines 138, 141), `parseIFD()` read the IFD entry count from the file as a 16-bit unsigned integer but performed no validation on the value. A malformed or malicious TIFF file could specify up to 65,535 entries, causing excessive memory allocation and processing time as the decoder attempted to parse that many IFD entries.

**Fix**:
- Added a `MAX_IFD_ENTRIES = 1024` constant as an upper bound for IFD entry counts
- Added validation in `parseIFD()` that throws a `DecoderError` when the entry count exceeds the limit
- `getTIFFInfo()` catches the error and returns `null`; `isFloatTIFF()` returns `false` for files with excessive IFD entries

**Tests added**: 7 regression tests covering normal entry counts, boundary values (1024 accepted, 1025 rejected), max uint16 value, big-endian files, and `getTIFFInfo`/`isFloatTIFF` behavior for excessive counts.

**Files changed**:
- `src/formats/TIFFFloatDecoder.ts`
- `src/formats/TIFFFloatDecoder.test.ts`

## Issue: MED-32 — DPX scanline width overflow

**Root cause**: In `DPXDecoder.ts` (~lines 169-170), `decodeDPX()` computed pixel data size from declared image dimensions and bit depth without validating the result against the actual file buffer size. A malformed or malicious DPX file could declare dimensions that imply more pixel data than the file contains, leading to out-of-bounds reads.

**Fix**:
- Added pixel data size vs file size validation in `decodeDPX()` that computes the expected data size for the declared dimensions and bit depth, rejecting the file if it exceeds the available buffer data
- Moved bit depth validation before size computation so invalid bit depths are caught early
- Handles all DPX bit depths: 8, 10 (packed), 12, and 16

**Tests added**: 8 regression tests covering normal decoding, tampered dimensions for each bit depth, large width edge case, exact-fit files, and little-endian files.

**Files changed**:
- `src/formats/DPXDecoder.ts`
- `src/formats/DPXDecoder.test.ts`

## Issue: MED-44 — Worker Transferable validation missing

**Root cause**: In `renderWorker.worker.ts` (~lines 42-49), the render worker accepted HDR image data and SDR bitmaps without validating them before processing. Detached ArrayBuffers, closed ImageBitmaps, wrong types, or invalid dimensions could cause silent failures or crashes during rendering.

**Fix**:
- Added `isArrayBufferDetached()` helper with `.detached` property check and `byteLength` fallback for broader browser support
- Added `validateHDRImageData()` that checks type, detachment state, dimensions, and channel count
- Added `validateSDRBitmap()` that checks type, closed state, and dimensions
- Both render handlers (`renderHDR` and `renderSDR`) validate inputs before processing and return `renderError` on failure

**Tests added**: 21 regression tests covering detached buffers, wrong types, closed bitmaps, invalid dimensions, channel validation, and integration through handleMessage.

**Files changed**:
- `src/workers/renderWorker.worker.ts`
- `src/workers/renderWorker.worker.test.ts`

## Issue: MED-45 — LUT cache key incomplete in effect processor

**Root cause**: In `effectProcessor.worker.ts` (~lines 144-226), the vibrance 3D LUT cache key only included `vibrance` and `skinProtection`, but the LUT output also depends on `lutSize`, `skinHueCenter`, `skinHueRange`, and `skinProtectionMin`. Changing any of those four parameters returned a stale cached LUT instead of rebuilding it. The same issue existed in the main-thread implementation in `EffectProcessor.ts`.

**Fix**:
- Extended the vibrance 3D LUT cache key to include all six parameters that affect the output: `lutSize`, `skinHueCenter`, `skinHueRange`, `skinProtectionMin`, `vibrance`, and `skinProtection`
- Applied the fix to both the worker (`effectProcessor.worker.ts`) and main-thread (`EffectProcessor.ts`) implementations

**Tests added**: 5 new tests across two files verifying cache hit, cache miss on parameter change, and all 6 fields stored in the cache key.

**Files changed**:
- `src/workers/effectProcessor.worker.ts`
- `src/utils/effects/EffectProcessor.ts`
- `src/workers/effectProcessor.worker.test.ts`
- `src/utils/effects/EffectProcessor.test.ts`

## Issue: LOW-08 — EXR layer property not synced after setEXRLayer

**Root cause**: In `FileSourceNode.ts` (~lines 1855-1885), calling `setEXRLayer()` updated the internal `currentExrLayer` field but did not sync the value back to the `exrLayer` node property. Conversely, setting the `exrLayer` property externally did not trigger `setEXRLayer()`, so the internal field and the property could diverge.

**Fix**:
- Added bidirectional sync between the `exrLayer` property and the internal `currentExrLayer` field
- Added a `propertyChanged` listener that triggers `setEXRLayer()` when the property is set externally
- Added a `_syncingExrLayer` re-entrancy guard to prevent infinite loops when `loadEXRFromBuffer` sets the property

**Tests added**: 3 regression tests covering method-to-property sync, property-to-field sync, and serialization round-trip.

**Files changed**:
- `src/nodes/sources/FileSourceNode.ts`
- `src/nodes/sources/FileSourceNode.test.ts`

## Issue: LOW-16 — Transform history spurious entries from float precision

**Root cause**: In `AppTransformWiring.ts` (~lines 53-66), transform property changes were compared using strict equality (`!==`). Floating-point arithmetic produces tiny rounding errors (e.g. `0.1 + 0.2 !== 0.3`), so even no-op transforms could register as changed and push spurious entries into the undo history.

**Fix**:
- Added `TRANSFORM_EPSILON = 1e-6` constant and a `hasSignificantChange()` helper that returns `true` only when the absolute difference exceeds the epsilon
- Replaced strict equality with epsilon comparison for all numeric transform properties (rotation, scale.x/y, translate.x/y)
- Boolean comparisons (flipH, flipV) remain unchanged since they are not affected by float precision

**Tests added**: 11 new tests — 6 integration tests (sub-epsilon rejection, above-epsilon acceptance) and 5 unit tests for `hasSignificantChange` (boundary values, negative values, epsilon reasonableness).

**Files changed**:
- `src/AppTransformWiring.ts`
- `src/AppTransformWiring.test.ts`

## Issue #350: MED-33 — TIFF LZW chain corruption

**Root cause**: Three issues in `decompressLZW()`:
1. **bitBuffer integer overflow**: Signed right shift (`>>`) corrupted extracted codes when `bitBuffer` exceeded 31 bits. Fixed by using unsigned right shift (`>>>`) and trimming `bitBuffer` after each read.
2. **No validation of out-of-range codes**: `code > nextCode` was handled identically to `code === nextCode` (the valid KwKwK special case), silently producing garbage from uninitialized table entries. Fixed by splitting into explicit `code === nextCode` and `code > nextCode` (throws `DecoderError`).
3. **No chain cycle detection**: Circular prefix chains in corrupted data could infinite-loop `outputString()` and `firstChar()`. Fixed with `MAX_CHAIN_DEPTH` (4096) guard. Also added validation that the first code after CLEAR must be a literal (0-255).

**Tests added**: 8 regression tests in `TIFFFloatDecoder.test.ts` — valid round-trips, corruption detection (`code > nextCode`, non-literal after CLEAR), KwKwK special case, code size transitions, large data, table-full boundary (4096 entries).

**Files changed**:
- `src/formats/TIFFFloatDecoder.ts`
- `src/formats/TIFFFloatDecoder.test.ts`

## Issue #351: MED-34 — JPEG Gainmap MPF offset+size overflow

**Root cause**: MPF offset and size values read from binary data were not validated against buffer bounds before use. In `parseGainmapJPEG()`, `offset + size` could exceed `buffer.byteLength`, leading to truncated/incorrect XMP extraction. In `decodeGainmapToFloat32()`, out-of-bounds `buffer.slice()` produced empty or truncated blobs with unhelpful errors.

**Fix**: Added bounds validation in both `parseGainmapJPEG()` (gainmap entry) and `decodeGainmapToFloat32()` (both gainmap and base image slices). Throws descriptive `DecoderError` with offset, size, sum, and buffer length. Added JS integer safety comment documenting that `Uint32 + Uint32 < Number.MAX_SAFE_INTEGER`.

**Tests added**: 10 new tests — 7 for `parseGainmapJPEG` (overflow, boundary, exact-fit, large offset/size, zero-size, valid parse, MPF fix-up overflow) and 3 for `decodeGainmapToFloat32` (gainmap slice overflow, base image slice overflow).

**Files changed**:
- `src/formats/JPEGGainmapDecoder.ts`
- `src/formats/JPEGGainmapDecoder.test.ts`

## Issue #352: LOW-17 — TIFF LZW string length overflow in Uint16Array

**Root cause**: `tableLength` in `decompressLZW()` used `Uint16Array` (max 65535). Analysis showed max string length under valid LZW with 12-bit codes is ~3838, so overflow was theoretically impossible. However, corrupted data could potentially exploit this.

**Fix**: Upgraded `tableLength` from `Uint16Array` to `Uint32Array` as defense-in-depth (16KB vs 8KB, negligible cost). Added detailed comment documenting the safety analysis.

**Tests added**: 2 regression tests — CHAIN009 (deep chains via KwKwK special case, 200 entries, pixel-exact verification) and CHAIN010 (CLEAR resets with three table rebuilds, verifies no length accumulation across boundaries, pixel-exact verification).

**Files changed**:
- `src/formats/TIFFFloatDecoder.ts`
- `src/formats/TIFFFloatDecoder.test.ts`

## Issue #353: LOW-18 — TIFF unknown tag type returns 1 silently

**Root cause**: `getTypeSize()` only handled TIFF types 1-5 and returned 1 for all others. This caused incorrect IFD entry size calculations for types 6-12 (silently misparsed) and would misinterpret any unknown/extended types.

**Fix**: 
- Added all TIFF 6.0 standard types 6-12 (SBYTE, UNDEFINED, SSHORT, SLONG, SRATIONAL, FLOAT, DOUBLE) with correct byte sizes
- Unknown types now return 0 (per TIFF 6.0 Section 7: "skip over fields containing an unexpected field type")
- `parseIFD()` skips IFD entries with typeSize=0 instead of misinterpreting them
- Real-world TIFFs with extended types (13/IFD, 16/LONG8) now parse correctly instead of being rejected

**Tests added**: 9 tests — type 0/13/16/42/99 skip gracefully, unknown tag among valid tags still decodes with pixel verification, all types 1-12 size verification, LE/BE regression tests, required-tag-with-unknown-type handling.

**Files changed**:
- `src/formats/TIFFFloatDecoder.ts`
- `src/formats/TIFFFloatDecoder.test.ts`

## Issue #354: LOW-19 — TIFF bits-per-sample not validated for float format

**Root cause**: `readFloatSample()` had a catch-all `else` branch that silently treated ANY `bytesPerSample` value (including invalid ones like 1, 3, etc.) as 16-bit half-float. While `decodeTIFFFloat` had BPS validation, the internal function lacked defense-in-depth.

**Fix**:
- Made `readFloatSample` explicit: `if (===4)` → `else if (===8)` → `else if (===2)` → `else throw DecoderError`
- Removed redundant `console.warn` before throws in both BPS and compression rejection paths
- Added `isFloatTIFF` guard for invalid BPS values (returns false for non-16/32/64)

**Tests added**: 7 tests — BPS=24/8/1/4/12 rejection, valid 32/64/16-bit round-trips with pixel verification, `isFloatTIFF` returns false for float-with-invalid-BPS.

**Files changed**:
- `src/formats/TIFFFloatDecoder.ts`
- `src/formats/TIFFFloatDecoder.test.ts`

## Issue #355: MED-10 — FileSourceNode properties inconsistent with defineNodeProperty

**Root cause**: `url`, `originalUrl`, and `exrLayer` properties were defined via raw `properties.add()` with manual field management, requiring duplicate writes (`this.url = x; this.properties.setValue('url', x)`) at every call site. This was error-prone and could lead to state divergence (field vs property container out of sync).

**Fix**:
- Converted `url`, `originalUrl`, `exrLayer` to `defineNodeProperty` — eliminates dual state, getters/setters auto-sync with property container
- Removed all 16+ duplicate `properties.setValue()` calls
- Added `propertyChanged` listener for `exrLayer` to sync `currentExrLayer` and trigger re-decode when set externally (e.g., deserialization)
- Made `_syncingExrLayer` guard exception-safe with try/finally
- Kept `width`, `height`, `isHDR` as `properties.add()` (getter/method conflicts)

**Tests added**: 16 tests (FSN-200–FSN-215) — property registration, getter/setter wiring, change notifications, default values, serialization round-trip, fromJSON listener trigger, cold-sync path, no duplicate state/notifications.

**Files changed**:
- `src/nodes/sources/FileSourceNode.ts`
- `src/nodes/sources/FileSourceNode.test.ts`

## Issue #356: LOW-12 — Canvas dirty flag not reset after load failures

**Root cause**: `canvasDirty` was only set to `true` at the end of successful loads. When a load failed (threw), the flag stayed `false`, causing `getCanvas()` to return a stale cached canvas from a previous successful load.

**Fix**: Added `this.canvasDirty = true` at the START of all 4 public load entry points (`load()`, `loadFromEXR()`, `setEXRLayer()`, `loadFile()`), before any async work. This ensures that even on failure, the stale canvas cache is invalidated.

**Tests added**: 6 tests (FSN-044 through FSN-049) — dirty flag cleared after success, dirty flag set on `loadFile` failure, `load()` failure, `loadFromEXR()` failure, `setEXRLayer()` failure, and correct behavior across sequential loads.

**Files changed**:
- `src/nodes/sources/FileSourceNode.ts`
- `src/nodes/sources/FileSourceNode.test.ts`

## Issue #357: LOW-20 — Frame accumulator overflow on speed changes

**Root cause**: `accumulateFrames` and `accumulateDelta` in `PlaybackTimingController` had no upper bounds on delta time or frames-per-tick. Large timing gaps (tab backgrounding, GC pauses) produced unbounded frame bursts and visual glitches.

**Fix**:
- Added `MAX_FRAME_DELTA_MS = 500` — clamps raw delta to prevent multi-second bursts
- Added `MAX_FRAMES_PER_TICK = 4` — caps frame advances in realtime mode
- Negative deltas (clock regression) clamped to 0
- Accumulator reset after overflow cap to prevent continued overflow
- Same clamping applied to `accumulateDelta` (mediabunny path)

**Tests added**: 13 tests (PTC-LOW20-001 through PTC-LOW20-013) — large delta clamping, pre-loaded accumulator cap, accumulator reset, negative deltas, rapid speed changes, normal playback unaffected, playAllFrames mode overflow, boundary at MAX_FRAMES_PER_TICK, high-speed 60fps/8x natural cap.

**Files changed**:
- `src/core/session/PlaybackTimingController.ts`
- `src/core/session/PlaybackTimingController.test.ts`

## Issue #358: LOW-21 — Dropped frame counter never reset

**Root cause**: `droppedFrameCount` only reset when `play()` was called. It accumulated indefinitely across pause/seek/range-change cycles with no way to reset.

**Fix**: 
- Added `resetDroppedFrames()` public method through `PlaybackEngine` → `SessionPlayback` → `Session`
- Counter auto-resets ONLY on `play()` (via existing `resetFpsTracking()`) — matching `HTMLVideoElement.getVideoPlaybackQuality()` pattern
- Counter is PRESERVED on `pause()`, `goToFrame()`, `setInOutRange()` so consumers can read post-playback metrics
- Manual `resetDroppedFrames()` available for explicit reset

**Design rationale**: Domain expert review identified that resetting on `pause()` destroys the metric at the exact moment consumers need it. Standard video engines keep counters across pause/resume; only new playback segments start fresh.

**Tests added**: 8 tests (PE-168 through PE-169g) — counter preserved after pause, seek, range change; manual reset; post-reset increment; play-pause-play cycle; play() as sole auto-reset; readability between pause and play.

**Files changed**:
- `src/core/session/PlaybackEngine.ts`
- `src/core/session/SessionPlayback.ts`
- `src/core/session/Session.ts`
- `src/core/session/PlaybackEngine.test.ts`

## Issue #359: MED-39 — AudioCoordinator dispose doesn't stop playback first

**Root cause**: `AudioCoordinator.dispose()` called `_manager.dispose()` without first stopping playback at the coordinator level. The `_isPlaying` flag was never reset, and the host was never notified via `onAudioPathChanged()`. This left `isWebAudioActive` returning true after dispose and could leave HTMLVideoElement permanently muted.

**Fix**: `dispose()` now checks `_isPlaying` and, if true, stops playback (`_isPlaying = false`, `_manager.pause()`) and notifies the host via `onAudioPathChanged()` BEFORE tearing down resources. When nothing is playing, dispose proceeds as before.

**Tests added**: 7 tests (AC-073 through AC-079) — active playback dispose with ordering verification (callback fires before manager.dispose()), no-op dispose, double dispose, resource release verification, isWebAudioActive state verification, dispose during in-flight loadFromVideo, video-fallback mode dispose.

**Files changed**:
- `src/audio/AudioCoordinator.ts`
- `src/audio/AudioCoordinator.test.ts`
- `src/core/session/SessionPlayback.ts`
- `src/core/session/Session.ts`

## Issue #360: MED-18 — WebSocketClient malformed message flood not rate-limited

**Root cause**: `WebSocketClient.emitMalformedMessageWarning()` had a basic rate limit that silently stopped emitting warnings after 5 per window, with no indication to the caller that messages were being suppressed. A flood of malformed messages could exhaust the warning budget silently.

**Fix**: Enhanced the rate limiter with proper notification:
- When threshold (5 per 10s window) is exceeded, a single `MALFORMED_RATE_LIMITED` warning event is emitted once per window
- When a new window starts after suppression, a summary warning reports the exact suppressed count from the previous window
- All counters (`_malformedSuppressedCount`, `_rateLimitNotified`) properly reset on connection open, cleanup, and window reset
- Valid messages are never affected by the rate limiter

**Tests added**: 8 tests (WSC-031 through WSC-037 plus WSC-034a, WSC-034b, WSC-035a-d) — malformed message detection, diagnostic info, preview truncation, rate limiting at threshold, boundary behavior at exactly threshold, rate-limit notification uniqueness, window reset with suppressed count summary, multi-window accumulation verification, no false summaries, valid messages unaffected during flood, reconnect counter reset.

**Files changed**:
- `src/network/WebSocketClient.ts`
- `src/network/WebSocketClient.test.ts`

## Issue #361: MED-49 — Brightness unclamped in SDR path before contrast

**Root cause**: In the color grading pipeline, brightness is applied as an additive offset. When brightness pushes values negative (e.g., brightness=-0.8 on a dark pixel at 0.1), the subsequent contrast multiplication around pivot 0.5 amplifies these negative values, producing visual artifacts.

**Fix**: Added `max(color, 0.0)` clamp after brightness and before contrast in all three backends:
- GLSL: `viewer.frag.glsl` line 1094 — `color.rgb = max(color.rgb, vec3(0.0))`
- WGSL: `primary_grade.wgsl` line 138 — `color = vec4f(max(color.rgb, vec3f(0.0)), color.a)`
- CPU/LUT: `CacheLUTNode.ts` lines 146-148 — `Math.max(r/g/b, 0)`
The lower-only clamp is safe for both SDR and HDR (negative light is physically meaningless; values > 1.0 are preserved for HDR headroom).

**Tests added**: 5 CPU regression tests (ACT-013 through ACT-017) + 1 GPU integration test in `primary-grade.gpu-test.ts` — negative brightness with contrast, maximum darkness, positive brightness unaffected, contrast amplification prevention, brightness=0 identity, and GPU shader clamp verification.

**Files changed**:
- `src/render/shaders/viewer.frag.glsl`
- `src/render/webgpu/shaders/primary_grade.wgsl`
- `src/nodes/CacheLUTNode.ts`
- `src/nodes/CacheLUTNode.test.ts`
- `src/render/__gpu__/primary-grade.gpu-test.ts`

## Issue #362: MED-50 — HLG OOTF gain extremely high for near-black

**Root cause**: The HLG OOTF (BT.2100) used `pow(max(ys, 1e-6), 0.2)` for computing scene luminance gain. For near-black pixels (`ys` → 0), the power function produces disproportionately high gain (e.g., `ys=0.001` → gain 0.251, a 251× amplification of shadow noise). The `max(ys, 1e-6)` guard also created a plateau where sub-epsilon pixels all got identical non-zero gain, brightening pure black.

**Fix**: Replaced the bare power function with a **linear ramp below threshold** (`OOTF_THRESH = 0.01`):
- Below threshold: `ootfGain = ys * OOTF_SLOPE` (where `OOTF_SLOPE = 39.810717 = THRESH^(-0.8)`)
- Above threshold: `ootfGain = pow(ys, 0.2)` (standard BT.2100)
- C0-continuous at boundary: both expressions evaluate to `THRESH^0.2` at `ys = THRESH`
- Black (`ys=0`) produces exactly zero gain (not epsilon)
- Applied consistently across all 4 backends: GLSL, WGSL, TS reference, GPU test reference

**Tests added**: 6 CPU regression tests (XE-082 through XE-087) + 2 GPU integration tests — near-black gain bounds, extreme near-black, gain bounded for small luminance, C0-continuity at threshold, normal values unaffected, monotonicity, GPU near-black shader verification.

**Files changed**:
- `src/render/shaders/viewer.frag.glsl`
- `src/render/webgpu/shaders/common.wgsl`
- `src/render/__tests__/shaderMathReference.ts`
- `src/render/__tests__/shaderMathCrossEcosystem.test.ts`
- `src/render/__gpu__/linearize.gpu-test.ts`

## Issue #363: MED-23 — DisplayProfileControl slider range not validated on load

**Root cause**: `DisplayProfileControl` did not validate slider values when loading from localStorage or when receiving external state via `setState()`. Out-of-range, NaN, or non-finite values could be stored and used, causing undefined behavior in the display gamma/brightness pipeline.

**Fix**: Added a `SLIDER_RANGES` constant defining min/max/default for each slider property (`displayGamma: [0.1, 4.0]`, `displayBrightness: [0.0, 2.0]`, `customGamma: [0.1, 10.0]`) and a `clampSliderValue()` helper that:
- Returns the default for NaN, undefined, or non-finite inputs (with console.warn)
- Clamps out-of-range values to [min, max] (with console.warn)
- Passes through valid in-range values silently
Applied in both the constructor (localStorage load path) and `setState()` (external state path).

**Tests added**: 20 tests (DPC-120 through DPC-139) — valid pass-through, above-max/below-min clamping for all 3 sliders, NaN/Infinity/-Infinity fallback to defaults, UI slider sync after clamp, constructor localStorage validation, event emission with clamped values, boundary min/max acceptance, duplicate setState deduplication, non-number fallback.

**Files changed**:
- `src/ui/components/DisplayProfileControl.ts`
- `src/ui/components/DisplayProfileControl.test.ts`

## Issue #364: LOW-09 — Stereo input format not serializable

**Root cause**: `FileSourceNode.stereoInputFormat` property was not included in session serialization. When a user set a stereo input format (side-by-side, over-under, separate) and saved/loaded a session, the stereo format was lost.

**Fix**:
- Added `stereoInputFormat?: StereoInputFormat` to the `MediaReference` interface in `SessionState.ts`
- Added serialization in `SessionSerializer.serializeMedia()` — reads from source or fileSourceNode
- Added deserialization in `SessionSerializer.fromJSON()` — validates against valid format values before applying to both source and fileSourceNode
- Added a validated setter on `FileSourceNode` that rejects invalid format values
- Updated `FileSourceNode.toJSON()` to include stereoInputFormat when set
- Backwards compatible: old sessions without the field load normally

**Tests added**: 11 serializer tests (LOW09-001 through LOW09-011) + 7 node tests (FSN-221 through FSN-227) — serialization from source/fileSourceNode, omission when absent, deserialization with validation, invalid value rejection, backwards compatibility, null source safety, round-trip for all 3 valid formats.

**Files changed**:
- `src/core/session/SessionState.ts`
- `src/core/session/SessionSerializer.ts`
- `src/core/session/SessionSerializer.stereoFormat.test.ts` (new)
- `src/nodes/sources/FileSourceNode.ts`
- `src/nodes/sources/FileSourceNode.test.ts`

## Issue #365: LOW-10 — BaseSourceNode.connectInput warns instead of throwing

**Root cause**: `BaseSourceNode.connectInput()` logged a `console.warn` when called, but source nodes by definition cannot accept inputs. A warning allowed callers to silently build incorrect graph topologies without detecting the programming error.

**Fix**: Changed `console.warn('Source nodes cannot have inputs')` to `throw new Error(...)` with a descriptive message including the node name and type (e.g., `Source node "my-source" (type: FileSource) cannot accept inputs`). No production code calls `connectInput` on source nodes, so this is a safe invariant enforcement.

**Tests added**: 10 tests in `BaseSourceNode.test.ts` — throws Error, message contains "cannot accept inputs"/node name/type, no side effects after throw, getMetadata defaults and defensive copy, constructor correctness.

**Files changed**:
- `src/nodes/sources/BaseSourceNode.ts`
- `src/nodes/sources/BaseSourceNode.test.ts` (new)

## Issue #366: LOW-11 — StackGroupNode chosenAudioInput not range-validated

**Root cause**: `StackGroupNode.chosenAudioInput` property accepted any value without validation. Out-of-range values (negative, NaN, beyond inputs count) were stored and could cause undefined behavior when used to select audio sources.

**Fix**: Two-layer validation approach:
- **Write-time transform**: Sanitizes input (NaN/Infinity → 0, negative → 0, fractional → truncated integer) but stores the raw sanitized value without clamping to `inputs.length`
- **Read-time getter** `getChosenAudioInput()`: Returns `Math.min(stored, Math.max(0, inputs.length - 1))`, ensuring consumers always get a valid index even after inputs are disconnected

This design solves both the validation problem AND two subtle issues found in review:
1. Stale values after input disconnection (read-time clamping handles it automatically)
2. Serialization order dependency (stored value preserved even when deserialized before inputs reconnected)

**Tests added**: 10 tests — valid values, above-max clamping (stored vs effective), negative, NaN, Infinity, fractional truncation, getter auto-clamps after disconnect, multi-disconnect, serialization round-trip with late input reconnection.

**Files changed**:
- `src/nodes/groups/StackGroupNode.ts`
- `src/nodes/groups/StackGroupNode.test.ts`

## Issue #367: LOW-14 — Stereo eye offset not bounds-validated

**Root cause**: `StereoRenderer` passed raw `state.offset` to `applyHorizontalOffset()` without validation. NaN, Infinity, or extreme values would cause incorrect pixel shifts or unexpected rendering behavior.

**Fix**: Added exported `validateStereoOffset()` function that:
- Returns 0 for NaN or non-number values (with warning)
- Clamps to [-50, 50] range (matching the documented percentage-of-width range)
- Clamps Infinity/-Infinity to 50/-50 (with warning)
- Passes valid values unchanged
Applied at both entry points: `applyStereoMode()` and `applyStereoModeWithEyeTransforms()`.

**Tests added**: 16 tests — valid values, boundary values, above/below range clamping, NaN, Infinity/-Infinity, -0 behavior, non-number input, default state validity, and 3 integration tests exercising full rendering path with invalid offsets.

**Files changed**:
- `src/stereo/StereoRenderer.ts`
- `src/stereo/StereoRenderer.test.ts`

## Issue #368: LOW-15 — Stereo side-by-side odd width asymmetry

**Root cause**: In `extractStereoEyes()`, both left and right eye images were allocated with `Math.floor(width/2)` for side-by-side mode (and `Math.floor(height/2)` for over-under). For odd dimensions, this dropped the middle pixel/row — e.g., a 1921px wide image extracted two 960px eyes, losing 1 column of source data.

**Fix**:
- Side-by-side: left eye gets `Math.floor(width/2)`, right eye gets `width - Math.floor(width/2)` (extra pixel to right)
- Over-under: top eye gets `Math.floor(height/2)`, bottom eye gets `height - Math.floor(height/2)` (extra row to bottom)
- Invariant: `leftWidth + rightWidth === width` and `topHeight + bottomHeight === height` always hold
- Same fix applied consistently in extraction, rendering (renderSideBySide, renderOverUnder, renderMirror)

**Tests added**: 15 tests — even/odd width extraction, even/odd height extraction, edge cases (width=2,3,1921; height=2,3), pixel-level data verification, dimension sum assertions, integration rendering tests with odd dimensions verifying no uninitialized pixels.

**Files changed**:
- `src/stereo/StereoRenderer.ts`
- `src/stereo/StereoRenderer.test.ts`

## Issue #369: LOW-22 — ImageBitmap close error handling incomplete

**Root cause**: In `renderWorker.worker.ts`, `ImageBitmap.close()` calls were partially unprotected. On the success path, `msg.bitmap.close()` was called without a try-catch. If the bitmap had already been transferred or closed (e.g., due to a race condition), this would throw an unhandled DOMException in the worker.

**Fix**: Added `safeCloseBitmap()` helper that:
- Pre-checks `width === 0 && height === 0` to detect already-closed/transferred bitmaps (skips close, logs debug)
- Wraps `bitmap.close()` in try-catch, logging failures at debug level (not warn/error — double-close is expected in some race conditions)
- Replaces all raw `bitmap.close()` calls in the renderSDR handler (both success and error paths)

**Tests added**: 7 tests (RW-SCB-001 through RW-SCB-007) — normal close, already-closed bitmap, close throws (transferred), multiple sequential closes, zero-dimension skip, partial-zero-dimension boundary, and integration test for error-path bitmap cleanup.

**Files changed**:
- `src/workers/renderWorker.worker.ts`
- `src/workers/renderWorker.worker.test.ts`

## Issue #590: MED-51 — Color primaries metadata lost through LUT stages

**Root cause**: The four-stage GPU LUT pipeline (Pre-Cache → File → Look → Display) accepted user-declared output color spaces but never threaded that metadata onto the IPImage handed to the renderer. Downstream consumers (scopes, HDR shader path selection, observability) saw stale source metadata even after a Display LUT did PQ→sRGB.

Subsequent reviews uncovered:
- B1: `applyToIPImage` had no production caller (dead code).
- B2: File/Look/Display stages dropped metadata silently in `GPULUTChain`.
- B3: Lossy uint8 conversion silently corrupted float HDR data while the metadata "lied" about it.
- NEW-B4: Cascade clone path used `IPImage.clone()` which drops `videoFrame`. For HDR-video IPImages (4-byte placeholder `data`, real pixels in VideoFrame), the renderer would read 4 bytes as the full pixel buffer → heap-out-of-bounds / garbage / crash.

**Fix**:
- Added `outputColorPrimaries` / `outputTransferFunction` to `LUTStageState` (preserve-on-null, override-on-value).
- Added `LUTPipeline.computeOutputMetadata()` (pure cascade walker over Pre-Cache → File → Look → Display, skipping bypassed stages) and `LUTPipeline.applyToIPImage()` (materializer).
- Wired the cascade into all three Viewer HDR render branches via `applyLUTMetadataCascade`.
- Added `IPImage.cloneMetadataOnly()` — non-owning shallow clone that shares `data`, `managedVideoFrame`, `imageBitmap` and sets `_nonOwning` so `close()` skips releasing shared GPU resources. `LUTPipeline.applyToIPImage` uses this instead of `clone()`, fixing NEW-B4.
- `PreCacheLUTStage.applyToIPImage` throws descriptive errors on float32/uint16 inputs and on incompatible bitDepth — preserves precision instead of lossy downcast.
- Sanitization on deserialize against an enum allow-list (bt709/bt2020/p3 for primaries; srgb/hlg/pq/smpte240m for transfer).
- Stage-state read accessors added on `LUTPipeline` for UI/observability use.

**Tests added**: 50+ regression tests including:
- `MLUT-CASCADE-001..021` in `LUTPipeline.test.ts` covering cascade math, applyToIPImage seam, NEW-B4 HDR-video VideoFrame preservation.
- `cloneMetadataOnly` describe block in `Image.test.ts` (shared data, independent metadata, shared VideoFrame ref, non-owning lifecycle).
- `VWR-MED51-001..004` in `Viewer.test.ts` (no-op path, cascade-with-changes, fallback sourceId, end-to-end HDR PQ video VideoFrame preservation).
- `LSTG-U019..025`, `MLUT-CS-001..011`, `PCLT-IPM-001..017` for stage-level coverage and float guards.

**Files changed**:
- `src/core/image/Image.ts`
- `src/core/image/Image.test.ts`
- `src/color/pipeline/LUTPipeline.ts`
- `src/color/pipeline/LUTPipeline.test.ts`
- `src/color/pipeline/LUTPipelineState.ts`
- `src/color/pipeline/LUTStage.ts`
- `src/color/pipeline/LUTStage.test.ts`
- `src/color/pipeline/PreCacheLUTStage.ts`
- `src/color/pipeline/PreCacheLUTStage.test.ts`
- `src/ui/components/Viewer.ts`
- `src/ui/components/Viewer.test.ts`

**Known follow-ups (non-blocking, separate issues)**:
- Renderer SDR fallback path at `Renderer.ts:1023-1026` mutates `managedVideoFrame` directly; should respect non-owning clone contract.
- Stereo right-eye IPImage doesn't currently get cascaded (left as TODO comment in Viewer.ts).
- `'linear'` and additional ACES/Log transfer enum values would benefit color-space-converting LUTs (would touch decoders + worker round-trip table — out of scope here).

---

## Issue #591: MED-52 — Tone mapping headroom inconsistent across operators

**Root cause**: Two incompatible HDR-headroom conventions were mixed across the eight tone mapping operators in `viewer.frag.glsl`, `webgpu/shaders/common.wgsl`, and `webgpu/shaders/scene_analysis.wgsl`:

- **Reinhard / Filmic**: scaled the curve white-point by `hdrHeadroom` (`wp = WP * hdrHeadroom`). This stretched the curve so HDR headroom was compressed into the SDR `[0, 1]` output range. Output range was approximately `[0, 1]` regardless of headroom — display-side HDR headroom was destroyed.
- **ACES / AgX / PBR Neutral / GT / ACES Hill**: pre-divided input by `hdrHeadroom`, applied a `[0, 1] → [0, 1]` curve, then re-multiplied output by `hdrHeadroom`. Output range was `[0, hdrHeadroom]` — display-side HDR headroom was preserved.
- **Drago**: physically parameterized via `Lwa` and `Lmax`; folded headroom into `Lmax`.

In HDR output mode (`u_outputMode == 1`, `u_hdrHeadroom > 1`), Reinhard/Filmic produced output in `[0, 1]` while ACES/AgX/PBR/GT/ACES-Hill produced output up to `hdrHeadroom`. The user's stated A/B comparison workflow ("toggle between operators on the same scene") was broken because the output dynamic range differed across operators by a factor of `hdrHeadroom`. The CPU implementations in `effectProcessing.shared.ts` ignored headroom entirely (implicit headroom=1.0, so the SDR CPU paths were correct but unable to express HDR).

**Fix** — adopt a single uniform headroom convention across every non-Drago operator and every backend (GLSL / WGSL / CPU):

```
scaled = color / hdrHeadroom         // normalize so peak white = 1.0
mapped = <operator-specific curve>(scaled)
result = mapped * hdrHeadroom         // re-scale output peak to headroom
```

Properties of the new convention:

1. **At hdrHeadroom = 1.0** (SDR output mode, which is forced by the renderer when `outputMode == 'sdr'` — see `Renderer.ts:613`) every operator reduces to its canonical SDR curve. SDR rendering is bit-for-bit unchanged.
2. **At hdrHeadroom > 1.0** (HDR output mode) every operator produces output in `[0, hdrHeadroom]` and preserves display-side headroom uniformly.
3. **Peak-white invariance** holds for every operator: `f(H * x, H) = H * f(x, 1)`. This is the formal statement of "A/B comparable across headroom".
4. **Operator artistic identity is preserved**: the curve coefficients, white-point, exposure-bias, AgX matrix transforms, and clamp-to-`[0,1]` semantics are unchanged. Only the input/output scaling around the curve changes for Reinhard/Filmic.
5. **Drago is excluded by design** and explicitly documented — it is physically parameterized (`Lwa`, `Lmax`) and folds headroom into `Lmax`, with `dragoBrightness` playing the role of the post-multiplier. Its existing behavior is preserved.

**Backend parity**:

- GLSL `viewer.frag.glsl` (WebGL2 fragment shader)
- WGSL `webgpu/shaders/common.wgsl` (shared functions for primary/secondary/diagnostics passes)
- WGSL `webgpu/shaders/scene_analysis.wgsl` (multi-pass scene analysis stage)
- CPU `utils/effects/effectProcessing.shared.ts` (worker + main-thread fallback path, formula-identical to the shaders)

All four implementations now use the same `scaled = color/headroom; mapped = curve(scaled); return mapped * headroom` pattern. CPU function signatures gained an optional `hdrHeadroom = 1.0` argument so existing call sites continue to work and HDR CPU paths can opt in. `ToneMappingParams.hdrHeadroom` was added to thread the value through `applyToneMappingToChannel` / `applyToneMappingToRGB`. Invalid headroom values (NaN, ±Infinity, `≤ 0`) sanitize to 1.0 to match the renderer's `[1, 100]` clamp at the boundary.

**Drago CPU/GPU parity (Round 2)**: the GLSL/WGSL shaders all multiply `Lmax` by `hdrHeadroom` (`Lmax = max(u_tmDragoLmax, 1e-6) * u_hdrHeadroom`) so display headroom is folded into the operator's physical peak. The CPU `tonemapDragoChannel` previously dropped headroom entirely; it now accepts a fifth `hdrHeadroom = 1.0` argument and applies the same `Lmax * hdrHeadroom` scaling. Both dispatchers (`applyToneMappingToChannel` / `applyToneMappingToRGB`) thread `params.hdrHeadroom` into the Drago path. Bit-for-bit equivalence with the shader is verified by `XE-TM-MED52-Drago-001..006` at H ∈ {1, 2, 5, 10}.

**JS-side NaN sanitization (Round 2)**: `Math.min(100, Math.max(1, NaN))` evaluates to `NaN` because `Math.min/max` propagate NaN — the previous `Renderer.setHDRHeadroom` accepted such input and would have uploaded NaN to the GPU uniform, poisoning every tone mapping division. `Renderer.setHDRHeadroom` now early-returns 1.0 for any non-finite input, then clamps to `[1, 100]`. `WebGPUShaderPipeline.setGlobalHDRHeadroom` previously had zero clamping; it now mirrors the Renderer contract (sanitize non-finite to 1.0, clamp to `[1, 100]`).

**Shader-side defense-in-depth (Round 2)**: every non-Drago tone mapping operator in `viewer.frag.glsl`, `webgpu/shaders/common.wgsl`, and `webgpu/shaders/scene_analysis.wgsl` now defines a local `headroom = max(<uniform>, 1e-6)` at the top of the function and uses it for the `color / headroom` and `result * headroom` operations. This prevents division-by-zero and (because `1e-6` is small) leaves all peak-white invariance behavior intact when the JS-side guards are working. Drago paths already have their own `max(L, 1e-6)` clamps.

**Tests added**:

- `XE-TM-MED52-001..007` in `src/render/__tests__/shaderMathToneMapping.test.ts` (cross-operator headroom consistency: identity at headroom=1, output is non-negative at black, peak-white invariance across multiple `(H, x)` operating points, mid-gray ballpark, peak-output bound, NaN safety).
- `HDRTM-MED52-001..014` in `src/utils/effects/toneMappingOperators.test.ts` (per-operator: default headroom=1.0 matches bare call, peak-white invariance for each operator including the cross-channel ones, NaN/Infinity/0/negative headroom safety, monotonicity at non-trivial headroom).
- `XE-TM-MED52-Drago-001..006` (Round 2) in `src/utils/effects/toneMappingOperators.test.ts` — CPU/GPU Drago equivalence: per-channel formula match against a shader-mirror reference at H ∈ {1, 2, 5, 10}, dispatcher parity, RGB path parity, H=1.0 backward-compatibility, NaN/Infinity/0/negative safety, headroom monotonicity (larger H → lower output for same scene-referred input).
- `XE-TM-MED52-LH-001..007` (Round 2) — large-headroom numerical stability at H=1000 across every operator (Reinhard, Filmic, ACES, GT, AgX, PBRNeutral, ACESHill, Drago, and the dispatcher).
- `REN-EXT-008-NAN`, `REN-EXT-008-CLAMP` (Round 2) in `src/render/Renderer.test.ts` — `Renderer.setHDRHeadroom(NaN/Infinity/-Infinity)` falls back to 1.0 (Math.min/max NaN propagation regression); ceiling clamp to 100.
- `WGPU-SP-081`, `WGPU-SP-082` (Round 2) in `src/render/webgpu/WebGPUShaderPipeline.test.ts` — `setGlobalHDRHeadroom` mirrors the Renderer contract: NaN/Infinity sanitized to 1.0 and clamp to `[1, 100]`.
- Existing `XE-TM-091` updated to assert the new shared convention rather than document the previous divergence.

**Files changed**:

- `src/render/shaders/viewer.frag.glsl` — Reinhard, Filmic now use the uniform convention; added a top-of-section comment block documenting the convention; updated per-operator comments for ACES, AgX, PBR Neutral, GT, ACES Hill, and Drago. Round 2: every non-Drago operator now defines a local `headroom = max(u_hdrHeadroom, 1e-6)` for defense-in-depth.
- `src/render/webgpu/shaders/common.wgsl` — same fix in the shared WGSL functions; added section comment block. Round 2: shader-side defensive `headroom = max(hdrHeadroom, 1e-6)` local.
- `src/render/webgpu/shaders/scene_analysis.wgsl` — same fix in the scene-analysis WGSL pass; added section comment block. Round 2: shader-side defensive `headroom = max(u.hdrHeadroom, 1e-6)` local.
- `src/utils/effects/effectProcessing.shared.ts` — every non-Drago operator gained an optional `hdrHeadroom = 1.0` parameter with sanitization; `ToneMappingParams` extended; `applyToneMappingToChannel` / `applyToneMappingToRGB` thread headroom through. Round 2: `tonemapDragoChannel` accepts `hdrHeadroom` (defaults 1.0) and folds it into Lmax to match the GPU shader; both dispatchers thread headroom into the Drago branch.
- `src/render/Renderer.ts` — Round 2: `setHDRHeadroom` early-returns 1.0 for non-finite input before clamping (Math.min/max propagate NaN, which would otherwise reach the GPU uniform).
- `src/render/webgpu/WebGPUShaderPipeline.ts` — Round 2: `setGlobalHDRHeadroom` now sanitizes non-finite to 1.0 and clamps to `[1, 100]` to mirror the WebGL2 Renderer contract.
- `src/render/__tests__/shaderMathToneMapping.test.ts` — added `XE-TM-MED52-*` describe block; updated `XE-TM-091` to document the new convention.
- `src/utils/effects/toneMappingOperators.test.ts` — added `HDR Headroom Convention (MED-52)` describe block; Round 2: `XE-TM-MED52-Drago-*` (CPU/GPU equivalence) and `XE-TM-MED52-LH-*` (H=1000 stability) added.
- `src/render/Renderer.test.ts` — Round 2: `REN-EXT-008-NAN`, `REN-EXT-008-CLAMP`.
- `src/render/webgpu/WebGPUShaderPipeline.test.ts` — Round 2: `WGPU-SP-081`, `WGPU-SP-082`.
- `ISSUES.md` — moved MED-52 to fixed.

**Test results**: 1746 render tests passing, 405 effects tests passing, 200 UI tone mapping tests passing, 0 regressions, `tsc --noEmit` clean.

**Known follow-ups (non-blocking)**:

- The CPU `applyToneMappingToData` byte-array path is still SDR-only (`Uint8ClampedArray` clips above 1.0 by definition); the headroom plumbing is in place but no caller sets a non-default value yet. This is consistent with the current architecture (HDR CPU path uses Float32 buffers separately).
- The `Renderer.setHDRHeadroom` NaN-propagation edge case noted in Round 1 is now fixed (Round 2): both the WebGL2 and WebGPU JS-side entry points sanitize non-finite headroom to 1.0 before clamping, and every shader operator additionally floors the divisor to `1e-6` defensively.

## Issue #592: MED-55 — WebGPU extended tone mapping not verified at runtime

**Root cause**: Phase 4 acceptance for "WebGPU extended tone mapping" relied on shader-compile checks alone. No test exercised real GPU pixels through any of the 8 operators with `hdrHeadroom > 1`, so a regression between WGSL and the CPU/GLSL reference would not be caught.

Round 1 review surfaced five additional concerns: an implicit "common.wgsl is prepended" contract that the production `WebGPUShaderPipeline` did not honor (would break stage compilation when Phase 4 wires up); missing SDR-identity coverage for 6/8 operators; runtime tests that fail instead of skip in zero-readback environments; an unused TOL constant; a stale CPU docstring.

**Fix**:
- `WebGPUShaderPipeline.renderSingleStage` prepends `common.wgsl` when compiling stage shaders, enforcing the contract at runtime. Comment explains the single-point-of-contract pattern.
- New per-operator runtime parity test under `src/render/__gpu__/tonemap-webgpu.gpu-test.ts` covers all 8 operators at `hdrHeadroom=1` (SDR identity) and `hdrHeadroom=3` (extended HDR), comparing real GPU output against the CPU reference within tolerance ~1/256.
- One-shot GPU-readback canary (`ensureReadbackCanary` + `withReadback`) gracefully skips runtime pixel tests in environments with broken readback while leaving compile-only tests running.
- Tolerance enforced via explicit `expectClose(actual, expected)` helper using `<= 1/256`; meta-test guards semantics.
- Stage WGSL files deduplicated (LUMA, applyTemperature, applyLUT3DGeneric, all 8 tone-mapping operators); `common.wgsl` is the single source of truth.
- `input_decode.wgsl` uniformity violation fixed (textureSample → textureSampleLevel with explicit LOD).
- `XE-GAMUT-005` rewritten to assert CPU `softClipChannel` matches the unified tanh formula across the active range (replacing the previous "deliberate divergence" pin).
- CPU `tonemapDragoChannel` docstring updated to reference `common.wgsl`; dead `applyLUT3DGeneric` helper removed.

**Tests added**:
- `src/render/__gpu__/tonemap-webgpu.gpu-test.ts`: 22 tests — 8 SDR-identity, 8 HDR-headroom, passthrough, dispatcher dispatch-table coverage, canary, tolerance meta.
- `WGPU-SP-090` in `src/render/webgpu/WebGPUShaderPipeline.test.ts` verifying the common.wgsl prepend contract.
- `AC-P4-4.3a/b/c` in `src/hdr-acceptance-criteria.test.ts`.

**Files changed**:
- `src/render/webgpu/WebGPUShaderPipeline.ts`
- `src/render/webgpu/WebGPUShaderPipeline.test.ts`
- `src/render/webgpu/shaders/common.wgsl`
- `src/render/webgpu/shaders/scene_analysis.wgsl`
- `src/render/webgpu/shaders/color_pipeline.wgsl`
- `src/render/webgpu/shaders/diagnostics.wgsl`
- `src/render/webgpu/shaders/display_output.wgsl`
- `src/render/webgpu/shaders/input_decode.wgsl`
- `src/render/webgpu/shaders/primary_grade.wgsl`
- `src/render/webgpu/shaders/secondary_grade.wgsl`
- `src/render/__gpu__/tonemap-webgpu.gpu-test.ts` (new)
- `src/render/__tests__/shaderMathColorPipeline.test.ts`
- `src/utils/effects/effectProcessing.shared.ts`
- `src/hdr-acceptance-criteria.test.ts`

**Known follow-up (resolved on improvements-v4)**: The `@vertex fn vs` deduplication was completed in commit `6444da9` ("MED-55 4a-3 — strip @vertex fn vs from 11 stage WGSL files"). Per-stage vertex blocks were extracted into `shaders/_viewer_vert.wgsl` and `shaders/_passthrough_vert.wgsl` (imported via `?raw`) and the orchestrator prepends the appropriate one per stage. A tristate feature flag (`src/render/webgpu/featureFlag.ts`, default `'disabled'`) gates whether `WebGPUBackend.initAsync()` calls `registerStage()` in production.

## Issue #593: MED-25 — Multiple global document click listeners without delegation

**Root cause**: Many UI components (popovers, settings menus, dropdowns, overlays) each registered their own `document.addEventListener('mousedown'|'click', ...)` handler for outside-click dismiss. With dozens of dismissable surfaces, each open instance added a fresh global listener; missed cleanup leaked listeners holding references to disposed components. Semantics for nested popovers, Escape, re-entrancy, and LIFO dismiss order varied per component.

**Fix**: Introduced `OutsideClickRegistry` (`src/utils/ui/OutsideClickRegistry.ts`) — a singleton that owns ONE capture-phase listener per event type (`mousedown`, `click`, `keydown`) and dispatches dismiss to registered consumers. Components call `register({ elements, onDismiss, dismissOn?, dismissOnEscape? })` and receive an idempotent deregister function.

Semantics:
- **LIFO walk**: clicking inside an inner popover protects it AND its outer ancestors. Clicking outside both dismisses innermost-first.
- **Capture-phase listeners**: deliberate change vs prior bubble-phase handlers; consumers cannot rely on `stopPropagation` to suppress dismiss.
- **Strict deregister-during-dispatch**: if a peer's deregister fires inside another callback, the peer's onDismiss is skipped (intuitive contract: "if I deregister, my onDismiss won't run").
- **Re-entrant register() during dispatch**: lands in the registry but is NOT considered for the in-flight event.
- **Auto-detach** of global listeners when the last entry is removed.
- **Escape**: dismisses only the innermost opted-in registration.
- **Callback throws** are caught and logged via `console.error` so a buggy consumer can't break peers.

Migrated 14 components to the new registry: BugOverlaySettingsMenu, ClippingOverlaySettingsMenu, EXRWindowOverlaySettingsMenu, FPSIndicatorSettingsMenu, FrameburnSettingsMenu, InfoPanelSettingsMenu, InfoStripSettingsMenu, MatteOverlaySettingsMenu, ReferenceComparisonSettingsMenu, SpotlightOverlaySettingsMenu, TimecodeOverlaySettingsMenu, ShortcutCheatSheet, GotoFrameOverlay, plus minor cleanup of InfoStripSettingsMenu duplicate `menuEl` assignment. Net -208 LOC across migrated components.

**Tests added** (`src/utils/ui/OutsideClickRegistry.test.ts`, 27 tests):
- Basic register/dismiss with multi-element safe zones.
- Deregister idempotency, listener teardown invariant.
- LIFO peer registrations, nested popover protection.
- Escape (innermost only, opt-out, key filtering).
- Robustness: throwing callback, null/undefined elements, re-entrant register/deregister during dispatch.
- Detached DOM elements, listener detach after dismiss path.
- Plus 8 integration tests in `OutsideClickRegistry.integration.test.ts` proving real components dismiss correctly and listener-count stays at 1 per event type regardless of open popover count.

**Files changed**:
- `src/utils/ui/OutsideClickRegistry.ts` (new)
- `src/utils/ui/OutsideClickRegistry.test.ts` (new)
- `src/ui/components/OutsideClickRegistry.integration.test.ts` (new)
- `src/ui/components/BugOverlaySettingsMenu.ts`
- `src/ui/components/ClippingOverlaySettingsMenu.ts`
- `src/ui/components/EXRWindowOverlaySettingsMenu.ts`
- `src/ui/components/FPSIndicatorSettingsMenu.ts`
- `src/ui/components/FrameburnSettingsMenu.ts`
- `src/ui/components/InfoPanelSettingsMenu.ts`
- `src/ui/components/InfoStripSettingsMenu.ts`
- `src/ui/components/MatteOverlaySettingsMenu.ts`
- `src/ui/components/ReferenceComparisonSettingsMenu.ts`
- `src/ui/components/SpotlightOverlaySettingsMenu.ts`
- `src/ui/components/TimecodeOverlaySettingsMenu.ts`
- `src/ui/components/ShortcutCheatSheet.ts`
- `src/ui/components/GotoFrameOverlay.ts`

**Verification**:
- Targeted: 191 files, 8860 tests passing.
- Full suite: 639 files, 26018 tests passing.
- `npx tsc --noEmit` clean.

**Follow-up phases (completed in improvements-v4)**: The original 14-component migration was extended in subsequent phases on the same branch — Panel + DropdownMenu (Phase 1), 19 Pattern B controls including ZebraControl, ToneMappingControl, ScopesControl, StereoControl, CompareControl, etc. (Phase 2 + cleanup batches A/B), HeaderBar's 4 menu shims (Phase 4), and 14 complex Phase-3 controls including NetworkControl, HSLQualifierControl, DisplayProfileControl, OCIOControl, LUTPipelinePanel, TimelineEditor, TimelineContextMenu, etc. See `UI.md` "Centralized Outside-Click Registry" section for the authoritative migration list. Post-cleanup, no Phase 1–3 controls remain on hand-rolled `document.addEventListener('click'|'mousedown', ...)` listeners.

---

## Issue #594: HIGH-31 — MPF offset arithmetic partially unchecked

**Root cause**: `parseMPFEntries` and `parseGainmapJPEG` in `src/formats/JPEGGainmapDecoder.ts` performed offset+size arithmetic on uint32 values read from untrusted JPEG content with several unchecked paths. ArrayBuffer.slice silently clamps OOB offsets, producing opaque downstream errors (e.g., a decoder fails on a 0-byte blob with no context). The IFD entry array, MPEntry table, individual MPEntry slices, and base-image slice were all subject to silent truncation rather than explicit error.

**Fix**: Added `ensureMPFRange(start, size, bufferLength, context)` helper that validates non-finite/negative/OOB ranges and throws `DecoderError` with descriptive context including offset, size, and buffer length in hex. Applied at every structural boundary:
- `parseGainmapJPEG`: base image slice + gainmap slice
- `parseMPFEntries`: IFD entry-count read, full IFD entry array, MPEntry table for tag 0xB002 (using `count` byte length per CIPA DC-007 spec when available, else `mpEntryCount * 16`), full MPEntry array
- `decodeGainmapToFloat32`: unified to use `ensureMPFRange` for consistent error UX
- Sanity cap `mpEntryCount > 65535` at the `0xB001` NumberOfImages tag to short-circuit malicious huge values
- `parseGainmapJPEG` returns `null` for buffers < 4 bytes instead of throwing `RangeError` from getUint16

Lenient/strict boundary preserved: returns `null` for "this isn't MPF" signals (size < 8, wrong BOM, missing TIFF magic) and throws for post-header bounds violations (corruption that should be surfaced).

**Tests added** (`src/formats/JPEGGainmapDecoder.test.ts`):
- `HIGH-31: explicit MPF bounds-check errors` describe block: 8 integration tests covering IFD offset OOB, MPEntry tag valueOffset OOB, MPEntry table truncation, base image size OOB, JPEG truncated inside MPF segment, boundary case (entries end exactly at buffer length), boundary case (gainmap offset == buffer length with size 0), empty buffer.
- `ensureMPFRange (internal helper)` describe block: 9 direct unit tests for in-range, exact-fit, NaN/Infinity branches, negative branches, OOB, hex-format assertion, context passthrough.
- `mpEntryCount sanity cap (round-2 polish)` describe block: 3 tests for cap at 65535, accepts boundary exactly 65535.
- `decodeGainmapToFloat32 bounds checks`: 2 existing tests updated to assert unified message format.

**Files changed**:
- `src/formats/JPEGGainmapDecoder.ts`
- `src/formats/JPEGGainmapDecoder.test.ts`

**Verification**:
- 47 JPEGGainmapDecoder tests passing.
- 1128 format tests passing across 23 files.
- `npx tsc --noEmit` clean.

**Known follow-up**: MED-30 (MPF IFD entry count unbounded for the `count / 16` derivation when 0xB002 precedes 0xB001) is tracked as a separate issue.

## Issue #595: MED-28 — JPEG marker segment length partially unchecked

**Root cause**: Per JPEG spec ITU-T T.81 §B.1.1.4, marker segment length is a 2-byte big-endian field that includes itself; minimum valid value is 2 (empty payload). Four segment-iterating loops in `src/formats/JPEGGainmapDecoder.ts` (`extractJPEGOrientation`, `findMPFMarkerOffset`, `extractHeadroomFromXMP`, `extractXMPFromJPEG`) read `segmentLength` from untrusted file bytes without validating the minimum. While the existing implementation does not infinite-loop on `segLen < 2` alone (each iteration advances `offset` by at least 2 bytes), spec-violating values can cause re-traversal of misaligned bytes, producing phantom markers and confused parsing on adversarial inputs.

**Fix**: Added `if (segLen < 2) break/return null` to all four loops (matching the pre-existing pattern at `DecoderRegistry.ts:236`). Recovery is lenient throughout because:
- `findMPFMarkerOffset` is shared between the gainmap detector (must not throw) and the parser
- `extractJPEGOrientation` falls back to default orientation 1 on parse failure
- XMP sub-parsers already return null and have caller-side fallbacks

Code comments at each site cite the spec and explain the defense-in-depth rationale. The XMP sub-parsers are now exposed via `_internal` namespace (matching the pattern HIGH-31 introduced for `ensureMPFRange`) so the lenient bail branches can be tested directly.

**Tests added** (`src/formats/JPEGGainmapDecoder.test.ts`):
- `JPEG segment length spec compliance (ITU-T T.81 §B.1.1.4)` describe block:
  - `isGainmapJPEG bails on spec-violating segmentLength=0/1`
  - `isGainmapJPEG accepts segmentLength=2 (empty payload, valid)` and `segmentLength=3 (1 byte payload)`
  - `parseGainmapJPEG returns null when MPF scan hits segmentLength=0`
  - `extractJPEGOrientation returns default (1) on segmentLength=0/1`
  - `extractJPEGOrientation accepts segmentLength=2 and segmentLength=3`
  - Adversarial-buffer tests for `isGainmapJPEG` and `extractJPEGOrientation` with 0xFFE0/0xFFE1-shaped padding to verify bounded behavior on hostile inputs.
- Direct `_internal` coverage:
  - `extractHeadroomFromXMP returns null when APP marker has segmentLength=0/1`
  - `extractXMPFromJPEG returns null when APP marker has segmentLength=0/1`
  - `extractHeadroomFromXMP/extractXMPFromJPEG accept segmentLength=2 and return null cleanly`
  - `extractHeadroomFromXMP/extractXMPFromJPEG bail on adversarial buffer with 0xFFxx-shaped padding`

**Files changed**:
- `src/formats/JPEGGainmapDecoder.ts`
- `src/formats/JPEGGainmapDecoder.test.ts`

**Verification**:
- 66 JPEGGainmapDecoder tests passing.
- 1147 format tests passing (1 pre-existing skip).
- `npx tsc --noEmit` clean.
- Stash-revert with new tests against pre-fix source: 8 _internal tests fail (proving they would catch a regression in either direction).

**Known follow-up**: A defensive `segLen < 2` audit of `src/formats/JP2Decoder.ts:430-454` (JPEG 2000 marker walker) is a tracked improvement; not infinite-loopable, but `<2` could mis-align reads. Out of MED-28 scope.

## Issue #596: MED-30 — MPF IFD entry count unbounded

**Root cause**: `parseMPFEntries` in `src/formats/JPEGGainmapDecoder.ts` read a uint16 IFD entry count directly from the file and looped over it without any practical cap. Although HIGH-31's `ensureMPFRange` prevented out-of-bounds reads when the entry array didn't fit, a hostile file just large enough to satisfy the bounds check (~786 KB) could still force up to 65535 iterations, each performing 3 DataView reads — uncapped CPU work derived from attacker-controlled bytes. Two related uncapped paths existed:
- The 0xB001 NumberOfImages tag (previously capped at 65535 — the uint16 ceiling, not a practical cap)
- The 0xB002 `count / 16` derivation (when 0xB002 precedes 0xB001 or 0xB001 is absent)

**Fix**: Added `MAX_MPF_IFD_ENTRIES = 256` constant with inline rationale (CIPA DC-007 / ISO 21496-1 don't formally cap; real MPF gainmap JPEGs use 2–4 entries; 256 is two orders of magnitude above any practical file). Applied the cap to all three paths:
1. **IFD entry count** at IFD start, validated BEFORE the entry loop runs (prevents CPU work)
2. **0xB001 NumberOfImages**, tightened from the previous 65535 sanity cap
3. **0xB002 count/16 derivation** with a clearer error message ("MPEntry table implies N entries, exceeds practical cap 256") than the downstream buffer-overflow message

Each error is descriptive — names the actual count and the cap.

**Tests added** (`src/formats/JPEGGainmapDecoder.test.ts`):
- `MED-30: IFD entry count cap` describe block: 5 tests — entryCount=65535 (uint16 max), entryCount=257 (boundary), entryCount=256 (cap accepted), entryCount=4 (typical), error-message format check.
- `MED-30 round 2: 0xB002 count/16 derivation cap` describe block: 3 tests — count=4112 (implies 257), count=0xFFFFFFF0 (uint32-max-ish), count=4096 (implies exactly 256, cap error must not fire).
- Updated 4 existing 0xB001 tests for the new 256 cap (was 65535).

**Files changed**:
- `src/formats/JPEGGainmapDecoder.ts`
- `src/formats/JPEGGainmapDecoder.test.ts`

**Verification**:
- 75 JPEGGainmapDecoder tests passing (8 new for MED-30).
- 1156 format tests passing across 23 files (1 pre-existing skip).
- `npx tsc --noEmit` clean.
- Stash-revert confirms new tests would fail on master code.

**Behavior change**: The 0xB001 NumberOfImages cap was tightened from the uint16 ceiling (65535) to the practical cap (256). No real MPF file ships with 257+ sub-images, so this should not affect production decoding.

## Issue #597: MED-42 — Detected FPS calculation flawed for edge case

**Root cause**: `MediabunnyFrameExtractor.buildFrameIndex` guarded only against `lastTimestamp <= 0`. A single-frame video with non-zero PTS (typical for still-image "videos") fell through and applied the formula `N / (lastTimestamp + lastTimestamp/(N-1))`, which collapses to `1/(2*lastTimestamp)` for N=1 — a meaningless number (e.g. 1.0 FPS for a single frame at t=0.5s). FPS is mathematically indeterminate from a single frame.

**Fix**: Extracted pure helper `computeDetectedFps(N, lastTimestamp): number | null` that returns `null` for `N < 2` or `lastTimestamp <= 0`, and `(N-1) / lastTimestamp` (with snap-to-common-FPS) for `N >= 2`. The `(N-1)` denominator now correctly counts frame intervals. Consumers (`SessionMedia`, `VideoRepresentationLoader`, `VideoSourceNode`) already null-check `detectedFps` and fall back to defaults.

**Tests added** (`src/utils/media/MediabunnyFrameExtractor.test.ts`):
- 11 new pure-function tests in a new `computeDetectedFps (MED-42)` describe block: 0 frames, 1 frame at t=0, 1 frame at t>0 (the regression), N=2 with t=0, negative timestamp, 2 frames @ 30fps, 24 frames @ 24fps, 60 frames @ 60fps, snap to 23.976/29.97, uncommon (100) FPS pass-through.
- Existing single-frame integration test tightened from "either null or number" to strictly `null`.

**Files changed**:
- `src/utils/media/MediabunnyFrameExtractor.ts`
- `src/utils/media/MediabunnyFrameExtractor.test.ts`

**Verification**:
- 69 MediabunnyFrameExtractor tests passing.
- 4122 tests across utils/media + core/session + nodes/sources passing.
- Full suite: 26077 passing.
- `npx tsc --noEmit` clean.
- Stash-revert confirms 10 of 11 new tests fail on pre-fix code (the 11th is a tightened existing test that was always lenient enough to pass either way).

**Known follow-ups** (separate tickets, not blockers):
- Snap-to-common-FPS at `MediabunnyFrameExtractor.ts:111-117` aliases 24→23.976, 30→29.97, 60→59.94 due to wide tolerance (0.5) + first-match-wins ordering. New MED-42 tests codify the current behavior; a fix should change to nearest-match.
- For trimmed videos where first PTS is t0>0, the `(N-1)/lastTimestamp` formula understates FPS. Pre-existing assumption ("first frame at t=0") documented in JSDoc.

## Issue #598: LOW-24 — Midtone mask integer rounding precision

**Root cause**: The clarity effect's midtone weighting used a 256-entry uint8-indexed LUT looked up via `Math.round(luminance)`. Any two luminances in the same uint8 bin (e.g. 60.2 and 60.4) got the same mask weight, producing visible plateaus / banding in smooth gradients — particularly for HDR / float pipelines where the input precision exceeds 8 bits. Three call sites had the same defect: the worker (full-res + half-res clarity loops), `EffectProcessor` (sync, half-res, async-chunked), and `ViewerEffects.applyClarity` (consumed by `ClarityNode`).

**Fix**: Extracted a shared `computeMidtoneMaskValue(normalizedLum: number): number` helper in `src/utils/effects/effectProcessing.shared.ts` computing the smooth formula `1 - (|n - 0.5| * 2)^2` in float precision (mathematically identical to the LUT's shape but without quantization). All three call sites updated to use the shared helper. Worker and EffectProcessor inline the formula in tight per-pixel loops for performance; ViewerEffects calls the helper per pixel (less hot path). Plateau count on a 1024-sample sweep drops from 769 to 1 (the mathematical peak). Removed dead code: `EffectProcessor.midtoneMask` static cache + `getMidtoneMask()` method. Worker `getMidtoneMask` LUT retained for back-compat with tests.

**Tests added**:
- `src/workers/effectProcessor.worker.buffers.test.ts`: 6 LOW24-NNN tests covering edge cases, clamping, LUT-vs-formula consistency, plateau-free monotonic sweep, sub-pixel divergence from legacy lookup, 1024-step ramp.
- `src/utils/effects/EffectProcessor.test.ts`: EP-051 rewritten as behavioral midtone-peak test; EP-052 added as end-to-end precision test that builds a checkerboard near uint8 bin centers and asserts `applyEffects` output diverges from a legacy `LUT[Math.round(luma)]` reference.

**Files changed**:
- `src/utils/effects/effectProcessing.shared.ts` (new shared helper)
- `src/workers/effectProcessor.worker.ts`
- `src/utils/effects/EffectProcessor.ts`
- `src/ui/components/ViewerEffects.ts`
- `src/workers/effectProcessor.worker.buffers.test.ts`
- `src/utils/effects/EffectProcessor.test.ts`

**Verification**:
- 9486 tests across workers + utils/effects + ui/components + nodes/effects passing.
- 26083 tests passing in full suite.
- `npx tsc --noEmit` clean.
- Stash-revert confirms 6 LOW24 tests fail on pre-fix code.

## Issue #599: LOW-23 — Effect processor error stack unavailable in production

**Root cause**: `Error.name`, `Error.message`, and `Error.stack` are non-enumerable on V8/SpiderMonkey, so the structured-clone algorithm used by `Worker.postMessage` silently drops them when posting Error instances across worker boundaries. The main thread previously received bare `Error: <message>` with no source context, making production debugging hard.

**Fix**:
- `src/workers/effectProcessor.worker.ts`: explicitly capture `error.name`, `error.message`, `error.stack` as plain string fields in the catch block; protocol documented in header comment.
- `src/utils/WorkerPool.ts`: `handleWorkerMessage` rehydrates `Error.name` from the serialized payload alongside the already-rehydrated `stack`.
- `src/utils/effects/PrerenderBufferManager.ts`: `WorkerResultMessage` interface extended with optional `name`/`stack` fields; failure logging surfaces the rehydrated stack.

**Tests added (5)**:
- `src/workers/effectProcessor.worker.errors.test.ts` (new file, 4 tests):
  - EPW-ERR-001: error response includes message, name (`'TypeError'`), and stack as plain strings.
  - EPW-ERR-002: error response is structured-clone-safe (round-trips through JSON).
  - EPW-ERR-003: name field is always populated.
  - EPW-ERR-004: successful processing does not populate error fields.
- `src/utils/WorkerPool.test.ts`: WP-015b — consumer rehydrates `Error.name` and `Error.stack` from worker error payload.

**Files changed**:
- `src/workers/effectProcessor.worker.ts`
- `src/utils/WorkerPool.ts`
- `src/utils/effects/PrerenderBufferManager.ts`
- `src/workers/effectProcessor.worker.errors.test.ts` (new)
- `src/utils/WorkerPool.test.ts`

**Verification**:
- 588 tests across workers + utils/effects passing.
- 26089 tests passing in full suite.
- `npx tsc --noEmit` clean.
- Stash-revert confirms 3 of 5 new tests would fail on pre-fix code (EPW-ERR-001, EPW-ERR-003, WP-015b); 2 are sanity checks that pass either way.

**Known follow-up (separate ticket)**: `src/render/renderWorker.worker.ts` uses a different `renderError` protocol but has the same Error.stack-lost defect at lines ~258, 308, 336. Out of LOW-23 scope.

## Issue #600: MED-54 — Gamut mapping matrix working space undocumented

**Root cause**: Color matrices in `viewer.frag.glsl`, `common.wgsl`, `scene_analysis.wgsl`, `effectProcessing.shared.ts`, and `ShaderConstants.ts` had no inline documentation of source/destination color spaces, derivation references, or storage conventions. A future reader could not tell whether a matrix mapped Rec.709→AP1, AP1→Rec.709, Rec.2020→sRGB, etc. without re-deriving from constants. The `COLOR_PRIMARIES_MATRICES` JSDoc additionally claimed the matrices were derived "via the Bradford chromatic adaptation transform" — misleading because all entries share the D65 white point, so no CAT is involved.

**Fix**: Documented ~10 matrices with source space, destination space, derivation reference (BT.2020-2 + BT.709-6, SMPTE EG 432-1, BakingLab/ACES.hlsl, MJP AgX 0.13.5), GLSL/WGSL column-major storage convention, and cross-links between mirrored implementations. Annotated AgX inset/outset matrices and ACES Hill input/output matrices as NOT pure primary conversions (they are gamut-compression pairs and ODT-tuned composites respectively), so future readers don't treat them as interchangeable with canonical Rec.709→AP1 matrices. Corrected the misleading "Bradford CAT" JSDoc to clarify CAT is only required when source and destination white points differ. NO matrix values were changed.

**Tests added** (`src/render/__tests__/shaderMathColorPipeline.test.ts`):
11 new tests (`MED-54-001..011`) pinning matrix values against documented intent:
- Out-of-gamut signature for widening conversions (Rec.2020→sRGB red `r > 1`, P3→sRGB red mildly OOB)
- In-gamut signature for narrowing conversions (sRGB→P3, sRGB→Rec.2020)
- D65 white preservation across REC2020↔sRGB, P3↔sRGB
- `gamutMapRGB` clip behavior and identity (sRGB→sRGB falls through)
- AgX inset/outset preserves neutral axis (BT.709 working space)
- ACES Hill input/output preserves neutral on neutral input (BT.709→AP1 round-trip)
- Column-major mat3 storage convention pinned

**Files changed**:
- `src/render/shaders/viewer.frag.glsl`
- `src/render/webgpu/shaders/common.wgsl`
- `src/render/webgpu/shaders/scene_analysis.wgsl`
- `src/utils/effects/effectProcessing.shared.ts`
- `src/render/ShaderConstants.ts`
- `src/render/__tests__/shaderMathColorPipeline.test.ts`

**Verification**:
- 53 shaderMathColorPipeline tests passing.
- 2195 tests passing across src/render + src/utils/effects.
- `npx tsc --noEmit` clean.
- Reviewer numerically verified: REC2020→sRGB applied to (1,0,0) ≈ (1.66, -0.12, -0.02) — out-of-gamut signature confirmed; D65 preservation confirmed; SRGB→P3 narrowing confirmed.

**Known cosmetic follow-up**: 4th-decimal precision discrepancy between `ShaderConstants.ts` REC2020_TO_SRGB[3] (-0.5877) and GLSL/CPU mirrors (-0.5876). Pre-existing, no functional impact.

## Issue #601: CRIT-01 — HDR VideoFrame lifecycle unmanaged at call sites

**Root cause**: `getFrameHDR()` in `MediabunnyFrameExtractor` transfers VideoFrame ownership to the caller, but call sites had partial cleanup:
- `VideoSourceNode.fetchHDRFrame` closed the sample on the success path and in a `catch` block, but a dispose race (frameExtractor nulled while awaiting `getFrameHDR` or between `hdrSampleToIPImage` and `cache.set`) left the sample or IPImage leaking. Errors thrown by `cache.set` would also skip close().
- The HDR probe path closed `probeSample` outside the try/finally for `probeFrame.close()` — would be skipped if `toVideoFrame()` or `probeFrame.close()` threw.

VideoFrame is a GPU resource; missed close() leaks until process termination.

**Fix**:
- `VideoSourceNode.fetchHDRFrame` (`src/nodes/sources/VideoSourceNode.ts:1058-1113`): wrapped body in try/catch/finally so the VideoSample (always) and IPImage (when not yet transferred to cache) are released on every exit, including dispose-during-await races.
- HDR probe path (`src/utils/media/MediabunnyFrameExtractor.ts:311-396`): extracted `_probeInternals.closeProbePair(probeFrame, probeSample)` helper that guarantees both close() calls run regardless of which (if any) throws. Each per-call error is swallowed so a failure on one cleanup doesn't skip the other.
- JSDoc on `getFrameHDR` (`MediabunnyFrameExtractor.ts:782-810`) explicitly documents the ownership transfer with a recommended call pattern.

**Tests added** (8 total, all pass on the fix and 4 fail on master without it):
- `src/nodes/sources/VideoSourceNode.test.ts`:
  - `CRIT-01-VSN-001`: N=5 samples extracted → N closes (success path)
  - `CRIT-01-VSN-002` (sanity): sample closed when `hdrSampleToIPImage` throws
  - `CRIT-01-VSN-003` (regression): sample closed when `getFrameHDR` resolves AFTER `frameExtractor` nulled (dispose race during await) — fails on master
  - `CRIT-01-VSN-004` (sanity): graceful handling of `getFrameHDR` rejection
  - `CRIT-01-VSN-005` (regression): IPImage and sample both closed when dispose nulls `frameExtractor` between `hdrSampleToIPImage` and `cache.set`
  - `CRIT-01-VSN-006` (regression): sample closed when `frameExtractor` nulled while awaiting `getFrameHDR` — fails on master
- `src/utils/media/MediabunnyFrameExtractor.test.ts`:
  - `CRIT-01-MFE-001`: `closeProbePair` closes probeSample when `probeFrame.close()` throws — fails on master without try/finally
  - `CRIT-01-MFE-002`: `closeProbePair` closes probeSample when probeFrame is null (`toVideoFrame()` failure path)
  - `CRIT-01-MFE-003`: `closeProbePair` handles both close() failures without throwing — fails on master
  - `CRIT-01-MFE-004`: `closeProbePair` is a no-op when both arguments are null

**Files changed**:
- `src/nodes/sources/VideoSourceNode.ts`
- `src/utils/media/MediabunnyFrameExtractor.ts`
- `src/nodes/sources/VideoSourceNode.test.ts`
- `src/utils/media/MediabunnyFrameExtractor.test.ts`

**Verification**:
- `npx tsc --noEmit` clean.
- `src/utils/media + src/nodes/sources + src/ui/components`: 9860 tests passing (Round 1 baseline) + 4 helper-direct MFE tests (Round 2).
- Stash-revert confirms the fix is required: VSN-003, VSN-006, MFE-001, MFE-003 fail on pre-fix code.

**Note**: `ManagedVideoFrame.creationStack` and `enableLeakDetection` (FinalizationRegistry) already exist for runtime leak observability — no additional instrumentation needed beyond the call-site fix.

## Issue #602: MED-19 — HotReloadManager state capture not deep-cloned

**Root cause**: `HotReloadManager.reload()` captured plugin state via `plugin.getState()` and held the returned value across the dispose / re-import / re-activate window before passing it to the new plugin's `restoreState()`. The plugin contract states `getState()` should return a copy, but a misbehaving plugin returning a live reference would let:
1. Mutations during dispose/re-import leak into the snapshot.
2. The new plugin's `restoreState()` mutate the snapshot back into the old plugin's live state.
3. Async work in dispose hooks race with the captured reference.

**Fix**: Added `deepCloneState(state, pluginId)` helper that wraps the captured state in `structuredClone` before storing. Short-circuits `null`/`undefined`/primitives. On clone failure (functions, DOM nodes, classes — DataCloneError or other host errors), logs a `[hot-reload:${pluginId}]` warning with cause and falls back to the raw reference (preserves prior behavior, never silently swallows). Handles Maps, Sets, ArrayBuffers, typed arrays, and cycles natively via `structuredClone`. The snapshot is single-use: passed once to `restoreState()` then discarded, so post-restore mutation by the new plugin cannot leak back.

**Tests added** (`src/plugin/dev/HotReloadManager.test.ts`):
- `PHOT-022`: capture is independent of post-capture live mutations.
- `PHOT-023`: snapshot mutations by new plugin's `restoreState` do not leak to old live state.
- `PHOT-024`: `Map`, `Set`, `ArrayBuffer` survive the clone with new identities and equal contents.
- `PHOT-025`: non-cloneable state (function) → console.warn + falls back to raw reference.
- `PHOT-026`: `null` state passes through and is forwarded to `restoreState(null)`.
- `PHOT-027`: `undefined` state preserves "no state" sentinel — `restoreState` is not called.
- `PHOT-028`: primitives (number) pass through.

**Files changed**:
- `src/plugin/dev/HotReloadManager.ts`
- `src/plugin/dev/HotReloadManager.test.ts`

**Verification**:
- 214 plugin tests passing across 8 files (including 24 in HotReloadManager.test.ts).
- `npx tsc --noEmit` clean.
- Stash-revert confirms 4 of 7 new tests fail on pre-fix code (PHOT-022/023/024/025); 3 are contract documentation that pass either way (null/undefined/primitive short-circuit paths).

## Issue #603: MED-35 — AudioContext resume gap before isPlaying set

**Root cause**: `AudioPlaybackManager.play()` (and `playWithVideoFallback()`) awaited `audioContext.resume()` (or `videoElement.play()`) BEFORE setting `_isPlaying = true`. On the first user gesture, `audioContext.resume()` can take 10–30ms to settle, leaving any consumer reading `manager.isPlaying` during that window with stale `false` even though playback was already requested. AudioCoordinator papered over this with its own `_isPlaying` flag, but direct readers of `manager.isPlaying` got the wrong answer briefly.

**Fix** (Option A — optimistic synchronous flag):
- Set `_isPlaying = true`, `_startOffset`, `_startTime`, and emit `stateChanged('playing')` SYNCHRONOUSLY before awaiting `resume()` / `videoElement.play()`. Setting the time anchors keeps the `currentTime` getter consistent during the resume window.
- Introduced a `_playEpoch` monotonic counter incremented by `play()`, `pause()`, and (transitively via pause) `dispose()`. The in-flight `play()` snapshots its epoch and aborts cleanly post-await if it has been superseded — preventing a leaked source node when `pause()` runs during the resume gap.
- After `resume()` resolves, re-anchor `_startTime` to the current AudioContext time so elapsed-time math accounts for any time spent waiting on resume.
- On error: revert `_isPlaying` to false (only if the epoch hasn't been superseded) and let `handleError()` transition state to `'error'`.
- Updated AudioCoordinator's `isWebAudioActive` doc-comment: the coordinator's `_isPlaying` is kept (still needed for late-load and loop-wrap gap bridging — see AC-092 / AC-095) but is no longer documented as a workaround for the manager-side resume gap.

**Tests added** (`src/audio/AudioPlaybackManager.test.ts`):
- `APM-MED35-001`: `isPlaying` is set true SYNCHRONOUSLY before `resume()` resolves.
- `APM-MED35-002`: `stateChanged` event fires synchronously with `state='playing'` during a hung resume.
- `APM-MED35-003`: `resume()` rejection reverts `isPlaying` to false and emits an error event.
- `APM-MED35-004`: `pause()` called during the resume window leaves final state paused, no source node started.
- `APM-MED35-005`: sequential `play()` / `pause()` / `play()` — final state matches the last call; the second play starts a source node at the requested offset.
- `APM-MED35-006`: `resume()` rejection on a suspended context does not start a source node.
- `APM-MED35-007`: happy path (already-running context) — `resume()` is not called, no regression.

Existing AudioCoordinator tests `AC-090` and `AC-094` updated to reflect the new (correct) behavior: `manager.isPlaying` is now `true` synchronously rather than `false` during the resume window.

**Files changed**:
- `src/audio/AudioPlaybackManager.ts`
- `src/audio/AudioCoordinator.ts` (doc-comment only)
- `src/audio/AudioPlaybackManager.test.ts`
- `src/audio/AudioCoordinator.test.ts`

**Verification**:
- `npx vitest run src/audio src/core/session`: 3212 tests passing across 78 files.
- `npx vitest run src/audio/AudioPlaybackManager.test.ts`: 80 tests passing (73 existing + 7 new MED-35).
- `npx tsc --noEmit` clean.

## Issue #604: HIGH-25 — Topmost blend mode checks only first layer

**Root cause**: `compositeMultipleLayers` in `src/composite/BlendModes.ts` decided whether to take the "topmost" branch by reading `layers[0].blendMode` only. The check is correct under the documented stack-level uniformity invariant (`StackGroupNode` sets the composite mode at stack level via `getCompositeType()`, never per-layer divergently). However, a future bug that set `blendMode = 'topmost'` per-layer divergently would silently produce surprising rendering with no diagnostic.

**Fix**: Documented the stack-level uniformity invariant inline. Added a dev-mode-only invariant check (gated behind `import.meta.env?.DEV` so production build tree-shakes it away) that emits `console.warn` if either:
- `layers[0].blendMode === 'topmost'` but not every layer agrees, or
- A non-first layer carries `'topmost'` while `layers[0]` does not.
Each warning includes the offending mode list for debuggability. Production hot path is unchanged — `layers[0]` remains authoritative for the topmost branch.

**Tests added** (`src/composite/BlendModes.test.ts`, `BLD-TOPMOST-INV-001..005`):
- `001`: uniform `topmost` across all layers triggers no warning.
- `002`: `layers[0]='topmost'` with mixed modes warns in dev mode (and reports the offending mode list).
- `003`: a non-first layer `'topmost'` while `layers[0]` is something else also warns.
- `004`: rendering still uses `layers[0]` decision when the invariant holds (last visible layer wins).
- `005`: rendering still takes the topmost branch when `layers[0]='topmost'` even with divergent peers — production behavior unaffected by the warning.

**Files changed**:
- `src/composite/BlendModes.ts`
- `src/composite/BlendModes.test.ts`

**Verification**:
- 333 tests passing in `src/composite` + `src/nodes/groups`.
- `npx tsc --noEmit` clean.
- Reviewer confirmed test integrity: removing the invariant code causes BLD-TOPMOST-INV-002 and BLD-TOPMOST-INV-003 to fail; other three are contract pins that hold either way.
- StackGroupNode (`src/nodes/groups/StackGroupNode.ts:285-294`) short-circuits topmost via `getCompositeType()`, structurally guaranteeing the invariant for in-tree callers.

### Lap-2 follow-up (commit `d60b8f1`)

A subsequent review preferred structural enforcement over a runtime warning, on the grounds that the dev-only `console.warn` only fires when an invalid mix already exists, while the underlying problem is that `'topmost'` should never be selectable per-layer in the first place. The follow-up:

- Reverted the dev-mode `console.warn` invariant check in `compositeMultipleLayers` — production hot path is now identical to the original first-layer fast path with no warning code.
- Marked `compositeMultipleLayers` `@internal` in `src/composite/BlendModes.ts` to signal it is reserved for tests / future consolidation work and not the production stack-rendering path.
- Filtered `'topmost'` out of the per-layer blend-mode dropdown in `StackControl.ts` so the UI cannot produce a mixed-mode stack. `'topmost'` is now only ever produced by the stack-level setter `StackGroupNode.getCompositeType()`, which propagates uniformly.
- Deleted the five dev-warn invariant tests `BLD-TOPMOST-INV-001..005` (which pinned the runtime check that no longer exists). One scenario was migrated to `BLD-TOPMOST-006` to keep the "rendering still takes the topmost branch when the first layer is `'topmost'`" contract pinned without referencing the dev warning. New tests `STACK-U101/102/103` were added in `StackControl.test.ts` to assert the dropdown filter (no `'topmost'` option exposed, stack-level setter still produces uniform `'topmost'`, switching away from `'topmost'` propagates to all layers).
- The structural guarantees that remain are: (a) `StackGroupNode.compositeLayers` short-circuits via `getCompositeType()` so `compositeMultipleLayers` is never reached for `'topmost'` in the node-tree path, and (b) the per-layer dropdown can no longer surface `'topmost'`.

**Files updated in Lap-2**:
- `src/composite/BlendModes.ts`
- `src/ui/components/StackControl.ts`
- `src/composite/BlendModes.test.ts`
- `src/ui/components/StackControl.test.ts`

## Issue #605: LOW-07 — Clarity/sharpen sample raw texture (known trade-off)

**Root cause (documentation gap, not a code defect)**: The clarity (5x5 Gaussian) and sharpen (4-tap Laplacian) effects in the GLSL single-pass renderer intentionally sample `u_texture` (the raw input) rather than the post-color-pipeline value. True post-pipeline neighbour sampling would require an extra FBO + second render pass that the single-pass design deliberately avoids. The trade-off was undocumented in shader source — a future reader might "fix" it and silently change rendering quality.

**Fix (documentation-only, no rendering behavior change)**: Added inline rationale at every relevant call site explaining the trade-off, the FBO/extra-pass cost being avoided, quality implications (input encoding vs display-referred), and a "do not 'fix' this" warning:
- `src/render/shaders/viewer.frag.glsl` — clarity (~line 1297) and sharpen (~line 1514) — single-pass: samples raw input texture
- `src/render/webgpu/shaders/spatial_effects.wgsl` — clarity (multi-pass: samples its stage's input, which is pre-color-pipeline by stage ordering)
- `src/render/webgpu/shaders/spatial_effects_post.wgsl` — sharpen (multi-pass: samples post-color-pipeline due to `colorPipeline → sceneAnalysis → spatialEffectsPost → displayOutput` order; explicitly contrasted with GLSL behavior)
- `src/utils/effects/EffectProcessor.ts` — clarity (~line 1143) and sharpen (~line 1337) — CPU: operates on display-referred snapshot at function entry

**Tests added** (`src/render/shaders/claritySharpenDocs.test.ts`):
6 tests pinning the documentation phrases via `?raw` source imports. Each test loads the relevant source file as text and asserts specific phrases (`LOW-07`, `TRADE-OFF`, `raw input texture`, `color-pipeline`, `fbo`, `render pass`, `input encoding`/`display-referred`) within a 2500-char window before each anchor. If a future refactor strips the comments, the tests fail.

**Files changed**:
- `src/render/shaders/viewer.frag.glsl`
- `src/render/webgpu/shaders/spatial_effects.wgsl`
- `src/render/webgpu/shaders/spatial_effects_post.wgsl`
- `src/utils/effects/EffectProcessor.ts`
- `src/render/shaders/claritySharpenDocs.test.ts` (new)

**Verification**:
- 6 documentation-pinning tests passing.
- 139 tests passing in `src/render/shaders` + `src/utils/effects/EffectProcessor.test.ts`.
- `npx tsc --noEmit` clean.

## Issue #606: LogC4, AgX, Cineon, EXR data layers and the source probe gave wrong values

**Root cause**:
- **ARRI LogC4** (`TransferFunctions.ts`, `LogCurves.ts`): the constants did not match the ARRI specification. Code 0.2784 (18% grey) decoded to -0.022 and was shown as black. Tests only checked round trips, which a wrong curve passes too.
- **AgX**: the polynomial returns display-encoded values, but they were passed on as linear light, so the sRGB transfer was applied on top. 18% grey was shown at code 187 instead of 128.
- **Cineon linearize** (`u_linearizeLogType = 1`): the factor of 0.002 density per 10-bit code was applied to values normalized to 0-1. Code 470 gave 0.635 instead of 0.183.
- **EXR layers**: a layer without R/G/B/A/Y channels (`motion.u/v`) fell back to the main image, and `N.X/Y/Z` showed N.Y in all three channels. Data layers also went through the color primaries matrix.
- **Pixel probe, Source mode**: the value was read with `Math.round`, the coordinates with `Math.floor`, so a zoomed-in view often showed the neighbouring pixel.

**Fix**: LogC4 uses the published constants, AgX ends with `pow(x, 2.2)` in GLSL, WGSL and on the CPU, Cineon scales to code values first, vector layers map to R/G/B in component order without a primaries conversion, and the probe uses `displayToSourceCoordinates`. A layer that has nothing to display is refused.

**Tests added**: published curve points for LogC4 and Cineon, AgX code values, equal grey for all camera log inputs, layer mapping and values, the probe at 8x zoom, and GPU tests for Cineon and AgX.

## Issue #607: DWAA/DWAB and B44/B44A EXR files did not open, and one bad block rejected a whole file

**Root cause**:
- **DWAA/DWAB** (`EXRDWACodec.ts`): the codec did not follow the OpenEXR format. It read the block header as big-endian, so every real file failed with `Unsupported DWA version: 144115188075855870`. It also had no channel rules, no Y'CbCr conversion, no gamma/log curve and no run-length decoding of the coefficients. Its tests used hand-made blocks with the same mistakes.
- **B44/B44A**: not implemented.
- **Damaged files**: the first block that could not be read or decompressed aborted the decode, so an unfinished render could not be looked at.

**Fix**: The DWA codec is rewritten after OpenEXR's own decoder, and B44/B44A are added. Scanline and tiled images keep every block that can be read, the rest is transparent black, and a toast says how much is missing. The Huffman decoder that PIZ and DWA share reads its bits with integer operations, which makes a 4K PIZ frame about 2.5 times faster to decode.

**Tests added**: files written by the OpenEXR library with the pixels that it decodes from them (`scripts/generate-exr-lossy-fixtures.py`), codec unit tests, and truncated, unfinished and corrupt files for scanline, tiled and multi-part images.

**Known differences**: in lossy DWA channels about 0.2% of the samples differ from OpenEXR by one rounding step. B44 matches exactly.

## Issue #608: Deep EXR images were shown as noise

**Root cause** (`EXRDecoder.ts`, `decodeDeepScanlineImage`): the decoder expected the channels of one sample next to each other. OpenEXR stores a line channel by channel, each with all samples of that line, so colors were read from alpha and depth data and real files gave noise and NaN. Sample counts were taken as cumulative over the block instead of the line (wrong for ZIP, 16 lines per block), samples were composited in file order instead of by depth, channels were sorted by locale instead of file order, and deep parts of multi-part files failed because their part number was not skipped. The tests built files with the same wrong layout.

**Fix**: the chunk layout follows the OpenEXR file format, samples are sorted by `Z` and `ZBack` before compositing, layer selection works for deep images, multi-part files use the offset table of the part, and lines that cannot be read are reported as damage like in flat images.

**Tests added**: deep files written by the OpenEXR library with unsorted samples (`scripts/generate-exr-deep-fixtures.py`): no compression, RLE, ZIPS, a layer, no alpha, a multi-part file and a truncated file.

## Issue #609: Canon CR2 files did not show their preview

**Root cause** (`RAWPreviewDecoder.ts`): the preview was chosen by size in bytes. A CR2 also stores its sensor data as a lossless 14-bit JPEG, which is larger than the preview but cannot be shown by a browser, so the file failed to open. On an EOS 7D file the 19 MB sensor stream was chosen instead of the 2 MB, 5184x3456 preview.

**Fix**: the JPEG frame header is read. Only baseline, extended and progressive JPEG with 8 bits count, and the one with the most pixels wins. Two related gaps are closed as well: the camera orientation is written into a preview that has no EXIF data of its own, and ISO, exposure time, aperture and focal length are read from the EXIF IFD, where cameras store them.

**Tests added**: `RAW-T020` to `RAW-T025` in `RAWPreviewDecoder.test.ts`.

---

## Issue #610: EXR files without plain R, G, B channels did not open

**Root cause** (`EXRDecoder.ts`):
- Only channels named `R`, `G`, `B`, `A` or `Y` were shown by default. A file where every channel belongs to a named layer (Blender's multilayer files), or one with just `Z`, failed with "No supported channels found".
- In a multi-part file only the first part could be opened from the interface, and the file failed when that part held no colors.
- `Z` next to R, G, B was listed inside the RGBA layer, so there was no way to show it.
- UINT channels were skipped, and a file with nothing else was refused.
- A layer also took the channels of the layers below it: `beauty.spec.R` could replace `beauty.R`.

**Fix**: channels without a layer name that are not colors are layers of their own, all parts are listed as layers, and the layer that looks most like the finished image is shown first. UINT samples are read as numbers in scanline, tiled and deep images. Data layers of deep images take the nearest sample. An alpha channel on its own is shown as gray. The layer menu follows the order of the decoder instead of assuming an "RGBA" entry.

**Tests added**: `EXRLayers.reference.test.ts` with files from the OpenEXR library (`scripts/generate-exr-layer-fixtures.py`), `EXR-DEEPREF-006`, `CH-071b`.

**Verification**: the default picture of all 97 files in openexr-images is unchanged. Every layer of five of them, 27 in all, equals the values the OpenEXR library reads.

---

## Issue #611: Arrow keys moved the focus after a mouse click instead of stepping frames

**Root cause** (`KeyboardManager.ts`, `isKeyboardFocused`): a toolbar button or a tab that was clicked with the mouse should leave `Space` and the arrow keys to playback. The code told a click from keyboard focus by `:focus-visible`. Chrome turns `:focus-visible` on for the focused element as soon as any key goes down, before the page sees the event, so after a click the arrow keys walked along the toolbar and `Space` pressed the button again. The unit tests replaced `:focus-visible` with a fixed answer and did not notice.

**Fix**: `pointerFocus.ts` remembers which element got its focus from a click. Such an element does not count as keyboard-focused until the focus moves.

Also fixed, found by the same end-to-end tests:
- The Overlays menu showed the info strip and the FPS indicator as off at start although they are on, and its buttons did not tell assistive technology their state (`aria-pressed`).
- Annotations could not be exported from the Export menu: "Export Annotations (JSON)" and "(PDF)" appear only when there is something to export, and nothing told the menu that there was. "Import Annotations (JSON)" was hidden together with them.
- After choosing 50%, 100%, 200% or 400% in the zoom menu, or with a zoom key, the image could not be dragged: the viewer was still in "Fit" mode, which holds the image in the center. Zooming with the wheel was not affected.
- Flipping a still HDR image (EXR, DPX, Radiance HDR...), or rotating a square one, changed nothing on screen until something else caused a redraw: the viewer compares the image, its size and the shader settings to decide whether to draw again, and the flip was in none of them.
- A project file with an incomplete `cdl` block (older or written by hand) failed to open with "Cannot read properties of undefined". Missing values now get their defaults.
- In the Custom Key Bindings dialog the focus was lost after setting or resetting a key, so `Escape` no longer closed the dialog.
- A LUT loaded in the LUT Pipeline panel as File, Look or Display LUT turned the picture black. The LUT was stored as a 32-bit float texture with linear filtering, which WebGL allows only after an extension is turned on, and nothing turned it on in the context of the pipeline. Devices without the extension now use half floats.
- A LUT or an OCIO transform set while its shader was still compiling was not shown until something else caused a redraw.

**Tests added**: `PTRF-001` to `PTRF-010`, `FM-PTR-003`, `EXPORT-U100`, `EXPORT-U101`, `SER-016`, `SHORTCUT-U120`, `REN-ENC-010`, `RWP-SURF-004`, `VGLR-035`, `LUT-060` to `LUT-062`, `GCHAIN-U024`, `GCHAIN-U025`, `WLUT-020`, `GCHAIN-GPU-001` to `GCHAIN-GPU-003` (on a real GPU), one test each in `buildViewTab.test.ts` and `TransformManager.test.ts`, and about 160 end-to-end tests that had failed for long are repaired. A pull request now runs the end-to-end spec files it changes.

---

## Issue #612: 3D LUTs in .csp, .itx, .look and Houdini files mixed up red and blue

**Root cause** (`LUTFormats.ts`, `LUTLoader.ts`): two parts of the code disagreed on the order of the values in a 3D LUT. The GPU takes red as the fastest axis, as `.cube` files store it. The parsers and the CPU lookup took blue as the fastest axis and named `.cube` as the reason.
- `.csp`, `.itx`, `.look` and Houdini `.lut` files have red fastest. The parsers turned that around, so on screen the red input was looked up on the blue axis and the other way round. Gray stayed right, colors did not.
- The CPU lookup (`applyLUT3D`, `applyLUT3DTetrahedral`) read `.cube` files with the axes mixed up. It is used where there is no WebGL2, and for `.csp` files with a curve before the cube.
- `.3dl`, `.mga` and Nuke Vectorfield files have blue fastest. Here the two mistakes cancelled out.

Also in `.3dl` files:
- The highest value in the file counted as white. A print film LUT, where white is below the highest code, became too bright. Now the bit depth decides.
- Files from Lustre, with `3DMESH` and `Mesh` lines, failed to open.
- Decimal values were read as 0 without an error.

**Fix**: a `LUT3D` always has red as the fastest axis, and only the parsers of files with blue fastest convert the data. The order of each format was checked against the readers of OpenColorIO and OpenRV. `sample/test_lut.cube` was written in the wrong order too: it is a warm tint again.

**Tests added**: `LAXIS-001` for nine formats, `LAXIS-GPU-001` (the same LUT as `.cube`, `.itx`, `.csp` and `.3dl` on a real GPU and on the CPU), `L3DL-014` to `L3DL-018`.

---

## Issue #613: EXR files with HTJ2K compression did not open, and some HTJ2K images were scrambled

**Root cause**:
- OpenEXR 3.4 added the HTJ2K256 and HTJ2K32 compression types, which the decoder did not know.
- (`JP2WasmCodecs.ts`) The OpenJPH module returns the components of an image that has no color transform one after the other, but in the slots of an interleaved image. The lines of an RGBA, YCbCr or other such HTJ2K file (`.jph`, `.jhc`) ended up in the wrong places and channels. The test did not notice, because its file was written by the encoder of the same module, which makes the same mistake.

**Fix**: `EXRHTCodec.ts` reads the chunk header and hands the codestream to OpenJPH. `sampleIndexOf()` tells where each line of a component is, for EXR and for JPEG 2000 files. `rgba8.jhc` is written again in the order of the standard.

**Limits**: the module returns 16 bits per sample. Half channels are exact; choosing a float or integer channel gives an error that names it.

**Tests added**: `EXR-HT-001` to `EXR-HT-005` with files from the OpenEXR library (`scripts/generate-exr-ht-fixtures.py`), `JP2-REAL-004a` with a file that OpenJPEG reads without a difference.

---

## Issue #614: The Color Chart pattern was almost black

**Root cause** (`ProceduralSourceNode.ts`): the patch values were not those of the ColorChecker. They were much too dark, and the grey patches ran the wrong way.

**Fix**: the published sRGB values of the 24 patches.

---

## Issue #615: The pixel probe told a wrong luminance in cd/m²

**Root cause** (`PixelProbe.ts`): the Nits row multiplied the values by 203 as if they were linear light. On an SDR canvas they are sRGB-encoded, so middle grey read 94 cd/m² instead of 37. PQ and HLG sources read their code values.

**Fix**: `SignalLuminance.ts` decodes a reading from its signal (the output encoding of the canvas, or the transfer function of the file) and weighs the channels by its primaries.

**Tests added**: `NITS-001` to `NITS-011`, `PROBE-U170`, `HDR-PP-E041b`.

---

## Issue #616: Drago tone mapping never reached white

**Root cause** (`effectProcessing.shared.ts`, `viewer.frag.glsl`, `common.wgsl`): the published curve divides by `log10(1 + Lmax / Lwa)`, the code divides by `log2`. The scene peak ended at 0.301 and the default Brightness of 2.0 lifted it to 0.602, which is 204 of 255 on screen.

**Fix**: the default Brightness is `log2(10)` = 3.32 (`DEFAULT_DRAGO_BRIGHTNESS`), which makes the result equal to the published curve. The curve itself stays as it is, because `ToneMapping` nodes in saved graphs and API callers hold a brightness for its scale.

**Tests added**: `HDRTM-U_DRAGO_011` compares the operator with the formula of the paper.

---

## Issue #618: Opening an RV session warned about nodes that were not lost

**Root cause** (`GTOGraphLoader.ts`): every RV node without a graph node of its own counted as skipped. That included nodes whose settings are read straight from the file, such as `RVPaint` and `RVColor`, and nodes that desktop RV writes into every session at their defaults. So each session opened with a warning dialog, whether something was missing or not.

**Fix**: a skipped node has a reason. `read_as_settings` and `no_effect` are not reported; the warning names only nodes whose absence changes the result, such as an active `RVLookLUT` or a retime with a scale.

**Tests added**: `GTO-SKIP-001b` to `GTO-SKIP-001d` with `sample/test_session.rv`, and a check in `e2e/paint-coordinates.spec.ts`.

---

## Issue #619: Arrow keys did not step frames after Escape closed a panel

**Root cause** (`pointerFocus.ts`): a panel gives focus back to the button that opened it. After a mouse click on that button, focus that came back through `Escape` counted as keyboard focus, so the arrows moved along the toolbar.

**Fix**: a button that was clicked keeps counting as clicked when focus returns to it, unless a navigation key (`Tab`, arrows, `Home`, `End`) brought it there.

**Tests added**: `PTRF-006`, `PTRF-007`; `CROP-051` and `CROP-052` pass again.
