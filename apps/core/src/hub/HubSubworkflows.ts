import type { Hub } from '@database/models/Hub';
import type { HubCatalogItem } from '@/hub/HubProvider';
import { TaskService } from '@database/services/TaskService';
import { AppService } from '@database/services/AppService';
import {
  calledWorkflowIdentifiers,
  readAppSource,
  WorkflowUsageService,
} from '@database/services/WorkflowUsageService';
import { hubUpdateState } from '@/hub/HubUpdatePolicy';
import { comparableFingerprint } from '@utils/comparableWorkflow';
import {
  runnableContract,
  subworkflowContract,
  subworkflowStepLabel,
  subworkflowSteps,
  variableTypes,
  type ContractIssue,
  type ContractIssueKind,
} from '@engine/SubworkflowContract';

/**
 * Sub-workflows of hub workflows (see internals/hub-subworkflows.md). A `subtask.exec` step
 * in a hub workflow names a workflow of the same hub by catalog identifier (`hub: x`). A hub
 * install resolves each one: the workflow already installed from that hub is reused, an
 * identical unedited copy installed from a file is linked to the hub, anything else is
 * installed from the hub. The step keeps `hub` and gets the local `identifier`, which runs use.
 */

/** A catalog identifier: no hub id, no path. `:` or `/` would mean another hub. */
const CATALOG_IDENTIFIER = /^[^:/\\\s]+$/;

