/**
 * Settings → Context & Cache: long-chat compacting (threshold as a share of the model window or a token count,
 * summary model from any harness or a direct provider, off/auto), provider-switch handoff, tool-output filters, and
 * the local cache with real savings and a hold-to-clear action. Uses the existing ContextSession.
 */
import type { JSX } from '@solidjs/web';
import type { ProviderRecord } from '@usagii/shared';
import { createEffect, createMemo, For, Show } from 'solid-js';
import type { CatalogKey, SupportedLocale } from '../../i18n/types';
import type { ContextSession } from '../../lib/context-session';
import { usePrimitiveTranslate } from '../../primitives';
import { HoldToConfirmButton } from '../../primitives/controls';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import { Trash2, Zap } from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { SectionTabs } from '../../primitives/tabs';
import { ContextRows } from './shared/ContextRows';
import { SettingsError } from './shared/SettingsError';
import { rowIcon } from './shared/SettingsRows';

const TABS = [
  { id: 'chats', label: 'contextPage.tabs.chats' },
  { id: 'switching', label: 'contextPage.tabs.switching' },
  { id: 'output', label: 'contextPage.tabs.output' },
  { id: 'cache', label: 'contextPage.tabs.cache' },
] as const;

const sectionId = (id: string): string => `ura-set-context-${id}`;

const KNOWN_NAMESPACES: Readonly<Record<string, CatalogKey>> = {
  compaction: 'contextPage.namespace.compaction',
  handoff_pruning: 'contextPage.namespace.handoff_pruning',
  git_diff: 'contextPage.namespace.git_diff',
  models_catalog: 'contextPage.namespace.models_catalog',
};

function formatTokens(count: number, locale: SupportedLocale): string {
  try {
    return new Intl.NumberFormat(locale, {
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(Math.max(0, count));
  } catch {
    return String(Math.round(count));
  }
}

export interface ContextPageProps {
  readonly session: ContextSession;
  readonly locale: SupportedLocale;
  readonly providers?: () => readonly ProviderRecord[];
}

/** Settings → Context & Cache. */
export function ContextPage(props: ContextPageProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const session = props.session;
  const s = () => session.settings();
  const stats = () => session.stats();
  const busy = () => session.busy();

  createEffect(
    () => undefined,
    () => {
      void session.load();
    },
  );

  const save = (patch: Parameters<ContextSession['updateSettings']>[0]): void => {
    void session.updateSettings(patch);
  };

  const namespaces = createMemo(() => {
    const rows = stats().byNamespace;
    const max = Math.max(1, ...rows.map((row) => row.tokensSaved));
    return rows.map((row) => ({
      ...row,
      share: `${Math.round((row.tokensSaved / max) * 100)}%`,
    }));
  });

  const savingDescription = (): string =>
    stats().totalTokensSaved > 0
      ? t('contextPage.savings.info.entries', {
          entries: stats().totalEntries,
          checkpoints: stats().compactionCheckpoints,
        })
      : t('contextPage.savings.info.empty', { checkpoints: stats().compactionCheckpoints });

  return (
    <div class="ura-set-appearance">
      <SectionTabs
        ariaLabel={t('contextPage.tabs.label')}
        tabs={TABS.map((tab) => ({ id: tab.id, label: t(tab.label) }))}
        sectionId={sectionId}
      />
      <div class="ura-set-sections ura-set-sections-single">
        <Show when={session.errorCode()}>
          <SettingsError
            message={t('contextPage.error.load')}
            onRetry={() => void session.load()}
          />
        </Show>

        <section
          id={sectionId('chats')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-context-chats"
        >
          <h3 id="ura-set-h-context-chats" class="ura-set-section-title">
            {t('contextPage.chats.title')}
          </h3>
          <PropertyGroup label={t('contextPage.chats.title')}>
            <ContextRows
              part="chats"
              settings={s()}
              busy={busy()}
              providers={props.providers}
              save={save}
            />
          </PropertyGroup>
        </section>

        <section
          id={sectionId('switching')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-context-switching"
        >
          <h3 id="ura-set-h-context-switching" class="ura-set-section-title">
            {t('contextPage.switching.title')}
          </h3>
          <PropertyGroup label={t('contextPage.switching.title')}>
            <ContextRows
              part="switching"
              settings={s()}
              busy={busy()}
              providers={props.providers}
              save={save}
            />
          </PropertyGroup>
        </section>

        <section
          id={sectionId('output')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-context-output"
        >
          <h3 id="ura-set-h-context-output" class="ura-set-section-title">
            {t('contextPage.output.title')}
          </h3>
          <PropertyGroup label={t('contextPage.output.title')}>
            <ContextRows
              part="output"
              settings={s()}
              busy={busy()}
              providers={props.providers}
              save={save}
            />
          </PropertyGroup>
        </section>

        <section
          id={sectionId('cache')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-context-cache"
        >
          <h3 id="ura-set-h-context-cache" class="ura-set-section-title">
            {t('contextPage.cache.title')}
          </h3>
          <PropertyGroup label={t('contextPage.cache.title')}>
            <PropertyRow
              label={t('contextPage.savings.label')}
              description={savingDescription()}
              settingId="context.savings"
              leading={rowIcon(Zap)}
            >
              <span class="ura-set-saved-total">
                {formatTokens(stats().totalTokensSaved, props.locale)}
              </span>
            </PropertyRow>
            <Collapse open={stats().totalTokensSaved > 0} fade class="ura-set-saved-block">
              <dl class="ura-set-saved">
                <For each={namespaces()}>
                  {(entry) => (
                    <>
                      <dt>
                        {KNOWN_NAMESPACES[entry.namespace]
                          ? t(KNOWN_NAMESPACES[entry.namespace] as CatalogKey)
                          : entry.namespace}
                      </dt>
                      <dd aria-hidden="true">
                        <span style={{ '--sm-share': entry.share }} />
                      </dd>
                      <dd class="ura-set-saved-entries">
                        {t('contextPage.savings.entries', { entries: entry.entries })}
                      </dd>
                      <dd>{formatTokens(entry.tokensSaved, props.locale)}</dd>
                    </>
                  )}
                </For>
              </dl>
            </Collapse>
            <PropertyRow
              label={t('contextPage.clear.label')}
              description={t('contextPage.clear.info')}
              settingId="context.clear"
              leading={rowIcon(Trash2)}
              disabled={stats().totalTokensSaved === 0 && stats().totalEntries === 0}
            >
              <HoldToConfirmButton
                variant="secondary"
                label={t('contextPage.clear.hold')}
                holdingLabel={t('contextPage.holding')}
                confirmedLabel={t('contextPage.clear.done')}
                resetAfterMs={1200}
                disabled={busy() || (stats().totalTokensSaved === 0 && stats().totalEntries === 0)}
                onConfirm={() => void session.clearCache()}
              />
            </PropertyRow>
          </PropertyGroup>
        </section>
      </div>
    </div>
  );
}
