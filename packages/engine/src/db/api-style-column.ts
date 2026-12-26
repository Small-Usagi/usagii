import { API_FORMAT_RE, type ProviderRecord } from '@usagii/shared';

type ApiFormat = Pick<ProviderRecord, 'apiStyle' | 'apiFormat'>;

/** `provider_config.api_style` holds an API style, or `custom:<format name>`. */
export const writeApiStyle = (record: ApiFormat): string =>
  record.apiStyle === 'custom' ? `custom:${record.apiFormat}` : record.apiStyle;

export function readApiStyle(
  row: Readonly<{ api_style: string; compatibility: string; kind: string }>,
  bindings: readonly string[],
): ApiFormat {
  if (row.api_style === 'anthropic' || row.compatibility === 'anthropic') {
    return { apiStyle: 'anthropic' };
  }
  if (row.api_style === 'openai-responses') return { apiStyle: 'openai-responses' };
  const format = row.api_style.match(/^custom:(.+)$/)?.[1];
  if (format && API_FORMAT_RE.test(format)) return { apiStyle: 'custom', apiFormat: format };
  // Codex only speaks Responses, so an endpoint used in it alone does too. It was saved before there was a choice.
  return row.kind === 'custom' && bindings.length > 0 && bindings.every((id) => id === 'codex')
    ? { apiStyle: 'openai-responses' }
    : { apiStyle: 'openai' };
}
