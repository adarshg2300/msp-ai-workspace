import type { AgentId, AiProviderChoice, RiskLevel } from '@/domain/models/types';
import { redactSecretsInText } from '@/server/security/secretVault';

export type AiProviderKind = 'none' | 'gemini' | 'groq' | 'anthropic';

export interface AiFallbackCandidate {
  id?: string;
  label?: string;
  provider: AiProviderChoice;
  model?: string;
  apiKey: string;
}

export interface AiCompletionRequest {
  agentId: AgentId;
  risk: RiskLevel;
  systemPrompt: string;
  /** Optional stable project context (repo blueprint + permanent rules) placed in cacheable prefix */
  staticContextPrefix?: string;
  userPrompt: string;
  maxOutputTokens?: number;
  jsonMode?: boolean;
  providerOverride?: AiProviderKind | 'inherit';
  modelOverride?: string;
  apiKeyOverride?: string;
  /** Optional ordered fallback LLM keys tried automatically if primary key fails */
  fallbackCandidates?: AiFallbackCandidate[];
}

export interface AiCompletionResponse {
  provider: AiProviderKind;
  model: string;
  text: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens?: number;
  estimatedCostUsd: number;
  finishReason?: string;
  /** Label of the fallback LLM key if a fallback key handled the request */
  usedKeyLabel?: string;
}

export function getActiveAiProvider(override?: AiProviderKind | 'inherit'): AiProviderKind {
  if (override && override !== 'inherit') {
    return override;
  }
  const raw = (process.env.AI_PROVIDER || 'none').trim().toLowerCase();
  if (raw === 'gemini' || raw === 'groq' || raw === 'anthropic') {
    return raw;
  }
  return 'none';
}

/**
 * Cost-optimized model router:
 * - Free tiers first (Gemini Flash / Groq Llama)
 * - For Anthropic: uses Haiku for summaries/A5, Sonnet for A2/A3, Opus only for high-risk A1/A4
 * - Supports per-project custom model override
 */
export function selectOptimizedModel(
  provider: AiProviderKind,
  agentId: AgentId,
  risk: RiskLevel,
  modelOverride?: string
): string {
  const custom = (modelOverride || '').trim();
  if (custom && provider !== 'none') {
    return custom;
  }
  if (provider === 'gemini') {
    return process.env.GEMINI_MODEL || 'gemini-3.5-flash';
  }
  if (provider === 'groq') {
    return process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';
  }
  if (provider === 'anthropic') {
    if (process.env.ANTHROPIC_MODEL) return process.env.ANTHROPIC_MODEL;
    if (agentId === 'A5') return 'claude-haiku-4-5';
    return 'claude-sonnet-4-6';
  }
  return 'deterministic-local-v1';
}

const AI_FETCH_TIMEOUT_MS = 90_000;
const AI_CODEGEN_TIMEOUT_MS = 120_000;

function aiTimeoutSignal(agentId?: AgentId): AbortSignal | undefined {
  const timeoutMs = agentId === 'A2' ? AI_CODEGEN_TIMEOUT_MS : AI_FETCH_TIMEOUT_MS;
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(timeoutMs)
    : undefined;
}

async function fetchWithTransientAiRetry(doFetch: () => Promise<Response>): Promise<Response> {
  const retryDelaysMs = [1000, 2500];
  let res = await doFetch();
  const isTest = process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';
  for (const delayMs of retryDelaysMs) {
    if (res.status !== 503 && res.status !== 429) break;
    await new Promise((r) => setTimeout(r, isTest ? 0 : delayMs));
    res = await doFetch();
  }
  return res;
}

