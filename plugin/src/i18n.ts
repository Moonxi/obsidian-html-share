export type UiLocale = "zh" | "en";

export interface I18nStrings {
  // View actions & modes
  switchToSource: string;
  switchToPreview: string;
  findInPage: string;
  printOrPdf: string;
  reloadPreview: string;
  openExternalApp: string;
  shareOneClick: string;
  manageShare: string;
  manageShareProtected: string;

  // View states & notices
  previewLoadFailed: string;
  readHtmlFailed: (detail: string) => string;
  retryPreview: string;
  viewSource: string;
  sourceSaved: string;
  strictSandboxFindHint: string;
  strictSandboxPrintHint: string;
  sourceModePrintHint: string;
  targetFileNotFound: (targetPath: string) => string;

  // Find bar
  findPlaceholder: string;
  findPrev: string;
  findNext: string;
  findClose: string;

  // Commands (strict sentence case, no plugin prefix, no word 'command')
  cmdShareOrCopy: string;
  cmdManageShare: string;
  cmdBindExisting: string;
  cmdToggleMode: string;
  cmdFindInHtml: string;
  cmdZoomInHtml: string;
  cmdZoomOutHtml: string;
  cmdResetZoomHtml: string;
  cmdPrintHtml: string;
  cmdReloadHtml: string;
  cmdOpenExternal: string;
  cmdSyncAll: string;

  // File context menu & pane menu
  menuShareAndCopy: string;
  menuBindExisting: string;
  menuCopyLink: string;
  menuManageShare: string;
  menuSyncNow: string;
  menuBindOther: string;
  menuRevokeShare: string;
  menuOpenExternal: string;
  menuReloadPage: string;
  menuZoomIn: string;
  menuZoomOut: string;
  menuResetZoom: string;

  // Share notifications
  noticeEndpointRequired: string;
  noticeTokenRequired: string;
  noticeCopiedOptimistic: string;
  noticeCopiedLink: string;
  noticeSyncSkipped: string;
  noticeSyncedLatest: string;
  noticeSyncQueuedOffline: (detail: string) => string;
  noticeSyncFailed: (detail: string) => string;
  noticeNoActiveShares: string;
  noticeSyncingAll: (count: number) => string;
  noticeSyncedAll: (count: number) => string;
  noticeSyncedPartial: (ok: number, failed: number) => string;
  noticeInvalidSlug: string;
  noticeSlugUnchanged: string;
  noticeSlugTaken: (slug: string, ownerPath: string) => string;
  noticeSlugUpdated: (slug: string) => string;
  noticeSlugFailed: (detail: string) => string;
  noticeBoundSuccess: (slug: string) => string;
  noticeReboundSuccess: (filePath: string, slug: string) => string;
  noticeBindFailed: (detail: string) => string;
  noticePasswordEmpty: string;
  noticePasswordUpdated: string;
  noticePasswordCleared: string;
  noticePasswordFailed: (detail: string) => string;
  noticeRevoked: string;
  noticeRevokeFailed: (detail: string) => string;
  noticeReconciled: (aliases: number, ghosts: number) => string;

  // ShareManageModal
  modalShareTitle: string;
  notSharedYet: string;
  statusSyncedJustNow: string;
  statusSyncedAt: (timeLabel: string) => string;
  statusSyncing: string;
  statusPending: string;
  statusMissing: string;
  syncNowTooltip: string;
  copyLink: string;
  copiedCheck: string;
  openInBrowser: string;
  accessPublic: string;
  accessPassword: string;
  passwordPlaceholderSet: string;
  passwordPlaceholderChange: string;
  generatePassphrase: string;
  togglePasswordVisibility: string;
  passphraseCopiedNotice: string;
  apply: string;
  applying: string;
  customSlugPlaceholder: string;
  keepOldRedirect: string;
  takeoverFoldTitle: string;
  takeoverLoading: string;
  takeoverEmpty: string;
  takeoverSelectPlaceholder: string;
  takeoverInputPlaceholder: string;
  takeoverAction: string;
  takingOver: string;
  rebindLocalFile: string;
  aliasCopiedNotice: (aliasId: string) => string;
  revokeShare: string;
  confirmRevoke: string;

  // BindExistingShareModal & PickHtmlFileForShareModal
  bindModalTitle: string;
  bindAction: string;
  binding: string;
  pickFilePlaceholder: (shareId: string) => string;
  tagMissing: string;
  tagRemoteOnly: string;
  tagBound: string;

