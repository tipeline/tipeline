import { OpenAICompatibleProvider } from '@/providers/OpenAICompatibleProvider';

export interface OpenAIProviderConfig {
  apiKey: string;
  model?: string;
  baseURL?: string;
}

const DEFAULT_MODEL = 'gpt-6-luna';

/**
 * Plain OpenAI-compatible provider. With no `baseURL` it talks to api.openai.com;
 * pointing `baseURL` at an OpenAI-compatible proxy (e.g. an internal LiteLLM
 * deployment) routes through that instead, using the same request/response shape.
 */
export class OpenAIProvider extends OpenAICompatibleProvider {
  constructor(config: OpenAIProviderConfig) {
    const model = config.model ?? DEFAULT_MODEL;
    super({
      apiKey: config.apiKey,
      model,
      baseURL: config.baseURL,
      // On chat completions this model takes tools only with reasoning off. Others may not know the field.
      withTools: model === DEFAULT_MODEL ? { reasoning_effort: 'none' } : undefined,
    });
  }
}