async function callGroqChatCompletion(params: {
  agentId: AgentId;
  apiKey: string;
  model: string;
  maxTokens: number;
  systemPrompt: string;
  userPrompt: string;
  jsonMode?: boolean;
}): Promise<AiCompletionResponse> {
  const sendReq = (withJsonFormat: boolean) =>
    fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      signal: aiTimeoutSignal(params.agentId),
      body: JSON.stringify({
        model: params.model,
        max_tokens: params.maxTokens,
        temperature: 0.2,
        ...(withJsonFormat ? { response_format: { type: 'json_object' } } : {}),
        messages: [
          { role: 'system', content: params.systemPrompt },
          { role: 'user', content: params.userPrompt },
        ],
      }),
    });

  let res = await fetchWithTransientAiRetry(() => sendReq(Boolean(params.jsonMode)));
  if (!res.ok && res.status === 400 && params.jsonMode) {
    res = await sendReq(false);
  }
  if (!res.ok) {
    const errBody = redactSecretsInText(await res.text(), [params.apiKey]);
    throw new Error(`Groq API error (${res.status}) on "${params.model}": ${errBody.slice(0, 300)}`);
  }

  const json = (await res.json()) as {
    choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      prompt_tokens_details?: { cached_tokens?: number };
    };
  };
  return {
    provider: 'groq',
    model: params.model,
    text: json.choices?.[0]?.message?.content ?? '',
    inputTokens: json.usage?.prompt_tokens ?? 0,
    outputTokens: json.usage?.completion_tokens ?? 0,
    cachedTokens: json.usage?.prompt_tokens_details?.cached_tokens ?? 0,
    estimatedCostUsd: 0,
    finishReason: json.choices?.[0]?.finish_reason,
  };
}

