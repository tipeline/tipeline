import { describe, expect, it, vi, beforeEach } from 'vitest';

// --------------------------------------------------
// Mock `axios` so no real network call/API key usage happens.
// GroupAI.prompt calls `axios.post(url, requestBody, { headers })`.
// --------------------------------------------------
const { mockPost } = vi.hoisted(() => {
  const mockPost = vi.fn();
  return { mockPost };
});

vi.mock('axios', () => ({
  default: { post: mockPost },
}));

import { GroupAI } from '@action/actions/ai/actions';

describe('GroupAI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('prompt', () => {
    it('posts to the OpenAI chat completions endpoint with the built request body', async () => {
      mockPost.mockResolvedValueOnce({
        data: { choices: [{ message: { content: 'Hello from OpenAI' } }] },
      });

      const result = await GroupAI.prompt({
        provider: 'openai',
        apiKey: 'sk-test-key',
        prompt: 'Say hello',
      });

      expect(result).toBe('Hello from OpenAI');
      expect(mockPost).toHaveBeenCalledTimes(1);
      const [url, body, config] = mockPost.mock.calls[0];
      expect(url).toBe('https://api.openai.com/v1/chat/completions');
      expect(body).toMatchObject({
        model: 'gpt-6-luna',
        messages: [{ role: 'user', content: 'Say hello' }],
        max_completion_tokens: 1000,
        reasoning_effort: 'none',
      });
      // Newer models refuse sampling settings the user never chose, and the old token limit.
      for (const key of ['temperature', 'top_p', 'max_tokens']) expect(body).not.toHaveProperty(key);
      expect(config.headers).toMatchObject({
        'Content-Type': 'application/json',
        Authorization: 'Bearer sk-test-key',
      });
    });

    it.each(['openai', 'deepseek', 'anthropic'] as const)(
      'ignores the removed `stream` param in a saved %s step',
      async (provider) => {
        mockPost.mockResolvedValueOnce({
          data: {
            choices: [{ message: { content: 'full answer' } }],
            content: [{ type: 'text', text: 'full answer' }],
          },
        });

        const saved = { provider, apiKey: 'sk-test-key', prompt: 'Hi', stream: true };
        expect(await GroupAI.prompt(saved)).toBe('full answer');
        expect(mockPost.mock.calls[0][1]).not.toHaveProperty('stream');
      }
    );

    it('includes a system message as the first message for OpenAI/DeepSeek-style providers', async () => {
      mockPost.mockResolvedValueOnce({
        data: { choices: [{ message: { content: 'ok' } }] },
      });

      await GroupAI.prompt({
        provider: 'openai',
        apiKey: 'sk-test-key',
        prompt: 'Summarize this',
        systemMessage: 'You are terse.',
      });

      const [, body] = mockPost.mock.calls[0];
      expect(body.messages).toEqual([
        { role: 'system', content: 'You are terse.' },
        { role: 'user', content: 'Summarize this' },
      ]);
    });

    it('posts to the DeepSeek endpoint using the OpenAI-shaped request body', async () => {
      mockPost.mockResolvedValueOnce({
        data: { choices: [{ message: { content: 'Hello from DeepSeek' } }] },
      });

      const result = await GroupAI.prompt({
        provider: 'deepseek',
        apiKey: 'ds-test-key',
        prompt: 'Say hello',
      });

      expect(result).toBe('Hello from DeepSeek');
      const [url, body, config] = mockPost.mock.calls[0];
      expect(url).toBe('https://api.deepseek.com/v1/chat/completions');
      expect(body).toMatchObject({ model: 'deepseek-flash', max_tokens: 1000, thinking: { type: 'disabled' } });
      expect(body.messages).toEqual([{ role: 'user', content: 'Say hello' }]);
      expect(config.headers.Authorization).toBe('Bearer ds-test-key');
    });

    it('posts to the Anthropic messages endpoint with anthropic-shaped body and headers', async () => {
      mockPost.mockResolvedValueOnce({
        data: { content: [{ text: 'Hello from Claude' }] },
      });

      const result = await GroupAI.prompt({
        provider: 'anthropic',
        apiKey: 'ak-test-key',
        prompt: 'Say hello',
        systemMessage: 'Be concise.',
      });

      expect(result).toBe('Hello from Claude');
      const [url, body, config] = mockPost.mock.calls[0];
      expect(url).toBe('https://api.anthropic.com/v1/messages');
      expect(body).toMatchObject({
        model: 'claude-sonnet-5-5',
        max_tokens: 1000,
        thinking: { type: 'between_tools' },
        system: 'Be concise.',
        messages: [{ role: 'user', content: 'Say hello' }],
      });
      expect(config.headers).toMatchObject({
        'Content-Type': 'application/json',
        'x-api-key': 'ak-test-key',
        'anthropic-version': '2023-06-01',
      });
      // Anthropic requests must not carry an OpenAI-style Authorization header
      expect(config.headers.Authorization).toBeUndefined();
    });

    it('uses an explicit model override instead of the provider default', async () => {
      mockPost.mockResolvedValueOnce({ data: { choices: [{ message: { content: 'x' } }] } });

      await GroupAI.prompt({
        provider: 'openai',
        apiKey: 'sk-test-key',
        prompt: 'Say hello',
        model: 'gpt-4o',
        temperature: 0.2,
      });

      const [, body] = mockPost.mock.calls[0];
      expect(body).toMatchObject({ model: 'gpt-4o', temperature: 0.2 });
      expect(body).not.toHaveProperty('reasoning_effort');
    });

    it('leaves out sampling settings the default Anthropic model refuses, and sends them to a chosen one', async () => {
      mockPost.mockResolvedValue({ data: { content: [{ text: 'x' }] } });
      const step = { provider: 'anthropic', apiKey: 'k', prompt: 'hi', temperature: 0.3 } as const;
      await GroupAI.prompt(step);
      await GroupAI.prompt({ ...step, model: 'claude-haiku-4-5' });
      expect(mockPost.mock.calls[0][1]).not.toHaveProperty('temperature');
      expect(mockPost.mock.calls[1][1]).toMatchObject({ model: 'claude-haiku-4-5', temperature: 0.3 });
      expect(mockPost.mock.calls[1][1]).not.toHaveProperty('thinking');
      mockPost.mockReset();
    });

    it('returns the text that comes after a thinking block', async () => {
      mockPost.mockResolvedValueOnce({
        data: { content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'Answer' }] },
      });
      expect(await GroupAI.prompt({ provider: 'anthropic', apiKey: 'k', prompt: 'hi' })).toBe('Answer');
    });

    it('says why there is no text: out of tokens, or declined', async () => {
      const step = { provider: 'deepseek', apiKey: 'k', prompt: 'hi', model: 'deepseek-v4-pro' } as const;
      mockPost.mockResolvedValueOnce({ data: { choices: [{ finish_reason: 'length', message: { content: '' } }] } });
      await expect(GroupAI.prompt(step)).rejects.toThrow('Raise Max Tokens');
      mockPost.mockResolvedValueOnce({ data: { content: [], stop_reason: 'refusal' } });
      await expect(GroupAI.prompt({ ...step, provider: 'anthropic' })).rejects.toThrow('declined');
    });

    it('passes frequencyPenalty/presencePenalty through for OpenAI when provided', async () => {
      mockPost.mockResolvedValueOnce({ data: { choices: [{ message: { content: 'x' } }] } });

      await GroupAI.prompt({
        provider: 'openai',
        apiKey: 'sk-test-key',
        prompt: 'Say hello',
        frequencyPenalty: 0.5,
        presencePenalty: -0.2,
      });

      const [, body] = mockPost.mock.calls[0];
      expect(body.frequency_penalty).toBe(0.5);
      expect(body.presence_penalty).toBe(-0.2);
    });

    it('omits frequency/presence penalty keys entirely for Anthropic (unsupported)', async () => {
      mockPost.mockResolvedValueOnce({ data: { content: [{ text: 'x' }] } });

      await GroupAI.prompt({
        provider: 'anthropic',
        apiKey: 'ak-test-key',
        prompt: 'Say hello',
        frequencyPenalty: 0.5,
        presencePenalty: -0.2,
      });

      const [, body] = mockPost.mock.calls[0];
      expect(body.frequency_penalty).toBeUndefined();
      expect(body.presence_penalty).toBeUndefined();
      expect(body.frequencyPenalty).toBeUndefined();
    });

    it('returns an empty string when the Anthropic response has no content blocks', async () => {
      mockPost.mockResolvedValueOnce({ data: { content: [] } });

      const result = await GroupAI.prompt({
        provider: 'anthropic',
        apiKey: 'ak-test-key',
        prompt: 'Say hello',
      });

      expect(result).toBe('');
    });

    it('returns an empty string when the OpenAI-shaped response has no choices', async () => {
      mockPost.mockResolvedValueOnce({ data: { choices: [] } });

      const result = await GroupAI.prompt({
        provider: 'openai',
        apiKey: 'sk-test-key',
        prompt: 'Say hello',
      });

      expect(result).toBe('');
    });

    it('throws when apiKey is missing', async () => {
      await expect(
        GroupAI.prompt({ provider: 'openai', prompt: 'hi' } as any)
      ).rejects.toThrow();
      expect(mockPost).not.toHaveBeenCalled();
    });

    it('throws when prompt is an empty string', async () => {
      await expect(
        GroupAI.prompt({ provider: 'openai', apiKey: 'sk-test', prompt: '' })
      ).rejects.toThrow();
    });

    it('throws for an unsupported provider', async () => {
      await expect(
        GroupAI.prompt({ provider: 'bard' as any, apiKey: 'x', prompt: 'hi' })
      ).rejects.toThrow();
      expect(mockPost).not.toHaveBeenCalled();
    });

    it('throws when temperature is out of the 0-2 range', async () => {
      await expect(
        GroupAI.prompt({ provider: 'openai', apiKey: 'sk-test', prompt: 'hi', temperature: 3 })
      ).rejects.toThrow();
    });

    it('wraps a provider error response into an "AI API Error" message', async () => {
      mockPost.mockRejectedValueOnce({
        response: { data: { error: { message: 'invalid_api_key' } } },
      });

      await expect(
        GroupAI.prompt({ provider: 'openai', apiKey: 'sk-bad-key', prompt: 'hi' })
      ).rejects.toThrow('AI API Error: invalid_api_key');
    });

    it('falls back to the raw error message when the response has no structured error body', async () => {
      mockPost.mockRejectedValueOnce(new Error('Network Error'));

      await expect(
        GroupAI.prompt({ provider: 'openai', apiKey: 'sk-test-key', prompt: 'hi' })
      ).rejects.toThrow('AI API Error: Network Error');
    });

    it('propagates a timeout/network rejection as an AI API Error', async () => {
      mockPost.mockRejectedValueOnce({ message: 'timeout of 5000ms exceeded' });

      await expect(
        GroupAI.prompt({ provider: 'deepseek', apiKey: 'ds-test-key', prompt: 'hi' })
      ).rejects.toThrow('AI API Error: timeout of 5000ms exceeded');
    });
  });
});
