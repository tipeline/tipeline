<!-- AUTO-GENERATED: Do not edit manually. Run `npm run generate` to regenerate. -->

# AI Actions

## General

### `prompt`

Sends a prompt to an AI provider and returns the generated response text.

Supported providers: `deepseek`, `openai`, `anthropic`.
Default models: `deepseek-flash`, `gpt-6-luna` and `claude-sonnet-5-5`.

`temperature`, `topP` and the penalties are sent only when set, and not every model takes them:
the default Anthropic model runs without them, and some others refuse the request.
`frequencyPenalty` and `presencePenalty` are never sent to Anthropic.

**Returns:** The AI-generated response text.

| Parameter | Type | Required | Default | Description |
|-----------|------|:--------:|---------|-------------|
| `provider` | `deepseek` \| `openai` \| `anthropic` | ✓ | — | AI provider to use (deepseek, openai, or anthropic). |
| `apiKey` | string | ✓ | — | API key for the selected provider. |
| `prompt` | string | ✓ | — | The user prompt to send to the AI model. |
| `model` | string |  | — | Model identifier (e.g. gpt-6-luna, claude-sonnet-5-5). Leave blank for the provider's default. |
| `systemMessage` | string |  | — | Optional system/instruction message to set model behavior. |
| `temperature` | number |  | — | Sampling temperature (0–2). Higher values produce more random output. Not every model takes it. |
| `maxTokens` | number |  | — | Maximum number of tokens to generate (1–100000). |
| `topP` | number |  | — | Nucleus sampling cutoff (0–1). Alternative to temperature. |
| `frequencyPenalty` | number |  | — | Penalty for token frequency (-2 to 2). Reduces repetition. |
| `presencePenalty` | number |  | — | Penalty for token presence (-2 to 2). Encourages new topics. |

```yaml
# Summarize a document with DeepSeek using a system message and moderate temperature
- group: ai
  name: prompt
  params:
    provider: deepseek
    apiKey: '{{ deepseekKey }}'
    prompt: 'Summarize the following document: {{ documentText }}'
    systemMessage: 'You are a concise technical writer. Return plain text only.'
    temperature: 0.5
    maxTokens: 300
```
