import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  DEFAULT_REPO_DRIVE_PATH,
  DriveFileItem,
  DriveFolderCrumb,
  findLatestRepoArchive,
} from './driveHelpers';

export { DEFAULT_REPO_DRIVE_PATH, findLatestRepoArchive };
export type { DriveFileItem, DriveFolderCrumb };

export const SCOPES = [
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.file',
];

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);

const provider = new GoogleAuthProvider();
for (const scope of SCOPES) {
  provider.addScope(scope);
}

let isSigningIn = false;
let cachedAccessToken: string | null = null;

export const initAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
) => {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      if (cachedAccessToken) {
        onAuthSuccess?.(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        onAuthFailure?.();
      }
    } else {
      cachedAccessToken = null;
      onAuthFailure?.();
    }
  });
};

export const googleSignIn = async (): Promise<{ user: User; accessToken: string }> => {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Google Drive access token was not returned. Please grant Drive permissions.');
    }
    cachedAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedAccessToken };
  } finally {
    isSigningIn = false;
  }
};

export const getAccessToken = (): string | null => {
  return cachedAccessToken;
};

export const logout = async (): Promise<void> => {
  await auth.signOut();
  cachedAccessToken = null;
};

async function requireToken(): Promise<string> {
  if (!cachedAccessToken) {
    throw new Error('Google Drive session expired or not connected. Please sign in with Google.');
  }
  return cachedAccessToken;
}

export async function listDriveFiles(options: {
  folderId?: string;
  searchQuery?: string;
  jsonOnly?: boolean;
}): Promise<DriveFileItem[]> {
  const token = await requireToken();
  const folderId = options.folderId ?? 'root';
  const queryParts = ['trashed = false'];

  if (options.searchQuery?.trim()) {
    const escaped = options.searchQuery.trim().replace(/'/g, "\\'");
    queryParts.push(`name contains '${escaped}'`);
  } else {
    queryParts.push(`'${folderId}' in parents`);
  }

  if (options.jsonOnly) {
    queryParts.push(
      "(mimeType = 'application/vnd.google-apps.folder' or mimeType = 'application/json' or name contains '.json')"
    );
  }

  const params = new URLSearchParams({
    q: queryParts.join(' and '),
    fields: 'files(id, name, mimeType, modifiedTime, size)',
    orderBy: 'folder,name',
    pageSize: '200',
    includeItemsFromAllDrives: 'true',
    supportsAllDrives: 'true',
  });

  const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error?.message || `Google Drive request failed (${res.status}).`);
  }

  const data = (await res.json()) as { files?: DriveFileItem[] };
  return data.files ?? [];
}

export async function findDriveFoldersByName(folderName: string): Promise<DriveFileItem[]> {
  const token = await requireToken();
  const escaped = folderName.trim().replace(/'/g, "\\'");
  const params = new URLSearchParams({
    q: `trashed = false and mimeType = 'application/vnd.google-apps.folder' and name contains '${escaped}'`,
    fields: 'files(id, name, mimeType, modifiedTime, size)',
    orderBy: 'modifiedTime desc',
    pageSize: '20',
    includeItemsFromAllDrives: 'true',
    supportsAllDrives: 'true',
  });

  const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error?.message || `Failed to search Drive folders (${res.status}).`);
  }

  const data = (await res.json()) as { files?: DriveFileItem[] };
  return data.files ?? [];
}

async function findChildDriveFolder(
  parentId: string,
  folderName: string
): Promise<DriveFileItem | null> {
  const children = await listDriveFiles({ folderId: parentId });
  const targetLower = folderName.trim().toLowerCase();
  return (
    children.find(
      (item) =>
        item.mimeType === 'application/vnd.google-apps.folder' &&
        item.name.trim().toLowerCase() === targetLower
    ) ?? null
  );
}

