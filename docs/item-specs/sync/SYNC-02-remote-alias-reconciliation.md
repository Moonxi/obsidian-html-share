# SYNC-02：远端 D1 别名与幽灵条目启动双向对账

- **所属域**：`SYNC`
- **当前基线状态**：`FAIL`（实机缺陷：本地 `share-manifest.json` 保留 `old-alias-1` / `old-alias-2` 的 `active: false` 幽灵条目，且重启 Obsidian 后未从远端 `GET /_api/shares` 自动对账同步 `primary-share-1` / `primary-share-2` 的 `aliases` 字段）
- **实机验收状态**：`PENDING`

## 1. 目标与 SOTA 对标
- 实现本地 `share-manifest.json` 与远端 Cloudflare D1 活跃分享/别名表在启动时的自动双向对账，彻底消除历史幽灵条目与 `aliases` 失步。
- 对标云端协作工具状态收敛模式：远端 D1 作为别名映射与口令状态的权威真源，本地启动静默拉取对账、原子落盘且不干扰离线可用性。

## 2. 精确交互与状态定义
- **核心对账方法（`manifestStore.reconcileWithRemote(remoteShares: RemoteShareSummary[]): RemoteReconcileResult`）**：
  1. 建立远端活跃映射 `remoteById` 与远端别名反查集合 `remoteAliasToTarget`（`aliasId -> targetShareId`）。
  2. **同步主条目 `aliases` 与元数据**：对每个在本地存在且远端活跃的 `shareId`，将远端 `rem.aliases` 归一化排序后写入本地 `entry.aliases`（远端为空则清理过期别名）；同步校准 `hasPassword` 与缺失的 `title`/`etag`。
  3. **清理幽灵条目**：
     - 若本地某条目 `active === false` 且其 `shareId` 已出现在 `remoteAliasToTarget` 中（或已不在远端活跃列表中），直接从 `data.shares` 移除该幽灵条目，`prunedGhosts++`。
     - 若本地某条目曾指向旧 `aliasId` 且 `active === true` 但 `missingLocally === true`，且远端已将其作为 `targetShareId` 的别名且 `targetShareId` 已在本地存在，则将其别名合并入 `targetShareId` 后移除旧幽灵条目。
  4. 仅当发生实质变更时执行一次原子 `save()`，返回 `{ updatedAliases, prunedGhosts, syncedMetadata }`。
- **调用时机（`main.ts` & `settingsTab.ts`）**：
  - `onLayoutReady()` 中若 `endpointUrl` 与 `apiToken` 已配置，异步执行 `provider.listShares()` → `manifestStore.reconcileWithRemote(remote)` → 刷新视图图标，网络异常时静默忽略（不阻塞启动、不弹报错打扰）。
  - 设置页「已分享文档管理」提供手动「对账远端」按钮，执行后刷新列表并简短提示对账结果。

## 3. 涉及文件
- `plugin/src/types.ts`（已锁定 `RemoteReconcileResult` / `ShareManifestEntry.aliases`）
- `plugin/src/manifestStore.ts`
- `plugin/src/main.ts`
- `plugin/src/settingsTab.ts`
- `tests/plugin.test.ts`

## 4. 性能/安全/零限制红线
- 绝对遵守防丢链铁律：**绝不**因为远端暂无记录就删除本地 `active: true` 且 `pendingSync: true`（尚未首次推上云）的新条目。
- 启动对账为单次 `GET /_api/shares` 异步非阻塞调用，不影响 Obsidian 首屏渲染与离线打开。

## 5. 可追溯验收标准
1. 复现实机缺陷：本地存在 `old-alias-1` / `old-alias-2`（`active: false`）与主条目 `primary-share-1` / `primary-share-2`（缺 `aliases`），执行 `reconcileWithRemote()` 后两条幽灵条目被清除，两条主条目的 `aliases` 完整回填并原子落盘。
2. 本地尚未上传的新建 `pendingSync: true` 活跃条目在对账后完好保留。
3. 断网启动 Obsidian 无未捕获异常，联网后可正常完成对账。
