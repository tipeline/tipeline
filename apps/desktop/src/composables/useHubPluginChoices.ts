import { ref } from 'vue';
import type { PluginOffer, PluginUse } from '@/components/hub/PluginOfferPicker.vue';

/**
 * What a hub workflow's install needs from its plugins, and the choices the person makes
 * about them, for every place that installs one (Hub page, Assistant card).
 *
 * Plugins are named by key (`tipeline/gmail`): Core pins each plain group a workflow uses to
 * one installed plugin (the workflow's own hub's, else Tipeline Hub's, else the only one).
 * When it can't, the person picks: which hub to install it from, or which of several
 * installed ones. The picks go with the install as `pluginChoices`.
 */

/** Mirrors MissingPlugin in apps/core/src/hub/HubWorkflowCatalog.ts. */
export interface MissingPlugin {
  group: string;
  key?: string;
  state: 'notInstalled' | 'disabled' | 'missing' | 'notLoaded' | 'ambiguous' | 'choice';
  pluginName?: string;
  pluginIdentifier?: string;
  hubPlugin?: PluginOffer;
  hubPlugins?: PluginOffer[];
  installed?: PluginUse[];
}

export interface PluginPreview {
  missingPlugins?: MissingPlugin[];
  usesPlugins?: PluginUse[];
}

export type PluginFix = 'install' | 'turnOn' | 'pick' | null;

export function useHubPluginChoices(addedByHand: () => string) {
  /** The plugin each plain group means, by group: sent with the install. */
  const pluginChoices = ref<Record<string, string>>({});
  /** What each row's picker has selected, by group (a key); unset: Core's first choice. */
  const chosenKey = ref<Record<string, string>>({});

  function reset() {
    pluginChoices.value = {};
    chosenKey.value = {};
  }

  /** Whether the person picks between installing a plugin and using an installed one. */
  const isPick = (plugin: MissingPlugin) => plugin.state === 'ambiguous' || plugin.state === 'choice';

  /**
   * What a row lets the person pick from: the hubs that offer it (installed on pick), then,
   * for a pick, the plugins with that group already installed.
   */
  function rowOptions(plugin: MissingPlugin): PluginOffer[] {
    const offers = plugin.hubPlugins ?? [];
    if (!isPick(plugin)) return offers;
    const installed = (plugin.installed ?? []).map((use) => ({
      hubId: '',
      hubName: use.sourceHubName ?? addedByHand(),
      identifier: use.pluginIdentifier,
      name: use.pluginName,
      key: use.key,
      sameHub: use.sameHub,
      installed: true,
    }));
    return [...offers.filter((offer) => !installed.some((use) => use.key === offer.key)), ...installed];
  }

  /** The row's selection: what the person picked, else the first option (Core orders them). */
  function chosenOffer(plugin: MissingPlugin): PluginOffer | undefined {
    const options = rowOptions(plugin);
    return options.find((offer) => offer.key === chosenKey.value[plugin.group]) ?? plugin.hubPlugin ?? options[0];
  }

  function choose(plugin: MissingPlugin, key: string) {
    chosenKey.value = { ...chosenKey.value, [plugin.group]: key };
  }

  /** What the row's button does: install from a hub, turn on, or use the picked installed one. */
  function pluginFix(plugin: MissingPlugin): PluginFix {
    if (isPick(plugin)) {
      const chosen = chosenOffer(plugin);
      return !chosen ? null : chosen.installed ? 'pick' : 'install';
    }
    if (plugin.state === 'notInstalled') return plugin.hubPlugin ? 'install' : null;
    if (plugin.state === 'disabled' && plugin.pluginIdentifier) return 'turnOn';
    return null;
  }

  /** Not installed and no hub offers it: its own message. */
  const pluginMessage = (plugin: MissingPlugin) =>
    plugin.state === 'notInstalled' && !plugin.hubPlugin ? 'notOnHub' : plugin.state;

  const pluginLabel = (plugin: MissingPlugin) => plugin.pluginName ?? plugin.hubPlugin?.name ?? plugin.group;

  /** Missing plugins not settled yet: an ambiguous one the person picked is settled. */
  const stillMissing = (missing: MissingPlugin[] = []) =>
    missing.filter((plugin) => !(isPick(plugin) && pluginChoices.value[plugin.group]));

  /** The plugins it will use, the ones picked for ambiguous groups included. */
  function usesWithChoices(preview: PluginPreview): PluginUse[] {
    const picked = (preview.missingPlugins ?? [])
      .filter((plugin) => isPick(plugin))
      .map((plugin) => plugin.installed?.find((use) => use.key === pluginChoices.value[plugin.group]))
      .filter((use): use is PluginUse => !!use);
    return [...(preview.usesPlugins ?? []), ...picked];
  }

  /**
   * Does what the row's button says. Returns the identifier of a plugin to turn on, if any;
   * the caller turns it on (that click is the consent to run its code) and checks again.
   */
  async function applyFix(
    plugin: MissingPlugin,
    installFromHub: (offer: PluginOffer) => Promise<string | undefined>
  ): Promise<string | undefined> {
    const offer = chosenOffer(plugin);
    const fix = pluginFix(plugin);
    if (fix === 'pick') {
      if (offer) pluginChoices.value = { ...pluginChoices.value, [plugin.group]: offer.key };
      return undefined;
    }
    if (fix === 'install' && offer) {
      const identifier = await installFromHub(offer);
      // Pinned to exactly the plugin picked, whichever the rules would have chosen.
      pluginChoices.value = { ...pluginChoices.value, [plugin.group]: offer.key };
      return identifier;
    }
    return plugin.pluginIdentifier;
  }

  /** The install payload's `pluginChoices`, when there are any. */
  const choicesPayload = () =>
    Object.keys(pluginChoices.value).length ? { pluginChoices: { ...pluginChoices.value } } : {};

  return {
    pluginChoices,
    chosenKey,
    reset,
    rowOptions,
    chosenOffer,
    choose,
    pluginFix,
    pluginMessage,
    pluginLabel,
    stillMissing,
    usesWithChoices,
    applyFix,
    choicesPayload,
  };
}
