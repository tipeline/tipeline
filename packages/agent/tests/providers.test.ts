import { beforeEach, describe, expect, it, vi } from 'vitest';

const { openai, gemini } = vi.hoisted(() => ({ openai: vi.fn(), gemini: vi.fn() }));
vi.mock('openai', () => ({ default: class { chat = { completions: { create: openai } }; } }));
vi.mock('@google/genai', () => ({ GoogleGenAI: class { models = { generateContent: gemini }; } }));

import { createProvider } from '@/createProvider';
import type { ChatMessage } from '@/types';

const user: ChatMessage[] = [{ role: 'user', content: 'hi' }];
const tools = [{ name: 'find', inputSchema: { type: 'object' } }];

beforeEach(() => {
  openai.mockReset().mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });
  gemini.mockReset().mockResolvedValue({ text: 'ok' });
});

describe('default models', () => {
  it('DeepSeek: thinking off with tools, left alone without', async () => {
    const provider = createProvider({ provider: 'deepseek', apiKey: 'k' });
    await provider.chat(user, tools);
    await provider.chat(user, []);
    expect(openai.mock.calls[0][0]).toMatchObject({ model: 'deepseek-flash', thinking: { type: 'disabled' } });
    expect(openai.mock.calls[1][0]).not.toHaveProperty('thinking');
  });

  it('OpenAI: reasoning off with tools, only for the model known to need it', async () => {
    await createProvider({ provider: 'openai', apiKey: 'k' }).chat(user, tools);
    await createProvider({ provider: 'openai', apiKey: 'k', baseURL: 'http://proxy', model: 'house' }).chat(user, tools);
    expect(openai.mock.calls[0][0]).toMatchObject({ model: 'gpt-6-luna', reasoning_effort: 'none' });
    expect(openai.mock.calls[1][0]).not.toHaveProperty('reasoning_effort');
  });
});

describe('Gemini tool turns', () => {
  it('go back as they came, with their results together', async () => {
    const content = {
      role: 'model',
      parts: [
        { functionCall: { id: 'g1', name: 'find', args: { q: 1 } }, thoughtSignature: 'sig' },
        { functionCall: { name: 'find', args: { q: 2 } } },
      ],
    };
    gemini.mockResolvedValueOnce({ functionCalls: content.parts.map((p) => p.functionCall), candidates: [{ content }] });
    const provider = createProvider({ provider: 'gemini', apiKey: 'k' });
    const reply = await provider.chat(user, tools);
    expect(gemini.mock.calls[0][0].model).toBe('gemini-3.8-flash');
    const calls = reply.toolCalls!;
    await provider.chat(
      [
        ...user,
        { role: 'assistant', content: '', toolCalls: calls, raw: reply.raw },
        ...calls.map((call, i): ChatMessage => ({ role: 'tool', toolCallId: call.id, content: `r${i}` })),
      ],
      tools
    );
    const sent = gemini.mock.calls[1][0].contents;
    expect(sent[1]).toEqual(content);
    expect(sent).toHaveLength(3);
    expect(sent[2].parts).toEqual([
      { functionResponse: { id: 'g1', name: 'find', response: { output: 'r0' } } },
      { functionResponse: { name: 'find', response: { output: 'r1' } } },
    ]);
  });
});
