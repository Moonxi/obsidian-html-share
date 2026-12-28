# CLOUD-01：公网文档/静态资源流式分发与隐私安全 OpenGraph 卡片

- **所属域**：`CLOUD`
- **当前基线状态**：`GAP`（主文档/静态资源流式分发、ETag 304、别名 302 跳转已 `PASS`，但公开文档缺失 `og:title` 时尚未温和注入 OpenGraph 预览标签）
- **实机验收状态**：`PENDING`

## 1. 目标与 SOTA 对标
- 为外部分享链接 `/s/:shareId/` 提供高可用、低延迟、支持大文档流式响应与强缓存协商的公网分发，并让公开文档在钉钉、微信、飞书聊天框中自动生成清晰可读的链接卡片。
- 对标现代边缘文档托管（Cloudflare Workers + D1）：零完整缓冲大文档流式出站 + 温和无侵入式 OpenGraph 元数据补齐。

## 2. 精确交互与状态定义
- **路由与规范化（`worker/src/index.ts`）**：
  - `GET`/`HEAD` `/s/:shareId`（无尾斜杠）：若为历史别名则 302 跳 `/s/:targetId/`；否则 302 规范化至 `/s/:shareId/`（保留 `?query`），确保文档内相对资源路径解析准确。
  - `GET`/`HEAD` `/s/:shareId/`：查活跃分享；未命中时查 `resolveAliasTarget`（最多 5 跳防环），命中则返回 302 跳转至目标规范地址（携带 `Cache-Control: no-store`）。
  - `GET`/`HEAD` `/s/:shareId/:assetPath`：经 `sanitizeAssetPath` 与 MIME 白名单校验后返回静态资源。
- **缓存协商与流式读取**：
  - 响应强 `ETag: "<sha256>"` 与 `Last-Modified`，命中 `If-None-Match` 返回 `304 Not Modified`。
  - `chunk_count > 4`（>2 MB）时使用 `createVersionChunksStream()` 流式分块输出，避免 Worker 内存峰值超限。
- **公开文档温和 OpenGraph 补齐（新增，仅限公开无口令文档）**：
  - 仅在 `!share.password_hash`、响应为 `text/html` 且采用非流式完整读取（或轻量头部注入）时检查文档是否已含 `property="og:title"`。
  - 若原 HTML 缺失 `og:title`，温和注入转义后的 `<meta property="og:title" content="...">`（取 `share.title`）及简洁 `<meta property="og:type" content="article">` / `<meta property="og:description" content="...">`（如缺失）；若原文档已自定义 OG 标签，原样保留绝不覆盖。
  - 若注入改变了响应体字节，同步确保 `Content-Length` 准确（不设错长度）。

## 3. 涉及文件
- `worker/src/index.ts`
- `worker/src/storage.ts`
- `worker/src/mime.ts`
- `tests/worker.test.ts`

## 4. 性能/安全/零限制红线
- **严格隐私隔离**：带口令保护的文档在未授权态绝对不走公开 OG 注入路径（由 `CLOUD-02` 固定返回「受保护的文档」）。
- 注入的 `og:title` / `og:description` 必须经过严格 HTML 属性转义，杜绝 XSS 注入。
- 响应头始终附带 `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet` 与 `Cloudflare-CDN-Cache-Control: no-store`。

## 5. 可追溯验收标准
1. 公开无口令 HTML 缺失 `og:title` 时，`/s/:id/` 响应头中自动包含转义正确的 `og:title`；已有 `og:title` 的文档保持原标签不变。
2. 超过 2 MB（>4 分片）的大文档与静态资源能完整流式下载，字节数与 SHA-256 100% 吻合。
3. 携带匹配 `If-None-Match` 请求返回 `304`，历史别名请求返回 `302` 且不缓存。
