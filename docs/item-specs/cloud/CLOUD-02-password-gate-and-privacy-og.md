# CLOUD-02：公网口令验证页质感精修与防泄露隐私门禁

- **所属域**：`CLOUD`
- **当前基线状态**：`FAIL`（安全与体验缺陷：`worker/src/passwordPage.ts` 第 17/28/146 行直接将受保护文档的敏感 `share.title` 暴露在 `<title>` 与 `<h1>` 中，违反口令页绝不泄露原文档标题红线，且缺少隐私 `og:title` 与旗舰磨砂质感精修）
- **实机验收状态**：`PENDING`

## 1. 目标与 SOTA 对标
- 将公网口令门禁页打造为兼具**零信息泄露安全底线**与**旗舰暗/亮磨砂玻璃质感**的访问体验。
- 对标 Linear / Figma / Apple 风格的受保护分享门禁：未授权态绝不暴露原文档真实标题，钉钉/微信/飞书预览卡片固定显示「受保护的文档」，输入交互丝滑克制。

## 2. 精确交互与状态定义
- **隐私安全红线（修复泄露）**：
  - 未通过口令认证的 `GET /s/:shareId/`（401）与口令错误重试页（401）：
    - `<title>` 固定为 `访问验证 · 受保护的文档`；
    - `<h1>` 固定为 `受保护的文档`；
    - 显式输出隐私安全 OpenGraph 标签：`<meta property="og:title" content="受保护的文档" />`、`<meta property="og:description" content="请输入访问口令以查看内容" />`；
    - **严禁**将 `share.title` 渲染至页面正文、标题或任何 meta 标签中。
  - 未授权请求静态资源 `/s/:shareId/:assetPath` 固定返回 `401 Unauthorized` 纯文本 + `no-store`。
- **旗舰暗/亮磨砂质感与聚焦交互精修（`worker/src/passwordPage.ts`）**：
  - 自适应系统暗/亮色主题（`prefers-color-scheme`），柔和径向背景层次 + 卡片半透明磨砂（`backdrop-filter: blur(18px)`）+ 1px 细腻高光描边。
  - 密码输入框自动聚焦（`autofocus`），高对比聚焦光环，按钮按压 `scale(0.985)` 微动效；错误提示横幅附克制轻抖入场（`@media (prefers-reduced-motion: reduce)` 下自动禁用动效）。
  - 严格保留零外部字体/脚本依赖，单 HTML 内联 CSS 毫秒首屏，符合 `PASSWORD_PAGE_CSP`（`default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'`）。
- **认证与会话安全（`worker/src/auth.ts` & `index.ts`）**：
  - `POST /s/:shareId/_auth` 支持表单（303 重定向）与 JSON（200/401）双模式。
  - PBKDF2-SHA256（100,000 次迭代）+ 常量时间比对；签发 `mx_share_<shareId>` Cookie，包含 `pwPrefix.exp.hmacSig`（`HttpOnly; Secure; SameSite=Lax; Path=/s/<shareId>/; Max-Age=2592000`）。
  - 更改口令后 `password_hash` 变化导致 `pwPrefix` 立即失效，旧访客浏览器会话瞬间作废。

## 3. 涉及文件
- `worker/src/passwordPage.ts`
- `worker/src/index.ts`
- `worker/src/auth.ts`
- `worker/src/security.ts`
- `tests/worker.test.ts`

## 4. 性能/安全/零限制红线
- 口令页 HTML 中任何位置都不得出现受保护文档的真实 `share.title` 子串。
- 必须携带 `Cache-Control: no-store, no-cache, must-revalidate`、`Cloudflare-CDN-Cache-Control: no-store`、`X-Frame-Options: DENY`、`X-Robots-Tag: noindex, nofollow, noarchive, nosnippet`。
- `Set-Cookie` 严格锁定 `HttpOnly; Secure; SameSite=Lax; Path=/s/<shareId>/`，避免跨分享越权。

## 5. 可追溯验收标准
1. 为标题含敏感词（如 `内部机密-报价方案`）的文档设置口令后，未授权访问 `/s/:id/` 返回 401，响应体中**完全不包含**敏感标题，且 `<meta property="og:title">` 为 `受保护的文档`。
2. 输入正确口令提交后返回 303 并写入合规 `Set-Cookie`，重定向后正常打开文档与静态资源；修改口令后旧 Cookie 立即失效回到 401。
3. 暗色与亮色模式下口令页磨砂卡片、输入框聚焦与错误态展示精致且无 CSP 控制台报错。