async function runSingleProviderCompletion(
  req: Omit<AiCompletionRequest, 'fallbackCandidates'>
): Promise<AiCompletionResponse> {
  const provider = getActiveAiProvider(req.providerOverride);
  const model = selectOptimizedModel(provider, req.agentId, req.risk, req.modelOverride);
  const maxTokens =
    provider === 'gemini'
      ? Math.min(Math.max(16, req.maxOutputTokens ?? 2400), 32_768)
      : provider === 'anthropic'
      ? Math.min(Math.max(16, req.maxOutputTokens ?? 2400), 16_384)
      : Math.min(Math.max(16, req.maxOutputTokens ?? 1200), 8192);
  const overrideKey = (req.apiKeyOverride || '').trim();

  if (provider === 'none') {
    return {
      provider: 'none',
      model,
      text: `[Deterministic $0.00 Mode] Agent ${req.agentId} processed prompt safely without external paid API calls.`,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      finishReason: 'stop',
    };
  }

  if (provider === 'gemini') {
    const apiKey = overrideKey || process.env.GEMINI_API_KEY?.trim() || '';
    if (!apiKey) {
      throw new Error(
        'Gemini API key is required when AI_PROVIDER=gemini (configure per-project AI key or GEMINI_API_KEY env).'
      );
    }

    const combinedGeminiSystem = req.staticContextPrefix?.trim()
      ? `${req.systemPrompt}\n\n${req.staticContextPrefix.trim()}`
      : req.systemPrompt;
    const thinkingBudget = req.agentId === 'A2' ? 2048 : 1024;
    const sendGemini = (withJsonMime: boolean, withThinkingBudget: boolean) =>
      fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          signal: aiTimeoutSignal(req.agentId),
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: combinedGeminiSystem }] },
            contents: [{ role: 'user', parts: [{ text: req.userPrompt }] }],
            generationConfig: {
              maxOutputTokens: maxTokens,
              temperature: 0.2,
              ...(withJsonMime ? { responseMimeType: 'application/json' } : {}),
              ...(withThinkingBudget && maxTokens >= 512
                ? { thinkingConfig: { thinkingBudget } }
                : {}),
            },
          }),
        }
      );

    let res = await fetchWithTransientAiRetry(() =>
      sendGemini(Boolean(req.jsonMode), maxTokens >= 512)
    );
    if (!res.ok && res.status === 400) {
      const firstErr = await res.text();
      const rejectThinking = /thinking/i.test(firstErr);
      const rejectJsonMime = Boolean(req.jsonMode) && /responsemimetype|json/i.test(firstErr);
      if (rejectThinking || rejectJsonMime) {
        res = await fetchWithTransientAiRetry(() =>
          sendGemini(Boolean(req.jsonMode) && !rejectJsonMime, !rejectThinking && maxTokens >= 512)
        );
      } else {
        const redacted = redactSecretsInText(firstErr, [apiKey]);
        throw new Error(`Gemini API error (400) on "${model}": ${redacted.slice(0, 300)}`);
      }
    }

    if (!res.ok) {
      const errBody = redactSecretsInText(await res.text(), [apiKey]);
      // Automatic fallback if Gemini is geo-restricted or overloaded and global Groq key is configured
      const fallbackGroqKey = !overrideKey ? process.env.GROQ_API_KEY?.trim() : '';
      if (fallbackGroqKey) {
        const groqModel = selectOptimizedModel('groq', req.agentId, req.risk);
        try {
          return await callGroqChatCompletion({
            agentId: req.agentId,
            apiKey: fallbackGroqKey,
            model: groqModel,
            maxTokens: Math.min(maxTokens, 8192),
            systemPrompt: combinedGeminiSystem,
            userPrompt: req.userPrompt,
            jsonMode: req.jsonMode,
          });
        } catch {
          // surface original Gemini error below
        }
      }
      throw new Error(`Gemini API error (${res.status}) on "${model}": ${errBody.slice(0, 300)}`);
    }

    const json = (await res.json()) as {
      candidates?: Array<{
        finishReason?: string;
        content?: { parts?: Array<{ text?: string; thought?: boolean }> };
      }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        cachedContentTokenCount?: number;
      };
    };
    const rawParts = json.candidates?.[0]?.content?.parts ?? [];
    const answerParts = rawParts.filter((p) => !p.thought && typeof p.text === 'string');
    const text = (answerParts.length > 0 ? answerParts : rawParts)
      .map((p) => p.text ?? '')
      .join('');
    const inputTokens = json.usageMetadata?.promptTokenCount ?? 0;
    const outputTokens = json.usageMetadata?.candidatesTokenCount ?? 0;
    const cachedTokens = json.usageMetadata?.cachedContentTokenCount ?? 0;
    return {
      provider: 'gemini',
      model,
      text,
      inputTokens,
      outputTokens,
      cachedTokens,
      estimatedCostUsd: 0, // Free tier on Google AI Studio
      finishReason: json.candidates?.[0]?.finishReason,
    };
  }

  if (provider === 'groq') {
    const apiKey = overrideKey || process.env.GROQ_API_KEY?.trim() || '';
    if (!apiKey) {
      throw new Error(
        'Groq API key is required when AI_PROVIDER=groq (configure per-project AI key or GROQ_API_KEY env).'
      );
    }

    const combinedGroqSystem = req.staticContextPrefix?.trim()
      ? `${req.systemPrompt}\n\n${req.staticContextPrefix.trim()}`
      : req.systemPrompt;

    return callGroqChatCompletion({
      agentId: req.agentId,
      apiKey,
      model,
      maxTokens,
      systemPrompt: combinedGroqSystem,
      userPrompt: req.userPrompt,
      jsonMode: req.jsonMode,
    });
  }

  // Anthropic with prompt caching enabled to reduce repeated context cost by up to 90%
  const apiKey = overrideKey || process.env.ANTHROPIC_API_KEY?.trim() || '';
  if (!apiKey) {
    throw new Error(
      'Anthropic API key is required when AI_PROVIDER=anthropic (configure per-project AI key or ANTHROPIC_API_KEY env).'
    );
  }

  const anthropicSystemBlocks: Array<{
    type: 'text';
    text: string;
    cache_control?: { type: 'ephemeral' };
  }> = [
    {
      type: 'text',
      text: req.systemPrompt,
      cache_control: { type: 'ephemeral' },
    },
  ];
  if (req.staticContextPrefix?.trim()) {
    anthropicSystemBlocks.push({
      type: 'text',
      text: req.staticContextPrefix.trim(),
      cache_control: { type: 'ephemeral' },
    });
  }

  const res = await fetchWithTransientAiRetry(() =>
    fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'prompt-caching-2024-07-31',
      },
      signal: aiTimeoutSignal(req.agentId),
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        temperature: 0.2,
        system: anthropicSystemBlocks,
        messages: [{ role: 'user', content: req.userPrompt }],
      }),
    })
  );
  if (!res.ok) {
    const errBody = redactSecretsInText(await res.text(), [apiKey]);
    throw new Error(`Anthropic API error (${res.status}) on "${model}": ${errBody.slice(0, 300)}`);
  }
  const json = (await res.json()) as {
    stop_reason?: string;
    content?: Array<{ type?: string; text?: string }>;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_read_input_tokens?: number;
    };
  };
  const inputTokens = json.usage?.input_tokens ?? 0;
  const outputTokens = json.usage?.output_tokens ?? 0;
  const cachedTokens = json.usage?.cache_read_input_tokens ?? 0;
  // Sonnet-class estimate with 90% discount on cached read tokens ($0.30/M cached, $3/M fresh input, $15/M output)
  const freshInput = Math.max(0, inputTokens - cachedTokens);
  const estimatedCostUsd = Number(
    ((freshInput * 3 + cachedTokens * 0.3 + outputTokens * 15) / 1_000_000).toFixed(4)
  );
  const rawBlocks = json.content ?? [];
  const textBlocks = rawBlocks.filter((c) => (!c.type || c.type === 'text') && typeof c.text === 'string');

  return {
    provider: 'anthropic',
    model,
    text: (textBlocks.length > 0 ? textBlocks : rawBlocks).map((c) => c.text ?? '').join(''),
    inputTokens,
    outputTokens,
    cachedTokens,
    estimatedCostUsd,
    finishReason: json.stop_reason,
  };
}

