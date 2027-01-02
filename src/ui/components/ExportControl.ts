import { EventEmitter, type EventMap } from '../../utils/EventEmitter';
import { type ExportFormat } from '../../utils/export/FrameExporter';
import { getIconSvg, type IconName } from './shared/Icons';
import { applyA11yFocus } from './shared/Button';
import { outsideClickRegistry, type OutsideClickDeregister } from '../../utils/ui/OutsideClickRegistry';
import { type PreferencesManager, type ExportDefaults, getCorePreferencesManager } from '../../core/PreferencesManager';
import { FrameburnSettingsMenu } from './FrameburnSettingsMenu';
import { PANEL_WIDTHS, Z_INDEX } from './shared/theme';

export interface ExportRequest {
  format: ExportFormat;
  includeAnnotations: boolean;
  quality: number;
}

export interface SequenceExportRequest {
  format: ExportFormat;
  includeAnnotations: boolean;
  quality: number;
  useInOutRange: boolean;
}

export interface VideoExportRequest {
  includeAnnotations: boolean;
  useInOutRange: boolean;
}

export interface PluginExportRequest {
  pluginId: string;
  name: string;
}

export interface ExportControlEvents extends EventMap {
  exportRequested: ExportRequest;
  sourceExportRequested: { format: ExportFormat; quality: number };
  /** Scene-linear OpenEXR still of the current frame (HDR-preserving). */
  exrExportRequested: void;
  copyRequested: { includeAnnotations: boolean };
  sequenceExportRequested: SequenceExportRequest;
  videoExportRequested: VideoExportRequest;
  rvSessionExportRequested: { format: 'rv' | 'gto' };
  annotationsJSONExportRequested: void;
  annotationsJSONImportRequested: void;
  annotationsPDFExportRequested: void;
  reportExportRequested: { format: 'csv' | 'html' };
  edlExportRequested: void;
  otioExportRequested: void;
  pluginExportRequested: PluginExportRequest;
}

export class ExportControl extends EventEmitter<ExportControlEvents> {
  private container: HTMLElement;
  private exportButton: HTMLButtonElement;
  private dropdown: HTMLElement;
  private isDropdownOpen = false;
  private annotationsCheckbox: HTMLInputElement | null = null;
  private deregisterDismiss: OutsideClickDeregister | null = null;
  private _cleanupA11yFocus: (() => void) | null = null;
  private readonly preferencesManager: PreferencesManager;
  private readonly frameburnSettingsMenu: FrameburnSettingsMenu;

  /** Plugin exporter menu items keyed by "pluginId:name" */
  private pluginExporterItems = new Map<string, HTMLElement>();
  /** Separator element shown before plugin exporter section */
  private pluginExporterSeparator: HTMLElement | null = null;
  /** Section header for plugin exporters */
  private pluginExporterHeader: HTMLElement | null = null;

  private getAnnotationCount: (() => number) | null = null;
  /** Elements that belong to the annotations export section (header, items, separator) */
  private annotationExportElements: HTMLElement[] = [];
  /** Current annotation count; controls visibility of the annotation export section */
  private _annotationCount = 0;

