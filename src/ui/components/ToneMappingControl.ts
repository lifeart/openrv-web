/**
 * ToneMappingControl - Dropdown control for tone mapping operators
 *
 * Features:
 * - Toggle button with dropdown
 * - Tone mapping operator selector (Off, Reinhard, Filmic, ACES)
 * - Real-time preview of HDR content
 */

import { EventEmitter, type EventMap } from '../../utils/EventEmitter';
import { getIconSvg } from './shared/Icons';
import { createButton, setButtonActive } from './shared/Button';
import { createPanel, type Panel } from './shared/Panel';
import { PANEL_WIDTHS, SHADOWS, Z_INDEX } from './shared/theme';
import type { DisplayCapabilities } from '../../color/ColorProcessingFacade';
import { outsideClickRegistry, type OutsideClickDeregister } from '../../utils/ui/OutsideClickRegistry';

export type {
  ToneMappingOperator,
  ToneMappingState,
  ToneMappingOperatorInfo,
  HDROutputMode,
} from '../../core/types/effects';
export { DEFAULT_TONE_MAPPING_STATE, TONE_MAPPING_OPERATORS } from '../../core/types/effects';

import type {
  ToneMappingOperator,
  ToneMappingState,
  ToneMappingOperatorInfo,
  HDROutputMode,
} from '../../core/types/effects';
import { DEFAULT_DRAGO_BRIGHTNESS, DEFAULT_TONE_MAPPING_STATE, TONE_MAPPING_OPERATORS } from '../../core/types/effects';

/**
 * Events emitted by ToneMappingControl
 */
export interface ToneMappingControlEvents extends EventMap {
  stateChanged: ToneMappingState;
  hdrModeChanged: { mode: HDROutputMode; previousMode: HDROutputMode };
  /** Display peak luminance in cd/m², or null for automatic. */
  hdrPeakNitsChanged: { peakNits: number | null };
}

/**
 * ToneMappingControl component
 */
export class ToneMappingControl extends EventEmitter<ToneMappingControlEvents> {
  private container: HTMLElement;
  private dropdownPanel: Panel;
  private dropdown: HTMLElement;
  private isDropdownOpen = false;
  private toggleButton: HTMLButtonElement;
  private operatorButtons: Map<ToneMappingOperator, HTMLButtonElement> = new Map();
  private boundHandleReposition: () => void;
  private deregisterDismiss: OutsideClickDeregister | null = null;

  private state: ToneMappingState = { ...DEFAULT_TONE_MAPPING_STATE };

  // Per-operator parameter section
  private parameterSection: HTMLElement | null = null;

  // HDR output mode
  private capabilities: DisplayCapabilities | undefined;
  private hdrOutputMode: HDROutputMode = 'sdr';
  private hdrSection: HTMLElement | null = null;
  private hdrModeButtons: Map<HDROutputMode, HTMLButtonElement> = new Map();
  private hdrModeSource: (() => HDROutputMode) | null = null;
  private hdrPeakInput: HTMLInputElement | null = null;
  private hdrPeakNits: number | null = null;

