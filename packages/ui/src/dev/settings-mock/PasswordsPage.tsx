/**
 * Passwords mock (today's "vault"): website logins Usagii can fill in for an agent, which never gets to see them.
 * Starts empty; `&passwords=sample` fills it.
 */
import { createMemo, createSignal, createStore, Match, Show, Switch as Switcher } from 'solid-js';
import { Button, SegmentedControl } from '../../components/primitives';
import { DashedAddButton } from '../../primitives/controls/DashedAddButton';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import { Globe, Lock, Pencil, ShieldCheck } from '../../primitives/icon';
import { ItemList, ListHead, useSubpage } from './ItemList';
import { MOCK_PARAMS } from './mock-state';
import { FieldRow } from './ProviderForms';
import { ResetSection } from './ResetSection';
import { rowIcon } from './row-icon';

interface Login {
  readonly id: string;
  site: string;
  username: string;
  password: string;
  ask: boolean;
}

const hostOf = (site: string): string => {
  try {
    return new URL(site).host;
  } catch {
    return site;
  }
};
const siteError = (value: string): string | undefined => {
  try {
    const { protocol, hostname } = new URL(value);
    if (protocol === 'https:' || hostname === 'localhost') return undefined;
  } catch {
    // Falls through to the message.
  }
  return 'Use a full address, like https://example.com.';
};
const required = (what: string) => (value: string) => (value === '' ? `Enter ${what}.` : undefined);

/** Lives in the mock root, so values survive switching sections. */
export function createPasswordMock() {
  const [logins, setLogins] = createStore<Login[]>(
    MOCK_PARAMS.get('passwords') === 'sample'
      ? [
          {
            id: 'staging',
            site: 'https://staging.shop-web.dev',
            username: 'test@shop-web.dev',
            password: 'sample',
            ask: false,
          },
          {
            id: 'admin',
            site: 'https://admin.shop-web.dev',
            username: 'usagi@shop-web.dev',
            password: 'sample',
            ask: true,
          },
        ]
      : [],
  );
  return {
    logins,
    add: (login: Omit<Login, 'id' | 'ask'>) =>
      setLogins((draft) => {
        draft.push({ ...login, id: crypto.randomUUID(), ask: true });
      }),
    edit: (id: string, change: (login: Login) => void) =>
      setLogins((draft) => {
        const login = draft.find((entry) => entry.id === id);
        if (login) change(login);
      }),
    remove: (id: string) =>
      setLogins((draft) => {
        const index = draft.findIndex((entry) => entry.id === id);
        if (index >= 0) draft.splice(index, 1);
      }),
  };
}
export type PasswordMockApi = ReturnType<typeof createPasswordMock>;

type View = 'list' | 'add' | { readonly login: string };

export function PasswordsPage(props: { readonly api: PasswordMockApi }) {
  const [view, setView] = createSignal<View>('list');
  const back = () => setView('list');
  const open = createMemo(() => {
    const current = view();
    return typeof current === 'object'
      ? props.api.logins.find((login) => login.id === current.login)
      : undefined;
  });
  useSubpage(() => {
    if (view() === 'add')
      return { title: 'Add a password', description: 'Kept encrypted on this computer.' };
    const login = open();
    return login ? { title: hostOf(login.site), description: login.username } : null;
  }, back);
  return (
    <Switcher
      fallback={
        <div class="ura-set-sections ura-set-sections-single">
          <section class="ura-set-section" aria-labelledby="ura-set-h-passwords">
            <ListHead
              id="ura-set-h-passwords"
              title="Saved passwords"
              note="Filled in for agents that need to sign in. They never see the password itself."
            />
            <Show when={props.api.logins.length > 0}>
              <ItemList
                label="Saved passwords"
                items={props.api.logins.map((login) => ({
                  id: login.id,
                  name: hostOf(login.site),
                  note: `${login.username}, ${login.ask ? 'asks first' : 'filled in without asking'}`,
                  glyph: Lock,
                }))}
                onOpen={(login) => setView({ login })}
              />
            </Show>
            <DashedAddButton
              bare
              label="Add password"
              empty={props.api.logins.length === 0}
              emptyTitle="No passwords yet."
              emptyDescription="Without one, an agent asks and you type it yourself each time."
              onClick={() => setView('add')}
            />
          </section>
        </div>
      }
    >
      <Match when={open()}>
        {(login) => (
          <LoginPage
            api={props.api}
            login={login()}
            onRemove={() => {
              const { id } = login();
              back();
              props.api.remove(id);
            }}
          />
        )}
      </Match>
      <Match when={view() === 'add'}>
        <AddPage api={props.api} onDone={back} />
      </Match>
    </Switcher>
  );
}