  constructor(preferencesManager?: PreferencesManager) {
    super();
    this.preferencesManager = preferencesManager ?? getCorePreferencesManager();
    this.frameburnSettingsMenu = new FrameburnSettingsMenu(this.preferencesManager);

    // Create container
    this.container = document.createElement('div');
    this.container.className = 'export-control-container';
    this.container.style.cssText = `
      display: flex;
      align-items: center;
      position: relative;
      margin-left: 8px;
    `;

    // Create export button
    this.exportButton = document.createElement('button');
    this.exportButton.innerHTML = `${getIconSvg('download', 'sm')}<span style="position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0;">Export</span>`;
    this.exportButton.setAttribute('aria-label', 'Export options (Ctrl+S)');
    this.exportButton.title = 'Export options (Ctrl+S)';
    this.exportButton.setAttribute('aria-haspopup', 'menu');
    this.exportButton.setAttribute('aria-expanded', 'false');
    this.exportButton.style.cssText = `
      background: transparent;
      border: 1px solid transparent;
      color: var(--text-muted);
      padding: 6px 10px;
      border-radius: 4px;
      cursor: pointer;
      font-size: 12px;
      transition: all 0.12s ease;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      position: relative;
      outline: none;
    `;

    this.exportButton.dataset.testid = 'export-button';
    this.exportButton.addEventListener('click', () => this.toggleDropdown());
    this.exportButton.addEventListener('pointerenter', () => {
      if (!this.isDropdownOpen) {
        this.exportButton.style.background = 'var(--bg-hover)';
        this.exportButton.style.borderColor = 'var(--border-primary)';
        this.exportButton.style.color = 'var(--text-primary)';
      }
    });
    this.exportButton.addEventListener('pointerleave', () => {
      if (!this.isDropdownOpen) {
        this.exportButton.style.background = 'transparent';
        this.exportButton.style.borderColor = 'transparent';
        this.exportButton.style.color = 'var(--text-muted)';
      }
    });

    // Apply A11Y focus handling
    this._cleanupA11yFocus = applyA11yFocus(this.exportButton);

    // Create dropdown menu (rendered at body level)
    this.dropdown = document.createElement('div');
    this.dropdown.className = 'export-dropdown';
    this.dropdown.setAttribute('role', 'menu');
    this.dropdown.setAttribute('aria-label', 'Export Settings');
    this.dropdown.style.cssText = `
      position: fixed;
      background: var(--bg-secondary);
      border: 1px solid var(--bg-hover);
      border-radius: 4px;
      padding: 4px 0;
      min-width: ${PANEL_WIDTHS.menu};
      z-index: ${Z_INDEX.dropdown};
      display: none;
      box-shadow: 0 4px 12px rgba(0,0,0,0.4);
    `;

    this.createDropdownItems();

    // Keyboard navigation for dropdown menu
    this.dropdown.addEventListener('keydown', (e: KeyboardEvent) => {
      this.handleDropdownKeydown(e);
    });

    // Keyboard support on export button (Escape to close, ArrowDown to open)
    this.exportButton.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this.isDropdownOpen) {
        e.preventDefault();
        this.closeDropdown();
        this.exportButton.focus();
      } else if (e.key === 'ArrowDown' && !this.isDropdownOpen) {
        e.preventDefault();
        this.openDropdown();
      }
    });

    this.container.appendChild(this.exportButton);
    // Outside-click + Escape dismiss are handled by OutsideClickRegistry,
    // registered in openDropdown() and deregistered in closeDropdown().
  }

  private createDropdownItems(): void {
    // Single frame export section
    this.addSectionHeader('Single Frame');
    this.addMenuItem('image', 'Save as PNG', () => this.exportAs('png'), 'Ctrl+S');
    this.addMenuItem('image', 'Save as JPEG', () => this.exportAs('jpeg'));
    this.addMenuItem('image', 'Save as WebP', () => this.exportAs('webp'));
    this.addMenuItem('image', 'Save as EXR (HDR, linear)', () => this.emit('exrExportRequested', undefined));
    this.addMenuItem('camera', 'Save Source as PNG', () => this.exportSourceAs('png'));
    this.addMenuItem('camera', 'Save Source as JPEG', () => this.exportSourceAs('jpeg'));
    this.addMenuItem('camera', 'Save Source as WebP', () => this.exportSourceAs('webp'));
    this.addMenuItem('clipboard', 'Copy to Clipboard', () => this.copyToClipboard(), 'Ctrl+C');

    this.addSeparator();

    // Sequence export section
    this.addSectionHeader('Sequence Export');
    this.addMenuItem('film', 'Export In/Out Range', () => this.exportSequence(true));
    this.addMenuItem('film', 'Export All Frames', () => this.exportSequence(false));

    this.addSeparator();

    // Video export section
    this.addSectionHeader('Video Export');
    this.addMenuItem('film', 'Export MP4 In/Out Range', () => this.exportVideo(true));
    this.addMenuItem('film', 'Export MP4 All Frames', () => this.exportVideo(false));
    this.addMenuItem('film', 'Advanced Frameburn…', () => this.openFrameburnSettings());

    this.addSeparator();

    // Session export section
    this.addSectionHeader('Session');
    this.addMenuItem('download', 'Save RV Session (.rv)', () => this.exportRvSession('rv'));
    this.addMenuItem('download', 'Save RV Session (.gto)', () => this.exportRvSession('gto'));

    this.addSeparator();

    // Annotations section. Export is shown only when there is something to
    // export; import is always there, also for a session without annotations.
    this.annotationExportElements = [];
    this.addSectionHeader('Annotations');
    this.addMenuItem('download', 'Export Annotations (JSON)', () => this.exportAnnotationsJSON());
    this.annotationExportElements.push(this.dropdown.lastElementChild as HTMLElement);
    this.addMenuItem('upload', 'Import Annotations (JSON)', () => this.importAnnotationsJSON());
    this.addMenuItem('download', 'Export Annotations (PDF)', () => this.exportAnnotationsPDF());
    this.annotationExportElements.push(this.dropdown.lastElementChild as HTMLElement);
    this.addSeparator();

    // No annotations yet
    this.updateAnnotationExportVisibility();

    // Report export section
    this.addSectionHeader('Reports');
    this.addMenuItem('note', 'Export Dailies Report (CSV)', () => this.exportReport('csv'));
    this.addMenuItem('note', 'Export Dailies Report (HTML)', () => this.exportReport('html'));

    this.addSeparator();

    // Playlist export section
    this.addSectionHeader('Playlist');
    this.addMenuItem('download', 'Export EDL (CMX 3600)', () => this.exportEDL());
    this.addMenuItem('download', 'Export OTIO', () => this.exportOTIO());

    this.addSeparator();

    // Options section
    this.addAnnotationsToggle();
  }

  private addSectionHeader(text: string): void {
    const header = document.createElement('div');
    header.style.cssText = `
      padding: 6px 12px 4px;
      color: var(--text-muted);
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    `;
    header.textContent = text;
    this.dropdown.appendChild(header);
  }

  private addMenuItem(icon: IconName, labelText: string, action: () => void, shortcut?: string): void {
    const row = document.createElement('button');
    row.type = 'button';
    row.setAttribute('role', 'menuitem');
    row.tabIndex = -1;
    row.style.cssText = `
      display: flex;
      align-items: center;
      padding: 6px 12px;
      cursor: pointer;
      transition: background 0.12s ease;
      gap: 8px;
      color: var(--text-muted);
      background: transparent;
      border: none;
      width: 100%;
      text-align: left;
      font-family: inherit;
      font-size: inherit;
      outline: none;
    `;

    row.addEventListener('pointerenter', () => {
      row.style.background = 'var(--bg-hover)';
      row.style.color = 'var(--text-primary)';
    });
    row.addEventListener('pointerleave', () => {
      row.style.background = 'transparent';
      row.style.color = 'var(--text-muted)';
    });
    row.addEventListener('focus', () => {
      row.style.background = 'var(--bg-hover)';
      row.style.color = 'var(--text-primary)';
    });
    row.addEventListener('blur', () => {
      row.style.background = 'transparent';
      row.style.color = 'var(--text-muted)';
    });

    const iconEl = document.createElement('span');
    iconEl.innerHTML = getIconSvg(icon, 'sm');
    iconEl.style.cssText = 'display: flex; align-items: center;';

    const label = document.createElement('span');
    label.textContent = labelText;
    label.style.cssText = 'flex: 1; font-size: 12px;';

    row.appendChild(iconEl);
    row.appendChild(label);

    if (shortcut) {
      const shortcutEl = document.createElement('span');
      shortcutEl.textContent = shortcut;
      shortcutEl.style.cssText = 'color: var(--border-secondary); font-size: 10px;';
      row.appendChild(shortcutEl);
    }

    row.addEventListener('click', () => {
      action();
      this.closeDropdown();
    });

    this.dropdown.appendChild(row);
  }

  private addSeparator(): void {
    const separator = document.createElement('div');
    separator.style.cssText = `
      height: 1px;
      background: var(--bg-hover);
      margin: 4px 0;
    `;
    this.dropdown.appendChild(separator);
  }

  private addAnnotationsToggle(): void {
    const row = document.createElement('div');
    row.style.cssText = `
      display: flex;
      align-items: center;
      padding: 6px 12px;
      gap: 8px;
    `;

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.id = 'export-annotations';
    checkbox.checked = this.getDefaults().includeAnnotations;
    checkbox.style.cssText = `
      width: 14px;
      height: 14px;
      accent-color: var(--accent-primary);
      cursor: pointer;
    `;

    const label = document.createElement('label');
    label.htmlFor = 'export-annotations';
    label.textContent = 'Include annotations';
    label.style.cssText = 'color: var(--text-secondary); font-size: 11px; cursor: pointer;';

    row.appendChild(checkbox);
    row.appendChild(label);
    this.dropdown.appendChild(row);

    this.annotationsCheckbox = checkbox;
  }

  private toggleDropdown(): void {
    if (this.isDropdownOpen) {
      this.closeDropdown();
    } else {
      this.openDropdown();
    }
  }

  private getMenuItems(): HTMLElement[] {
    return Array.from(this.dropdown.querySelectorAll('[role="menuitem"]'));
  }

  private handleDropdownKeydown(e: KeyboardEvent): void {
    const items = this.getMenuItems();
    const currentIndex = items.indexOf(document.activeElement as HTMLElement);

    switch (e.key) {
      case 'ArrowDown': {
        e.preventDefault();
        const nextIndex = currentIndex < items.length - 1 ? currentIndex + 1 : 0;
        items[nextIndex]?.focus();
        break;
      }
      case 'ArrowUp': {
        e.preventDefault();
        const prevIndex = currentIndex > 0 ? currentIndex - 1 : items.length - 1;
        items[prevIndex]?.focus();
        break;
      }
      case 'Escape': {
        e.preventDefault();
        this.closeDropdown();
        this.exportButton.focus();
        break;
      }
      case 'Tab': {
        // Prevent tabbing out; close the menu instead
        e.preventDefault();
        this.closeDropdown();
        this.exportButton.focus();
        break;
      }
    }
  }

  private openDropdown(): void {
    if (this.getAnnotationCount) this.setAnnotationCount(this.getAnnotationCount());

    if (!document.body.contains(this.dropdown)) {
      document.body.appendChild(this.dropdown);
    }

    const rect = this.exportButton.getBoundingClientRect();
    this.dropdown.style.top = `${rect.bottom + 4}px`;
    this.dropdown.style.left = `${Math.max(8, rect.right - 220)}px`;

    this.isDropdownOpen = true;
    this.dropdown.style.display = 'block';
    this.exportButton.setAttribute('aria-expanded', 'true');
    this.exportButton.style.background = 'rgba(var(--accent-primary-rgb), 0.15)';
    this.exportButton.style.borderColor = 'var(--accent-primary)';
    this.exportButton.style.color = 'var(--accent-primary)';

    // Focus the first menu item
    const firstItem = this.getMenuItems()[0];
    if (firstItem) {
      firstItem.focus();
    }

    this.deregisterDismiss = outsideClickRegistry.register({
      elements: [this.container, this.dropdown],
      onDismiss: () => this.closeDropdown(),
      dismissOn: 'click',
      dismissOnEscape: true,
    });
  }

  private closeDropdown(): void {
    this.isDropdownOpen = false;
    this.dropdown.style.display = 'none';
    this.exportButton.setAttribute('aria-expanded', 'false');
    this.exportButton.style.background = 'transparent';
    this.exportButton.style.borderColor = 'transparent';
    this.exportButton.style.color = 'var(--text-muted)';
    this.deregisterDismiss?.();
    this.deregisterDismiss = null;
  }

  private getIncludeAnnotations(): boolean {
    return this.annotationsCheckbox?.checked ?? this.getDefaults().includeAnnotations;
  }

  /** Read persisted export defaults from PreferencesManager. */
  private getDefaults(): ExportDefaults {
    return this.preferencesManager.getExportDefaults();
  }

  private exportAs(format: ExportFormat): void {
    const defaults = this.getDefaults();
    this.emit('exportRequested', {
      format,
      includeAnnotations: this.getIncludeAnnotations(),
      quality: defaults.defaultQuality,
    });
  }

  private copyToClipboard(): void {
    this.emit('copyRequested', { includeAnnotations: this.getIncludeAnnotations() });
  }

  private exportSourceAs(format: ExportFormat): void {
    const defaults = this.getDefaults();
    this.emit('sourceExportRequested', {
      format,
      quality: defaults.defaultQuality,
    });
  }

  private exportSequence(useInOutRange: boolean): void {
    const defaults = this.getDefaults();
    this.emit('sequenceExportRequested', {
      format: defaults.defaultFormat,
      includeAnnotations: this.getIncludeAnnotations(),
      quality: defaults.defaultQuality,
      useInOutRange,
    });
  }

  private exportVideo(useInOutRange: boolean): void {
    this.emit('videoExportRequested', {
      includeAnnotations: this.getIncludeAnnotations(),
      useInOutRange,
    });
  }

  private openFrameburnSettings(): void {
    const rect = this.exportButton.getBoundingClientRect();
    this.frameburnSettingsMenu.show(rect.right + 4, rect.bottom + 4);
  }

  private exportRvSession(format: 'rv' | 'gto'): void {
    this.emit('rvSessionExportRequested', { format });
  }

  private exportAnnotationsJSON(): void {
    this.emit('annotationsJSONExportRequested', undefined);
  }

  private importAnnotationsJSON(): void {
    this.emit('annotationsJSONImportRequested', undefined);
  }

  private exportAnnotationsPDF(): void {
    this.emit('annotationsPDFExportRequested', undefined);
  }

  private exportReport(format: 'csv' | 'html'): void {
    this.emit('reportExportRequested', { format });
  }

  private exportEDL(): void {
    this.emit('edlExportRequested', undefined);
  }

  private exportOTIO(): void {
    this.emit('otioExportRequested', undefined);
  }

  /** Where the number of annotations comes from. It is read each time the menu opens. */
  setAnnotationCountSource(getCount: () => number): void {
    this.getAnnotationCount = getCount;
  }

  /**
   * Update the annotation count. When the count transitions between zero and
   * non-zero the annotation export items are shown or hidden accordingly.
   */
  setAnnotationCount(count: number): void {
    const prev = this._annotationCount;
    this._annotationCount = count;
    if ((prev === 0) !== (count === 0)) {
      this.updateAnnotationExportVisibility();
    }
  }

  /** Current annotation count exposed for tests and external consumers. */
  get annotationCount(): number {
    return this._annotationCount;
  }

  private updateAnnotationExportVisibility(): void {
    const visible = this._annotationCount > 0;
    for (const el of this.annotationExportElements) {
      el.style.display = visible ? '' : 'none';
    }
  }

  /**
   * Add a plugin-contributed exporter to the dropdown menu.
   * The item appears in a "Plugin Exporters" section at the end of the dropdown
   * (before the annotations toggle).
   */
  addPluginExporter(pluginId: string, name: string, label: string): void {
    const key = `${pluginId}:${name}`;
    if (this.pluginExporterItems.has(key)) return;

    // Ensure the plugin exporter section exists (separator + header)
    if (!this.pluginExporterSeparator) {
      this.pluginExporterSeparator = document.createElement('div');
      this.pluginExporterSeparator.style.cssText = `
        height: 1px;
        background: var(--bg-hover);
        margin: 4px 0;
      `;
      this.pluginExporterSeparator.dataset.testid = 'plugin-exporter-separator';
      // Insert before the annotations toggle (last child is the toggle row)
      const annotationsToggle = this.dropdown.lastElementChild as HTMLElement | null;
      // Go back two: the separator before annotations toggle, then annotations toggle
      const optionsSeparator = annotationsToggle?.previousElementSibling;
      if (optionsSeparator) {
        this.dropdown.insertBefore(this.pluginExporterSeparator, optionsSeparator);
      } else {
        this.dropdown.appendChild(this.pluginExporterSeparator);
      }

      this.pluginExporterHeader = document.createElement('div');
      this.pluginExporterHeader.style.cssText = `
        padding: 6px 12px 4px;
        color: var(--text-muted);
        font-size: 10px;
        text-transform: uppercase;
        letter-spacing: 0.5px;
      `;
      this.pluginExporterHeader.textContent = 'Plugin Exporters';
      this.pluginExporterHeader.dataset.testid = 'plugin-exporter-header';
      this.pluginExporterSeparator.insertAdjacentElement('afterend', this.pluginExporterHeader);
    }

    // Create the menu item button
    const row = document.createElement('button');
    row.type = 'button';
    row.setAttribute('role', 'menuitem');
    row.tabIndex = -1;
    row.dataset.testid = `plugin-exporter-${key}`;
    row.style.cssText = `
      display: flex;
      align-items: center;
      padding: 6px 12px;
      cursor: pointer;
      transition: background 0.12s ease;
      gap: 8px;
      color: var(--text-muted);
      background: transparent;
      border: none;
      width: 100%;
      text-align: left;
      font-family: inherit;
      font-size: inherit;
      outline: none;
    `;

    row.addEventListener('pointerenter', () => {
      row.style.background = 'var(--bg-hover)';
      row.style.color = 'var(--text-primary)';
    });
    row.addEventListener('pointerleave', () => {
      row.style.background = 'transparent';
      row.style.color = 'var(--text-muted)';
    });
    row.addEventListener('focus', () => {
      row.style.background = 'var(--bg-hover)';
      row.style.color = 'var(--text-primary)';
    });
    row.addEventListener('blur', () => {
      row.style.background = 'transparent';
      row.style.color = 'var(--text-muted)';
    });

    const iconEl = document.createElement('span');
    iconEl.innerHTML = getIconSvg('download', 'sm');
    iconEl.style.cssText = 'display: flex; align-items: center;';

    const labelEl = document.createElement('span');
    labelEl.textContent = label;
    labelEl.style.cssText = 'flex: 1; font-size: 12px;';

    row.appendChild(iconEl);
    row.appendChild(labelEl);

    row.addEventListener('click', () => {
      this.emit('pluginExportRequested', { pluginId, name });
      this.closeDropdown();
    });

    // Insert after the header (or after the last plugin exporter item)
    const insertAfter = this.pluginExporterHeader!;
    // Find the right insertion point: after header + all existing plugin items
    let lastPluginItem: HTMLElement = insertAfter;
    for (const item of this.pluginExporterItems.values()) {
      if (item.compareDocumentPosition(lastPluginItem) & Node.DOCUMENT_POSITION_FOLLOWING) {
        continue;
      }
      lastPluginItem = item;
    }
    lastPluginItem.insertAdjacentElement('afterend', row);

    this.pluginExporterItems.set(key, row);
  }

  /**
   * Remove a plugin-contributed exporter from the dropdown menu.
   */
  removePluginExporter(pluginId: string, name: string): void {
    const key = `${pluginId}:${name}`;
    const item = this.pluginExporterItems.get(key);
    if (!item) return;

    item.remove();
    this.pluginExporterItems.delete(key);

    // If no more plugin exporters, remove the section separator and header
    if (this.pluginExporterItems.size === 0) {
      this.pluginExporterSeparator?.remove();
      this.pluginExporterSeparator = null;
      this.pluginExporterHeader?.remove();
      this.pluginExporterHeader = null;
    }
  }

  quickExport(format: ExportFormat = 'png'): void {
    this.exportAs(format);
  }

  render(): HTMLElement {
    return this.container;
  }

  dispose(): void {
    this.deregisterDismiss?.();
    this.deregisterDismiss = null;
    this._cleanupA11yFocus?.();
    this._cleanupA11yFocus = null;
    this.frameburnSettingsMenu.dispose();
    // Remove body-mounted dropdown if present
    if (this.dropdown.parentNode) {
      this.dropdown.parentNode.removeChild(this.dropdown);
    }
  }
}
