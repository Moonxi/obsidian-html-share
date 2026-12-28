const encoder = new TextEncoder();

export const SHARE_COOKIE_MAX_AGE = 2_592_000; // 30 days
const DEFAULT_PBKDF2_ITERATIONS = 100_000;
const MIN_PBKDF2_ITERATIONS = 10_000;
const MAX_PBKDF2_ITERATIONS = 100_000;

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-256", toArrayBuffer(data));
  return new Uint8Array(digest);
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  return bytesToHex(await sha256Bytes(data));
}

export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) {
    const av = i < a.length ? (a[i] ?? 0) : 0;
    const bv = i < b.length ? (b[i] ?? 0) : 0;
    diff |= av ^ bv;
  }
  return diff === 0;
}

export async function timingSafeEqualString(a: string, b: string): Promise<boolean> {
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  const [aHash, bHash] = await Promise.all([sha256Bytes(aBytes), sha256Bytes(bBytes)]);
  const hashesMatch = timingSafeEqualBytes(aHash, bHash);
  const lengthsMatch = aBytes.byteLength === bBytes.byteLength;
  return hashesMatch && lengthsMatch;
}

export async function verifyApiBearerAuth(
  request: Request,
  expectedToken: string | undefined,
): Promise<boolean> {
  if (!expectedToken || expectedToken.trim().length === 0) {
    return false;
  }
  const header = request.headers.get("Authorization") ?? "";
  if (!header.startsWith("Bearer ")) {
    return false;
  }
  const provided = header.slice("Bearer ".length).trim();
  if (!provided) {
    return false;
  }
  return timingSafeEqualString(provided, expectedToken.trim());
}

async function derivePbkdf2Sha256(
  password: string,
  salt: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(encoder.encode(password)),
    { name: "PBKDF2" },
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: toArrayBuffer(salt),
      iterations,
    },
    keyMaterial,
    256,
  );
  return new Uint8Array(bits);
}

export async function hashPassword(
  password: string,
  iterations = DEFAULT_PBKDF2_ITERATIONS,
): Promise<string> {
  const safeIterations = Math.min(
    MAX_PBKDF2_ITERATIONS,
    Math.max(MIN_PBKDF2_ITERATIONS, Math.floor(iterations)),
  );
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const derived = await derivePbkdf2Sha256(password, salt, safeIterations);
  return `pbkdf2_sha256$${safeIterations}$${bytesToHex(salt)}$${bytesToHex(derived)}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") {
    return false;
  }
  const iterations = Number.parseInt(parts[1] ?? "", 10);
  if (
    !Number.isFinite(iterations) ||
    iterations < 1_000 ||
    iterations > MAX_PBKDF2_ITERATIONS
  ) {
    return false;
  }
  const salt = hexToBytes(parts[2] ?? "");
  const expected = hexToBytes(parts[3] ?? "");
  if (!salt || !expected || salt.length < 8 || expected.length !== 32) {
    return false;
  }
  const actual = await derivePbkdf2Sha256(password, salt, iterations);
  return timingSafeEqualBytes(actual, expected);
}

export async function computePasswordHashPrefix(passwordHash: string): Promise<string> {
  const fullDigest = await sha256Hex(encoder.encode(passwordHash));
  return fullDigest.slice(0, 24);
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(encoder.encode(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, toArrayBuffer(encoder.encode(message)));
  return bytesToHex(new Uint8Array(sig));
}

export function getShareCookieName(shareId: string): string {
  return `mx_share_${shareId}`;
}

export function resolveCookieSecret(cookieSecret?: string, apiToken?: string): string {
  if (cookieSecret && cookieSecret.trim().length > 0) {
    return cookieSecret.trim();
  }
  if (apiToken && apiToken.trim().length > 0) {
    return `mx-cookie-fallback::${apiToken.trim()}`;
  }
  return "";
}

export async function createShareAccessToken(params: {
  shareId: string;
  passwordHash: string;
  cookieSecret: string;
  nowSeconds?: number;
  maxAgeSeconds?: number;
}): Promise<string> {
  const now = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const maxAge = params.maxAgeSeconds ?? SHARE_COOKIE_MAX_AGE;
  const exp = now + maxAge;
  const pwPrefix = await computePasswordHashPrefix(params.passwordHash);
  const payload = `${params.shareId}.${pwPrefix}.${exp}`;
  const sig = await hmacSha256Hex(params.cookieSecret, payload);
  return `${pwPrefix}.${exp}.${sig}`;
}

export function parseCookieHeader(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) {
    return out;
  }
  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const eqIndex = pair.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const name = pair.slice(0, eqIndex).trim();
    const val = pair.slice(eqIndex + 1).trim();
    if (name) {
      out[name] = val;
    }
  }
  return out;
}

export async function verifyShareAccessCookie(params: {
  request: Request;
  shareId: string;
  passwordHash: string;
  cookieSecret: string;
  nowSeconds?: number;
}): Promise<boolean> {
  if (!params.cookieSecret) {
    return false;
  }
  const cookies = parseCookieHeader(params.request.headers.get("Cookie"));
  const cookieName = getShareCookieName(params.shareId);
  const token = cookies[cookieName];
  if (!token) {
    return false;
  }

  const segments = token.split(".");
  if (segments.length !== 3) {
    return false;
  }
  const [pwPrefix, expRaw, providedSig] = segments;
  if (!pwPrefix || !expRaw || !providedSig || !/^\d+$/.test(expRaw)) {
    return false;
  }

  const exp = Number.parseInt(expRaw, 10);
  const now = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isFinite(exp) || exp <= now) {
    return false;
  }

  const expectedPrefix = await computePasswordHashPrefix(params.passwordHash);
  const expectedPayload = `${params.shareId}.${expectedPrefix}.${exp}`;
  const expectedSig = await hmacSha256Hex(params.cookieSecret, expectedPayload);

  const prefixMatches = await timingSafeEqualString(pwPrefix, expectedPrefix);
  const sigMatches = await timingSafeEqualString(providedSig, expectedSig);
  return prefixMatches && sigMatches;
}

export function formatShareSetCookie(shareId: string, token: string): string {
  const name = getShareCookieName(shareId);
  return `${name}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/s/${shareId}/; Max-Age=${SHARE_COOKIE_MAX_AGE}`;
}
