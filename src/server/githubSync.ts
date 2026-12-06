import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import { Readable } from 'node:stream';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export interface ParsedGitHubRepoSpec {
  owner: string;
  repo: string;
  ref: string;
  sourceLabel: string;
  archiveFilename: string;
}

const OWNER_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})$/;
const REPO_RE = /^[a-zA-Z0-9._-]{1,100}$/;
const REF_RE = /^[a-zA-Z0-9._/-]{1,128}$/;

const ALLOWED_REDIRECT_HOSTS = new Set([
  'api.github.com',
  'codeload.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

function validateRef(rawRef: string): string {
  const ref = rawRef.trim();
  if (
    !REF_RE.test(ref) ||
    ref.includes('..') ||
    ref.startsWith('/') ||
    ref.endsWith('/') ||
    ref.includes('//')
  ) {
    throw new Error('Invalid GitHub branch, tag, or commit reference.');
  }
  return ref;
}

export function parseGitHubRepoInput(
  rawInput: string,
  explicitRef?: string
): ParsedGitHubRepoSpec {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('Please enter a GitHub repository URL or owner/repo.');
  }

  let owner = '';
  let repo = '';
  let refFromInput = '';

  if (/^https?:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error('Invalid GitHub repository URL.');
    }
    if (parsed.protocol !== 'https:') {
      throw new Error('Only https://github.com repository URLs are allowed.');
    }
    if (parsed.hostname.toLowerCase() !== 'github.com' || parsed.port) {
      throw new Error('Only github.com repository URLs are supported.');
    }
    if (parsed.username || parsed.password) {
      throw new Error('Embedded credentials in GitHub URLs are not allowed.');
    }
    if (parsed.search || parsed.hash) {
      throw new Error('Please provide a clean GitHub URL without query parameters or fragments.');
    }

    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length < 2) {
      throw new Error('GitHub URL must include both owner and repository name.');
    }

    owner = segments[0];
    repo = segments[1].replace(/\.git$/i, '');

    if (segments.length === 2) {
      refFromInput = '';
    } else if (
      (segments[2] === 'commit' || segments[2] === 'tree' || segments[2] === 'blob') &&
      segments.length >= 4
    ) {
      refFromInput = segments.slice(3).join('/');
    } else {
      throw new Error(
        'Unsupported GitHub URL path. Use https://github.com/owner/repo, .../tree/<branch>, or .../commit/<sha>.'
      );
    }
  } else {
    if (trimmed.includes('://') || trimmed.includes('\\') || /\s/.test(trimmed)) {
      throw new Error('Invalid GitHub repository specifier.');
    }
    const atIdx = trimmed.indexOf('@');
    const repoPart = atIdx >= 0 ? trimmed.slice(0, atIdx) : trimmed;
    const atRef = atIdx >= 0 ? trimmed.slice(atIdx + 1) : '';
    const segments = repoPart.split('/').filter(Boolean);
    if (segments.length !== 2) {
      throw new Error('Use owner/repo, owner/repo@ref, or a https://github.com/owner/repo URL.');
    }
    owner = segments[0];
    repo = segments[1].replace(/\.git$/i, '');
    refFromInput = atRef;
  }

  if (!OWNER_RE.test(owner)) {
    throw new Error('Invalid GitHub owner name.');
  }
  if (!REPO_RE.test(repo) || repo === '.' || repo === '..' || repo.includes('..')) {
    throw new Error('Invalid GitHub repository name.');
  }

  const finalRef = validateRef(explicitRef?.trim() || refFromInput || 'HEAD');
  const safeRefSlug = finalRef.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 24);

  return {
    owner,
    repo,
    ref: finalRef,
    sourceLabel: `${owner}/${repo}@${finalRef}`,
    archiveFilename: `${owner}_${repo}_${safeRefSlug}.tar.gz`,
  };
}

export function isAllowedGitHubArchiveRedirect(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.port) return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  return ALLOWED_REDIRECT_HOSTS.has(host);
}

export async function downloadGitHubRepoTarball(
  spec: ParsedGitHubRepoSpec,
  options: {
    destPath: string;
    token?: string;
    maxBytes?: number;
    fetchImpl?: typeof fetch;
  }
): Promise<{ bytesWritten: number }> {
  const fetchFn = options.fetchImpl ?? fetch;
  const maxBytes = options.maxBytes ?? 250 * 1024 * 1024;
  const encodedRef = spec.ref
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');

  let currentUrl = `https://api.github.com/repos/${encodeURIComponent(spec.owner)}/${encodeURIComponent(spec.repo)}/tarball/${encodedRef}`;
  let response: Response | null = null;

  for (let hop = 0; hop < 6; hop++) {
    const parsedUrl = new URL(currentUrl);
    const isApiHost = parsedUrl.hostname.toLowerCase() === 'api.github.com';
    const headers: Record<string, string> = {
      'User-Agent': 'arc-agi-2-workbench',
      Accept: isApiHost ? 'application/vnd.github+json' : 'application/octet-stream',
    };
    if (isApiHost && options.token?.trim()) {
      headers.Authorization = `Bearer ${options.token.trim()}`;
    }

    const res = await fetchFn(currentUrl, {
      method: 'GET',
      headers,
      redirect: 'manual',
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        throw new Error(`GitHub returned redirect (${res.status}) without Location header.`);
      }
      const nextUrl = new URL(location, currentUrl).toString();
      if (!isAllowedGitHubArchiveRedirect(nextUrl)) {
        throw new Error('Blocked unexpected redirect host while fetching GitHub archive.');
      }
      currentUrl = nextUrl;
      continue;
    }

    response = res;
    break;
  }

  if (!response) {
    throw new Error('Too many redirects while fetching GitHub archive.');
  }

  if (!response.ok || !response.body) {
    if (response.status === 404) {
      throw new Error(
        `GitHub repository or commit "${spec.sourceLabel}" was not found or is private. If this repository is private, set GITHUB_TOKEN in Settings -> Secrets and retry.`
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error(
        `GitHub rejected access for "${spec.sourceLabel}" (${response.status}). Check GITHUB_TOKEN permissions in Settings -> Secrets.`
      );
    }
    throw new Error(`Failed to fetch GitHub archive (${response.status}).`);
  }

  let bytesWritten = 0;
  const limiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytesWritten += chunk.length;
      if (bytesWritten > maxBytes) {
        callback(new Error(`GitHub archive exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit.`));
        return;
      }
      callback(null, chunk);
    },
  });

  try {
    const nodeStream = Readable.fromWeb(
      response.body as import('stream/web').ReadableStream<Uint8Array>
    );
    await pipeline(nodeStream, limiter, fsSync.createWriteStream(options.destPath));
    return { bytesWritten };
  } catch (err) {
    await fs.unlink(options.destPath).catch(() => undefined);
    throw err;
  }
}
