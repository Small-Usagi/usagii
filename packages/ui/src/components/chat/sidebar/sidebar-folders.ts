/**
 * Folders inside projects in the sessions pane, and which session sits in which folder.
 * Kept in localStorage (`usagii.projectFolders`) because the engine has no notion of folders yet.
 * Every function here is pure: it takes a state and returns a new one.
 */

export const PROJECT_FOLDERS_KEY = 'usagii.projectFolders';

export const newFolderId = (): string =>
  `folder-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A named folder of sessions inside one project. */
export interface ProjectFolder {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
}

export interface FolderState {
  readonly folders: readonly ProjectFolder[];
  /** Session id (or the id of a draft not sent yet) to folder id. A session's folder only counts while it is in that folder's project. */
  readonly threadFolders: Readonly<Record<string, string>>;
}

export const EMPTY_FOLDERS: FolderState = { folders: [], threadFolders: {} };

const isFolder = (value: unknown): value is ProjectFolder =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as ProjectFolder).id === 'string' &&
  typeof (value as ProjectFolder).projectId === 'string' &&
  typeof (value as ProjectFolder).name === 'string';

/** Reads the stored folders; anything malformed reads as empty. */
export function readFolderState(storage: Pick<Storage, 'getItem'> | undefined): FolderState {
  try {
    const raw = storage?.getItem(PROJECT_FOLDERS_KEY);
    if (!raw) return EMPTY_FOLDERS;
    const parsed = JSON.parse(raw) as { folders?: unknown; threadFolders?: unknown };
    const folders = Array.isArray(parsed.folders) ? parsed.folders.filter(isFolder) : [];
    const threadFolders: Record<string, string> = {};
    if (parsed.threadFolders && typeof parsed.threadFolders === 'object') {
      for (const [threadId, folderId] of Object.entries(parsed.threadFolders)) {
        if (typeof folderId === 'string') threadFolders[threadId] = folderId;
      }
    }
    return { folders, threadFolders };
  } catch {
    return EMPTY_FOLDERS;
  }
}

export function writeFolderState(
  storage: Pick<Storage, 'setItem'> | undefined,
  state: FolderState,
): void {
  try {
    storage?.setItem(PROJECT_FOLDERS_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors.
  }
}

export function foldersOfProject(state: FolderState, projectId: string): ProjectFolder[] {
  return state.folders.filter((folder) => folder.projectId === projectId);
}

/** The folder a session sits in, if that folder exists and belongs to the session's project. */
export function folderOfThread(
  state: FolderState,
  threadId: string,
  projectId: string | null,
): string | null {
  const folderId = state.threadFolders[threadId];
  if (!folderId || projectId === null) return null;
  return state.folders.some((folder) => folder.id === folderId && folder.projectId === projectId)
    ? folderId
    : null;
}

/** Adds an empty folder at the top of a project. */
export function addFolder(
  state: FolderState,
  id: string,
  projectId: string,
  name: string,
): FolderState {
  return { ...state, folders: [{ id, projectId, name }, ...state.folders] };
}

export function renameFolder(state: FolderState, folderId: string, name: string): FolderState {
  const trimmed = name.trim();
  if (!trimmed) return state;
  return {
    ...state,
    folders: state.folders.map((folder) =>
      folder.id === folderId ? { ...folder, name: trimmed } : folder,
    ),
  };
}

/** Removes a folder; its sessions stay in the project, outside any folder. */
export function removeFolder(state: FolderState, folderId: string): FolderState {
  const threadFolders: Record<string, string> = {};
  for (const [threadId, id] of Object.entries(state.threadFolders)) {
    if (id !== folderId) threadFolders[threadId] = id;
  }
  return { folders: state.folders.filter((folder) => folder.id !== folderId), threadFolders };
}

/**
 * A draft's first message made its thread: the thread takes the draft's folder, unless it has one already. The draft
 * keeps the folder too, because it stays when the send is refused.
 */
export function fileSentDraft(state: FolderState, threadId: string, draftId: string): FolderState {
  const folderId = state.threadFolders[threadId] ?? state.threadFolders[draftId] ?? null;
  return setThreadFolder(state, threadId, folderId);
}

/** True the first time it is asked about a record. */
function onceEach(): (record: object) => boolean {
  const seen = new WeakSet<object>();
  return (record) => {
    if (seen.has(record)) return false;
    seen.add(record);
    return true;
  };
}

// A pane that opens again gets the last sent draft's record again; these outlive the pane, so it files nothing twice.
export const firstFiled = onceEach();
export const firstSent = onceEach();

/** Puts a session in a folder, or (with null) takes it out of any folder. */
export function setThreadFolder(
  state: FolderState,
  threadId: string,
  folderId: string | null,
): FolderState {
  const threadFolders = { ...state.threadFolders };
  if (folderId === null) delete threadFolders[threadId];
  else threadFolders[threadId] = folderId;
  return { ...state, threadFolders };
}
