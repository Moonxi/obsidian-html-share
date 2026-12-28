import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

let mockObsidianLang = "zh-CN";

class MockFileView {
  public app: { scope: object; workspace: { trigger: (...args: unknown[]) => void } };
  public leaf: unknown;
  public file: { path: string; basename: string; extension: string } | null = null;
  public allowNoFile = true;
  public scope: unknown = null;
  public contentEl: unknown = {};
  public superPaneMenuCalls: Array<{ menu: unknown; source: string }> = [];

  constructor(leaf: { app?: { scope: object; workspace: { trigger: (...args: unknown[]) => void } } }) {
    this.leaf = leaf;
    this.app = leaf?.app ?? {
      scope: {},
      workspace: { trigger: () => {} },
    };
  }

  public onPaneMenu(menu: unknown, source: string): void {
    this.superPaneMenuCalls.push({ menu, source });
  }
}

class MockScope {
  constructor(_parent?: unknown) {}
  public register(_modifiers: unknown, _key: string | null, _func: unknown): void {}
}

await mock.module("obsidian", () => ({
  getLanguage: () => mockObsidianLang,
  FileView: MockFileView,
  Scope: MockScope,
  Notice: class {
    constructor(_msg: string) {}
  },
  Platform: { isDesktopApp: true, isMacOS: true },
  Keymap: { isModEvent: () => false },
  TFile: class {},
  WorkspaceLeaf: class {},
  Menu: class {},
  requireApiVersion: () => false,
  setIcon: () => {},
}));

const { formatRelativeSyncTime, resolveLocale, setLanguageProvider, t } = await import(
  "../plugin/src/i18n"
);
setLanguageProvider(() => mockObsidianLang);

import {
  extractCssUrls,
  extractHtmlTitle,
  extractRelativeAssetsFromHtml,
  normalizeRelativeAssetRef,
} from "../plugin/src/assets";
import {
  computeSha256Hex,
  deriveDirectoryBaseHref,
  embedShareIdIntoHtml,
  extractEmbeddedShareId,
  generateReadablePassphrase,
  injectBaseHrefIntoHtml,
  parseShareIdInput,
  removeEmbeddedShareIdFromHtml,
} from "../plugin/src/htmlHelpers";
import { ManifestStore, isHtmlPath, normalizeVaultPath } from "../plugin/src/manifestStore";
import { CloudflareWorkerProvider } from "../plugin/src/provider";
import { MicroSoundEngine } from "../plugin/src/sound";
import { ShareSyncQueue } from "../plugin/src/syncQueue";
import type {
  HttpTransport,
  TransportRequest,
  TransportResponse,
  VaultFileInfo,
  VaultIO,
} from "../plugin/src/types";
import worker, { type Env } from "../worker/src/index";
import { type MockD1Harness, createMockD1 } from "./helpers/mockD1";

const API_TOKEN = "mx_plugin_e2e_test_token_2026";
const ENDPOINT = "https://docs.example.com";
const TEST_MANIFEST_REL_PATH = ".vault-config/plugins/moonxi-html-share/share-manifest.json";
const SAMPLE_DOC_FIXTURE = path.resolve(
  import.meta.dir,
  "../fixtures/sample-doc.html",
);

/**
 * Test-only VaultIO adapter backed by a temporary local directory.
 * Keeps `node:fs` strictly inside `tests/` while `plugin/src/` remains 100% platform-agnostic.
 */
function createTempDiskVaultIO(rootDir: string): VaultIO {
  const resolveAbs = (relPath: string): string =>
    path.join(rootDir, normalizeVaultPath(relPath));

  const walkHtmlFiles = (dirAbs: string, relPrefix = ""): VaultFileInfo[] => {
    if (!fs.existsSync(dirAbs)) {
      return [];
    }
    const results: VaultFileInfo[] = [];
    for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) {
        continue;
      }
      const childAbs = path.join(dirAbs, entry.name);
      const childRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        results.push(...walkHtmlFiles(childAbs, childRel));
      } else if (entry.isFile() && isHtmlPath(childRel)) {
        const st = fs.statSync(childAbs);
        results.push({
          path: normalizeVaultPath(childRel),
          mtime: st.mtimeMs,
          size: st.size,
        });
      }
    }
    return results;
  };

  return {
    exists: async (relPath: string): Promise<boolean> => {
      return fs.existsSync(resolveAbs(relPath));
    },
    readText: async (relPath: string): Promise<string> => {
      return fs.readFileSync(resolveAbs(relPath), "utf8");
    },
    readBinary: async (relPath: string): Promise<Uint8Array> => {
      return new Uint8Array(fs.readFileSync(resolveAbs(relPath)));
    },
    writeText: async (relPath: string, content: string): Promise<void> => {
      const target = resolveAbs(relPath);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, "utf8");
    },
    listHtmlFiles: async (): Promise<VaultFileInfo[]> => {
      return walkHtmlFiles(rootDir);
    },
    statFile: async (relPath: string): Promise<VaultFileInfo | null> => {
      const target = resolveAbs(relPath);
      if (!fs.existsSync(target)) {
        return null;
      }
      const st = fs.statSync(target);
      if (!st.isFile()) {
        return null;
      }
      return {
        path: normalizeVaultPath(relPath),
        mtime: st.mtimeMs,
        size: st.size,
      };
    },
  };
}

function createTestManifestStore(rootDir: string): ManifestStore {
  return new ManifestStore({
    io: createTempDiskVaultIO(rootDir),
    manifestPath: TEST_MANIFEST_REL_PATH,
  });
}

function createWorkerBridgeTransport(
  env: Env,
  hook?: (req: TransportRequest) => void,
): HttpTransport {
  return async (req: TransportRequest): Promise<TransportResponse> => {
    hook?.(req);
    let body: BodyInit | undefined;
    if (typeof req.body === "string") {
      body = req.body;
    } else if (req.body instanceof Uint8Array) {
      const copy = new Uint8Array(req.body.byteLength);
      copy.set(req.body);
      body = copy.buffer;
    } else if (req.body instanceof ArrayBuffer) {
      body = req.body;
    }

    const request = new Request(req.url, {
      method: req.method,
      headers: req.headers,
      body,
    });
    const response = await worker.fetch!(request, env, {} as ExecutionContext);
    const text = await response.text();
    const headers: Record<string, string> = {};
    response.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });

    return {
      status: response.status,
      headers,
      text,
      json: <T = unknown>() => JSON.parse(text || "{}") as T,
    };
  };
}

