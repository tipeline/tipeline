/**
 * `defaultModelBody` goes only with the default model: it keeps its answer inside `maxTokens`,
 * which would otherwise also pay for its thinking. Other models may not know these fields.
 */
export const aiConfig = {
  providers: {
    deepseek: {
      baseUrl: 'https://api.deepseek.com/v1',
      endpoint: '/chat/completions',
      defaultModel: 'deepseek-flash',
      defaultModelBody: { thinking: { type: 'disabled' } },
      headers: (apiKey: string) => ({
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      }),
    },
    openai: {
      baseUrl: 'https://api.openai.com/v1',
      endpoint: '/chat/completions',
      defaultModel: 'gpt-6-luna',
      defaultModelBody: { reasoning_effort: 'none' },
      headers: (apiKey: string) => ({
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      }),
    },
    anthropic: {
      baseUrl: 'https://api.anthropic.com/v1',
      endpoint: '/messages',
      defaultModel: 'claude-sonnet-5-5',
      defaultModelBody: { thinking: { type: 'between_tools' } },
      headers: (apiKey: string) => ({
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      }),
    },
  },
  // No temperature or topP: newer models refuse a request that sets them.
  defaults: {
    maxTokens: 1000,
  },
};