  // Settings Tab
  settingEndpointName: string;
  settingEndpointDesc: string;
  settingTokenName: string;
  settingTokenDesc: string;
  settingTokenPlaceholder: string;
  settingTestBtn: string;
  settingTestingBtn: string;
  settingAutoSyncName: string;
  settingAutoSyncDesc: string;
  settingEmbedIdName: string;
  settingEmbedIdDesc: string;
  settingSandboxName: string;
  settingSandboxDesc: string;
  settingSoundsName: string;
  settingSoundsDesc: string;
  settingSharedHeading: string;
  settingReconcileBtn: string;
  settingReconcilingBtn: string;
  settingSearchPlaceholder: string;
  settingEmptyShares: string;
  settingNoFilterMatch: string;
  badgeMissing: string;
  badgePassword: string;
  badgePending: string;
  btnManage: string;
  btnOpen: string;
  btnRebind: string;
  btnRevoke: string;

  // Provider HTTP & connection diagnostics
  providerEndpointMissing: string;
  providerTokenMissing: string;
  providerUploadAssetFailed: (relPath: string) => string;
  providerSyncHtmlFailed: string;
  providerDeleteAssetFailed: (relPath: string) => string;
  providerChunkInitFailed: string;
  providerChunkUploadFailed: (index: number) => string;
  providerChunkCommitFailed: string;
  providerUpdatePasswordFailed: string;
  providerRenameSlugFailed: string;
  providerUpsertAliasFailed: string;
  providerDeleteAliasFailed: string;
  providerListSharesFailed: string;
  providerUnpublishFailed: string;
  providerGetStatusFailed: string;
  providerHealthFailed: (status: number) => string;
  providerAuthUnauthorized: string;
  providerAuthProbeFailed: (status: number) => string;
  providerConnectionOk: string;
  providerNetworkFailed: string;
}

