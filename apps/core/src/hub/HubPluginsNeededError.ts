import type { MissingPlugin } from '@/hub/HubWorkflowCatalog';

/**
 * An app install or update that needs plugins the person hasn't agreed to install: nothing
 * was installed. Carries the plugins, so the caller can offer them (the Hub drawer, the
 * CLI's --with-plugins) instead of only showing the message.
 */
export class HubPluginsNeededError extends Error {
  readonly code = 'plugins_needed';
  constructor(
    message: string,
    public plugins: MissingPlugin[]
  ) {
    super(message);
    this.name = 'HubPluginsNeededError';
  }
}