  constructor(capabilities?: DisplayCapabilities) {
    super();
    this.capabilities = capabilities;
    this.boundHandleReposition = () => this.positionDropdown();
    // Outside-click and Escape dismiss are handled by OutsideClickRegistry.

    // Create container
    this.container = document.createElement('div');
    this.container.className = 'tone-mapping-control';
    this.container.style.cssText = `
      position: relative;
      display: flex;
      align-items: center;
    `;

    // Create toggle button via shared createButton (icon variant). Override
    // base color to `text-muted` so existing TONE-U021 cssText assertion
    // continues to pass (icon variant defaults to `text-secondary`).
    const iconHtml = `${getIconSvg('sun', 'sm')} <span>Tone Map</span> ${getIconSvg('chevron-down', 'sm')}`;
    this.toggleButton = createButton('', () => this.toggleDropdown(), {
      variant: 'icon',
      title: 'Tone mapping for HDR content (Shift+Alt+J)',
    });
    this.toggleButton.className = 'tone-mapping-toggle';
    this.toggleButton.dataset.testid = 'tone-mapping-control-button';
    this.toggleButton.innerHTML = iconHtml;
    this.toggleButton.setAttribute('aria-label', 'Tone mapping options');
    this.toggleButton.setAttribute('aria-haspopup', 'menu');
    this.toggleButton.setAttribute('aria-expanded', 'false');
    this.toggleButton.setAttribute('aria-pressed', 'false');
    // Override variant base color to `text-muted` and tune padding/gap.
    this.toggleButton.style.color = 'var(--text-muted)';
    this.toggleButton.style.padding = '6px 10px';
    this.toggleButton.style.gap = '4px';
    this.toggleButton.style.fontSize = '12px';

    this.container.appendChild(this.toggleButton);

    // Create dropdown via shared createPanel for consistent z-index + chrome.
    // We don't drive show/hide through the panel handle because the existing
    // dropdown uses custom flip-up positioning + viewport clamping that
    // shared/Panel.show doesn't replicate. We just take the styled element.
    this.dropdownPanel = createPanel({ width: PANEL_WIDTHS.narrow });
    this.dropdown = this.dropdownPanel.element;
    this.dropdown.classList.add('tone-mapping-dropdown');
    this.dropdown.dataset.testid = 'tone-mapping-dropdown';
    this.dropdown.setAttribute('role', 'menu');
    this.dropdown.setAttribute('aria-label', 'Tone mapping operators');
    // Override panel padding/border-radius for the dropdown variant.
    this.dropdown.style.borderRadius = '4px';
    this.dropdown.style.padding = '8px';
    this.dropdown.style.boxShadow = SHADOWS.dropdown;
    this.dropdown.style.zIndex = String(Z_INDEX.dropdown);
    // Confirm width is narrow (createPanel sets it but be explicit).
    this.dropdown.style.width = '';
    this.dropdown.style.minWidth = PANEL_WIDTHS.narrow;

    this.createDropdownContent();
  }

  private createDropdownContent(): void {
    // Enable/disable toggle
    const enableRow = document.createElement('div');
    enableRow.style.cssText = `
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 6px 8px;
      margin-bottom: 8px;
      background: var(--bg-hover);
      border-radius: 4px;
    `;

    const enableLabel = document.createElement('span');
    enableLabel.textContent = 'Enable Tone Mapping';
    enableLabel.style.cssText = 'color: var(--text-primary); font-size: 11px;';

    const enableCheckbox = document.createElement('input');
    enableCheckbox.type = 'checkbox';
    enableCheckbox.checked = this.state.enabled;
    enableCheckbox.dataset.testid = 'tone-mapping-enable-checkbox';
    enableCheckbox.style.cssText = 'cursor: pointer;';
    enableCheckbox.addEventListener('change', () => {
      this.setEnabled(enableCheckbox.checked);
    });

    enableRow.appendChild(enableLabel);
    enableRow.appendChild(enableCheckbox);
    this.dropdown.appendChild(enableRow);

    // Operator selector section
    const operatorSection = document.createElement('div');
    operatorSection.style.cssText = `
      margin-bottom: 10px;
    `;

    const operatorLabel = document.createElement('div');
    operatorLabel.textContent = 'Operator';
    operatorLabel.style.cssText = `
      color: var(--text-secondary);
      font-size: 10px;
      text-transform: uppercase;
      margin-bottom: 6px;
    `;
    operatorSection.appendChild(operatorLabel);

    const operatorList = document.createElement('div');
    operatorList.style.cssText = `
      display: flex;
      flex-direction: column;
      gap: 4px;
    `;

    for (const operator of TONE_MAPPING_OPERATORS) {
      const btn = document.createElement('button');
      btn.dataset.operator = operator.key;
      btn.dataset.testid = `tone-mapping-operator-${operator.key}`;
      btn.setAttribute('role', 'menuitemradio');
      btn.setAttribute('aria-checked', this.state.operator === operator.key ? 'true' : 'false');
      btn.setAttribute('aria-label', `${operator.label}: ${operator.description}`);
      btn.style.cssText = `
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        padding: 6px 8px;
        border: 1px solid var(--border-secondary);
        border-radius: 3px;
        background: var(--bg-secondary);
        color: var(--text-secondary);
        font-size: 11px;
        cursor: pointer;
        transition: all 0.12s ease;
        text-align: left;
      `;

      const labelSpan = document.createElement('span');
      labelSpan.textContent = operator.label;
      labelSpan.style.cssText = 'font-weight: 500; color: var(--text-primary);';

      const descSpan = document.createElement('span');
      descSpan.textContent = operator.description;
      descSpan.style.cssText = 'font-size: 10px; color: var(--text-secondary); margin-top: 2px;';

      btn.appendChild(labelSpan);
      btn.appendChild(descSpan);

      btn.addEventListener('click', () => {
        this.setOperator(operator.key);
      });

      btn.addEventListener('pointerenter', () => {
        if (this.state.operator !== operator.key) {
          btn.style.background = 'var(--border-primary)';
        }
      });

      btn.addEventListener('pointerleave', () => {
        if (this.state.operator !== operator.key) {
          btn.style.background = 'var(--bg-secondary)';
        }
      });

      this.operatorButtons.set(operator.key, btn);
      operatorList.appendChild(btn);
    }

    operatorSection.appendChild(operatorList);
    this.dropdown.appendChild(operatorSection);

    // Per-operator parameter sliders
    this.parameterSection = this.createParameterSection();
    this.dropdown.appendChild(this.parameterSection);
    this.updateParameterVisibility();

    // HDR Output section (only shown when HDR is available)
    this.createHDRSection();

    // Initial update
    this.updateOperatorButtons();
    this.updateButtonState();
  }

