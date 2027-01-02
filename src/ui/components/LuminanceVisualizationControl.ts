/**
 * LuminanceVisualizationControl - UI control for luminance visualization modes
 *
 * Provides a dropdown selector for switching between visualization modes
 * with mode-specific sub-controls (band count, contour levels, etc.)
 */

import {
  findLog2Range,
  LOG2_VIEW_LIMITS,
  type LuminanceVisualization,
  type LuminanceVisMode,
} from './LuminanceVisualization';
import { getIconSvg } from './shared/Icons';
import { applyA11yFocus, createButton } from './shared/Button';
import { createPanel, type Panel } from './shared/Panel';
import { PANEL_WIDTHS, SHADOWS, Z_INDEX } from './shared/theme';
import { outsideClickRegistry, type OutsideClickDeregister } from '../../utils/ui/OutsideClickRegistry';

const MODE_LABELS: Record<LuminanceVisMode, string> = {
  off: 'Off',
  'false-color': 'False Color',
  hsv: 'HSV',
  'random-color': 'Random Color',
  contour: 'Contour',
  log2: 'Log2',
};

/** How long to wait for the pixels of a renderer that answers later, in tries of 50 ms. */
const SAMPLE_TRIES = 20;

/** "+4.0", "-10.0" */
function formatStops(stops: number): string {
  return `${stops < 0 ? '-' : '+'}${Math.abs(stops).toFixed(1)}`;
}

