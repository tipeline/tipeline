import { computed, ref, type Ref } from 'vue';
import type { PluginPermissions } from '@tipeline/utils';
import type { PluginOffer, PluginUse } from '@/components/hub/PluginOfferPicker.vue';

/**
 * The choices someone makes about an app's plugins before installing it (or updating it,
 * or fixing an installed app): for each plugin its workflows need, which hub to install it
 * from and whether to turn it on. All of them at once, so the install is one confirmation.
 * Mirrors AppDependencyPlan in apps/core/src/hub/HubAppPlan.ts.
 */

export interface PlanOffer extends PluginOffer {
  /** Why the organization doesn't allow it. */
  blockedByPolicy?: string;
}

export interface PlanPlugin {
  group: string;
  key?: string;
  state: 'notInstalled' | 'disabled' | 'missing' | 'notLoaded' | 'ambiguous' | 'choice';
  pluginName?: string;
  pluginIdentifier?: string;
  hubPlugin?: PlanOffer;
  hubPlugins?: PlanOffer[];
  installed?: PluginUse[];
  /** An installed plugin's declared permissions (null: declares none, full access). */
  permissions?: PluginPermissions | null;
  blockedByPolicy?: string;
  /** The workflows that use it. */
  usedBy?: string[];
}

export interface PlanWorkflow {
  alias?: string;
  hubIdentifier?: string;
  name: string;
  state: 'installed' | 'update' | 'link' | 'install' | 'notOnHub' | 'missing';
  identifier?: string;
  calledBy?: string;
}

export interface AppPlan {
  hubId?: string;
  hubName?: string;
  workflows: PlanWorkflow[];
  plugins: PlanPlugin[];
  usesPlugins: PluginUse[];
  problems: string[];
}

export interface AppInstallPayload {
  plugins?: { install: { hubId: string; identifier: string }[]; enable: string[] };
  pluginChoices?: Record<string, string>;
}

/** What a row is about: install from a hub, turn on, pick one, or nothing to do here. */
export type PlanRowKind = 'install' | 'turnOn' | 'pick' | 'info';

