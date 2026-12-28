# SYNC-04：防丢链铁律、文件生命周期自愈与原子持久化

- **所属域**：`SYNC`
- **当前基线状态**：`PASS`
- **实机验收状态**：`PENDING`

## 1. 目标与 SOTA 对标
- 无论用户在 Obsidian 内改名移动、使用外部编辑器原子覆盖（`rm + write` / 临时文件 rename）、还是 AI 重写改名，已发给同事的固定分享链接永不 404、永不被误撤销。
- 对标桌面级高可靠存储工程：事件级防丢链铁律 + 三级自动认领 + 自写入防抖抑制 + POSIX 原子落盘（临时文件 + `fsyncSync` + `renameSync`）。

## 2. 精确交互与状态定义
- **防丢链铁律**：
  - `vault.on("delete")` 绝不调用 `provider.unpublish()`！仅尝试内嵌 ID + inode 自愈；若文件确已不在磁盘，则取消该 `shareId` 的待传队列，将本地条目标记 `missingLocally: true`、`missingSince = now`、`pendingSync = false`，保持 `active: true` 使云端继续在线。
  - 仅用户人工明确点击「撤销分享」才会触发云端删除与本地移除。
- **移动与改名（`vault.on("rename")`）**：
  - 追踪 `oldPath -> newPath`，更新 `path`、`lastKnownPath`、`inode`，清除 `missingLocally`，若开启 `embedShareIdInHtml` 则同步确保内嵌标识存在。
- **新建自动认领（`vault.on("create")`，在 `onLayoutReady` 后注册）**：
  - 优先级 1（`embedded-id`）：扫描 `<meta name="moonxi-share-id">` 认领（依赖 `SYNC-01` 完整头部扫描）。
  - 优先级 2（`same-path`）：匹配同路径活跃或 `missingLocally` 条目（覆盖外部编辑器原子覆写）。
  - 优先级 3（`same-inode` / `recent-dir-rename`）：匹配唯一 APFS `stat.ino` 或同目录下 10 秒内唯一缺失条目。
- **自写入抑制**：写入或移除 `<meta name="moonxi-share-id">` 前调用 `markSelfModifying(path)`（1500ms TTL），防止触发冗余 `modify` 循环。
- **原子持久化（`manifestStore.save()`）**：写入同目录 `.share-manifest.<pid>.<ts>.<seq>.tmp`（`0o600`）→ `fsyncSync` → `renameSync` 覆盖 `share-manifest.json`。

## 3. 涉及文件
- `plugin/src/manifestStore.ts`
- `plugin/src/main.ts`
- `tests/plugin.test.ts`

## 4. 性能/安全/零限制红线
- `share-manifest.json` 权限 `0o600`，任何崩溃或断电都不会留下半截损坏 JSON。
- `vault.on("create")` 必须在 `onLayoutReady` 回调内注册，避免启动初始化阶段触发全库文件 create 风暴。

## 5. 可追溯验收标准
1. 删除已分享本地 HTML，云端链接仍返回 200 且本地条目变为 `missingLocally: true`、`active: true`。
2. 外部编辑器先删后写或同目录 10 秒内改名重建文件，插件自动认领原 `shareId` 并触发增量同步。
3. 重命名文件夹或 HTML 文件，固定分享链接不变，且视图图标状态同步更新。