  private createHDRSection(): void {
    const caps = this.capabilities;
    // Only show on an HDR display with at least one native WebGL HDR output.
    const extendedAvailable = !!caps?.webglDrawingBufferStorage && !!caps?.canvasExtendedHDR;
    if (!caps || !caps.displayHDR || (!caps.webglHLG && !caps.webglPQ && !extendedAvailable)) return;

    this.hdrSection = document.createElement('div');
    this.hdrSection.dataset.testid = 'hdr-output-section';
    this.hdrSection.style.cssText = `
      margin-bottom: 10px;
      border-top: 1px solid var(--border-secondary);
      padding-top: 8px;
    `;

    const hdrLabel = document.createElement('div');
    hdrLabel.textContent = 'HDR Output';
    hdrLabel.style.cssText = `
      color: var(--text-secondary);
      font-size: 10px;
      text-transform: uppercase;
      margin-bottom: 6px;
    `;
    this.hdrSection.appendChild(hdrLabel);

    const hdrList = document.createElement('div');
    hdrList.style.cssText = `
      display: flex;
      flex-direction: column;
      gap: 4px;
    `;

    const hdrModes: { key: HDROutputMode; label: string; description: string; available: boolean }[] = [
      { key: 'sdr', label: 'SDR', description: 'Standard dynamic range', available: true },
      { key: 'hlg', label: 'HLG', description: 'Hybrid Log-Gamma (rec2100-hlg)', available: caps.webglHLG },
      { key: 'pq', label: 'PQ', description: 'Perceptual Quantizer (rec2100-pq)', available: caps.webglPQ },
      {
        key: 'extended',
        label: 'Extended',
        description: 'Extended-range sRGB / P3 (float16 canvas)',
        available: extendedAvailable,
      },
    ];

    for (const mode of hdrModes) {
      if (!mode.available) continue;

      const btn = document.createElement('button');
      btn.dataset.hdrMode = mode.key;
      btn.dataset.testid = `hdr-mode-${mode.key}`;
      btn.setAttribute('role', 'menuitemradio');
      btn.setAttribute('aria-checked', this.hdrOutputMode === mode.key ? 'true' : 'false');
      btn.setAttribute('aria-label', `${mode.label}: ${mode.description}`);
      btn.style.cssText = `
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        padding: 6px 8px;
        border: 1px solid var(--border-secondary);
        border-radius: 3px;
        background: var(--bg-secondary);
        color: var(--text-secondary);
        font-size: 11px;
        cursor: pointer;
        transition: all 0.12s ease;
        text-align: left;
      `;

      const labelSpan = document.createElement('span');
      labelSpan.textContent = mode.label;
      labelSpan.style.cssText = 'font-weight: 500; color: var(--text-primary);';

      const descSpan = document.createElement('span');
      descSpan.textContent = mode.description;
      descSpan.style.cssText = 'font-size: 10px; color: var(--text-secondary); margin-top: 2px;';

      btn.appendChild(labelSpan);
      btn.appendChild(descSpan);

      btn.addEventListener('click', () => {
        this.setHDROutputMode(mode.key);
      });

      btn.addEventListener('pointerenter', () => {
        if (this.hdrOutputMode !== mode.key) {
          btn.style.background = 'var(--border-primary)';
        }
      });

      btn.addEventListener('pointerleave', () => {
        if (this.hdrOutputMode !== mode.key) {
          btn.style.background = 'var(--bg-secondary)';
        }
      });

      this.hdrModeButtons.set(mode.key, btn);
      hdrList.appendChild(btn);
    }

    this.hdrSection.appendChild(hdrList);
    this.hdrSection.appendChild(this.createHDRPeakRow());
    this.dropdown.appendChild(this.hdrSection);
    this.updateHDRModeButtons();
  }

