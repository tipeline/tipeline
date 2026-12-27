// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from 'vue-i18n';
import en from '../../../packages/i18n/locales/en/ui.json';

vi.mock('animejs', () => ({ animate: vi.fn(() => Promise.resolve()) }));
vi.mock('@/store/settingsStore', () => ({ useSettingsStore: vi.fn() }));

const { default: Loader } = await import('@/components/Loader.vue');
const { DATABASE_NEWER } = await import('@/composables/useAppInit');

const invoke = vi.fn();

function show(props: Record<string, unknown>) {
  return mount(Loader, {
    props: { statusKey: '', errorText: DATABASE_NEWER, ready: false, ...props },
    global: { plugins: [createI18n({ legacy: false, locale: 'en', messages: { en } as any })] },
  });
}
const button = (wrapper: ReturnType<typeof show>, text: string) =>
  wrapper.findAll('button').find((b) => b.text() === text);

describe('Loader when a newer Tipeline used the data', () => {
  beforeEach(() => {
    invoke.mockReset();
    window.ipcRenderer = { invoke } as any;
  });

  it('says the data is safe and how far the download is', async () => {
    const wrapper = show({ updateStatus: { state: 'checking' } });
    expect(wrapper.text()).toContain('Update Tipeline to continue');
    expect(wrapper.text()).toContain('Your workflows and settings are safe.');
    expect(wrapper.text()).toContain('Looking for the update…');
    await wrapper.setProps({ updateStatus: { state: 'downloading', percent: 42 } });
    expect(wrapper.text()).toContain('Downloading the update: 42%');
    expect(button(wrapper, 'Try again')).toBeUndefined();
  });

  it('installs the update once it is downloaded', async () => {
    const wrapper = show({ updateStatus: { state: 'ready' }, updateVersion: '0.12.0' });
    expect(wrapper.text()).toContain('Tipeline 0.12.0 is ready to install.');
    await button(wrapper, 'Restart to update')!.trigger('click');
    expect(wrapper.emitted('installUpdate')).toHaveLength(1);
  });

  it.each(['off', 'none', 'failed'])('offers the download page and a retry when the update is %s', async (state) => {
    const wrapper = show({ updateStatus: { state } });
    await button(wrapper, 'Download Tipeline')!.trigger('click');
    expect(invoke).toHaveBeenCalledWith('app:open-url', {
      url: 'https://github.com/tipeline/tipeline/releases/latest',
    });
    await button(wrapper, en.loader.retry)!.trigger('click');
    expect(wrapper.emitted('retry')).toHaveLength(1);
  });

  it('keeps the plain message for other problems', () => {
    const wrapper = show({ errorText: 'loader.coreDown' });
    expect(wrapper.text()).toContain('Core engine failed to start');
    expect(wrapper.text()).not.toContain('Update Tipeline');
  });
});
