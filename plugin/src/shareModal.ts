import { FuzzySuggestModal, Modal, Notice, TFile, setIcon, setTooltip } from "obsidian";
import {
  generateReadablePassphrase,
  isValidShareIdFormat,
  parseShareIdInput,
  posixBasename,
} from "./htmlHelpers";
import { formatRelativeSyncTime, t } from "./i18n";
import type { MoonXiHtmlSharePlugin } from "./main";
import { isHtmlPath } from "./manifestStore";

const COPY_BOUNCE_MS = 2_000;

export interface BindableShareCandidate {
  shareId: string;
  title: string;
  localPath?: string;
  missingLocally: boolean;
  remoteOnly: boolean;
  hasPassword: boolean;
  updatedAt: string;
  aliases: string[];
}

function formatCandidateLabel(item: BindableShareCandidate): string {
  const strings = t();
  const statusTag = item.missingLocally
    ? strings.tagMissing
    : item.remoteOnly
      ? strings.tagRemoteOnly
      : strings.tagBound;
  const labelTitle = item.title || item.localPath || item.shareId;
  const pathSuffix =
    item.localPath && item.localPath !== item.title ? ` (${item.localPath})` : "";
  return `${statusTag}${item.shareId} — ${labelTitle}${pathSuffix}`;
}

function formatEndpointPrefix(endpointUrl: string): string {
  const clean = endpointUrl.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  return `${clean || "docs.example.com"}/s/`;
}

function shortenAlias(aliasId: string): string {
  if (aliasId.length <= 10) {
    return aliasId;
  }
  return `${aliasId.slice(0, 6)}…`;
}

export class PickHtmlFileForShareModal extends FuzzySuggestModal<TFile> {
  private readonly plugin: MoonXiHtmlSharePlugin;
  private readonly targetShareId: string;
  private readonly onRebound?: () => void;

  constructor(
    plugin: MoonXiHtmlSharePlugin,
    targetShareId: string,
    onRebound?: () => void,
  ) {
    super(plugin.app);
    this.plugin = plugin;
    this.targetShareId = targetShareId;
    this.onRebound = onRebound;
    this.setPlaceholder(t().pickFilePlaceholder(targetShareId));
  }

  public override getItems(): TFile[] {
    return this.app.vault
      .getFiles()
      .filter((f) => isHtmlPath(f.path))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  public override getItemText(item: TFile): string {
    return item.path;
  }

  public override onChooseItem(item: TFile): void {
    void (async () => {
      const strings = t();
      try {
        await this.plugin.bindFileToExistingShare(item, this.targetShareId);
        this.plugin.sound.playPublish();
        new Notice(strings.noticeReboundSuccess(item.path, this.targetShareId));
        this.onRebound?.();
      } catch (err) {
        new Notice(strings.noticeBindFailed(err instanceof Error ? err.message : String(err)));
      }
    })();
  }
}

export class BindExistingShareModal extends Modal {
  private readonly plugin: MoonXiHtmlSharePlugin;
  private readonly file: TFile;
  private candidates: BindableShareCandidate[] = [];

  constructor(plugin: MoonXiHtmlSharePlugin, file: TFile) {
    super(plugin.app);
    this.plugin = plugin;
    this.file = file;
  }

  public override onOpen(): void {
    this.modalEl.addClass("moonxi-modal-shell");
    this.titleEl.setText(t().bindModalTitle);
    this.renderForm(true);
    void this.loadCandidates();
  }

  public override onClose(): void {
    this.contentEl.empty();
  }

  private async loadCandidates(): Promise<void> {
    const current = this.plugin.manifestStore.findByPath(this.file.path);
    this.candidates = await this.plugin.listBindableShares(current?.shareId);
    this.renderForm(false);
  }

