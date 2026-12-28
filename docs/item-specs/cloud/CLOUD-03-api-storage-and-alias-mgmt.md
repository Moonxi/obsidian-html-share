# CLOUD-03：Worker 管理 API、D1 分片版本原子切换与别名管理

- **所属域**：`CLOUD`
- **当前基线状态**：`PASS`
- **实机验收状态**：`PENDING`

## 1. 目标与 SOTA 对标
- 提供幂等、原子、防环且支持大文档分片上传的云端分享管理后端，彻底规避更新期间的半写状态与 D1 单次请求体积上限。
- 对标工业级多版本对象存储提交协议：`init -> chunk -> commit` 校验分片连续性、总字节数与 SHA-256 ETag 后单事务切换 `active_version` 并清理旧版本分片。

## 2. 精确交互与状态定义
- **管理端点全集（均需 Bearer 认证）**：
  - `GET /_api/shares`：列出全部活跃分享及归并解析后的 `aliases` 数组（供插件启动双向对账与接管弹窗使用）。
  - `PUT /_api/shares/:id`：小文档（`<= 2MB`）直传主 HTML，支持 `X-Share-Title`、`X-Share-Content-Type`、`X-Share-Password-Action`（`keep`/`set`/`clear`）与 `X-Share-Password`。
  - `DELETE /_api/shares/:id`：事务级彻底删除 `share_chunks`、`share_assets`、`shares` 及关联 `share_aliases`。
  - `GET /_api/shares/:id/status`：返回活跃状态、ETag、版本号、是否设口令、更新时间与静态资源清单。
  - `PATCH /_api/shares/:id/meta`：原子更新 `title` 或设置/清除 `password`（改密不改变分享链接）。
  - `POST /_api/shares/:id/rename-id`：原子迁移 `shares`、`share_assets`、`share_chunks` 到 `newShareId`（409 防冲突），重指历史别名防环，按 `keepOldAlias` 可选创建旧 ID → 新 ID 别名。
  - `PUT /_api/aliases/:aliasId` & `DELETE /_api/aliases/:aliasId`：独立管理别名，写前严格防冲突（409）与防环检测（最多 16 跳检测）。
  - `POST /_api/shares/:id/upload/init`、`PUT /_api/shares/:id/upload/chunk`、`POST /_api/shares/:id/upload/commit`：大文档与大资源 512KB 分片上传与原子版本切换。
  - `PUT` / `DELETE /_api/shares/:id/assets/:assetPath`：静态资源增改与清理。
- **辅助端点**：`GET /_health`（健康检查）、`GET /robots.txt`（全局 `Disallow: /`）。

## 3. 涉及文件
- `worker/src/index.ts`
- `worker/src/storage.ts`
- `worker/migrations/0001_init.sql`
- `worker/migrations/0002_aliases.sql`
- `tests/worker.test.ts`

## 4. 性能/安全/零限制红线
- 单分片 `CHUNK_SIZE = 524,288` 字节（512 KB），写批大小 `D1_WRITE_BATCH_LIMIT = 1`，严格适配 Cloudflare D1 单次 RPC 体积上限。
- 分片提交必须校验分片数、索引从 `0` 连续、总字节数与完整内容 SHA-256 ETag，全部通过才切换 `active_version`。
- 活跃分享写入后同步清理同 ID 过期别名，防止别名遮蔽活跃文档。

## 5. 可追溯验收标准
1. 直传、分片上传、改密、自定义短链迁移、别名增删与彻底撤销全部接口返回符合契约的状态码与 JSON。
2. 构造别名环路或冲突短链请求时，返回明确 400/409 错误且 D1 数据不被破坏。
3. 现有 `tests/worker.test.ts` 全部用例回归通过。
