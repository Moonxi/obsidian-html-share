import {
  FileView,
  Keymap,
  Menu,
  Notice,
  Platform,
  Scope,
  TFile,
  WorkspaceLeaf,
  requireApiVersion,
  setIcon,
} from "obsidian";
import { HtmlFindBar } from "./findBar";
import {
  computeSha256Hex,
  deriveDirectoryBaseHref,
  injectBaseHrefIntoHtml,
  posixDirname,
  posixJoin,
  removeEmbeddedShareIdFromHtml,
} from "./htmlHelpers";
import { t } from "./i18n";
import type { MoonXiHtmlSharePlugin } from "./main";
import { VIEW_TYPE_HTML } from "./types";

const DEFAULT_SANDBOX_POLICY =
  "allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads";
const HOT_RELOAD_DEBOUNCE_MS = 150;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2.0;
const ZOOM_STEP = 0.1;
const ZOOM_BADGE_HIDE_MS = 1_200;

export class HtmlFileView extends FileView {
  private readonly plugin: MoonXiHtmlSharePlugin;
  private mode: "preview" | "source" = "preview";
  private stageEl: HTMLDivElement | null = null;
  private findBar: HtmlFindBar | null = null;
  private zoomBadgeEl: HTMLDivElement | null = null;
  private zoomBadgeTimer: number | null = null;
  private zoomLevel = 1.0;

  private iframeEl: HTMLIFrameElement | null = null;
  private iframeLoaded = false;
  private lastRenderedHadMarkup = false;
  private lastRenderedHash: string | null = null;
  private hasRenderError = false;
  private sourceEditorEl: HTMLTextAreaElement | null = null;
  private sourceDirty = false;
  private savingSource = false;
  private actionsRegistered = false;
  private renderSeq = 0;
  private pendingRenderSeq = 0;
  private reloadTimer: number | null = null;

  private modeActionEl: HTMLElement | null = null;
  private findActionEl: HTMLElement | null = null;
  private printActionEl: HTMLElement | null = null;
  private shareActionEl: HTMLElement | null = null;

  private readonly patchedKeyDocs = new WeakSet<Document>();
  private readonly patchedNavDocs = new WeakSet<Document>();
  private readonly patchedClipboardWins = new WeakSet<Window>();

  constructor(leaf: WorkspaceLeaf, plugin: MoonXiHtmlSharePlugin) {
    super(leaf);
    this.plugin = plugin;
    this.allowNoFile = false;
    this.setupViewScope();
  }

  private setupViewScope(): void {
    if (!requireApiVersion("1.5.7")) {
      return;
    }
    const viewScope = new Scope(this.app.scope);

    viewScope.register(["Mod"], "f", () => {
      this.openFindBar();
      return false;
    });

    viewScope.register(["Mod"], "=", () => {
      this.zoomIn();
      return false;
    });

    viewScope.register(["Mod"], "+", () => {
      this.zoomIn();
      return false;
    });

    viewScope.register(["Mod", "Shift"], "=", () => {
      this.zoomIn();
      return false;
    });

    viewScope.register(["Mod", "Shift"], "+", () => {
      this.zoomIn();
      return false;
    });

    viewScope.register(["Mod"], "-", () => {
      this.zoomOut();
      return false;
    });

    viewScope.register(["Mod"], "0", () => {
      this.resetZoom();
      return false;
    });

    viewScope.register(null, "Escape", () => {
      if (this.findBar?.isOpen()) {
        this.findBar.close();
        return false;
      }
      return undefined;
    });

    this.scope = viewScope;
  }

  public override getViewType(): string {
    return VIEW_TYPE_HTML;
  }

  public override getDisplayText(): string {
    return this.file ? this.file.basename : "HTML";
  }

  public override getIcon(): string {
    return "file-code";
  }

  public override canAcceptExtension(extension: string): boolean {
    const lower = extension.toLowerCase();
    return lower === "html" || lower === "htm";
  }