function LoginPage(props: {
  readonly api: PasswordMockApi;
  readonly login: Login;
  readonly onRemove: () => void;
}) {
  const save = (key: 'site' | 'username' | 'password') => (value: string) =>
    props.api.edit(props.login.id, (draft) => {
      draft[key] = value;
    });
  return (
    <div class="ura-set-sections ura-set-sections-single ura-set-page-in">
      <section class="ura-set-section" aria-labelledby="ura-set-h-login">
        <h3 id="ura-set-h-login" class="ura-set-section-title">
          Password
        </h3>
        <PropertyGroup label="Password">
          <PropertyRow
            label="When an agent needs it"
            description={
              props.login.ask
                ? 'It has to ask you each time.'
                : 'Filled in without asking, but only on this website.'
            }
            settingId="passwords.ask"
            leading={rowIcon(ShieldCheck)}
          >
            <SegmentedControl
              ariaLabel="When an agent needs it"
              value={props.login.ask ? 'ask' : 'fill'}
              options={[
                { value: 'ask', label: 'Ask first' },
                { value: 'fill', label: 'Fill in' },
              ]}
              onChange={(next) =>
                props.api.edit(props.login.id, (draft) => {
                  draft.ask = next === 'ask';
                })
              }
            />
          </PropertyRow>
          <FieldRow
            label="Website"
            description="It's never filled in anywhere else."
            settingId="passwords.site"
            glyph={Globe}
            value={props.login.site}
            validate={siteError}
            onSave={save('site')}
          />
          <FieldRow
            label="Username"
            description="Agents can see this one."
            settingId="passwords.username"
            glyph={Pencil}
            value={props.login.username}
            validate={required('a username')}
            onSave={save('username')}
          />
          <FieldRow
            label="New password"
            description="Replaces the saved one, which can't be shown again."
            settingId="passwords.password"
            glyph={Lock}
            type="password"
            value=""
            onSave={save('password')}
          />
        </PropertyGroup>
      </section>
      <ResetSection
        id="password"
        action="delete"
        label="Delete this password"
        description="Agents will ask you for it again. Your account on the website stays."
        ariaLabel={`Hold to delete the password for ${hostOf(props.login.site)}`}
        onConfirm={props.onRemove}
      />
    </div>
  );
}

function AddPage(props: { readonly api: PasswordMockApi; readonly onDone: () => void }) {
  const [draft, setDraft] = createStore({ site: '', username: '', password: '' });
  const [tried, setTried] = createSignal(false);
  const put = (key: keyof typeof draft) => (value: string) =>
    setDraft((next) => {
      next[key] = value;
    });
  const problems = () => ({
    site: siteError(draft.site),
    username:
      required('a username')(draft.username) ??
      (props.api.logins.some(
        (login) =>
          hostOf(login.site) === hostOf(draft.site) && login.username === draft.username.trim(),
      )
        ? 'You already saved this one.'
        : undefined),
    password: required('the password')(draft.password),
  });
  const shown = (error: string | undefined) => (tried() ? error : undefined);
  return (
    <div class="ura-set-gallery ura-set-sections-single ura-set-form">
      <PropertyGroup label="Add a password">
        <FieldRow
          label="Website"
          description="The page you sign in on."
          settingId="passwords.new.site"
          glyph={Globe}
          value=""
          placeholder="https://staging.example.com"
          error={shown(problems().site)}
          onSave={() => {}}
          onDraft={put('site')}
        />
        <FieldRow
          label="Username"
          description="Or the email address you sign in with."
          settingId="passwords.new.username"
          glyph={Pencil}
          value=""
          error={shown(problems().username)}
          onSave={() => {}}
          onDraft={put('username')}
        />
        <FieldRow
          label="Password"
          description="Agents never see it."
          settingId="passwords.new.password"
          glyph={Lock}
          type="password"
          value=""
          error={shown(problems().password)}
          onSave={() => {}}
          onDraft={put('password')}
        />
      </PropertyGroup>
      <footer class="ura-set-kb-footer">
        <p class="ura-set-kb-footer-status">A test account is safer than your own.</p>
        <Button
          variant="primary"
          onClick={() => {
            setTried(true);
            if (Object.values(problems()).some(Boolean)) return;
            props.api.add({ ...draft, username: draft.username.trim() });
            props.onDone();
          }}
        >
          Save password
        </Button>
      </footer>
    </div>
  );
}
