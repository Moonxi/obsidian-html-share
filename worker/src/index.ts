import {
  createShareAccessToken,
  formatShareSetCookie,
  hashPassword,
  resolveCookieSecret,
  verifyApiBearerAuth,
  verifyPassword,
  verifyShareAccessCookie,
} from "./auth";
import { resolveStaticAssetMime } from "./mime";
import { renderPasswordPageResponse } from "./passwordPage";
import {
  PUBLIC_OG_INJECT_MAX_BYTES,
  applyBaseSecurityHeaders,
  buildAliasRedirectResponse,
  buildNotFoundResponse,
  derivePublicHtmlResponseEtag,
  injectPublicOpenGraphTags,
  isValidShareId,
  matchesIfNoneMatch,
  resolveCorsHeaders,
  sanitizeAssetPath,
  toRfc7231Date,
} from "./security";
import {
  CHUNK_SIZE,
  type PasswordAction,
  ShareStorageError,
  allocateNextVersion,
  commitChunkedUpload,
  createVersionChunksStream,
  deleteShareAlias,
  deleteStaticAsset,
  getActiveShare,
  getShareAnyState,
  getShareAsset,
  listActiveSharesWithAliases,
  listAliasesForShare,
  listShareAssets,
  putMainHtmlDirect,
  putStaticAssetDirect,
  readVersionChunks,
  renameShareId,
  resolveAliasTarget,
  revokeAndDeleteShare,
  updateShareMetadata,
  upsertShareAlias,
  writeSingleUploadChunk,
} from "./storage";

export interface Env {
  DB: D1Database;
  API_TOKEN: string;
  COOKIE_SECRET?: string;
}

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  return new Response(JSON.stringify(body), { status, headers });
}

