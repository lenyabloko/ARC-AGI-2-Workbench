import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  downloadGitHubRepoTarball,
  isAllowedGitHubArchiveRedirect,
  parseGitHubRepoInput,
} from './githubSync';

test('parseGitHubRepoInput parses commit URLs, tree URLs, and owner/repo@ref specs', () => {
  const commitSpec = parseGitHubRepoInput(
    'https://github.com/lenyabloko/arc2-object-dsl/commit/4575b1916bd9c9beef8ecf42b1dbcea99067c3e5'
  );
  assert.equal(commitSpec.owner, 'lenyabloko');
  assert.equal(commitSpec.repo, 'arc2-object-dsl');
  assert.equal(commitSpec.ref, '4575b1916bd9c9beef8ecf42b1dbcea99067c3e5');

  const branchSpec = parseGitHubRepoInput('https://github.com/octocat/Hello-World/tree/feature/x');
  assert.equal(branchSpec.owner, 'octocat');
  assert.equal(branchSpec.repo, 'Hello-World');
  assert.equal(branchSpec.ref, 'feature/x');

  const shortSpec = parseGitHubRepoInput('octocat/Hello-World.git@v1.0');
  assert.equal(shortSpec.owner, 'octocat');
  assert.equal(shortSpec.repo, 'Hello-World');
  assert.equal(shortSpec.ref, 'v1.0');

  const overrideRef = parseGitHubRepoInput('https://github.com/octocat/Hello-World', 'main');
  assert.equal(overrideRef.ref, 'main');
});

test('parseGitHubRepoInput rejects non-GitHub hosts, non-HTTPS, credentials, and traversal', () => {
  assert.throws(() => parseGitHubRepoInput('http://github.com/a/b'), /Only https/);
  assert.throws(() => parseGitHubRepoInput('https://localhost/a/b'), /Only github\.com/);
  assert.throws(() => parseGitHubRepoInput('https://169.254.169.254/a/b'), /Only github\.com/);
  assert.throws(() => parseGitHubRepoInput('https://user:pass@github.com/a/b'), /credentials/);
  assert.throws(() => parseGitHubRepoInput('https://github.com/a/b/commit/..%2Fsecret'), /Invalid GitHub branch/);
  assert.throws(() => parseGitHubRepoInput('a/..'), /Invalid GitHub repository/);
});

test('isAllowedGitHubArchiveRedirect permits only known GitHub HTTPS hosts', () => {
  assert.equal(isAllowedGitHubArchiveRedirect('https://codeload.github.com/a/b/tar.gz/123'), true);
  assert.equal(isAllowedGitHubArchiveRedirect('https://api.github.com/repos/a/b/tarball/main'), true);
  assert.equal(isAllowedGitHubArchiveRedirect('http://codeload.github.com/a/b'), false);
  assert.equal(isAllowedGitHubArchiveRedirect('https://127.0.0.1/payload.tar.gz'), false);
  assert.equal(isAllowedGitHubArchiveRedirect('https://evil.example/payload.tar.gz'), false);
});

test('downloadGitHubRepoTarball follows allowlisted redirects without leaking Authorization header', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gh-sync-test-'));
  const destPath = path.join(tmpDir, 'repo.tar.gz');
  const seenCalls: Array<{ url: string; auth?: string }> = [];

  try {
    const spec = parseGitHubRepoInput('lenyabloko/arc2-object-dsl@4575b191');
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seenCalls.push({ url, auth: headers.Authorization });

      if (url.startsWith('https://api.github.com/')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://codeload.github.com/lenyabloko/arc2-object-dsl/legacy.tar.gz/4575b191' },
        });
      }
      return new Response(new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xaa, 0xbb]), {
        status: 200,
      });
    };

    const result = await downloadGitHubRepoTarball(spec, {
      destPath,
      token: 'ghp_secret_test',
      fetchImpl: mockFetch,
    });

    assert.equal(result.bytesWritten, 6);
    assert.equal(seenCalls.length, 2);
    assert.equal(seenCalls[0].auth, 'Bearer ghp_secret_test');
    assert.equal(seenCalls[1].auth, undefined);
    const saved = await fs.readFile(destPath);
    assert.equal(saved.length, 6);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('downloadGitHubRepoTarball returns actionable error on 404 private repo', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gh-sync-404-'));
  const destPath = path.join(tmpDir, 'repo.tar.gz');

  try {
    const spec = parseGitHubRepoInput('lenyabloko/arc2-object-dsl@4575b191');
    const mockFetch: typeof fetch = async () => new Response('Not Found', { status: 404 });

    await assert.rejects(
      downloadGitHubRepoTarball(spec, { destPath, fetchImpl: mockFetch }),
      /GITHUB_TOKEN in Settings -> Secrets/
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
