import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import worker, { type Env } from "../worker/src/index";
import { isValidShareId } from "../worker/src/security";
import { CHUNK_SIZE } from "../worker/src/storage";
import { type MockD1Harness, createMockD1 } from "./helpers/mockD1";

const API_TOKEN = "mx_unit_test_admin_secret_token_2026";
const COOKIE_SECRET = "mx_unit_test_cookie_hmac_secret_2026";
const BASE = "https://docs.example.com";

function sha256Hex(bytes: Uint8Array | string): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: `Bearer ${API_TOKEN}`,
    ...extra,
  };
}

function extractCookiePair(setCookieHeader: string | null): string {
  expect(setCookieHeader).not.toBeNull();
  const firstPart = (setCookieHeader ?? "").split(";")[0]?.trim() ?? "";
  expect(firstPart).toContain("=");
  return firstPart;
}

describe("Cloudflare Worker + D1 HTML Share Service", () => {
  let d1: MockD1Harness;
  let env: Env;

  beforeEach(() => {
    d1 = createMockD1();
    env = {
      DB: d1.db,
      API_TOKEN,
      COOKIE_SECRET,
    };
  });

  afterEach(() => {
    d1.close();
  });

  test("serves /robots.txt, /_health, /s/:shareId 302 redirect, and 404 on invalid routes", async () => {
    const robots = await worker.fetch!(new Request(`${BASE}/robots.txt`), env, {} as ExecutionContext);
    expect(robots.status).toBe(200);
    expect(await robots.text()).toBe("User-agent: *\nDisallow: /\n");

    const health = await worker.fetch!(
      new Request(`${BASE}/_health`, { headers: { Origin: "app://obsidian.md" } }),
      env,
      {} as ExecutionContext,
    );
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });
    expect(health.headers.get("Access-Control-Allow-Origin")).toBe("app://obsidian.md");

    const redir = await worker.fetch!(
      new Request(`${BASE}/s/Abcd1234EFGH?view=1`),
      env,
      {} as ExecutionContext,
    );
    expect(redir.status).toBe(302);
    expect(redir.headers.get("Location")).toBe("/s/Abcd1234EFGH/?view=1");
    expect(redir.headers.get("X-Robots-Tag")).toContain("noindex");

    const badShareId = await worker.fetch!(
      new Request(`${BASE}/s/bad!id`),
      env,
      {} as ExecutionContext,
    );
    expect(badShareId.status).toBe(404);

    const missingShare = await worker.fetch!(
      new Request(`${BASE}/s/NonExistentShare123/`),
      env,
      {} as ExecutionContext,
    );
    expect(missingShare.status).toBe(404);
    expect(missingShare.headers.get("X-Robots-Tag")).toContain("noindex");
  });

  test("enforces constant-time Bearer API_TOKEN authentication and Obsidian CORS preflight on /_api/*", async () => {
    const preflight = await worker.fetch!(
      new Request(`${BASE}/_api/shares/ShareAbc1234`, {
        method: "OPTIONS",
        headers: { Origin: "obsidian://obsidian.md" },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe("obsidian://obsidian.md");
    expect(preflight.headers.get("Access-Control-Allow-Methods")).toContain("PUT");

    const noAuth = await worker.fetch!(
      new Request(`${BASE}/_api/shares/ShareAbc1234`, {
        method: "PUT",
        body: "<h1>Hello</h1>",
      }),
      env,
      {} as ExecutionContext,
    );
    expect(noAuth.status).toBe(401);

    const wrongToken = await worker.fetch!(
      new Request(`${BASE}/_api/shares/ShareAbc1234`, {
        method: "PUT",
        headers: { Authorization: "Bearer wrong_token_value" },
        body: "<h1>Hello</h1>",
      }),
      env,
      {} as ExecutionContext,
    );
    expect(wrongToken.status).toBe(401);
  });

  test("supports direct multi-chunk PUT, strong-consistency readback, security headers, ETag 304, and old-version chunk cleanup", async () => {
    const shareId = "DocMultiChunk001";
    // Build ~1.2 MB HTML payload (spans 3 x 512KB D1 chunks)
    const repeatedBlock = "<section><p>实验记录强一致分片测试数据行 0123456789ABCDEF</p></section>\n";
    const bigBody = `<!DOCTYPE html><html><head><title>大文档直传</title></head><body>${repeatedBlock.repeat(18_000)}</body></html>`;
    const v1Bytes = new TextEncoder().encode(bigBody);
    expect(v1Bytes.byteLength).toBeGreaterThan(CHUNK_SIZE * 2);

    const putV1 = await worker.fetch!(
      new Request(`${BASE}/_api/shares/${shareId}`, {
        method: "PUT",
        headers: authHeaders({
          "X-Share-Title": encodeURIComponent("大文档直传"),
          "Content-Type": "text/html; charset=utf-8",
        }),
        body: v1Bytes,
      }),
      env,
      {} as ExecutionContext,
    );
    expect(putV1.status).toBe(200);
    const v1Json = (await putV1.json()) as {
      ok: boolean;
      url: string;
      etag: string;
      version: number;
      byteSize: number;
      chunkCount: number;
      hasPassword: boolean;
    };
    expect(v1Json.ok).toBe(true);
    expect(v1Json.url).toBe(`${BASE}/s/${shareId}/`);
    expect(v1Json.version).toBe(1);
    expect(v1Json.byteSize).toBe(v1Bytes.byteLength);
    expect(v1Json.chunkCount).toBe(Math.ceil(v1Bytes.byteLength / CHUNK_SIZE));
    expect(v1Json.etag).toBe(sha256Hex(v1Bytes));
    expect(v1Json.hasPassword).toBe(false);

    // Public GET immediately returns assembled HTML with all required security & anti-cache headers
    const getV1 = await worker.fetch!(
      new Request(`${BASE}/s/${shareId}/`),
      env,
      {} as ExecutionContext,
    );
    const expectedV1ResponseEtag = `"${sha256Hex(`${v1Json.etag}\0大文档直传`)}"`;
    expect(getV1.status).toBe(200);
    expect(getV1.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(getV1.headers.get("Cache-Control")).toBe("no-cache, must-revalidate");
    expect(getV1.headers.get("Cloudflare-CDN-Cache-Control")).toBe("no-store");
    expect(getV1.headers.get("ETag")).toBe(expectedV1ResponseEtag);
    expect(getV1.headers.get("Last-Modified")).toBeTruthy();
    expect(getV1.headers.get("X-Robots-Tag")).toBe("noindex, nofollow, noarchive, nosnippet");
    expect(getV1.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(getV1.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(getV1.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
    const csp = getV1.headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain("default-src 'self' data: blob:;");
    expect(csp).toContain("script-src 'self' 'unsafe-inline';");
    expect(csp).toContain("frame-ancestors 'self';");

    const fetchedBytes = new Uint8Array(await getV1.arrayBuffer());
    const fetchedText = new TextDecoder().decode(fetchedBytes);
    expect(fetchedText).toContain('<meta property="og:title" content="大文档直传">');
    expect(fetchedText).toContain('<meta property="og:type" content="article">');
    expect(fetchedText).toContain(repeatedBlock);

    // HEAD request returns metadata headers matching injected Content-Length without body
    const headV1 = await worker.fetch!(
      new Request(`${BASE}/s/${shareId}/`, { method: "HEAD" }),
      env,
      {} as ExecutionContext,
    );
    expect(headV1.status).toBe(200);
    expect(headV1.headers.get("Content-Length")).toBe(String(fetchedBytes.byteLength));
    expect((await headV1.arrayBuffer()).byteLength).toBe(0);

    // ETag If-None-Match hits 304 Not Modified
    const notModified = await worker.fetch!(
      new Request(`${BASE}/s/${shareId}/`, {
        headers: { "If-None-Match": expectedV1ResponseEtag },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get("Cache-Control")).toBe("no-cache, must-revalidate");

    // Update to v2 and verify v1 chunks are purged from D1
    const v2Html = "<!DOCTYPE html><html><body><h1>Version 2 Short Update</h1></body></html>";
    const putV2 = await worker.fetch!(
      new Request(`${BASE}/_api/shares/${shareId}`, {
        method: "PUT",
        headers: authHeaders(),
        body: v2Html,
      }),
      env,
      {} as ExecutionContext,
    );
    expect(putV2.status).toBe(200);
    const v2Json = (await putV2.json()) as { version: number; etag: string };
    expect(v2Json.version).toBe(2);

    const getV2 = await worker.fetch!(
      new Request(`${BASE}/s/${shareId}/`, {
        headers: { "If-None-Match": expectedV1ResponseEtag },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(getV2.status).toBe(200);
    expect(await getV2.text()).toBe(v2Html);

    const staleChunks = d1.sqlite
      .query(`SELECT COUNT(*) AS cnt FROM share_chunks WHERE share_id = ?1 AND version < 2`)
      .get(shareId) as { cnt: number };
    expect(staleChunks.cnt).toBe(0);
  });

  test("supports arbitrary-size chunked upload (init -> chunk -> commit) with atomic active_version switch and integrity validation", async () => {
    const shareId = "LargeChunkedDoc99";

    // Seed version 1 first
    const v1Text = "<html><body>v1 stable baseline</body></html>";
    await worker.fetch!(
      new Request(`${BASE}/_api/shares/${shareId}`, {
        method: "PUT",
        headers: authHeaders({ "X-Share-Title": encodeURIComponent("Baseline V1") }),
        body: v1Text,
      }),
      env,
      {} as ExecutionContext,
    );

    // Prepare a 2.35 MB payload (5 chunks of 512 KB) for version 2
    const totalSize = 2_350_000;
    const largePayload = new Uint8Array(totalSize);
    for (let i = 0; i < totalSize; i++) {
      largePayload[i] = 65 + (i % 26);
    }
    const expectedEtag = sha256Hex(largePayload);

    // 1. upload/init
    const initResp = await worker.fetch!(
      new Request(`${BASE}/_api/shares/${shareId}/upload/init`, {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ title: "2.35MB 大文档" }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(initResp.status).toBe(200);
    const initJson = (await initResp.json()) as { version: number; chunkSize: number };
    expect(initJson.version).toBe(2);
    expect(initJson.chunkSize).toBe(CHUNK_SIZE);

    // 2. Upload chunks 0..4; verify before commit that public readers STILL atomically get v1!
    let chunkCount = 0;
    for (let offset = 0; offset < largePayload.byteLength; offset += CHUNK_SIZE) {
      const slice = largePayload.subarray(
        offset,
        Math.min(offset + CHUNK_SIZE, largePayload.byteLength),
      );
      const chunkResp = await worker.fetch!(
        new Request(
          `${BASE}/_api/shares/${shareId}/upload/chunk?version=${initJson.version}&index=${chunkCount}`,
          {
            method: "PUT",
            headers: authHeaders({ "Content-Type": "application/octet-stream" }),
            body: slice,
          },
        ),
        env,
        {} as ExecutionContext,
      );
      expect(chunkResp.status).toBe(200);
      chunkCount++;

      if (chunkCount === 2) {
        const midRead = await worker.fetch!(
          new Request(`${BASE}/s/${shareId}/`),
          env,
          {} as ExecutionContext,
        );
        expect(midRead.status).toBe(200);
        expect(await midRead.text()).toBe(v1Text);
      }
    }
    expect(chunkCount).toBe(5);

    // 3. Integrity check: wrong ETag on commit is rejected and leaves v1 untouched
    const badCommit = await worker.fetch!(
      new Request(`${BASE}/_api/shares/${shareId}/upload/commit`, {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          version: initJson.version,
          chunkCount,
          byteSize: totalSize,
          etag: "0000000000000000000000000000000000000000000000000000000000000000",
        }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(badCommit.status).toBe(400);

    const stillV1 = await worker.fetch!(
      new Request(`${BASE}/s/${shareId}/`),
      env,
      {} as ExecutionContext,
    );
    expect(await stillV1.text()).toBe(v1Text);

    // 4. Valid commit atomically flips active_version -> 2 and cleans up v1 chunks
    const goodCommit = await worker.fetch!(
      new Request(`${BASE}/_api/shares/${shareId}/upload/commit`, {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          version: initJson.version,
          chunkCount,
          byteSize: totalSize,
          etag: expectedEtag,
          title: "2.35MB 大文档",
        }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(goodCommit.status).toBe(200);

    const readV2 = await worker.fetch!(
      new Request(`${BASE}/s/${shareId}/`),
      env,
      {} as ExecutionContext,
    );
    expect(readV2.status).toBe(200);
    const readBytes = new Uint8Array(await readV2.arrayBuffer());
    expect(readBytes.byteLength).toBe(totalSize);
    expect(sha256Hex(readBytes)).toBe(expectedEtag);

    const remainingOld = d1.sqlite
      .query(`SELECT COUNT(*) AS cnt FROM share_chunks WHERE share_id = ?1 AND version < 2`)
      .get(shareId) as { cnt: number };
    expect(remainingOld.cnt).toBe(0);
  });

  test("enforces password protection before ETag 304, guards sub-assets, isolates cookies across shares, and invalidates cookies on password change", async () => {
    const shareA = "ProtectedShareAA";
    const shareB = "ProtectedShareBB";
    const secretHtmlA = "<!DOCTYPE html><html><body>SECRET_CONFIDENTIAL_CONTENT_A</body></html>";
    const secretHtmlB = "<!DOCTYPE html><html><body>SECRET_CONFIDENTIAL_CONTENT_B</body></html>";
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);

    // Publish Share A & Share B with the exact same initial password to verify per-share Cookie isolation
    const putA = await worker.fetch!(
      new Request(`${BASE}/_api/shares/${shareA}`, {
        method: "PUT",
        headers: authHeaders({
          "X-Share-Title": encodeURIComponent("机密方案 A"),
          "X-Share-Password-Action": "set",
          "X-Share-Password": encodeURIComponent("pass-2026-alpha"),
        }),
        body: secretHtmlA,
      }),
      env,
      {} as ExecutionContext,
    );
    expect(putA.status).toBe(200);
    const putAJson = (await putA.json()) as { etag: string; hasPassword: boolean };
    expect(putAJson.hasPassword).toBe(true);

    await worker.fetch!(
      new Request(`${BASE}/_api/shares/${shareA}/assets/images/diagram.png`, {
        method: "PUT",
        headers: authHeaders({ "Content-Type": "image/png" }),
        body: pngBytes,
      }),
      env,
      {} as ExecutionContext,
    );

    await worker.fetch!(
      new Request(`${BASE}/_api/shares/${shareB}`, {
        method: "PUT",
        headers: authHeaders({
          "X-Share-Title": encodeURIComponent("机密方案 B"),
          "X-Share-Password-Action": "set",
          "X-Share-Password": encodeURIComponent("pass-2026-alpha"),
        }),
        body: secretHtmlB,
      }),
      env,
      {} as ExecutionContext,
    );

    // 1. Unauthenticated request WITH matching If-None-Match MUST NEVER return 304 or leak HTML
    const unauthWithEtag = await worker.fetch!(
      new Request(`${BASE}/s/${shareA}/`, {
        headers: { "If-None-Match": `"${putAJson.etag}"` },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(unauthWithEtag.status).toBe(401);
    expect(unauthWithEtag.headers.get("Cache-Control")).toBe("no-store");
    expect(unauthWithEtag.headers.get("X-Robots-Tag")).toBe("noindex, nofollow, noarchive, nosnippet");
    const promptHtml = await unauthWithEtag.text();
    expect(promptHtml).toContain("<title>受保护的文档</title>");
    expect(promptHtml).toContain('<meta property="og:title" content="受保护的文档" />');
    expect(promptHtml).toContain('<meta property="og:description" content="此文档受访问口令保护" />');
    expect(promptHtml).toContain("查看文档");
    expect(promptHtml).not.toContain("机密方案 A");
    expect(promptHtml).not.toContain("SECRET_CONFIDENTIAL_CONTENT_A");

    // 2. Unauthenticated sub-asset request is also blocked with 401
    const unauthAsset = await worker.fetch!(
      new Request(`${BASE}/s/${shareA}/images/diagram.png`),
      env,
      {} as ExecutionContext,
    );
    expect(unauthAsset.status).toBe(401);

    // 3. Wrong password returns 401
    const badAuthJson = await worker.fetch!(
      new Request(`${BASE}/s/${shareA}/_auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "wrong-password" }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(badAuthJson.status).toBe(401);
    expect(await badAuthJson.json()).toEqual({ ok: false, error: "访问口令不正确" });

    // 4. Correct form submission issues HttpOnly Scoped Set-Cookie and 303 redirect
    const form = new URLSearchParams({ password: "pass-2026-alpha" });
    const goodAuthForm = await worker.fetch!(
      new Request(`${BASE}/s/${shareA}/_auth`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(goodAuthForm.status).toBe(303);
    expect(goodAuthForm.headers.get("Location")).toBe(`/s/${shareA}/`);
    const rawSetCookie = goodAuthForm.headers.get("Set-Cookie");
    expect(rawSetCookie).toContain(`mx_share_${shareA}=`);
    expect(rawSetCookie).toContain(`Path=/s/${shareA}/`);
    expect(rawSetCookie).toContain("HttpOnly");
    const cookiePairA = extractCookiePair(rawSetCookie);

    // 5. Authenticated access to Share A HTML + sub-asset + ETag 304 succeeds
    const authedGetA = await worker.fetch!(
      new Request(`${BASE}/s/${shareA}/`, {
        headers: { Cookie: cookiePairA },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(authedGetA.status).toBe(200);
    expect(await authedGetA.text()).toBe(secretHtmlA);

    const authed304A = await worker.fetch!(
      new Request(`${BASE}/s/${shareA}/`, {
        headers: {
          Cookie: cookiePairA,
          "If-None-Match": `"${putAJson.etag}"`,
        },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(authed304A.status).toBe(304);

    const authedAsset = await worker.fetch!(
      new Request(`${BASE}/s/${shareA}/images/diagram.png`, {
        headers: { Cookie: cookiePairA },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(authedAsset.status).toBe(200);
    expect(authedAsset.headers.get("Content-Type")).toBe("image/png");
    expect(new Uint8Array(await authedAsset.arrayBuffer())).toEqual(pngBytes);

    // 6. Cookie isolation: Share A's cookie cannot unlock Share B even if named or grafted
    const crossShareAttempt = await worker.fetch!(
      new Request(`${BASE}/s/${shareB}/`, {
        headers: {
          Cookie: `${cookiePairA}; mx_share_${shareB}=${cookiePairA.split("=")[1]}`,
        },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(crossShareAttempt.status).toBe(401);
    expect(await crossShareAttempt.text()).not.toContain("SECRET_CONFIDENTIAL_CONTENT_B");

    // 7. Changing Share A's password via PATCH /meta immediately invalidates old cookie!
    const rotateResp = await worker.fetch!(
      new Request(`${BASE}/_api/shares/${shareA}/meta`, {
        method: "PATCH",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ password: "new-rotated-pass-999" }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(rotateResp.status).toBe(200);

    const afterRotateWithOldCookie = await worker.fetch!(
      new Request(`${BASE}/s/${shareA}/`, {
        headers: { Cookie: cookiePairA },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(afterRotateWithOldCookie.status).toBe(401);

    // 8. Clearing Share A's password (`password: null`) opens public access immediately
    const clearResp = await worker.fetch!(
      new Request(`${BASE}/_api/shares/${shareA}/meta`, {
        method: "PATCH",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ password: null }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(clearResp.status).toBe(200);
    const clearJson = (await clearResp.json()) as { hasPassword: boolean };
    expect(clearJson.hasPassword).toBe(false);

    const publicNow = await worker.fetch!(
      new Request(`${BASE}/s/${shareA}/`),
      env,
      {} as ExecutionContext,
    );
    expect(publicNow.status).toBe(200);
    expect(await publicNow.text()).toBe(secretHtmlA);
  });

  test("blocks path traversal, hidden files, and forbidden extensions (.md/.html/.htm) while serving whitelisted static assets", async () => {
    const shareId = "AssetSecurityTest1";
    await worker.fetch!(
      new Request(`${BASE}/_api/shares/${shareId}`, {
        method: "PUT",
        headers: authHeaders(),
        body: "<html><body>Asset Test</body></html>",
      }),
      env,
      {} as ExecutionContext,
    );

    const forbiddenPaths = [
      "../secret.png",
      "%2e%2e%2fsecret.png",
      "images/../../etc/passwd.png",
      ".obsidian/workspace.json",
      "assets/.hidden/icon.png",
      "notes/private-note.md",
      "sub/nested.html",
      "sub/nested.htm",
      "scripts/shell.sh",
      "archive.zip",
    ];

    for (const badPath of forbiddenPaths) {
      const putBad = await worker.fetch!(
        new Request(`${BASE}/_api/shares/${shareId}/assets/${badPath}`, {
          method: "PUT",
          headers: authHeaders(),
          body: "forbidden",
        }),
        env,
        {} as ExecutionContext,
      );
      expect([400, 404]).toContain(putBad.status);

      const getBad = await worker.fetch!(
        new Request(`${BASE}/s/${shareId}/${badPath}`),
        env,
        {} as ExecutionContext,
      );
      expect(getBad.status).toBe(404);
    }

    // Valid SVG asset upload, GET, ETag 304, status listing, and DELETE
    const svgContent = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>';
    const putSvg = await worker.fetch!(
      new Request(`${BASE}/_api/shares/${shareId}/assets/charts/arch.svg`, {
        method: "PUT",
        headers: authHeaders(),
        body: svgContent,
      }),
      env,
      {} as ExecutionContext,
    );
    expect(putSvg.status).toBe(200);
    const svgMeta = (await putSvg.json()) as { etag: string };

    const getSvg = await worker.fetch!(
      new Request(`${BASE}/s/${shareId}/charts/arch.svg`),
      env,
      {} as ExecutionContext,
    );
    expect(getSvg.status).toBe(200);
    expect(getSvg.headers.get("Content-Type")).toBe("image/svg+xml");
    expect(getSvg.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await getSvg.text()).toBe(svgContent);

    const svg304 = await worker.fetch!(
      new Request(`${BASE}/s/${shareId}/charts/arch.svg`, {
        headers: { "If-None-Match": `"${svgMeta.etag}"` },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(svg304.status).toBe(304);

    // Status endpoint lists active share and assets
    const statusResp = await worker.fetch!(
      new Request(`${BASE}/_api/shares/${shareId}/status`, {
        headers: authHeaders(),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(statusResp.status).toBe(200);
    const statusJson = (await statusResp.json()) as {
      active: boolean;
      assets: Array<{ path: string; etag: string }>;
    };
    expect(statusJson.active).toBe(true);
    expect(statusJson.assets).toEqual([{ path: "charts/arch.svg", etag: svgMeta.etag }]);

    // Delete individual asset
    const delAsset = await worker.fetch!(
      new Request(`${BASE}/_api/shares/${shareId}/assets/charts/arch.svg`, {
        method: "DELETE",
        headers: authHeaders(),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(delAsset.status).toBe(200);

    const afterDelAsset = await worker.fetch!(
      new Request(`${BASE}/s/${shareId}/charts/arch.svg`),
      env,
      {} as ExecutionContext,
    );
    expect(afterDelAsset.status).toBe(404);
  });

  test("completely revokes and deletes all rows across shares, share_assets, and share_chunks on DELETE /_api/shares/:shareId", async () => {
    const shareId = "RevokeFullCleanup1";
    await worker.fetch!(
      new Request(`${BASE}/_api/shares/${shareId}`, {
        method: "PUT",
        headers: authHeaders(),
        body: "<html><body>To be revoked</body></html>",
      }),
      env,
      {} as ExecutionContext,
    );
    await worker.fetch!(
      new Request(`${BASE}/_api/shares/${shareId}/assets/styles/app.css`, {
        method: "PUT",
        headers: authHeaders(),
        body: "body { color: #111; }",
      }),
      env,
      {} as ExecutionContext,
    );

    const revokeResp = await worker.fetch!(
      new Request(`${BASE}/_api/shares/${shareId}`, {
        method: "DELETE",
        headers: authHeaders(),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(revokeResp.status).toBe(200);

    // Public endpoints immediately return 404
    const getHtml = await worker.fetch!(
      new Request(`${BASE}/s/${shareId}/`),
      env,
      {} as ExecutionContext,
    );
    expect(getHtml.status).toBe(404);

    const getCss = await worker.fetch!(
      new Request(`${BASE}/s/${shareId}/styles/app.css`),
      env,
      {} as ExecutionContext,
    );
    expect(getCss.status).toBe(404);

    // Zero leftover rows in SQLite tables
    const shareCount = d1.sqlite
      .query(`SELECT COUNT(*) AS c FROM shares WHERE share_id = ?1`)
      .get(shareId) as { c: number };
    const assetCount = d1.sqlite
      .query(`SELECT COUNT(*) AS c FROM share_assets WHERE share_id = ?1`)
      .get(shareId) as { c: number };
    const chunkCount = d1.sqlite
      .query(`SELECT COUNT(*) AS c FROM share_chunks WHERE share_id = ?1`)
      .get(shareId) as { c: number };

    expect(shareCount.c).toBe(0);
    expect(assetCount.c).toBe(0);
    expect(chunkCount.c).toBe(0);
  });

  test("validates 3-64 char custom slugs & reserved words, migrates via rename-id with 302 alias redirects, manages explicit aliases with cycle protection, lists shares, and cleans aliases on delete", async () => {
    // 1. Custom short slug validation & reserved word blocking
    expect(isValidShareId("guide-v1")).toBe(true);
    expect(isValidShareId("release-plan")).toBe(true);
    expect(isValidShareId("abc")).toBe(true);
    expect(isValidShareId("legacyShareId0001")).toBe(true);
    expect(isValidShareId("a".repeat(64))).toBe(true);

    expect(isValidShareId("ab")).toBe(false);
    expect(isValidShareId("a".repeat(65))).toBe(false);
    expect(isValidShareId("-guide")).toBe(false);
    expect(isValidShareId("_auth")).toBe(false);
    expect(isValidShareId("_api")).toBe(false);
    expect(isValidShareId("_health")).toBe(false);
    expect(isValidShareId("robots.txt")).toBe(false);

    // 2. Publish initial random shareId with multi-chunk HTML, sub-asset, and password
    const oldId = "legacyShareId0001";
    const customSlug = "guide-v1";
    const htmlBody = `<!DOCTYPE html><html><head><title>架构设计指南</title></head><body>${"<p>分布式同步架构与静态资源完整性校验指南段落</p>\n".repeat(12_000)}</body></html>`;
    const htmlBytes = new TextEncoder().encode(htmlBody);
    expect(htmlBytes.byteLength).toBeGreaterThan(CHUNK_SIZE);
    const imgBytes = new Uint8Array([137, 80, 78, 71, 9, 8, 7, 6]);

    const putInitial = await worker.fetch!(
      new Request(`${BASE}/_api/shares/${oldId}`, {
        method: "PUT",
        headers: authHeaders({
          "X-Share-Title": encodeURIComponent("架构设计指南 V1"),
          "X-Share-Password-Action": "set",
          "X-Share-Password": encodeURIComponent("guide-access-2026"),
        }),
        body: htmlBytes,
      }),
      env,
      {} as ExecutionContext,
    );
    expect(putInitial.status).toBe(200);

    const putImg = await worker.fetch!(
      new Request(`${BASE}/_api/shares/${oldId}/assets/images/flow.png`, {
        method: "PUT",
        headers: authHeaders({ "Content-Type": "image/png" }),
        body: imgBytes,
      }),
      env,
      {} as ExecutionContext,
    );
    expect(putImg.status).toBe(200);

    // 3. POST /_api/shares/:id/rename-id migrates HTML, chunks, assets, and password while creating 302 alias
    const renameResp = await worker.fetch!(
      new Request(`${BASE}/_api/shares/${oldId}/rename-id`, {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ newShareId: customSlug, keepOldAlias: true }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(renameResp.status).toBe(200);
    const renameJson = (await renameResp.json()) as {
      ok: boolean;
      oldShareId: string;
      shareId: string;
      url: string;
      aliasCreated: boolean;
    };
    expect(renameJson.ok).toBe(true);
    expect(renameJson.oldShareId).toBe(oldId);
    expect(renameJson.shareId).toBe(customSlug);
    expect(renameJson.url).toBe(`${BASE}/s/${customSlug}/`);
    expect(renameJson.aliasCreated).toBe(true);

    // Old link GET /s/:oldId, /s/:oldId/, and sub-asset /s/:oldId/images/flow.png all 302 redirect to new slug
    const oldRootNoSlash = await worker.fetch!(
      new Request(`${BASE}/s/${oldId}?from=chat`),
      env,
      {} as ExecutionContext,
    );
    expect(oldRootNoSlash.status).toBe(302);
    expect(oldRootNoSlash.headers.get("Location")).toBe(`/s/${customSlug}/?from=chat`);
    expect(oldRootNoSlash.headers.get("Cache-Control")).toBe("no-store");
    expect(oldRootNoSlash.headers.get("Cloudflare-CDN-Cache-Control")).toBe("no-store");

    const oldRootSlash = await worker.fetch!(
      new Request(`${BASE}/s/${oldId}/`),
      env,
      {} as ExecutionContext,
    );
    expect(oldRootSlash.status).toBe(302);
    expect(oldRootSlash.headers.get("Location")).toBe(`/s/${customSlug}/`);
    expect(oldRootSlash.headers.get("X-Robots-Tag")).toContain("noindex");

    const oldAssetRedir = await worker.fetch!(
      new Request(`${BASE}/s/${oldId}/images/flow.png?v=2`),
      env,
      {} as ExecutionContext,
    );
    expect(oldAssetRedir.status).toBe(302);
    expect(oldAssetRedir.headers.get("Location")).toBe(`/s/${customSlug}/images/flow.png?v=2`);

    // Password, HTML chunks, and sub-assets are intact on the new custom slug
    const unauthNew = await worker.fetch!(
      new Request(`${BASE}/s/${customSlug}/`),
      env,
      {} as ExecutionContext,
    );
    expect(unauthNew.status).toBe(401);

    const authNew = await worker.fetch!(
      new Request(`${BASE}/s/${customSlug}/_auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "guide-access-2026" }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(authNew.status).toBe(200);
    const cookieNew = extractCookiePair(authNew.headers.get("Set-Cookie"));

    const getNewHtml = await worker.fetch!(
      new Request(`${BASE}/s/${customSlug}/`, { headers: { Cookie: cookieNew } }),
      env,
      {} as ExecutionContext,
    );
    expect(getNewHtml.status).toBe(200);
    expect(sha256Hex(new Uint8Array(await getNewHtml.arrayBuffer()))).toBe(sha256Hex(htmlBytes));

    const getNewImg = await worker.fetch!(
      new Request(`${BASE}/s/${customSlug}/images/flow.png`, { headers: { Cookie: cookieNew } }),
      env,
      {} as ExecutionContext,
    );
    expect(getNewImg.status).toBe(200);
    expect(new Uint8Array(await getNewImg.arrayBuffer())).toEqual(imgBytes);

    // 4. PUT /_api/aliases/:aliasId explicit alias creation, conflict & cycle guards, and DELETE alias
    const otherSlug = "release-plan";
    await worker.fetch!(
      new Request(`${BASE}/_api/shares/${otherSlug}`, {
        method: "PUT",
        headers: authHeaders({ "X-Share-Title": encodeURIComponent("季度发布计划") }),
        body: "<html><body>Release Plan Content</body></html>",
      }),
      env,
      {} as ExecutionContext,
    );

    // Renaming guide-v1 to an already active shareId release-plan returns 409 Conflict
    const conflictRename = await worker.fetch!(
      new Request(`${BASE}/_api/shares/${customSlug}/rename-id`, {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ newShareId: otherSlug }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(conflictRename.status).toBe(409);

    // Explicit alias `legacyAliasId0002` -> `release-plan`
    const putAlias = await worker.fetch!(
      new Request(`${BASE}/_api/aliases/legacyAliasId0002`, {
        method: "PUT",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ targetShareId: otherSlug }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(putAlias.status).toBe(200);

    const aliasVisit = await worker.fetch!(
      new Request(`${BASE}/s/legacyAliasId0002/`),
      env,
      {} as ExecutionContext,
    );
    expect(aliasVisit.status).toBe(302);
    expect(aliasVisit.headers.get("Location")).toBe(`/s/${otherSlug}/`);

    // Self-alias and active-share-collision alias are rejected
    const selfAlias = await worker.fetch!(
      new Request(`${BASE}/_api/aliases/${otherSlug}`, {
        method: "PUT",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ targetShareId: otherSlug }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(selfAlias.status).toBe(400);

    const activeCollisionAlias = await worker.fetch!(
      new Request(`${BASE}/_api/aliases/${customSlug}`, {
        method: "PUT",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ targetShareId: otherSlug }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(activeCollisionAlias.status).toBe(409);

    // Chain depth > 5 hops or corrupt DB cycle never loops infinitely (returns 404 safely)
    d1.sqlite.run(
      `INSERT INTO share_aliases (alias_id, target_share_id, created_at) VALUES ('cycleA', 'cycleB', '2026-12-23T00:00:00Z'), ('cycleB', 'cycleA', '2026-12-23T00:00:00Z')`,
    );
    const cycleVisit = await worker.fetch!(
      new Request(`${BASE}/s/cycleA/`),
      env,
      {} as ExecutionContext,
    );
    expect(cycleVisit.status).toBe(404);
    d1.sqlite.run(`DELETE FROM share_aliases WHERE alias_id IN ('cycleA', 'cycleB')`);

    // 5. GET /_api/shares lists all active shares with their aliases
    const listResp = await worker.fetch!(
      new Request(`${BASE}/_api/shares`, { headers: authHeaders() }),
      env,
      {} as ExecutionContext,
    );
    expect(listResp.status).toBe(200);
    const listJson = (await listResp.json()) as {
      ok: boolean;
      shares: Array<{ shareId: string; title: string; hasPassword: boolean; aliases: string[] }>;
    };
    expect(listJson.ok).toBe(true);
    const listedGuide = listJson.shares.find((s) => s.shareId === customSlug);
    const listedRelease = listJson.shares.find((s) => s.shareId === otherSlug);
    expect(listedGuide?.hasPassword).toBe(true);
    expect(listedGuide?.aliases).toEqual([oldId]);
    expect(listedRelease?.aliases).toEqual(["legacyAliasId0002"]);

    // DELETE /_api/aliases/:aliasId removes single alias
    const delSingleAlias = await worker.fetch!(
      new Request(`${BASE}/_api/aliases/legacyAliasId0002`, {
        method: "DELETE",
        headers: authHeaders(),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(delSingleAlias.status).toBe(200);
    const afterDelAlias = await worker.fetch!(
      new Request(`${BASE}/s/legacyAliasId0002/`),
      env,
      {} as ExecutionContext,
    );
    expect(afterDelAlias.status).toBe(404);

    // 6. DELETE /_api/shares/:id also cleans up associated share_aliases
    const delGuide = await worker.fetch!(
      new Request(`${BASE}/_api/shares/${customSlug}`, {
        method: "DELETE",
        headers: authHeaders(),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(delGuide.status).toBe(200);

    const oldAliasAfterRevoke = await worker.fetch!(
      new Request(`${BASE}/s/${oldId}/`),
      env,
      {} as ExecutionContext,
    );
    expect(oldAliasAfterRevoke.status).toBe(404);

    const aliasRowsLeft = d1.sqlite
      .query(`SELECT COUNT(*) AS c FROM share_aliases WHERE target_share_id = ?1 OR alias_id = ?1`)
      .get(customSlug) as { c: number };
    expect(aliasRowsLeft.c).toBe(0);
  });

  test("CLOUD-01 & CLOUD-02: injects gentle OpenGraph preview on public HTML, preserves custom og:title byte-for-byte, hides sensitive titles on password gate, and returns aliases in status API", async () => {
    // 1. Public HTML without og:title gets escaped og:title & og:type="article" without changing D1 ETag
    const pubId = "PublicOgPreview01";
    const pubTitle = 'Q4 核心路线图 & "Alpha" <评审>';
    const rawPublicHtml =
      "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>Roadmap</title></head><body><h1>Public</h1></body></html>";
    const rawPublicBytes = new TextEncoder().encode(rawPublicHtml);

    const putPub = await worker.fetch!(
      new Request(`${BASE}/_api/shares/${pubId}`, {
        method: "PUT",
        headers: authHeaders({ "X-Share-Title": encodeURIComponent(pubTitle) }),
        body: rawPublicBytes,
      }),
      env,
      {} as ExecutionContext,
    );
    expect(putPub.status).toBe(200);
    const putPubJson = (await putPub.json()) as { etag: string };
    expect(putPubJson.etag).toBe(sha256Hex(rawPublicBytes));

    const getPub = await worker.fetch!(
      new Request(`${BASE}/s/${pubId}/`),
      env,
      {} as ExecutionContext,
    );
    const expectedPubEtag = `"${sha256Hex(`${putPubJson.etag}\0${pubTitle.trim()}`)}"`;
    expect(getPub.status).toBe(200);
    expect(getPub.headers.get("ETag")).toBe(expectedPubEtag);
    const getPubHtml = await getPub.text();
    expect(getPubHtml).toContain(
      '<meta property="og:title" content="Q4 核心路线图 &amp; &quot;Alpha&quot; &lt;评审&gt;">',
    );
    expect(getPubHtml).toContain('<meta property="og:type" content="article">');

    // Response ETag 304 matches derived public OG ETag
    const pub304 = await worker.fetch!(
      new Request(`${BASE}/s/${pubId}/`, {
        headers: { "If-None-Match": expectedPubEtag },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(pub304.status).toBe(304);

    // 2. Public HTML that ALREADY defines property="og:title" is returned 100% byte-for-byte untouched
    const customOgId = "CustomOgPreserved1";
    const customOgHtml =
      '<!DOCTYPE html><html><head><meta property="og:title" content="Author Custom Card"><title>Doc</title></head><body>Custom</body></html>';
    const customOgBytes = new TextEncoder().encode(customOgHtml);

    await worker.fetch!(
      new Request(`${BASE}/_api/shares/${customOgId}`, {
        method: "PUT",
        headers: authHeaders({ "X-Share-Title": encodeURIComponent("Should Not Override") }),
        body: customOgBytes,
      }),
      env,
      {} as ExecutionContext,
    );

    const getCustomOg = await worker.fetch!(
      new Request(`${BASE}/s/${customOgId}/`),
      env,
      {} as ExecutionContext,
    );
    expect(getCustomOg.status).toBe(200);
    const receivedCustomBytes = new Uint8Array(await getCustomOg.arrayBuffer());
    expect(receivedCustomBytes).toEqual(customOgBytes);

    // 3. Password-protected HTML NEVER leaks sensitive share.title on initial 401 gate OR wrong-password form retry
    const secretId = "ConfidentialQuote9";
    const sensitiveTitle = "绝密-2026客户底价清单-勿外传";
    await worker.fetch!(
      new Request(`${BASE}/_api/shares/${secretId}`, {
        method: "PUT",
        headers: authHeaders({
          "X-Share-Title": encodeURIComponent(sensitiveTitle),
          "X-Share-Password-Action": "set",
          "X-Share-Password": encodeURIComponent("top-secret-88"),
        }),
        body: "<!DOCTYPE html><html><head><title>Secret</title></head><body>Top Secret</body></html>",
      }),
      env,
      {} as ExecutionContext,
    );

    const gate401 = await worker.fetch!(
      new Request(`${BASE}/s/${secretId}/`),
      env,
      {} as ExecutionContext,
    );
    expect(gate401.status).toBe(401);
    const gate401Text = await gate401.text();
    expect(gate401Text).not.toContain(sensitiveTitle);
    expect(gate401Text).not.toContain("客户底价");
    expect(gate401Text).toContain("<title>受保护的文档</title>");
    expect(gate401Text).toContain('<meta property="og:title" content="受保护的文档" />');
    expect(gate401Text).toContain('<meta property="og:description" content="此文档受访问口令保护" />');

    const badForm = new URLSearchParams({ password: "bad-password" });
    const retry401 = await worker.fetch!(
      new Request(`${BASE}/s/${secretId}/_auth`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: badForm.toString(),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(retry401.status).toBe(401);
    const retry401Text = await retry401.text();
    expect(retry401Text).not.toContain(sensitiveTitle);
    expect(retry401Text).toContain('role="alert"');

    // 4. GET /_api/shares/:shareId/status returns resolved aliases: string[]
    await worker.fetch!(
      new Request(`${BASE}/_api/aliases/legacy-roadmap-v1`, {
        method: "PUT",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ targetShareId: pubId }),
      }),
      env,
      {} as ExecutionContext,
    );
    await worker.fetch!(
      new Request(`${BASE}/_api/aliases/roadmap-2026`, {
        method: "PUT",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ targetShareId: pubId }),
      }),
      env,
      {} as ExecutionContext,
    );

    const statusActive = await worker.fetch!(
      new Request(`${BASE}/_api/shares/${pubId}/status`, { headers: authHeaders() }),
      env,
      {} as ExecutionContext,
    );
    expect(statusActive.status).toBe(200);
    const statusActiveJson = (await statusActive.json()) as {
      active: boolean;
      aliases: string[];
    };
    expect(statusActiveJson.active).toBe(true);
    expect(statusActiveJson.aliases).toEqual(["legacy-roadmap-v1", "roadmap-2026"]);

    const statusMissing = await worker.fetch!(
      new Request(`${BASE}/_api/shares/DoesNotExist999/status`, { headers: authHeaders() }),
      env,
      {} as ExecutionContext,
    );
    expect(statusMissing.status).toBe(200);
    const statusMissingJson = (await statusMissing.json()) as {
      active: boolean;
      aliases: string[];
    };
    expect(statusMissingJson.active).toBe(false);
    expect(statusMissingJson.aliases).toEqual([]);
  });

  test("[P1-6] PATCH /meta title update invalidates public OG HTML ETag so If-None-Match never serves stale 304", async () => {
    const shareId = "OgTitleCacheConsistency1";
    const rawHtml =
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Initial</title></head><body><main>Body V1</main></body></html>';
    const rawBytes = new TextEncoder().encode(rawHtml);

    const putResp = await worker.fetch!(
      new Request(`${BASE}/_api/shares/${shareId}`, {
        method: "PUT",
        headers: authHeaders({ "X-Share-Title": encodeURIComponent("初版标题 V1") }),
        body: rawBytes,
      }),
      env,
      {} as ExecutionContext,
    );
    expect(putResp.status).toBe(200);
    const putJson = (await putResp.json()) as { etag: string };
    expect(putJson.etag).toBe(sha256Hex(rawBytes));

    // 1. Initial public GET returns etag1 and initial og:title
    const get1 = await worker.fetch!(
      new Request(`${BASE}/s/${shareId}/`),
      env,
      {} as ExecutionContext,
    );
    expect(get1.status).toBe(200);
    const etag1 = get1.headers.get("ETag");
    expect(etag1).toBeTruthy();
    expect(await get1.text()).toContain('<meta property="og:title" content="初版标题 V1">');

    // 2. Conditional GET with etag1 hits 304
    const hit304 = await worker.fetch!(
      new Request(`${BASE}/s/${shareId}/`, {
        headers: { "If-None-Match": etag1! },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(hit304.status).toBe(304);

    // 3. PATCH /_api/shares/:id/meta updates title without changing HTML body bytes
    const patchResp = await worker.fetch!(
      new Request(`${BASE}/_api/shares/${shareId}/meta`, {
        method: "PATCH",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ title: "终版路线图 V2 & 评审" }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(patchResp.status).toBe(200);

    // Status API still reports the raw HTML SHA-256 ETag so client SYNC-03 stays intact
    const statusResp = await worker.fetch!(
      new Request(`${BASE}/_api/shares/${shareId}/status`, { headers: authHeaders() }),
      env,
      {} as ExecutionContext,
    );
    const statusJson = (await statusResp.json()) as { etag: string };
    expect(statusJson.etag).toBe(putJson.etag);

    // 4. Conditional GET carrying stale etag1 MUST return 200 + updated og:title + new etag2
    const afterPatch = await worker.fetch!(
      new Request(`${BASE}/s/${shareId}/`, {
        headers: { "If-None-Match": etag1! },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(afterPatch.status).toBe(200);
    const etag2 = afterPatch.headers.get("ETag");
    expect(etag2).toBeTruthy();
    expect(etag2).not.toBe(etag1);
    const updatedHtml = await afterPatch.text();
    expect(updatedHtml).toContain(
      '<meta property="og:title" content="终版路线图 V2 &amp; 评审">',
    );

    // 5. Conditional GET carrying new etag2 hits 304
    const hitNew304 = await worker.fetch!(
      new Request(`${BASE}/s/${shareId}/`, {
        headers: { "If-None-Match": etag2! },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(hitNew304.status).toBe(304);
  });
});
