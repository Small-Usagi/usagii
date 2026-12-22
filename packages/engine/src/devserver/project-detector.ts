import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, posix, resolve } from 'node:path';
import {
  type DevTarget,
  DevTargetSchema,
  LaunchConfigSchema,
  type PackageManager,
  type RuntimeTargetKind,
} from '@usagii/shared';
import { classifyPath, toWslUnc } from '../wsl/paths';

/**
 * @primitive ProjectDetector (`packages/engine/src/devserver/project-detector.ts`)
 * @invariants
 * - Deterministically classifies a workspace `worktreePath` into one or more `DevTarget` entries
 *   (`web`, `desktop-tauri`, `desktop-electron`, `desktop-native`, `api-backend`).
 * - Caches classification per `worktreePath` and invalidates automatically when `mtimeMs` changes
 *   on `package.json`, `src-tauri/tauri.conf.json`, `.uraura/launch.json`, `Cargo.toml`, or
 *   `pubspec.yaml` (zero polling).
 * - Optional `.uraura/launch.json` overrides always take precedence over heuristic detection and
 *   support multi-target monorepos.
 * - Desktop (`desktop-tauri`, `desktop-electron`, `desktop-native`) and `api-backend` targets
 *   default to `autoOpenPreview: false`; `web` targets default to `autoOpenPreview: true`.
 * - For Tauri workspaces, extracts `build.devUrl` port as `suppressedRendererPort` and resolves
 *   launch command in priority order: `tauri:dev:isolated` -> `tauri:dev` -> `tauri dev` ->
 *   `cargo tauri dev`.
 * @consumers `DevServerManager`, `EnginePipeServer`, `dev-server.test.ts`, future `AutoVerifyRunner`
 */

interface PackageJsonShape {
  readonly scripts?: Readonly<Record<string, string>>;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
}

interface TauriConfShape {
  readonly build?: {
    readonly devUrl?: string;
    readonly devPath?: string;
  };
}

interface CacheEntry {
  readonly fingerprint: string;
  readonly targets: readonly DevTarget[];
}

const WATCHED_MANIFESTS = [
  'package.json',
  join('src-tauri', 'tauri.conf.json'),
  join('.uraura', 'launch.json'),
  'Cargo.toml',
  'pubspec.yaml',
  'pyproject.toml',
  'requirements.txt',
  'go.mod',
] as const;

const WEB_FRAMEWORKS: readonly (readonly [pkg: string, label: string])[] = [
  ['next', 'Next.js Dev'],
  ['nuxt', 'Nuxt Dev'],
  ['astro', 'Astro Dev'],
  ['@sveltejs/kit', 'SvelteKit Dev'],
  ['@solidjs/start', 'SolidStart Dev'],
  ['@remix-run/dev', 'Remix Dev'],
  ['vite', 'Vite Dev'],
  ['webpack-dev-server', 'Webpack Dev'],
  ['parcel', 'Parcel Dev'],
  ['react-scripts', 'React Dev'],
];

const ELECTRON_PACKAGES = [
  'electron',
  'electron-vite',
  'electron-forge',
  '@electron-forge/cli',
  'electron-builder',
] as const;

const NODE_API_PACKAGES: readonly (readonly [pkg: string, label: string])[] = [
  ['hono', 'Hono API'],
  ['@nestjs/core', 'NestJS API'],
  ['fastify', 'Fastify API'],
  ['express', 'Express API'],
  ['elysia', 'Elysia API'],
  ['koa', 'Koa API'],
];

const MOBILE_PACKAGES: readonly (readonly [pkg: string, label: string])[] = [
  ['expo', 'Expo Dev'],
  ['react-native', 'React Native'],
];

function safeMtimeMs(filePath: string): number {
  try {
    return statSync(filePath).mtimeMs;
  } catch {
    return -1;
  }
}

