import type { JSX } from '@solidjs/web';
import { type CustomAcpHarness, customAcpHarnessSchema } from '@usagii/shared';
import { createSignal, Show } from 'solid-js';
import type { CatalogKey } from '../../../i18n/types';
import { Button, usePrimitiveTranslate } from '../../../primitives';
import { InlineAlert } from '../../../primitives/controls/InlineAlert';
import { PropertyGroup } from '../../../primitives/form';
import { Pencil, SlidersHorizontal, Terminal } from '../../../primitives/icon';
import type { HarnessRow } from '../HarnessesPage';
import { FieldRow } from '../shared/SettingsRows';

export function CustomForm(props: {
  readonly rows: readonly HarnessRow[];
  readonly onAdd?: (harness: CustomAcpHarness) => Promise<void>;
  readonly onDone: () => void;
  readonly onCancel: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [name, setName] = createSignal('');
  const [command, setCommand] = createSignal('');
  const [args, setArgs] = createSignal('');
  const [tried, setTried] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<CatalogKey | null>(null);
  const submit = async (): Promise<void> => {
    setTried(true);
    if (name().trim() === '' || command().trim() === '' || busy()) return;
    const slug =
      name()
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'agent';
    let id = `custom:${slug}`;
    let seq = 2;
    while (props.rows.some((row) => row.id === id)) {
      id = `custom:${slug}-${seq}`;
      seq += 1;
    }
    const parsed = customAcpHarnessSchema.safeParse({
      harnessId: id,
      displayName: name().trim(),
      command: command().trim(),
      args: args().trim().split(/\s+/).filter(Boolean),
      envAllowlist: [],
    });
    if (!parsed.success) {
      setError('harnessesPage.custom.invalid');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await props.onAdd?.(parsed.data);
      props.onDone();
    } catch {
      setError('harnessesPage.custom.failed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="ura-set-gallery ura-set-sections-single ura-set-form">
      <PropertyGroup label={t('harnessesPage.custom.title')}>
        <FieldRow
          label={t('harnessesPage.custom.name.label')}
          description={t('harnessesPage.custom.name.info')}
          settingId="harnesses.custom.name"
          glyph={Pencil}
          value=""
          placeholder={t('harnessesPage.custom.name.placeholder')}
          error={
            tried() && name().trim() === '' ? t('harnessesPage.custom.name.missing') : undefined
          }
          onSave={() => undefined}
          onDraft={setName}
        />
        <FieldRow
          label={t('harnessesPage.custom.command.label')}
          description={t('harnessesPage.custom.command.info')}
          settingId="harnesses.custom.command"
          glyph={Terminal}
          monospace
          value=""
          placeholder={t('harnessesPage.custom.command.placeholder')}
          error={
            tried() && command().trim() === ''
              ? t('harnessesPage.custom.command.missing')
              : undefined
          }
          onSave={() => undefined}
          onDraft={setCommand}
        />
        <FieldRow
          label={t('harnessesPage.custom.args.label')}
          description={t('harnessesPage.custom.args.info')}
          settingId="harnesses.custom.args"
          glyph={SlidersHorizontal}
          monospace
          value=""
          placeholder={t('harnessesPage.custom.args.placeholder')}
          onSave={() => undefined}
          onDraft={setArgs}
        />
      </PropertyGroup>
      <Show when={error()}>{(key) => <InlineAlert message={t(key())} />}</Show>
      <footer class="ura-set-kb-footer">
        <p class="ura-set-kb-footer-status" role="status" />
        <Button variant="primary" loading={busy()} onClick={() => void submit()}>
          {t('harnessesPage.custom.add')}
        </Button>
      </footer>
    </div>
  );
}
