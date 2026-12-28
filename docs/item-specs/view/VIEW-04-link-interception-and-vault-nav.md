# VIEW-04：外链安全拦截与同库相对链接跳转

- **所属域**：`VIEW`
- **当前基线状态**：`GAP`
- **实机验收状态**：`PENDING`

## 1. 目标与 SOTA 对标
- 修复预览 iframe 中点击外部 `https://` 链接会直接导飞整个预览框、点击同库相对链接无法在 Obsidian 内打开的痛点。
- 对标 Obsidian 原生链接体验：外链安全移交系统浏览器，同库相对链接无缝在 Obsidian 标签页内打开，页内 `#hash` 锚点保持平滑滚动。

## 2. 精确交互与状态定义
- **统一点击拦截器（扩展 `installIframeHashNavigationHandler` 为 `installIframeNavigationHandler`）**：
  - 在 `iframe.contentDocument` 捕获/监听 `click` 事件，查找最近 `a[href]`（忽略 `evt.defaultPrevented`、`download` 属性及非左键/中键普通交互外的异常）。
- **四类链接分流规则**：
  1. **页内锚点（`#...`）**：`evt.preventDefault()`，平滑滚动至目标 `id` / `name` 或顶部（保留现有行为）。
  2. **外链（`http://`、`https://`、`mailto:`、`tel:`）**：`evt.preventDefault()`，调用 `plugin.openExternalUrl(href)` 在系统默认浏览器/应用打开，iframe 原页面纹丝不动。
  3. **同库相对文档链接（如 `./other.html`、`../notes/spec.md`、`sub/report.htm#sec`）**：
     - 剥离 `?query` 与 `#hash`，结合当前 `this.file.path` 所在目录使用 `path.posix.normalize` 解析库内目标路径（拒绝越出 Vault 根目录的 `..` 路径）。
     - 通过 `app.vault.getAbstractFileByPath(resolvedPath)` 查找 `TFile`；若存在则 `evt.preventDefault()`，使用 `app.workspace.getLeaf(newTab)`（按住 `Cmd/Ctrl` 或中键时 `newTab = true`）调用 `openFile(targetFile)` 打开。
     - 若链接指向不存在的本地文件，阻止 iframe 导飞到报错白页，弹出简短 Notice「未在仓库中找到目标文件」。
  4. **危险/无关协议（`javascript:` 等）**：不额外放行外部打开，保持浏览器默认或安全隔离。

## 3. 涉及文件
- `plugin/src/htmlView.ts`
- `plugin/src/htmlHelpers.ts`（纯函数路径解析，便于单元测试）
- `plugin/src/main.ts`

## 4. 性能/安全/零限制红线
- 绝对禁止在 `iframe` 内将用户导航至外部站点导致失去 Obsidian 视图控制权。
- 相对路径解析必须阻断目录穿越（越出 Vault 根路径返回 `null`）与 `file://` 协议注入。
- 幂等挂载标记（`__mxNavPatched`），防止重复绑定监听。

## 5. 可追溯验收标准
1. 点击 HTML 预览中的 `https://...` 外链，系统默认浏览器打开目标网页，Obsidian 内预览 iframe 停留在原文档不变。
2. 点击同库相对路径 `./b.html` 或 `../doc.md`，在当前 Obsidian 面板打开对应文档；按住 `Cmd/Ctrl` 点击在新标签页打开。
3. 点击 `#anchor` 锚点仍正常平滑滚动，点击不存在的相对链接给出提示且不白屏。
4. `htmlHelpers.ts` 中相对路径解析函数通过单元测试（含中文 URL 编码、子目录、`../` 与越界拦截）。
