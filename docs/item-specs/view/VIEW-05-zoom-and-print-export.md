# VIEW-05：阅读器缩放（Cmd+= / Cmd+- / Cmd+0）与打印/导出 PDF

- **所属域**：`VIEW`
- **当前基线状态**：`GAP`
- **实机验收状态**：`PENDING`

## 1. 目标与 SOTA 对标
- 让宽表格、密集架构图或大字号 HTML 报表在 Obsidian 分栏内舒适阅读，并支持一键调用系统打印/另存为 PDF。
- 对标现代桌面阅读器（Arc / Chrome / Preview）：快捷键即时无卡顿缩放 + 瞬态百分比角标，打印直接调用文档原生 `@media print` 排版。

## 2. 精确交互与状态定义
- **阅读器缩放**：
  - 缩放范围：`50%`–`200%`（`0.5`–`2.0`），步进 `10%`（`0.1`），默认 `100%`（`1.0`）。
  - 快捷键（仅在 `HtmlFileView` 预览态激活时通过视图 `Scope` 接管，并同步监听 iframe 内按键）：
    - 放大：`Mod+=` / `Mod++`
    - 缩小：`Mod+-`
    - 重置：`Mod+0`
  - 命令面板补充：「放大当前 HTML 预览」「缩小当前 HTML 预览」「重置当前 HTML 预览缩放」。
  - 应用方式：非严格沙箱下将缩放应用于 iframe `document.documentElement.style.zoom`（Electron Chromium 原生支持且重排清晰无模糊）；缩放变化后视图右下角显示轻盈胶囊角标（如 `110%`），`1.2s` 后平滑淡出。
  - 状态保持：热重载保留当前视图缩放倍率；切换文件重置为 `100%`。
- **打印 / 导出 PDF**：
  - 入口：视图右上角 `printer` 图标（或精简菜单）与命令面板 `print-current-html`（`打印 / 导出当前 HTML 为 PDF`）。
  - 行为：预览模式非严格沙箱下调用 `iframe.contentWindow.focus()` + `iframe.contentWindow.print()` 唤起系统打印与「存储为 PDF」面板；若当前处于源码模式或严格沙箱，给出清晰简短 Notice 提示切回普通预览模式后打印。

## 3. 涉及文件
- `plugin/src/htmlView.ts`
- `plugin/src/main.ts`
- `plugin/styles.css`

## 4. 性能/安全/零限制红线
- 缩放角标仅使用 `opacity`/`transform` 过渡，240Hz+ 无锁帧，尊重 `prefers-reduced-motion`。
- 绝不污染全局 Obsidian 界面缩放级别（不修改主窗口 zoomFactor）。
- `onClose` / `onUnloadFile` 清理角标隐藏定时器，防止内存泄漏。

## 5. 可追溯验收标准
1. 预览态按 `Cmd+=`/`Cmd+-`/`Cmd+0` 按 10% 步进平滑缩放并在右下角短暂显示百分比，且不改变 Obsidian 侧边栏与全局字号。
2. 缩放后触发热重载仍维持当前倍率；切换到其他 HTML 文件时重置为 `100%`。
3. 点击打印按钮或执行打印命令，正常唤起系统打印/导出 PDF 对话框，且输出保留原 HTML 样式与 `@media print` 规则。