  /**
   * Display peak brightness input. Empty = automatic (system-reported
   * headroom, else a 1000 cd/m² default). Headroom = peak / 203 cd/m².
   */
  private createHDRPeakRow(): HTMLElement {
    const row = document.createElement('label');
    row.dataset.testid = 'hdr-peak-nits-row';
    row.style.cssText = `
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-top: 8px;
      font-size: 11px;
      color: var(--text-secondary);
    `;
    row.title = 'Peak brightness of this HDR display in nits. Leave empty to use the system value or 1000.';

    const label = document.createElement('span');
    label.textContent = 'Display peak (nits)';
    row.appendChild(label);

    const input = document.createElement('input');
    input.type = 'number';
    input.min = '80';
    input.max = '10000';
    input.step = '50';
    input.placeholder = 'Auto';
    input.dataset.testid = 'hdr-peak-nits-input';
    input.setAttribute('aria-label', 'HDR display peak brightness in nits (empty for automatic)');
    input.style.cssText = `
      width: 70px;
      padding: 2px 4px;
      background: var(--bg-secondary);
      border: 1px solid var(--border-secondary);
      border-radius: 3px;
      color: var(--text-primary);
      font-size: 11px;
    `;
    input.value = this.hdrPeakNits === null ? '' : String(this.hdrPeakNits);
    input.addEventListener('change', () => {
      const raw = input.value.trim();
      const parsed = raw === '' ? null : Number(raw);
      const peakNits = parsed === null || !Number.isFinite(parsed) ? null : Math.min(10000, Math.max(80, parsed));
      input.value = peakNits === null ? '' : String(peakNits);
      if (peakNits === this.hdrPeakNits) return;
      this.hdrPeakNits = peakNits;
      this.emit('hdrPeakNitsChanged', { peakNits });
    });
    this.hdrPeakInput = input;
    row.appendChild(input);
    return row;
  }

  /** Set the displayed peak-nits value without emitting (null = automatic). */
  setHDRPeakNits(peakNits: number | null): void {
    this.hdrPeakNits = peakNits;
    if (this.hdrPeakInput) {
      this.hdrPeakInput.value = peakNits === null ? '' : String(peakNits);
    }
  }

  /**
   * Read the renderer's actual HDR output mode on demand so the buttons never
   * disagree with the drawing buffer (the renderer can pick a mode on its own
   * at startup or after a display change).
   */
  setHDROutputModeSource(source: () => HDROutputMode): void {
    this.hdrModeSource = source;
    this.syncHDROutputModeFromSource();
  }

  private syncHDROutputModeFromSource(): void {
    if (this.hdrModeSource) {
      this.syncHDROutputMode(this.hdrModeSource());
    }
  }

  /**
   * Rebuild the HDR section after display capabilities changed (e.g. the
   * window moved between an SDR and an HDR display).
   */
  refreshCapabilities(capabilities?: DisplayCapabilities): void {
    if (capabilities) this.capabilities = capabilities;
    this.hdrSection?.remove();
    this.hdrSection = null;
    this.hdrModeButtons.clear();
    this.hdrPeakInput = null;
    this.createHDRSection();
    this.syncHDROutputModeFromSource();
  }