export async function runCostOptimizedCompletion(
  req: AiCompletionRequest
): Promise<AiCompletionResponse> {
  const { fallbackCandidates, ...primaryReq } = req;
  try {
    return await runSingleProviderCompletion(primaryReq);
  } catch (primaryErr) {
    const candidates = (fallbackCandidates ?? []).filter(
      (c) => c && typeof c.apiKey === 'string' && c.apiKey.trim().length > 0
    );
    if (candidates.length === 0) {
      throw primaryErr;
    }

    const allSecrets = [
      req.apiKeyOverride,
      ...candidates.map((c) => c.apiKey),
    ];
    const errors: string[] = [
      redactSecretsInText(
        primaryErr instanceof Error ? primaryErr.message : String(primaryErr),
        allSecrets
      ),
    ];

    for (const candidate of candidates) {
      try {
        const res = await runSingleProviderCompletion({
          ...primaryReq,
          providerOverride: candidate.provider,
          modelOverride: candidate.model?.trim() || undefined,
          apiKeyOverride: candidate.apiKey.trim(),
        });
        return {
          ...res,
          usedKeyLabel: candidate.label || `${candidate.provider.toUpperCase()} fallback`,
        };
      } catch (fbErr) {
        errors.push(
          `${candidate.label || candidate.provider}: ${redactSecretsInText(
            fbErr instanceof Error ? fbErr.message : String(fbErr),
            allSecrets
          )}`
        );
      }
    }

    throw new Error(
      redactSecretsInText(
        `All configured LLM API keys failed (${errors.length} tried). Primary: ${errors[0]} | Fallbacks: ${errors.slice(1).join('; ')}`,
        allSecrets
      )
    );
  }
}

/**
 * Verifies AI provider credentials with a minimal low-token request.
 */
export async function verifyAiCredentials(params: {
  provider: AiProviderKind | 'inherit';
  model?: string;
  apiKey?: string;
}): Promise<{ ok: boolean; provider: AiProviderKind; model: string; message: string }> {
  const active = getActiveAiProvider(params.provider);
  const model = selectOptimizedModel(active, 'A1', 'low', params.model);

  if (active === 'none') {
    return {
      ok: true,
      provider: 'none',
      model,
      message: 'Deterministic $0.00 local mode active (no external API key required).',
    };
  }

  try {
    const res = await runCostOptimizedCompletion({
      agentId: 'A1',
      risk: 'low',
      providerOverride: active,
      modelOverride: params.model,
      apiKeyOverride: params.apiKey,
      systemPrompt: 'Respond with OK.',
      userPrompt: 'Ping',
      maxOutputTokens: 16,
    });
    return {
      ok: true,
      provider: res.provider,
      model: res.model,
      message: `Connected to ${res.provider.toUpperCase()} (${res.model}) successfully.`,
    };
  } catch (err) {
    return {
      ok: false,
      provider: active,
      model,
      message: redactSecretsInText(
        err instanceof Error ? err.message : 'AI provider verification failed.',
        [params.apiKey]
      ),
    };
  }
}
