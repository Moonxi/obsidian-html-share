# SYNC-03：内容 SHA-256 哈希短路去重与离线防抖补推队列

- **所属域**：`SYNC`
- **当前基线状态**：`FAIL`（实机缺陷：`syncQueue.ts` 与 `provider.ts` 未在上传前对本地主 HTML SHA-256 + 资源 `assetHashes` 与已同步状态做短路比对，无实质改动也会重复上传并空涨远端 `active_version`）
- **实机验收状态**：`PENDING`

## 1. 目标与 SOTA 对标
- 在保留现有 500ms 防抖合并、指数退避重试、大文件分片与增量静态资源同步的基础上，补齐**端到端内容哈希短路去重**，做到无改动零请求、零版本号空涨。
- 对标 rsync / Git / 现代边缘发布管线：先算内容摘要（HTML SHA-256 + 全部静态资源 SHA-256 映射），与本地已确认同步的 `entry.etag` 及 `entry.assetHashes` 完全一致时直接短路返回 `skipped: true`。

## 2. 精确交互与状态定义
- **哈希短路条件（`syncQueue.ts` `kickWorker`）**：
  - 读取主 HTML 与静态资源后，计算 `htmlSha256 = computeSha256Hex(doc.htmlBytes)` 与 `nextAssetHashes`（各静态资源 `relativePath -> sha256`）。
  - 当满足以下全部条件时触发短路：
    1. `entry.etag` 非空且 `entry.etag === htmlSha256`；
    2. `nextAssetHashes` 与 `entry.assetHashes` 的键集合与每个值完全一致（无新增、无修改、无删除资源）；
    3. `doc.title === (entry.title ?? doc.title)`（若标题变更仍需同步元数据）；
    4. 本次调用未强制覆盖密码。
  - **短路行为**：不发任何网络 `PUT`/`POST`/`DELETE` 请求；若 `entry.pendingSync` 为 `true` 则清为 `false`；返回 `SyncShareResult`（`skipped: true`，复用 `entry.etag`/`entry.updatedAt`/`entry.hasPassword`/`entry.assetHashes`）并通知监听者 `idle`。
- **上层提示反馈**：
  - 人工点击「立即同步」若收到 `result?.skipped === true`，弹出清晰克制提示「内容无变化，无需重复上传」（而非误导性的「已同步最新版本」）。
- **既有同步引擎能力（回归保持）**：
  - 500ms 防抖合并、单 shareId 串行队列 + `cancelEpoch` 撤销隔离、指数退避重试（`5s/15s/30s/60s`）、`window.online` 自动 `flushPending()`、`ENOENT` 自动转 `missingLocally: true`、资源目录边界与 `realpath` 符号链接逃逸拦截、`>2MB` 按 `512KB` 分片 `init -> chunk -> commit`。

## 3. 涉及文件
- `plugin/src/types.ts`（已锁定 `SyncShareResult.skipped?: boolean`）
- `plugin/src/syncQueue.ts`
- `plugin/src/provider.ts`
- `plugin/src/main.ts`
- `plugin/src/shareModal.ts`
- `tests/plugin.test.ts`

## 4. 性能/安全/零限制红线
- 连续重复保存未改动的 HTML 或手动重复点击「立即同步」，网络请求数严格为 `0`，D1 `active_version` 严格不变。
- 仅在删除或修改了静态资源、或主 HTML 字节变化时才触发网络同步；静态资源依然遵循增量差量上传与旧资源清理。

## 5. 可追溯验收标准
1. 首次同步成功后，未改动内容再次触发 `scheduleSync()`，返回 `skipped: true` 且 `transport` 调用次数为 `0`。
2. 仅修改一个内联样式或增删一张引用图片后触发同步，哈希不匹配正常上传，且仅上传变更资源、`skipped` 为 `false`/`undefined`。
3. 断网修改后保存自动进入 `pendingSync` 并退避重试，联网事件触发 `flushPending()` 成功补推。