  private createParameterSection(): HTMLElement {
    const container = document.createElement('div');
    container.dataset.testid = 'tone-mapping-params';
    container.style.cssText = `
      margin-bottom: 10px;
      border-top: 1px solid var(--border-secondary);
      padding-top: 8px;
    `;

    return container;
  }

  private createSlider(
    label: string,
    min: number,
    max: number,
    step: number,
    value: number,
    onChange: (value: number) => void,
  ): HTMLElement {
    // Derive display precision from step value (e.g. step=0.1 → 1 decimal, step=0.01 → 2 decimals)
    const stepStr = String(step);
    const decimals = stepStr.includes('.') ? stepStr.split('.')[1]!.length : 0;

    const row = document.createElement('div');
    row.style.cssText = `
      display: flex;
      flex-direction: column;
      gap: 2px;
      margin-bottom: 6px;
    `;

    const labelRow = document.createElement('div');
    labelRow.style.cssText = `
      display: flex;
      justify-content: space-between;
      align-items: center;
    `;

    const labelSpan = document.createElement('span');
    labelSpan.textContent = label;
    labelSpan.style.cssText = 'color: var(--text-primary); font-size: 10px;';

    const valueSpan = document.createElement('span');
    valueSpan.textContent = value.toFixed(decimals);
    valueSpan.style.cssText = 'color: var(--text-secondary); font-size: 10px;';

    labelRow.appendChild(labelSpan);
    labelRow.appendChild(valueSpan);

    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = String(min);
    slider.max = String(max);
    slider.step = String(step);
    slider.value = String(value);
    slider.style.cssText = `
      width: 100%;
      cursor: pointer;
      height: 4px;
    `;

    slider.addEventListener('input', () => {
      const newValue = parseFloat(slider.value);
      valueSpan.textContent = newValue.toFixed(decimals);
      onChange(newValue);
    });

    row.appendChild(labelRow);
    row.appendChild(slider);

    return row;
  }

  private updateParameterVisibility(): void {
    if (!this.parameterSection) return;

    // Clear existing content
    this.parameterSection.innerHTML = '';

    const op = this.state.operator;

    if (op === 'reinhard') {
      this.parameterSection.style.display = 'block';

      const paramLabel = document.createElement('div');
      paramLabel.textContent = 'Reinhard Parameters';
      paramLabel.style.cssText = `
        color: var(--text-secondary);
        font-size: 10px;
        text-transform: uppercase;
        margin-bottom: 6px;
      `;
      this.parameterSection.appendChild(paramLabel);

      const whitePointSlider = this.createSlider(
        'White Point',
        0.5,
        10.0,
        0.1,
        this.state.reinhardWhitePoint ?? 4.0,
        (value) => {
          this.state.reinhardWhitePoint = value;
          this.emit('stateChanged', { ...this.state });
        },
      );
      this.parameterSection.appendChild(whitePointSlider);
    } else if (op === 'filmic') {
      this.parameterSection.style.display = 'block';

      const paramLabel = document.createElement('div');
      paramLabel.textContent = 'Filmic Parameters';
      paramLabel.style.cssText = `
        color: var(--text-secondary);
        font-size: 10px;
        text-transform: uppercase;
        margin-bottom: 6px;
      `;
      this.parameterSection.appendChild(paramLabel);

      const exposureBiasSlider = this.createSlider(
        'Exposure Bias',
        0.5,
        8.0,
        0.1,
        this.state.filmicExposureBias ?? 2.0,
        (value) => {
          this.state.filmicExposureBias = value;
          this.emit('stateChanged', { ...this.state });
        },
      );
      this.parameterSection.appendChild(exposureBiasSlider);

      const whitePointSlider = this.createSlider(
        'White Point',
        2.0,
        20.0,
        0.1,
        this.state.filmicWhitePoint ?? 11.2,
        (value) => {
          this.state.filmicWhitePoint = value;
          this.emit('stateChanged', { ...this.state });
        },
      );
      this.parameterSection.appendChild(whitePointSlider);
    } else if (op === 'drago') {
      this.parameterSection.style.display = 'block';

      const paramLabel = document.createElement('div');
      paramLabel.textContent = 'Drago Parameters';
      paramLabel.style.cssText = `
        color: var(--text-secondary);
        font-size: 10px;
        text-transform: uppercase;
        margin-bottom: 6px;
      `;
      this.parameterSection.appendChild(paramLabel);

      const biasSlider = this.createSlider('Bias', 0.5, 1.0, 0.01, this.state.dragoBias ?? 0.85, (value) => {
        this.state.dragoBias = value;
        this.emit('stateChanged', { ...this.state });
      });
      this.parameterSection.appendChild(biasSlider);

      const brightnessSlider = this.createSlider(
        'Brightness',
        0.5,
        5.0,
        0.1,
        this.state.dragoBrightness ?? DEFAULT_DRAGO_BRIGHTNESS,
        (value) => {
          this.state.dragoBrightness = value;
          this.emit('stateChanged', { ...this.state });
        },
      );
      this.parameterSection.appendChild(brightnessSlider);
    } else {
      // Other operators (aces, agx, pbrNeutral, gt, acesHill, off): hide the section
      this.parameterSection.style.display = 'none';
    }
  }

