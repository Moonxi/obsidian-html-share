import { PASSWORD_PAGE_CSP } from "./security";

const GENERIC_PROTECTED_TITLE = "受保护的文档";
const GENERIC_PROTECTED_OG_DESC = "此文档受访问口令保护";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Renders the public password gate page (`CLOUD-02`).
 * Privacy invariant: NEVER renders or embeds the document's real `title` in `<title>`,
 * OpenGraph meta tags, headings, or anywhere in the unauthenticated HTML payload.
 */
export function renderPasswordPageResponse(params: {
  shareId: string;
  title?: string;
  errorMessage?: string;
  status?: number;
}): Response {
  const status = params.status ?? 401;
  const actionUrl = `/s/${encodeURIComponent(params.shareId)}/_auth`;
  const errorBlock = params.errorMessage
    ? `<p class="error-hint" role="alert">${escapeHtml(params.errorMessage)}</p>`
    : "";

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow, noarchive, nosnippet" />
  <meta property="og:title" content="${GENERIC_PROTECTED_TITLE}" />
  <meta property="og:description" content="${GENERIC_PROTECTED_OG_DESC}" />
  <meta property="og:type" content="website" />
  <title>${GENERIC_PROTECTED_TITLE}</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #f4f6fa;
      --bg-glow-1: rgba(59, 130, 246, 0.08);
      --bg-glow-2: rgba(99, 102, 241, 0.06);
      --card: rgba(255, 255, 255, 0.78);
      --card-border: rgba(15, 23, 42, 0.08);
      --card-highlight: rgba(255, 255, 255, 0.85);
      --ink: #111827;
      --muted: #6b7280;
      --icon-bg: rgba(37, 99, 235, 0.1);
      --icon-ink: #2563eb;
      --input-bg: rgba(255, 255, 255, 0.88);
      --input-border: rgba(15, 23, 42, 0.13);
      --accent: #2563eb;
      --accent-hover: #1d4ed8;
      --accent-ring: rgba(37, 99, 235, 0.2);
      --err-ink: #dc2626;
      --shadow: 0 20px 44px -16px rgba(15, 23, 42, 0.1), 0 4px 12px -4px rgba(15, 23, 42, 0.05);
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0b0d13;
        --bg-glow-1: rgba(59, 130, 246, 0.14);
        --bg-glow-2: rgba(99, 102, 241, 0.1);
        --card: rgba(22, 26, 36, 0.74);
        --card-border: rgba(255, 255, 255, 0.09);
        --card-highlight: rgba(255, 255, 255, 0.06);
        --ink: #f3f4f6;
        --muted: #9ca3af;
        --icon-bg: rgba(59, 130, 246, 0.16);
        --icon-ink: #60a5fa;
        --input-bg: rgba(13, 16, 23, 0.78);
        --input-border: rgba(255, 255, 255, 0.13);
        --accent: #3b82f6;
        --accent-hover: #2563eb;
        --accent-ring: rgba(59, 130, 246, 0.28);
        --err-ink: #f87171;
        --shadow: 0 24px 52px -16px rgba(0, 0, 0, 0.62), 0 4px 14px -4px rgba(0, 0, 0, 0.36);
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      min-height: 100dvh;
      display: grid;
      place-items: center;
      padding: 1.5rem;
      background-color: var(--bg);
      background-image:
        radial-gradient(36rem 26rem at 25% 18%, var(--bg-glow-1), transparent 70%),
        radial-gradient(34rem 26rem at 78% 82%, var(--bg-glow-2), transparent 72%);
      color: var(--ink);
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .card {
      width: 100%;
      max-width: 22.5rem;
      padding: 2rem 1.75rem 1.75rem;
      background: var(--card);
      backdrop-filter: blur(22px) saturate(160%);
      -webkit-backdrop-filter: blur(22px) saturate(160%);
      border: 1px solid var(--card-border);
      box-shadow: inset 0 1px 0 var(--card-highlight), var(--shadow);
      border-radius: 18px;
      text-align: center;
      transform: translateZ(0);
    }
    .icon-wrap {
      width: 2.75rem;
      height: 2.75rem;
      border-radius: 12px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: var(--icon-bg);
      color: var(--icon-ink);
      margin-bottom: 0.95rem;
    }
    h1 {
      margin: 0 0 1.35rem;
      font-size: 1.125rem;
      font-weight: 600;
      line-height: 1.35;
      letter-spacing: -0.015em;
    }
    form {
      display: grid;
      gap: 0.75rem;
      text-align: left;
    }
    label {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
    }
    input[type="password"] {
      width: 100%;
      height: 2.75rem;
      padding: 0 0.9rem;
      border-radius: 11px;
      border: 1px solid var(--input-border);
      background: var(--input-bg);
      color: var(--ink);
      font-size: 0.9375rem;
      outline: none;
      transition: border-color 140ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 140ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    input[type="password"]::placeholder {
      color: var(--muted);
    }
    input[type="password"]:focus {
      border-color: var(--accent);
      box-shadow: 0 0 0 3.5px var(--accent-ring);
    }
    button {
      width: 100%;
      height: 2.75rem;
      border: 0;
      border-radius: 11px;
      background: var(--accent);
      color: #ffffff;
      font-size: 0.9375rem;
      font-weight: 500;
      letter-spacing: 0.01em;
      cursor: pointer;
      will-change: transform;
      transform: translateZ(0);
      transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1), transform 110ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    button:hover {
      background: var(--accent-hover);
    }
    button:active {
      transform: scale(0.97) translateZ(0);
    }
    .error-hint {
      margin: 0.1rem 0 0.15rem;
      color: var(--err-ink);
      font-size: 0.825rem;
      line-height: 1.45;
      text-align: center;
      animation: shake 240ms cubic-bezier(0.36, 0.07, 0.19, 0.97);
    }
    @keyframes shake {
      0%, 100% { transform: translate3d(0, 0, 0); }
      25% { transform: translate3d(-4px, 0, 0); }
      75% { transform: translate3d(4px, 0, 0); }
    }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        animation: none !important;
        transition: none !important;
      }
      button:active {
        transform: none;
      }
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="icon-wrap" aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
        <rect x="4" y="11" width="16" height="10" rx="2.5"></rect>
        <path d="M8 11V7a4 4 0 0 1 8 0v4"></path>
      </svg>
    </div>
    <h1>${GENERIC_PROTECTED_TITLE}</h1>
    <form method="POST" action="${actionUrl}">
      <label for="share-password">访问口令</label>
      <input id="share-password" name="password" type="password" placeholder="输入访问口令" autocomplete="current-password" required autofocus />
      ${errorBlock}
      <button type="submit">查看文档</button>
    </form>
  </main>
</body>
</html>`;

  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Cloudflare-CDN-Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": PASSWORD_PAGE_CSP,
  });

  return new Response(html, { status, headers });
}