  public override onPaneMenu(menu: Menu, source: string): void {
    super.onPaneMenu(menu, source);
    const file = this.file;
    if (!file) {
      return;
    }

    if (source === "more-options") {
      const strings = t();
      menu.addItem((item) =>
        item
          .setSection("pane")
          .setTitle(this.mode === "preview" ? strings.switchToSource : strings.switchToPreview)
          .setIcon(this.mode === "preview" ? "code" : "eye")
          .onClick(() => {
            void this.toggleMode();
          }),
      );
      menu.addItem((item) =>
        item
          .setSection("pane")
          .setTitle(strings.findInPage)
          .setIcon("search")
          .onClick(() => {
            this.openFindBar();
          }),
      );
      menu.addItem((item) =>
        item
          .setSection("pane")
          .setTitle(strings.menuReloadPage)
          .setIcon("refresh-cw")
          .onClick(() => {
            void this.forceReload();
          }),
      );
      menu.addItem((item) =>
        item
          .setSection("pane")
          .setTitle(strings.menuZoomIn)
          .setIcon("zoom-in")
          .onClick(() => {
            this.zoomIn();
          }),
      );
      menu.addItem((item) =>
        item
          .setSection("pane")
          .setTitle(strings.menuZoomOut)
          .setIcon("zoom-out")
          .onClick(() => {
            this.zoomOut();
          }),
      );
      menu.addItem((item) =>
        item
          .setSection("pane")
          .setTitle(strings.menuResetZoom)
          .setIcon("rotate-ccw")
          .onClick(() => {
            this.resetZoom();
          }),
      );
      menu.addItem((item) =>
        item
          .setSection("action")
          .setTitle(strings.printOrPdf)
          .setIcon("printer")
          .onClick(() => {
            this.printDocument();
          }),
      );
    }

    // Match Obsidian EditableFileView behavior so all native file operations
    // (rename, delete, move, reveal, copy path) and plugin file-menu share items appear.
    this.app.workspace.trigger("file-menu", menu, file, source, this.leaf);
  }

  private ensureViewChrome(): HTMLDivElement {
    if (!this.stageEl || !this.stageEl.isConnected) {
      this.contentEl.empty();
      this.stageEl = this.contentEl.createDiv({ cls: "moonxi-html-stage" });
      this.findBar = new HtmlFindBar(this.contentEl, {
        getMode: () => this.mode,
        isStrictSandbox: () => this.plugin.settings.strictSandbox,
        getIframe: () => (this.plugin.settings.strictSandbox ? null : this.iframeEl),
        getIframeDocument: () => {
          if (this.plugin.settings.strictSandbox || !this.iframeEl) {
            return null;
          }
          try {
            return this.iframeEl.contentDocument;
          } catch {
            return null;
          }
        },
        getSourceEditor: () => this.sourceEditorEl,
        onCloseRestoreFocus: () => {
          if (this.mode === "source") {
            this.sourceEditorEl?.focus();
          } else {
            try {
              this.iframeEl?.contentWindow?.focus();
            } catch {
              // Ignore focus restriction
            }
          }
        },
      });
      this.zoomBadgeEl = this.contentEl.createDiv({
        cls: "moonxi-zoom-badge",
        text: "100%",
      });
    }
    return this.stageEl;
  }

  public override async onOpen(): Promise<void> {
    await super.onOpen();
    this.contentEl.addClass("moonxi-html-view-content");
    const stage = this.ensureViewChrome();
    const strings = t();

    if (!this.actionsRegistered) {
      this.actionsRegistered = true;

      this.modeActionEl = this.addAction("code", strings.switchToSource, () => {
        void this.toggleMode();
      });

      this.findActionEl = this.addAction("search", strings.findInPage, () => {
        this.openFindBar();
      });

      this.printActionEl = this.addAction("printer", strings.printOrPdf, () => {
        this.printDocument();
      });

      if (Platform.isDesktopApp) {
        this.addAction("external-link", strings.openExternalApp, () => {
          if (this.file) {
            this.plugin.openInExternalEditor(this.file);
          }
        });
      }

      this.shareActionEl = this.addAction("share-2", strings.shareOneClick, () => {
        if (this.file) {
          void this.plugin.handleViewShareAction(this.file);
        }
      });
    }

    this.refreshActionIcons();

    if (this.file && stage.childElementCount === 0 && this.pendingRenderSeq === 0) {
      await this.renderActiveMode(this.file);
    }
  }

