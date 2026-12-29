import crypto from 'node:crypto';

const VAULT_PREFIX = 'enc:v1:';
const EPHEMERAL_KEY_SYMBOL = Symbol.for('msp.secretVault.ephemeralKey');

const WEAK_PLACEHOLDER_KEYS = new Set([
  'msp-local-dev-api-key',
  'change-me-strong-api-key',
  'msp_api_change_me',
  'changeme',
  'secret',
]);

type GlobalWithKey = typeof globalThis & {
  [EPHEMERAL_KEY_SYMBOL]?: Buffer;
};

function deriveKeyFromMaterial(material: string): Buffer {
  return crypto
    .createHash('sha256')
    .update(`${material}::msp-secret-vault-v1`, 'utf8')
    .digest();
}

function resolveCandidateKeys(): Buffer[] {
  const encKey = (process.env.MSP_ENCRYPTION_KEY || '').trim();
  const prevEncKey = (process.env.MSP_ENCRYPTION_KEY_PREVIOUS || '').trim();
  const apiKey = (process.env.MSP_API_KEY || '').trim();

  const keys: Buffer[] = [];
  if (encKey) keys.push(deriveKeyFromMaterial(encKey));
  if (prevEncKey && prevEncKey !== encKey) keys.push(deriveKeyFromMaterial(prevEncKey));
  if (apiKey && apiKey !== encKey && apiKey !== prevEncKey) {
    keys.push(deriveKeyFromMaterial(apiKey));
  }

  if (keys.length > 0) {
    return keys;
  }

  if (
    process.env.NODE_ENV === 'production' &&
    Boolean((process.env.DATABASE_URL || '').trim())
  ) {
    throw new Error(
      'MSP_ENCRYPTION_KEY or MSP_API_KEY must be configured in production to encrypt project secrets at rest.'
    );
  }

  // Non-production / test fallback: ephemeral CSPRNG key (never a hardcoded string)
  const g = globalThis as GlobalWithKey;
  if (!g[EPHEMERAL_KEY_SYMBOL]) {
    g[EPHEMERAL_KEY_SYMBOL] = crypto.randomBytes(32);
  }
  return [g[EPHEMERAL_KEY_SYMBOL]];
}

function resolveMasterKey(): Buffer {
  return resolveCandidateKeys()[0];
}

export interface VaultSecurityStatus {
  encryptionAlgorithm: 'AES-256-GCM';
  encryptionConfigured: boolean;
  encryptionSource: 'MSP_ENCRYPTION_KEY' | 'MSP_API_KEY' | 'ephemeral';
  usingWeakDefaultKey: boolean;
  apiKeyConfigured: boolean;
}

/**
 * Inspects backend vault & API authentication configuration without leaking key material.
 */
export function getVaultSecurityStatus(): VaultSecurityStatus {
  const encKey = (process.env.MSP_ENCRYPTION_KEY || '').trim();
  const apiKey = (process.env.MSP_API_KEY || '').trim();

  const encryptionSource: VaultSecurityStatus['encryptionSource'] = encKey
    ? 'MSP_ENCRYPTION_KEY'
    : apiKey
    ? 'MSP_API_KEY'
    : 'ephemeral';

  const activeMaterial = encKey || apiKey;
  const usingWeakDefaultKey =
    !activeMaterial || WEAK_PLACEHOLDER_KEYS.has(activeMaterial.toLowerCase());

  return {
    encryptionAlgorithm: 'AES-256-GCM',
    encryptionConfigured: Boolean(encKey || apiKey),
    encryptionSource,
    usingWeakDefaultKey,
    apiKeyConfigured: Boolean(apiKey && !WEAK_PLACEHOLDER_KEYS.has(apiKey.toLowerCase())),
  };
}

/**
 * Encrypts a secret string with AES-256-GCM using a random 12-byte IV.
 * Returns `undefined` for empty inputs and is idempotent on already-encrypted values.
 */