  private updateHDRModeButtons(): void {
    for (const [key, btn] of this.hdrModeButtons) {
      const isSelected = key === this.hdrOutputMode;
      btn.setAttribute('aria-checked', isSelected ? 'true' : 'false');

      if (isSelected) {
        btn.style.background = 'var(--accent-primary)';
        btn.style.borderColor = 'var(--accent-primary)';
        const labelSpan = btn.querySelector('span:first-child') as HTMLSpanElement;
        const descSpan = btn.querySelector('span:last-child') as HTMLSpanElement;
        if (labelSpan) labelSpan.style.color = '#fff';
        if (descSpan) descSpan.style.color = 'rgba(255, 255, 255, 0.8)';
      } else {
        btn.style.background = 'var(--bg-secondary)';
        btn.style.borderColor = 'var(--border-secondary)';
        const labelSpan = btn.querySelector('span:first-child') as HTMLSpanElement;
        const descSpan = btn.querySelector('span:last-child') as HTMLSpanElement;
        if (labelSpan) labelSpan.style.color = 'var(--text-primary)';
        if (descSpan) descSpan.style.color = 'var(--text-secondary)';
      }
    }
  }

  /**
   * Set HDR output mode
   */
  setHDROutputMode(mode: HDROutputMode): void {
    this.syncHDROutputModeFromSource();
    if (this.hdrOutputMode === mode) return;
    const previousMode = this.hdrOutputMode;
    this.hdrOutputMode = mode;
    this.updateHDRModeButtons();
    this.emit('hdrModeChanged', { mode, previousMode });
  }

  /**
   * Sync HDR output mode from external source without emitting events.
   * Use this to revert the UI when the renderer rejects a mode change.
   */
  syncHDROutputMode(mode: HDROutputMode): void {
    if (this.hdrOutputMode === mode) return;
    this.hdrOutputMode = mode;
    this.updateHDRModeButtons();
  }

  /**
   * Get current HDR output mode
   */
  getHDROutputMode(): HDROutputMode {
    return this.hdrOutputMode;
  }

  private updateButtonState(): void {
    const enabled = this.state.enabled && this.state.operator !== 'off';
    this.toggleButton.setAttribute('aria-pressed', String(enabled));
    // Toggle the 'active' class so createButton's hover/leave handlers
    // respect the active state and don't override it on pointerleave.
    setButtonActive(this.toggleButton, enabled, 'icon');
    if (enabled) {
      this.toggleButton.style.background = 'rgba(var(--accent-primary-rgb), 0.15)';
      this.toggleButton.style.borderColor = 'var(--accent-primary)';
      this.toggleButton.style.color = 'var(--accent-primary)';
    } else {
      this.toggleButton.style.background = 'transparent';
      this.toggleButton.style.borderColor = 'transparent';
      this.toggleButton.style.color = 'var(--text-muted)';
    }
  }