function readJsonFile(filePath: string): unknown {
  try {
    if (!existsSync(filePath)) return null;
    const raw = readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function readTextFile(filePath: string): string | null {
  try {
    if (!existsSync(filePath)) return null;
    return readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

/** Extracts a TCP port number from an HTTP(S) URL string if present. */
export function extractPortFromUrl(rawUrl: string | undefined): number | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.port) {
      const n = Number(parsed.port);
      if (Number.isInteger(n) && n >= 1 && n <= 65535) return n;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** Extracts `--port 1234` or `-p 1234` or `PORT=1234` hints from a script command line. */
function extractPortHintFromScript(script: string | undefined): number | undefined {
  if (!script) return undefined;
  const match = script.match(/(?:--port(?:=|\s+)|-p\s+|PORT=)(\d{2,5})\b/);
  if (!match?.[1]) return undefined;
  const n = Number(match[1]);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : undefined;
}

/** Detects the JS/TS package manager from lockfiles in `worktreePath`. */
export function detectPackageManager(worktreePath: string): PackageManager {
  if (existsSync(join(worktreePath, 'bun.lock')) || existsSync(join(worktreePath, 'bun.lockb'))) {
    return 'bun';
  }
  if (existsSync(join(worktreePath, 'pnpm-lock.yaml'))) {
    return 'pnpm';
  }
  if (existsSync(join(worktreePath, 'yarn.lock'))) {
    return 'yarn';
  }
  if (existsSync(join(worktreePath, 'package-lock.json'))) {
    return 'npm';
  }
  if (existsSync(join(worktreePath, 'package.json'))) {
    return 'npm';
  }
  return 'unknown';
}

function formatRunScript(pm: PackageManager, scriptName: string): string {
  switch (pm) {
    case 'bun':
      return `bun run ${scriptName}`;
    case 'pnpm':
      return `pnpm run ${scriptName}`;
    case 'yarn':
      return `yarn ${scriptName}`;
    default:
      return `npm run ${scriptName}`;
  }
}

function formatExecBin(pm: PackageManager, binAndArgs: string): string {
  switch (pm) {
    case 'bun':
      return `bunx ${binAndArgs}`;
    case 'pnpm':
      return `pnpm exec ${binAndArgs}`;
    case 'yarn':
      return `yarn ${binAndArgs}`;
    default:
      return `npx ${binAndArgs}`;
  }
}

function hasAnyDep(pkg: PackageJsonShape, names: readonly string[]): boolean {
  const deps = pkg.dependencies ?? {};
  const devDeps = pkg.devDependencies ?? {};
  return names.some((name) => Object.hasOwn(deps, name) || Object.hasOwn(devDeps, name));
}

function firstMatchingDep(
  pkg: PackageJsonShape,
  table: readonly (readonly [string, string])[],
): readonly [string, string] | null {
  const deps = pkg.dependencies ?? {};
  const devDeps = pkg.devDependencies ?? {};
  for (const entry of table) {
    if (Object.hasOwn(deps, entry[0]) || Object.hasOwn(devDeps, entry[0])) {
      return entry;
    }
  }
  return null;
}

function buildTarget(input: Omit<DevTarget, 'status'>): DevTarget {
  return DevTargetSchema.parse({
    ...input,
    status: 'idle',
  });
}

/**
 * Resolves a workspace `worktreePath` to a path readable by host filesystem APIs.
 * On Windows, a Linux-absolute WSL path (`/home/...`) paired with `distro` maps to its
 * `\\wsl.localhost\<distro>\...` UNC root; invalid distro names fall back to `worktreePath`.
 */
export function hostReadableRoot(
  worktreePath: string,
  distro?: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === 'win32' && distro) {
    try {
      const classified = classifyPath(worktreePath);
      if (classified.kind === 'posix') {
        return toWslUnc(distro, classified.path);
      }
    } catch {
      return worktreePath;
    }
  }
  return worktreePath;
}

function resolveLaunchOverrideCwd(worktreePath: string, rawCwd: string | undefined): string {
  if (!rawCwd) return worktreePath;
  if (worktreePath.startsWith('/') && !worktreePath.startsWith('//')) {
    return rawCwd.startsWith('/') ? rawCwd : posix.resolve(worktreePath, rawCwd);
  }
  return isAbsolute(rawCwd) ? rawCwd : resolve(worktreePath, rawCwd);
}

function defaultAutoOpen(kind: RuntimeTargetKind): boolean {
  return kind === 'web';
}

function readTauriDevUrlPort(fsRoot: string): number | undefined {
  const conf = readJsonFile(join(fsRoot, 'src-tauri', 'tauri.conf.json')) as TauriConfShape | null;
  if (!conf?.build) return undefined;
  return extractPortFromUrl(conf.build.devUrl ?? conf.build.devPath);
}

function resolveTauriCommand(pkg: PackageJsonShape | null, pm: PackageManager): string {
  const scripts = pkg?.scripts ?? {};
  if (typeof scripts['tauri:dev:isolated'] === 'string') {
    return formatRunScript(pm, 'tauri:dev:isolated');
  }
  if (typeof scripts['tauri:dev'] === 'string') {
    return formatRunScript(pm, 'tauri:dev');
  }
  if (typeof scripts.tauri === 'string') {
    return pm === 'npm' ? 'npm run tauri -- dev' : `${formatRunScript(pm, 'tauri')} dev`;
  }
  if (pkg && hasAnyDep(pkg, ['@tauri-apps/cli'])) {
    return formatExecBin(pm, 'tauri dev');
  }
  return 'cargo tauri dev';
}

function detectLaunchConfigTargets(
  fsRoot: string,
  worktreePath: string,
  pm: PackageManager,
  resolveRoot: (path: string) => string,
): DevTarget[] | null {
  const launchPath = join(fsRoot, '.uraura', 'launch.json');
  const raw = readJsonFile(launchPath);
  if (raw === null) return null;
  const parsed = LaunchConfigSchema.safeParse(raw);
  if (!parsed.success || parsed.data.targets.length === 0) return null;

  const tauriRendererPort = readTauriDevUrlPort(fsRoot);
  return parsed.data.targets.map((entry) => {
    const cwd = resolveLaunchOverrideCwd(worktreePath, entry.cwd);
    const suppressedRendererPort =
      entry.kind === 'desktop-tauri'
        ? (readTauriDevUrlPort(resolveRoot(cwd)) ?? tauriRendererPort)
        : undefined;
    return buildTarget({
      id: entry.id,
      label: entry.label,
      kind: entry.kind,
      command: entry.command,
      cwd,
      packageManager: pm,
      ...(entry.port !== undefined ? { detectedPort: entry.port } : {}),
      ...(suppressedRendererPort !== undefined ? { suppressedRendererPort } : {}),
      autoOpenPreview: entry.autoOpenPreview ?? defaultAutoOpen(entry.kind),
    });
  });
}

function detectHeuristicTargets(
  fsRoot: string,
  worktreePath: string,
  pm: PackageManager,
): DevTarget[] {
  const targets: DevTarget[] = [];
  const pkg = readJsonFile(join(fsRoot, 'package.json')) as PackageJsonShape | null;
  const scripts = pkg?.scripts ?? {};
  const hasTauriConf = existsSync(join(fsRoot, 'src-tauri', 'tauri.conf.json'));
  const hasTauriCli = pkg !== null && hasAnyDep(pkg, ['@tauri-apps/cli']);

  // 1. Desktop Tauri
  if (hasTauriConf || hasTauriCli) {
    const suppressedRendererPort = readTauriDevUrlPort(fsRoot);
    targets.push(
      buildTarget({
        id: 'desktop-tauri',
        label: 'Tauri Dev',
        kind: 'desktop-tauri',
        command: resolveTauriCommand(pkg, pm),
        cwd: worktreePath,
        packageManager: pm === 'unknown' ? 'cargo' : pm,
        ...(suppressedRendererPort !== undefined ? { suppressedRendererPort } : {}),
        autoOpenPreview: false,
      }),
    );
    return targets;
  }

  // 2. Desktop Electron
  if (pkg !== null && hasAnyDep(pkg, ELECTRON_PACKAGES)) {
    const scriptName =
      typeof scripts['electron:dev'] === 'string'
        ? 'electron:dev'
        : typeof scripts.dev === 'string'
          ? 'dev'
          : typeof scripts.start === 'string'
            ? 'start'
            : null;
    const scriptBody = scriptName ? scripts[scriptName] : undefined;
    const suppressedRendererPort =
      extractPortHintFromScript(scriptBody) ??
      (hasAnyDep(pkg, ['electron-vite', 'vite']) ? 5173 : undefined);
    targets.push(
      buildTarget({
        id: 'desktop-electron',
        label: 'Electron',
        kind: 'desktop-electron',
        command: scriptName ? formatRunScript(pm, scriptName) : formatExecBin(pm, 'electron .'),
        cwd: worktreePath,
        packageManager: pm,
        ...(suppressedRendererPort !== undefined ? { suppressedRendererPort } : {}),
        autoOpenPreview: false,
      }),
    );
    return targets;
  }

  // 3. Mobile (Expo / React Native) & Flutter
  if (existsSync(join(fsRoot, 'pubspec.yaml'))) {
    targets.push(
      buildTarget({
        id: 'desktop-native-flutter',
        label: 'Flutter',
        kind: 'desktop-native',
        command: 'flutter run',
        cwd: worktreePath,
        packageManager: 'flutter',
        autoOpenPreview: false,
      }),
    );
    return targets;
  }

  if (pkg !== null) {
    const mobileMatch = firstMatchingDep(pkg, MOBILE_PACKAGES);
    if (mobileMatch) {
      const [mobilePkg, label] = mobileMatch;
      const command =
        mobilePkg === 'expo'
          ? typeof scripts.start === 'string'
            ? formatRunScript(pm, 'start')
            : formatExecBin(pm, 'expo start')
          : typeof scripts.start === 'string'
            ? formatRunScript(pm, 'start')
            : formatExecBin(pm, 'react-native start');
      targets.push(
        buildTarget({
          id: `desktop-native-${mobilePkg}`,
          label,
          kind: 'desktop-native',
          command,
          cwd: worktreePath,
          packageManager: pm,
          autoOpenPreview: false,
        }),
      );
      return targets;
    }

    // 4. Web frameworks (autoOpenPreview: true)
    const webMatch = firstMatchingDep(pkg, WEB_FRAMEWORKS);
    if (webMatch) {
      const [, label] = webMatch;
      const scriptName =
        typeof scripts.dev === 'string'
          ? 'dev'
          : typeof scripts.start === 'string'
            ? 'start'
            : typeof scripts.serve === 'string'
              ? 'serve'
              : null;
      if (scriptName) {
        targets.push(
          buildTarget({
            id: 'web',
            label,
            kind: 'web',
            command: formatRunScript(pm, scriptName),
            cwd: worktreePath,
            packageManager: pm,
            autoOpenPreview: true,
          }),
        );
        return targets;
      }
    }

    // 5. Node/TS API backends (without frontend bundler)
    const apiMatch = firstMatchingDep(pkg, NODE_API_PACKAGES);
    if (apiMatch) {
      const [, label] = apiMatch;
      const scriptName =
        typeof scripts.dev === 'string'
          ? 'dev'
          : typeof scripts.start === 'string'
            ? 'start'
            : null;
      if (scriptName) {
        const portHint = extractPortHintFromScript(scripts[scriptName]);
        targets.push(
          buildTarget({
            id: 'api-backend',
            label,
            kind: 'api-backend',
            command: formatRunScript(pm, scriptName),
            cwd: worktreePath,
            packageManager: pm,
            ...(portHint !== undefined ? { detectedPort: portHint } : {}),
            autoOpenPreview: false,
          }),
        );
        return targets;
      }
    }
  }

  // 6. Python API backends (FastAPI / Django)
  const pyProject = readTextFile(join(fsRoot, 'pyproject.toml')) ?? '';
  const pyReq = readTextFile(join(fsRoot, 'requirements.txt')) ?? '';
  const pyCombined = `${pyProject}\n${pyReq}`.toLowerCase();
  if (pyCombined.includes('fastapi') || pyCombined.includes('uvicorn')) {
    targets.push(
      buildTarget({
        id: 'api-backend-fastapi',
        label: 'FastAPI',
        kind: 'api-backend',
        command: 'uvicorn main:app --reload',
        cwd: worktreePath,
        packageManager: 'python',
        autoOpenPreview: false,
      }),
    );
    return targets;
  }
  if (pyCombined.includes('django') && existsSync(join(fsRoot, 'manage.py'))) {
    targets.push(
      buildTarget({
        id: 'api-backend-django',
        label: 'Django',
        kind: 'api-backend',
        command: 'python manage.py runserver',
        cwd: worktreePath,
        packageManager: 'python',
        autoOpenPreview: false,
      }),
    );
    return targets;
  }

  // 7. Go HTTP backend
  if (existsSync(join(fsRoot, 'go.mod'))) {
    targets.push(
      buildTarget({
        id: 'api-backend-go',
        label: 'Go Server',
        kind: 'api-backend',
        command: 'go run .',
        cwd: worktreePath,
        packageManager: 'go',
        autoOpenPreview: false,
      }),
    );
    return targets;
  }

  // 8. Rust Cargo.toml (HTTP server vs native binary)
  const cargoToml = readTextFile(join(fsRoot, 'Cargo.toml'));
  if (cargoToml !== null) {
    const lowerCargo = cargoToml.toLowerCase();
    const isRustApi =
      lowerCargo.includes('axum') ||
      lowerCargo.includes('actix-web') ||
      lowerCargo.includes('rocket') ||
      lowerCargo.includes('warp');
    targets.push(
      buildTarget({
        id: isRustApi ? 'api-backend-rust' : 'desktop-native-rust',
        label: isRustApi ? 'Rust API' : 'Cargo Run',
        kind: isRustApi ? 'api-backend' : 'desktop-native',
        command: 'cargo run',
        cwd: worktreePath,
        packageManager: 'cargo',
        autoOpenPreview: false,
      }),
    );
    return targets;
  }

  // 9. Generic package.json with a `dev` script fallback -> web
  if (pkg !== null && typeof scripts.dev === 'string') {
    targets.push(
      buildTarget({
        id: 'web',
        label: 'Dev Server',
        kind: 'web',
        command: formatRunScript(pm, 'dev'),
        cwd: worktreePath,
        packageManager: pm,
        autoOpenPreview: true,
      }),
    );
  }

  return targets;
}

export interface ProjectDetectorOptions {
  readonly platform?: NodeJS.Platform;
  readonly resolveRoot?: (worktreePath: string, distro?: string) => string;
}

/**
 * Deterministic workspace runtime classifier with per-worktree mtime cache invalidation.
 */
export class ProjectDetector {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly resolveRoot: (worktreePath: string, distro?: string) => string;

  constructor(options?: ProjectDetectorOptions) {
    const platform = options?.platform ?? process.platform;
    this.resolveRoot =
      options?.resolveRoot ??
      ((worktreePath, distro) => hostReadableRoot(worktreePath, distro, platform));
  }

  private computeFingerprint(fsRoot: string): string {
    return WATCHED_MANIFESTS.map((rel) => `${rel}:${safeMtimeMs(join(fsRoot, rel))}`).join('|');
  }

  private cacheKey(worktreePath: string, distro?: string): string {
    return distro ? `${worktreePath}\0${distro}` : worktreePath;
  }

  /** Classifies `worktreePath`, returning cached targets when manifest mtimes are unchanged. */
  detect(worktreePath: string, distro?: string): readonly DevTarget[] {
    const fsRoot = this.resolveRoot(worktreePath, distro);
    const key = this.cacheKey(worktreePath, distro);
    const fingerprint = this.computeFingerprint(fsRoot);
    const cached = this.cache.get(key);
    if (cached && cached.fingerprint === fingerprint) {
      return cached.targets.map((t) => ({ ...t }));
    }

    const pm = detectPackageManager(fsRoot);
    const overrideTargets = detectLaunchConfigTargets(fsRoot, worktreePath, pm, (p) =>
      this.resolveRoot(p, distro),
    );
    const targets = overrideTargets ?? detectHeuristicTargets(fsRoot, worktreePath, pm);
    this.cache.set(key, { fingerprint, targets });
    return targets.map((t) => ({ ...t }));
  }

  /** Clears cached classification for one worktree or all worktrees. */
  invalidate(worktreePath?: string): void {
    if (worktreePath === undefined) {
      this.cache.clear();
    } else {
      for (const key of [...this.cache.keys()]) {
        if (key === worktreePath || key.startsWith(`${worktreePath}\0`)) {
          this.cache.delete(key);
        }
      }
    }
  }
}
