import { ScriptHost } from './ScriptHost';
import { z } from 'zod';
import { validations } from '@tipeline/schemas';

type RunScriptParams = z.infer<typeof validations.script.runScript.runtime.schema>;

/**
 * @group Actions
 */
export class GroupScript {
  /**
   * Runs a short JavaScript snippet in a sandbox and returns its result.
   *
   * Use it to compute a value (reshape a list, build text, work out a date)
   * from the values you pass in `context`. The code is the body of an async
   * function: `await` works, and `return` hands the value back to the step.
   *
   * **The script is plain JavaScript, not Node.js.** It can't reach anything
   * outside itself:
   *
   * - No `require` or `import`, so no Node.js modules (`fs`, `path`, `os`,
   *   `child_process`…) and no npm packages.
   * - No `process`, `global` or `module`: no environment variables, no home
   *   folder, no current directory.
   * - No files, folders, network (`fetch`), timers (`setTimeout`) or shell
   *   commands.
   * - Workflow variables aren't visible by themselves: pass each one in
   *   `context`. Only plain values (text, numbers, true/false, lists, plain
   *   objects) go through; opened things such as a browser, a connection or an
   *   image don't.
   *
   * Built-in JavaScript (`Math`, `JSON`, `Date`, `RegExp`, arrays, strings) is
   * available. For formatting, `toLocaleString`, `toLocaleDateString`,
   * `toLocaleTimeString`, `Intl.DateTimeFormat` and `Intl.NumberFormat` work as
   * in Node; other `Intl` formatters and `Buffer` aren't there (use `btoa` and
   * `atob` for base64). A `log(...)` helper writes debug output. A script stops
   * after 30 seconds or 256 MB of memory.
   *
   * It runs in its own JavaScript engine (QuickJS), in a separate process with
   * no access to files, programs or settings, so a workflow from a hub can't
   * use a script to reach anything else on the computer.
   *
   * For work outside the script, use the matching actions and pass their
   * results in: the file and folder actions to list, read, rename or move
   * files; the http actions for web requests; `system.runApplication` to run a
   * command on this computer.
   *
   * @param params - The input parameters.
   * @returns The value returned by the script, or `undefined` if nothing is returned.
   * @example
   * ```yaml
   * # Compute a derived value from pipeline variables and return it
   * - group: script
   *   name: runScript
   *   params:
   *     code: |
   *       const full = firstName + ' ' + lastName;
   *       return full.toUpperCase();
   *     context:
   *       firstName: '{{ firstName }}'
   *       lastName: '{{ lastName }}'
   * ```
   */
  static async runScript(params: RunScriptParams): Promise<any> {
    const { code, context = {} } = validations.script.runScript.runtime.validate(params);
    return GroupScript.execute(code, context);
  }

  /**
   * Runs `code` in the sandbox. Shared by the action and the editor's preview
   * (Core.scriptPreview), so both see exactly the same scope and behavior;
   * the preview only shortens the timeout and collects `log()` output.
   */
  static async execute(
    code: string,
    context: Record<string, any>,
    options: { timeout?: number; onLog?: (args: any[]) => void } = {}
  ): Promise<any> {
    const { timeout = 30000, onLog } = options;
    try {
      return await ScriptHost.run(code, GroupScript.sanitizeContext(context), { timeout, onLog });
    } catch (error: any) {
      throw new Error(`[script.runScript] ${error.message}`);
    }
  }

  private static sanitizeContext(userContext: Record<string, any>): Record<string, any> {
    const result: Record<string, any> = {};

    for (const [key, value] of Object.entries(userContext)) {
      if (
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean' ||
        Array.isArray(value) ||
        (typeof value === 'object' && value !== null && !(value instanceof Function))
      ) {
          result[key] = value;
      }
    }

    return result;
  }
}
