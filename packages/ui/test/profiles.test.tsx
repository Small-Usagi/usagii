import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import type { Profile, ProfileList, ProfileSwitchResult } from '@usagii/shared';
import { Show } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives/shared';
import {
  BusySwitchActions,
  busySwitchText,
  ProfileNotes,
  ProfileSwitcher,
} from '../src/features/profiles/ProfileSwitcher';
import { SettingsScope } from '../src/features/profiles/SettingsScope';
import { SignInNote } from '../src/features/profiles/SignInNote';
import { createI18n } from '../src/i18n/catalog';
import { AppCallError, type AppRpc } from '../src/lib/app-rpc';
import { createProfileSession, ProfileSessionContext } from '../src/lib/profile-session';
import { ProfilesPage } from '../src/pages/settings/ProfilesPage';
import { flushMacrotasks } from './helpers/timing';

const settle = (): Promise<void> => flushMacrotasks(3);

const DEFAULT = {
  id: 'default',
  name: 'Default',
  icon: 'home',
  color: 'honey',
  isDefault: true,
  createdAt: '2026-01-01T00:00:00.000Z',
} as unknown as Profile;
const WORK = {
  ...DEFAULT,
  id: 'p-work',
  name: 'Work',
  icon: 'briefcase',
  color: 'sky',
  isDefault: false,
} as Profile;

function memoryStorage(entries: Record<string, string> = {}) {
  const map = new Map(Object.entries(entries));
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    key: (index: number) => [...map.keys()][index] ?? null,
    get length() {
      return map.size;
    },
  };
}

/** The real session over a pretend engine that pushes its list after every change. */
function setup(
  list: ProfileList = { profiles: [DEFAULT, WORK], openId: DEFAULT.id },
  answer: ProfileSwitchResult = { status: 'switching' },
  storage = memoryStorage(),
) {
  let state = list;
  let refuse: string | undefined;
  const calls: [string, Record<string, unknown>][] = [];
  let listener: (next: ProfileList) => void = () => undefined;
  const push = (next: Partial<ProfileList>): void => {
    state = { ...state, ...next };
    listener(state);
  };
  const rpc = {
    call: async (method: string, params: Record<string, unknown> = {}) => {
      if (method === 'profiles.list') return state;
      calls.push([method.replace('profiles.', ''), params]);
      if (refuse) throw new AppCallError(refuse);
      if (method === 'profiles.switch')
        return params.when === 'ask' ? answer : { status: 'switching' };
      if (method === 'profiles.create') {
        const profile = { ...WORK, ...params, id: 'p-new' } as Profile;
        push({ profiles: [...state.profiles, profile] });
        return { profile };
      }
      if (method === 'profiles.setOwnSettings') {
        const others = (state.ownSettings ?? []).filter((group) => group !== params.group);
        push({ ownSettings: params.own ? [...others, params.group as never] : others });
      }
      if (method === 'profiles.delete') {
        push({ profiles: state.profiles.filter((profile) => profile.id !== params.id) });
      }
      return {};
    },
    on: (_topic: string, next: typeof listener) => {
      listener = next;
      return () => undefined;
    },
    onReconnect: () => () => undefined,
  } as unknown as AppRpc;
  const session = createProfileSession(rpc, { local: memoryStorage(), session: storage });
  return { session, calls, push, storage, refuseWith: (code: string) => (refuse = code) };
}

type Fake = ReturnType<typeof setup>;
const i18n = createI18n('en');
async function show(fake: Fake, view: () => ReturnType<typeof ProfilesPage>) {
  const drawn = render(() => (
    <PrimitiveI18nProvider i18n={i18n}>
      <ProfileSessionContext value={fake.session}>{view()}</ProfileSessionContext>
    </PrimitiveI18nProvider>
  ));
  await settle();
  return drawn;
}

