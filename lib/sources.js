import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { GitError, Repo } from './git.js';

const SHORT_NAME = /^[\w.-]+\/[\w.-]+$/;

export class UsageError extends Error {}

function repositoryUrl(name) {
  if (existsSync(name)) return resolve(name);
  if (SHORT_NAME.test(name)) return `https://github.com/${name}.git`;
  if (/^(https?|ssh|git|file):\/\//.test(name) || /^[\w.-]+@[\w.-]+:/.test(name)) return name;
  throw new UsageError(`"${name}" is not a revision in this clone, a folder, a git URL or a GitHub owner/name`);
}

// Fetched objects go to a temporary bare repository, so nothing is ever checked
// out. File contents are left on the server until a comparison needs them.
function scratchRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'commit-twins-'));
  const repo = new Repo(dir);
  repo.run(['init', '--quiet', '--bare']);
  repo.dispose = () => rmSync(dir, { recursive: true, force: true });
  return repo;
}

function addRemote(repo, name, url) {
  repo.run(['remote', 'add', name, url]);
  repo.run(['config', `remote.${name}.promisor`, 'true']);
  repo.run(['config', `remote.${name}.partialclonefilter`, 'blob:none']);
}

function fetch(repo, name, refspecs) {
  repo.run(['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--filter=blob:none', name, ...refspecs]);
}

function branches(repo, name) {
  const out = repo.run(['for-each-ref', '--format=%(refname:lstrip=3) %(objectname)', `refs/remotes/${name}`]);
  return out.trim().split('\n').filter(Boolean).map((line) => {
    const cut = line.lastIndexOf(' ');
    return { branch: line.slice(0, cut), id: line.slice(cut + 1) };
  });
}

// Each source returns { repo, comparisons: [{ label, trusted, suspect }], skipped }.

export function twoSides(trusted, suspect, cwd) {
  const here = new Repo(cwd);
  const inClone = here.try(['rev-parse', '--git-dir']).status === 0;
  const revisions = [trusted, suspect].map((name) => (inClone ? here.resolve(name) : null));
  if (revisions.every(Boolean)) {
    const [from, to] = revisions;
    return { repo: here, comparisons: [{ label: suspect, trusted: [from], suspect: [to] }], skipped: [] };
  }
  if (revisions.some(Boolean)) {
    throw new UsageError('compare two revisions of this clone or two repositories, not one of each');
  }

  const urls = [trusted, suspect].map(repositoryUrl);
  const repo = scratchRepo();
  try {
    ['trusted', 'suspect'].forEach((name, index) => {
      addRemote(repo, name, urls[index]);
      fetch(repo, name, [`+refs/heads/*:refs/remotes/${name}/*`]);
    });
    repo.remotes = { trusted: 'trusted', suspect: 'suspect' };
    const known = branches(repo, 'trusted').map(({ id }) => id);
    if (!known.length) throw new GitError(`${trusted} has no branches`);
    const comparisons = branches(repo, 'suspect')
      .map(({ branch, id }) => ({ label: branch, trusted: known, suspect: [id] }));
    return { repo, comparisons, skipped: [] };
  } catch (error) {
    repo.dispose();
    throw error;
  }
}

export function localRewrites(cwd) {
  const repo = new Repo(cwd);
  const refs = repo.run(['for-each-ref', '--format=%(refname)%09%(symref)', 'refs/remotes'])
    .split('\n').filter(Boolean).map((line) => line.split('\t'))
    .filter(([, symref]) => !symref);
  const comparisons = [];
  for (const [ref] of refs) {
    const log = repo.run(['log', '--walk-reflogs', '--format=%H%x1f%gd%x1f%gs', '--date=iso-strict', ref, '--'])
      .split('\n').filter(Boolean).map((line) => line.split('\x1f'));
    for (let i = 0; i + 1 < log.length; i += 1) {
      const [after, selector, reason] = log[i];
      const [before] = log[i + 1];
      if (after === before || repo.isAncestor(before, after)) continue;
      const when = selector.match(/@\{(.*)\}$/)?.[1];
      comparisons.push({
        label: `${ref.replace('refs/remotes/', '')}, ${reason.includes('push') ? 'pushed from this clone' : 'fetched'} ${when}`,
        trusted: [before],
        suspect: [after],
      });
    }
  }
  return { repo, comparisons, skipped: [] };
}

export async function githubForcePushes(name) {
  if (!SHORT_NAME.test(name)) throw new UsageError(`--github needs owner/name, got "${name}"`);
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'commit-twins' };
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  if (token) headers.authorization = `Bearer ${token}`;
  const url = `https://api.github.com/repos/${name}/activity?activity_type=force_push&per_page=100`;
  const response = await globalThis.fetch(url, { headers });
  if (!response.ok) {
    const hint = token ? '' : ' (set GITHUB_TOKEN to read private repositories or raise the rate limit)';
    throw new Error(`GitHub answered ${response.status} for the push log of ${name}${hint}`);
  }
  const pushes = await response.json();
  const skipped = [];
  if (/rel="next"/.test(response.headers.get('link') ?? '')) {
    skipped.push('only the latest 100 force pushes were read');
  }

  const repo = scratchRepo();
  try {
    addRemote(repo, 'origin', `https://github.com/${name}.git`);
    repo.remotes = { trusted: 'origin', suspect: 'origin' };
    const comparisons = [];
    for (const { ref, before, after, timestamp, actor } of pushes) {
      const label = `${ref.replace('refs/heads/', '')}, force-pushed ${timestamp} by ${actor?.login ?? 'unknown'}`;
      try {
        fetch(repo, 'origin', [before, after]);
        comparisons.push({ label, trusted: [before], suspect: [after] });
      } catch (error) {
        if (!(error instanceof GitError)) throw error;
        skipped.push(`${label}: ${error.message}`);
      }
    }
    return { repo, comparisons, skipped };
  } catch (error) {
    repo.dispose();
    throw error;
  }
}
