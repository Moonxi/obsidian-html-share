const STATIC_ASSET_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".json": "application/json; charset=utf-8",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
};

const FORBIDDEN_EXTENSIONS = new Set([".md", ".html", ".htm"]);

export function getExtensionLower(filePath: string): string {
  const lastSlash = filePath.lastIndexOf("/");
  const fileName = lastSlash >= 0 ? filePath.slice(lastSlash + 1) : filePath;
  const dotIndex = fileName.lastIndexOf(".");
  if (dotIndex <= 0) {
    return "";
  }
  return fileName.slice(dotIndex).toLowerCase();
}

export function isAllowedStaticAssetExtension(filePath: string): boolean {
  const ext = getExtensionLower(filePath);
  if (!ext || FORBIDDEN_EXTENSIONS.has(ext)) {
    return false;
  }
  return Object.prototype.hasOwnProperty.call(STATIC_ASSET_MIME_BY_EXT, ext);
}

export function resolveStaticAssetMime(filePath: string, explicitContentType?: string | null): string {
  const ext = getExtensionLower(filePath);
  const canonical = STATIC_ASSET_MIME_BY_EXT[ext];
  if (canonical) {
    return canonical;
  }
  if (explicitContentType && explicitContentType.trim().length > 0) {
    return explicitContentType.trim();
  }
  return "application/octet-stream";
}

export const ALLOWED_STATIC_EXTENSIONS = Object.freeze(Object.keys(STATIC_ASSET_MIME_BY_EXT));