  public override async onClose(): Promise<void> {
    this.clearTimers();
    this.renderSeq++;
    this.pendingRenderSeq = 0;
    await this.flushDirtySourceIfNeeded();
    this.findBar?.destroy();
    this.findBar = null;
    this.stageEl = null;
    this.zoomBadgeEl = null;
    this.iframeEl = null;
    this.iframeLoaded = false;
    this.lastRenderedHadMarkup = false;
    this.lastRenderedHash = null;
    this.hasRenderError = false;
    this.sourceEditorEl = null;
    this.contentEl.empty();
    await super.onClose();
  }

  public override async onLoadFile(file: TFile): Promise<void> {
    await super.onLoadFile(file);
    this.sourceDirty = false;
    this.hasRenderError = false;
    this.lastRenderedHash = null;
    this.zoomLevel = 1.0;
    this.ensureViewChrome();
    this.refreshActionIcons(file);
    await this.renderActiveMode(file);
  }

  public override async onUnloadFile(file: TFile): Promise<void> {
    this.clearTimers();
    this.renderSeq++;
    this.pendingRenderSeq = 0;
    await this.flushDirtySourceIfNeeded(file);
    this.findBar?.close();
    this.iframeEl = null;
    this.iframeLoaded = false;
    this.lastRenderedHadMarkup = false;
    this.lastRenderedHash = null;
    this.hasRenderError = false;
    this.sourceEditorEl = null;
    this.stageEl?.empty();
    await super.onUnloadFile(file);
  }

  private clearTimers(): void {
    if (this.reloadTimer !== null) {
      window.clearTimeout(this.reloadTimer);
      this.reloadTimer = null;
    }
    if (this.zoomBadgeTimer !== null) {
      window.clearTimeout(this.zoomBadgeTimer);
      this.zoomBadgeTimer = null;
    }
  }

  public openFindBar(): void {
    this.ensureViewChrome();
    let selectedText = "";
    if (this.mode === "preview" && !this.plugin.settings.strictSandbox) {
      try {
        selectedText = this.iframeEl?.contentWindow?.getSelection()?.toString() ?? "";
      } catch {
        selectedText = "";
      }
    } else if (this.mode === "source" && this.sourceEditorEl) {
      const start = this.sourceEditorEl.selectionStart;
      const end = this.sourceEditorEl.selectionEnd;
      if (end > start) {
        selectedText = this.sourceEditorEl.value.slice(start, end);
      }
    }
    this.findBar?.open(selectedText);
  }

  public zoomIn(): void {
    this.setZoomLevel(Math.min(MAX_ZOOM, Math.round((this.zoomLevel + ZOOM_STEP) * 10) / 10));
  }

  public zoomOut(): void {
    this.setZoomLevel(Math.max(MIN_ZOOM, Math.round((this.zoomLevel - ZOOM_STEP) * 10) / 10));
  }

  public resetZoom(): void {
    this.setZoomLevel(1.0);
  }