  private renderForm(loading: boolean): void {
    const { contentEl } = this;
    const strings = t();
    contentEl.empty();

    const wrapper = contentEl.createDiv({ cls: "moonxi-share-modal" });
    wrapper.createDiv({
      text: this.file.path,
      cls: "moonxi-share-doc-path",
    });

    const selectEl = wrapper.createEl("select", {
      cls: "moonxi-share-select",
    });

    if (loading) {
      selectEl.createEl("option", { value: "", text: strings.takeoverLoading });
    } else if (this.candidates.length === 0) {
      selectEl.createEl("option", { value: "", text: strings.takeoverEmpty });
    } else {
      selectEl.createEl("option", { value: "", text: strings.takeoverSelectPlaceholder });
      for (const item of this.candidates) {
        selectEl.createEl("option", {
          value: item.shareId,
          text: formatCandidateLabel(item),
        });
      }
    }

    const inputRow = wrapper.createDiv({ cls: "moonxi-share-row" });
    const idInput = inputRow.createEl("input", {
      type: "text",
      placeholder: strings.takeoverInputPlaceholder,
      cls: "moonxi-share-url-input",
    });

    if (!loading && this.candidates.length > 0) {
      const firstOrphan = this.candidates.find((c) => c.missingLocally || c.remoteOnly);
      if (firstOrphan) {
        selectEl.value = firstOrphan.shareId;
        idInput.value = firstOrphan.shareId;
      }
    }

    selectEl.addEventListener("change", () => {
      if (selectEl.value) {
        idInput.value = selectEl.value;
      }
    });

    const bindBtn = inputRow.createEl("button", {
      text: strings.bindAction,
      cls: "mod-cta",
    });

    bindBtn.addEventListener("click", () => {
      void (async () => {
        const parsedId = parseShareIdInput(idInput.value);
        if (!isValidShareIdFormat(parsedId)) {
          new Notice(strings.noticeInvalidSlug);
          idInput.focus();
          return;
        }
        bindBtn.disabled = true;
        bindBtn.setText(strings.binding);
        try {
          const matched = this.candidates.find((c) => c.shareId === parsedId);
          await this.plugin.bindFileToExistingShare(this.file, parsedId, matched);
          this.plugin.sound.playPublish();
          new Notice(strings.noticeBoundSuccess(parsedId));
          this.close();
        } catch (err) {
          bindBtn.disabled = false;
          bindBtn.setText(strings.bindAction);
          new Notice(strings.noticeBindFailed(err instanceof Error ? err.message : String(err)));
        }
      })();
    });
  }
}

export class ShareManageModal extends Modal {
  private readonly plugin: MoonXiHtmlSharePlugin;
  private shareId: string;
  private unsubscribeSync: (() => void) | null = null;
  private copyResetTimer: number | null = null;
  private isCopiedActive = false;
  private confirmRevokeArmed = false;
  private passwordModeSelected: boolean | null = null;
  private passwordVisible = false;
  private draftPassphrase = "";
  private keepOldRedirect = true;
  private takeoverExpanded = false;
  private candidates: BindableShareCandidate[] = [];
  private candidatesLoadedForId: string | null = null;

  constructor(plugin: MoonXiHtmlSharePlugin, shareId: string) {
    super(plugin.app);
    this.plugin = plugin;
    this.shareId = shareId;
  }

  public override onOpen(): void {
    this.modalEl.addClass("moonxi-modal-shell");
    this.titleEl.setText(t().modalShareTitle);
    this.renderContent();
    void this.refreshBindableCandidates();
    this.unsubscribeSync = this.plugin.syncQueue.onStateChange((changedId) => {
      if (changedId === this.shareId) {
        this.renderContent();
      }
    });
  }

  public override onClose(): void {
    if (this.unsubscribeSync) {
      this.unsubscribeSync();
      this.unsubscribeSync = null;
    }
    if (this.copyResetTimer !== null) {
      window.clearTimeout(this.copyResetTimer);
      this.copyResetTimer = null;
    }
    this.isCopiedActive = false;
    this.confirmRevokeArmed = false;
    this.draftPassphrase = "";
    this.contentEl.empty();
  }

  private async refreshBindableCandidates(): Promise<void> {
    const targetId = this.shareId;
    const list = await this.plugin.listBindableShares(targetId);
    if (this.shareId === targetId) {
      this.candidates = list;
      this.candidatesLoadedForId = targetId;
      if (this.takeoverExpanded) {
        this.renderContent();
      }
    }
  }

