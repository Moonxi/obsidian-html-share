# CLOUD-04：全局安全响应头、防爬虫隔离、路径穿越防护与 CORS

- **所属域**：`CLOUD`
- **当前基线状态**：`PASS`
- **实机验收状态**：`PENDING`

## 1. 目标与 SOTA 对标
- 为公网文档与管理 API 构筑纵深安全防线：防搜索引擎收录、防 CDN 误缓存私密内容、防路径穿越与敏感文件泄露、防时序攻击。
- 对标 OWASP Web 安全与 Cloudflare Workers 边缘安全最佳实践。

## 2. 精确交互与状态定义
- **API 鉴权（`worker/src/auth.ts`）**：
  - `verifyApiBearerAuth` 对提供 Token 与期望 `API_TOKEN` 分别计算 SHA-256 摘要后执行常量时间比对（`timingSafeEqualBytes`）+ 字节长度校验，杜绝时序侧信道。
  - 未授权请求统一返回 `401 Unauthorized` + `Cache-Control: no-store`。
- **路径与扩展名安全（`worker/src/security.ts` & `mime.ts`）**：
  - `isValidShareId` 限制 `^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$` 并禁止保留词（`_auth`、`_api`、`_health`、`robots.txt`）。
  - `sanitizeAssetPath` 拦截超长（>512）、空字节 `\0`、反斜杠 `\`、绝对路径、控制字符、冒号（防盘符/协议）、`.`/`..`/隐藏段（`.obsidian` 等），并强制校验静态资源白名单扩展名（显式禁止 `.md`/`.html`/`.htm`）。
- **响应头隔离**：
  - 公网文档与资源统一附加：`Cache-Control: no-cache, must-revalidate`、`Cloudflare-CDN-Cache-Control: no-store`、`X-Robots-Tag: noindex, nofollow, noarchive, nosnippet`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`X-Frame-Options: SAMEORIGIN`。
  - 主 HTML 附加 `DOCUMENT_CSP`；口令页附加更严格的 `PASSWORD_PAGE_CSP` 与 `X-Frame-Options: DENY`。
- **CORS 限制**：
  - 仅放行 `app://obsidian.md`、`obsidian://*`、`capacitor://*` 来源（附 `Vary: Origin`），其余来源回落 `app://obsidian.md`，防止任意网页跨域调用管理 API。

## 3. 涉及文件
- `worker/src/security.ts`
- `worker/src/auth.ts`
- `worker/src/mime.ts`
- `tests/worker.test.ts`

## 4. 性能/安全/零限制红线
- 零放行 `.md`/`.html`/`.htm` 作为静态资源路径，避免误传整个 Vault 笔记。
- 严禁将私密分享内容标记为 `public` 缓存或允许 Cloudflare CDN 边缘缓存。

## 5. 可追溯验收标准
1. 请求 `/s/:id/../../etc/passwd`、`/s/:id/.obsidian/app.json`、`/s/:id/secret.md` 均被拦截返回 404/400。
2. 任意公网响应与口令页均携带 `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet` 与 `Cloudflare-CDN-Cache-Control: no-store`。
3. 错误 Bearer Token 返回 401；非 Obsidian Origin 无法获得反射式 CORS 放行。
