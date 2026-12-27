import { OpenAICompatibleProvider } from '@/providers/OpenAICompatibleProvider';

export interface DeepSeekProviderConfig {
  apiKey: string;
  model?: string;
  baseURL?: string;
}

const DEFAULT_MODEL = 'deepseek-flash';
const DEFAULT_BASE_URL = 'https://api.deepseek.com';

/** DeepSeek's chat API is OpenAI-compatible, so this just pins the shared client to DeepSeek's defaults. */
export class DeepSeekProvider extends OpenAICompatibleProvider {
  constructor(config: DeepSeekProviderConfig) {
    super({
      apiKey: config.apiKey,
      model: config.model ?? DEFAULT_MODEL,
      baseURL: config.baseURL ?? DEFAULT_BASE_URL,
      // Thinking is on unless turned off, and with tools the API then wants every turn's
      // reasoning sent back, or it refuses the request.
      withTools: { thinking: { type: 'disabled' } },
    });
  }
}