  private renderContent(): void {
    const { contentEl } = this;
    const strings = t();
    contentEl.empty();

    const entry = this.plugin.manifestStore.findByShareId(this.shareId);
    if (!entry || !entry.active) {
      contentEl.createEl("p", {
        text: strings.notSharedYet,
        cls: "moonxi-share-meta-hint",
      });
      return;
    }

    if (this.passwordModeSelected === null) {
      this.passwordModeSelected = entry.hasPassword;
    }

    const wrapper = contentEl.createDiv({ cls: "moonxi-share-modal" });
    const publicUrl = this.plugin.provider.buildPublicUrl(entry.shareId);
    const isSyncing = this.plugin.syncQueue.isSyncing(entry.shareId);

    // 1. Top Header Row: Filename + Status Dot Pill (click to trigger manual sync)
    const topBar = wrapper.createDiv({ cls: "moonxi-share-topbar" });
    const fileLabel = topBar.createSpan({
      text: posixBasename(entry.path) || entry.path,
      cls: "moonxi-share-filename",
    });
    setTooltip(fileLabel, entry.path);

    let statusCls = "moonxi-status-pill is-synced";
    let statusLabel = formatRelativeSyncTime(entry.updatedAt);
    if (entry.missingLocally) {
      statusCls = "moonxi-status-pill is-missing";
      statusLabel = strings.statusMissing;
    } else if (isSyncing) {
      statusCls = "moonxi-status-pill is-syncing";
      statusLabel = strings.statusSyncing;
    } else if (entry.pendingSync) {
      statusCls = "moonxi-status-pill is-pending";
      statusLabel = strings.statusPending;
    }

    const statusBtn = topBar.createEl("button", {
      cls: statusCls,
      attr: { type: "button" },
    });
    statusBtn.createSpan({ cls: "moonxi-status-dot" });
    statusBtn.createSpan({ text: statusLabel });
    statusBtn.disabled = isSyncing || Boolean(entry.missingLocally);
    if (!statusBtn.disabled) {
      setTooltip(statusBtn, strings.syncNowTooltip);
    }
    statusBtn.addEventListener("click", () => {
      void (async () => {
        this.plugin.sound.playToggle();
        try {
          const res = await this.plugin.syncQueue.scheduleSync(entry.shareId, true);
          if (res?.skipped) {
            new Notice(strings.noticeSyncSkipped);
          } else {
            this.plugin.sound.playPublish();
            new Notice(strings.noticeSyncedLatest);
          }
        } catch (err) {
          new Notice(strings.noticeSyncFailed(err instanceof Error ? err.message : String(err)));
        } finally {
          this.renderContent();
        }
      })();
    });

    // Primary Fixed URL Row: Read-only URL + In-place Copy CTA + Open Icon Button
    const primaryRow = wrapper.createDiv({ cls: "moonxi-share-row" });
    const urlInput = primaryRow.createEl("input", {
      type: "text",
      value: publicUrl,
      cls: "moonxi-share-url-input",
    });
    urlInput.readOnly = true;
    urlInput.addEventListener("click", () => urlInput.select());
    urlInput.addEventListener("focus", () => urlInput.select());

    const copyBtn = primaryRow.createEl("button", {
      text: this.isCopiedActive ? strings.copiedCheck : strings.copyLink,
      cls: this.isCopiedActive ? "mod-cta moonxi-copy-btn is-copied" : "mod-cta moonxi-copy-btn",
      attr: { type: "button" },
    });
    copyBtn.addEventListener("click", () => {
      void (async () => {
        await this.plugin.copyToClipboard(publicUrl);
        this.plugin.sound.playCopy();
        this.isCopiedActive = true;
        copyBtn.setText(strings.copiedCheck);
        copyBtn.addClass("is-copied");
        if (this.copyResetTimer !== null) {
          window.clearTimeout(this.copyResetTimer);
        }
        this.copyResetTimer = window.setTimeout(() => {
          this.copyResetTimer = null;
          this.isCopiedActive = false;
          if (copyBtn.isConnected) {
            copyBtn.setText(strings.copyLink);
            copyBtn.removeClass("is-copied");
          }
        }, COPY_BOUNCE_MS);
      })();
    });

    const openBtn = primaryRow.createEl("button", {
      cls: "moonxi-icon-btn",
      attr: {
        type: "button",
        "aria-label": strings.openInBrowser,
      },
    });
    setIcon(openBtn, "external-link");
    setTooltip(openBtn, strings.openInBrowser);
    openBtn.addEventListener("click", () => {
      this.plugin.openExternalUrl(publicUrl);
    });

    // 2. Access Control Segmented Switch (Progressive Disclosure)
    const accessBlock = wrapper.createDiv({ cls: "moonxi-share-block" });
    const segmentBar = accessBlock.createDiv({ cls: "moonxi-segmented" });

    const publicSegBtn = segmentBar.createEl("button", {
      text: strings.accessPublic,
      cls: !this.passwordModeSelected ? "moonxi-segment-btn is-active" : "moonxi-segment-btn",
      attr: { type: "button" },
    });

    const pwSegBtn = segmentBar.createEl("button", {
      text: strings.accessPassword,
      cls: this.passwordModeSelected ? "moonxi-segment-btn is-active" : "moonxi-segment-btn",
      attr: { type: "button" },
    });

    publicSegBtn.addEventListener("click", () => {
      if (!this.passwordModeSelected && !entry.hasPassword) {
        return;
      }
      this.plugin.sound.playToggle();
      this.passwordModeSelected = false;
      this.draftPassphrase = "";
      if (entry.hasPassword) {
        void (async () => {
          publicSegBtn.disabled = true;
          try {
            await this.plugin.updateSharePassword(entry.shareId, null);
            new Notice(strings.noticePasswordCleared);
          } catch (err) {
            this.passwordModeSelected = true;
            new Notice(
              strings.noticePasswordFailed(err instanceof Error ? err.message : String(err)),
            );
          } finally {
            this.renderContent();
          }
        })();
      } else {
        this.renderContent();
      }
    });

    pwSegBtn.addEventListener("click", () => {
      if (this.passwordModeSelected) {
        return;
      }
      this.plugin.sound.playToggle();
      this.passwordModeSelected = true;
      this.renderContent();
    });

    if (this.passwordModeSelected) {
      const pwRow = accessBlock.createDiv({ cls: "moonxi-share-row moonxi-disclosure-panel" });
      const pwInput = pwRow.createEl("input", {
        type: this.passwordVisible ? "text" : "password",
        value: this.draftPassphrase,
        placeholder: entry.hasPassword
          ? strings.passwordPlaceholderChange
          : strings.passwordPlaceholderSet,
        cls: "moonxi-share-pw-input",
      });
      pwInput.addEventListener("input", () => {
        this.draftPassphrase = pwInput.value;
      });

      const eyeBtn = pwRow.createEl("button", {
        cls: "moonxi-icon-btn",
        attr: {
          type: "button",
          "aria-label": strings.togglePasswordVisibility,
        },
      });
      setIcon(eyeBtn, this.passwordVisible ? "eye-off" : "eye");
      setTooltip(eyeBtn, strings.togglePasswordVisibility);
      eyeBtn.addEventListener("click", () => {
        this.passwordVisible = !this.passwordVisible;
        pwInput.type = this.passwordVisible ? "text" : "password";
        setIcon(eyeBtn, this.passwordVisible ? "eye-off" : "eye");
      });

      const diceBtn = pwRow.createEl("button", {
        cls: "moonxi-icon-btn",
        attr: {
          type: "button",
          "aria-label": strings.generatePassphrase,
        },
      });
      setIcon(diceBtn, "dice");
      setTooltip(diceBtn, strings.generatePassphrase);
      diceBtn.addEventListener("click", () => {
        void (async () => {
          const generated = generateReadablePassphrase();
          this.draftPassphrase = generated;
          this.passwordVisible = true;
          pwInput.type = "text";
          pwInput.value = generated;
          setIcon(eyeBtn, "eye-off");
          await this.plugin.copyToClipboard(generated);
          this.plugin.sound.playCopy();
          new Notice(strings.passphraseCopiedNotice);
        })();
      });

      const applyPwBtn = pwRow.createEl("button", {
        text: strings.apply,
        attr: { type: "button" },
      });
      applyPwBtn.addEventListener("click", () => {
        void (async () => {
          const nextPw = pwInput.value.trim();
          if (!nextPw) {
            new Notice(strings.noticePasswordEmpty);
            pwInput.focus();
            return;
          }
          applyPwBtn.disabled = true;
          applyPwBtn.setText(strings.applying);
          try {
            await this.plugin.updateSharePassword(entry.shareId, nextPw);
            this.draftPassphrase = "";
            this.passwordModeSelected = true;
            this.plugin.sound.playPublish();
            new Notice(strings.noticePasswordUpdated);
            this.renderContent();
          } catch (err) {
            applyPwBtn.disabled = false;
            applyPwBtn.setText(strings.apply);
            new Notice(
              strings.noticePasswordFailed(err instanceof Error ? err.message : String(err)),
            );
          }
        })();
      });
    }

    // 3. Inline Custom Short Slug Editor
    const slugBlock = wrapper.createDiv({ cls: "moonxi-share-block" });
    const slugRow = slugBlock.createDiv({ cls: "moonxi-share-row" });

    const slugComposite = slugRow.createDiv({ cls: "moonxi-slug-composite" });
    slugComposite.createSpan({
      text: formatEndpointPrefix(this.plugin.settings.endpointUrl),
      cls: "moonxi-slug-prefix",
    });
    const slugInput = slugComposite.createEl("input", {
      type: "text",
      value: entry.shareId,
      placeholder: strings.customSlugPlaceholder,
      cls: "moonxi-slug-input",
    });

    const applySlugBtn = slugRow.createEl("button", {
      text: strings.apply,
      attr: { type: "button" },
    });

    const keepAliasRow = slugBlock.createEl("label", {
      cls: "moonxi-share-checkbox-row",
    });
    const keepAliasCheckbox = keepAliasRow.createEl("input", {
      type: "checkbox",
    });
    keepAliasCheckbox.checked = this.keepOldRedirect;
    keepAliasCheckbox.addEventListener("change", () => {
      this.keepOldRedirect = keepAliasCheckbox.checked;
    });
    keepAliasRow.createSpan({ text: strings.keepOldRedirect });

    applySlugBtn.addEventListener("click", () => {
      void (async () => {
        const nextId = parseShareIdInput(slugInput.value);
        if (!isValidShareIdFormat(nextId)) {
          new Notice(strings.noticeInvalidSlug);
          slugInput.focus();
          return;
        }
        if (nextId === entry.shareId) {
          new Notice(strings.noticeSlugUnchanged);
          return;
        }
        applySlugBtn.disabled = true;
        applySlugBtn.setText(strings.applying);
        try {
          await this.plugin.renameShareSlug(entry.shareId, nextId, this.keepOldRedirect);
          this.shareId = nextId;
          this.plugin.sound.playPublish();
          new Notice(strings.noticeSlugUpdated(nextId));
          this.renderContent();
          void this.refreshBindableCandidates();
        } catch (err) {
          applySlugBtn.disabled = false;
          applySlugBtn.setText(strings.apply);
          new Notice(strings.noticeSlugFailed(err instanceof Error ? err.message : String(err)));
        }
      })();
    });

    // 4. Collapsible "Take over existing link" (or direct Rebind if local file is missing)
    if (entry.missingLocally) {
      const rebindRow = wrapper.createDiv({ cls: "moonxi-share-row" });
      const pickFileBtn = rebindRow.createEl("button", {
        text: strings.rebindLocalFile,
        cls: "mod-cta",
        attr: { type: "button" },
      });
      pickFileBtn.addEventListener("click", () => {
        new PickHtmlFileForShareModal(this.plugin, entry.shareId, () => {
          this.renderContent();
        }).open();
      });
    } else {
      const foldSection = wrapper.createDiv({
        cls: this.takeoverExpanded ? "moonxi-fold is-expanded" : "moonxi-fold",
      });
      const foldHeader = foldSection.createEl("button", {
        cls: "moonxi-fold-trigger",
        attr: {
          type: "button",
          "aria-expanded": this.takeoverExpanded ? "true" : "false",
        },
      });
      const chevronSpan = foldHeader.createSpan({ cls: "moonxi-fold-chevron" });
      setIcon(chevronSpan, "chevron-right");
      foldHeader.createSpan({ text: strings.takeoverFoldTitle });

      foldHeader.addEventListener("click", () => {
        this.takeoverExpanded = !this.takeoverExpanded;
        this.plugin.sound.playToggle();
        this.renderContent();
      });

      if (this.takeoverExpanded) {
        const foldBody = foldSection.createDiv({
          cls: "moonxi-fold-body moonxi-disclosure-panel",
        });

        const candidateSelect = foldBody.createEl("select", {
          cls: "moonxi-share-select",
        });
        if (this.candidatesLoadedForId !== entry.shareId) {
          candidateSelect.createEl("option", { value: "", text: strings.takeoverLoading });
        } else if (this.candidates.length === 0) {
          candidateSelect.createEl("option", { value: "", text: strings.takeoverEmpty });
        } else {
          candidateSelect.createEl("option", {
            value: "",
            text: strings.takeoverSelectPlaceholder,
          });
          for (const item of this.candidates) {
            candidateSelect.createEl("option", {
              value: item.shareId,
              text: formatCandidateLabel(item),
            });
          }
        }

        const bindRow = foldBody.createDiv({ cls: "moonxi-share-row" });
        const targetIdInput = bindRow.createEl("input", {
          type: "text",
          placeholder: strings.takeoverInputPlaceholder,
          cls: "moonxi-share-url-input",
        });

        candidateSelect.addEventListener("change", () => {
          if (candidateSelect.value) {
            targetIdInput.value = candidateSelect.value;
          }
        });

        const bindBtn = bindRow.createEl("button", {
          text: strings.takeoverAction,
          attr: { type: "button" },
        });
        bindBtn.addEventListener("click", () => {
          void (async () => {
            const targetId = parseShareIdInput(targetIdInput.value);
            if (!isValidShareIdFormat(targetId)) {
              new Notice(strings.noticeInvalidSlug);
              targetIdInput.focus();
              return;
            }
            if (targetId === entry.shareId) {
              new Notice(strings.noticeSlugUnchanged);
              return;
            }
            bindBtn.disabled = true;
            bindBtn.setText(strings.takingOver);
            try {
              const matched = this.candidates.find((c) => c.shareId === targetId);
              await this.plugin.bindFileToExistingShare(entry.path, targetId, matched);
              this.shareId = targetId;
              this.takeoverExpanded = false;
              this.plugin.sound.playPublish();
              new Notice(strings.noticeBoundSuccess(targetId));
              this.renderContent();
              void this.refreshBindableCandidates();
            } catch (err) {
              bindBtn.disabled = false;
              bindBtn.setText(strings.takeoverAction);
              new Notice(
                strings.noticeBindFailed(err instanceof Error ? err.message : String(err)),
              );
            }
          })();
        });
      }
    }

    // 5. Bottom Footer: Redirect Alias Pills on Left + Compact Two-Step Revoke on Right
    const footer = wrapper.createDiv({ cls: "moonxi-share-footer" });
    const aliasesWrap = footer.createDiv({ cls: "moonxi-alias-pills" });

    if (entry.aliases && entry.aliases.length > 0) {
      for (const aliasId of entry.aliases) {
        const aliasUrl = this.plugin.provider.buildPublicUrl(aliasId);
        const pill = aliasesWrap.createEl("button", {
          text: `↗ ${shortenAlias(aliasId)}`,
          cls: "moonxi-alias-pill",
          attr: { type: "button" },
        });
        setTooltip(pill, aliasUrl);
        pill.addEventListener("click", () => {
          void (async () => {
            await this.plugin.copyToClipboard(aliasUrl);
            this.plugin.sound.playCopy();
            new Notice(strings.aliasCopiedNotice(aliasId));
          })();
        });
      }
    }

    const revokeBtn = footer.createEl("button", {
      text: this.confirmRevokeArmed ? strings.confirmRevoke : strings.revokeShare,
      cls: "mod-warning moonxi-revoke-btn",
      attr: { type: "button" },
    });
    revokeBtn.addEventListener("click", () => {
      void (async () => {
        if (!this.confirmRevokeArmed) {
          this.confirmRevokeArmed = true;
          this.plugin.sound.playToggle();
          revokeBtn.setText(strings.confirmRevoke);
          return;
        }
        revokeBtn.disabled = true;
        try {
          await this.plugin.revokeShare(entry.shareId);
          this.plugin.sound.playRevoke();
          new Notice(strings.noticeRevoked);
          this.close();
        } catch (err) {
          revokeBtn.disabled = false;
          this.confirmRevokeArmed = false;
          revokeBtn.setText(strings.revokeShare);
          new Notice(strings.noticeRevokeFailed(err instanceof Error ? err.message : String(err)));
        }
      })();
    });
  }
}