export function encryptSecret(plaintext?: string | null): string | undefined {
  const clean = (plaintext ?? '').trim();
  if (!clean) return undefined;
  if (clean.startsWith(VAULT_PREFIX)) return clean;

  const key = resolveMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return `${VAULT_PREFIX}${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypts a stored AES-256-GCM secret (`enc:v1:...`), or returns legacy plaintext cleanly.
 */
export function decryptSecret(stored?: string | null): string {
  const clean = (stored ?? '').trim();
  if (!clean) return '';
  if (!clean.startsWith(VAULT_PREFIX)) return clean;

  const payload = clean.slice(VAULT_PREFIX.length);
  const parts = payload.split(':');
  if (parts.length !== 3) return '';

  const [ivHex, tagHex, cipherHex] = parts;
  let iv: Buffer;
  let tag: Buffer;
  let ciphertext: Buffer;
  try {
    iv = Buffer.from(ivHex, 'hex');
    tag = Buffer.from(tagHex, 'hex');
    ciphertext = Buffer.from(cipherHex, 'hex');
  } catch {
    return '';
  }

  let candidateKeys: Buffer[];
  try {
    candidateKeys = resolveCandidateKeys();
  } catch (err) {
    console.warn(
      '[secretVault] Cannot resolve decryption key:',
      err instanceof Error ? err.message : 'unknown error'
    );
    return '';
  }

  for (const key of candidateKeys) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return decrypted.toString('utf8');
    } catch {
      // Try next candidate key (e.g. rotated MSP_API_KEY -> MSP_ENCRYPTION_KEY)
    }
  }

  console.warn('[secretVault] Failed to decrypt stored secret (encryption key may have rotated).');
  return '';
}

/**
 * Returns true if the string looks like a masked UI display preview (`xxxx••••yyyy`).
 */
export function isMaskedSecretPlaceholder(value?: string | null): boolean {
  return Boolean(value && value.includes('••••'));
}

/**
 * Returns a non-reversible masked preview (e.g. `ghp_••••9f2a`) safe for UI display.
 */
export function maskSecret(plaintext?: string | null): string {
  const clean = (plaintext ?? '').trim();
  if (!clean) return '';
  if (clean.length <= 8) return '••••••••';
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

/**
 * Generates a cryptographically random secret using CSPRNG (192-bit or 256-bit entropy).
 */
export function generateRandomSecret(
  kind: 'gh' | 'jira' | 'api' | 'enc',
  projectKey = ''
): string {
  if (kind === 'enc') {
    return `msp_enc_${crypto.randomBytes(32).toString('hex')}`;
  }
  const hex = crypto.randomBytes(24).toString('hex');
  if (kind === 'api') return `msp_api_${hex}`;
  const cleanKey = projectKey
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 10);
  return cleanKey ? `whsec_${kind}_${cleanKey}_${hex}` : `whsec_${kind}_${hex}`;
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    return true;
  }

  // IPv4 literal checks (RFC1918, loopback, link-local / cloud metadata 169.254.0.0/16)
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  }

  // IPv6 ULA / link-local
  if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) {
    return true;
  }
  return false;
}

/**
 * Validates external integration base URLs (e.g. Jira Cloud site URL) against SSRF.
 * Requires HTTPS and blocks localhost, link-local metadata endpoints, and private network IPs.
 */
export function validateExternalHttpsUrl(
  rawUrl: string
): { ok: true; normalized: string } | { ok: false; error: string } {
  const clean = (rawUrl || '').trim();
  if (!clean) return { ok: true, normalized: '' };

  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    return {
      ok: false,
      error: `Invalid URL "${clean}". Enter a valid HTTPS URL (e.g. https://your-team.atlassian.net).`,
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: `Integration URL "${clean}" must use HTTPS for credential security.`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error: 'Integration URL must not embed username or password credentials.',
    };
  }

  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    return {
      ok: false,
      error: `Integration URL host "${parsed.hostname}" is a private or loopback address and is blocked.`,
    };
  }

  const normalized = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
  return { ok: true, normalized };
}

/**
 * Redacts API keys, GitHub PATs, Jira tokens, webhook secrets, and known secrets from logs/errors.
 */
export function redactSecretsInText(
  text: string,
  extraSecrets: Array<string | undefined | null> = []
): string {
  let out = text || '';
  for (const sec of extraSecrets) {
    const clean = (sec ?? '').trim();
    if (clean.length >= 6) {
      out = out.split(clean).join('[REDACTED]');
    }
  }
  out = out
    .replace(/\b(github_pat_[A-Za-z0-9_]{10,})\b/g, '[REDACTED_GITHUB_PAT]')
    .replace(/\b(gh[pousr]_[A-Za-z0-9_]{10,})\b/g, '[REDACTED_GITHUB_TOKEN]')
    .replace(/\b(glpat-[A-Za-z0-9_-]{8,})\b/g, '[REDACTED_GITLAB_TOKEN]')
    .replace(/\b(AIza[A-Za-z0-9_-]{16,})\b/g, '[REDACTED_GEMINI_KEY]')
    .replace(/\b(gsk_[A-Za-z0-9_]{12,})\b/g, '[REDACTED_GROQ_KEY]')
    .replace(/\b(sk-ant-[A-Za-z0-9_-]{12,})\b/g, '[REDACTED_ANTHROPIC_KEY]')
    .replace(/\b(ATATT[A-Za-z0-9_=-]{12,})\b/g, '[REDACTED_JIRA_TOKEN]')
    .replace(/\b(whsec_[A-Za-z0-9_-]{12,})\b/g, '[REDACTED_WEBHOOK_SECRET]')
    .replace(/\b(msp_(?:api|enc)_[A-Za-z0-9_-]{12,})\b/g, '[REDACTED_MSP_KEY]')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._-]{10,}/gi, '$1[REDACTED]')
    .replace(/\b(Basic\s+)[A-Za-z0-9+/=]{10,}/gi, '$1[REDACTED]')
    .replace(/([?&]key=)[^&\s]+/gi, '$1[REDACTED]');
  return out;
}
