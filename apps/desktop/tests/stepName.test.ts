import { describe, expect, it } from 'vitest';
import { stepName } from '@/utils/stepName';

describe('stepName', () => {
  it("is the step's own name", () => {
    expect(stepName({ group: 'http', name: 'request', label: 'Upload to the reports server' }, 'HTTP Request')).toBe(
      'Upload to the reports server'
    );
    expect(stepName({ group: 'http', name: 'request', label: '  Upload  ' }, 'HTTP Request')).toBe('Upload');
  });

  it("is empty without a label, or when the label is just the action's name", () => {
    expect(stepName({ group: 'http', name: 'request' }, 'HTTP Request')).toBe('');
    expect(stepName({ group: 'http', name: 'request', label: '' }, 'HTTP Request')).toBe('');
    // What the actions library used to save, translated or not.
    expect(stepName({ group: 'http', name: 'request', label: 'HTTP Request' }, 'HTTP Request')).toBe('');
    expect(stepName({ group: 'http', name: 'request', label: 'http request' }, 'Petición HTTP')).toBe('');
    expect(stepName({ group: 'http', name: 'request', label: 'Petición HTTP' }, 'Petición HTTP')).toBe('');
    // A plugin action's library label is its name.
    expect(stepName({ group: 'gmail', name: 'sendEmail', label: 'sendEmail' }, '')).toBe('');
    expect(stepName({ group: 'gmail', name: 'sendEmail', label: 'Tell the team' }, '')).toBe('Tell the team');
  });

  it('is empty for no step', () => {
    expect(stepName(null)).toBe('');
  });
});