  private updateOperatorButtons(): void {
    for (const [key, btn] of this.operatorButtons) {
      const isSelected = key === this.state.operator;
      btn.setAttribute('aria-checked', isSelected ? 'true' : 'false');

      if (isSelected) {
        btn.style.background = 'var(--accent-primary)';
        btn.style.borderColor = 'var(--accent-primary)';
        const labelSpan = btn.querySelector('span:first-child') as HTMLSpanElement;
        const descSpan = btn.querySelector('span:last-child') as HTMLSpanElement;
        if (labelSpan) labelSpan.style.color = '#fff';
        if (descSpan) descSpan.style.color = 'rgba(255, 255, 255, 0.8)';
      } else {
        btn.style.background = 'var(--bg-secondary)';
        btn.style.borderColor = 'var(--border-secondary)';
        const labelSpan = btn.querySelector('span:first-child') as HTMLSpanElement;
        const descSpan = btn.querySelector('span:last-child') as HTMLSpanElement;
        if (labelSpan) labelSpan.style.color = 'var(--text-primary)';
        if (descSpan) descSpan.style.color = 'var(--text-secondary)';
      }
    }
  }

  private updateEnableCheckbox(): void {
    const checkbox = this.dropdown.querySelector('input[type="checkbox"]') as HTMLInputElement;
    if (checkbox) {
      checkbox.checked = this.state.enabled;
    }
  }

  private toggleDropdown(): void {
    this.isDropdownOpen = !this.isDropdownOpen;
    this.toggleButton.setAttribute('aria-expanded', this.isDropdownOpen ? 'true' : 'false');
    if (this.isDropdownOpen) {
      this.syncHDROutputModeFromSource();
      if (!document.body.contains(this.dropdown)) {
        document.body.appendChild(this.dropdown);
      }
      this.dropdown.style.display = 'block';
      this.positionDropdown();
      this.deregisterDismiss = outsideClickRegistry.register({
        elements: [this.container, this.dropdown],
        onDismiss: () => this.closeDropdown(),
        dismissOn: 'click',
      });
      window.addEventListener('resize', this.boundHandleReposition);
      window.addEventListener('scroll', this.boundHandleReposition, true);
    } else {
      this.closeDropdown();
    }
  }

  private closeDropdown(): void {
    this.isDropdownOpen = false;
    this.toggleButton.setAttribute('aria-expanded', 'false');
    this.dropdown.style.display = 'none';
    this.deregisterDismiss?.();
    this.deregisterDismiss = null;
    window.removeEventListener('resize', this.boundHandleReposition);
    window.removeEventListener('scroll', this.boundHandleReposition, true);
  }

  private positionDropdown(): void {
    const rect = this.toggleButton.getBoundingClientRect();
    const dropdownRect = this.dropdown.getBoundingClientRect();
    const viewportPadding = 8;

    let top = rect.bottom + 4;
    let left = rect.left;

    // Prefer rendering below, then flip above if needed.
    if (top + dropdownRect.height > window.innerHeight - viewportPadding) {
      top = rect.top - dropdownRect.height - 4;
    }

    // Clamp to viewport edges.
    if (top < viewportPadding) {
      top = viewportPadding;
    }
    if (left + dropdownRect.width > window.innerWidth - viewportPadding) {
      left = window.innerWidth - dropdownRect.width - viewportPadding;
    }
    if (left < viewportPadding) {
      left = viewportPadding;
    }

    this.dropdown.style.top = `${top}px`;
    this.dropdown.style.left = `${left}px`;
  }

  /**
   * Set tone mapping enabled state
   */
  setEnabled(enabled: boolean): void {
    if (this.state.enabled === enabled) return;
    this.state.enabled = enabled;
    // When enabling and operator is 'off', auto-select a default operator
    // so that checking the enable checkbox has a visible effect (fix #114).
    if (enabled && this.state.operator === 'off') {
      const fallback = TONE_MAPPING_OPERATORS.find((op) => op.key !== 'off');
      if (fallback) {
        this.state.operator = fallback.key;
        this.updateOperatorButtons();
        this.updateParameterVisibility();
      }
    }
    this.updateButtonState();
    this.updateEnableCheckbox();
    this.emit('stateChanged', { ...this.state });
  }

  /**
   * Set tone mapping operator
   */
  setOperator(operator: ToneMappingOperator): void {
    if (this.state.operator === operator) return;
    this.state.operator = operator;
    // Auto-enable when selecting a non-off operator
    if (operator !== 'off' && !this.state.enabled) {
      this.state.enabled = true;
      this.updateEnableCheckbox();
    }
    // Auto-disable when selecting 'off'
    if (operator === 'off' && this.state.enabled) {
      this.state.enabled = false;
      this.updateEnableCheckbox();
    }
    this.updateOperatorButtons();
    this.updateButtonState();
    this.updateParameterVisibility();
    this.emit('stateChanged', { ...this.state });
  }