export async function resolveDriveFolderPath(
  segments: readonly string[] = DEFAULT_REPO_DRIVE_PATH
): Promise<{
  crumbs: DriveFolderCrumb[];
  targetFolderId: string;
  resolvedVia: string;
}> {
  if (segments.length === 0) {
    return {
      crumbs: [{ id: 'root', name: 'My Drive' }],
      targetFolderId: 'root',
      resolvedVia: 'root',
    };
  }

  // 1. Direct hierarchical traversal from My Drive ('root')
  const directCrumbs: DriveFolderCrumb[] = [{ id: 'root', name: 'My Drive' }];
  let currentParentId = 'root';
  let directComplete = true;

  for (const segment of segments) {
    const match = await findChildDriveFolder(currentParentId, segment);
    if (!match) {
      directComplete = false;
      break;
    }
    directCrumbs.push({ id: match.id, name: match.name });
    currentParentId = match.id;
  }

  if (directComplete) {
    return {
      crumbs: directCrumbs,
      targetFolderId: currentParentId,
      resolvedVia: 'My Drive\\' + segments.join('\\'),
    };
  }

  // 2. Fallback: find penultimate folder (e.g. 'arc_extended_arga') anywhere accessible, then descend remaining segments
  if (segments.length >= 2) {
    const anchorIdx = segments.length - 2;
    const anchorName = segments[anchorIdx];
    const anchorMatches = await findDriveFoldersByName(anchorName);
    const exactAnchors = anchorMatches.filter(
      (m) => m.name.trim().toLowerCase() === anchorName.toLowerCase()
    );
    const candidates = exactAnchors.length > 0 ? exactAnchors : anchorMatches;

    for (const anchor of candidates) {
      const crumbs: DriveFolderCrumb[] = [
        { id: 'root', name: 'My Drive' },
        { id: anchor.id, name: anchor.name },
      ];
      let parentId = anchor.id;
      let ok = true;
      for (const tailSeg of segments.slice(anchorIdx + 1)) {
        const child = await findChildDriveFolder(parentId, tailSeg);
        if (!child) {
          ok = false;
          break;
        }
        crumbs.push({ id: child.id, name: child.name });
        parentId = child.id;
      }
      if (ok) {
        return {
          crumbs,
          targetFolderId: parentId,
          resolvedVia: `${anchor.name}\\${segments.slice(anchorIdx + 1).join('\\')}`,
        };
      }
    }

    // If 'docs' wasn't found under anchor, at least return anchor itself with clear info if last-resort requested
    if (candidates.length > 0) {
      const firstAnchor = candidates[0];
      return {
        crumbs: [
          { id: 'root', name: 'My Drive' },
          { id: firstAnchor.id, name: firstAnchor.name },
        ],
        targetFolderId: firstAnchor.id,
        resolvedVia: `${firstAnchor.name} (no "${segments[segments.length - 1]}" subfolder yet)`,
      };
    }
  }

  throw new Error(
    `Could not locate "My Drive\\${segments.join('\\')}" in this Google Drive account.`
  );
}

export async function scanDriveFolderRecursive(
  rootFolderId: string,
  rootName: string,
  maxFiles = 120
): Promise<Array<{ file: DriveFileItem; path: string }>> {
  const queue: Array<{ id: string; prefix: string }> = [{ id: rootFolderId, prefix: rootName }];
  const discovered: Array<{ file: DriveFileItem; path: string }> = [];

  while (queue.length > 0 && discovered.length < maxFiles) {
    const current = queue.shift()!;
    const children = await listDriveFiles({ folderId: current.id });
    for (const child of children) {
      const fullPath = `${current.prefix}/${child.name}`;
      if (child.mimeType === 'application/vnd.google-apps.folder') {
        if (!child.name.startsWith('.') && child.name !== '__pycache__' && child.name !== 'node_modules') {
          queue.push({ id: child.id, prefix: fullPath });
        }
      } else {
        discovered.push({ file: child, path: fullPath });
        if (discovered.length >= maxFiles) break;
      }
    }
  }

  return discovered;
}

