import {
  Menu,
  Notice,
  Platform,
  Plugin,
  TAbstractFile,
  TFile,
  WorkspaceLeaf,
  getLanguage,
  normalizePath,
  requestUrl,
  requireApiVersion,
} from "obsidian";
import {
  isValidShareIdFormat,
  parseShareIdInput,
  posixBasename,
  posixDirname,
} from "./htmlHelpers";
import { HtmlFileView } from "./htmlView";
import { setLanguageProvider, t } from "./i18n";
import { ManifestStore, isHtmlPath, normalizeVaultPath } from "./manifestStore";
import { CloudflareWorkerProvider } from "./provider";
import { HtmlShareSettingTab } from "./settingsTab";
import {
  BindExistingShareModal,
  type BindableShareCandidate,
  ShareManageModal,
} from "./shareModal";
import { MicroSoundEngine } from "./sound";
import { ShareSyncQueue } from "./syncQueue";
import {
  DEFAULT_SETTINGS,
  type HtmlShareSettings,
  type HttpTransport,
  type RemoteReconcileResult,
  type TransportRequest,
  type TransportResponse,
  VIEW_TYPE_HTML,
  type VaultFileInfo,
  type VaultIO,
} from "./types";

const LAYOUT_HEAL_DEBOUNCE_MS = 80;
const SELF_MODIFY_SUPPRESS_TTL_MS = 1_500;

function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function createObsidianRequestTransport(): HttpTransport {
  return async (req: TransportRequest): Promise<TransportResponse> => {
    let bodyPayload: string | ArrayBuffer | undefined;
    if (typeof req.body === "string") {
      bodyPayload = req.body;
    } else if (req.body instanceof Uint8Array) {
      bodyPayload = toExactArrayBuffer(req.body);
    } else if (req.body instanceof ArrayBuffer) {
      bodyPayload = req.body;
    }

    const resp = await requestUrl({
      url: req.url,
      method: req.method,
      headers: req.headers,
      body: bodyPayload,
      throw: false,
    });

    const normalizedHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(resp.headers ?? {})) {
      normalizedHeaders[k.toLowerCase()] = v;
    }

    const text = resp.text ?? "";
    return {
      status: resp.status,
      headers: normalizedHeaders,
      text,
      json: <T = unknown>() => JSON.parse(text || "{}") as T,
    };
  };
}

export class MoonXiHtmlSharePlugin extends Plugin {
  public settings: HtmlShareSettings = { ...DEFAULT_SETTINGS };
  public manifestStore!: ManifestStore;
  public provider!: CloudflareWorkerProvider;
  public syncQueue!: ShareSyncQueue;
  public sound!: MicroSoundEngine;

  private layoutHealTimer: number | null = null;
  private readonly selfModifyingPaths = new Map<string, number>();
  private readonly inFlightPublishes = new Map<string, Promise<void>>();

  private createVaultIO(): VaultIO {
    const { vault } = this.app;
    const { adapter } = vault;

    return {
      exists: async (relPath: string): Promise<boolean> => {
        const norm = normalizePath(relPath);
        if (vault.getAbstractFileByPath(norm) instanceof TFile) {
          return true;
        }
        return adapter.exists(norm);
      },

      readText: async (relPath: string): Promise<string> => {
        const norm = normalizePath(relPath);
        const file = vault.getAbstractFileByPath(norm);
        if (file instanceof TFile) {
          return vault.read(file);
        }
        return adapter.read(norm);
      },

      readBinary: async (relPath: string): Promise<Uint8Array> => {
        const norm = normalizePath(relPath);
        const file = vault.getAbstractFileByPath(norm);
        const buf =
          file instanceof TFile
            ? await vault.readBinary(file)
            : await adapter.readBinary(norm);
        return new Uint8Array(buf);
      },

      writeText: async (relPath: string, content: string): Promise<void> => {
        const norm = normalizePath(relPath);
        const file = vault.getAbstractFileByPath(norm);
        if (file instanceof TFile) {
          await vault.modify(file, content);
          return;
        }
        const parentDir = posixDirname(norm);
        if (parentDir && parentDir !== "." && !(await adapter.exists(parentDir))) {
          await adapter.mkdir(parentDir);
        }
        await adapter.write(norm, content);
      },

      listHtmlFiles: (): Promise<VaultFileInfo[]> => {
        const list = vault
          .getFiles()
          .filter((f) => isHtmlPath(f.path))
          .map((f) => ({
            path: normalizeVaultPath(f.path),
            mtime: f.stat.mtime,
            size: f.stat.size,
          }));
        return Promise.resolve(list);
      },

      statFile: async (relPath: string): Promise<VaultFileInfo | null> => {
        const norm = normalizePath(relPath);
        const file = vault.getAbstractFileByPath(norm);
        if (file instanceof TFile) {
          return {
            path: normalizeVaultPath(file.path),
            mtime: file.stat.mtime,
            size: file.stat.size,
          };
        }
        const st = await adapter.stat(norm);
        if (st && st.type === "file") {
          return {
            path: normalizeVaultPath(norm),
            mtime: st.mtime,
            size: st.size,
          };
        }
        return null;
      },
    };
  }

