import { describe, expect, it } from 'vitest';
import { GroupScript } from '@/action/actions/script/actions';
import { ScriptHost, encodeContext, scriptHostFlags } from '@/action/actions/script/ScriptHost';

describe('GroupScript', () => {
  describe('runScript', () => {
    it('returns the value returned by the script', async () => {
      const result = await GroupScript.runScript({ code: 'return 1 + 1;' });
      expect(result).toBe(2);
    });

    it('returns undefined when the script does not return anything', async () => {
      const result = await GroupScript.runScript({ code: 'const x = 1;' });
      expect(result).toBeUndefined();
    });

    it('exposes context values inside the sandbox', async () => {
      const result = await GroupScript.runScript({
        code: 'return firstName + " " + lastName;',
        context: { firstName: 'Ada', lastName: 'Lovelace' },
      });
      expect(result).toBe('Ada Lovelace');
    });

    it('supports async scripts via allowAsync', async () => {
      const result = await GroupScript.runScript({
        code: 'const value = await Promise.resolve(21); return value * 2;',
      });
      expect(result).toBe(42);
    });

    it('returns objects and arrays as plain data', async () => {
      const result = await GroupScript.runScript({
        code: 'return { a: 1, b: [1, 2, 3] };',
      });
      expect(result).toEqual({ a: 1, b: [1, 2, 3] });
    });

    it('provides a log helper that does not throw', async () => {
      const result = await GroupScript.runScript({
        code: 'log("debug message"); return "done";',
      });
      expect(result).toBe('done');
    });

    it('does not expose Node internals like require or process', async () => {
      const result = await GroupScript.runScript({
        code: 'return typeof require + "," + typeof process;',
      });
      expect(result).toBe('undefined,undefined');
    });

    it('wraps a thrown error with the action prefix', async () => {
      await expect(
        GroupScript.runScript({ code: 'throw new Error("boom");' })
      ).rejects.toThrow('[script.runScript] boom');
    });

    it('rejects when the script has a syntax error', async () => {
      await expect(GroupScript.runScript({ code: 'return (' })).rejects.toThrow(
        '[script.runScript]'
      );
    });

    it('strips functions out of the context before exposing it to the sandbox', async () => {
      const result = await GroupScript.runScript({
        code: 'return typeof notAFunction;',
        context: { notAFunction: (() => 'nope') as any },
      });
      expect(result).toBe('undefined');
    });

    it('throws a validation error when code is missing', async () => {
      await expect(GroupScript.runScript({} as any)).rejects.toThrow();
    });

    it('throws a validation error when code is an empty string', async () => {
      await expect(GroupScript.runScript({ code: '' })).rejects.toThrow();
    });
  });

  describe('sandbox', () => {
    it('passes dates in the context in as dates', async () => {
      const result = await GroupScript.runScript({
        code: 'return [when instanceof Date, when.toISOString(), list[0] instanceof Date];',
        context: { when: new Date('2026-12-09T15:00:00Z'), list: [new Date(0)] },
      });
      expect(result).toEqual([true, '2026-12-09T15:00:00.000Z', true]);
    });

    it('returns dates as ISO text, like a JSON copy', async () => {
      const result = await GroupScript.runScript({ code: 'return { at: new Date(0) };' });
      expect(result).toEqual({ at: '1970-01-01T00:00:00.000Z' });
    });

    it('formats dates and numbers the way Node does', async () => {
      const at = new Date('2026-12-09T15:00:00Z');
      const result = await GroupScript.runScript({
        code: `return [
          at.toLocaleDateString('sv'),
          at.toLocaleString('en-US', { timeZone: 'UTC' }),
          (1234.5).toLocaleString('en-US'),
          new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(1234.5),
          Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long' }).format(at),
          Intl.DateTimeFormat().resolvedOptions().timeZone,
        ];`,
        context: { at },
      });
      expect(result).toEqual([
        at.toLocaleDateString('sv'),
        at.toLocaleString('en-US', { timeZone: 'UTC' }),
        (1234.5).toLocaleString('en-US'),
        new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(1234.5),
        'December',
        Intl.DateTimeFormat().resolvedOptions().timeZone,
      ]);
    });

    it('uses the same local time as Core', async () => {
      const at = new Date('2026-12-09T15:00:00Z');
      const result = await GroupScript.runScript({ code: 'return [at.getHours(), at.getTimezoneOffset()];', context: { at } });
      expect(result).toEqual([at.getHours(), at.getTimezoneOffset()]);
    });

    it('throws a RangeError for a bad locale option', async () => {
      await expect(
        GroupScript.runScript({ code: "return (1).toLocaleString('en-US', { style: 'currency' });" })
      ).rejects.toThrow(/currency/i);
    });

    it('has btoa and atob for base64', async () => {
      const result = await GroupScript.runScript({ code: "return [btoa('hello'), atob('aGVsbG8=')];" });
      expect(result).toEqual(['aGVsbG8=', 'hello']);
    });

    it('keeps NaN, big numbers and text results as they are', async () => {
      expect(await GroupScript.runScript({ code: 'return NaN;' })).toBeNaN();
      expect(await GroupScript.runScript({ code: 'return 2 ** 53;' })).toBe(2 ** 53);
      expect(await GroupScript.runScript({ code: "return 'ñandú';" })).toBe('ñandú');
    });

    it('reports a result that cannot be copied', async () => {
      await expect(GroupScript.runScript({ code: 'const a = {}; a.self = a; return a;' })).rejects.toThrow(
        /\[script\.runScript\].*circular/i
      );
    });

    it('has no way out to Node', async () => {
      const result = await GroupScript.runScript({
        code: `return [
          typeof fetch, typeof setTimeout, typeof Buffer, typeof globalThis.process, typeof require,
          (function () { return this; })().constructor.constructor('return typeof process')(),
          typeof __tipelineHost, typeof __tipelineContext,
        ];`,
      });
      expect(result).toEqual(['undefined', 'undefined', 'undefined', 'undefined', 'undefined', 'undefined', 'undefined', 'undefined']);
    });

    it('stops a loop that never ends', async () => {
      await expect(GroupScript.execute('while (true) {}', {}, { timeout: 300 })).rejects.toThrow(
        "[script.runScript] Stopped after 0.3 s: the script didn't finish."
      );
    });

    it('stops an await that never settles at once', async () => {
      const started = Date.now();
      await expect(GroupScript.runScript({ code: 'await new Promise(() => {});' })).rejects.toThrow(/didn't finish/);
      expect(Date.now() - started).toBeLessThan(5000);
    });

    it('stops a script that uses too much memory', async () => {
      await expect(
        GroupScript.runScript({ code: "const a = []; while (true) a.push('x'.repeat(1e6) + a.length);" })
      ).rejects.toThrow(/more than 256 MB of memory/);
    }, 20_000);

    it('keeps working after a script fails or the sandbox is stopped', async () => {
      await expect(GroupScript.runScript({ code: 'throw new Error("first");' })).rejects.toThrow('first');
      ScriptHost.stop();
      expect(await GroupScript.runScript({ code: 'return "again";' })).toBe('again');
    });

    it('does not let one script see another one’s globals', async () => {
      await GroupScript.runScript({ code: 'globalThis.leak = 1;' });
      expect(await GroupScript.runScript({ code: 'return typeof leak;' })).toBe('undefined');
    });

    it('starts the host with Node permissions and no file writes or programs', () => {
      const flags = scriptHostFlags();
      expect(flags[0]).toBe('--permission');
      expect(flags.filter((f) => !f.startsWith('--allow-fs-read='))).toEqual(['--permission']);
      expect(flags).not.toContain('--allow-fs-read=*');
    });

    it('encodes context dates, including invalid ones', () => {
      expect(JSON.parse(encodeContext({ a: new Date(0), b: new Date(NaN), c: [1, 'x'] }))).toEqual({
        a: { __tipelineDate: '1970-01-01T00:00:00.000Z' },
        b: { __tipelineDate: null },
        c: [1, 'x'],
      });
    });
  });
});
