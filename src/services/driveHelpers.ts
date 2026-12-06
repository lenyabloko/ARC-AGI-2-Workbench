export interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  size?: string;
}

export interface DriveFolderCrumb {
  id: string;
  name: string;
}

export const DEFAULT_REPO_DRIVE_PATH = ['arc_backup', 'arc_extended_arga', 'docs'] as const;

export function isOverlayRepoArchiveName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith('drop_') || lower.startsWith('code_notes');
}

function parseArchiveStamp(file: DriveFileItem): number {
  const m = file.name.match(/(\d{4})_(\d{4})/);
  if (m) {
    return Number(m[1]) * 10000 + Number(m[2]);
  }
  return file.modifiedTime ? Date.parse(file.modifiedTime) : 0;
}

export function findLatestRepoArchive(files: DriveFileItem[]): DriveFileItem | null {
  const archives = files.filter(
    (f) =>
      f.mimeType !== 'application/vnd.google-apps.folder' &&
      /\.(tar\.gz|tgz)$/i.test(f.name)
  );
  if (archives.length === 0) return null;

  const rankScore = (name: string): number => {
    const lower = name.toLowerCase();
    if (lower.startsWith('repository_work')) return 3;
    if (lower.startsWith('drop_') || lower.startsWith('code_notes')) return 2;
    return 1;
  };

  return [...archives].sort((a, b) => {
    const rDiff = rankScore(b.name) - rankScore(a.name);
    if (rDiff !== 0) return rDiff;
    const modA = a.modifiedTime ? Date.parse(a.modifiedTime) : 0;
    const modB = b.modifiedTime ? Date.parse(b.modifiedTime) : 0;
    if (modB !== modA) return modB - modA;
    return b.name.localeCompare(a.name);
  })[0];
}

export function findRepoArchiveSyncPlan(files: DriveFileItem[]): {
  base: DriveFileItem | null;
  overlays: DriveFileItem[];
} {
  const archives = files.filter(
    (f) =>
      f.mimeType !== 'application/vnd.google-apps.folder' &&
      /\.(tar\.gz|tgz)$/i.test(f.name)
  );
  if (archives.length === 0) {
    return { base: null, overlays: [] };
  }

  const baseCandidates = archives.filter((f) => f.name.toLowerCase().startsWith('repository_work'));
  const base =
    baseCandidates.length > 0
      ? [...baseCandidates].sort((a, b) => parseArchiveStamp(b) - parseArchiveStamp(a) || b.name.localeCompare(a.name))[0]
      : findLatestRepoArchive(archives);

  const baseStamp = base ? parseArchiveStamp(base) : 0;
  const overlays = archives
    .filter((f) => f.id !== base?.id && isOverlayRepoArchiveName(f.name))
    .filter((f) => !base || parseArchiveStamp(f) >= baseStamp)
    .sort((a, b) => parseArchiveStamp(a) - parseArchiveStamp(b) || a.name.localeCompare(b.name));

  return { base, overlays };
}