const ZH_STRINGS: I18nStrings = {
  switchToSource: "切换源码编辑",
  switchToPreview: "切换网页预览",
  findInPage: "页内查找",
  printOrPdf: "打印或导出 PDF",
  reloadPreview: "刷新预览",
  openExternalApp: "默认应用打开",
  shareOneClick: "一键分享并复制链接",
  manageShare: "管理分享",
  manageShareProtected: "管理分享（已设口令）",

  previewLoadFailed: "HTML 预览加载失败",
  readHtmlFailed: (detail) => `读取 HTML 失败：${detail}`,
  retryPreview: "重试预览",
  viewSource: "切换源码",
  sourceSaved: "已保存 HTML 源码",
  strictSandboxFindHint: "严格沙箱下仅支持源码查找",
  strictSandboxPrintHint: "请关闭严格沙箱后再打印",
  sourceModePrintHint: "请切回预览模式后再打印",
  targetFileNotFound: (targetPath) => `未找到文件：${targetPath}`,

  findPlaceholder: "查找内容…",
  findPrev: "上一个",
  findNext: "下一个",
  findClose: "关闭",

  cmdShareOrCopy: "分享当前 HTML 或复制链接",
  cmdManageShare: "管理当前 HTML 分享",
  cmdBindExisting: "绑定当前 HTML 到已有链接",
  cmdToggleMode: "切换 HTML 预览与源码",
  cmdFindInHtml: "在当前 HTML 中查找",
  cmdZoomInHtml: "放大 HTML 预览",
  cmdZoomOutHtml: "缩小 HTML 预览",
  cmdResetZoomHtml: "重置 HTML 预览缩放",
  cmdPrintHtml: "打印或导出当前 HTML 为 PDF",
  cmdReloadHtml: "重新加载当前 HTML 预览",
  cmdOpenExternal: "在默认应用中打开当前 HTML",
  cmdSyncAll: "同步全部已分享 HTML",

  menuShareAndCopy: "分享 HTML 并复制链接",
  menuBindExisting: "绑定到已有链接…",
  menuCopyLink: "复制分享链接",
  menuManageShare: "管理 HTML 分享…",
  menuSyncNow: "立即同步至云端",
  menuBindOther: "接管其他已有链接…",
  menuRevokeShare: "撤销 HTML 分享",
  menuOpenExternal: "在默认应用中打开",
  menuReloadPage: "重新加载页面",
  menuZoomIn: "放大",
  menuZoomOut: "缩小",
  menuResetZoom: "重置缩放",

  noticeEndpointRequired: "请先在设置中填写分享服务地址",
  noticeTokenRequired: "请先在设置中填写 API 密钥",
  noticeCopiedOptimistic: "已复制链接，后台同步中…",
  noticeCopiedLink: "已复制分享链接",
  noticeSyncSkipped: "内容无变化",
  noticeSyncedLatest: "已同步至云端",
  noticeSyncQueuedOffline: (detail) => `已复制链接（离线待补推：${detail}）`,
  noticeSyncFailed: (detail) => `同步失败：${detail}`,
  noticeNoActiveShares: "暂无已分享的本地 HTML 文档",
  noticeSyncingAll: (count) => `正在同步 ${count} 篇文档…`,
  noticeSyncedAll: (count) => `${count} 篇文档已全部同步`,
  noticeSyncedPartial: (ok, failed) => `同步完成：${ok} 成功，${failed} 待重试`,
  noticeInvalidSlug: "短链需为 3–64 位字母、数字、下划线或连字符",
  noticeSlugUnchanged: "短链未变更",
  noticeSlugTaken: (slug, ownerPath) => `短链 ${slug} 已被 ${ownerPath} 占用`,
  noticeSlugUpdated: (slug) => `已切换短链为 ${slug} 并复制`,
  noticeSlugFailed: (detail) => `更换短链失败：${detail}`,
  noticeBoundSuccess: (slug) => `已绑定链接 ${slug} 并复制`,
  noticeReboundSuccess: (filePath, slug) => `已将 ${filePath} 绑定至 ${slug}`,
  noticeBindFailed: (detail) => `绑定失败：${detail}`,
  noticePasswordEmpty: "请输入访问口令",
  noticePasswordUpdated: "访问口令已更新",
  noticePasswordCleared: "已切换为公开链接",
  noticePasswordFailed: (detail) => `口令更新失败：${detail}`,
  noticeRevoked: "已撤销分享",
  noticeRevokeFailed: (detail) => `撤销失败：${detail}`,
  noticeReconciled: (aliases, ghosts) => `云端对账完成（更新别名 ${aliases}，清理旧项 ${ghosts}）`,

  modalShareTitle: "分享设置",
  notSharedYet: "当前文档尚未分享。",
  statusSyncedJustNow: "已同步 · 刚刚",
  statusSyncedAt: (timeLabel) => `已同步 · ${timeLabel}`,
  statusSyncing: "同步中",
  statusPending: "待补推",
  statusMissing: "本地暂缺",
  syncNowTooltip: "点击立即同步",
  copyLink: "复制链接",
  copiedCheck: "已复制 ✓",
  openInBrowser: "浏览器打开",
  accessPublic: "公开链接",
  accessPassword: "口令保护",
  passwordPlaceholderSet: "输入访问口令…",
  passwordPlaceholderChange: "输入新口令…",
  generatePassphrase: "随机生成强口令",
  togglePasswordVisibility: "显示或隐藏口令",
  passphraseCopiedNotice: "已生成强口令并复制",
  apply: "应用",
  applying: "应用中…",
  customSlugPlaceholder: "自定义短链",
  keepOldRedirect: "保留旧链跳转",
  takeoverFoldTitle: "接管已有链接",
  takeoverLoading: "正在加载已有链接…",
  takeoverEmpty: "暂无其他已有链接",
  takeoverSelectPlaceholder: "选择已有或失联链接…",
  takeoverInputPlaceholder: "输入短链 ID 或粘贴链接…",
  takeoverAction: "接管并同步",
  takingOver: "接管中…",
  rebindLocalFile: "重新绑定本地 HTML 文件…",
  aliasCopiedNotice: (aliasId) => `已复制旧链接 ${aliasId}`,
  revokeShare: "撤销分享",
  confirmRevoke: "确认撤销",

  bindModalTitle: "绑定已有链接",
  bindAction: "绑定并同步",
  binding: "绑定中…",
  pickFilePlaceholder: (shareId) => `选择绑定至 ${shareId} 的 HTML 文件…`,
  tagMissing: "[缺失] ",
  tagRemoteOnly: "[仅云端] ",
  tagBound: "[已绑定] ",

  settingEndpointName: "分享服务地址",
  settingEndpointDesc: "Cloudflare 分享网关地址",
  settingTokenName: "API 密钥",
  settingTokenDesc: "云端同步鉴权密钥",
  settingTokenPlaceholder: "输入密钥",
  settingTestBtn: "测试连接",
  settingTestingBtn: "检测中…",
  settingAutoSyncName: "保存时自动同步",
  settingAutoSyncDesc: "保存已分享 HTML 后自动防抖同步",
  settingEmbedIdName: "内嵌固定链接标识",
  settingEmbedIdDesc: "在 HTML 头部写入标识防外部改名丢链",
  settingSandboxName: "严格沙箱模式",
  settingSandboxDesc: "禁用本地预览 iframe 脚本执行",
  settingSoundsName: "交互微拟音",
  settingSoundsDesc: "操作时播放轻量合成音效",
  settingSharedHeading: "已分享文档",
  settingReconcileBtn: "对账云端",
  settingReconcilingBtn: "对账中…",
  settingSearchPlaceholder: "搜索路径、标题、ID 或别名…",
  settingEmptyShares: "暂无已分享的 HTML 文档。",
  settingNoFilterMatch: "未找到匹配的已分享文档。",
  badgeMissing: "本地暂缺",
  badgePassword: "口令保护",
  badgePending: "待补推",
  btnManage: "管理",
  btnOpen: "打开",
  btnRebind: "重绑",
  btnRevoke: "撤销",

  providerEndpointMissing: "分享服务地址未配置",
  providerTokenMissing: "尚未配置分享服务 API 密钥，请先在插件设置中填写",
  providerUploadAssetFailed: (relPath) => `上传静态资源失败 (${relPath})`,
  providerSyncHtmlFailed: "同步 HTML 主文档失败",
  providerDeleteAssetFailed: (relPath) => `清理旧静态资源失败 (${relPath})`,
  providerChunkInitFailed: "初始化分片上传失败",
  providerChunkUploadFailed: (index) => `上传分片 #${index} 失败`,
  providerChunkCommitFailed: "提交分片版本切换失败",
  providerUpdatePasswordFailed: "更新访问口令失败",
  providerRenameSlugFailed: "更换自定义固定短链失败",
  providerUpsertAliasFailed: "创建链接别名跳转失败",
  providerDeleteAliasFailed: "删除链接别名失败",
  providerListSharesFailed: "获取云端活跃分享列表失败",
  providerUnpublishFailed: "撤销云端分享失败",
  providerGetStatusFailed: "查询分享状态失败",
  providerHealthFailed: (status) => `服务健康检查失败 (HTTP ${status})`,
  providerAuthUnauthorized: "API 密钥校验未通过 (HTTP 401)",
  providerAuthProbeFailed: (status) => `接口认证探测异常 (HTTP ${status})`,
  providerConnectionOk: "连接正常，API 密钥验证通过",
  providerNetworkFailed: "网络连接失败",
};