const TEMPLATED = /\{\{|\{=/;

/** A step's `hub` reference, or null for a step that has none. */
export function hubRefOf(action: any): string | null {
  const ref = action?.params?.hub;
  return typeof ref === 'string' && ref.trim() ? ref.trim() : null;
}

/**
 * A hub workflow calls other workflows only with `hub:` references to its own hub. An
 * identifier or a file path is from its author's computer and can't work anywhere else.
 */
export function assertHubCallsUseHubRefs(task: any, hub: Hub, name: string) {
  for (const { action, at } of subworkflowSteps(task)) {
    const params = action?.params ?? {};
    const label = subworkflowStepLabel(action, at);
    const ref = hubRefOf(action);
    if (ref) {
      if (!CATALOG_IDENTIFIER.test(ref)) {
        throw new Error(
          `Workflow "${name}" from hub "${hub.name}" (${label}) names "${ref}", a workflow on another hub. ` +
            `A hub workflow can only call workflows from its own hub.`
        );
      }
      continue;
    }
    const identifier = typeof params.identifier === 'string' ? params.identifier.trim() : '';
    const path = typeof params.path === 'string' ? params.path.trim() : '';
    if ((identifier && !TEMPLATED.test(identifier)) || (path && !TEMPLATED.test(path))) {
      throw new Error(
        `Workflow "${name}" from hub "${hub.name}" (${label}) calls a workflow by ${identifier ? `an identifier from its author's computer ("${identifier}")` : `a file on its author's computer ("${path}")`}. ` +
          `Ask the hub's owner to publish it with hub: <catalog id>.`
      );
    }
  }
}

/**
 * A workflow as a file to share: a `hub` step keeps only `hub`, since its identifier exists
 * only on this computer. Installing the file (or publishing it to the hub) resolves it again.
 */
export function withoutHubIdentifiers(task: any): any {
  const copy = structuredClone(task);
  for (const { action } of subworkflowSteps(copy)) {
    if (!hubRefOf(action)) continue;
    const { identifier: _identifier, ...params } = action.params;
    action.params = params;
  }
  return copy;
}

/** Replaces each `hub` step's identifier (and drops a `path`), at any depth. */
export function withHubIdentifiers(
  task: any,
  identifierOf: (ref: string) => string | undefined
): any {
  const copy = structuredClone(task);
  for (const { action } of subworkflowSteps(copy)) {
    const ref = hubRefOf(action);
    if (!ref) continue;
    const identifier = identifierOf(ref);
    if (!identifier) continue;
    const { path: _path, ...params } = action.params;
    action.params = { ...params, hub: ref, identifier };
  }
  return copy;
}

/**
 * Keeps a saved workflow's `hub` steps honest (decision 7): a step whose workflow the user
 * changed loses `hub` (it's a plain local call now); a step whose workflow is gone but was
 * installed again from its hub gets the new identifier. Changes `next` in place.
 */
export async function reconcileHubSteps(previousSource: unknown, next: any, hubId?: string | null) {
  const before = new Map<string, unknown>();
  for (const { action } of subworkflowSteps(previousSource)) {
    if (typeof action?.identifier === 'string')
      before.set(action.identifier, action.params?.identifier);
  }
  for (const { action } of subworkflowSteps(next)) {
    const ref = hubRefOf(action);
    if (!ref) continue;
    const id = action.params.identifier;
    if (
      typeof action.identifier === 'string' &&
      before.has(action.identifier) &&
      before.get(action.identifier) !== id
    ) {
      const { hub: _hub, ...params } = action.params;
      action.params = params;
      continue;
    }
    if (typeof id === 'string' && id && (await TaskService.getByIdentifier(id))) continue;
    const copy = await TaskService.findHubCopy(ref, hubId);
    if (copy) action.params = { ...action.params, identifier: copy.identifier };
  }
}

/**
 * The one workflow installed from a file, unedited and not linked to a hub, that is the same
 * workflow as `task`. Two that match link neither: which one was meant can't be told.
 */
export async function findLinkableCopy(
  task: any
): Promise<{ identifier: string; name: string } | null> {
  const wanted = comparableFingerprint(task);
  if (!wanted) return null;
  const matches = [];
  for (const copy of await TaskService.getUnchangedLocalCopies()) {
    let source: any;
    try {
      source = JSON.parse(copy.source);
    } catch {
      continue;
    }
    if (comparableFingerprint(source) === wanted) matches.push(copy);
  }
  return matches.length === 1 ? { identifier: matches[0].identifier, name: matches[0].name } : null;
}

// ---------------------------------------------------------------------------
// Callers: what an update of a workflow would break
// ---------------------------------------------------------------------------

export interface CallerProblem {
  /** The workflow or app whose call no longer fits. */
  caller: { type: 'task' | 'app'; identifier: string; name: string };
  /** Where in it, as a sentence part: `step "Get summary"`, or `page "Overview", runnable "health"`. */
  where: string;
  /** A workflow's step: its label, else its position. */
  step?: string;
  /** An app's page (name) and runnable. */
  page?: string;
  runnable?: string;
  issues: { kind: ContractIssueKind; name: string }[];
}

const parse = (source: unknown): any => {
  if (!source) return null;
  if (typeof source === 'object') return source;
  try {
    return JSON.parse(String(source));
  } catch {
    return null;
  }
};

const ISSUE_TEXT: Record<ContractIssueKind, string> = {
  no_input: 'input "{name}" is gone',
  private_input: 'input "{name}" is private now',
  output_as_input: 'input "{name}" is an output now',
  required_input: 'needs the new input "{name}"',
  no_output: 'output "{name}" is gone',
  private_output: 'output "{name}" is private now',
  secret_output: 'output "{name}" is secret now',
  type: '"{name}" has another type',
};

export function describeIssues(issues: { kind: ContractIssueKind; name: string }[]): string {
  return issues.map((issue) => ISSUE_TEXT[issue.kind].replace('{name}', issue.name)).join(', ');
}

export function describeCallerProblems(problems: CallerProblem[]): string {
  return problems
    .map(
      (p) =>
        `  ${p.caller.type === 'app' ? 'App ' : ''}"${p.caller.name}", ${p.where}: ${describeIssues(p.issues)}`
    )
    .join('\n');
}

const issueRefs = (issues: ContractIssue[]) => issues.map(({ kind, name }) => ({ kind, name }));

/**
 * The installed workflows (sub-workflow steps) and apps (run runnables) whose call to
 * `childIdentifier` would no longer fit if its source became `nextSource`. `exclude`:
 * callers about to be replaced anyway (a parent updating along with its child).
 */
export async function callerProblems(
  childIdentifier: string,
  childName: string,
  nextSource: unknown,
  exclude: string[] = []
): Promise<CallerProblem[]> {
  const problems: CallerProblem[] = [];
  const what = `"${childName}"`;

  for (const user of await WorkflowUsageService.calledBy(childIdentifier)) {
    if (exclude.includes(user.identifier)) continue;
    const record: any = await TaskService.getByIdentifier(user.identifier);
    const source = parse(record?.source);
    if (!source) continue;
    const types = variableTypes(source);
    for (const { action, at } of subworkflowSteps(source)) {
      if (action?.params?.identifier !== childIdentifier) continue;
      const { issues } = subworkflowContract(action.params, nextSource, what, types);
      if (issues.length) {
        problems.push({
          caller: { type: 'task', identifier: user.identifier, name: record.name ?? user.name },
          where: subworkflowStepLabel(action, at),
          step: typeof action?.label === 'string' && action.label.trim() ? action.label.trim() : at,
          issues: issueRefs(issues),
        });
      }
    }
  }

  for (const app of await WorkflowUsageService.usedBy(childIdentifier)) {
    if (exclude.includes(app.identifier)) continue;
    const record: any = await AppService.getByIdentifier(app.identifier);
    const data = readAppSource(record?.source);
    if (!data) continue;
    for (const { page, name, runnable } of runnablesFor(data, childIdentifier)) {
      const issues = runnableContract(runnable, nextSource, what);
      if (issues.length) {
        problems.push({
          caller: { type: 'app', identifier: app.identifier, name: record.name ?? app.name },
          where: `page "${page.name ?? page.id}", runnable "${name}"`,
          page: String(page.name ?? page.id),
          runnable: name,
          issues: issueRefs(issues),
        });
      }
    }
  }
  return problems;
}

/** An app's run runnables that use the workflow with this identifier. */
function runnablesFor(app: any, identifier: string): { page: any; name: string; runnable: any }[] {
  const aliases = new Set(
    Object.entries(app?.workflows && typeof app.workflows === 'object' ? app.workflows : {})
      .filter(([, ref]: [string, any]) => ref?.identifier === identifier)
      .map(([alias]) => alias)
  );
  return appRunRunnables(app).filter(({ runnable }) => aliases.has(runnable.workflow));
}

/** Every run runnable of an app document, with its page. */
export function appRunRunnables(app: any): { page: any; name: string; runnable: any }[] {
  const found: { page: any; name: string; runnable: any }[] = [];
  for (const page of Array.isArray(app?.pages) ? app.pages : []) {
    const runnables = page?.runnables && typeof page.runnables === 'object' ? page.runnables : {};
    for (const [name, runnable] of Object.entries<any>(runnables)) {
      if (runnable && runnable.mode === 'run') found.push({ page, name, runnable });
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// Planning a hub install or update
// ---------------------------------------------------------------------------

export type SubworkflowNodeKind = 'reuse' | 'install' | 'update' | 'link';

export interface SubworkflowNode {
  ref: string;
  kind: SubworkflowNodeKind;
  name: string;
  /** Known for reuse, link and update; set for install once it's written. */
  identifier?: string;
  /** The workflow as it will be once the plan is applied. */
  source: any;
  item?: HubCatalogItem;
}

export interface PlanContext {
  hub: Hub;
  catalog: HubCatalogItem[];
  /** The workflow being installed or updated. `identifier`: set when it's installed already. */
  root: { ref: string; name: string; task: any; identifier?: string };
  /** "install" or "update", for messages. */
  verb: 'install' | 'update';
  /** Reads and checks a hub workflow (HubSyncService.fetchAndValidateTask). */
  fetch: (item: HubCatalogItem) => Promise<any>;
  /** Installs a hub workflow whose own references are resolved already. */
  install: (item: HubCatalogItem, task: any) => Promise<{ identifier: string }>;
  /** Updates an installed hub workflow from its hub; its callers were checked already. */
  update: (identifier: string) => Promise<unknown>;
  /** Install separate copies instead of linking identical ones already installed. */
  separateCopies?: boolean;
}

export interface SubworkflowPlan {
  /** Children first, in the order they're written. */
  nodes: SubworkflowNode[];
  /**
   * The root with its hub steps resolved, for reports made before anything is written: a
   * child not installed yet is `planned:<catalog id>`, which `loadWorkflow` reads.
   */
  preview: any;
  loadWorkflow: (identifier: string) => Promise<any>;
  /** Writes the children; returns the root with its hub steps resolved. */
  apply: () => Promise<any>;
}

const PLANNED = 'planned:';

/**
 * Works out what a hub install or update of `root` needs for its `hub:` references, and
 * refuses before anything is written when one can't work: a cycle, a workflow not on the
 * hub, or a call the child (even the hub's latest version) doesn't fit.
 */
export async function planHubSubworkflows(ctx: PlanContext): Promise<SubworkflowPlan> {
  const { hub, catalog, root } = ctx;
  const nodes = new Map<string, SubworkflowNode>();
  const order: SubworkflowNode[] = [];
  const refuse = (reason: string) =>
    new Error(`Can't ${ctx.verb} "${root.name}" from hub "${hub.name}": ${reason}`);
  const catalogItem = (ref: string) =>
    catalog.find((i) => i.type === 'task' && i.identifier === ref);

  const makeNode = async (ref: string, ownerName: string): Promise<SubworkflowNode> => {
    if (!CATALOG_IDENTIFIER.test(ref)) {
      throw refuse(
        `"${ownerName}" names "${ref}", a workflow on another hub. A hub workflow can only call workflows from its own hub.`
      );
    }
    const existing: any = await TaskService.getByHubRef(hub.id, ref);
    if (existing) {
      return {
        ref,
        kind: 'reuse',
        name: existing.name,
        identifier: existing.identifier,
        source: parse(existing.source) ?? {},
      };
    }
    const item = catalogItem(ref);
    if (!item) throw refuse(`"${ownerName}" calls "${ref}", which is not on hub "${hub.name}".`);
    const fetched = await ctx.fetch(item);
    const name = fetched?.name ?? item.name ?? ref;
    if (!ctx.separateCopies) {
      const copy = await findLinkableCopy(fetched);
      if (copy)
        return { ref, kind: 'link', name, identifier: copy.identifier, source: fetched, item };
    }
    return { ref, kind: 'install', name, source: fetched, item };
  };

  /** An installed workflow that (through what it calls) runs the root again. */
  const reachesRoot = async (identifier: string, seen = new Set<string>()): Promise<boolean> => {
    if (!root.identifier) return false;
    if (identifier === root.identifier) return true;
    if (seen.has(identifier)) return false;
    seen.add(identifier);
    const record: any = await TaskService.getByIdentifier(identifier);
    for (const next of calledWorkflowIdentifiers(record?.source)) {
      if (await reachesRoot(next, seen)) return true;
    }
    return false;
  };

  const ensureContract = async (
    node: SubworkflowNode,
    action: any,
    at: string,
    ownerName: string,
    types: Map<string, string>
  ) => {
    const what = `"${node.name}"`;
    const issues = subworkflowContract(action.params, node.source, what, types).issues;
    if (!issues.length) return;
    const label = `"${ownerName}", ${subworkflowStepLabel(action, at)}`;

    if (node.kind === 'reuse') {
      const item = catalogItem(node.ref);
      if (item) {
        const latest = await ctx.fetch(item);
        const latestIssues = subworkflowContract(action.params, latest, what, types).issues;
        if (!latestIssues.length) {
          const record: any = await TaskService.getByIdentifier(node.identifier!);
          if (hubUpdateState(record?.version, latest?.version ?? item.version) === 'current') {
            // Same version as the hub's: only a local change can explain the difference.
            throw refuse(
              `${label} doesn't fit your installed copy of ${what}${TaskService.hubEdited(record) ? ' (it was changed)' : ''}:\n` +
                issues.map((issue) => `  ${issue.message}`).join('\n') +
                `\nThe hub's version fits: undo the change, or install ${what} again from the hub.`
            );
          }
          const broken = await callerProblems(
            node.identifier!,
            node.name,
            latest,
            root.identifier ? [root.identifier] : []
          );
          if (broken.length) {
            throw refuse(
              `it needs a newer version of ${what}, which would break other workflows or apps:\n${describeCallerProblems(broken)}`
            );
          }
          node.kind = 'update';
          node.source = latest;
          return;
        }
        throw refuse(
          `${label} doesn't fit ${what}, even in the hub's version ${latest?.version ?? item.version}:\n` +
            latestIssues.map((issue) => `  ${issue.message}`).join('\n')
        );
      }
    }
    throw refuse(
      `${label} doesn't fit ${what}:\n` + issues.map((issue) => `  ${issue.message}`).join('\n')
    );
  };

  const visit = async (owner: { name: string; task: any }, stack: string[]) => {
    const types = variableTypes(owner.task);
    for (const { action, at } of subworkflowSteps(owner.task)) {
      const ref = hubRefOf(action);
      if (!ref) continue;
      if (stack.includes(ref)) {
        const chain = [...stack.slice(stack.indexOf(ref)), ref]
          .map((r) => `"${r === root.ref ? root.name : (nodes.get(r)?.name ?? r)}"`)
          .join(' → ');
        throw refuse(`it would call itself: ${chain}.`);
      }
      let node = nodes.get(ref);
      if (!node) {
        node = await makeNode(ref, owner.name);
        nodes.set(ref, node);
        if (node.kind === 'reuse' || node.kind === 'link') {
          if (await reachesRoot(node.identifier!)) {
            throw refuse(
              `it would call itself: "${root.name}" → "${node.name}" → … → "${root.name}".`
            );
          }
        }
        if (node.kind === 'install')
          await visit({ name: node.name, task: node.source }, [...stack, ref]);
        order.push(node);
      }
      await ensureContract(node, action, at, owner.name, types);
    }
  };

  await visit({ name: root.name, task: root.task }, [root.ref]);

  const identifierOf = (ref: string) => nodes.get(ref)?.identifier;
  const preview = withHubIdentifiers(root.task, (ref) => identifierOf(ref) ?? `${PLANNED}${ref}`);
  const loadWorkflow = async (identifier: string) => {
    const node = identifier.startsWith(PLANNED)
      ? nodes.get(identifier.slice(PLANNED.length))
      : order.find((n) => n.identifier === identifier && n.kind === 'update');
    if (node) {
      const source =
        node.kind === 'install'
          ? withHubIdentifiers(node.source, (ref) => identifierOf(ref) ?? `${PLANNED}${ref}`)
          : node.source;
      return { ...source, name: source?.name ?? node.name };
    }
    const record: any = await TaskService.getByIdentifier(identifier);
    const source = parse(record?.source);
    return source ? { ...source, name: source.name ?? record.name } : null;
  };

  const apply = async () => {
    for (const node of order) {
      if (node.kind === 'install') {
        node.identifier = (
          await ctx.install(node.item!, withHubIdentifiers(node.source, identifierOf))
        ).identifier;
      } else if (node.kind === 'link') {
        await TaskService.linkToHub(node.identifier!, {
          hub_id: hub.id,
          hub_task_identifier: node.ref,
          hub_version: node.item!.version,
        });
      } else if (node.kind === 'update') {
        await ctx.update(node.identifier!);
      }
    }
    return withHubIdentifiers(root.task, identifierOf);
  };

  return { nodes: order, preview, loadWorkflow, apply };
}
