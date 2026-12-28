# SHARE-03：已有固定链接绑定与失联文件重绑弹窗

- **所属域**：`SHARE`
- **当前基线状态**：`GAP`（核心绑定、远端候选拉取与排序已实现，但 `BindExistingShareModal` 含长段解释文字且缺少微动效与微拟音反馈）
- **实机验收状态**：`PENDING`

## 1. 目标与 SOTA 对标
- 当文档被外部编辑器/AI 重写改名，或新文件需要接管一条历史固定链接时，提供 2 秒内完成的极速绑定体验。
- 对标 Linear / Raycast 动作弹窗：失联与仅云端候选置顶、支持直接粘贴完整分享路径或短链 ID 自动解析、零冗余废话。

## 2. 精确交互与状态定义
- **`BindExistingShareModal`（绑定到已有固定链接）**：
  - 入口：文件树右键「绑定到已有固定链接…」/「绑定到其他已有固定链接…」、命令面板 `bind-current-html-to-existing-share`。
  - 候选列表：`listBindableShares()` 合并本地 `manifestStore` 与远端 `GET /_api/shares`，按优先级排序：`missingLocally`（失联置顶）> `remoteOnly`（仅云端）> 其他活跃分享，同级按 `updatedAt` 降序。
  - 若存在失联或仅云端候选，自动预选第一项并填入输入框。
  - 输入框支持原始 ID（如 `guide-v1`）或含 `/s/<shareId>/` 的完整分享地址，经 `parseShareIdInput` + `isValidShareIdFormat` 校验。
  - 点击「绑定并立即同步」：按钮进入禁用加载态，调用 `bindFileToExistingShare()`（若当前文件原有临时 ID 则自动退回并转为指向目标 ID 的 302 别名），完成后复制目标链接、播放发布微拟音并关闭弹窗。
  - **精简改造**：移除底部 3 行「适用场景：……」长段解释文字，保持界面极简。
- **`PickHtmlFileForShareModal`（失联链接重绑本地文件）**：
  - 基于 Obsidian `FuzzySuggestModal<TFile>`，仅列出仓库中 `.html`/`.htm` 文件按路径排序，选中后绑定并立即同步。

## 3. 涉及文件
- `plugin/src/shareModal.ts`
- `plugin/src/main.ts`
- `plugin/src/microSounds.ts`
- `plugin/styles.css`

## 4. 性能/安全/零限制红线
- 离线时 `listBindableShares()` 必须优雅降级至本地 `manifestStore` 候选，不阻断弹窗打开。
- 严格校验目标 ID 格式与保留词，防止非法路径注入。

## 5. 可追溯验收标准
1. 打开 `BindExistingShareModal` 无长段说明文案，失联/仅云端链接排在下拉框最上方并自动预选。
2. 直接粘贴完整分享地址点击绑定，正确提取短链 ID 并覆盖同步至云端，旧临时 ID 自动 302 跳转至目标 ID。
3. 失联条目点击「重新绑定」可模糊搜索并成功重绑本地 HTML 文件。