const EN_STRINGS: I18nStrings = {
  switchToSource: "Edit HTML source",
  switchToPreview: "Preview HTML",
  findInPage: "Find in page",
  printOrPdf: "Print or export PDF",
  reloadPreview: "Reload preview",
  openExternalApp: "Open in default app",
  shareOneClick: "Share and copy link",
  manageShare: "Manage share",
  manageShareProtected: "Manage share (password set)",

  previewLoadFailed: "Failed to load HTML preview",
  readHtmlFailed: (detail) => `Failed to read HTML: ${detail}`,
  retryPreview: "Retry",
  viewSource: "Edit source",
  sourceSaved: "HTML source saved",
  strictSandboxFindHint: "Search unavailable in strict sandbox",
  strictSandboxPrintHint: "Disable strict sandbox to print",
  sourceModePrintHint: "Switch to preview mode to print",
  targetFileNotFound: (targetPath) => `File not found: ${targetPath}`,

  findPlaceholder: "Find in HTML…",
  findPrev: "Previous match",
  findNext: "Next match",
  findClose: "Close",

  cmdShareOrCopy: "Share HTML or copy link",
  cmdManageShare: "Manage HTML share",
  cmdBindExisting: "Bind HTML to existing link",
  cmdToggleMode: "Toggle HTML preview and source",
  cmdFindInHtml: "Find in HTML",
  cmdZoomInHtml: "Zoom in HTML preview",
  cmdZoomOutHtml: "Zoom out HTML preview",
  cmdResetZoomHtml: "Reset HTML preview zoom",
  cmdPrintHtml: "Print or export HTML as PDF",
  cmdReloadHtml: "Reload HTML preview",
  cmdOpenExternal: "Open HTML in default app",
  cmdSyncAll: "Sync all shared HTML documents",

  menuShareAndCopy: "Share HTML and copy link",
  menuBindExisting: "Bind to existing link…",
  menuCopyLink: "Copy share link",
  menuManageShare: "Manage HTML share…",
  menuSyncNow: "Sync to cloud now",
  menuBindOther: "Take over existing link…",
  menuRevokeShare: "Revoke HTML share",
  menuOpenExternal: "Open in default app",
  menuReloadPage: "Reload page",
  menuZoomIn: "Zoom in",
  menuZoomOut: "Zoom out",
  menuResetZoom: "Reset zoom",

  noticeEndpointRequired: "Set share endpoint URL in settings first",
  noticeTokenRequired: "Set API token in settings first",
  noticeCopiedOptimistic: "Link copied, syncing in background…",
  noticeCopiedLink: "Share link copied",
  noticeSyncSkipped: "Already up to date",
  noticeSyncedLatest: "Synced to cloud",
  noticeSyncQueuedOffline: (detail) => `Link copied (queued offline: ${detail})`,
  noticeSyncFailed: (detail) => `Sync failed: ${detail}`,
  noticeNoActiveShares: "No active shared HTML documents",
  noticeSyncingAll: (count) => `Syncing ${count} shared documents…`,
  noticeSyncedAll: (count) => `Synced all ${count} documents`,
  noticeSyncedPartial: (ok, failed) => `Synced ${ok}, queued ${failed} for retry`,
  noticeInvalidSlug: "Use 3–64 letters, digits, underscores, or hyphens",
  noticeSlugUnchanged: "Slug unchanged",
  noticeSlugTaken: (slug, ownerPath) => `Slug ${slug} is already used by ${ownerPath}`,
  noticeSlugUpdated: (slug) => `Updated slug to ${slug} and copied link`,
  noticeSlugFailed: (detail) => `Failed to update slug: ${detail}`,
  noticeBoundSuccess: (slug) => `Bound to ${slug} and copied link`,
  noticeReboundSuccess: (filePath, slug) => `Bound ${filePath} to ${slug}`,
  noticeBindFailed: (detail) => `Bind failed: ${detail}`,
  noticePasswordEmpty: "Enter a passphrase first",
  noticePasswordUpdated: "Passphrase updated",
  noticePasswordCleared: "Switched to public link",
  noticePasswordFailed: (detail) => `Failed to update passphrase: ${detail}`,
  noticeRevoked: "Share revoked",
  noticeRevokeFailed: (detail) => `Failed to revoke share: ${detail}`,
  noticeReconciled: (aliases, ghosts) =>
    `Cloud reconciled (${aliases} aliases updated, ${ghosts} stale entries pruned)`,

  modalShareTitle: "Share HTML",
  notSharedYet: "This file is not shared.",
  statusSyncedJustNow: "Synced · just now",
  statusSyncedAt: (timeLabel) => `Synced · ${timeLabel}`,
  statusSyncing: "Syncing",
  statusPending: "Pending sync",
  statusMissing: "File missing",
  syncNowTooltip: "Click to sync now",
  copyLink: "Copy link",
  copiedCheck: "Copied ✓",
  openInBrowser: "Open in browser",
  accessPublic: "Public link",
  accessPassword: "Password",
  passwordPlaceholderSet: "Enter passphrase…",
  passwordPlaceholderChange: "New passphrase…",
  generatePassphrase: "Generate passphrase",
  togglePasswordVisibility: "Toggle passphrase visibility",
  passphraseCopiedNotice: "Generated passphrase copied",
  apply: "Apply",
  applying: "Applying…",
  customSlugPlaceholder: "custom-slug",
  keepOldRedirect: "Keep old link redirect",
  takeoverFoldTitle: "Take over existing link",
  takeoverLoading: "Loading existing links…",
  takeoverEmpty: "No other links found",
  takeoverSelectPlaceholder: "Select existing link…",
  takeoverInputPlaceholder: "Enter ID or paste share URL…",
  takeoverAction: "Take over and sync",
  takingOver: "Syncing…",
  rebindLocalFile: "Rebind local HTML file…",
  aliasCopiedNotice: (aliasId) => `Copied redirect link ${aliasId}`,
  revokeShare: "Revoke share",
  confirmRevoke: "Confirm revoke",

  bindModalTitle: "Bind to existing link",
  bindAction: "Bind and sync",
  binding: "Binding…",
  pickFilePlaceholder: (shareId) => `Select HTML file for ${shareId}…`,
  tagMissing: "[Missing] ",
  tagRemoteOnly: "[Cloud only] ",
  tagBound: "[Bound] ",

  settingEndpointName: "Share endpoint URL",
  settingEndpointDesc: "Cloudflare share gateway URL",
  settingTokenName: "API token",
  settingTokenDesc: "Authentication token for cloud sync",
  settingTokenPlaceholder: "Enter API token",
  settingTestBtn: "Test",
  settingTestingBtn: "Testing…",
  settingAutoSyncName: "Auto sync on save",
  settingAutoSyncDesc: "Sync shared HTML automatically on save",
  settingEmbedIdName: "Embed share ID in HTML",
  settingEmbedIdDesc: "Keep link stable across external file renames",
  settingSandboxName: "Strict sandbox mode",
  settingSandboxDesc: "Disable scripts inside local HTML preview",
  settingSoundsName: "Interaction micro-sounds",
  settingSoundsDesc: "Subtle synthesized audio feedback",
  settingSharedHeading: "Shared HTML documents",
  settingReconcileBtn: "Reconcile cloud",
  settingReconcilingBtn: "Syncing…",
  settingSearchPlaceholder: "Filter by path, title, ID, or alias…",
  settingEmptyShares: "No shared HTML documents.",
  settingNoFilterMatch: "No matching shared documents.",
  badgeMissing: "File missing",
  badgePassword: "Password",
  badgePending: "Pending sync",
  btnManage: "Manage",
  btnOpen: "Open",
  btnRebind: "Rebind",
  btnRevoke: "Revoke",

  providerEndpointMissing: "Share endpoint URL is not configured",
  providerTokenMissing: "Share API token is not configured in settings",
  providerUploadAssetFailed: (relPath) => `Failed to upload static asset (${relPath})`,
  providerSyncHtmlFailed: "Failed to sync HTML document",
  providerDeleteAssetFailed: (relPath) => `Failed to remove obsolete asset (${relPath})`,
  providerChunkInitFailed: "Failed to initialize chunked upload",
  providerChunkUploadFailed: (index) => `Failed to upload chunk #${index}`,
  providerChunkCommitFailed: "Failed to commit chunked upload",
  providerUpdatePasswordFailed: "Failed to update passphrase",
  providerRenameSlugFailed: "Failed to update custom slug",
  providerUpsertAliasFailed: "Failed to create redirect alias",
  providerDeleteAliasFailed: "Failed to delete redirect alias",
  providerListSharesFailed: "Failed to list active cloud shares",
  providerUnpublishFailed: "Failed to revoke cloud share",
  providerGetStatusFailed: "Failed to fetch share status",
  providerHealthFailed: (status) => `Service health check failed (HTTP ${status})`,
  providerAuthUnauthorized: "API token rejected (401 unauthorized)",
  providerAuthProbeFailed: (status) => `Authentication probe failed (HTTP ${status})`,
  providerConnectionOk: "Connected, API token verified",
  providerNetworkFailed: "Network connection failed",
};