export function useAppPluginPlan(plan: Ref<AppPlan | null>, addedByHand: () => string) {
  /** The key picked for each plugin, by group: a hub offer's (installed with the app) or an installed plugin's. */
  const picked = ref<Record<string, string>>({});
  /** Whether to turn each plugin on, by group. Unset: off; a plugin only runs once the person ticks it. */
  const turnOn = ref<Record<string, boolean>>({});

  function reset() {
    picked.value = {};
    turnOn.value = {};
  }

  const rowKind = (plugin: PlanPlugin): PlanRowKind => {
    if (plugin.state === 'notInstalled') return plugin.hubPlugins?.length ? 'install' : 'info';
    if (plugin.state === 'disabled') return 'turnOn';
    if (plugin.state === 'ambiguous' || plugin.state === 'choice') return 'pick';
    return 'info';
  };

  /** The installed plugins a pick row offers, as options next to the hubs'. */
  const installedOptions = (plugin: PlanPlugin): PlanOffer[] =>
    (plugin.installed ?? []).map((use) => ({
      hubId: '',
      hubName: use.sourceHubName ?? addedByHand(),
      identifier: use.pluginIdentifier,
      name: use.pluginName,
      key: use.key,
      sameHub: use.sameHub,
      installed: true,
    }));

  /** What a row lets the person pick from: for a choice, the one installed comes first (kept unless changed). */
  function options(plugin: PlanPlugin): PlanOffer[] {
    const offers = plugin.hubPlugins ?? [];
    if (rowKind(plugin) !== 'pick') return offers;
    const installed = installedOptions(plugin);
    const fresh = offers.filter((offer) => !installed.some((use) => use.key === offer.key));
    return plugin.state === 'choice' ? [...installed, ...fresh] : [...fresh, ...installed];
  }

  /** The row's selection: what was picked, else the first option the organization allows. */
  function chosen(plugin: PlanPlugin): PlanOffer | undefined {
    const list = options(plugin);
    return (
      list.find((offer) => offer.key === picked.value[plugin.group]) ??
      (plugin.state === 'choice' ? list.find((o) => o.key === plugin.key) : undefined) ??
      list.find((offer) => !offer.blockedByPolicy) ??
      list[0]
    );
  }

  function pick(plugin: PlanPlugin, key: string) {
    picked.value = { ...picked.value, [plugin.group]: key };
  }

  /** Whether the row turns its plugin on (a new one after installing it, or one that's off). */
  function willTurnOn(plugin: PlanPlugin): boolean {
    const kind = rowKind(plugin);
    if (kind === 'turnOn') return !plugin.blockedByPolicy && (turnOn.value[plugin.group] ?? false);
    if (kind === 'install' || kind === 'pick') {
      const offer = chosen(plugin);
      if (!offer || offer.installed || offer.blockedByPolicy) return false;
      return turnOn.value[plugin.group] ?? false;
    }
    return false;
  }

  function setTurnOn(plugin: PlanPlugin, value: boolean) {
    turnOn.value = { ...turnOn.value, [plugin.group]: value };
  }

  /** The permissions shown for turning a row's plugin on: the installed one's, or the picked offer's. */
  function permissionsFor(plugin: PlanPlugin): PluginPermissions | null | undefined {
    if (rowKind(plugin) === 'turnOn') return plugin.permissions;
    return chosen(plugin)?.permissions;
  }

  /** Rows that keep the install from going ahead: nothing to install it from, or only what the organization forbids. */
  const blocking = computed(() =>
    (plan.value?.plugins ?? []).filter((plugin) => {
      const kind = rowKind(plugin);
      if (plugin.state === 'notInstalled') return kind === 'info' || !!chosen(plugin)?.blockedByPolicy;
      if (plugin.state === 'ambiguous') return !chosen(plugin) || !!chosen(plugin)?.blockedByPolicy;
      return false;
    })
  );

  /** Rows that need a look: anything but "already fine". */
  const rows = computed(() => plan.value?.plugins ?? []);

  /** The install request's plugin decisions and picks. */
  function payload(): AppInstallPayload {
    const install: { hubId: string; identifier: string }[] = [];
    const enable: string[] = [];
    const pluginChoices: Record<string, string> = {};
    for (const plugin of plan.value?.plugins ?? []) {
      const kind = rowKind(plugin);
      if (kind === 'turnOn') {
        if (willTurnOn(plugin) && plugin.key) enable.push(plugin.key);
        continue;
      }
      if (kind !== 'install' && kind !== 'pick') continue;
      const offer = chosen(plugin);
      if (!offer) continue;
      if (offer.installed) {
        // Keep using an installed one: say which, when the group alone wouldn't.
        if (plugin.state === 'ambiguous' || offer.key !== plugin.key) pluginChoices[plugin.group] = offer.key;
        continue;
      }
      install.push({ hubId: offer.hubId, identifier: offer.identifier });
      if (willTurnOn(plugin)) enable.push(offer.key);
    }
    return {
      ...(install.length || enable.length ? { plugins: { install, enable } } : {}),
      ...(Object.keys(pluginChoices).length ? { pluginChoices } : {}),
    };
  }

  /** Whether the install has anything to ask about plugins at all. */
  const needsDecisions = computed(() => rows.value.some((plugin) => rowKind(plugin) !== 'info') || blocking.value.length > 0);

  const label = (plugin: PlanPlugin) => plugin.pluginName ?? plugin.hubPlugin?.name ?? plugin.group;

  return {
    picked,
    turnOn,
    reset,
    rows,
    rowKind,
    options,
    chosen,
    pick,
    willTurnOn,
    setTurnOn,
    permissionsFor,
    blocking,
    payload,
    needsDecisions,
    label,
  };
}
