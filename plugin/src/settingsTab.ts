import { App, Notice, PluginSettingTab, Setting, TFile, setTooltip } from "obsidian";
import { t } from "./i18n";
import type { MoonXiHtmlSharePlugin } from "./main";
import { PickHtmlFileForShareModal, ShareManageModal } from "./shareModal";
import type { ShareManifestEntry } from "./types";

const COPY_FEEDBACK_MS = 2_000;

export class HtmlShareSettingTab extends PluginSettingTab {
  private readonly plugin: MoonXiHtmlSharePlugin;
  private filterQuery = "";
  private readonly copyTimers = new Set<number>();

  constructor(app: App, plugin: MoonXiHtmlSharePlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  public override getSettingDefinitions(): never[] {
    return [];
  }

  public override hide(): void {
    this.clearCopyTimers();
    super.hide();
  }

  private clearCopyTimers(): void {
    for (const id of this.copyTimers) {
      window.clearTimeout(id);
    }
    this.copyTimers.clear();
  }

  public override display(): void {
    this.clearCopyTimers();
    const { containerEl } = this;
    const strings = t();
    containerEl.empty();

    new Setting(containerEl)
      .setName(strings.settingEndpointName)
      .setDesc(strings.settingEndpointDesc)
      .addText((text) =>
        text
          .setPlaceholder("https://docs.example.com")
          .setValue(this.plugin.settings.endpointUrl)
          .onChange(async (value) => {
            this.plugin.settings.endpointUrl = value.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName(strings.settingTokenName)
      .setDesc(strings.settingTokenDesc)
      .addText((text) => {
        text
          .setPlaceholder(strings.settingTokenPlaceholder)
          .setValue(this.plugin.settings.apiToken)
          .onChange(async (value) => {
            this.plugin.settings.apiToken = value.trim();
            await this.plugin.saveSettings();
          });
        text.inputEl.type = "password";
      })
      .addButton((btn) =>
        btn.setButtonText(strings.settingTestBtn).onClick(async () => {
          btn.setDisabled(true);
          btn.setButtonText(strings.settingTestingBtn);
          const result = await this.plugin.provider.testConnection();
          btn.setDisabled(false);
          btn.setButtonText(strings.settingTestBtn);
          new Notice(result.message);
        }),
      );

    new Setting(containerEl)
      .setName(strings.settingAutoSyncName)
      .setDesc(strings.settingAutoSyncDesc)
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.autoSyncOnSave).onChange(async (value) => {
          this.plugin.settings.autoSyncOnSave = value;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName(strings.settingEmbedIdName)
      .setDesc(strings.settingEmbedIdDesc)
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.embedShareIdInHtml).onChange(async (value) => {
          this.plugin.settings.embedShareIdInHtml = value;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName(strings.settingSandboxName)
      .setDesc(strings.settingSandboxDesc)
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.strictSandbox).onChange(async (value) => {
          this.plugin.settings.strictSandbox = value;
          await this.plugin.saveSettings();
          this.plugin.refreshAllHtmlViews();
        }),
      );

    new Setting(containerEl)
      .setName(strings.settingSoundsName)
      .setDesc(strings.settingSoundsDesc)
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enableMicroSounds).onChange(async (value) => {
          this.plugin.settings.enableMicroSounds = value;
          await this.plugin.saveSettings();
          if (value) {
            this.plugin.sound.playToggle();
          }
        }),
      );

    const headingSetting = new Setting(containerEl)
      .setName(strings.settingSharedHeading)
      .setHeading();

    const searchWrap = containerEl.createDiv({ cls: "moonxi-shared-search-wrap" });
    const searchInput = searchWrap.createEl("input", {
      type: "search",
      value: this.filterQuery,
      placeholder: strings.settingSearchPlaceholder,
      cls: "moonxi-shared-search-input",
    });

    const listContainer = containerEl.createDiv({ cls: "moonxi-shared-list" });

    headingSetting.addButton((btn) =>
      btn.setButtonText(strings.settingReconcileBtn).onClick(async () => {
        btn.setDisabled(true);
        btn.setButtonText(strings.settingReconcilingBtn);
        try {
          const res = await this.plugin.reconcileRemoteShares();
          this.plugin.sound.playPublish();
          new Notice(strings.noticeReconciled(res.updatedAliases, res.prunedGhosts));
          this.renderSharedRows(listContainer, searchWrap);
        } catch (err) {
          new Notice(strings.noticeSyncFailed(err instanceof Error ? err.message : String(err)));
        } finally {
          btn.setDisabled(false);
          btn.setButtonText(strings.settingReconcileBtn);
        }
      }),
    );

    searchInput.addEventListener("input", () => {
      this.filterQuery = searchInput.value;
      this.renderSharedRows(listContainer, searchWrap);
    });

    this.renderSharedRows(listContainer, searchWrap);
  }

  private matchesFilter(entry: ShareManifestEntry, needle: string): boolean {
    if (!needle) {
      return true;
    }
    if (entry.path.toLowerCase().includes(needle)) {
      return true;
    }
    if (entry.title && entry.title.toLowerCase().includes(needle)) {
      return true;
    }
    if (entry.shareId.toLowerCase().includes(needle)) {
      return true;
    }
    if (entry.aliases?.some((a) => a.toLowerCase().includes(needle))) {
      return true;
    }
    return false;
  }

  private renderSharedRows(listContainer: HTMLElement, searchWrap: HTMLElement): void {
    this.clearCopyTimers();
    listContainer.empty();
    const strings = t();
    const allActive = this.plugin.manifestStore.listActive();
    searchWrap.toggle(allActive.length > 0);

    if (allActive.length === 0) {
      listContainer.createDiv({
        text: strings.settingEmptyShares,
        cls: "moonxi-shared-empty",
      });
      return;
    }

    const needle = this.filterQuery.trim().toLowerCase();
    const filtered = allActive.filter((entry) => this.matchesFilter(entry, needle));
    if (filtered.length === 0) {
      listContainer.createDiv({
        text: strings.settingNoFilterMatch,
        cls: "moonxi-shared-empty",
      });
      return;
    }

    for (const entry of filtered) {
      const row = listContainer.createDiv({ cls: "moonxi-shared-item" });
      const info = row.createDiv({ cls: "moonxi-shared-item-info" });

      const titleRow = info.createDiv({ cls: "moonxi-shared-item-title" });
      titleRow.createSpan({ text: entry.path });
      if (entry.missingLocally) {
        titleRow.createSpan({
          text: strings.badgeMissing,
          cls: "moonxi-share-badge is-pending",
        });
      }
      if (entry.hasPassword) {
        titleRow.createSpan({
          text: strings.badgePassword,
          cls: "moonxi-share-badge is-locked",
        });
      }
      if (!entry.missingLocally && entry.pendingSync) {
        titleRow.createSpan({
          text: strings.badgePending,
          cls: "moonxi-share-badge is-pending",
        });
      }

      const urlRow = info.createDiv({ cls: "moonxi-shared-item-url-row" });
      const publicUrl = this.plugin.provider.buildPublicUrl(entry.shareId);
      urlRow.createSpan({
        text: publicUrl,
        cls: "moonxi-shared-item-url",
      });

      if (entry.aliases && entry.aliases.length > 0) {
        for (const aliasId of entry.aliases) {
          const aliasUrl = this.plugin.provider.buildPublicUrl(aliasId);
          const tag = urlRow.createEl("button", {
            text: `↗ ${aliasId.length > 10 ? `${aliasId.slice(0, 6)}…` : aliasId}`,
            cls: "moonxi-alias-pill",
            attr: { type: "button" },
          });
          setTooltip(tag, aliasUrl);
          tag.addEventListener("click", () => {
            void (async () => {
              await this.plugin.copyToClipboard(aliasUrl);
              this.plugin.sound.playCopy();
              new Notice(strings.aliasCopiedNotice(aliasId));
            })();
          });
        }
      }

      const actions = row.createDiv({ cls: "moonxi-shared-item-actions" });

      const copyBtn = actions.createEl("button", {
        text: strings.copyLink,
        cls: "moonxi-copy-btn",
      });
      copyBtn.addEventListener("click", () => {
        void (async () => {
          await this.plugin.copyToClipboard(publicUrl);
          this.plugin.sound.playCopy();
          copyBtn.setText(strings.copiedCheck);
          copyBtn.addClass("is-copied");
          const timerId = window.setTimeout(() => {
            this.copyTimers.delete(timerId);
            if (copyBtn.isConnected) {
              copyBtn.setText(strings.copyLink);
              copyBtn.removeClass("is-copied");
            }
          }, COPY_FEEDBACK_MS);
          this.copyTimers.add(timerId);
        })();
      });

      const manageBtn = actions.createEl("button", { text: strings.btnManage });
      manageBtn.addEventListener("click", () => {
        const modal = new ShareManageModal(this.plugin, entry.shareId);
        const origOnClose = modal.onClose.bind(modal);
        modal.onClose = () => {
          origOnClose();
          this.renderSharedRows(listContainer, searchWrap);
        };
        modal.open();
      });

      if (entry.missingLocally) {
        const rebindBtn = actions.createEl("button", {
          text: strings.btnRebind,
          cls: "mod-cta",
        });
        rebindBtn.addEventListener("click", () => {
          new PickHtmlFileForShareModal(this.plugin, entry.shareId, () => {
            this.renderSharedRows(listContainer, searchWrap);
          }).open();
        });
      } else {
        const openDocBtn = actions.createEl("button", { text: strings.btnOpen });
        openDocBtn.addEventListener("click", () => {
          void (async () => {
            const abstract = this.app.vault.getAbstractFileByPath(entry.path);
            if (abstract instanceof TFile) {
              await this.app.workspace.getLeaf(false).openFile(abstract);
            } else {
              new Notice(strings.targetFileNotFound(entry.path));
            }
          })();
        });
      }

      const revokeBtn = actions.createEl("button", {
        text: strings.btnRevoke,
        cls: "mod-warning",
      });
      revokeBtn.addEventListener("click", () => {
        void (async () => {
          revokeBtn.disabled = true;
          try {
            await this.plugin.revokeShare(entry.shareId);
            this.plugin.sound.playRevoke();
            new Notice(strings.noticeRevoked);
            this.renderSharedRows(listContainer, searchWrap);
          } catch (err) {
            revokeBtn.disabled = false;
            new Notice(
              strings.noticeRevokeFailed(err instanceof Error ? err.message : String(err)),
            );
          }
        })();
      });
    }
  }
}