describe("Obsidian Plugin Core Modules & Full-Stack Sync Integration", () => {
  let tmpVaultDir: string;
  let d1: MockD1Harness;
  let env: Env;

  beforeEach(() => {
    mockObsidianLang = "zh-CN";
    const tmpBase = path.resolve(import.meta.dir, "../.tmp-test-vaults");
    fs.mkdirSync(tmpBase, { recursive: true });
    tmpVaultDir = fs.mkdtempSync(path.join(tmpBase, "vault-"));
    d1 = createMockD1();
    env = {
      DB: d1.db,
      API_TOKEN,
      COOKIE_SECRET: "mx_plugin_test_cookie_secret",
    };
  });

  afterEach(() => {
    d1.close();
    if (tmpVaultDir && fs.existsSync(tmpVaultDir)) {
      fs.rmSync(tmpVaultDir, { recursive: true, force: true });
    }
    const tmpBase = path.resolve(import.meta.dir, "../.tmp-test-vaults");
    if (fs.existsSync(tmpBase) && fs.readdirSync(tmpBase).length === 0) {
      fs.rmdirSync(tmpBase);
    }
  });

  test("assets.ts extracts valid relative static assets while filtering external URLs, comments, code blocks, traversal, and .md/.html", () => {
    const extHttp = ["https:", "", "docs.example.com", "remote-bg.png"].join("/");
    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <title>  架构设计 &amp; 实验报告  </title>
        <link rel="stylesheet" href="./styles/theme.css?v=1.2#hash">
        <link rel="icon" href="assets/favicon.ico">
        <link rel="canonical" href="${ENDPOINT}/">
        <script src="js/interactive.mjs"></script>
        <style>
          @import "styles/print.css";
          .hero { background-image: url('images/banner.webp?x=1'); }
          .ext { background: url("${extHttp}"); }
          .data { background: url(data:image/png;base64,AAAA); }
        </style>
      </head>
      <body>
        <!-- <img src="images/commented-out.png"> -->
        <img src="images/chart.png" srcset="images/chart@1x.png 1x, ./images/chart@2x.png 2x">
        <video poster="media/cover.jpg" src="media/demo.mp4"></video>
        <div style="background: url(images/inline-bg.svg)"></div>
        <a href="#section-1">目录锚点</a>
        <a href="other-note.md">禁止同步 Markdown</a>
        <a href="sibling.html">禁止同步 HTML</a>
        <img src="../outside-secret.png">
        <script src=".obsidian/plugins/secret.js"></script>
        <pre><code>&lt;img src="images/in-code-example.png"&gt; <img src="images/raw-in-pre.png"></code></pre>
      </body>
      </html>
    `;

    expect(extractHtmlTitle(html, "fallback")).toBe("架构设计 & 实验报告");
    const extracted = extractRelativeAssetsFromHtml(html);
    expect(extracted).toEqual([
      "assets/favicon.ico",
      "images/banner.webp",
      "images/chart.png",
      "images/chart@1x.png",
      "images/chart@2x.png",
      "images/inline-bg.svg",
      "js/interactive.mjs",
      "media/cover.jpg",
      "media/demo.mp4",
      "styles/print.css",
      "styles/theme.css",
    ]);

    expect(
      extractCssUrls(
        `
        @font-face { src: url("../fonts/inter.woff2") format("woff2"); }
        .escape { background: url("../../escape.png"); }
      `,
        "styles",
      ),
    ).toEqual(["fonts/inter.woff2"]);

    expect(normalizeRelativeAssetRef("../a.png")).toBeNull();
    expect(normalizeRelativeAssetRef("/abs/a.png")).toBeNull();
    expect(normalizeRelativeAssetRef(".hidden/a.png")).toBeNull();
    expect(normalizeRelativeAssetRef("doc.md")).toBeNull();
    expect(normalizeRelativeAssetRef("page.html")).toBeNull();
  });

  test("manifestStore.ts performs serialized VaultIO persistence, keeps fixed shareId across renames, heals external moves via embedded meta, and protects deletes", async () => {
    const reportsDir = path.join(tmpVaultDir, "reports");
    const archiveDir = path.join(tmpVaultDir, "archive", "2026");
    fs.mkdirSync(reportsDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    const initialRelPath = "reports/architecture-plan.html";
    const initialAbsPath = path.join(tmpVaultDir, initialRelPath);
    fs.writeFileSync(
      initialAbsPath,
      "<!DOCTYPE html><html><head><title>Architecture Plan</title></head><body>v1</body></html>",
      "utf8",
    );

    const store = createTestManifestStore(tmpVaultDir);
    await store.load();

    const created = await store.ensureShareForPath(initialRelPath);
    expect(created.shareId.length).toBeGreaterThanOrEqual(12);
    expect(created.active).toBe(true);
    await store.writeEmbeddedShareIdToDisk(initialRelPath, created.shareId);

    const manifestAbs = path.join(tmpVaultDir, store.getManifestFilePath());
    expect(fs.existsSync(manifestAbs)).toBe(true);

    // Reload in a brand-new ManifestStore instance to confirm persistence
    const reloaded = createTestManifestStore(tmpVaultDir);
    await reloaded.load();
    expect(reloaded.findByPath(initialRelPath)?.shareId).toBe(created.shareId);

    // 1. Obsidian internal rename preserves fixed shareId
    const renamedRelPath = "reports/architecture-plan-v2.html";
    const renamedAbsPath = path.join(tmpVaultDir, renamedRelPath);
    fs.renameSync(initialAbsPath, renamedAbsPath);
    const afterRename = await reloaded.onRename(initialRelPath, renamedRelPath);
    expect(afterRename?.shareId).toBe(created.shareId);
    expect(reloaded.findByPath(renamedRelPath)?.shareId).toBe(created.shareId);

    // 2. External move across directories -> reconcileEmbeddedIds() heals path cross-platform!
    const movedExternalRel = "archive/2026/architecture-final.html";
    const movedExternalAbs = path.join(tmpVaultDir, movedExternalRel);
    fs.renameSync(renamedAbsPath, movedExternalAbs);

    const healedCount = await reloaded.reconcileEmbeddedIds();
    expect(healedCount).toBe(1);
    const healedEntry = reloaded.findByShareId(created.shareId);
    expect(healedEntry?.path).toBe(movedExternalRel);
    expect(healedEntry?.active).toBe(true);

    // 3. Local file deletion NEVER revokes active share; marks missingLocally = true while keeping active = true
    fs.unlinkSync(movedExternalAbs);
    const delOutcome = await reloaded.onDelete(movedExternalRel);
    expect(delOutcome.healed).toBe(false);
    expect(reloaded.findByPath(movedExternalRel)).toBeUndefined();
    expect(reloaded.findByPath(movedExternalRel, true)?.shareId).toBe(created.shareId);
    expect(reloaded.findByShareId(created.shareId)?.active).toBe(true);
    expect(reloaded.findByShareId(created.shareId)?.missingLocally).toBe(true);

    // Only explicit markUnpublished removes the entry
    expect(await reloaded.markUnpublished(created.shareId)).toBe(true);
    expect(reloaded.findByShareId(created.shareId)).toBeUndefined();
  });

  test("end-to-end provider + syncQueue: incremental asset sync, >2MB chunked upload, debounce coalescing, offline retry + online flush, and unpublish", async () => {
    const requestsLog: Array<{ method: string; url: string }> = [];
    let simulateOffline = false;

    const baseTransport = createWorkerBridgeTransport(env, (req) => {
      requestsLog.push({ method: req.method, url: req.url });
    });

    const controllableTransport: HttpTransport = async (req) => {
      if (simulateOffline) {
        throw new Error("ERR_INTERNET_DISCONNECTED");
      }
      return baseTransport(req);
    };

    const provider = new CloudflareWorkerProvider({
      getEndpointUrl: () => ENDPOINT,
      getApiToken: () => API_TOKEN,
      transport: controllableTransport,
    });

    const connCheck = await provider.testConnection();
    expect(connCheck.ok).toBe(true);

    const docDir = path.join(tmpVaultDir, "projects", "alpha");
    fs.mkdirSync(path.join(docDir, "styles"), { recursive: true });
    fs.mkdirSync(path.join(docDir, "fonts"), { recursive: true });
    fs.mkdirSync(path.join(docDir, "img"), { recursive: true });

    fs.writeFileSync(
      path.join(docDir, "styles", "app.css"),
      `@font-face { font-family: 'X'; src: url('../fonts/mono.woff2'); } body { color: #222; }`,
      "utf8",
    );
    fs.writeFileSync(path.join(docDir, "fonts", "mono.woff2"), new Uint8Array([1, 3, 5, 7, 9]));
    fs.writeFileSync(path.join(docDir, "img", "old.png"), new Uint8Array([10, 20, 30, 40]));

    const relHtmlPath = "projects/alpha/dashboard.html";
    const absHtmlPath = path.join(tmpVaultDir, relHtmlPath);
    fs.writeFileSync(
      absHtmlPath,
      `<!DOCTYPE html><html><head><title>Alpha 看板</title><link rel="stylesheet" href="styles/app.css"></head><body><img src="img/old.png"><p>v1</p></body></html>`,
      "utf8",
    );

    const store = createTestManifestStore(tmpVaultDir);
    await store.load();
    const entry = await store.ensureShareForPath(relHtmlPath);

    const queue = new ShareSyncQueue({
      manifestStore: store,
      provider,
      debounceMs: 40,
      retryDelaysMs: [80, 200],
    });

    // 1. Initial publish syncs HTML + styles/app.css + nested fonts/mono.woff2 + img/old.png
    const firstSync = await queue.scheduleSync(entry.shareId, true);
    expect(firstSync).not.toBeNull();
    expect(Object.keys(firstSync!.assetHashes).sort()).toEqual([
      "fonts/mono.woff2",
      "img/old.png",
      "styles/app.css",
    ]);

    const getFont = await worker.fetch!(
      new Request([ENDPOINT, "s", entry.shareId, "fonts/mono.woff2"].join("/")),
      env,
      {} as ExecutionContext,
    );
    expect(getFont.status).toBe(200);
    expect(new Uint8Array(await getFont.arrayBuffer())).toEqual(new Uint8Array([1, 3, 5, 7, 9]));

    // 2. Rapid debounced edits + removing img/old.png: coalesces edits, skips unchanged CSS/font, and DELETEs img/old.png!
    requestsLog.length = 0;
    fs.writeFileSync(
      absHtmlPath,
      `<!DOCTYPE html><html><head><title>Alpha 看板</title><link rel="stylesheet" href="styles/app.css"></head><body><p>edit-1</p></body></html>`,
      "utf8",
    );
    const p1 = queue.scheduleSync(entry.shareId, false);

    fs.writeFileSync(
      absHtmlPath,
      `<!DOCTYPE html><html><head><title>Alpha 看板</title><link rel="stylesheet" href="styles/app.css"></head><body><p>edit-2-final</p></body></html>`,
      "utf8",
    );
    const p2 = queue.scheduleSync(entry.shareId, false);

    const [, secondSync] = await Promise.all([p1, p2]);
    expect(secondSync).not.toBeNull();

    const putAssetCalls = requestsLog.filter(
      (r) => r.method === "PUT" && r.url.includes("/assets/"),
    );
    const deleteAssetCalls = requestsLog.filter(
      (r) => r.method === "DELETE" && r.url.includes("/assets/img/old.png"),
    );
    const putMainCalls = requestsLog.filter(
      (r) => r.method === "PUT" && r.url.endsWith(`/shares/${entry.shareId}`),
    );
    expect(putAssetCalls.length).toBe(0);
    expect(deleteAssetCalls.length).toBe(1);
    expect(putMainCalls.length).toBe(1);

    const removedImgResp = await worker.fetch!(
      new Request([ENDPOINT, "s", entry.shareId, "img/old.png"].join("/")),
      env,
      {} as ExecutionContext,
    );
    expect(removedImgResp.status).toBe(404);

    const liveHtmlResp = await worker.fetch!(
      new Request(provider.buildPublicUrl(entry.shareId)),
      env,
      {} as ExecutionContext,
    );
    expect(await liveHtmlResp.text()).toContain("edit-2-final");

    // 3. Offline failure marks pendingSync=true on disk, and online event flushes automatically
    let onlineCallback: (() => void) | null = null;
    queue.attachOnlineListener({
      addEventListener: (_type, cb) => {
        onlineCallback = cb;
      },
      removeEventListener: () => {
        onlineCallback = null;
      },
    });

    simulateOffline = true;
    fs.writeFileSync(
      absHtmlPath,
      `<!DOCTYPE html><html><head><title>Alpha 看板</title></head><body><p>offline-edit-recovered</p></body></html>`,
      "utf8",
    );

    let failedAsExpected = false;
    try {
      await queue.scheduleSync(entry.shareId, true);
    } catch {
      failedAsExpected = true;
    }
    expect(failedAsExpected).toBe(true);
    expect(store.findByShareId(entry.shareId)?.pendingSync).toBe(true);

    simulateOffline = false;
    expect(onlineCallback).not.toBeNull();
    onlineCallback!();

    await new Promise((r) => setTimeout(r, 60));
    expect(store.findByShareId(entry.shareId)?.pendingSync).toBe(false);

    const recoveredResp = await worker.fetch!(
      new Request(provider.buildPublicUrl(entry.shareId)),
      env,
      {} as ExecutionContext,
    );
    expect(await recoveredResp.text()).toContain("offline-edit-recovered");

    // 4. > 2 MB large HTML automatic chunked upload via CloudflareWorkerProvider
    const hugeBody = `<!DOCTYPE html><html><head><title>超大HTML</title></head><body>${"<div>0123456789ABCDEF_LARGE_HTML_PAYLOAD_LINE</div>\n".repeat(48_000)}</body></html>`;
    const hugeBytes = new TextEncoder().encode(hugeBody);
    expect(hugeBytes.byteLength).toBeGreaterThan(2 * 1024 * 1024);
    fs.writeFileSync(absHtmlPath, hugeBytes);

    requestsLog.length = 0;
    const largeSync = await queue.scheduleSync(entry.shareId, true);
    const expectedHugeHash = await computeSha256Hex(hugeBytes);
    expect(largeSync?.etag).toBe(expectedHugeHash);
    expect(requestsLog.some((r) => r.url.endsWith("/upload/init"))).toBe(true);
    expect(requestsLog.some((r) => r.url.includes("/upload/chunk?"))).toBe(true);
    expect(requestsLog.some((r) => r.url.endsWith("/upload/commit"))).toBe(true);

    const readHuge = await worker.fetch!(
      new Request(provider.buildPublicUrl(entry.shareId)),
      env,
      {} as ExecutionContext,
    );
    expect(readHuge.status).toBe(200);
    expect(await computeSha256Hex(new Uint8Array(await readHuge.arrayBuffer()))).toBe(
      expectedHugeHash,
    );

    // 5. Unpublish cancels pending syncs, deletes cloud share (404), and cleans manifest
    await queue.unpublishShare(entry.shareId);
    expect(store.findByShareId(entry.shareId)).toBeUndefined();

    const afterRevoke = await worker.fetch!(
      new Request(provider.buildPublicUrl(entry.shareId)),
      env,
      {} as ExecutionContext,
    );
    expect(afterRevoke.status).toBe(404);

    queue.dispose();
  });

  test("compatibly publishes, renders with CLOUD-01 OG tags, protects title under CLOUD-02 password gate, and updates real fixture fixtures/sample-doc.html", async () => {
    const sampleBytes = new Uint8Array(fs.readFileSync(SAMPLE_DOC_FIXTURE));
    const sampleHtml = new TextDecoder("utf-8").decode(sampleBytes);
    expect(sampleBytes.byteLength).toBeGreaterThan(15_000);

    const title = extractHtmlTitle(sampleHtml, "sample-doc");
    expect(title).toBe("MoonXi HTML Share — Sample Document");
    expect(extractRelativeAssetsFromHtml(sampleHtml)).toEqual([]);

    const vaultRelPath = "docs/sample-doc.html";
    const vaultAbsPath = path.join(tmpVaultDir, vaultRelPath);
    fs.mkdirSync(path.dirname(vaultAbsPath), { recursive: true });
    fs.writeFileSync(vaultAbsPath, sampleBytes);

    const store = createTestManifestStore(tmpVaultDir);
    await store.load();
    const shareEntry = await store.ensureShareForPath(vaultRelPath);
    const fixedShareId = shareEntry.shareId;

    const provider = new CloudflareWorkerProvider({
      getEndpointUrl: () => ENDPOINT,
      getApiToken: () => API_TOKEN,
      transport: createWorkerBridgeTransport(env),
    });
    const queue = new ShareSyncQueue({
      manifestStore: store,
      provider,
      debounceMs: 10,
    });

    const publicUrl = provider.buildPublicUrl(fixedShareId);
    const published = await queue.scheduleSync(fixedShareId, true);
    expect(published?.url).toBe(publicUrl);
    expect(published?.etag).toBe(await computeSha256Hex(sampleBytes));

    // Public response serves complete sample document + CLOUD-01 Open Graph title metadata
    const publicResp = await worker.fetch!(
      new Request(publicUrl),
      env,
      {} as ExecutionContext,
    );
    expect(publicResp.status).toBe(200);
    const publicHtml = await publicResp.text();
    expect(publicHtml).toContain("MoonXi HTML Share — Sample Document");
    expect(publicHtml).toContain("og:title");

    // Set access password via provider -> CLOUD-02 401 gate MUST NOT leak real document title!
    const metaUpdated = await provider.updatePassword(fixedShareId, "doc-team-2026");
    expect(metaUpdated.hasPassword).toBe(true);

    const gatedResp = await worker.fetch!(
      new Request(publicUrl),
      env,
      {} as ExecutionContext,
    );
    expect(gatedResp.status).toBe(401);
    const gatedHtml = await gatedResp.text();
    expect(gatedHtml).toContain("受保护的文档");
    expect(gatedHtml).not.toContain("MoonXi HTML Share — Sample Document");

    const loginResp = await worker.fetch!(
      new Request(`${publicUrl}_auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "doc-team-2026" }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(loginResp.status).toBe(200);
    const cookie = (loginResp.headers.get("Set-Cookie") ?? "").split(";")[0] ?? "";

    // Edit sample HTML locally -> sync -> verify same fixed URL immediately serves updated content!
    const editedHtml = sampleHtml.replace(
      "MoonXi HTML Share — Sample Document",
      "MoonXi HTML Share — Sample Document (Reviewed v2)",
    );
    fs.writeFileSync(vaultAbsPath, editedHtml, "utf8");
    await queue.scheduleSync(fixedShareId, true);

    const unlockedUpdated = await worker.fetch!(
      new Request(publicUrl, {
        headers: { Cookie: cookie },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(unlockedUpdated.status).toBe(200);
    expect(await unlockedUpdated.text()).toContain("(Reviewed v2)");

    queue.dispose();
  });

  test("htmlHelpers.ts derives directory base href and injects <base> cleanly across edge cases and real sample-doc.html", () => {
    expect(
      deriveDirectoryBaseHref(
        "app://29a8f1c0/Users/alice/vault/notes/%E6%9E%B6%E6%9E%84%E8%AE%BE%E8%AE%A1%E8%A7%84%E8%8C%83.html?1734931200000",
      ),
    ).toBe("app://29a8f1c0/Users/alice/vault/notes/");

    expect(
      deriveDirectoryBaseHref(
        "app://abc123/projects/sub/report.html?12345&_mx_t=67890#toc-section",
      ),
    ).toBe("app://abc123/projects/sub/");

    expect(deriveDirectoryBaseHref("app://abc123/root-doc.html?999")).toBe("app://abc123/");
    expect(deriveDirectoryBaseHref("app://abc123")).toBe("app://abc123/");
    expect(deriveDirectoryBaseHref("   ")).toBe("");

    const baseUrl = "app://29a8f1c0/Users/alice/vault/notes/";

    const plain = "<!DOCTYPE html><html><head><title>T</title></head><body>Hi</body></html>";
    expect(injectBaseHrefIntoHtml(plain, "")).toBe(plain);
    expect(injectBaseHrefIntoHtml(plain, "   ")).toBe(plain);

    const withHeadAttrs =
      '<!DOCTYPE html>\n<html lang="zh-CN">\n<head data-theme="light" class="doc-head">\n  <meta charset="utf-8">\n</head><body>ok</body></html>';
    const injectedHead = injectBaseHrefIntoHtml(withHeadAttrs, baseUrl);
    expect(injectedHead).toContain(
      `<head data-theme="light" class="doc-head"><base href="${baseUrl}">\n  <meta charset="utf-8">`,
    );

    const existingBase = `<!DOCTYPE html><html><head><BASE href="${ENDPOINT}/"><title>X</title></head><body>1</body></html>`;
    expect(injectBaseHrefIntoHtml(existingBase, baseUrl)).toBe(existingBase);

    const commentedBase = `<!DOCTYPE html><!-- <head><base href="https://old.invalid/"></head> --><html><head><!-- <base href="https://old2.invalid/"> --><title>Real</title></head><body>ok</body></html>`;
    const injectedOverComment = injectBaseHrefIntoHtml(commentedBase, baseUrl);
    expect(injectedOverComment).toContain(
      `<html><head><base href="${baseUrl}"><!-- <base href="https://old2.invalid/"> --><title>Real</title>`,
    );

    const htmlWithoutHead = '<html lang="zh"><body><div>No head</div></body></html>';
    expect(injectBaseHrefIntoHtml(htmlWithoutHead, baseUrl)).toBe(
      `<html lang="zh"><head><base href="${baseUrl}"></head><body><div>No head</div></body></html>`,
    );

    const fragmentOnly = "<div>Pure fragment</div>";
    expect(injectBaseHrefIntoHtml(fragmentOnly, baseUrl)).toBe(
      `<base href="${baseUrl}">\n<div>Pure fragment</div>`,
    );

    const trickyBase = 'app://abc/dir/a&b"c<d>e/';
    expect(injectBaseHrefIntoHtml("<head></head>", trickyBase)).toBe(
      '<head><base href="app://abc/dir/a&amp;b&quot;c&lt;d&gt;e/"></head>',
    );

    const sampleHtml = fs.readFileSync(SAMPLE_DOC_FIXTURE, "utf8");
    const injectedSample = injectBaseHrefIntoHtml(sampleHtml, baseUrl);
    expect(injectedSample).toContain(`<head><base href="${baseUrl}">`);
    expect(extractHtmlTitle(injectedSample, "fallback")).toBe(
      "MoonXi HTML Share — Sample Document",
    );
    expect(injectedSample.length).toBe(sampleHtml.length + `<base href="${baseUrl}">`.length);
  });

  test("htmlHelpers.ts embeds, extracts, updates, and cleanly removes <meta name=\"moonxi-share-id\"> including sample-doc.html round-trip", () => {
    const reversed = `
      <!DOCTYPE html>
      <html>
      <head>
        <!-- <meta name="moonxi-share-id" content="CommentedOutFake1"> -->
        <META CONTENT='legacyShareId0001' NAME="moonxi-share-id" />
      </head>
      <body><pre><code><meta name="moonxi-share-id" content="InCodeBlockFake2"></code></pre></body>
      </html>
    `;
    expect(extractEmbeddedShareId(reversed)).toBe("legacyShareId0001");

    const canonical = embedShareIdIntoHtml(
      '<!DOCTYPE html>\n<html>\n<head>\n  <meta charset="utf-8">\n  <title>T</title>\n</head><body>ok</body></html>',
      "guide-v1",
    );
    expect(canonical).toContain(
      '  <meta charset="utf-8">\n  <meta name="moonxi-share-id" content="guide-v1">\n  <title>T</title>',
    );
    expect(extractEmbeddedShareId(canonical)).toBe("guide-v1");
    expect(embedShareIdIntoHtml(canonical, "guide-v1")).toBe(canonical);

    const updated = embedShareIdIntoHtml(canonical, "guide-v2");
    expect(extractEmbeddedShareId(updated)).toBe("guide-v2");
    expect(updated.match(/moonxi-share-id/g)?.length).toBe(1);

    expect(parseShareIdInput("  release-plan  ")).toBe("release-plan");
    expect(parseShareIdInput(`${ENDPOINT}/s/legacyShareId0001/?v=1`)).toBe("legacyShareId0001");

    const sampleHtml = fs.readFileSync(SAMPLE_DOC_FIXTURE, "utf8");
    expect(extractEmbeddedShareId(sampleHtml)).toBeNull();
    const sampleEmbedded = embedShareIdIntoHtml(sampleHtml, "sample-doc-v1");
    expect(extractEmbeddedShareId(sampleEmbedded)).toBe("sample-doc-v1");
    expect(sampleEmbedded).toContain(
      '<meta charset="utf-8">\n<meta name="moonxi-share-id" content="sample-doc-v1">\n',
    );
    const sampleRestored = removeEmbeddedShareIdFromHtml(sampleEmbedded);
    expect(extractEmbeddedShareId(sampleRestored)).toBeNull();
    expect(sampleRestored).toBe(sampleHtml);
  });

  test("anti-lost-link state machine survives external atomic overwrite, same-dir rename within 10s, AI rewrite+rename, takeover binding, and custom slug migration", async () => {
    const provider = new CloudflareWorkerProvider({
      getEndpointUrl: () => ENDPOINT,
      getApiToken: () => API_TOKEN,
      transport: createWorkerBridgeTransport(env),
    });
    const store = createTestManifestStore(tmpVaultDir);
    await store.load();
    const queue = new ShareSyncQueue({
      manifestStore: store,
      provider,
      debounceMs: 10,
    });

    const notesDir = path.join(tmpVaultDir, "notes");
    fs.mkdirSync(notesDir, { recursive: true });

    // === Scenario A: External atomic overwrite (unlink + brand-new file write without <meta>) ===
    const specRel = "notes/architecture-spec.html";
    const specAbs = path.join(tmpVaultDir, specRel);
    fs.writeFileSync(
      specAbs,
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title>架构规范 V1</title></head><body>V1_ORIGINAL</body></html>',
      "utf8",
    );

    const specShare = await store.ensureShareForPath(specRel);
    const fixedSpecId = specShare.shareId;
    await store.writeEmbeddedShareIdToDisk(specRel, fixedSpecId);
    await queue.scheduleSync(fixedSpecId, true);

    fs.unlinkSync(specAbs);
    const delRes = await store.onDelete(specRel);
    expect(delRes.healed).toBe(false);
    queue.cancelPendingForShare(fixedSpecId);

    // Cloud share MUST STILL BE LIVE (200, never 404!)
    const duringMissingResp = await worker.fetch!(
      new Request(provider.buildPublicUrl(fixedSpecId)),
      env,
      {} as ExecutionContext,
    );
    expect(duringMissingResp.status).toBe(200);
    expect(await duringMissingResp.text()).toContain("V1_ORIGINAL");

    fs.writeFileSync(
      specAbs,
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title>架构规范 V2</title></head><body>V2_ATOMIC_OVERWRITE</body></html>',
      "utf8",
    );

    const claimSamePath = await store.onCreate(specRel);
    expect(claimSamePath.claimed).toBe(true);
    expect(claimSamePath.reason).toBe("same-path");
    expect(claimSamePath.entry?.shareId).toBe(fixedSpecId);
    expect(claimSamePath.entry?.missingLocally).toBeUndefined();

    await store.writeEmbeddedShareIdToDisk(specRel, fixedSpecId);
    await queue.scheduleSync(fixedSpecId, true);

    const afterOverwriteResp = await worker.fetch!(
      new Request(provider.buildPublicUrl(fixedSpecId)),
      env,
      {} as ExecutionContext,
    );
    expect(afterOverwriteResp.status).toBe(200);
    expect(await afterOverwriteResp.text()).toContain("V2_ATOMIC_OVERWRITE");

    // Priority 3: same-directory external rename within 10s WITHOUT <meta>
    fs.unlinkSync(specAbs);
    await store.onDelete(specRel);
    const autoRenamedSpecRel = "notes/architecture-spec-v3.html";
    const autoRenamedSpecAbs = path.join(tmpVaultDir, autoRenamedSpecRel);
    fs.writeFileSync(
      autoRenamedSpecAbs,
      "<!DOCTYPE html><html><head><title>架构规范 V3</title></head><body>V3_SAME_DIR_AUTO_RENAME</body></html>",
      "utf8",
    );
    const claimRecentDir = await store.onCreate(autoRenamedSpecRel);
    expect(claimRecentDir.claimed).toBe(true);
    expect(claimRecentDir.reason).toBe("recent-dir-rename");
    expect(claimRecentDir.entry?.shareId).toBe(fixedSpecId);
    await store.writeEmbeddedShareIdToDisk(autoRenamedSpecRel, fixedSpecId);
    await queue.scheduleSync(fixedSpecId, true);

    // === Scenario B: AI rewrites and renames file while keeping <meta name="moonxi-share-id"> ===
    const oldGuideRel = "notes/sync-protocol-v1.html";
    const oldGuideAbs = path.join(tmpVaultDir, oldGuideRel);
    fs.writeFileSync(
      oldGuideAbs,
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Sync Guide V1</title></head><body>GUIDE_V1_INITIAL</body></html>',
      "utf8",
    );
    const entryGuide = await store.ensureShareForPath(oldGuideRel);
    const idGuide = entryGuide.shareId;
    await store.writeEmbeddedShareIdToDisk(oldGuideRel, idGuide);
    await queue.scheduleSync(idGuide, true);

    const upgradedHtml = embedShareIdIntoHtml(
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Sync Guide V2</title></head><body>GUIDE_V2_UPGRADED</body></html>',
      idGuide,
    );
    fs.unlinkSync(oldGuideAbs);
    await store.onDelete(oldGuideRel);

    const newGuideRel = "notes/sync-protocol-v2-upgraded.html";
    const newGuideAbs = path.join(tmpVaultDir, newGuideRel);
    fs.writeFileSync(newGuideAbs, upgradedHtml, "utf8");

    const claimByMeta = await store.onCreate(newGuideRel);
    expect(claimByMeta.claimed).toBe(true);
    expect(claimByMeta.reason).toBe("embedded-id");
    expect(claimByMeta.entry?.shareId).toBe(idGuide);
    expect(store.findByPath(newGuideRel)?.shareId).toBe(idGuide);
    await queue.scheduleSync(idGuide, true);

    const checkGuideResp = await worker.fetch!(
      new Request(provider.buildPublicUrl(idGuide)),
      env,
      {} as ExecutionContext,
    );
    expect(await checkGuideResp.text()).toContain("GUIDE_V2_UPGRADED");

    // Startup `reconcileEmbeddedIds()` heals even if moved while Obsidian was closed
    const closedMoveRel = "notes/archived-sync-protocol-v2.html";
    fs.writeFileSync(path.join(tmpVaultDir, closedMoveRel), upgradedHtml, "utf8");
    fs.unlinkSync(newGuideAbs);
    const healedMetaCount = await store.reconcileEmbeddedIds();
    expect(healedMetaCount).toBe(1);
    expect(store.findByShareId(idGuide)?.path).toBe(closedMoveRel);

    // === Scenario C: Takeover existing link + Custom short slug with 302 alias chain ===
    const brandNewSpecRel = "notes/release-roadmap-rewrite.html";
    const brandNewSpecAbs = path.join(tmpVaultDir, brandNewSpecRel);
    fs.unlinkSync(autoRenamedSpecAbs);
    await store.onDelete(autoRenamedSpecRel);
    await store.updateEntry(fixedSpecId, {
      missingLocally: true,
      missingSince: new Date(Date.now() - 60_000).toISOString(),
    });

    fs.writeFileSync(
      brandNewSpecAbs,
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Release Roadmap Rewrite</title></head><body>ROADMAP_BRAND_NEW_REWRITE</body></html>',
      "utf8",
    );
    const accidentalTemp = await store.ensureShareForPath(brandNewSpecRel);
    const tempId = accidentalTemp.shareId;
    expect(tempId).not.toBe(fixedSpecId);
    await queue.scheduleSync(tempId, true);

    queue.cancelPendingForShare(tempId);
    const bound = await store.bindPathToExistingShare({
      vaultRelPath: brandNewSpecRel,
      targetShareId: fixedSpecId,
    });
    expect(bound.detachedTempShareId).toBe(tempId);
    await store.writeEmbeddedShareIdToDisk(brandNewSpecRel, fixedSpecId);
    await queue.scheduleSync(fixedSpecId, true);
    await provider.unpublish(tempId);
    await provider.upsertAlias(tempId, fixedSpecId);

    const restoredOrigResp = await worker.fetch!(
      new Request(provider.buildPublicUrl(fixedSpecId)),
      env,
      {} as ExecutionContext,
    );
    expect(restoredOrigResp.status).toBe(200);
    expect(await restoredOrigResp.text()).toContain("ROADMAP_BRAND_NEW_REWRITE");

    const tempRedirResp = await worker.fetch!(
      new Request(provider.buildPublicUrl(tempId)),
      env,
      {} as ExecutionContext,
    );
    expect(tempRedirResp.status).toBe(302);
    expect(tempRedirResp.headers.get("Location")).toBe(`/s/${fixedSpecId}/`);

    const renamedRes = await provider.renameShareId(fixedSpecId, "release-plan", true);
    expect(renamedRes.shareId).toBe("release-plan");
    expect(renamedRes.aliasCreated).toBe(true);
    await store.renameShareIdKey(fixedSpecId, "release-plan", true);
    await store.writeEmbeddedShareIdToDisk(brandNewSpecRel, "release-plan");
    await queue.scheduleSync("release-plan", true);

    expect(await store.readEmbeddedShareIdFromDisk(brandNewSpecRel)).toBe("release-plan");

    const slugPlanResp = await worker.fetch!(
      new Request(provider.buildPublicUrl("release-plan")),
      env,
      {} as ExecutionContext,
    );
    expect(slugPlanResp.status).toBe(200);
    expect(await slugPlanResp.text()).toContain('content="release-plan"');

    const oldFixedRedir = await worker.fetch!(
      new Request(provider.buildPublicUrl(fixedSpecId)),
      env,
      {} as ExecutionContext,
    );
    expect(oldFixedRedir.status).toBe(302);
    expect(oldFixedRedir.headers.get("Location")).toBe("/s/release-plan/");

    const oldTempRedir = await worker.fetch!(
      new Request(provider.buildPublicUrl(tempId)),
      env,
      {} as ExecutionContext,
    );
    expect(oldTempRedir.status).toBe(302);
    expect(oldTempRedir.headers.get("Location")).toBe("/s/release-plan/");

    const remoteShares = await provider.listShares();
    const remotePlan = remoteShares.find((s) => s.shareId === "release-plan");
    expect(remotePlan).toBeDefined();
    expect(remotePlan?.aliases.sort()).toEqual([fixedSpecId, tempId].sort());

    queue.dispose();
  });

  test("SYNC-01: full-head scanner recognizes <meta name=\"moonxi-share-id\"> placed after a 36 KB <style> block without 8 KB truncation", async () => {
    const store = createTestManifestStore(tmpVaultDir);
    await store.load();

    // Build a >= 36 KB <style> block BEFORE <meta name="moonxi-share-id">
    const largeCssRules = Array.from(
      { length: 900 },
      (_, idx) => `.doc-grid-cell-${idx} { padding: 6px 12px; border-color: #cbd5e1; }`,
    ).join("\n");
    expect(Buffer.byteLength(largeCssRules, "utf8")).toBeGreaterThanOrEqual(36 * 1024);

    const fixedId = "deep-head-share-01";
    const heavyHeadHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <style>${largeCssRules}</style>
  <meta name="moonxi-share-id" content="${fixedId}">
  <title>36KB Head Style Report</title>
</head>
<body><main>Deep head test</main></body>
</html>`;

    const origRel = "specs/orig-deep-head.html";
    const origAbs = path.join(tmpVaultDir, origRel);
    fs.mkdirSync(path.dirname(origAbs), { recursive: true });
    fs.writeFileSync(origAbs, heavyHeadHtml, "utf8");

    expect(await store.readEmbeddedShareIdFromDisk(origRel)).toBe(fixedId);

    const claimOrig = await store.onCreate(origRel);
    expect(claimOrig.claimed).toBe(true);
    expect(claimOrig.reason).toBe("embedded-id");
    expect(claimOrig.entry?.shareId).toBe(fixedId);

    // Move file across folders while offline/closed and run startup reconcileEmbeddedIds()
    const movedRel = "archive/specs/moved-deep-head-v2.html";
    const movedAbs = path.join(tmpVaultDir, movedRel);
    fs.mkdirSync(path.dirname(movedAbs), { recursive: true });
    fs.renameSync(origAbs, movedAbs);

    const healed = await store.reconcileEmbeddedIds();
    expect(healed).toBe(1);
    expect(store.findByShareId(fixedId)?.path).toBe(movedRel);
    expect(store.findByShareId(fixedId)?.missingLocally).toBeUndefined();
  });

  test("SYNC-02: reconcileWithRemote syncs remote aliases & metadata across 2 active shares, prunes 2 stale active:false ghosts, and preserves unsynced local shares", async () => {
    const provider = new CloudflareWorkerProvider({
      getEndpointUrl: () => ENDPOINT,
      getApiToken: () => API_TOKEN,
      transport: createWorkerBridgeTransport(env),
    });
    const store = createTestManifestStore(tmpVaultDir);
    await store.load();
    const queue = new ShareSyncQueue({
      manifestStore: store,
      provider,
      debounceMs: 10,
    });

    // 1. Publish 2 active main shares (`primaryShareId001` & `primaryShareId002`) and register remote aliases + password on Worker
    const mainARel = "docs/spec-primary-a.html";
    const mainBRel = "docs/spec-primary-b.html";
    fs.mkdirSync(path.join(tmpVaultDir, "docs"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpVaultDir, mainARel),
      "<!DOCTYPE html><html><head><title>主方案 A</title></head><body>MAIN_A</body></html>",
      "utf8",
    );
    fs.writeFileSync(
      path.join(tmpVaultDir, mainBRel),
      "<!DOCTYPE html><html><head><title>主方案 B</title></head><body>MAIN_B</body></html>",
      "utf8",
    );

    await store.upsert({
      shareId: "primaryShareId001",
      path: mainARel,
      active: true,
      hasPassword: false,
      updatedAt: new Date().toISOString(),
      pendingSync: true,
      assetHashes: {},
    });
    await store.upsert({
      shareId: "primaryShareId002",
      path: mainBRel,
      active: true,
      hasPassword: false,
      updatedAt: new Date().toISOString(),
      pendingSync: true,
      assetHashes: {},
    });
    await queue.scheduleSync("primaryShareId001", true);
    await queue.scheduleSync("primaryShareId002", true);

    await provider.upsertAlias("legacyAliasId0002", "primaryShareId001");
    await provider.upsertAlias("guide-v1-old", "primaryShareId001");
    await provider.upsertAlias("legacyShareId0001", "primaryShareId002");
    await provider.updatePassword("primaryShareId001", "team-pass-99");

    // 2. Seed local manifest with 2 stale `active: false` ghost entries + 1 unsynced brand-new local active share
    await store.upsert({
      shareId: "legacyAliasId0002",
      path: "docs/old-ghost-a.html",
      active: false,
      hasPassword: false,
      updatedAt: new Date().toISOString(),
      pendingSync: false,
      assetHashes: {},
    });
    await store.upsert({
      shareId: "legacyShareId0001",
      path: "docs/old-ghost-b.html",
      active: false,
      hasPassword: false,
      updatedAt: new Date().toISOString(),
      pendingSync: false,
      assetHashes: {},
    });
    await store.upsert({
      shareId: "local-unsynced-new",
      path: "docs/offline-draft.html",
      active: true,
      hasPassword: false,
      updatedAt: new Date().toISOString(),
      pendingSync: true,
      assetHashes: {},
    });

    const remoteShares = await provider.listShares();
    const recResult = await store.reconcileWithRemote(remoteShares);

    expect(recResult.updatedAliases).toBe(2);
    expect(recResult.prunedGhosts).toBe(2);
    expect(recResult.syncedMetadata).toBeGreaterThanOrEqual(1);

    const updatedA = store.findByShareId("primaryShareId001");
    const updatedB = store.findByShareId("primaryShareId002");
    expect(updatedA?.aliases).toEqual(["guide-v1-old", "legacyAliasId0002"]);
    expect(updatedA?.hasPassword).toBe(true);
    expect(updatedB?.aliases).toEqual(["legacyShareId0001"]);

    // Both `active: false` ghost entries are pruned cleanly
    expect(store.findByShareId("legacyAliasId0002")).toBeUndefined();
    expect(store.findByShareId("legacyShareId0001")).toBeUndefined();

    // Unsynced local active share is preserved intact
    expect(store.findByShareId("local-unsynced-new")?.active).toBe(true);
    expect(store.findByShareId("local-unsynced-new")?.pendingSync).toBe(true);

    queue.dispose();
  });

  test("SYNC-03: unmodified HTML + relative assets short-circuit via SHA-256 with skipped:true, zero PUT calls, preserved hasPassword/updatedAt, and 1-byte edit version bump", async () => {
    const requestsLog: Array<{ method: string; url: string }> = [];
    const provider = new CloudflareWorkerProvider({
      getEndpointUrl: () => ENDPOINT,
      getApiToken: () => API_TOKEN,
      transport: createWorkerBridgeTransport(env, (req) => {
        requestsLog.push({ method: req.method, url: req.url });
      }),
    });
    const store = createTestManifestStore(tmpVaultDir);
    await store.load();
    const queue = new ShareSyncQueue({
      manifestStore: store,
      provider,
      debounceMs: 10,
    });

    const relHtml = "reports/dedup.html";
    const absHtml = path.join(tmpVaultDir, relHtml);
    const absCss = path.join(tmpVaultDir, "reports", "styles", "base.css");
    fs.mkdirSync(path.dirname(absCss), { recursive: true });
    fs.writeFileSync(absCss, "body { font-family: sans-serif; }", "utf8");
    fs.writeFileSync(
      absHtml,
      '<!DOCTYPE html><html><head><title>Dedup Test</title><link rel="stylesheet" href="styles/base.css"></head><body>v1</body></html>',
      "utf8",
    );

    const entry = await store.ensureShareForPath(relHtml);
    const first = await queue.scheduleSync(entry.shareId, true);
    expect(first?.skipped).toBeUndefined();
    expect(first?.version).toBe(1);

    // Enable password protection & pin `updatedAt` to verify short-circuit preserves both fields untouched
    const pinnedUpdatedAt = "2026-12-27T16:00:00.000Z";
    await provider.updatePassword(entry.shareId, "keep-secret");
    await store.updateEntry(entry.shareId, {
      hasPassword: true,
      updatedAt: pinnedUpdatedAt,
    });

    // Trigger repeated sync with zero content or asset changes
    requestsLog.length = 0;
    const second = await queue.scheduleSync(entry.shareId, true);
    expect(second?.skipped).toBe(true);
    expect(second?.hasPassword).toBe(true);
    expect(second?.updatedAt).toBe(pinnedUpdatedAt);
    expect(
      requestsLog.filter((r) => r.method === "PUT" || r.method === "POST" || r.method === "DELETE"),
    ).toEqual([]);

    const afterSkipEntry = store.findByShareId(entry.shareId);
    expect(afterSkipEntry?.hasPassword).toBe(true);
    expect(afterSkipEntry?.updatedAt).toBe(pinnedUpdatedAt);

    const remoteStatusAfterSkip = await provider.getStatus(entry.shareId);
    expect(remoteStatusAfterSkip.version).toBe(1);

    // Modify 1 byte in HTML (`v1` -> `v2`) -> immediately re-uploads main HTML (zero redundant asset PUT) and bumps version to 2
    fs.writeFileSync(
      absHtml,
      '<!DOCTYPE html><html><head><title>Dedup Test</title><link rel="stylesheet" href="styles/base.css"></head><body>v2</body></html>',
      "utf8",
    );
    requestsLog.length = 0;
    const third = await queue.scheduleSync(entry.shareId, true);
    expect(third?.skipped).toBeUndefined();
    expect(third?.version).toBe(2);
    expect(requestsLog.filter((r) => r.method === "PUT").length).toBe(1);

    queue.dispose();
  });

  test("i18n.ts bilingual sentence-case strings, generateReadablePassphrase entropy, and MicroSoundEngine headless safety", () => {
    // 1. Chinese locale resolution via mocked Obsidian getLanguage()
    mockObsidianLang = "zh-CN";
    expect(resolveLocale()).toBe("zh");
    expect(resolveLocale("zh-TW")).toBe("zh");
    expect(t().copyLink).toBe("复制链接");
    expect(t().settingSoundsName).toBe("交互微拟音");

    // 2. English sentence-case locale resolution & concise copy check (no verbose multi-sentence bloat)
    mockObsidianLang = "en";
    expect(resolveLocale()).toBe("en");
    expect(resolveLocale("fr-FR")).toBe("en");
    const en = t();
    expect(en.copyLink).toBe("Copy link");
    expect(en.settingAutoSyncName).toBe("Auto sync on save");
    expect(en.settingSandboxName).toBe("Strict sandbox mode");
    expect(en.cmdToggleMode).toBe("Toggle HTML preview and source");
    for (const val of Object.values(en)) {
      if (typeof val === "string") {
        expect(val.length).toBeLessThanOrEqual(80);
        expect(val.toLowerCase()).not.toContain("this plugin");
      }
    }
    expect(formatRelativeSyncTime(new Date(Date.now() - 5 * 60_000).toISOString(), "en")).toBe(
      "Synced · 5m ago",
    );
    expect(formatRelativeSyncTime(new Date(Date.now() - 5 * 60_000).toISOString(), "zh")).toBe(
      "已同步 · 5 分钟前",
    );

    // 3. generateReadablePassphrase format, structure & high-entropy uniqueness across batch samples
    const samples = Array.from({ length: 24 }, () => generateReadablePassphrase(3));
    for (const sample of samples) {
      expect(sample).toMatch(/^[a-z]+-[a-z]+-\d{2}-[a-z]+$/);
    }
    expect(new Set(samples).size).toBe(samples.length);
    expect(generateReadablePassphrase(4)).toMatch(/^[a-z]+-[a-z]+-[a-z]+-\d{2}-[a-z]+$/);

    // 4. MicroSoundEngine silent degradation in non-AudioContext test runtime
    const engine = new MicroSoundEngine(() => true);
    expect(() => {
      engine.playCopy();
      engine.playPublish();
      engine.playToggle();
      engine.playRevoke();
      engine.dispose();
    }).not.toThrow();
  });

  test("[P1-2] & [P2-1]: concurrent ManifestStore.ensureShareForPath calls reuse a single shareId and provider.ts emits localized EN/ZH messages", async () => {
    const baseIo = createTempDiskVaultIO(tmpVaultDir);
    const raceRelPath = "reports/double-click-race.html";
    await baseIo.writeText(
      raceRelPath,
      "<!DOCTYPE html><html><head><title>Concurrent Share</title></head><body>Race Check</body></html>",
    );

    // Add deterministic async delay on disk reads/writes to maximize concurrent overlap
    const delayedIo: VaultIO = {
      ...baseIo,
      exists: async (relPath: string) => {
        await new Promise((r) => setTimeout(r, 12));
        return baseIo.exists(relPath);
      },
      readText: async (relPath: string) => {
        await new Promise((r) => setTimeout(r, 12));
        return baseIo.readText(relPath);
      },
      writeText: async (relPath: string, content: string) => {
        await new Promise((r) => setTimeout(r, 12));
        return baseIo.writeText(relPath, content);
      },
    };

    const store = new ManifestStore({
      io: delayedIo,
      manifestPath: TEST_MANIFEST_REL_PATH,
    });
    await store.load();

    const concurrentEntries = await Promise.all([
      store.ensureShareForPath("reports/double-click-race.html"),
      store.ensureShareForPath("/reports/double-click-race.html"),
      store.ensureShareForPath("reports\\double-click-race.html"),
      store.ensureShareForPath("reports/double-click-race.html"),
      store.ensureShareForPath("reports/double-click-race.html"),
      store.ensureShareForPath("reports/double-click-race.html"),
    ]);

    const uniqueShareIds = new Set(concurrentEntries.map((e) => e.shareId));
    expect(uniqueShareIds.size).toBe(1);
    expect(store.listAll().length).toBe(1);
    expect(store.findByPath(raceRelPath)?.shareId).toBe(concurrentEntries[0]!.shareId);

    // Verify [P2-1] provider.ts localized connection & error diagnostics in EN and ZH
    const transport = createWorkerBridgeTransport(env);
    let activeToken = API_TOKEN;
    const provider = new CloudflareWorkerProvider({
      getEndpointUrl: () => ENDPOINT,
      getApiToken: () => activeToken,
      transport,
    });

    mockObsidianLang = "en";
    const okEn = await provider.testConnection();
    expect(okEn).toEqual({ ok: true, message: "Connected, API token verified" });
    expect(okEn.message).not.toMatch(/[\u4e00-\u9fff]/);

    activeToken = "wrong_token";
    const unauthEn = await provider.testConnection();
    expect(unauthEn).toEqual({ ok: false, message: "API token rejected (401 unauthorized)" });
    expect(unauthEn.message).not.toMatch(/[\u4e00-\u9fff]/);

    mockObsidianLang = "zh-CN";
    const unauthZh = await provider.testConnection();
    expect(unauthZh).toEqual({ ok: false, message: "API 密钥校验未通过 (HTTP 401)" });

    activeToken = API_TOKEN;
    const okZh = await provider.testConnection();
    expect(okZh).toEqual({ ok: true, message: "连接正常，API 密钥验证通过" });
  });

  test("ShareSyncQueue.isSyncing returns false for unscheduled shares on startup, true during debounce and in-flight sync, and false after completion", async () => {
    let releaseInFlightPut: (() => void) | null = null;
    let notifyPutEntered: (() => void) | null = null;
    const putEnteredPromise = new Promise<void>((resolve) => {
      notifyPutEntered = resolve;
    });
    const inFlightGate = new Promise<void>((resolve) => {
      releaseInFlightPut = resolve;
    });

    const baseTransport = createWorkerBridgeTransport(env);
    const gatedTransport: HttpTransport = async (req) => {
      if (req.method === "PUT" && req.url.includes("/_api/shares/")) {
        notifyPutEntered?.();
        await inFlightGate;
      }
      return baseTransport(req);
    };

    const provider = new CloudflareWorkerProvider({
      getEndpointUrl: () => ENDPOINT,
      getApiToken: () => API_TOKEN,
      transport: gatedTransport,
    });

    const relHtmlPath = "reports/is-syncing-regression.html";
    const absHtmlPath = path.join(tmpVaultDir, relHtmlPath);
    fs.mkdirSync(path.dirname(absHtmlPath), { recursive: true });
    fs.writeFileSync(
      absHtmlPath,
      "<!DOCTYPE html><html><head><title>Sync Status Pill Regression</title></head><body>v1</body></html>",
      "utf8",
    );

    const store = createTestManifestStore(tmpVaultDir);
    await store.load();
    const entry = await store.ensureShareForPath(relHtmlPath);

    const queue = new ShareSyncQueue({
      manifestStore: store,
      provider,
      debounceMs: 50,
    });

    const observedStates: Array<{ state: string; syncingSnapshot: boolean }> = [];
    const unsubscribe = queue.onStateChange((changedId, state) => {
      if (changedId === entry.shareId) {
        observedStates.push({
          state,
          syncingSnapshot: queue.isSyncing(entry.shareId),
        });
      }
    });

    // 1. Fresh queue before any scheduleSync call MUST report false (regression for `undefined !== null`)
    expect(queue.isSyncing(entry.shareId)).toBe(false);
    expect(queue.isSyncing("untouched-share-id")).toBe(false);

    // 2. Immediately after debounced scheduleSync(shareId, false), debounceTimer is active -> isSyncing is true
    const syncPromise = queue.scheduleSync(entry.shareId, false);
    expect(queue.isSyncing(entry.shareId)).toBe(true);
    expect(queue.isSyncing("untouched-share-id")).toBe(false);

    // 3. Once debounce fires and worker is in-flight (`runningPromise !== null`), isSyncing remains true
    await putEnteredPromise;
    expect(queue.isSyncing(entry.shareId)).toBe(true);

    // 4. After sync finishes, isSyncing resets cleanly back to false both inside onStateChange("idle") and after await
    releaseInFlightPut?.();
    const result = await syncPromise;
    expect(result).not.toBeNull();
    expect(queue.isSyncing(entry.shareId)).toBe(false);
    expect(observedStates).toEqual([
      { state: "syncing", syncingSnapshot: true },
      { state: "idle", syncingSnapshot: false },
    ]);

    unsubscribe();
    queue.dispose();
  });

  test("HtmlFileView.onPaneMenu populates view actions on 'more-options', avoids duplicates on 'tab-header', and triggers workspace 'file-menu'", async () => {
    const { HtmlFileView } = await import("../plugin/src/htmlView");

    interface RecordedMenuItem {
      section: string;
      title: string;
      icon: string;
      clickHandler: (() => void) | null;
    }
    const createFakeMenu = () => {
      const items: RecordedMenuItem[] = [];
      return {
        items,
        addItem(cb: (item: unknown) => void) {
          const rec: RecordedMenuItem = {
            section: "",
            title: "",
            icon: "",
            clickHandler: null,
          };
          const builder = {
            setSection(sec: string) {
              rec.section = sec;
              return builder;
            },
            setTitle(title: string) {
              rec.title = title;
              return builder;
            },
            setIcon(icon: string) {
              rec.icon = icon;
              return builder;
            },
            onClick(fn: () => void) {
              rec.clickHandler = fn;
              return builder;
            },
          };
          cb(builder);
          items.push(rec);
          return this;
        },
      };
    };

    const triggeredEvents: Array<{ name: string; args: unknown[] }> = [];
    const fakeLeaf = {
      app: {
        scope: {},
        workspace: {
          trigger: (name: string, ...args: unknown[]) => {
            triggeredEvents.push({ name, args });
          },
        },
      },
    };

    const view = new HtmlFileView(fakeLeaf as never, { settings: { strictSandbox: false } } as never);

    // 1. Guard: no file loaded -> returns early without adding items or triggering file-menu
    const emptyMenu = createFakeMenu();
    view.onPaneMenu(emptyMenu as never, "more-options");
    expect(emptyMenu.items.length).toBe(0);
    expect(triggeredEvents.length).toBe(0);

    // 2. Load file & trigger 'more-options' in preview mode (ZH)
    const fakeFile = { path: "docs/report.html", basename: "report", extension: "html" };
    (view as unknown as { file: typeof fakeFile }).file = fakeFile;

    const invokedActions: string[] = [];
    view.toggleMode = async () => {
      invokedActions.push("toggleMode");
    };
    view.openFindBar = () => {
      invokedActions.push("openFindBar");
    };
    view.forceReload = async () => {
      invokedActions.push("forceReload");
    };
    view.zoomIn = () => {
      invokedActions.push("zoomIn");
    };
    view.zoomOut = () => {
      invokedActions.push("zoomOut");
    };
    view.resetZoom = () => {
      invokedActions.push("resetZoom");
    };
    view.printDocument = () => {
      invokedActions.push("printDocument");
    };

    mockObsidianLang = "zh-CN";
    const moreMenuZh = createFakeMenu();
    view.onPaneMenu(moreMenuZh as never, "more-options");

    expect(moreMenuZh.items.map(({ section, title, icon }) => ({ section, title, icon }))).toEqual([
      { section: "pane", title: "切换源码编辑", icon: "code" },
      { section: "pane", title: "页内查找", icon: "search" },
      { section: "pane", title: "重新加载页面", icon: "refresh-cw" },
      { section: "pane", title: "放大", icon: "zoom-in" },
      { section: "pane", title: "缩小", icon: "zoom-out" },
      { section: "pane", title: "重置缩放", icon: "rotate-ccw" },
      { section: "action", title: "打印或导出 PDF", icon: "printer" },
    ]);
    expect(triggeredEvents.length).toBe(1);
    expect(triggeredEvents[0]).toEqual({
      name: "file-menu",
      args: [moreMenuZh, fakeFile, "more-options", fakeLeaf],
    });

    for (const item of moreMenuZh.items) {
      item.clickHandler?.();
    }
    expect(invokedActions).toEqual([
      "toggleMode",
      "openFindBar",
      "forceReload",
      "zoomIn",
      "zoomOut",
      "resetZoom",
      "printDocument",
    ]);

    // 3. Source mode + English Sentence Case ('more-options') switches first item to 'Preview HTML' / 'eye'
    mockObsidianLang = "en";
    (view as unknown as { mode: "preview" | "source" }).mode = "source";
    const moreMenuEn = createFakeMenu();
    view.onPaneMenu(moreMenuEn as never, "more-options");
    expect(moreMenuEn.items.map(({ section, title, icon }) => ({ section, title, icon }))).toEqual([
      { section: "pane", title: "Preview HTML", icon: "eye" },
      { section: "pane", title: "Find in page", icon: "search" },
      { section: "pane", title: "Reload page", icon: "refresh-cw" },
      { section: "pane", title: "Zoom in", icon: "zoom-in" },
      { section: "pane", title: "Zoom out", icon: "zoom-out" },
      { section: "pane", title: "Reset zoom", icon: "rotate-ccw" },
      { section: "action", title: "Print or export PDF", icon: "printer" },
    ]);

    // 4. 'tab-header' context menu delegates directly to workspace 'file-menu' without duplicating pane items
    triggeredEvents.length = 0;
    const tabHeaderMenu = createFakeMenu();
    view.onPaneMenu(tabHeaderMenu as never, "tab-header");
    expect(tabHeaderMenu.items.length).toBe(0);
    expect(triggeredEvents).toEqual([
      {
        name: "file-menu",
        args: [tabHeaderMenu, fakeFile, "tab-header", fakeLeaf],
      },
    ]);
  });
});