  /**
   * Toggle tone mapping on/off.
   *
   * When enabling and the operator is 'off', automatically selects a default
   * operator ('reinhard') so the shortcut has an immediate visible effect.
   * When disabling, the operator is preserved so re-enabling restores it.
   */
  toggle(): void {
    const willEnable = !this.state.enabled;
    if (willEnable && this.state.operator === 'off') {
      // Pick the first non-'off' operator as a sensible default
      const fallback = TONE_MAPPING_OPERATORS.find((op) => op.key !== 'off');
      if (fallback) {
        this.state.operator = fallback.key;
        this.updateOperatorButtons();
        this.updateParameterVisibility();
      }
    }
    this.setEnabled(willEnable);
  }

  /**
   * Get current state
   */
  getState(): ToneMappingState {
    return { ...this.state };
  }

  /**
   * Set state
   */
  setState(state: Partial<ToneMappingState>): void {
    let changed = false;
    if (state.enabled !== undefined && state.enabled !== this.state.enabled) {
      this.state.enabled = state.enabled;
      changed = true;
    }
    if (state.operator !== undefined && state.operator !== this.state.operator) {
      this.state.operator = state.operator;
      changed = true;
    }
    if (state.reinhardWhitePoint !== undefined && state.reinhardWhitePoint !== this.state.reinhardWhitePoint) {
      this.state.reinhardWhitePoint = state.reinhardWhitePoint;
      changed = true;
    }
    if (state.filmicExposureBias !== undefined && state.filmicExposureBias !== this.state.filmicExposureBias) {
      this.state.filmicExposureBias = state.filmicExposureBias;
      changed = true;
    }
    if (state.filmicWhitePoint !== undefined && state.filmicWhitePoint !== this.state.filmicWhitePoint) {
      this.state.filmicWhitePoint = state.filmicWhitePoint;
      changed = true;
    }
    if (state.dragoBias !== undefined && state.dragoBias !== this.state.dragoBias) {
      this.state.dragoBias = state.dragoBias;
      changed = true;
    }
    if (state.dragoLwa !== undefined && state.dragoLwa !== this.state.dragoLwa) {
      this.state.dragoLwa = state.dragoLwa;
      changed = true;
    }
    if (state.dragoLmax !== undefined && state.dragoLmax !== this.state.dragoLmax) {
      this.state.dragoLmax = state.dragoLmax;
      changed = true;
    }
    if (state.dragoBrightness !== undefined && state.dragoBrightness !== this.state.dragoBrightness) {
      this.state.dragoBrightness = state.dragoBrightness;
      changed = true;
    }
    if (changed) {
      this.updateButtonState();
      this.updateOperatorButtons();
      this.updateEnableCheckbox();
      this.updateParameterVisibility();
      this.emit('stateChanged', { ...this.state });
    }
  }

  /**
   * Check if tone mapping is enabled
   */
  isEnabled(): boolean {
    return this.state.enabled && this.state.operator !== 'off';
  }

  /**
   * Get list of available operators
   */
  getOperators(): ToneMappingOperatorInfo[] {
    return [...TONE_MAPPING_OPERATORS];
  }

  /**
   * Handle keyboard input
   */
  handleKeyboard(key: string, shiftKey: boolean, altKey: boolean = false): boolean {
    if (shiftKey && altKey && key.toLowerCase() === 'j') {
      this.toggle();
      return true;
    }
    return false;
  }

  /**
   * Render the control
   */
  render(): HTMLElement {
    return this.container;
  }

  /**
   * Dispose
   */
  dispose(): void {
    this.deregisterDismiss?.();
    this.deregisterDismiss = null;
    window.removeEventListener('resize', this.boundHandleReposition);
    window.removeEventListener('scroll', this.boundHandleReposition, true);
    this.dropdownPanel.dispose();
    this.operatorButtons.clear();
    this.hdrModeButtons.clear();
  }
}
