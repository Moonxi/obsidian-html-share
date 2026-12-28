# VIEW-03：页内查找（Cmd+F / Ctrl+F，预览与源码双模式）

- **所属域**：`VIEW`
- **当前基线状态**：`GAP`
- **实机验收状态**：`PENDING`

## 1. 目标与 SOTA 对标
- 补齐长文档（如大型技术规格/可视化报表 HTML）的核心阅读生产力短板：支持 `Cmd+F` / `Ctrl+F` 在预览与源码双模式下快速页内检索。
- 对标 Obsidian 原生编辑器与现代浏览器查找体验：通过视图局部 `Scope` / 命令优雅接管 `Mod+F`，绝不劫持或污染 Obsidian 全局搜索与其他 Markdown 视图。

## 2. 精确交互与状态定义
- **触发与作用域**：
  - 仅在 `HtmlFileView` 为当前活跃视图时响应 `Mod+F`（及命令面板「在当前 HTML 中查找」），并同时拦截 iframe 内部捕获到的 `Cmd/Ctrl+F` 按键，避免焦点在 iframe 内时快捷键失灵。
  - 不覆盖全局 `Mod+Shift+F` 与非 HTML 视图的默认查找。
- **浮动查找条 UI**：
  - 浮于视图右上角（`position: absolute; top: 10px; right: 14px`），紧凑单行胶囊卡片，包含：搜索输入框、匹配计数（如 `2 / 14` 或 `0 / 0`）、上一处（`↑`）、下一处（`↓`）、关闭（`×`）。
  - 支持亮/暗主题平滑适配与入场微动效。
- **双模式检索行为**：
  - **预览模式（非严格沙箱）**：遍历 iframe 内可见文本节点（跳过 `<script>`/`<style>`/`<noscript>`），大小写不敏感匹配；使用轻量高亮标记（优先 CSS Custom Highlight API 或可逆 `<mark class="mx-find-hit">` / `is-active`），当前命中自动 `scrollIntoView({ block: "center" })`。
  - **严格沙箱模式**：由于无法访问 `contentDocument`，在查找条内给出克制简短提示（如「严格沙箱下仅源码模式支持查找」）。
  - **源码模式**：对 `textarea.value` 大小写不敏感检索，记录全部偏移量，通过 `setSelectionRange` 与滚动估算定位到当前命中项。
- **键盘导航与关闭**：
  - `Enter` 跳转下一处，`Shift+Enter` 跳转上一处，`Esc` 关闭查找条并还原焦点。
  - 关闭查找条、切换预览/源码模式、切文件或卸载视图时，必须彻底移除所有临时高亮 DOM/Range，恢复原始文档结构。

## 3. 涉及文件
- `plugin/src/htmlView.ts`
- `plugin/src/main.ts`
- `plugin/styles.css`

## 4. 性能/安全/零限制红线
- 输入防抖 `100ms`（短文档即时响应），匹配结果上限保护（如单页 >2000 命中时截断高亮渲染以防卡顿，仍准确显示计数或 `2000+`）。
- 严格生命周期清理：关闭或切文件后零残留 `<mark>` 节点、零悬空 `Scope` / 事件监听，绝不污染磁盘原 HTML。

## 5. 可追溯验收标准
1. 预览模式焦点在宿主或 iframe 内按 `Cmd+F`（macOS）/ `Ctrl+F`（Win），均弹出查找条并自动聚焦输入框。
2. 输入关键词实时高亮并显示 `当前/总数`，`Enter`/`Shift+Enter` 循环跳转并平滑滚至视口中央。
3. 源码模式下 `Cmd+F` 可准确选中并滚动至匹配文本。
4. 按 `Esc` 关闭后高亮彻底清除；切换到普通 Markdown 笔记后 `Cmd+F` 行为完全不受影响。