describe('the switcher in the rail', () => {
  const draw = async (fake: Fake) => {
    const opened: string[] = [];
    const view = await show(fake, () => (
      <ProfileSwitcher
        session={fake.session}
        onNew={() => opened.push('new')}
        onManage={() => opened.push('manage')}
      />
    ));
    return { view, opened };
  };

  test('names the open profile and switches to another one', async () => {
    const fake = setup();
    const { view } = await draw(fake);
    fireEvent.click(view.getByRole('button', { name: 'Profile: Default' }));
    await settle();
    const rows = view.getAllByRole('menuitemradio');
    expect(rows.map((row) => row.getAttribute('aria-checked'))).toEqual(['true', 'false']);
    fireEvent.click(rows[0] as HTMLElement);
    expect(fake.calls).toEqual([]);
    fireEvent.click(view.getByRole('button', { name: 'Profile: Default' }));
    await settle();
    fireEvent.click(view.getByRole('menuitemradio', { name: /Work/ }));
    await settle();
    expect(fake.calls).toEqual([['switch', { id: WORK.id, when: 'ask' }]]);
  });

  test('opens the page for a new profile and the list', async () => {
    const fake = setup();
    const { view, opened } = await draw(fake);
    for (const name of ['New profile', 'Manage profiles']) {
      fireEvent.click(view.getByRole('button', { name: 'Profile: Default' }));
      await settle();
      fireEvent.click(view.getByRole('menuitem', { name }));
      await settle();
    }
    expect(opened).toEqual(['new', 'manage']);
  });

  test('is absent until the engine answered', async () => {
    const fake = setup();
    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <ProfileSwitcher session={fake.session} onNew={() => {}} onManage={() => {}} />
      </PrimitiveI18nProvider>
    ));
    expect(view.queryByRole('button')).toBeNull();
  });
});

describe('switching while something runs', () => {
  const busyWith = async (chats: string[], terminals: number) => {
    const fake = setup(undefined, { status: 'busy', work: { chats, terminals } });
    const view = await show(fake, () => <BusySwitchActions session={fake.session} />);
    await fake.session.switchTo(WORK.id);
    await settle();
    return { fake, view };
  };

  test('offers to wait for a chat, to stop it, or to stay', async () => {
    const { fake, view } = await busyWith(['t1'], 0);
    expect(view.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Cancel',
      'Stop and switch',
      'Switch when finished',
    ]);
    fireEvent.click(view.getByText('Switch when finished'));
    await settle();
    expect(fake.calls.at(-1)).toEqual(['switch', { id: WORK.id, when: 'finished' }]);
    expect(fake.session.busy()).toBeUndefined();
  });

  test('does not offer to wait for a terminal, which never finishes', async () => {
    const { fake, view } = await busyWith([], 1);
    expect(view.queryByText('Switch when finished')).toBeNull();
    fireEvent.click(view.getByText('Close and switch'));
    await settle();
    expect(fake.calls.at(-1)).toEqual(['switch', { id: WORK.id, when: 'now' }]);
  });

  test('names the chat and says what else closes', () => {
    const text = busySwitchText(
      i18n.t,
      { target: WORK, work: { chats: ['t1'], terminals: 2 } },
      'Default',
      () => 'Fix login',
    );
    expect(text.title).toBe('A chat is still running');
    expect(text.body).toStartWith('"Fix login" is running in Default. Your open terminals close');
  });

  test('a waiting switch and a profile that did not open each say so until answered', async () => {
    const fake = setup();
    const view = await show(fake, () => <ProfileNotes session={fake.session} />);
    expect(view.container.textContent).toBe('');
    fake.push({ waitingFor: WORK.id });
    await settle();
    expect(view.getByRole('status').textContent).toContain('Switching to Work');
    fireEvent.click(view.getByText('Cancel'));
    fake.push({ waitingFor: undefined, failedId: WORK.id });
    await settle();
    expect(view.getByRole('alert').textContent).toContain("Work couldn't be opened");
    fireEvent.click(view.getByText('Got it'));
    expect(fake.calls.map(([method]) => method)).toEqual(['cancelSwitch', 'dismissFailed']);
  });
});

