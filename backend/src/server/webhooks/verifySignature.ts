import crypto from 'node:crypto';

const BOT_ACTORS = new Set([
  'msp-ai-bot',
  'msp-ai-developer',
  'msp-ai-tester',
  'msp-ai-reviewer',
  'msp-ai-merger',
  'msp-ai-developer[bot]',
  'msp-ai-tester[bot]',
  'msp-ai-reviewer[bot]',
  'msp-ai-merger[bot]',
]);

const recentDeliveries = new Map<string, number>();
const DEDUP_TTL_MS = 10 * 60 * 1000;

export function computeHmacSha256(payload: string, secret: string): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('hex')}`;
}

export function verifyHmacSha256(
  rawBody: string,
  signatureHeader: string | null,
  secret: string
): boolean {
  if (!signatureHeader || !secret) return false;
  const expected = computeHmacSha256(rawBody, secret);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(signatureHeader.trim(), 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export function isBotActor(actorName?: string | null): boolean {
  if (!actorName) return false;
  const normalized = actorName.trim().toLowerCase();
  return BOT_ACTORS.has(normalized) || normalized.endsWith('[bot]');
}

export function recordDeliveryIfNew(deliveryId: string): { duplicate: boolean } {
  const now = Date.now();
  recentDeliveries.forEach((ts, key) => {
    if (now - ts > DEDUP_TTL_MS) {
      recentDeliveries.delete(key);
    }
  });

  if (recentDeliveries.has(deliveryId)) {
    return { duplicate: true };
  }
  recentDeliveries.set(deliveryId, now);
  return { duplicate: false };
}

export function clearDeliveryCacheForTest(): void {
  recentDeliveries.clear();
}
