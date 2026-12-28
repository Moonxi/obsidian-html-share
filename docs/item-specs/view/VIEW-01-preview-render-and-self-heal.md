# VIEW-01：HTML 同源预览渲染、热重载与视图自愈

- **所属域**：`VIEW`
- **当前基线状态**：`PASS`
- **实机验收状态**：`PENDING`

## 1. 目标与 SOTA 对标
- 在 Obsidian 内原生接管 `.html` / `.htm` 文件阅读，保持零额外顶部横幅，呈现接近浏览器原生的渲染质量。
- 对标 Obsidian 原生 FileView 工程实践：通过同源 `iframe.srcdoc` + `<base href="app://...">` 加载本地相对 CSS/JS/图片资源，并在 Deferred Views、Stacked Tabs DOM 重排后自动自愈无白屏。

## 2. 精确交互与状态定义
- **视图挂载**：`registerView(VIEW_TYPE_HTML)` 与 `registerExtensions(["html", "htm"], VIEW_TYPE_HTML)`，视图图标 `file-code`，标题显示 `file.basename`。
- **渲染管线**：读取文件内容 → `deriveDirectoryBaseHref` + `injectBaseHrefIntoHtml` → 创建全新 `iframe`，先配置 `sandbox` 与 `onload`/`onerror`，再赋值 `srcdoc` 并挂载至 `.moonxi-html-view-content`。
- **热重载**：监听 `vault.on("modify")`，150ms 防抖（`HOT_RELOAD_DEBOUNCE_MS`），重载前记录 `scrollX`/`scrollY`，`onload` 后及下一帧 `requestAnimationFrame` 恢复滚动位置。
- **视图自愈（`ensurePreviewHealthy`）**：在 `active-leaf-change` 与 `layout-change`（80ms 防抖）触发；检测 `iframe` 丢失、脱离 DOM 或非严格沙箱下 `contentDocument.body` 被 reparenting 清空时幂等重绘。
- **沙箱策略**：默认 `allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads`；开启 `settings.strictSandbox` 后置空 `sandbox=""` 并立即重载全部打开的 HTML 视图。
- **剪贴板与锚点**：非严格沙箱下注入剪贴板 fallback（权限受拒时桥接宿主 `copyToClipboard`）与 `#hash` 锚点平滑滚动（防止 `<base>` 导致 iframe 跳离 `about:srcdoc`）。
- **错误态**：读取或加载失败时清空 iframe，展示错误消息及「重试预览」「切换源码」双按钮。

## 3. 涉及文件
- `plugin/src/htmlView.ts`
- `plugin/src/htmlHelpers.ts`
- `plugin/src/main.ts`
- `plugin/styles.css`

## 4. 性能/安全/零限制红线
- 零额外顶部提示条/横幅，100% 视口留给文档正文。
- 每次重渲染使用单调递增 `renderSeq` 丢弃过期异步回调，防止快速切文件竞态错屏。
- `onClose` / `onUnloadFile` 必须清理 `reloadTimer` 与 DOM 引用，防内存泄漏。

## 5. 可追溯验收标准
1. 打开含本地相对图片/样式的 `.html` 与 `.htm` 文件，正常渲染且无多余横幅。
2. 外部修改并保存 HTML，150ms 后自动刷新且保持原滚动位置。
3. 在 Stacked Tabs 中来回切换或重启恢复 Deferred Views，预览页不出现白屏。
4. 切换 `strictSandbox` 开关，已打开的 HTML 预览视图即时按新沙箱策略重载。
5. 点击页内 `#section` 目录锚点平滑滚动到目标位置，不跳出 `about:srcdoc`。
