# VIEW-02：源码编辑模式与外部编辑器联动

- **所属域**：`VIEW`
- **当前基线状态**：`PASS`
- **实机验收状态**：`PENDING`

## 1. 目标与 SOTA 对标
- 提供轻量即时的内置 HTML 源码编辑能力，并与 VS Code / Cursor / 系统默认编辑器无缝衔接。
- 对标 Obsidian 原生编辑体验：右上角单一图标原地切换预览/源码，支持标准保存与缩进快捷键，切换视图或关闭标签时零数据丢失。

## 2. 精确交互与状态定义
- **模式切换入口**：
  - 视图右上角操作图标：预览态显示 `code`（`切换为源码编辑`），源码态显示 `eye`（`切换为网页预览`）。
  - 命令面板：`toggle-html-preview-source`（`切换当前 HTML 预览 / 源码模式`）。
- **源码编辑器行为**：
  - 等宽字体全屏 `<textarea class="moonxi-html-source-editor">`，禁用拼写检查，`tab-size: 2`。
  - `Cmd/Ctrl + S` 立即写回 Vault 并弹出「已保存 HTML 源码」提示；`Tab` 键插入 2 个空格并维护选区光标。
  - 若外部修改文件且当前源码区未脏（`!sourceDirty`），静默同步最新内容；若已脏则保留用户输入不被覆盖。
  - 从源码切回预览、切换文件或关闭视图前，自动调用 `flushDirtySourceIfNeeded()` 落盘脏数据。
- **外部编辑器联动**：
  - 入口：视图右上角 `external-link` 图标、文件树右键「在外部编辑器中打开」、命令面板 `open-html-external-editor`。
  - 行为：读取 `settings.externalEditorCommand`；若为 macOS `.app` 路径执行 `open -a <app> <file>`，若为自定义 CLI 命令则 detached 启动，留空则回退 Electron `shell.openPath` 或系统 `open`/`explorer`/`xdg-open`。

## 3. 涉及文件
- `plugin/src/htmlView.ts`
- `plugin/src/main.ts`
- `plugin/src/settingsTab.ts`
- `plugin/styles.css`

## 4. 性能/安全/零限制红线
- 内部保存期间置 `savingSource = true`，避免触发自身预览重载抖动。
- 启动外部进程必须 `detached: true` + `unref()`，绝不阻塞 Obsidian 主线程，且捕获 `error` 事件给出明确 Notice。

## 5. 可追溯验收标准
1. 点击右上角图标或执行命令可在预览与源码间无缝往返切换，图标与 `aria-label` 同步更新。
2. 源码模式输入内容后按 `Tab` 插入 2 空格，按 `Cmd/Ctrl+S` 保存并触发后续自动同步（若已分享）。
3. 源码模式修改未手动保存时直接切回预览或关闭标签，改动自动落盘不丢失。
4. 配置与留空 `externalEditorCommand` 两种状态下，均能正确唤起对应外部应用打开当前 HTML。
