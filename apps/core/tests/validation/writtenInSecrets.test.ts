import { describe, expect, it } from 'vitest';
import { TaskValidator } from '@validation/TaskValidation';
import { TaskFactory } from '@task/TaskFactory';
import { holdsWrittenInSecret } from '@tipeline/schemas';

// A secret's value never goes in a workflow: a definition holding one is refused, wherever
// it comes from. The values a run is given are not a definition.
const workflow = (variable: Record<string, unknown>) => ({
  name: 'W',
  description: 'd',
  pipeline: {
    variables: [{ name: 'apiKey', type: 'string', secret: true, ...variable }],
    actions: [{ group: 'system', name: 'message', params: { text: 'hi' } }],
  },
});

describe('secrets written into a workflow', () => {
  it('refuses a secret variable that holds its value', () => {
    expect(() => TaskValidator.validateFormat(workflow({ value: 'sk-123' }))).toThrow(
      /Secret variable "apiKey" has its value written into the workflow/
    );
  });

  it('names every one, and says what to do instead', () => {
    const w: any = workflow({ value: 'a' });
    w.pipeline.variables.push({ name: 'token', type: 'object', secret: true, value: { t: 1 } });
    expect(() => TaskValidator.validateFormat(w)).toThrow(/"apiKey", "token" have their values.*valueFromGlobal/s);
  });

  it('accepts a secret with no value, or one read from a global or the environment', () => {
    for (const variable of [{}, { value: '' }, { value: null }, { valueFromGlobal: 'API_KEY' }, { valueFromEnv: 'API_KEY' }]) {
      expect(() => TaskValidator.validateFormat(workflow(variable))).not.toThrow();
    }
  });

  it('leaves values of variables that are not secret alone', () => {
    expect(() => TaskValidator.validateFormat(workflow({ secret: false, value: 'plain' }))).not.toThrow();
  });

  it('accepts a secret among the values a run is given', () => {
    expect(() => TaskValidator.validateFormat(workflow({ value: 'sk-123' }), { runInputs: true })).not.toThrow();
  });

  it('a workflow sent to run is checked before its values go in', async () => {
    const content = [
      'name: W',
      'description: d',
      'pipeline:',
      '  variables:',
      '    - { name: apiKey, type: string, secret: true, required: true }',
      '  actions:',
      '    - { group: system, name: message, params: { text: hi } }',
    ].join('\n');
    const task = await TaskFactory.fromContent(content, 'w', 'c', { apiKey: 'sk-given' });
    expect(task.getName()).toBe('W');

    const written = content.replace('required: true', "value: 'sk-in-file'");
    await expect(TaskFactory.fromContent(written, 'w', 'c', {})).rejects.toThrow(/written into the workflow/);
  });

  it('counts an empty list or object as no value', () => {
    expect(holdsWrittenInSecret({ secret: true, value: [] })).toBe(false);
    expect(holdsWrittenInSecret({ secret: true, value: {} })).toBe(false);
    expect(holdsWrittenInSecret({ secret: true, value: 0 })).toBe(true);
    expect(holdsWrittenInSecret({ secret: true, value: false })).toBe(true);
  });
});