export class LuminanceVisualizationControl {
  private container: HTMLElement;
  private dropdownPanel: Panel;
  private dropdown: HTMLElement;
  private toggleButton: HTMLButtonElement;
  private subControlsContainer: HTMLElement;
  private badgeElement: HTMLElement | null = null;
  private luminanceVis: LuminanceVisualization;
  private isDropdownOpen = false;
  private boundHandleReposition: () => void;
  private deregisterDismiss: OutsideClickDeregister | null = null;
  private unsubscribers: (() => void)[] = [];
  private getPixels: () => Float32Array | Uint8ClampedArray | null;
  /** A slider is being moved: rebuilding it would end the drag */
  private isAdjusting = false;
  /** The log2 range follows the image until the user sets it */
  private isLog2RangeFitted = false;
  private sampleTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * @param getPixels - RGBA of the image to fit the log2 range to: linear light as
   *   floats or 8-bit sRGB codes. Null while there is none yet.
   */
  constructor(
    luminanceVis: LuminanceVisualization,
    getPixels: () => Float32Array | Uint8ClampedArray | null = () => null,
  ) {
    this.luminanceVis = luminanceVis;
    this.getPixels = getPixels;
    this.boundHandleReposition = () => this.positionDropdown();

    // Create container
    this.container = document.createElement('div');
    this.container.className = 'luminance-vis-control';
    this.container.style.cssText = `
      position: relative;
      display: flex;
      align-items: center;
    `;

    // Create toggle button
    this.toggleButton = document.createElement('button');
    this.toggleButton.className = 'luminance-vis-toggle';
    this.toggleButton.dataset.testid = 'luminance-vis-selector';
    this.toggleButton.innerHTML = `${getIconSvg('contrast', 'sm')} <span>Lum Vis</span> ${getIconSvg('chevron-down', 'sm')}`;
    this.toggleButton.title = 'Luminance Visualization (Shift+Alt+V)';
    this.toggleButton.setAttribute('aria-haspopup', 'dialog');
    this.toggleButton.setAttribute('aria-expanded', 'false');
    this.toggleButton.setAttribute('aria-pressed', 'false');
    this.toggleButton.style.cssText = `
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 6px 10px;
      border: 1px solid transparent;
      border-radius: 4px;
      background: transparent;
      color: var(--text-muted);
      font-size: 12px;
      cursor: pointer;
      transition: all 0.12s ease;
    `;

    this.toggleButton.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleDropdown();
    });

    this.toggleButton.addEventListener('pointerenter', () => {
      if (this.luminanceVis.getMode() === 'off') {
        this.toggleButton.style.background = 'var(--bg-hover)';
        this.toggleButton.style.borderColor = 'var(--border-primary)';
        this.toggleButton.style.color = 'var(--text-primary)';
      }
    });

    this.toggleButton.addEventListener('pointerleave', () => {
      if (this.luminanceVis.getMode() === 'off') {
        this.toggleButton.style.background = 'transparent';
        this.toggleButton.style.borderColor = 'transparent';
        this.toggleButton.style.color = 'var(--text-muted)';
      }
    });

    applyA11yFocus(this.toggleButton);

    this.container.appendChild(this.toggleButton);

    // Create dropdown via shared createPanel for consistent z-index + chrome.
    // Custom positioning is kept (positionDropdown) so we use the bare element.
    this.dropdownPanel = createPanel({ width: PANEL_WIDTHS.narrow });
    this.dropdown = this.dropdownPanel.element;
    this.dropdown.classList.add('luminance-vis-dropdown');
    this.dropdown.setAttribute('role', 'dialog');
    this.dropdown.setAttribute('aria-label', 'Luminance Visualization Settings');
    this.dropdown.style.borderRadius = '4px';
    this.dropdown.style.padding = '8px';
    this.dropdown.style.boxShadow = SHADOWS.dropdown;
    this.dropdown.style.zIndex = String(Z_INDEX.dropdown);
    this.dropdown.style.width = '';
    this.dropdown.style.minWidth = '220px';

    // Sub-controls container (inside dropdown, below mode buttons)
    this.subControlsContainer = document.createElement('div');
    this.subControlsContainer.style.cssText = `
      margin-top: 8px;
      padding-top: 8px;
      border-top: 1px solid var(--border-primary);
    `;

    this.createDropdownContent();

    // Listen for state changes
    this.unsubscribers.push(
      this.luminanceVis.on('stateChanged', () => {
        this.updateButtonState();
        if (!this.isAdjusting) this.updateSubControls();
      }),
      this.luminanceVis.on('modeChanged', (mode) => {
        if (mode === 'log2' && !this.isLog2RangeFitted) this.fitLog2Range();
      }),
    );
  }

  /** Apply a slider value without rebuilding the slider under the pointer. */
  private adjust(change: () => void): void {
    this.isAdjusting = true;
    try {
      change();
    } finally {
      this.isAdjusting = false;
    }
  }

  /** Fit the log2 range to the image on screen. */
  private fitLog2Range(tries = SAMPLE_TRIES): void {
    if (this.sampleTimer !== null) clearTimeout(this.sampleTimer);
    this.sampleTimer = null;
    const pixels = this.getPixels();
    if (!pixels) {
      // The worker renderer delivers the pixels a moment after the first request
      if (tries > 1) this.sampleTimer = setTimeout(() => this.fitLog2Range(tries - 1), 50);
      return;
    }
    const range = findLog2Range(pixels);
    if (!range) return;
    this.isLog2RangeFitted = true;
    this.luminanceVis.setLog2Range(...range);
  }

  private createDropdownContent(): void {
    // Mode label
    const modeLabel = document.createElement('div');
    modeLabel.textContent = 'Visualization Mode';
    modeLabel.style.cssText = `
      color: var(--text-secondary);
      font-size: 10px;
      text-transform: uppercase;
      margin-bottom: 6px;
    `;
    this.dropdown.appendChild(modeLabel);

    // Mode buttons
    const modes: LuminanceVisMode[] = ['off', 'false-color', 'hsv', 'random-color', 'contour', 'log2'];
    const modeGrid = document.createElement('div');
    modeGrid.style.cssText = `
      display: flex;
      flex-direction: column;
      gap: 2px;
    `;

    for (const mode of modes) {
      const btn = document.createElement('button');
      btn.textContent = MODE_LABELS[mode];
      btn.dataset.testid = `luminance-vis-${mode === 'false-color' ? 'false-color' : mode === 'random-color' ? 'random' : mode}`;
      btn.style.cssText = `
        padding: 5px 8px;
        border: 1px solid var(--border-secondary);
        border-radius: 3px;
        background: var(--bg-secondary);
        color: var(--text-secondary);
        font-size: 11px;
        cursor: pointer;
        text-align: left;
        transition: all 0.12s ease;
      `;

      if (this.luminanceVis.getMode() === mode) {
        btn.style.background = 'var(--accent-primary)';
        btn.style.borderColor = 'var(--accent-primary)';
        btn.style.color = '#fff';
      }

      btn.addEventListener('click', () => {
        this.luminanceVis.setMode(mode);
        // Update all buttons
        const buttons = modeGrid.querySelectorAll('button');
        buttons.forEach((b) => {
          b.style.background = 'var(--bg-secondary)';
          b.style.borderColor = 'var(--border-secondary)';
          b.style.color = 'var(--text-secondary)';
        });
        btn.style.background = 'var(--accent-primary)';
        btn.style.borderColor = 'var(--accent-primary)';
        btn.style.color = '#fff';
      });

      modeGrid.appendChild(btn);
    }

    this.dropdown.appendChild(modeGrid);
    this.dropdown.appendChild(this.subControlsContainer);
    this.updateSubControls();
  }

  private updateSubControls(): void {
    this.subControlsContainer.innerHTML = '';
    const mode = this.luminanceVis.getMode();

    if (mode === 'hsv') {
      this.createHSVControls();
    } else if (mode === 'random-color') {
      this.createRandomControls();
    } else if (mode === 'contour') {
      this.createContourControls();
    } else if (mode === 'log2') {
      this.createLog2Controls();
    }
  }

  private createHSVControls(): void {
    // HSV legend bar
    const legend = document.createElement('div');
    legend.dataset.testid = 'hsv-legend';
    legend.style.cssText = `
      height: 16px;
      border-radius: 3px;
      background: linear-gradient(to right,
        hsl(0, 100%, 50%),
        hsl(60, 100%, 50%),
        hsl(120, 100%, 50%),
        hsl(180, 100%, 50%),
        hsl(240, 100%, 50%),
        hsl(300, 100%, 50%)
      );
      border: 1px solid var(--border-primary);
    `;
    this.subControlsContainer.appendChild(legend);

    const legendLabel = document.createElement('div');
    legendLabel.style.cssText = `
      display: flex;
      justify-content: space-between;
      font-size: 10px;
      color: var(--text-secondary);
      margin-top: 2px;
    `;
    legendLabel.innerHTML = '<span>Dark</span><span>Mid</span><span>Bright</span>';
    this.subControlsContainer.appendChild(legendLabel);
  }

  private createRandomControls(): void {
    const state = this.luminanceVis.getState();

    // Band count slider
    const bandRow = document.createElement('div');
    bandRow.style.cssText = `
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 6px;
    `;

    const bandLabel = document.createElement('span');
    bandLabel.dataset.testid = 'random-color-band-label';
    bandLabel.textContent = `${state.randomBandCount} bands`;
    bandLabel.style.cssText = 'color: var(--text-secondary); font-size: 11px; width: 60px;';

    const bandSlider = document.createElement('input');
    bandSlider.type = 'range';
    bandSlider.min = '4';
    bandSlider.max = '64';
    bandSlider.value = String(state.randomBandCount);
    bandSlider.dataset.testid = 'random-color-band-slider';
    bandSlider.style.cssText = 'flex: 1; height: 4px; cursor: pointer; accent-color: var(--accent-primary);';

    bandSlider.addEventListener('input', () => {
      const v = parseInt(bandSlider.value, 10);
      bandLabel.textContent = `${v} bands`;
      this.adjust(() => this.luminanceVis.setRandomBandCount(v));
    });

    bandRow.appendChild(bandLabel);
    bandRow.appendChild(bandSlider);
    this.subControlsContainer.appendChild(bandRow);

    // Reseed button via shared createButton.
    const reseedBtn = createButton(
      'Reseed',
      () => {
        this.luminanceVis.reseedRandom();
      },
      {
        variant: 'ghost',
        size: 'xs',
        title: 'Reseed random colors',
      },
    );
    reseedBtn.dataset.testid = 'random-color-reseed-btn';
    this.subControlsContainer.appendChild(reseedBtn);
  }

  private createContourControls(): void {
    const state = this.luminanceVis.getState();

    // Level count slider
    const levelRow = document.createElement('div');
    levelRow.style.cssText = `
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 6px;
    `;

    const levelLabel = document.createElement('span');
    levelLabel.dataset.testid = 'contour-level-label';
    levelLabel.textContent = `${state.contourLevels} levels`;
    levelLabel.style.cssText = 'color: var(--text-secondary); font-size: 11px; width: 60px;';

    const levelSlider = document.createElement('input');
    levelSlider.type = 'range';
    levelSlider.min = '2';
    levelSlider.max = '50';
    levelSlider.value = String(state.contourLevels);
    levelSlider.dataset.testid = 'contour-level-slider';
    levelSlider.style.cssText = 'flex: 1; height: 4px; cursor: pointer; accent-color: var(--accent-primary);';

    levelSlider.addEventListener('input', () => {
      const v = parseInt(levelSlider.value, 10);
      levelLabel.textContent = `${v} levels`;
      this.adjust(() => this.luminanceVis.setContourLevels(v));
    });

    levelRow.appendChild(levelLabel);
    levelRow.appendChild(levelSlider);
    this.subControlsContainer.appendChild(levelRow);

    // Preset buttons
    const presetRow = document.createElement('div');
    presetRow.style.cssText = `
      display: flex;
      gap: 4px;
      margin-bottom: 6px;
    `;

    for (const preset of [5, 10, 20, 50]) {
      const btn = document.createElement('button');
      btn.textContent = String(preset);
      btn.dataset.testid = `contour-preset-${preset}`;
      btn.style.cssText = `
        flex: 1;
        padding: 3px 6px;
        border: 1px solid var(--border-secondary);
        border-radius: 3px;
        background: var(--bg-secondary);
        color: var(--text-secondary);
        font-size: 10px;
        cursor: pointer;
      `;
      btn.addEventListener('click', () => {
        this.luminanceVis.setContourLevels(preset);
        levelSlider.value = String(preset);
        levelLabel.textContent = `${preset} levels`;
      });
      presetRow.appendChild(btn);
    }

    this.subControlsContainer.appendChild(presetRow);

    // Desaturate toggle
    const desatRow = document.createElement('div');
    desatRow.style.cssText = `
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 4px;
    `;

    const desatLabel = document.createElement('span');
    desatLabel.textContent = 'Desaturate';
    desatLabel.style.cssText = 'color: var(--text-secondary); font-size: 11px;';

    const desatCheckbox = document.createElement('input');
    desatCheckbox.type = 'checkbox';
    desatCheckbox.checked = state.contourDesaturate;
    desatCheckbox.dataset.testid = 'contour-desaturate-toggle';
    desatCheckbox.style.cssText = 'cursor: pointer; accent-color: var(--accent-primary);';
    desatCheckbox.addEventListener('change', () => {
      this.luminanceVis.setContourDesaturate(desatCheckbox.checked);
    });

    desatRow.appendChild(desatLabel);
    desatRow.appendChild(desatCheckbox);
    this.subControlsContainer.appendChild(desatRow);
  }

  private createLog2Controls(): void {
    const rows = (['Black', 'White'] as const).map((name) => {
      const row = document.createElement('div');
      row.style.cssText = `
        display: flex;
        align-items: center;
        gap: 8px;
        margin-bottom: 6px;
      `;

      const label = document.createElement('span');
      label.dataset.testid = `log2-${name.toLowerCase()}-label`;
      label.style.cssText = 'color: var(--text-secondary); font-size: 11px; width: 84px;';

      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = String(LOG2_VIEW_LIMITS.min);
      slider.max = String(LOG2_VIEW_LIMITS.max);
      slider.step = '0.1';
      slider.dataset.testid = `log2-${name.toLowerCase()}-slider`;
      slider.setAttribute('aria-label', `Log2 view: value shown as ${name.toLowerCase()}, in stops`);
      slider.style.cssText = 'flex: 1; height: 4px; cursor: pointer; accent-color: var(--accent-primary);';

      row.append(label, slider);
      this.subControlsContainer.appendChild(row);
      return { name, label, slider };
    });

    const show = () => {
      const { log2Min, log2Max } = this.luminanceVis.getState();
      for (const { name, label, slider } of rows) {
        const stops = name === 'Black' ? log2Min : log2Max;
        slider.value = String(stops);
        label.textContent = `${name} ${formatStops(stops)}`;
      }
    };
    show();

    for (const { name, slider } of rows) {
      slider.addEventListener('input', () => {
        const stops = parseFloat(slider.value);
        const { log2Min, log2Max } = this.luminanceVis.getState();
        this.isLog2RangeFitted = true;
        this.adjust(() =>
          name === 'Black'
            ? this.luminanceVis.setLog2Range(stops, log2Max)
            : this.luminanceVis.setLog2Range(log2Min, stops),
        );
        show();
      });
    }

    const fitButton = createButton('Fit to image', () => this.fitLog2Range(), {
      variant: 'ghost',
      size: 'xs',
      title: 'Set the range from the image on screen',
    });
    fitButton.dataset.testid = 'log2-fit-btn';
    this.subControlsContainer.appendChild(fitButton);
  }

  private updateButtonState(): void {
    const mode = this.luminanceVis.getMode();
    this.toggleButton.setAttribute('aria-pressed', String(mode !== 'off'));
    if (mode !== 'off') {
      this.toggleButton.style.background = 'rgba(var(--accent-primary-rgb), 0.15)';
      this.toggleButton.style.borderColor = 'var(--accent-primary)';
      this.toggleButton.style.color = 'var(--accent-primary)';
    } else {
      this.toggleButton.style.background = 'transparent';
      this.toggleButton.style.borderColor = 'transparent';
      this.toggleButton.style.color = 'var(--text-muted)';
    }
  }

  private toggleDropdown(): void {
    this.isDropdownOpen = !this.isDropdownOpen;
    this.toggleButton.setAttribute('aria-expanded', String(this.isDropdownOpen));
    if (this.isDropdownOpen) {
      if (!document.body.contains(this.dropdown)) {
        document.body.appendChild(this.dropdown);
      }
      this.dropdown.style.display = 'block';
      this.positionDropdown();
      // Outside-click + Escape dismiss owned by OutsideClickRegistry.
      this.deregisterDismiss = outsideClickRegistry.register({
        elements: [this.container, this.dropdown],
        onDismiss: () => this.closeDropdown(),
        dismissOn: 'click',
        dismissOnEscape: true,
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
    this.dropdown.style.top = `${rect.bottom + 4}px`;
    this.dropdown.style.left = `${rect.left}px`;
  }

  /**
   * Create the badge element that shows the active mode on the canvas overlay
   */
  createBadge(): HTMLElement {
    if (this.badgeElement) return this.badgeElement;

    this.badgeElement = document.createElement('div');
    this.badgeElement.dataset.testid = 'luminance-vis-badge';
    this.badgeElement.style.cssText = `
      position: absolute;
      top: 8px;
      left: 8px;
      background: rgba(0, 0, 0, 0.6);
      color: white;
      font-size: 12px;
      padding: 2px 8px;
      border-radius: 3px;
      pointer-events: none;
      z-index: ${Z_INDEX.viewerOverlay};
      display: none;
    `;

    this.unsubscribers.push(
      this.luminanceVis.on('stateChanged', (state) => {
        if (!this.badgeElement) return;
        if (state.mode === 'off') {
          this.badgeElement.style.display = 'none';
        } else {
          this.badgeElement.style.display = 'block';
          let text = MODE_LABELS[state.mode];
          if (state.mode === 'random-color') {
            text = `Random (${state.randomBandCount})`;
          } else if (state.mode === 'contour') {
            text = `Contour (${state.contourLevels})`;
          } else if (state.mode === 'log2') {
            text = `Log2 (${formatStops(state.log2Min)} to ${formatStops(state.log2Max)})`;
          }
          this.badgeElement.textContent = text;
        }
      }),
    );

    return this.badgeElement;
  }

  render(): HTMLElement {
    return this.container;
  }

  dispose(): void {
    if (this.sampleTimer !== null) clearTimeout(this.sampleTimer);
    this.sampleTimer = null;
    this.deregisterDismiss?.();
    this.deregisterDismiss = null;
    window.removeEventListener('resize', this.boundHandleReposition);
    window.removeEventListener('scroll', this.boundHandleReposition, true);
    this.dropdownPanel.dispose();
    this.unsubscribers.forEach((unsub) => unsub());
    this.unsubscribers = [];
  }
}
