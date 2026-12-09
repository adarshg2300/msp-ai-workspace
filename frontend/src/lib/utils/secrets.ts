export type ClientSecretKind = 'gh' | 'jira' | 'api' | 'enc';

/**
 * Generates a cryptographically strong random secret in the browser via Web Crypto CSPRNG
 * (`window.crypto.getRandomValues`), matching `generateRandomSecret()` in `secretVault.ts`.
 */
export function generateClientRandomSecret(
  kind: ClientSecretKind,
  projectKey?: string
): string {
  const byteLength = kind === 'enc' ? 32 : 24;
  const bytes = new Uint8Array(byteLength);
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    throw new Error('Secure Web Crypto CSPRNG is unavailable in this environment.');
  }

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  if (kind === 'enc') return `msp_enc_${hex}`;
  if (kind === 'api') return `msp_api_${hex}`;

  const cleanKey = (projectKey || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 10);
  return cleanKey ? `whsec_${kind}_${cleanKey}_${hex}` : `whsec_${kind}_${hex}`;
}

export function isMaskedSecretPlaceholder(value?: string | null): boolean {
  const trimmed = (value || '').trim();
  if (!trimmed) return false;
  return trimmed.includes('••••') || /^[•*]{3,}/.test(trimmed) || trimmed.toUpperCase() === '[REDACTED]';
}