describe('Settings > Profiles', () => {
  test('creates a profile with the name still in the field, and remembers to open Providers there', async () => {
    const fake = setup({ profiles: [DEFAULT], openId: DEFAULT.id });
    await settle();
    const view = await show(fake, () => <ProfilesPage session={fake.session} startNew />);
    const name = view.getByRole('textbox') as HTMLInputElement;
    expect(name.value).toBe('Work');
    fireEvent.input(name, { target: { value: 'Client' } });
    fireEvent.click(view.getByRole('button', { name: 'Icon and color' }));
    await settle();
    fireEvent.click(document.querySelector('[aria-label="Code"]') as HTMLElement);
    fireEvent.click(view.getByText('Create and switch'));
    await settle();
    expect(fake.calls).toEqual([
      ['create', { name: 'Client', icon: 'code', color: 'sky' }],
      ['switch', { id: 'p-new', when: 'ask' }],
    ]);
    // The engine is back before the old window reloads: that one must leave the reminder alone.
    fake.push({ openId: 'p-new' as Profile['id'] });
    expect(fake.session.takeOpenProviders()).toBe(false);
    // The window reloads into the new profile.
    const there = setup({ profiles: [DEFAULT, WORK], openId: 'p-new' }, undefined, fake.storage);
    there.push({ profiles: [DEFAULT, { ...WORK, id: 'p-new' } as Profile] });
    expect(there.session.takeOpenProviders()).toBe(true);
    expect(there.session.takeOpenProviders()).toBe(false);
  });

  test('does not create a profile without a name', async () => {
    const fake = setup();
    const view = await show(fake, () => <ProfilesPage session={fake.session} startNew />);
    fireEvent.input(view.getByRole('textbox'), { target: { value: '' } });
    fireEvent.click(view.getByText('Create only'));
    await settle();
    expect(fake.calls).toEqual([]);
  });

  test('marks only the open profile as active, where the others can be switched to', async () => {
    const fake = setup({ profiles: [DEFAULT, WORK], openId: WORK.id });
    const view = await show(fake, () => <ProfilesPage session={fake.session} />);
    expect(view.getAllByText('Active')).toHaveLength(1);
    expect(view.queryByRole('button', { name: 'Switch to Work' })).toBeNull();
    expect(view.getByRole('button', { name: 'Switch to Default' })).toBeTruthy();
  });

  test('an own image replaces the icon and color until it is removed', async () => {
    const image = 'data:image/webp;base64,AAAA';
    const fake = setup({ profiles: [DEFAULT, { ...WORK, image }], openId: DEFAULT.id });
    const view = await show(fake, () => <ProfilesPage session={fake.session} />);
    expect(view.container.querySelectorAll('img')).toHaveLength(1);
    fireEvent.click(view.getByRole('button', { name: 'Edit Work' }));
    await settle();
    const picker = () => view.getByRole('button', { name: 'Icon and color' }) as HTMLButtonElement;
    expect(picker().disabled).toBe(true);
    fireEvent.click(view.getByRole('button', { name: 'Remove' }));
    await settle();
    expect(fake.calls).toEqual([['update', { id: WORK.id, image: null }]]);
    fake.push({ profiles: [DEFAULT, WORK] });
    await settle();
    expect(picker().disabled).toBe(false);
    expect(view.queryByRole('button', { name: 'Remove' })).toBeNull();
  });

  test('says when a file is no usable image', async () => {
    const fake = setup();
    const view = await show(fake, () => <ProfilesPage session={fake.session} />);
    fireEvent.click(view.getByRole('button', { name: 'Edit Work' }));
    await settle();
    const input = view.container.querySelector('input[type=file]') as HTMLInputElement;
    const file = new File(['<svg/>'], 'a.svg', { type: 'image/svg+xml' });
    Object.defineProperty(input, 'files', { value: [file] });
    fireEvent.change(input);
    await settle();
    expect(view.getByRole('alert').textContent).toContain("Couldn't use this file");
    expect(fake.calls).toEqual([]);
  });

  test('Default and the open profile have no delete button', async () => {
    const fake = setup({ profiles: [DEFAULT, WORK], openId: WORK.id });
    const view = await show(fake, () => <ProfilesPage session={fake.session} />);
    fireEvent.click(view.getByRole('button', { name: 'Edit Default' }));
    await settle();
    expect(view.queryByRole('button', { name: /^Delete/ })).toBeNull();
    expect(view.container.textContent).not.toContain('switch to another one first');
  });

  test('says why a change was refused', async () => {
    const fake = setup();
    const view = await show(fake, () => <ProfilesPage session={fake.session} />);
    fireEvent.click(view.getByRole('button', { name: 'Edit Work' }));
    await settle();
    fake.refuseWith('name_taken');
    fireEvent.click(view.getByRole('button', { name: 'Icon and color' }));
    await settle();
    fireEvent.click(document.querySelector('[aria-label="Violet"]') as HTMLElement);
    await settle();
    expect(view.getByRole('alert').textContent).toBe('Another profile already has this name.');
  });
});