  private setZoomLevel(nextZoom: number): void {
    const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextZoom));
    this.zoomLevel = clamped;
    this.applyZoomToCurrentContent();
    this.flashZoomBadge();
  }

  private applyZoomToCurrentContent(): void {
    const pct = `${Math.round(this.zoomLevel * 100)}%`;
    if (this.mode === "preview" && this.iframeEl && !this.plugin.settings.strictSandbox) {
      try {
        const doc = this.iframeEl.contentDocument;
        const head = doc?.head;
        if (doc && head) {
          const zoomCss = `html { zoom: ${pct}; }`;
          const existing = doc.getElementById("moonxi-reader-zoom");
          if (existing) {
            existing.textContent = zoomCss;
          } else {
            const styleEl = createEl("style", {
              attr: { id: "moonxi-reader-zoom" },
              text: zoomCss,
            });
            head.appendChild(styleEl);
          }
        }
      } catch {
        // Ignore strict sandbox restriction
      }
    } else if (this.mode === "source" && this.sourceEditorEl) {
      const px = Math.round(13.5 * this.zoomLevel * 10) / 10;
      this.sourceEditorEl.setCssProps({ "--moonxi-source-font-size": `${px}px` });
    }
  }

  private flashZoomBadge(): void {
    if (!this.zoomBadgeEl) {
      return;
    }
    this.zoomBadgeEl.setText(`${Math.round(this.zoomLevel * 100)}%`);
    this.zoomBadgeEl.addClass("is-visible");
    if (this.zoomBadgeTimer !== null) {
      window.clearTimeout(this.zoomBadgeTimer);
    }
    this.zoomBadgeTimer = window.setTimeout(() => {
      this.zoomBadgeTimer = null;
      this.zoomBadgeEl?.removeClass("is-visible");
    }, ZOOM_BADGE_HIDE_MS);
  }

  public printDocument(): void {
    const strings = t();
    if (this.mode !== "preview") {
      new Notice(strings.sourceModePrintHint);
      return;
    }
    if (this.plugin.settings.strictSandbox) {
      new Notice(strings.strictSandboxPrintHint);
      return;
    }
    try {
      const contentWin = this.iframeEl?.contentWindow;
      if (contentWin && typeof contentWin.print === "function") {
        contentWin.focus();
        contentWin.print();
        return;
      }
    } catch {
      // Fall back to host window print
    }
    window.print();
  }

  public async forceReload(): Promise<void> {
    if (!this.file) {
      return;
    }
    this.lastRenderedHash = null;
    if (this.mode === "preview") {
      await this.renderPreviewMode(this.file, true, true);
    } else {
      await this.flushDirtySourceIfNeeded(this.file);
      await this.renderSourceMode(this.file);
    }
  }

  public async toggleMode(): Promise<void> {
    if (!this.file) {
      return;
    }
    if (this.mode === "preview") {
      this.findBar?.clearHighlights();
      this.mode = "source";
      this.refreshActionIcons(this.file);
      await this.renderActiveMode(this.file);
    } else {
      await this.flushDirtySourceIfNeeded(this.file);
      this.mode = "preview";
      this.lastRenderedHash = null;
      this.refreshActionIcons(this.file);
      await this.renderActiveMode(this.file);
    }
  }

  public refreshActionIcons(targetFile?: TFile | null): void {
    const strings = t();
    if (this.modeActionEl) {
      if (this.mode === "preview") {
        setIcon(this.modeActionEl, "code");
        this.modeActionEl.setAttribute("aria-label", strings.switchToSource);
      } else {
        setIcon(this.modeActionEl, "eye");
        this.modeActionEl.setAttribute("aria-label", strings.switchToPreview);
      }
    }

    if (this.findActionEl) {
      this.findActionEl.setAttribute("aria-label", strings.findInPage);
    }
    if (this.printActionEl) {
      this.printActionEl.setAttribute("aria-label", strings.printOrPdf);
    }

    if (this.shareActionEl) {
      const activeFile = targetFile ?? this.file;
      const entry = activeFile
        ? this.plugin.manifestStore.findByPath(activeFile.path)
        : undefined;
      if (entry && entry.active) {
        setIcon(this.shareActionEl, "link");
        this.shareActionEl.addClass("is-shared");
        this.shareActionEl.setAttribute(
          "aria-label",
          entry.hasPassword ? strings.manageShareProtected : strings.manageShare,
        );
      } else {
        setIcon(this.shareActionEl, "share-2");
        this.shareActionEl.removeClass("is-shared");
        this.shareActionEl.setAttribute("aria-label", strings.shareOneClick);
      }
    }
  }

  public applySandboxPolicyAndReload(): void {
    if (!this.file) {
      return;
    }
    this.lastRenderedHash = null;
    if (this.mode === "preview") {
      void this.renderPreviewMode(this.file, true, true);
    }
  }

  public ensurePreviewHealthy(): void {
    if (
      this.mode !== "preview" ||
      !this.file ||
      this.pendingRenderSeq !== 0 ||
      this.hasRenderError
    ) {
      return;
    }

    const stage = this.stageEl;
    let needsHeal =
      !stage ||
      !this.iframeEl ||
      !this.iframeEl.isConnected ||
      this.iframeEl.parentElement !== stage ||
      stage.childElementCount === 0;

    if (
      !needsHeal &&
      this.iframeEl &&
      this.iframeLoaded &&
      this.lastRenderedHadMarkup &&
      !this.plugin.settings.strictSandbox
    ) {
      try {
        const doc = this.iframeEl.contentDocument;
        if (
          !doc ||
          !doc.body ||
          (doc.readyState === "complete" &&
            (doc.head?.childElementCount ?? 0) === 0 &&
            doc.body.childElementCount === 0 &&
            (doc.body.textContent ?? "").trim().length === 0)
        ) {
          needsHeal = true;
        }
      } catch {
        // Strict sandbox or restricted frame
      }
    }

    if (needsHeal) {
      this.lastRenderedHash = null;
      void this.renderPreviewMode(this.file, true, true);
    }
  }

  public notifyExternalOrVaultModify(): void {
    if (!this.file || this.savingSource) {
      return;
    }
    if (this.mode === "source") {
      if (!this.sourceDirty && this.sourceEditorEl) {
        const targetPath = this.file.path;
        void this.app.vault.read(this.file).then((latest) => {
          if (
            this.mode === "source" &&
            this.file?.path === targetPath &&
            this.sourceEditorEl &&
            !this.sourceDirty
          ) {
            this.sourceEditorEl.value = latest;
            this.findBar?.refreshForNewContent();
          }
        });
      }
      return;
    }

    if (this.reloadTimer !== null) {
      window.clearTimeout(this.reloadTimer);
    }
    this.reloadTimer = window.setTimeout(() => {
      this.reloadTimer = null;
      if (this.file && this.mode === "preview") {
        void this.renderPreviewMode(this.file, true, false);
      }
    }, HOT_RELOAD_DEBOUNCE_MS);
  }

  private async renderActiveMode(file: TFile): Promise<void> {
    if (this.mode === "preview") {
      await this.renderPreviewMode(file, false, true);
    } else {
      await this.renderSourceMode(file);
    }
  }

  private async renderPreviewMode(
    file: TFile,
    preserveScroll: boolean,
    forceRepaint: boolean,
  ): Promise<void> {
    const seq = ++this.renderSeq;
    this.pendingRenderSeq = seq;
    const stage = this.ensureViewChrome();

    let savedScrollX = 0;
    let savedScrollY = 0;

    if (preserveScroll && this.iframeEl) {
      try {
        savedScrollX = this.iframeEl.contentWindow?.scrollX ?? 0;
        savedScrollY = this.iframeEl.contentWindow?.scrollY ?? 0;
      } catch {
        savedScrollX = 0;
        savedScrollY = 0;
      }
    }

    try {
      const rawHtml = await this.app.vault.read(file);
      if (seq !== this.renderSeq || this.file?.path !== file.path || this.mode !== "preview") {
        return;
      }

      const visualContent = removeEmbeddedShareIdFromHtml(rawHtml);
      const nextHash = await computeSha256Hex(new TextEncoder().encode(visualContent));
      if (seq !== this.renderSeq || this.file?.path !== file.path || this.mode !== "preview") {
        return;
      }

      if (
        !forceRepaint &&
        this.lastRenderedHash === nextHash &&
        this.iframeEl &&
        this.iframeEl.isConnected
      ) {
        return;
      }

      const resourceUrl = this.app.vault.getResourcePath(file);
      const baseHref = deriveDirectoryBaseHref(resourceUrl);
      const preparedHtml = injectBaseHrefIntoHtml(rawHtml, baseHref);

      const strictSandbox = this.plugin.settings.strictSandbox;
      const desiredSandbox = strictSandbox ? "" : DEFAULT_SANDBOX_POLICY;

      // Configure detached iframe sandbox + handlers + srcdoc BEFORE mounting into DOM
      const iframe = createEl("iframe", {
        cls: "moonxi-html-iframe",
        attr: {
          allow: "clipboard-write; clipboard-read",
          sandbox: desiredSandbox,
        },
      });

      iframe.onload = () => {
        if (this.iframeEl !== iframe) {
          return;
        }
        this.iframeLoaded = true;
        if (!strictSandbox) {
          this.installIframeClipboardFallback(iframe);
          this.installIframeNavigationHandler(iframe, file);
          this.installIframeKeydownHandler(iframe);
          if (this.zoomLevel !== 1.0) {
            this.applyZoomToCurrentContent();
          }
        }
        this.findBar?.refreshForNewContent();

        if (preserveScroll && (savedScrollX > 0 || savedScrollY > 0)) {
          const restoreScroll = () => {
            try {
              iframe.contentWindow?.scrollTo(savedScrollX, savedScrollY);
            } catch {
              // Strict sandbox prevents scrollTo
            }
          };
          restoreScroll();
          try {
            const targetWin = iframe.contentWindow ?? window;
            targetWin.requestAnimationFrame(() => restoreScroll());
          } catch {
            // Ignore
          }
        }
      };

      iframe.onerror = () => {
        if (this.iframeEl !== iframe) {
          return;
        }
        this.renderPreviewErrorState(file, t().previewLoadFailed);
      };

      iframe.srcdoc = preparedHtml;

      this.sourceEditorEl = null;
      this.iframeLoaded = false;
      this.hasRenderError = false;
      this.lastRenderedHash = nextHash;
      this.lastRenderedHadMarkup = preparedHtml.trim().length > 0;
      stage.empty();
      stage.appendChild(iframe);
      this.iframeEl = iframe;
    } catch (err) {
      if (seq !== this.renderSeq || this.file?.path !== file.path || this.mode !== "preview") {
        return;
      }
      const errMsg = err instanceof Error ? err.message : String(err);
      this.renderPreviewErrorState(file, t().readHtmlFailed(errMsg));
    } finally {
      if (this.pendingRenderSeq === seq) {
        this.pendingRenderSeq = 0;
      }
    }
  }

  private renderPreviewErrorState(file: TFile, message: string): void {
    const stage = this.ensureViewChrome();
    const strings = t();
    this.iframeEl = null;
    this.iframeLoaded = false;
    this.sourceEditorEl = null;
    this.lastRenderedHash = null;
    this.hasRenderError = true;
    stage.empty();

    const wrapper = stage.createDiv({ cls: "moonxi-html-error-state" });
    wrapper.createDiv({
      cls: "moonxi-html-error-message",
      text: message,
    });

    const actions = wrapper.createDiv({ cls: "moonxi-html-error-actions" });
    const retryBtn = actions.createEl("button", {
      text: strings.retryPreview,
      cls: "mod-cta",
    });
    retryBtn.addEventListener("click", () => {
      this.hasRenderError = false;
      void this.renderPreviewMode(file, false, true);
    });

    const sourceBtn = actions.createEl("button", { text: strings.viewSource });
    sourceBtn.addEventListener("click", () => {
      this.hasRenderError = false;
      this.mode = "source";
      this.refreshActionIcons(file);
      void this.renderSourceMode(file);
    });
  }

  private installIframeKeydownHandler(iframe: HTMLIFrameElement): void {
    try {
      const doc = iframe.contentDocument;
      if (!doc || this.patchedKeyDocs.has(doc)) {
        return;
      }
      this.patchedKeyDocs.add(doc);

      doc.addEventListener("keydown", (evt: KeyboardEvent) => {
        const isMod = Platform.isMacOS ? evt.metaKey : evt.ctrlKey;
        if (isMod && !evt.altKey) {
          const lower = evt.key.toLowerCase();
          if (lower === "f" && !evt.shiftKey) {
            evt.preventDefault();
            evt.stopPropagation();
            this.openFindBar();
            return;
          }
          if (evt.key === "=" || evt.key === "+") {
            evt.preventDefault();
            evt.stopPropagation();
            this.zoomIn();
            return;
          }
          if (evt.key === "-" && !evt.shiftKey) {
            evt.preventDefault();
            evt.stopPropagation();
            this.zoomOut();
            return;
          }
          if (evt.key === "0" && !evt.shiftKey) {
            evt.preventDefault();
            evt.stopPropagation();
            this.resetZoom();
            return;
          }
          if (lower === "p" && !evt.shiftKey) {
            evt.preventDefault();
            evt.stopPropagation();
            this.printDocument();
            return;
          }
        }
        if (evt.key === "Escape" && this.findBar?.isOpen()) {
          evt.preventDefault();
          evt.stopPropagation();
          this.findBar.close();
        }
      });
    } catch {
      // Strict sandbox or restricted frame
    }
  }

  /**
   * VIEW-04: Intercepts in-page `#hash` anchors, external `http(s)/mailto/tel` links,
   * `obsidian://` URIs, and relative intra-vault `.html/.htm/.md` links.
   */
  private installIframeNavigationHandler(iframe: HTMLIFrameElement, currentFile: TFile): void {
    try {
      const doc = iframe.contentDocument;
      if (!doc || this.patchedNavDocs.has(doc)) {
        return;
      }
      this.patchedNavDocs.add(doc);

      doc.addEventListener("click", (evt: MouseEvent) => {
        if (evt.defaultPrevented || evt.button !== 0) {
          return;
        }
        const target = evt.target as Element | null;
        const anchor = target?.closest?.("a[href]");
        if (!anchor || anchor.hasAttribute("download")) {
          return;
        }
        const rawHref = (anchor.getAttribute("href") ?? "").trim();
        if (!rawHref) {
          return;
        }

        // 1. In-page `#hash` anchor smooth scroll
        if (rawHref.startsWith("#")) {
          evt.preventDefault();
          if (rawHref === "#") {
            iframe.contentWindow?.scrollTo({ top: 0, behavior: "smooth" });
            return;
          }
          let rawId = rawHref.slice(1);
          try {
            rawId = decodeURIComponent(rawId);
          } catch {
            // Keep raw fragment
          }
          if (!rawId) {
            iframe.contentWindow?.scrollTo({ top: 0, behavior: "smooth" });
            return;
          }
          const dest =
            doc.getElementById(rawId) ??
            Array.from(doc.getElementsByName(rawId))[0] ??
            null;
          dest?.scrollIntoView({ behavior: "smooth", block: "start" });
          return;
        }

        const lowerHref = rawHref.toLowerCase();

        // 2. Block non-navigational / pseudo-protocol schemes so srcdoc iframe never navigates away
        if (
          lowerHref.startsWith("javascript:") ||
          lowerHref.startsWith("data:") ||
          lowerHref.startsWith("blob:") ||
          lowerHref.startsWith("about:")
        ) {
          evt.preventDefault();
          return;
        }

        // 3. External URLs -> open safely in system browser without navigating iframe
        if (
          lowerHref.startsWith("http://") ||
          lowerHref.startsWith("https://") ||
          lowerHref.startsWith("mailto:") ||
          lowerHref.startsWith("tel:")
        ) {
          evt.preventDefault();
          this.plugin.openExternalUrl(rawHref);
          return;
        }

        // 4. `obsidian://` protocol links
        if (lowerHref.startsWith("obsidian://")) {
          evt.preventDefault();
          try {
            const parsed = new URL(rawHref);
            const fileParam = parsed.searchParams.get("file") ?? parsed.searchParams.get("path");
            if (fileParam) {
              const newLeaf = Keymap.isModEvent(evt);
              void this.app.workspace.openLinkText(
                decodeURIComponent(fileParam),
                currentFile.path,
                newLeaf,
              );
              return;
            }
          } catch {
            // Fall back to system protocol handler
          }
          this.plugin.openExternalUrl(rawHref);
          return;
        }

        // 5. Block arbitrary `file://` or unknown scheme escapes
        if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawHref)) {
          evt.preventDefault();
          return;
        }

        // 6. Intra-vault relative link (`.html`, `.htm`, `.md`, or any vault file)
        evt.preventDefault();
        const hashIdx = rawHref.indexOf("#");
        const subpath = hashIdx >= 0 ? rawHref.slice(hashIdx) : "";
        const beforeHash = hashIdx >= 0 ? rawHref.slice(0, hashIdx) : rawHref;
        const cleanRel = (beforeHash.split("?")[0] ?? "").trim();
        if (!cleanRel) {
          return;
        }

        let decodedRel = cleanRel;
        try {
          decodedRel = decodeURIComponent(cleanRel);
        } catch {
          // Keep raw string
        }

        const resolvedVaultPath = this.resolveVaultRelativeTarget(currentFile.path, decodedRel);
        if (!resolvedVaultPath) {
          new Notice(t().targetFileNotFound(decodedRel));
          return;
        }

        const directFile = this.app.vault.getAbstractFileByPath(resolvedVaultPath);
        const linkedDest =
          directFile instanceof TFile
            ? directFile
            : this.app.metadataCache.getFirstLinkpathDest(decodedRel, currentFile.path);

        if (!linkedDest) {
          new Notice(t().targetFileNotFound(decodedRel));
          return;
        }

        const newLeaf = Keymap.isModEvent(evt);
        void this.app.workspace.openLinkText(
          `${linkedDest.path}${subpath}`,
          currentFile.path,
          newLeaf,
        );
      });
    } catch {
      // Strict sandbox or restricted frame
    }
  }

  private resolveVaultRelativeTarget(sourceFilePath: string, relHref: string): string | null {
    const clean = relHref.replace(/\\/g, "/").trim();
    if (!clean || clean.startsWith("/")) {
      const rootCandidate = clean.replace(/^\/+/, "");
      return rootCandidate && !rootCandidate.startsWith("..") ? rootCandidate : null;
    }
    const baseDir = posixDirname(sourceFilePath);
    const joined = baseDir && baseDir !== "." ? posixJoin(baseDir, clean) : posixJoin(clean);
    if (!joined || joined === "." || joined.startsWith("../") || joined === "..") {
      return null;
    }
    return joined;
  }

  private installIframeClipboardFallback(iframe: HTMLIFrameElement): void {
    try {
      const win = iframe.contentWindow;
      if (!win || this.patchedClipboardWins.has(win)) {
        return;
      }
      this.patchedClipboardWins.add(win);

      const hostCopy = (text: string) => this.plugin.copyToClipboard(text);
      const nav = win.navigator;
      if (nav?.clipboard && typeof nav.clipboard.writeText === "function") {
        const origWrite = nav.clipboard.writeText.bind(nav.clipboard);
        nav.clipboard.writeText = async (text: string): Promise<void> => {
          try {
            await origWrite(text);
          } catch {
            await hostCopy(String(text ?? ""));
          }
        };
      }
    } catch {
      // Strict sandbox or restricted frame
    }
  }

  private async renderSourceMode(file: TFile): Promise<void> {
    const seq = ++this.renderSeq;
    this.pendingRenderSeq = seq;
    const stage = this.ensureViewChrome();

    try {
      const initialSource = await this.app.vault.read(file);
      if (seq !== this.renderSeq || this.file?.path !== file.path || this.mode !== "source") {
        return;
      }

      this.iframeEl = null;
      this.iframeLoaded = false;
      this.hasRenderError = false;
      stage.empty();

      const textarea = stage.createEl("textarea", {
        cls: "moonxi-html-source-editor",
      });
      textarea.spellcheck = false;
      textarea.value = initialSource;
      this.sourceDirty = false;

      textarea.addEventListener("input", () => {
        this.sourceDirty = true;
      });

      textarea.addEventListener("keydown", (evt: KeyboardEvent) => {
        const isMod = Platform.isMacOS ? evt.metaKey : evt.ctrlKey;
        if (isMod && evt.key.toLowerCase() === "s") {
          evt.preventDefault();
          void this.saveSourceContent(file, true);
          return;
        }
        if (isMod && evt.key.toLowerCase() === "f" && !evt.shiftKey) {
          evt.preventDefault();
          this.openFindBar();
          return;
        }
        if (evt.key === "Tab" && !evt.metaKey && !evt.ctrlKey && !evt.altKey) {
          evt.preventDefault();
          const start = textarea.selectionStart;
          const end = textarea.selectionEnd;
          const val = textarea.value;
          textarea.value = `${val.slice(0, start)}  ${val.slice(end)}`;
          textarea.selectionStart = start + 2;
          textarea.selectionEnd = start + 2;
          this.sourceDirty = true;
        }
      });

      this.sourceEditorEl = textarea;
      if (this.zoomLevel !== 1.0) {
        this.applyZoomToCurrentContent();
      }
      this.findBar?.refreshForNewContent();
    } finally {
      if (this.pendingRenderSeq === seq) {
        this.pendingRenderSeq = 0;
      }
    }
  }

  private async saveSourceContent(targetFile: TFile, showNotice: boolean): Promise<void> {
    if (!this.sourceEditorEl) {
      return;
    }
    const content = this.sourceEditorEl.value;
    this.savingSource = true;
    try {
      await this.app.vault.modify(targetFile, content);
      this.sourceDirty = false;
      if (showNotice) {
        new Notice(t().sourceSaved);
      }
    } finally {
      this.savingSource = false;
    }
  }

  private async flushDirtySourceIfNeeded(targetFile?: TFile | null): Promise<void> {
    const file = targetFile ?? this.file;
    if (this.mode === "source" && this.sourceDirty && this.sourceEditorEl && file) {
      await this.saveSourceContent(file, false);
    }
  }
}