  public override async onload(): Promise<void> {
    setLanguageProvider(() => (requireApiVersion("1.8.7") ? getLanguage() : navigator.language));
    await this.loadSettings();

    this.sound = new MicroSoundEngine(() => this.settings.enableMicroSounds);

    const manifestPath = normalizePath(
      `${this.app.vault.configDir}/plugins/${this.manifest.id}/share-manifest.json`,
    );

    this.manifestStore = new ManifestStore({
      io: this.createVaultIO(),
      manifestPath,
    });
    await this.manifestStore.load();
    await this.manifestStore.reconcileEmbeddedIds();

    this.provider = new CloudflareWorkerProvider({
      getEndpointUrl: () => this.settings.endpointUrl,
      getApiToken: () => this.settings.apiToken,
      transport: createObsidianRequestTransport(),
    });

    this.syncQueue = new ShareSyncQueue({
      manifestStore: this.manifestStore,
      provider: this.provider,
    });

    // Manage online flush strictly via Obsidian Component lifecycle (`registerDomEvent`)
    this.registerDomEvent(window, "online", () => {
      if (this.hasRemoteConfig()) {
        void this.syncQueue.flushPending();
      }
    });

    this.registerView(VIEW_TYPE_HTML, (leaf) => new HtmlFileView(leaf, this));
    this.registerExtensions(["html", "htm"], VIEW_TYPE_HTML);
    this.addSettingTab(new HtmlShareSettingTab(this.app, this));

    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf: WorkspaceLeaf | null) => {
        if (leaf?.view instanceof HtmlFileView) {
          leaf.view.ensurePreviewHealthy();
        }
      }),
    );

    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        this.scheduleHtmlViewsHealthCheck();
      }),
    );

    this.registerEvent(
      this.app.vault.on("modify", (file: TAbstractFile) => {
        if (!(file instanceof TFile) || !isHtmlPath(file.path)) {
          return;
        }
        if (this.consumeSelfModifyGuard(file.path)) {
          return;
        }
        void this.handleHtmlFileModified(file);
      }),
    );

    this.registerEvent(
      this.app.vault.on("rename", (file: TAbstractFile, oldPath: string) => {
        if (!isHtmlPath(file.path) && !isHtmlPath(oldPath)) {
          return;
        }
        void this.handleHtmlFileRenamed(oldPath, file.path);
      }),
    );

    // IRON RULE: vault.on("delete") NEVER revokes the cloud share!
    this.registerEvent(
      this.app.vault.on("delete", (file: TAbstractFile) => {
        if (!isHtmlPath(file.path)) {
          return;
        }
        void this.handleHtmlFileDeleted(file.path);
      }),
    );

    this.registerEvent(
      this.app.workspace.on("file-menu", (menu: Menu, file: TAbstractFile) => {
        if (!(file instanceof TFile) || !isHtmlPath(file.path)) {
          return;
        }
        this.populateFileContextMenu(menu, file);
      }),
    );

    this.registerCommands();

    this.app.workspace.onLayoutReady(() => {
      void this.handleLayoutReady();
    });
  }

  public override onunload(): void {
    if (this.layoutHealTimer !== null) {
      window.clearTimeout(this.layoutHealTimer);
      this.layoutHealTimer = null;
    }
    this.selfModifyingPaths.clear();
    this.inFlightPublishes.clear();
    this.syncQueue?.dispose();
    this.sound?.dispose();
    setLanguageProvider(null);
  }

  private async handleLayoutReady(): Promise<void> {
    await this.manifestStore.reconcileEmbeddedIds();
    this.refreshAllHtmlViewIcons();
    this.ensureAllHtmlViewsHealthy();

    this.registerEvent(
      this.app.vault.on("create", (file: TAbstractFile) => {
        if (!(file instanceof TFile) || !isHtmlPath(file.path)) {
          return;
        }
        void this.handleHtmlFileCreated(file);
      }),
    );

    if (this.hasRemoteConfig()) {
      try {
        await this.reconcileRemoteShares();
      } catch {
        // Silent offline degradation on startup
      }
      void this.syncQueue.flushPending();
    }
  }

  private populateFileContextMenu(menu: Menu, file: TFile): void {
    const strings = t();
    const existing = this.manifestStore.findByPath(file.path);

    if (!existing || !existing.active) {
      menu.addItem((item) =>
        item
          .setTitle(strings.menuShareAndCopy)
          .setIcon("share-2")
          .onClick(() => {
            void this.publishOrCopyShare(file);
          }),
      );
      menu.addItem((item) =>
        item
          .setTitle(strings.menuBindExisting)
          .setIcon("link")
          .onClick(() => {
            new BindExistingShareModal(this, file).open();
          }),
      );
    } else {
      menu.addItem((item) =>
        item
          .setTitle(strings.menuCopyLink)
          .setIcon("copy")
          .onClick(async () => {
            const url = this.provider.buildPublicUrl(existing.shareId);
            await this.copyToClipboard(url);
            this.sound.playCopy();
            new Notice(strings.noticeCopiedLink);
          }),
      );
      menu.addItem((item) =>
        item
          .setTitle(strings.menuManageShare)
          .setIcon("link")
          .onClick(() => {
            new ShareManageModal(this, existing.shareId).open();
          }),
      );
      menu.addItem((item) =>
        item
          .setTitle(strings.menuSyncNow)
          .setIcon("refresh-cw")
          .onClick(async () => {
            try {
              const res = await this.syncQueue.scheduleSync(existing.shareId, true);
              if (res?.skipped) {
                new Notice(strings.noticeSyncSkipped);
              } else {
                this.sound.playPublish();
                new Notice(strings.noticeSyncedLatest);
              }
            } catch (err) {
              new Notice(
                strings.noticeSyncFailed(err instanceof Error ? err.message : String(err)),
              );
            }
          }),
      );
      menu.addItem((item) =>
        item
          .setTitle(strings.menuBindOther)
          .setIcon("git-merge")
          .onClick(() => {
            new BindExistingShareModal(this, file).open();
          }),
      );
      menu.addItem((item) =>
        item
          .setTitle(strings.menuRevokeShare)
          .setIcon("trash-2")
          .onClick(async () => {
            try {
              await this.revokeShare(existing.shareId);
              this.sound.playRevoke();
              new Notice(strings.noticeRevoked);
            } catch (err) {
              new Notice(
                strings.noticeRevokeFailed(err instanceof Error ? err.message : String(err)),
              );
            }
          }),
      );
    }

    if (Platform.isDesktopApp) {
      menu.addItem((item) =>
        item
          .setTitle(strings.menuOpenExternal)
          .setIcon("external-link")
          .onClick(() => {
            this.openInExternalEditor(file);
          }),
      );
    }
  }

  private registerCommands(): void {
    const strings = t();

    this.addCommand({
      id: "share-or-copy-html",
      name: strings.cmdShareOrCopy,
      checkCallback: (checking: boolean) => {
        const file = this.getActiveHtmlFile();
        if (!file) {
          return false;
        }
        if (!checking) {
          void this.publishOrCopyShare(file);
        }
        return true;
      },
    });

    this.addCommand({
      id: "manage-html-share",
      name: strings.cmdManageShare,
      checkCallback: (checking: boolean) => {
        const file = this.getActiveHtmlFile();
        if (!file) {
          return false;
        }
        if (!checking) {
          void this.handleViewShareAction(file);
        }
        return true;
      },
    });

    this.addCommand({
      id: "bind-html-to-existing-share",
      name: strings.cmdBindExisting,
      checkCallback: (checking: boolean) => {
        const file = this.getActiveHtmlFile();
        if (!file) {
          return false;
        }
        if (!checking) {
          new BindExistingShareModal(this, file).open();
        }
        return true;
      },
    });

    this.addCommand({
      id: "toggle-html-preview-source",
      name: strings.cmdToggleMode,
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(HtmlFileView);
        if (!view) {
          return false;
        }
        if (!checking) {
          void view.toggleMode();
        }
        return true;
      },
    });

    this.addCommand({
      id: "find-in-html",
      name: strings.cmdFindInHtml,
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(HtmlFileView);
        if (!view) {
          return false;
        }
        if (!checking) {
          view.openFindBar();
        }
        return true;
      },
    });

    this.addCommand({
      id: "zoom-in-html",
      name: strings.cmdZoomInHtml,
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(HtmlFileView);
        if (!view) {
          return false;
        }
        if (!checking) {
          view.zoomIn();
        }
        return true;
      },
    });

    this.addCommand({
      id: "zoom-out-html",
      name: strings.cmdZoomOutHtml,
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(HtmlFileView);
        if (!view) {
          return false;
        }
        if (!checking) {
          view.zoomOut();
        }
        return true;
      },
    });

    this.addCommand({
      id: "reset-zoom-html",
      name: strings.cmdResetZoomHtml,
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(HtmlFileView);
        if (!view) {
          return false;
        }
        if (!checking) {
          view.resetZoom();
        }
        return true;
      },
    });

    this.addCommand({
      id: "print-html",
      name: strings.cmdPrintHtml,
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(HtmlFileView);
        if (!view) {
          return false;
        }
        if (!checking) {
          view.printDocument();
        }
        return true;
      },
    });

    this.addCommand({
      id: "reload-html",
      name: strings.cmdReloadHtml,
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(HtmlFileView);
        if (!view) {
          return false;
        }
        if (!checking) {
          void view.forceReload();
        }
        return true;
      },
    });

    if (Platform.isDesktopApp) {
      this.addCommand({
        id: "open-html-default-app",
        name: strings.cmdOpenExternal,
        checkCallback: (checking: boolean) => {
          const file = this.getActiveHtmlFile();
          if (!file) {
            return false;
          }
          if (!checking) {
            this.openInExternalEditor(file);
          }
          return true;
        },
      });
    }

    this.addCommand({
      id: "sync-all-shared-html",
      name: strings.cmdSyncAll,
      callback: async () => {
        const s = t();
        const active = this.manifestStore.listActive({ includeMissingLocally: false });
        if (active.length === 0) {
          new Notice(s.noticeNoActiveShares);
          return;
        }
        if (!this.ensureConfiguredOrNotify()) {
          return;
        }
        new Notice(s.noticeSyncingAll(active.length));
        const results = await Promise.allSettled(
          active.map((entry) => this.syncQueue.scheduleSync(entry.shareId, true)),
        );
        const failed = results.filter((r) => r.status === "rejected").length;
        if (failed === 0) {
          this.sound.playPublish();
          new Notice(s.noticeSyncedAll(active.length));
        } else {
          new Notice(s.noticeSyncedPartial(active.length - failed, failed));
        }
      },
    });
  }

  public async loadSettings(): Promise<void> {
    const loaded = (await this.loadData()) as Partial<HtmlShareSettings> | null;
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...(loaded ?? {}),
    };
  }

  public async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  private hasRemoteConfig(): boolean {
    return (
      this.settings.endpointUrl.trim().length > 0 &&
      this.settings.apiToken.trim().length > 0
    );
  }

  private markSelfModifying(vaultRelPath: string): void {
    const norm = normalizeVaultPath(vaultRelPath);
    this.selfModifyingPaths.set(norm, Date.now() + SELF_MODIFY_SUPPRESS_TTL_MS);
  }

  private consumeSelfModifyGuard(vaultRelPath: string): boolean {
    const norm = normalizeVaultPath(vaultRelPath);
    const expiry = this.selfModifyingPaths.get(norm);
    if (expiry === undefined) {
      return false;
    }
    this.selfModifyingPaths.delete(norm);
    return Date.now() <= expiry;
  }

  private async embedShareIdInVaultFile(
    vaultRelPath: string,
    shareId: string,
  ): Promise<boolean> {
    const norm = normalizeVaultPath(vaultRelPath);
    this.markSelfModifying(norm);
    const res: unknown = await this.manifestStore.writeEmbeddedShareIdToDisk(norm, shareId);
    const changed = res !== false;
    if (!changed) {
      this.selfModifyingPaths.delete(norm);
    }
    return changed;
  }

  private async removeShareIdFromVaultFile(vaultRelPath: string): Promise<boolean> {
    const norm = normalizeVaultPath(vaultRelPath);
    this.markSelfModifying(norm);
    const res: unknown = await this.manifestStore.removeEmbeddedShareIdFromDisk(norm);
    const changed = res !== false;
    if (!changed) {
      this.selfModifyingPaths.delete(norm);
    }
    return changed;
  }

  private async handleHtmlFileModified(file: TFile): Promise<void> {
    let activeEntry = this.manifestStore.findByPath(file.path);
    if (!activeEntry) {
      await this.manifestStore.onCreate(file.path);
      activeEntry = this.manifestStore.findByPath(file.path);
    }

    this.notifyHtmlViewsOfModify(file);
    if (this.settings.autoSyncOnSave && activeEntry && activeEntry.active) {
      if (this.settings.embedShareIdInHtml) {
        await this.embedShareIdInVaultFile(activeEntry.path, activeEntry.shareId);
      }
      if (this.hasRemoteConfig()) {
        void this.syncQueue.scheduleSync(activeEntry.shareId, false).catch(() => {});
      }
    }
  }

  private async handleHtmlFileRenamed(oldPath: string, newPath: string): Promise<void> {
    const updated = await this.manifestStore.onRename(oldPath, newPath);
    if (updated) {
      if (this.settings.embedShareIdInHtml && isHtmlPath(newPath)) {
        await this.embedShareIdInVaultFile(updated.path, updated.shareId);
      }
      this.refreshAllHtmlViewIcons();
    }
  }

  private async handleHtmlFileDeleted(deletedPath: string): Promise<void> {
    const prior = this.manifestStore.findByPath(deletedPath);
    await this.manifestStore.onDelete(deletedPath);
    const after = prior ? this.manifestStore.findByShareId(prior.shareId) : undefined;

    if (after?.missingLocally) {
      this.syncQueue.cancelPendingForShare(after.shareId);
    } else if (
      after &&
      after.active &&
      after.pendingSync &&
      this.settings.autoSyncOnSave &&
      this.hasRemoteConfig()
    ) {
      void this.syncQueue.scheduleSync(after.shareId, false).catch(() => {});
    }
    this.refreshAllHtmlViewIcons();
  }

  private async handleHtmlFileCreated(file: TFile): Promise<void> {
    await this.manifestStore.onCreate(file.path);
    const claimedEntry = this.manifestStore.findByPath(file.path);
    if (!claimedEntry || !claimedEntry.active || claimedEntry.missingLocally) {
      return;
    }
    if (this.settings.embedShareIdInHtml) {
      await this.embedShareIdInVaultFile(claimedEntry.path, claimedEntry.shareId);
    }
    this.refreshAllHtmlViewIcons();
    if (this.settings.autoSyncOnSave && this.hasRemoteConfig()) {
      void this.syncQueue.scheduleSync(claimedEntry.shareId, false).catch(() => {});
    }
  }

  public async reconcileRemoteShares(): Promise<RemoteReconcileResult> {
    if (!this.ensureConfiguredOrNotify()) {
      throw new Error(t().noticeTokenRequired);
    }
    const remoteShares = await this.provider.listShares();
    const res = await this.manifestStore.reconcileWithRemote(remoteShares);
    this.refreshAllHtmlViewIcons();
    return res;
  }

  public async handleViewShareAction(file: TFile): Promise<void> {
    const existing = this.manifestStore.findByPath(file.path);
    if (existing && existing.active) {
      new ShareManageModal(this, existing.shareId).open();
      return;
    }
    await this.publishOrCopyShare(file);
  }

  /**
   * SHARE-01: Doherty <100ms optimistic one-click share.
   * Immediately allocates/reads fixed shareId, copies URL to clipboard, plays copy chime,
   * highlights view icon, and syncs to Cloudflare Worker asynchronously in the background.
   */
  public async publishOrCopyShare(file: TFile): Promise<void> {
    const normPath = normalizeVaultPath(file.path);
    const inFlight = this.inFlightPublishes.get(normPath);
    if (inFlight) {
      return inFlight;
    }

    const task = this.executePublishOrCopyShare(file).finally(() => {
      if (this.inFlightPublishes.get(normPath) === task) {
        this.inFlightPublishes.delete(normPath);
      }
    });
    this.inFlightPublishes.set(normPath, task);
    return task;
  }

  private async executePublishOrCopyShare(file: TFile): Promise<void> {
    const strings = t();
    const existing = this.manifestStore.findByPath(file.path);

    if (existing && existing.active) {
      const publicUrl = this.provider.buildPublicUrl(existing.shareId);
      await this.copyToClipboard(publicUrl);
      this.sound.playCopy();
      new Notice(strings.noticeCopiedLink);

      void (async () => {
        if (this.settings.embedShareIdInHtml) {
          await this.embedShareIdInVaultFile(file.path, existing.shareId);
        }
        if (existing.pendingSync && this.hasRemoteConfig()) {
          await this.syncQueue.scheduleSync(existing.shareId, true).catch(() => {});
        }
      })();
      return;
    }

    if (!this.ensureConfiguredOrNotify()) {
      return;
    }

    const entry = await this.manifestStore.ensureShareForPath(file.path);
    const publicUrl = this.provider.buildPublicUrl(entry.shareId);

    // <100ms hot path: instant clipboard write + visual highlight + copy sound BEFORE network!
    await this.copyToClipboard(publicUrl);
    this.sound.playCopy();
    this.refreshAllHtmlViewIcons();
    new Notice(strings.noticeCopiedOptimistic);

    // Background cloud upload + meta tag embed
    void (async () => {
      try {
        if (this.settings.embedShareIdInHtml) {
          await this.embedShareIdInVaultFile(entry.path, entry.shareId);
        }
        await this.syncQueue.scheduleSync(entry.shareId, true);
        this.sound.playPublish();
        this.refreshAllHtmlViewIcons();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        new Notice(strings.noticeSyncQueuedOffline(msg));
      }
    })();
  }

  public async renameShareSlug(
    oldShareId: string,
    newShareIdInput: string,
    keepOldAlias = true,
  ): Promise<string> {
    const strings = t();
    const newShareId = parseShareIdInput(newShareIdInput);
    if (!isValidShareIdFormat(newShareId)) {
      throw new Error(strings.noticeInvalidSlug);
    }
    if (newShareId === oldShareId) {
      return this.provider.buildPublicUrl(newShareId);
    }

    const localConflict = this.manifestStore.findByShareId(newShareId);
    if (localConflict && localConflict.active && !localConflict.missingLocally) {
      throw new Error(strings.noticeSlugTaken(newShareId, localConflict.path));
    }

    if (!this.ensureConfiguredOrNotify()) {
      throw new Error(strings.noticeTokenRequired);
    }

    const oldEntry = this.manifestStore.findByShareId(oldShareId);
    if (!oldEntry) {
      throw new Error(`Share not found: ${oldShareId}`);
    }

    this.syncQueue.cancelPendingForShare(oldShareId);

    let finalUrl = this.provider.buildPublicUrl(newShareId);
    try {
      const res = await this.provider.renameShareId(oldShareId, newShareId, keepOldAlias);
      if (res.url) {
        finalUrl = res.url;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!(!oldEntry.etag && msg.includes("HTTP 404"))) {
        throw err;
      }
    }

    const migrated = await this.manifestStore.renameShareIdKey(
      oldShareId,
      newShareId,
      keepOldAlias,
    );
    if (migrated && !migrated.missingLocally) {
      if (this.settings.embedShareIdInHtml) {
        const changed = await this.embedShareIdInVaultFile(migrated.path, newShareId);
        if (changed) {
          void this.syncQueue.scheduleSync(newShareId, true).catch(() => {});
        }
      } else if (!oldEntry.etag) {
        void this.syncQueue.scheduleSync(newShareId, true).catch(() => {});
      }
    }

    await this.copyToClipboard(finalUrl);
    this.refreshAllHtmlViewIcons();
    return finalUrl;
  }

  public async bindFileToExistingShare(
    fileOrPath: TFile | string,
    targetShareIdInput: string,
    candidateMeta?: { hasPassword?: boolean; title?: string; aliases?: string[] },
  ): Promise<string> {
    const strings = t();
    const vaultRelPath = normalizeVaultPath(
      typeof fileOrPath === "string" ? fileOrPath : fileOrPath.path,
    );
    const targetShareId = parseShareIdInput(targetShareIdInput);
    if (!isValidShareIdFormat(targetShareId)) {
      throw new Error(strings.noticeInvalidSlug);
    }
    if (!this.ensureConfiguredOrNotify()) {
      throw new Error(strings.noticeTokenRequired);
    }

    const prevForFile = this.manifestStore.findByPath(vaultRelPath, true);
    const detachedTempShareId =
      prevForFile && prevForFile.shareId !== targetShareId ? prevForFile.shareId : undefined;
    if (detachedTempShareId) {
      this.syncQueue.cancelPendingForShare(detachedTempShareId);
    }

    const prevTarget = this.manifestStore.findByShareId(targetShareId);
    const displacedOldPath =
      prevTarget && prevTarget.path !== vaultRelPath ? prevTarget.path : undefined;

    this.syncQueue.cancelPendingForShare(targetShareId);

    const bound = await this.manifestStore.bindPathToExistingShare({
      vaultRelPath,
      targetShareId,
      title: candidateMeta?.title,
      hasPassword: candidateMeta?.hasPassword,
      aliases: candidateMeta?.aliases ? [...candidateMeta.aliases] : undefined,
    });

    const finalDisplacedOldPath = bound.displacedOldPath ?? displacedOldPath;
    if (finalDisplacedOldPath && finalDisplacedOldPath !== vaultRelPath) {
      await this.removeShareIdFromVaultFile(finalDisplacedOldPath);
    }

    if (this.settings.embedShareIdInHtml) {
      await this.embedShareIdInVaultFile(vaultRelPath, targetShareId);
    }

    const synced = await this.syncQueue.scheduleSync(targetShareId, true);

    if (detachedTempShareId && detachedTempShareId !== targetShareId) {
      try {
        await this.provider.unpublish(detachedTempShareId);
      } catch {
        // Ignore if temp share had never reached cloud
      }
      try {
        await this.provider.upsertAlias(detachedTempShareId, targetShareId);
      } catch {
        // Best-effort 302 redirect registration
      }
    }

    const finalUrl = synced?.url ?? this.provider.buildPublicUrl(targetShareId);
    await this.copyToClipboard(finalUrl);
    this.refreshAllHtmlViewIcons();
    return finalUrl;
  }

  public async listBindableShares(excludeShareId?: string): Promise<BindableShareCandidate[]> {
    const merged = new Map<string, BindableShareCandidate>();

    for (const local of this.manifestStore.listAll()) {
      if (!local.active || local.shareId === excludeShareId) {
        continue;
      }
      merged.set(local.shareId, {
        shareId: local.shareId,
        title: local.title ?? posixBasename(local.path),
        localPath: local.path,
        missingLocally: Boolean(local.missingLocally),
        remoteOnly: false,
        hasPassword: local.hasPassword,
        updatedAt: local.updatedAt,
        aliases: local.aliases ? [...local.aliases] : [],
      });
    }

    if (this.hasRemoteConfig()) {
      try {
        const remoteList = await this.provider.listShares();
        for (const rem of remoteList) {
          if (rem.shareId === excludeShareId) {
            continue;
          }
          const existing = merged.get(rem.shareId);
          if (existing) {
            existing.title = rem.title || existing.title;
            existing.hasPassword = rem.hasPassword;
            existing.updatedAt = rem.updatedAt || existing.updatedAt;
            existing.aliases = Array.from(new Set([...existing.aliases, ...rem.aliases]));
          } else {
            merged.set(rem.shareId, {
              shareId: rem.shareId,
              title: rem.title || rem.shareId,
              missingLocally: false,
              remoteOnly: true,
              hasPassword: rem.hasPassword,
              updatedAt: rem.updatedAt,
              aliases: [...rem.aliases],
            });
          }
        }
      } catch {
        // Offline fallback: return local manifest candidates
      }
    }

    return Array.from(merged.values()).sort((a, b) => {
      const rankA = a.missingLocally ? 0 : a.remoteOnly ? 1 : 2;
      const rankB = b.missingLocally ? 0 : b.remoteOnly ? 1 : 2;
      if (rankA !== rankB) {
        return rankA - rankB;
      }
      return (b.updatedAt || "").localeCompare(a.updatedAt || "");
    });
  }

  public async updateSharePassword(
    shareId: string,
    password: string | null,
  ): Promise<void> {
    if (!this.ensureConfiguredOrNotify()) {
      throw new Error(t().noticeTokenRequired);
    }
    const res = await this.provider.updatePassword(shareId, password);
    await this.manifestStore.updateEntry(shareId, {
      hasPassword: res.hasPassword,
      updatedAt: res.updatedAt,
    });
    this.refreshAllHtmlViewIcons();
  }

  public async revokeShare(shareId: string): Promise<void> {
    if (!this.ensureConfiguredOrNotify()) {
      throw new Error(t().noticeTokenRequired);
    }
    const entry = this.manifestStore.findByShareId(shareId);
    await this.syncQueue.unpublishShare(shareId);
    if (entry && !entry.missingLocally) {
      await this.removeShareIdFromVaultFile(entry.path);
    }
    this.refreshAllHtmlViewIcons();
  }

  public refreshAllHtmlViewIcons(): void {
    const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_HTML);
    for (const leaf of leaves) {
      if (leaf.view instanceof HtmlFileView) {
        leaf.view.refreshActionIcons();
      }
    }
  }

  public refreshAllHtmlViews(): void {
    const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_HTML);
    for (const leaf of leaves) {
      if (leaf.view instanceof HtmlFileView) {
        leaf.view.applySandboxPolicyAndReload();
      }
    }
  }

  public ensureAllHtmlViewsHealthy(): void {
    const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_HTML);
    for (const leaf of leaves) {
      if (leaf.view instanceof HtmlFileView) {
        leaf.view.ensurePreviewHealthy();
      }
    }
  }

  private scheduleHtmlViewsHealthCheck(): void {
    if (this.layoutHealTimer !== null) {
      window.clearTimeout(this.layoutHealTimer);
    }
    this.layoutHealTimer = window.setTimeout(() => {
      this.layoutHealTimer = null;
      this.ensureAllHtmlViewsHealthy();
    }, LAYOUT_HEAL_DEBOUNCE_MS);
  }

  private notifyHtmlViewsOfModify(file: TFile): void {
    const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_HTML);
    for (const leaf of leaves) {
      if (leaf.view instanceof HtmlFileView && leaf.view.file?.path === file.path) {
        leaf.view.notifyExternalOrVaultModify();
      }
    }
  }

  private getActiveHtmlFile(): TFile | null {
    const htmlView = this.app.workspace.getActiveViewOfType(HtmlFileView);
    if (htmlView?.file) {
      return htmlView.file;
    }
    const active = this.app.workspace.getActiveFile();
    if (active && isHtmlPath(active.path)) {
      return active;
    }
    return null;
  }

  private ensureConfiguredOrNotify(): boolean {
    const strings = t();
    if (!this.settings.endpointUrl.trim()) {
      new Notice(strings.noticeEndpointRequired);
      return false;
    }
    if (!this.settings.apiToken.trim()) {
      new Notice(strings.noticeTokenRequired);
      return false;
    }
    return true;
  }

  public async copyToClipboard(text: string): Promise<void> {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    }
  }

  public openExternalUrl(url: string): void {
    if (typeof window !== "undefined" && typeof window.open === "function") {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  }

  public openInExternalEditor(file: TFile): void {
    if (!Platform.isDesktopApp) {
      return;
    }
    const desktopApp = this.app as unknown as {
      openWithDefaultApp?: (path: string) => void;
    };
    desktopApp.openWithDefaultApp?.(file.path);
  }
}

export default MoonXiHtmlSharePlugin;
