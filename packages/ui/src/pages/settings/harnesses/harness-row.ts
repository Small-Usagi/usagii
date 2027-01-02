import { type AcpAuthMethod, type HarnessRosterEntry, runsOnKeysOnly } from '@usagii/shared';

export interface HarnessRow {
  readonly id: string;
  readonly name: string;
  readonly installed: boolean;
  readonly command: string;
  readonly args: string;
  readonly version: string;
  readonly custom: boolean;
  readonly usesKeys: boolean;
  readonly wslOnly: boolean;
  readonly website?: string;
  readonly authMethods?: readonly AcpAuthMethod[];
  readonly loginCommand?: string;
  readonly statusKind: 'ready' | 'sign_in' | 'blocked' | 'not_installed';
}

export function entryInstalled(entry: HarnessRosterEntry): boolean {
  const { blocker } = entry.manifest.certification;
  if (blocker === 'binary_not_found') return false;
  const replaceable = blocker === 'uncertified_build' || blocker === 'version_unsupported';
  if (replaceable && !entry.manifest.harnessId.startsWith('custom:')) return false;
  return (
    entry.manifest.certification.state === 'available' ||
    Boolean(entry.binaryPath) ||
    Boolean(entry.manifest.certification.verifiedVersion)
  );
}

function statusKindFor(entry: HarnessRosterEntry, installed: boolean): HarnessRow['statusKind'] {
  if (entry.manifest.certification.state === 'available') return 'ready';
  if (entry.manifest.certification.blocker === 'auth_required') return 'sign_in';
  return installed ? 'blocked' : 'not_installed';
}

export function toRow(
  entry: HarnessRosterEntry,
  own: boolean,
  wslVersion: string | undefined,
): HarnessRow {
  const manifest = entry.manifest;
  const { win32, wsl } = manifest.executableCandidates;
  const wslOnly = win32.length === 0;
  const inWsl = wslOnly && wslVersion !== undefined;
  const installed = own || inWsl || entryInstalled(entry);
  return {
    id: manifest.harnessId,
    name: manifest.displayName,
    installed,
    command: entry.binaryPath ?? win32[0] ?? wsl[0] ?? '',
    args: manifest.acpArgs.join(' '),
    version: (inWsl ? wslVersion : manifest.certification.verifiedVersion) ?? '',
    custom: manifest.harnessId.startsWith('custom:'),
    usesKeys: runsOnKeysOnly(manifest),
    wslOnly,
    ...(manifest.vendorDocsUrl ? { website: manifest.vendorDocsUrl } : {}),
    ...(entry.authMethods?.length ? { authMethods: entry.authMethods } : {}),
    ...(entry.loginCommand ? { loginCommand: entry.loginCommand } : {}),
    statusKind: inWsl ? 'ready' : statusKindFor(entry, installed),
  };
}
