# SHARE-01：一键分享乐观剪贴板写入与多入口触发

- **所属域**：`SHARE`
- **当前基线状态**：`FAIL`（当前 `main.ts` `publishOrCopyShare()` 首次发布需同步等待 `scheduleSync` 网络返回 1–2 秒后才写入剪贴板，违反 Doherty `<100ms` 铁律）
- **实机验收状态**：`PENDING`

## 1. 目标与 SOTA 对标
- 让用户在任何入口（视图右上角、文件树右键、命令面板）发起分享时，点击后 `<100ms` 内即可直接 `Cmd+V` 粘贴固定链接。
- 对标 Linear / Notion / Figma Share 乐观更新体验：本地先确定性分配 `shareId`、立刻写入剪贴板并触发微拟音与图标高亮，后台静默完成云端同步。

## 2. 精确交互与状态定义
- **触发入口全覆盖**：
  - 视图右上角操作图标：未分享态 `share-2`（点击执行一键分享）；已分享态 `link` + `.is-shared` 高亮（点击打开 `ShareManageModal`）。
  - 文件树右键菜单：未分享显示「分享 HTML 并复制固定链接」「绑定到已有固定链接…」「在外部编辑器中打开」；已分享显示「复制 HTML 固定分享链接」「管理 HTML 分享与固定短链…」「立即重新同步至云端」「绑定到其他已有固定链接…」「撤销 HTML 分享」「在外部编辑器中打开」。
  - 命令面板：`share-or-copy-current-html`、`manage-current-html-share`、`bind-current-html-to-existing-share`、`sync-all-shared-html` 等。
- **乐观首次分享时序（`<100ms` 路径）**：
  1. 校验 `endpointUrl` 与 `apiToken` 已配置（未配置则直接 Notice 并中止）。
  2. 调用 `manifestStore.ensureShareForPath(file.path)` 本地原子生成/认领固定 `shareId`（此时 `pendingSync: true`）。
  3. 立即构造 `publicUrl = provider.buildPublicUrl(entry.shareId)`，**同步/优先写入剪贴板**并触发「复制/发布」微拟音，立即刷新视图右上角图标为已分享态，弹出简短 Notice「已复制固定链接，正在同步…」。
  4. 随后（不阻塞剪贴板）写入 `<meta name="moonxi-share-id">`（若 `embedShareIdInHtml` 开启）并调用 `syncQueue.scheduleSync(entry.shareId, true)`：
     - 成功：播放柔和双音发布落定拟音，弹出「已发布至固定链接」（或跳过冗余弹窗保持克制）。
     - 失败：保持已复制链接有效，自动留在 `pendingSync` 退避队列并弹出简洁失败原因与「恢复联网后自动补推」提示。
- **已分享二次点击**：直接写入剪贴板、播放复制轻叮、弹出「已复制固定链接」；若 `pendingSync === true` 则后台静默触发 `scheduleSync`。

## 3. 涉及文件
- `plugin/src/main.ts`
- `plugin/src/htmlView.ts`
- `plugin/src/microSounds.ts`

## 4. 性能/安全/零限制红线
- 首次点击分享到剪贴板写入完成严格 `<100ms`（绝不 `await` 网络请求后再写剪贴板）。
- 仅在配置完整（`endpointUrl` + `apiToken`）时才分配并复制链接，避免发出无效死链。

## 5. 可追溯验收标准
1. 弱网或模拟 2 秒网络延迟下首次点击分享，`<100ms` 内剪贴板已包含固定分享地址（站点 `https://docs.example.com` 下的 `/s/<id>/` 路径），右上角图标立即高亮。
2. 后台上传完成后远端 `/s/<id>/` 可正常访问；断网时自动进入 `pendingSync` 并在联网后自动补推。
3. 文件树右键菜单与命令面板各入口行为一致且零报错。