function decodeOptionalHeader(raw: string | null): string | undefined {
  if (raw === null) {
    return undefined;
  }
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function buildSharePublicUrl(requestUrl: URL, shareId: string): string {
  return `${requestUrl.origin}/s/${shareId}/`;
}

async function parsePasswordHeaders(headers: Headers): Promise<{
  action: PasswordAction;
  passwordHashToSet: string | null;
  error?: string;
}> {
  const rawAction = (headers.get("X-Share-Password-Action") ?? "keep").trim().toLowerCase();
  if (rawAction !== "keep" && rawAction !== "set" && rawAction !== "clear") {
    return { action: "keep", passwordHashToSet: null, error: "Invalid X-Share-Password-Action" };
  }
  if (rawAction === "set") {
    const rawPassword = decodeOptionalHeader(headers.get("X-Share-Password")) ?? "";
    if (!rawPassword || rawPassword.length === 0) {
      return { action: "set", passwordHashToSet: null, error: "Password cannot be empty when action is set" };
    }
    const hashed = await hashPassword(rawPassword);
    return { action: "set", passwordHashToSet: hashed };
  }
  return { action: rawAction, passwordHashToSet: null };
}

async function handlePublicShareRoute(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response> {
  const method = request.method.toUpperCase();
  const afterPrefix = url.pathname.slice("/s/".length);
  if (!afterPrefix) {
    return buildNotFoundResponse();
  }

  const slashIdx = afterPrefix.indexOf("/");
  if (slashIdx === -1) {
    const shareId = afterPrefix;
    if (!isValidShareId(shareId)) {
      return buildNotFoundResponse();
    }
    if (method !== "GET" && method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405 });
    }
    const active = await getActiveShare(env.DB, shareId);
    if (!active) {
      const aliasTarget = await resolveAliasTarget(env.DB, shareId);
      if (aliasTarget) {
        return buildAliasRedirectResponse(`/s/${aliasTarget.share_id}/${url.search}`);
      }
    }
    return buildAliasRedirectResponse(`/s/${shareId}/${url.search}`);
  }

  const shareId = afterPrefix.slice(0, slashIdx);
  const subPath = afterPrefix.slice(slashIdx + 1);
  if (!isValidShareId(shareId)) {
    return buildNotFoundResponse();
  }

  if (subPath === "_auth") {
    if (method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
    }
    return handleSharePasswordAuth(request, env, shareId);
  }

  if (method !== "GET" && method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  const share = await getActiveShare(env.DB, shareId);
  if (!share) {
    const aliasTarget = await resolveAliasTarget(env.DB, shareId);
    if (aliasTarget) {
      return buildAliasRedirectResponse(`/s/${aliasTarget.share_id}/${subPath}${url.search}`);
    }
    return buildNotFoundResponse();
  }

  const cookieSecret = resolveCookieSecret(env.COOKIE_SECRET, env.API_TOKEN);

  if (share.password_hash) {
    const authorized = await verifyShareAccessCookie({
      request,
      shareId,
      passwordHash: share.password_hash,
      cookieSecret,
    });
    if (!authorized) {
      if (subPath === "") {
        const pageResp = renderPasswordPageResponse({
          shareId,
          status: 401,
        });
        if (method === "HEAD") {
          return new Response(null, { status: pageResp.status, headers: pageResp.headers });
        }
        return pageResp;
      }
      return new Response("Unauthorized", {
        status: 401,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          "Cloudflare-CDN-Cache-Control": "no-store",
          "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
  }

  if (subPath === "") {
    const resolvedContentType = share.content_type || "text/html; charset=utf-8";
    const eligibleForPublicOg =
      !share.password_hash &&
      share.chunk_count <= 4 &&
      share.byte_size <= PUBLIC_OG_INJECT_MAX_BYTES &&
      resolvedContentType.toLowerCase().includes("text/html") &&
      Boolean(share.title && share.title.trim().length > 0);
    const responseEtag = await derivePublicHtmlResponseEtag(
      share.etag,
      share.title,
      eligibleForPublicOg,
    );

    const headers = new Headers();
    headers.set("Content-Type", resolvedContentType);
    headers.set("ETag", `"${responseEtag}"`);
    headers.set("Last-Modified", toRfc7231Date(share.updated_at));
    applyBaseSecurityHeaders(headers, true);

    if (matchesIfNoneMatch(request.headers.get("If-None-Match"), responseEtag)) {
      return new Response(null, { status: 304, headers });
    }

    if (method === "HEAD" && !eligibleForPublicOg) {
      headers.set("Content-Length", String(share.byte_size));
      return new Response(null, { status: 200, headers });
    }

    if (share.chunk_count > 4) {
      headers.set("Content-Length", String(share.byte_size));
      const stream = createVersionChunksStream(
        env.DB,
        shareId,
        "",
        share.active_version,
        share.chunk_count,
      );
      return new Response(stream, { status: 200, headers });
    }

    const htmlBytes = await readVersionChunks(
      env.DB,
      shareId,
      "",
      share.active_version,
      share.byte_size,
    );
    const finalBytes = eligibleForPublicOg
      ? injectPublicOpenGraphTags(htmlBytes, share.title)
      : htmlBytes;
    headers.set("Content-Length", String(finalBytes.byteLength));

    if (method === "HEAD") {
      return new Response(null, { status: 200, headers });
    }

    const bodyBuffer = new Uint8Array(finalBytes.byteLength);
    bodyBuffer.set(finalBytes);
    return new Response(bodyBuffer.buffer, { status: 200, headers });
  }

  const cleanAssetPath = sanitizeAssetPath(subPath);
  if (!cleanAssetPath) {
    return buildNotFoundResponse();
  }

  const asset = await getShareAsset(env.DB, shareId, cleanAssetPath);
  if (!asset) {
    return buildNotFoundResponse();
  }

  const assetHeaders = new Headers();
  assetHeaders.set("Content-Type", resolveStaticAssetMime(cleanAssetPath, asset.content_type));
  assetHeaders.set("ETag", `"${asset.etag}"`);
  assetHeaders.set("Last-Modified", toRfc7231Date(asset.updated_at));
  applyBaseSecurityHeaders(assetHeaders, false);

  if (matchesIfNoneMatch(request.headers.get("If-None-Match"), asset.etag)) {
    return new Response(null, { status: 304, headers: assetHeaders });
  }

  if (method === "HEAD") {
    assetHeaders.set("Content-Length", String(asset.byte_size));
    return new Response(null, { status: 200, headers: assetHeaders });
  }

  if (asset.chunk_count > 4) {
    assetHeaders.set("Content-Length", String(asset.byte_size));
    const stream = createVersionChunksStream(
      env.DB,
      shareId,
      cleanAssetPath,
      asset.active_version,
      asset.chunk_count,
    );
    return new Response(stream, { status: 200, headers: assetHeaders });
  }

  const assetBytes = await readVersionChunks(
    env.DB,
    shareId,
    cleanAssetPath,
    asset.active_version,
    asset.byte_size,
  );
  const assetBuffer = new Uint8Array(assetBytes.byteLength);
  assetBuffer.set(assetBytes);
  return new Response(assetBuffer.buffer, { status: 200, headers: assetHeaders });
}

async function handleSharePasswordAuth(
  request: Request,
  env: Env,
  shareId: string,
): Promise<Response> {
  const share = await getActiveShare(env.DB, shareId);
  if (!share) {
    return buildNotFoundResponse();
  }

  const contentType = (request.headers.get("Content-Type") ?? "").toLowerCase();
  const isJson = contentType.includes("application/json");
  let submittedPassword: string;

  try {
    if (isJson) {
      const payload = await request.json<{ password?: unknown }>();
      submittedPassword = typeof payload?.password === "string" ? payload.password : "";
    } else {
      const form = await request.formData();
      const val = form.get("password");
      submittedPassword = typeof val === "string" ? val : "";
    }
  } catch {
    submittedPassword = "";
  }

  if (!share.password_hash) {
    if (isJson) {
      return jsonResponse({ ok: true });
    }
    return new Response(null, {
      status: 303,
      headers: {
        Location: `/s/${shareId}/`,
        "Cache-Control": "no-store",
      },
    });
  }

  const valid =
    submittedPassword.length > 0 &&
    (await verifyPassword(submittedPassword, share.password_hash));

  if (!valid) {
    if (isJson) {
      return jsonResponse({ ok: false, error: "访问口令不正确" }, 401);
    }
    return renderPasswordPageResponse({
      shareId,
      errorMessage: "访问口令不正确，请重试",
      status: 401,
    });
  }

  const cookieSecret = resolveCookieSecret(env.COOKIE_SECRET, env.API_TOKEN);
  const token = await createShareAccessToken({
    shareId,
    passwordHash: share.password_hash,
    cookieSecret,
  });
  const setCookie = formatShareSetCookie(shareId, token);

  if (isJson) {
    return jsonResponse({ ok: true }, 200, { "Set-Cookie": setCookie });
  }

  return new Response(null, {
    status: 303,
    headers: {
      Location: `/s/${shareId}/`,
      "Set-Cookie": setCookie,
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
    },
  });
}

async function handleApiRoute(request: Request, env: Env, url: URL): Promise<Response> {
  const method = request.method.toUpperCase();
  const corsHeaders = resolveCorsHeaders(request);

  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  const authorized = await verifyApiBearerAuth(request, env.API_TOKEN);
  if (!authorized) {
    return jsonResponse({ ok: false, error: "Unauthorized" }, 401, corsHeaders);
  }

  // 1. GET /_api/shares — list all active shares with their aliases
  if (url.pathname === "/_api/shares" || url.pathname === "/_api/shares/") {
    if (method !== "GET") {
      return jsonResponse({ ok: false, error: "Method Not Allowed" }, 405, corsHeaders);
    }
    const items = await listActiveSharesWithAliases(env.DB);
    return jsonResponse(
      {
        ok: true,
        shares: items.map((item) => ({
          shareId: item.shareId,
          share_id: item.shareId,
          title: item.title,
          url: buildSharePublicUrl(url, item.shareId),
          etag: item.etag,
          byteSize: item.byteSize,
          byte_size: item.byteSize,
          hasPassword: item.hasPassword,
          has_password: item.hasPassword,
          updatedAt: item.updatedAt,
          updated_at: item.updatedAt,
          aliases: item.aliases,
        })),
      },
      200,
      corsHeaders,
    );
  }

  // 2. PUT / DELETE /_api/aliases/:aliasId — explicit alias management
  const aliasPrefix = "/_api/aliases/";
  if (url.pathname.startsWith(aliasPrefix)) {
    const aliasId = url.pathname.slice(aliasPrefix.length);
    if (!aliasId || aliasId.includes("/") || !isValidShareId(aliasId)) {
      return jsonResponse({ ok: false, error: "Invalid aliasId" }, 400, corsHeaders);
    }

    if (method === "PUT") {
      let body: { targetShareId?: unknown };
      try {
        body = await request.json<{ targetShareId?: unknown }>();
      } catch {
        return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400, corsHeaders);
      }
      const targetShareId =
        typeof body.targetShareId === "string" ? body.targetShareId.trim() : "";
      if (!isValidShareId(targetShareId)) {
        return jsonResponse({ ok: false, error: "Invalid targetShareId" }, 400, corsHeaders);
      }
      try {
        await upsertShareAlias(env.DB, { aliasId, targetShareId });
        return jsonResponse(
          {
            ok: true,
            aliasId,
            targetShareId,
            url: buildSharePublicUrl(url, targetShareId),
          },
          200,
          corsHeaders,
        );
      } catch (err) {
        const status = err instanceof ShareStorageError ? err.status : 400;
        const message = err instanceof Error ? err.message : "Failed to upsert alias";
        return jsonResponse({ ok: false, error: message }, status, corsHeaders);
      }
    }

    if (method === "DELETE") {
      const deleted = await deleteShareAlias(env.DB, aliasId);
      return jsonResponse({ ok: true, aliasId, deleted }, 200, corsHeaders);
    }

    return jsonResponse({ ok: false, error: "Method Not Allowed" }, 405, corsHeaders);
  }

  // 3. /_api/shares/:shareId[/...]
  const prefix = "/_api/shares/";
  if (!url.pathname.startsWith(prefix)) {
    return jsonResponse({ ok: false, error: "Not Found" }, 404, corsHeaders);
  }

  const rest = url.pathname.slice(prefix.length);
  const slashIdx = rest.indexOf("/");
  const shareId = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
  const subRoute = slashIdx === -1 ? "" : rest.slice(slashIdx + 1);

  if (!isValidShareId(shareId)) {
    return jsonResponse({ ok: false, error: "Invalid shareId" }, 400, corsHeaders);
  }

  if (subRoute === "") {
    if (method === "PUT") {
      const pw = await parsePasswordHeaders(request.headers);
      if (pw.error) {
        return jsonResponse({ ok: false, error: pw.error }, 400, corsHeaders);
      }
      const title = decodeOptionalHeader(request.headers.get("X-Share-Title"));
      const contentType =
        decodeOptionalHeader(request.headers.get("X-Share-Content-Type")) ??
        "text/html; charset=utf-8";
      const bytes = new Uint8Array(await request.arrayBuffer());
      const stored = await putMainHtmlDirect(env.DB, {
        shareId,
        bytes,
        title,
        contentType,
        passwordAction: pw.action,
        passwordHashToSet: pw.passwordHashToSet,
      });

      return jsonResponse(
        {
          ok: true,
          shareId,
          url: buildSharePublicUrl(url, shareId),
          etag: stored.etag,
          version: stored.version,
          byteSize: stored.byteSize,
          chunkCount: stored.chunkCount,
          hasPassword: stored.hasPassword,
          updatedAt: stored.updatedAt,
        },
        200,
        corsHeaders,
      );
    }

    if (method === "DELETE") {
      await revokeAndDeleteShare(env.DB, shareId);
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }

    return jsonResponse({ ok: false, error: "Method Not Allowed" }, 405, corsHeaders);
  }

  if (subRoute === "rename-id" && method === "POST") {
    let body: { newShareId?: unknown; keepOldAlias?: unknown };
    try {
      body = await request.json<{ newShareId?: unknown; keepOldAlias?: unknown }>();
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400, corsHeaders);
    }

    const newShareId = typeof body.newShareId === "string" ? body.newShareId.trim() : "";
    if (!isValidShareId(newShareId)) {
      return jsonResponse({ ok: false, error: "Invalid newShareId" }, 400, corsHeaders);
    }
    const keepOldAlias = body.keepOldAlias !== false;

    try {
      const renamed = await renameShareId(env.DB, {
        oldShareId: shareId,
        newShareId,
        keepOldAlias,
      });
      return jsonResponse(
        {
          ok: true,
          oldShareId: renamed.oldShareId,
          shareId: renamed.shareId,
          url: buildSharePublicUrl(url, renamed.shareId),
          aliasCreated: renamed.aliasCreated,
          updatedAt: renamed.updatedAt,
        },
        200,
        corsHeaders,
      );
    } catch (err) {
      const status = err instanceof ShareStorageError ? err.status : 400;
      const message = err instanceof Error ? err.message : "Failed to rename shareId";
      return jsonResponse({ ok: false, error: message }, status, corsHeaders);
    }
  }

  if (subRoute === "status" && method === "GET") {
    const share = await getShareAnyState(env.DB, shareId);
    if (!share || share.active !== 1) {
      return jsonResponse(
        {
          ok: true,
          shareId,
          active: false,
          etag: null,
          version: 0,
          hasPassword: false,
          updatedAt: null,
          assets: [],
          aliases: [],
        },
        200,
        corsHeaders,
      );
    }
    const [assets, aliases] = await Promise.all([
      listShareAssets(env.DB, shareId),
      listAliasesForShare(env.DB, shareId),
    ]);
    return jsonResponse(
      {
        ok: true,
        shareId,
        active: true,
        title: share.title,
        url: buildSharePublicUrl(url, shareId),
        etag: share.etag,
        version: share.active_version,
        byteSize: share.byte_size,
        hasPassword: Boolean(share.password_hash),
        updatedAt: share.updated_at,
        assets: assets.map((a) => ({ path: a.path, etag: a.etag })),
        aliases,
      },
      200,
      corsHeaders,
    );
  }

  if (subRoute === "meta" && method === "PATCH") {
    let body: { title?: unknown; password?: unknown };
    try {
      body = await request.json<{ title?: unknown; password?: unknown }>();
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400, corsHeaders);
    }

    const title = typeof body.title === "string" ? body.title : undefined;
    let updatePassword = false;
    let passwordHash: string | null = null;

    if (Object.prototype.hasOwnProperty.call(body, "password")) {
      if (body.password === null) {
        updatePassword = true;
        passwordHash = null;
      } else if (typeof body.password === "string") {
        if (body.password.length === 0) {
          return jsonResponse(
            { ok: false, error: "Password cannot be empty string; pass null to clear" },
            400,
            corsHeaders,
          );
        }
        updatePassword = true;
        passwordHash = await hashPassword(body.password);
      } else if (body.password !== undefined) {
        return jsonResponse({ ok: false, error: "Invalid password field" }, 400, corsHeaders);
      }
    }

    const updated = await updateShareMetadata(env.DB, {
      shareId,
      title,
      updatePassword,
      passwordHash,
    });
    if (!updated) {
      return jsonResponse({ ok: false, error: "Share not found" }, 404, corsHeaders);
    }

    return jsonResponse(
      {
        ok: true,
        shareId,
        title: updated.title,
        hasPassword: Boolean(updated.password_hash),
        updatedAt: updated.updated_at,
      },
      200,
      corsHeaders,
    );
  }

  if (subRoute === "upload/init" && method === "POST") {
    interface UploadInitPayload {
      assetPath?: unknown;
      title?: unknown;
      contentType?: unknown;
    }
    let body: UploadInitPayload;
    try {
      body = await request.json<UploadInitPayload>();
    } catch {
      body = {};
    }

    let assetPath = "";
    if (typeof body.assetPath === "string" && body.assetPath.length > 0) {
      const sanitized = sanitizeAssetPath(body.assetPath);
      if (!sanitized) {
        return jsonResponse({ ok: false, error: "Invalid assetPath" }, 400, corsHeaders);
      }
      assetPath = sanitized;
    }

    const version = await allocateNextVersion(env.DB, shareId, assetPath);
    return jsonResponse(
      {
        ok: true,
        shareId,
        assetPath,
        version,
        chunkSize: CHUNK_SIZE,
      },
      200,
      corsHeaders,
    );
  }

  if (subRoute === "upload/chunk" && method === "PUT") {
    const versionParam = url.searchParams.get("version") ?? "";
    const indexParam = url.searchParams.get("index") ?? "";
    const rawAsset = url.searchParams.get("asset") ?? "";

    const version = Number.parseInt(versionParam, 10);
    const chunkIndex = Number.parseInt(indexParam, 10);
    if (!Number.isInteger(version) || version < 1 || !Number.isInteger(chunkIndex) || chunkIndex < 0) {
      return jsonResponse({ ok: false, error: "Invalid version or chunk index" }, 400, corsHeaders);
    }

    let assetPath = "";
    if (rawAsset.length > 0) {
      const sanitized = sanitizeAssetPath(rawAsset);
      if (!sanitized) {
        return jsonResponse({ ok: false, error: "Invalid asset path" }, 400, corsHeaders);
      }
      assetPath = sanitized;
    }

    const bytes = new Uint8Array(await request.arrayBuffer());
    await writeSingleUploadChunk(env.DB, {
      shareId,
      assetPath,
      version,
      chunkIndex,
      bytes,
    });

    return jsonResponse(
      {
        ok: true,
        version,
        index: chunkIndex,
        byteSize: bytes.byteLength,
      },
      200,
      corsHeaders,
    );
  }

  if (subRoute === "upload/commit" && method === "POST") {
    interface UploadCommitPayload {
      version?: unknown;
      chunkCount?: unknown;
      byteSize?: unknown;
      etag?: unknown;
      assetPath?: unknown;
      title?: unknown;
      contentType?: unknown;
      passwordAction?: unknown;
      password?: unknown;
    }
    let body: UploadCommitPayload;
    try {
      body = await request.json<UploadCommitPayload>();
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400, corsHeaders);
    }

    const version = Number(body.version);
    const chunkCount = Number(body.chunkCount);
    const byteSize = Number(body.byteSize);
    const etag = typeof body.etag === "string" ? body.etag.trim() : "";

    if (
      !Number.isInteger(version) ||
      version < 1 ||
      !Number.isInteger(chunkCount) ||
      chunkCount < 0 ||
      !Number.isInteger(byteSize) ||
      byteSize < 0 ||
      !etag
    ) {
      return jsonResponse({ ok: false, error: "Invalid commit parameters" }, 400, corsHeaders);
    }

    let assetPath = "";
    if (typeof body.assetPath === "string" && body.assetPath.length > 0) {
      const sanitized = sanitizeAssetPath(body.assetPath);
      if (!sanitized) {
        return jsonResponse({ ok: false, error: "Invalid assetPath" }, 400, corsHeaders);
      }
      assetPath = sanitized;
    }

    const contentType =
      assetPath === ""
        ? typeof body.contentType === "string" && body.contentType.trim()
          ? body.contentType.trim()
          : "text/html; charset=utf-8"
        : resolveStaticAssetMime(
            assetPath,
            typeof body.contentType === "string" ? body.contentType : undefined,
          );

    const title = typeof body.title === "string" ? body.title : undefined;

    let passwordAction: PasswordAction = "keep";
    let passwordHashToSet: string | null = null;
    if (typeof body.passwordAction === "string") {
      const act = body.passwordAction.toLowerCase();
      if (act === "set") {
        if (typeof body.password !== "string" || body.password.length === 0) {
          return jsonResponse({ ok: false, error: "Password required for set" }, 400, corsHeaders);
        }
        passwordAction = "set";
        passwordHashToSet = await hashPassword(body.password);
      } else if (act === "clear") {
        passwordAction = "clear";
      }
    }

    try {
      const committed = await commitChunkedUpload(env.DB, {
        shareId,
        assetPath,
        version,
        chunkCount,
        byteSize,
        etag,
        title,
        contentType,
        passwordAction,
        passwordHashToSet,
      });

      return jsonResponse(
        {
          ok: true,
          shareId,
          assetPath,
          url: buildSharePublicUrl(url, shareId),
          etag: committed.etag,
          version: committed.version,
          byteSize: committed.byteSize,
          chunkCount: committed.chunkCount,
          hasPassword: committed.hasPassword,
          updatedAt: committed.updatedAt,
        },
        200,
        corsHeaders,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "Commit failed";
      return jsonResponse({ ok: false, error: message }, 400, corsHeaders);
    }
  }

  if (subRoute.startsWith("assets/")) {
    const rawAsset = subRoute.slice("assets/".length);
    const cleanAssetPath = sanitizeAssetPath(rawAsset);
    if (!cleanAssetPath) {
      return jsonResponse({ ok: false, error: "Disallowed or invalid asset path" }, 400, corsHeaders);
    }

    if (method === "PUT") {
      const explicitCt = decodeOptionalHeader(request.headers.get("X-Share-Content-Type"));
      const contentType = resolveStaticAssetMime(cleanAssetPath, explicitCt);
      const bytes = new Uint8Array(await request.arrayBuffer());
      const stored = await putStaticAssetDirect(env.DB, {
        shareId,
        assetPath: cleanAssetPath,
        bytes,
        contentType,
      });

      return jsonResponse(
        {
          ok: true,
          shareId,
          assetPath: cleanAssetPath,
          etag: stored.etag,
          version: stored.version,
          byteSize: stored.byteSize,
          chunkCount: stored.chunkCount,
          updatedAt: stored.updatedAt,
        },
        200,
        corsHeaders,
      );
    }

    if (method === "DELETE") {
      const existed = await deleteStaticAsset(env.DB, shareId, cleanAssetPath);
      return jsonResponse({ ok: true, deleted: existed }, 200, corsHeaders);
    }

    return jsonResponse({ ok: false, error: "Method Not Allowed" }, 405, corsHeaders);
  }

  return jsonResponse({ ok: false, error: "Not Found" }, 404, corsHeaders);
}

const worker: ExportedHandler<Env> = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();

    if (url.pathname === "/robots.txt" && (method === "GET" || method === "HEAD")) {
      return new Response(method === "HEAD" ? null : "User-agent: *\nDisallow: /\n", {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
        },
      });
    }

    if (url.pathname === "/_health" && (method === "GET" || method === "HEAD")) {
      const corsHeaders = resolveCorsHeaders(request);
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }

    if (url.pathname === "/_health" && method === "OPTIONS") {
      return new Response(null, { status: 204, headers: resolveCorsHeaders(request) });
    }

    if (url.pathname.startsWith("/_api/")) {
      return handleApiRoute(request, env, url);
    }

    if (url.pathname.startsWith("/s/")) {
      return handlePublicShareRoute(request, env, url);
    }

    return buildNotFoundResponse();
  },
};

export default worker;
