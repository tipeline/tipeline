import axios from 'axios';
import { z } from 'zod';
import { validations } from '@tipeline/schemas';
import { aiConfig } from './ai.config';

type PromptParams = z.infer<typeof validations.ai.prompt.runtime.schema>;

/**
 * @group Actions
 */
export class GroupAI {
  // --------------------------------------------------
  // Text Generation
  // --------------------------------------------------

  /**
   * Sends a prompt to an AI provider and returns the generated response text.
   *
   * Supported providers: `deepseek`, `openai`, `anthropic`.
   * Default models: `deepseek-flash`, `gpt-6-luna` and `claude-sonnet-5-5`.
   *
   * `temperature`, `topP` and the penalties are sent only when set, and not every model takes them:
   * the default Anthropic model runs without them, and some others refuse the request.
   * `frequencyPenalty` and `presencePenalty` are never sent to Anthropic.
   *
   * @param params - The input parameters.
   * @returns The AI-generated response text.
   * @example
   * ```yaml
   * # Summarize a document with DeepSeek using a system message and moderate temperature
   * - group: ai
   *   name: prompt
   *   params:
   *     provider: deepseek
   *     apiKey: '{{ deepseekKey }}'
   *     prompt: 'Summarize the following document: {{ documentText }}'
   *     systemMessage: 'You are a concise technical writer. Return plain text only.'
   *     temperature: 0.5
   *     maxTokens: 300
   * ```
   */
  static async prompt(params: PromptParams): Promise<string> {
    const parsed = validations.ai.prompt.runtime.validate(params);

    const provider = parsed.provider as 'deepseek' | 'openai' | 'anthropic';
    const providerConfig = aiConfig.providers[provider];
    if (!providerConfig) {
      throw new Error(`Unsupported provider: ${parsed.provider}`);
    }

    const model = parsed.model || providerConfig.defaultModel;
    const url = `${providerConfig.baseUrl}${providerConfig.endpoint}`;
    const headers = providerConfig.headers(parsed.apiKey);
    const requestBody = GroupAI.buildRequestBody(parsed.provider, model, parsed);

    let data: any;
    try {
      data = (await axios.post(url, requestBody, { headers })).data;
    } catch (error: any) {
      throw new Error(`AI API Error: ${error.response?.data?.error?.message || error.message}`);
    }
    return GroupAI.extractResponse(parsed.provider, data);
  }

  // --------------------------------------------------
  // Private helpers
  // --------------------------------------------------

  private static buildRequestBody(provider: string, model: string, params: PromptParams): any {
    switch (provider) {
      case 'anthropic':
        return GroupAI.buildAnthropicRequest(model, params);
      case 'openai':
        return GroupAI.buildOpenAIRequest(model, params);
      case 'deepseek':
        return GroupAI.buildDeepSeekRequest(model, params);
      default:
        throw new Error(`Unknown provider: ${provider}`);
    }
  }

  private static buildAnthropicRequest(model: string, params: PromptParams): any {
    const { defaultModel, defaultModelBody } = aiConfig.providers.anthropic;
    const body: any = {
      model,
      max_tokens: params.maxTokens ?? aiConfig.defaults.maxTokens,
      messages: [{ role: 'user', content: params.prompt }],
    };

    if (model === defaultModel) {
      // It refuses temperature and top_p, so a step that sets them still runs without them.
      Object.assign(body, defaultModelBody);
    } else {
      if (params.temperature !== undefined) body.temperature = params.temperature;
      if (params.topP !== undefined) body.top_p = params.topP;
    }

    if (params.systemMessage) {
      body.system = params.systemMessage;
    }

    return body;
  }

  /** The body OpenAI and DeepSeek share, without the token limit: each names it its own way. */
  private static buildChatRequest(provider: 'openai' | 'deepseek', model: string, params: PromptParams): any {
    const { defaultModel, defaultModelBody } = aiConfig.providers[provider];
    const messages: any[] = [];

    if (params.systemMessage) {
      messages.push({ role: 'system', content: params.systemMessage });
    }

    messages.push({ role: 'user', content: params.prompt });

    const body: any = {
      model,
      messages,
      ...(model === defaultModel ? defaultModelBody : {}),
    };

    if (params.temperature !== undefined) body.temperature = params.temperature;
    if (params.topP !== undefined) body.top_p = params.topP;
    if (params.frequencyPenalty !== undefined) body.frequency_penalty = params.frequencyPenalty;
    if (params.presencePenalty !== undefined) body.presence_penalty = params.presencePenalty;

    return body;
  }

  private static buildOpenAIRequest(model: string, params: PromptParams): any {
    return {
      ...GroupAI.buildChatRequest('openai', model, params),
      max_completion_tokens: params.maxTokens ?? aiConfig.defaults.maxTokens,
    };
  }

  private static buildDeepSeekRequest(model: string, params: PromptParams): any {
    return {
      ...GroupAI.buildChatRequest('deepseek', model, params),
      max_tokens: params.maxTokens ?? aiConfig.defaults.maxTokens,
    };
  }

  private static extractResponse(provider: string, data: any): string {
    const choice = data.choices?.[0];
    // A model that thinks answers after its thinking, so the text isn't always the first block.
    const text: string =
      provider === 'anthropic'
        ? (data.content ?? []).map((block: any) => block.text ?? '').join('')
        : choice?.message?.content || '';
    if (text) return text;

    const reason = provider === 'anthropic' ? data.stop_reason : choice?.finish_reason;
    if (reason === 'max_tokens' || reason === 'length') {
      throw new Error('AI API Error: the model used all its tokens before it answered. Raise Max Tokens.');
    }
    if (reason === 'refusal' || reason === 'content_filter') {
      throw new Error('AI API Error: the model declined this request.');
    }
    return '';
  }
}
