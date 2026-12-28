import zlib from 'node:zlib';
import { validateExternalHttpsUrl } from '@/server/security/secretVault';

export interface RawClarificationAttachment {
  name: string;
  mimeType?: string;
  contentBase64?: string;
  textContent?: string;
}

export interface ExtractedAttachmentSummary {
  name: string;
  kind: 'pdf' | 'doc' | 'url';
  summary: string;
  url?: string;
  char_count: number;
}

function normalizeWhitespace(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\t\f\v]+/g, ' ')
    .replace(/[ ]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function unescapePdfString(raw: string): string {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\')
    .replace(/\\([0-7]{1,3})/g, (_, oct: string) => String.fromCharCode(parseInt(oct, 8)));
}

function extractTextOperatorsFromPdfChunk(chunk: string): string[] {
  const pieces: string[] = [];

  // Match PDF text arrays: [(Hello) -20 (World)] TJ
  const tjArrayRe = /\[((?:[^\]\\]|\\.)*)\]\s*TJ/g;
  let m: RegExpExecArray | null;
  while ((m = tjArrayRe.exec(chunk)) !== null) {
    const inner = m[1];
    const litRe = /\(((?:[^()\\]|\\.)*)\)/g;
    let lm: RegExpExecArray | null;
    const parts: string[] = [];
    while ((lm = litRe.exec(inner)) !== null) {
      parts.push(unescapePdfString(lm[1]));
    }
    if (parts.length > 0) pieces.push(parts.join(''));
  }

  // Match single literal text operators: (Some text) Tj / '
  const tjSingleRe = /\(((?:[^()\\]|\\.)*)\)\s*(?:Tj|')/g;
  while ((m = tjSingleRe.exec(chunk)) !== null) {
    const val = unescapePdfString(m[1]).trim();
    if (val) pieces.push(val);
  }

  return pieces;
}

/**
 * Pure-Node, zero-dependency PDF text extractor.
 * Inflates /FlateDecode streams with built-in zlib and extracts Tj/TJ text operators,
 * falling back to printable ASCII sequences for uncompressed or hybrid PDFs.
 */
export function extractTextFromPdfBuffer(buffer: Buffer): string {
  if (!buffer || buffer.length === 0) return '';
  const latin = buffer.toString('latin1');
  const extracted: string[] = [];

  // 1. Scan all stream ... endstream blocks and attempt zlib inflate for compressed PDF text
  let pos = 0;
  while (pos < latin.length) {
    const streamIdx = latin.indexOf('stream', pos);
    if (streamIdx === -1) break;
    let dataStart = streamIdx + 6;
    if (latin[dataStart] === '\r' && latin[dataStart + 1] === '\n') dataStart += 2;
    else if (latin[dataStart] === '\n' || latin[dataStart] === '\r') dataStart += 1;

    const endIdx = latin.indexOf('endstream', dataStart);
    if (endIdx === -1) break;

    const rawSlice = buffer.subarray(dataStart, endIdx);
    let decoded = '';
    try {
      decoded = zlib.inflateSync(rawSlice).toString('latin1');
    } catch {
      try {
        decoded = zlib.inflateRawSync(rawSlice).toString('latin1');
      } catch {
        decoded = rawSlice.toString('latin1');
      }
    }

    const ops = extractTextOperatorsFromPdfChunk(decoded);
    if (ops.length > 0) {
      extracted.push(ops.join(' '));
    }
    pos = endIdx + 9;
  }

  // 2. Also scan top-level uncompressed PDF text operators
  if (extracted.length === 0) {
    const directOps = extractTextOperatorsFromPdfChunk(latin);
    if (directOps.length > 0) {
      extracted.push(directOps.join(' '));
    }
  }

  // 3. Fallback: printable readable text runs (skipping PDF structural tokens)
  if (extracted.length === 0) {
    const fallbackRuns = latin
      .match(/[A-Za-z0-9][A-Za-z0-9 ,.;:_\-/'"{}[\]()@#$%&*+=!?]{18,}/g)
      ?.filter(
        (run) =>
          !/^(?:endobj|endstream|stream|xref|trailer|startxref|\/Type|\/Filter|\/Length)/i.test(
            run.trim()
          )
      );
    if (fallbackRuns && fallbackRuns.length > 0) {
      extracted.push(fallbackRuns.slice(0, 80).join('\n'));
    }
  }

  return normalizeWhitespace(extracted.join('\n'));
}

function stripHtmlToText(html: string): string {
  return normalizeWhitespace(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<\/(p|div|li|h[1-6]|tr|br|section|article)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
  );
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'will', 'should',
  'into', 'when', 'where', 'what', 'which', 'about', 'after', 'before', 'their',
  'there', 'these', 'those', 'being', 'been', 'also', 'only', 'just', 'more',
  'some', 'such', 'than', 'then', 'them', 'they', 'your', 'user', 'users',
]);

function tokenizeKeywords(text: string): Set<string> {
  const words = (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9_./-]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  return new Set(words);
}

/**
 * Selects only the most relevant paragraphs/sections from a potentially huge
 * document/PDF so we never blow up LLM input tokens (default cap: 1,600 chars ~= 400 tokens).
 */
export function selectRelevantDocumentSnippet(
  fullText: string,
  queryHint: string,
  maxChars = 1600
): string {
  const clean = normalizeWhitespace(fullText);
  if (!clean) return '';
  if (clean.length <= maxChars) return clean;

  const queryKeywords = tokenizeKeywords(queryHint);
  const rawChunks = clean
    .split(/\n{2,}/)
    .map((c) => c.trim())
    .filter((c) => c.length >= 15);

  if (rawChunks.length <= 1) {
    return `${clean.slice(0, maxChars - 30).trim()} ... [trimmed]`;
  }

  const scored = rawChunks.map((chunk, idx) => {
    const chunkTokens = tokenizeKeywords(chunk);
    let overlap = 0;
    for (const kw of queryKeywords) {
      if (chunkTokens.has(kw)) overlap += 1;
    }
    // Slight preference for headings / API / schema / rules lines
    const structureBonus =
      /(?:^#|GET |POST |PUT |PATCH |DELETE |CREATE TABLE|schema|endpoint|rule|requirement|acceptance|must |never )/im.test(
        chunk
      )
        ? 1.2
        : 0;
    const introBonus = idx === 0 ? 0.5 : 0;
    return {
      idx,
      chunk,
      score: overlap * 2 + structureBonus + introBonus,
    };
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);

  const selected: Array<{ idx: number; chunk: string }> = [];
  let total = 0;
  for (const item of scored) {
    if (total + item.chunk.length + 2 > maxChars) {
      if (selected.length === 0) {
        selected.push({ idx: item.idx, chunk: item.chunk.slice(0, maxChars - 20) });
      }
      continue;
    }
    selected.push({ idx: item.idx, chunk: item.chunk });
    total += item.chunk.length + 2;
    if (total >= maxChars * 0.85) break;
  }

  selected.sort((a, b) => a.idx - b.idx);
  return selected.map((s) => s.chunk).join('\n\n').slice(0, maxChars);
}

function summarizeOpenApiJson(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw) as {
      openapi?: string;
      swagger?: string;
      info?: { title?: string; version?: string };
      paths?: Record<string, Record<string, { summary?: string; description?: string }>>;
      components?: { schemas?: Record<string, unknown> };
    };
    if (!parsed || (!parsed.openapi && !parsed.swagger && !parsed.paths)) return null;
    const lines: string[] = [];
    if (parsed.info?.title) {
      lines.push(`OpenAPI Spec: ${parsed.info.title} (${parsed.info.version || 'v1'})`);
    }
    if (parsed.paths) {
      lines.push('Endpoints:');
      for (const [p, methods] of Object.entries(parsed.paths).slice(0, 40)) {
        for (const [m, op] of Object.entries(methods || {})) {
          if (!['get', 'post', 'put', 'patch', 'delete'].includes(m.toLowerCase())) continue;
          const desc = op?.summary || op?.description || '';
          lines.push(`- ${m.toUpperCase()} ${p}${desc ? `: ${desc.slice(0, 100)}` : ''}`);
        }
      }
    }
    if (parsed.components?.schemas) {
      lines.push(`Schemas: ${Object.keys(parsed.components.schemas).slice(0, 25).join(', ')}`);
    }
    return lines.join('\n');
  } catch {
    return null;
  }
}

/**
 * Extracts token-efficient summaries from uploaded clarification attachments (PDF, MD, TXT, JSON/OpenAPI).
 */
export function extractClarificationAttachment(
  attachment: RawClarificationAttachment,
  queryHint: string,
  maxSnippetChars = 1600
): ExtractedAttachmentSummary | null {
  const safeName = (attachment.name || '').trim().slice(0, 140);
  if (!safeName) return null;

  const lowerName = safeName.toLowerCase();
  const lowerMime = (attachment.mimeType || '').toLowerCase();
  const isPdf = lowerName.endsWith('.pdf') || lowerMime.includes('pdf');

  let rawText = '';
  if (typeof attachment.textContent === 'string' && attachment.textContent.trim().length > 0) {
    rawText = attachment.textContent;
  } else if (typeof attachment.contentBase64 === 'string' && attachment.contentBase64.trim().length > 0) {
    // Cap decoded size at 4MB to protect server memory
    const cleanedB64 = attachment.contentBase64.replace(/^data:[^;]+;base64,/i, '').trim();
    const buf = Buffer.from(cleanedB64.slice(0, 5_500_000), 'base64');
    if (isPdf) {
      rawText = extractTextFromPdfBuffer(buf);
    } else {
      rawText = buf.toString('utf8');
    }
  }

  if (!rawText.trim()) {
    return {
      name: safeName,
      kind: isPdf ? 'pdf' : 'doc',
      summary: `Attached ${isPdf ? 'PDF' : 'document'} "${safeName}" (binary/scanned — no extractable text layer found).`,
      char_count: 0,
    };
  }

  if (lowerName.endsWith('.json') || lowerMime.includes('json')) {
    const openApi = summarizeOpenApiJson(rawText);
    if (openApi) rawText = openApi;
  } else if (lowerName.endsWith('.html') || lowerName.endsWith('.htm') || lowerMime.includes('html')) {
    rawText = stripHtmlToText(rawText);
  }

  const snippet = selectRelevantDocumentSnippet(rawText, queryHint, maxSnippetChars);
  return {
    name: safeName,
    kind: isPdf ? 'pdf' : 'doc',
    summary: snippet || normalizeWhitespace(rawText).slice(0, maxSnippetChars),
    char_count: rawText.length,
  };
}

/**
 * Safely validates and (optionally) fetches a concise snippet from a public HTTPS reference URL.
 * Never throws on unreachable or auth-protected links (e.g. private Figma/Confluence) — records URL cleanly.
 */
export async function extractReferenceLinkSummary(
  rawUrl: string,
  queryHint: string,
  options?: { allowFetch?: boolean; maxSnippetChars?: number }
): Promise<ExtractedAttachmentSummary | null> {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return null;

  const check = validateExternalHttpsUrl(trimmed);
  if (!check.ok) {
    // Keep non-private http/https reference label without making any network call
    if (/^https?:\/\//i.test(trimmed)) {
      return {
        name: trimmed.slice(0, 120),
        kind: 'url',
        url: trimmed,
        summary: `Reference link provided by human: ${trimmed}`,
        char_count: trimmed.length,
      };
    }
    return null;
  }

  const allowFetch =
    options?.allowFetch ?? (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true');
  const maxChars = options?.maxSnippetChars ?? 1200;

  if (!allowFetch) {
    return {
      name: trimmed.slice(0, 120),
      kind: 'url',
      url: trimmed,
      summary: `Reference link provided by human: ${trimmed}`,
      char_count: trimmed.length,
    };
  }

  try {
    const res = await fetch(trimmed, {
      method: 'GET',
      headers: {
        Accept: 'text/markdown, text/plain, application/json, text/html;q=0.8',
        'User-Agent': 'msp-ai-workspace/1.0',
      },
      signal:
        typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(4500)
          : undefined,
    });
    if (!res.ok) {
      return {
        name: trimmed.slice(0, 120),
        kind: 'url',
        url: trimmed,
        summary: `Reference link provided (${res.status} — likely requires auth): ${trimmed}`,
        char_count: trimmed.length,
      };
    }
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const rawBody = (await res.text()).slice(0, 120_000);
    let cleaned = rawBody;
    if (contentType.includes('json')) {
      cleaned = summarizeOpenApiJson(rawBody) || rawBody;
    } else if (contentType.includes('html') || /<html[\s>]/i.test(rawBody)) {
      cleaned = stripHtmlToText(rawBody);
    }
    const snippet = selectRelevantDocumentSnippet(cleaned, queryHint, maxChars);
    return {
      name: trimmed.slice(0, 120),
      kind: 'url',
      url: trimmed,
      summary: snippet ? `${trimmed}\n${snippet}` : `Reference link: ${trimmed}`,
      char_count: cleaned.length,
    };
  } catch {
    return {
      name: trimmed.slice(0, 120),
      kind: 'url',
      url: trimmed,
      summary: `Reference link provided by human: ${trimmed}`,
      char_count: trimmed.length,
    };
  }
}
