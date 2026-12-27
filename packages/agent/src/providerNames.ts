export const PROVIDERS = ['anthropic', 'deepseek', 'gemini', 'openai'] as const;
export type ProviderName = (typeof PROVIDERS)[number];

export const PROVIDER_LABELS: Record<ProviderName, string> = {
  anthropic: 'Anthropic',
  deepseek: 'DeepSeek',
  gemini: 'Gemini',
  openai: 'OpenAI',
};

/**
 * The model that rewrites single fields (the sparkle in a step's settings) unless the user
 * sets another: each provider's small, fast one, since the request is short.
 */
export const FIELD_EDIT_MODELS: Record<ProviderName, string> = {
  anthropic: 'claude-haiku-5-5',
  deepseek: 'deepseek-flash',
  gemini: 'gemini-3.5-flash-lite',
  openai: 'gpt-6-luna',
};
