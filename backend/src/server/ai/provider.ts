import type { AgentId, RiskLevel } from '@/domain/models/types';

export type AiProviderKind = 'none' | 'gemini' | 'groq' | 'anthropic';

export interface AiCompletionRequest {
  agentId: AgentId;
  risk: RiskLevel;
  systemPrompt: string;
  userPrompt: string;
  maxOutputTokens?: number;
  providerOverride?: AiProviderKind | 'inherit';
}

export interface AiCompletionResponse {
  provider: AiProviderKind;
  model: string;
  text: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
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
 */
export function selectOptimizedModel(provider: AiProviderKind, agentId: AgentId, risk: RiskLevel): string {
  if (provider === 'gemini') {
    return process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  }
  if (provider === 'groq') {
    return process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';
  }
  if (provider === 'anthropic') {
    if (agentId === 'A5') return 'claude-3-5-haiku-latest';
    if (risk === 'high' && (agentId === 'A1' || agentId === 'A4')) {
      return 'claude-sonnet-4-20250514';
    }
    return 'claude-3-5-sonnet-latest';
  }
  return 'deterministic-local-v1';
}

export async function runCostOptimizedCompletion(
  req: AiCompletionRequest
): Promise<AiCompletionResponse> {
  const provider = getActiveAiProvider(req.providerOverride);
  const model = selectOptimizedModel(provider, req.agentId, req.risk);
  const maxTokens = Math.min(req.maxOutputTokens ?? 1200, 4096);

  if (provider === 'none') {
    return {
      provider: 'none',
      model,
      text: `[Deterministic $0.00 Mode] Agent ${req.agentId} processed prompt safely without external paid API calls.`,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
    };
  }

  if (provider === 'gemini') {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) throw new Error('GEMINI_API_KEY is required when AI_PROVIDER=gemini');

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: req.systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: req.userPrompt }] }],
          generationConfig: { maxOutputTokens: maxTokens, temperature: 0.2 },
        }),
      }
    );
    if (!res.ok) {
      const errBody = await res.text();
      // Automatic fallback if Gemini is geo-restricted (e.g., Render Singapore) and Groq is configured
      if (process.env.GROQ_API_KEY?.trim()) {
        const groqModel = selectOptimizedModel('groq', req.agentId, req.risk);
        const groqRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${process.env.GROQ_API_KEY.trim()}`,
          },
          body: JSON.stringify({
            model: groqModel,
            max_tokens: maxTokens,
            temperature: 0.2,
            messages: [
              { role: 'system', content: req.systemPrompt },
              { role: 'user', content: req.userPrompt },
            ],
          }),
        });
        if (groqRes.ok) {
          const groqJson = (await groqRes.json()) as {
            choices?: Array<{ message?: { content?: string } }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number };
          };
          return {
            provider: 'groq',
            model: groqModel,
            text: groqJson.choices?.[0]?.message?.content ?? '',
            inputTokens: groqJson.usage?.prompt_tokens ?? 0,
            outputTokens: groqJson.usage?.completion_tokens ?? 0,
            estimatedCostUsd: 0,
          };
        }
      }
      throw new Error(`Gemini API error (${res.status}): ${errBody}`);
    }
    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    };
    const text = json.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') || '';
    const inputTokens = json.usageMetadata?.promptTokenCount ?? 0;
    const outputTokens = json.usageMetadata?.candidatesTokenCount ?? 0;
    return {
      provider: 'gemini',
      model,
      text,
      inputTokens,
      outputTokens,
      estimatedCostUsd: 0, // Free tier on Google AI Studio
    };
  }

  if (provider === 'groq') {
    const apiKey = process.env.GROQ_API_KEY?.trim();
    if (!apiKey) throw new Error('GROQ_API_KEY is required when AI_PROVIDER=groq');

    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        temperature: 0.2,
        messages: [
          { role: 'system', content: req.systemPrompt },
          { role: 'user', content: req.userPrompt },
        ],
      }),
    });
    if (!res.ok) {
      throw new Error(`Groq API error (${res.status}): ${await res.text()}`);
    }
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    return {
      provider: 'groq',
      model,
      text: json.choices?.[0]?.message?.content ?? '',
      inputTokens: json.usage?.prompt_tokens ?? 0,
      outputTokens: json.usage?.completion_tokens ?? 0,
      estimatedCostUsd: 0, // Free tier on Groq
    };
  }

  // Anthropic with prompt caching enabled to reduce repeated context cost by up to 90%
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY is required when AI_PROVIDER=anthropic');

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'prompt-caching-2024-07-31',
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      system: [
        {
          type: 'text',
          text: req.systemPrompt,
          cache_control: { type: 'ephemeral' },
        },
      ],
      messages: [{ role: 'user', content: req.userPrompt }],
    }),
  });
  if (!res.ok) {
    throw new Error(`Anthropic API error (${res.status}): ${await res.text()}`);
  }
  const json = (await res.json()) as {
    content?: Array<{ text?: string }>;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  const inputTokens = json.usage?.input_tokens ?? 0;
  const outputTokens = json.usage?.output_tokens ?? 0;
  // Conservative Sonnet-class estimate: $3/M input, $15/M output
  const estimatedCostUsd = Number(((inputTokens * 3 + outputTokens * 15) / 1_000_000).toFixed(4));

  return {
    provider: 'anthropic',
    model,
    text: json.content?.map((c) => c.text ?? '').join('') ?? '',
    inputTokens,
    outputTokens,
    estimatedCostUsd,
  };
}