export async function downloadDriveFileText(fileId: string): Promise<string> {
  const token = await requireToken();
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    {
      headers: { Authorization: `Bearer ${token}` },
    }
  );
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error?.message || `Failed to download file (${res.status}).`);
  }
  return res.text();
}

export async function createDriveJsonFile(options: {
  name: string;
  content: string;
  parentFolderId?: string;
}): Promise<DriveFileItem> {
  const token = await requireToken();
  const metadata: Record<string, unknown> = {
    name: options.name,
    mimeType: 'application/json',
  };
  if (options.parentFolderId && options.parentFolderId !== 'root') {
    metadata.parents = [options.parentFolderId];
  }

  const boundary = `arc_workbench_${Date.now()}`;
  const body = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    'Content-Type: application/json',
    '',
    options.content,
    `--${boundary}--`,
  ].join('\r\n');

  const res = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,modifiedTime,size',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error?.message || `Failed to save file to Drive (${res.status}).`);
  }

  return (await res.json()) as DriveFileItem;
}

export async function updateDriveJsonFile(options: {
  fileId: string;
  content: string;
}): Promise<DriveFileItem> {
  const token = await requireToken();
  const res = await fetch(
    `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(
      options.fileId
    )}?uploadType=media&fields=id,name,mimeType,modifiedTime,size`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: options.content,
    }
  );

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error?.message || `Failed to update Drive file (${res.status}).`);
  }

  return (await res.json()) as DriveFileItem;
}

export async function findDriveFilesByName(fileNameQuery: string): Promise<DriveFileItem[]> {
  const token = await requireToken();
  const escaped = fileNameQuery.trim().replace(/'/g, "\\'");
  const params = new URLSearchParams({
    q: `trashed = false and mimeType != 'application/vnd.google-apps.folder' and name contains '${escaped}'`,
    fields: 'files(id, name, mimeType, modifiedTime, size)',
    orderBy: 'modifiedTime desc',
    pageSize: '25',
    includeItemsFromAllDrives: 'true',
    supportsAllDrives: 'true',
  });

  const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error?.message || `Failed to search Drive files (${res.status}).`);
  }

  const data = (await res.json()) as { files?: DriveFileItem[] };
  return data.files ?? [];
}

export async function uploadDriveBinaryFile(options: {
  file: File;
  parentFolderId?: string;
  onProgress?: (percent: number) => void;
}): Promise<DriveFileItem> {
  const token = await requireToken();
  const metadata: Record<string, unknown> = {
    name: options.file.name,
    mimeType: options.file.type || 'application/gzip',
  };
  if (options.parentFolderId && options.parentFolderId !== 'root') {
    metadata.parents = [options.parentFolderId];
  }

  const initRes = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,mimeType,modifiedTime,size',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(options.file.size),
      },
      body: JSON.stringify(metadata),
    }
  );

  if (!initRes.ok) {
    const errBody = await initRes.json().catch(() => ({}));
    throw new Error(errBody?.error?.message || `Failed to start Google Drive upload (${initRes.status}).`);
  }

  const uploadUrl = initRes.headers.get('Location');
  if (!uploadUrl) {
    throw new Error('Google Drive resumable upload session did not return a Location URL.');
  }

  return new Promise<DriveFileItem>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl);
    xhr.setRequestHeader('Content-Type', options.file.type || 'application/gzip');
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        options.onProgress?.(Math.min(100, Math.round((ev.loaded / ev.total) * 100)));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as DriveFileItem);
        } catch {
          reject(new Error('Drive upload succeeded but response could not be parsed.'));
        }
      } else {
        reject(new Error(`Google Drive upload failed (${xhr.status}).`));
      }
    };
    xhr.onerror = () => reject(new Error('Network error during Google Drive binary upload.'));
    xhr.send(options.file);
  });
}

export async function deleteDriveFile(fileId: string): Promise<void> {
  const token = await requireToken();
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error?.message || `Failed to delete Drive file (${res.status}).`);
  }
}