let customLanguageProvider: (() => string) | null = null;

export function setLanguageProvider(provider: (() => string) | null): void {
  customLanguageProvider = provider;
}

function readObsidianLanguage(): string {
  if (customLanguageProvider) {
    try {
      return customLanguageProvider() || "en";
    } catch {
      // Fall through to navigator fallback
    }
  }
  if (typeof navigator !== "undefined" && typeof navigator.language === "string") {
    return navigator.language || "en";
  }
  return "en";
}

export function resolveLocale(overrideLang?: string): UiLocale {
  const raw = (overrideLang ?? readObsidianLanguage()).trim().toLowerCase();
  if (raw === "zh" || raw === "zh-cn" || raw === "zh-tw" || raw.startsWith("zh-") || raw.startsWith("zh_")) {
    return "zh";
  }
  return "en";
}

export function t(overrideLang?: string): I18nStrings {
  return resolveLocale(overrideLang) === "zh" ? ZH_STRINGS : EN_STRINGS;
}

export function formatRelativeSyncTime(isoString?: string, overrideLang?: string): string {
  const strings = t(overrideLang);
  if (!isoString) {
    return strings.statusSyncedJustNow;
  }
  const ts = Date.parse(isoString);
  if (Number.isNaN(ts)) {
    return strings.statusSyncedJustNow;
  }
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) {
    return strings.statusSyncedJustNow;
  }
  const isZh = resolveLocale(overrideLang) === "zh";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return strings.statusSyncedAt(isZh ? `${diffMin} 分钟前` : `${diffMin}m ago`);
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return strings.statusSyncedAt(isZh ? `${diffHr} 小时前` : `${diffHr}h ago`);
  }
  const diffDay = Math.floor(diffHr / 24);
  return strings.statusSyncedAt(isZh ? `${diffDay} 天前` : `${diffDay}d ago`);
}
