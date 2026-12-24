// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import { nextTick } from 'vue';
import { i18n } from '@/i18n';
import TaskActionsLibrary from '@/components/task/TaskActionsLibrary.vue';
import { useRecentActions, RECENT_ACTIONS_LIMIT } from '@/composables/useRecentActions';

const action = (group: string, name: string, label = name) => ({
  type: 'action',
  params: {},
  group,
  name,
  label,
  justDropped: true,
});

const CORE = [
  { id: 'file', label: 'File', icon: 'FileText', children: [action('file', 'read', 'Read'), action('file', 'write', 'Write')] },
  { id: 'http', label: 'HTTP', icon: 'Globe', children: [action('http', 'request', 'HTTP Request')] },
];
const PLUGINS = [
  {
    id: 'drupal',
    label: 'Drupal · Local',
    icon: 'Boxes',
    isPlugin: true,
    children: [action('drupal', 'createNode', 'Create content')],
  },
];

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
  await nextTick();
};

let wrapper: VueWrapper;
const { recentActions, recordRecentAction } = useRecentActions();

function mountLibrary(menuItems = [...CORE, ...PLUGINS]) {
  wrapper = mount(TaskActionsLibrary, {
    props: { menuItems },
    global: { plugins: [i18n] },
    attachTo: document.body,
  });
}

const groupRows = () =>
  wrapper
    .findAll('[data-sidebar="menu-button"]')
    .map((n) => n.text().replace(/\s+/g, ' ').trim());
const scopeButton = (label: string) =>
  wrapper.findAll('[role="group"] button').find((b) => b.text().startsWith(label))!;

beforeEach(() => {
  localStorage.clear();
  recentActions.value = [];
});
afterEach(() => wrapper?.unmount());

describe('actions library: All / Core / Plugins', () => {
  it('lists everything on All, with Core and Plugins headings', async () => {
    mountLibrary();
    await flush();
    expect(groupRows()).toEqual(['File2', 'HTTP1', 'Drupal · Local1']);
    const text = wrapper.text();
    expect(text).toContain('Core');
    expect(text).toContain('Plugins');
  });

  it('shows only core groups on Core and only plugins on Plugins', async () => {
    mountLibrary();
    await flush();
    await scopeButton('Core').trigger('click');
    await flush();
    expect(groupRows()).toEqual(['File2', 'HTTP1']);
    await scopeButton('Plugins').trigger('click');
    await flush();
    expect(groupRows()).toEqual(['Drupal · Local1']);
  });

  it('remembers the choice for the next time', async () => {
    mountLibrary();
    await flush();
    await scopeButton('Plugins').trigger('click');
    wrapper.unmount();
    mountLibrary();
    await flush();
    expect(groupRows()).toEqual(['Drupal · Local1']);
  });

  it("searches only the picked side and offers the other side's matches", async () => {
    mountLibrary();
    await flush();
    await scopeButton('Plugins').trigger('click');
    await wrapper.find('input').setValue('read');
    await flush();
    expect(wrapper.text()).toContain('No actions match');
    const more = wrapper.find('[data-testid="search-more"]');
    expect(more.text()).toBe('1 more in Core: show all');
    await more.trigger('click');
    await flush();
    expect(scopeButton('All').attributes('aria-pressed')).toBe('true');
    expect(wrapper.text()).toContain('1 result');
    expect(wrapper.find('[data-testid="search-more"]').exists()).toBe(false);
  });

  it("shows the picked side's results with a count of the rest", async () => {
    mountLibrary();
    await flush();
    await scopeButton('Core').trigger('click');
    await wrapper.find('input').setValue('e');
    await flush();
    const text = wrapper.text();
    expect(text).toContain('Write');
    expect(text).not.toContain('Create content');
    expect(wrapper.find('[data-testid="search-more"]').text()).toBe('1 more in Plugins: show all');
  });

  it('has no switch when there are no plugins', async () => {
    localStorage.setItem('tipeline:builder:actionsScope', 'plugins');
    mountLibrary(CORE);
    await flush();
    expect(wrapper.find('[role="group"]').exists()).toBe(false);
    expect(groupRows()).toEqual(['File2', 'HTTP1']);
  });
});

describe('actions library: Recent', () => {
  it('records the newest first, without repeats, up to the limit', () => {
    for (let i = 0; i < RECENT_ACTIONS_LIMIT + 2; i++) recordRecentAction({ group: 'g', name: `a${i}` });
    recordRecentAction({ group: 'g', name: 'a5' });
    expect(recentActions.value).toHaveLength(RECENT_ACTIONS_LIMIT);
    expect(recentActions.value[0]).toEqual({ group: 'g', name: 'a5' });
    expect(recentActions.value.filter((r) => r.name === 'a5')).toHaveLength(1);
  });

  it('shows recent actions on top, open, and drops ones no longer in the library', async () => {
    recordRecentAction({ group: 'file', name: 'read' });
    recordRecentAction({ group: 'gone', name: 'missing' });
    recordRecentAction({ group: 'drupal', name: 'createNode' });
    mountLibrary();
    await flush();
    expect(groupRows()[0]).toBe('Recent2');
    const text = wrapper.text();
    expect(text).toContain('Create content');
    expect(text).toContain('Read');
  });

  it('adds an action to Recent when it is added with +', async () => {
    mountLibrary();
    await flush();
    await wrapper.find('input').setValue('http');
    await flush();
    await wrapper.find('input').trigger('keydown', { key: 'Enter' });
    // The builder records it (TaskEdit's onAddAction); here the library only emits.
    expect(wrapper.emitted('add')?.[0]?.[0]).toMatchObject({ group: 'http', name: 'request' });
  });
});

describe('actions library: open groups', () => {
  it('keeps opened groups open next time and Collapse all closes them', async () => {
    mountLibrary();
    await flush();
    const fileRow = wrapper.findAll('[data-sidebar="menu-button"]').find((b) => b.text().startsWith('File'))!;
    await fileRow.trigger('click');
    await flush();
    expect(wrapper.text()).toContain('1 group open');
    wrapper.unmount();

    mountLibrary();
    await flush();
    expect(wrapper.text()).toContain('Write');
    const collapse = wrapper.findAll('button').find((b) => b.text() === 'Collapse all')!;
    await collapse.trigger('click');
    await flush();
    expect(wrapper.text()).not.toContain('Write');
    expect(wrapper.text()).not.toContain('Collapse all');
  });
});