describe('where harnesses sign in', () => {
  const Notes = () => (
    <>
      <Show when>
        <SignInNote harnessId="kiro-cli" />
      </Show>
      <SignInNote harnessId="claude-code" />
    </>
  );

  test('one profile: nothing to say', async () => {
    const view = await show(setup({ profiles: [DEFAULT], openId: DEFAULT.id }), Notes);
    expect(view.container.textContent).toBe('');
  });

  test('several: warns only for harnesses that may share a sign-in', async () => {
    const view = await show(setup(), Notes);
    expect(view.container.textContent?.match(/may sign you out/g)).toHaveLength(1);
  });
});

describe('what a settings page applies to', () => {
  const shared: ProfileList = { profiles: [DEFAULT, WORK], openId: WORK.id, ownSettings: [] };
  const draw = async (fake: Fake, page: string) => {
    let reloads = 0;
    const view = await show(fake, () => (
      <SettingsScope page={page} onSharedAgain={() => (reloads += 1)} />
    ));
    return { view, reloads: () => reloads };
  };

  type View = Awaited<ReturnType<typeof draw>>['view'];
  const pick = (view: View, name: string) => {
    fireEvent.click(view.getByRole('combobox'));
    const option = [...document.querySelectorAll('[role=option]')].find((row) =>
      row.textContent?.includes(name),
    );
    fireEvent.click(option as HTMLElement);
  };
  const shown = (view: View) => view.getByRole('combobox').textContent?.trim();

  test('keeps a page to the open profile, and loads the shared values when that is given up', async () => {
    const fake = setup(shared);
    const { view, reloads } = await draw(fake, 'notifications');
    expect(shown(view)).toBe('All profiles');
    pick(view, 'Work');
    await settle();
    expect(fake.calls.at(-1)).toEqual(['setOwnSettings', { group: 'notifications', own: true }]);
    expect(shown(view)).toBe('Work');
    expect(reloads()).toBe(0);
    pick(view, 'All profiles');
    await settle();
    expect(shown(view)).toBe('All profiles');
    expect(reloads()).toBe(1);
  });

  test('shows the choice at once, and the last of several quick choices wins', async () => {
    const fake = setup(shared);
    const { view, reloads } = await draw(fake, 'skills');
    pick(view, 'Work');
    expect(shown(view)).toBe('Work');
    pick(view, 'All profiles');
    expect(shown(view)).toBe('All profiles');
    await settle();
    expect(fake.calls.map(([, params]) => params.own)).toEqual([true, false]);
    expect(shown(view)).toBe('All profiles');
    expect(reloads()).toBe(1);
  });

  test('says so when it did not work and goes back to what counts', async () => {
    const fake = setup(shared);
    const { view } = await draw(fake, 'general');
    expect(view.getByRole('combobox', { name: 'General and Appearance apply to' })).toBeTruthy();
    fake.refuseWith('failed');
    pick(view, 'Work');
    await settle();
    expect(shown(view)).toBe('All profiles');
    expect(view.getByRole('alert').textContent).toContain("Couldn't change this");
  });

  test('settings about what agents may reach only name the profile', async () => {
    const { view } = await draw(setup(shared), 'mcp');
    expect(view.queryByRole('combobox')).toBeNull();
    expect(view.container.textContent).toBe('Only Work');
    view.unmount();
    const { view: providers } = await draw(setup(shared), 'providers');
    expect(providers.container.textContent).toBe('Only Work');
    expect(
      providers.container.querySelector('[data-tooltip]')?.getAttribute('data-tooltip'),
    ).toContain('What you connect here is only used in this profile.');
  });
  test('shows nothing with one profile, before sharing began, and on other pages', async () => {
    const lists: [ProfileList, string][] = [
      [{ profiles: [DEFAULT], openId: DEFAULT.id }, 'mcp'],
      [{ profiles: [DEFAULT, WORK], openId: WORK.id }, 'general'],
      [shared, 'usage'],
    ];
    for (const [list, page] of lists) {
      const { view } = await draw(setup(list), page);
      expect(view.container.textContent).toBe('');
      view.unmount();
    }
  });
});
