import { spawnSync } from 'node:child_process';

export class GitError extends Error {}

const ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
const CONFIG = ['--no-replace-objects', '-c', 'log.showSignature=false', '-c', 'core.quotePath=false'];

export class Repo {
  constructor(dir) {
    this.dir = dir;
    this.remotes = {};
  }

  try(args, { input, encoding = 'utf8' } = {}) {
    const result = spawnSync('git', [...CONFIG, ...args], {
      cwd: this.dir, env: ENV, input, encoding, maxBuffer: 2 ** 30,
    });
    if (result.error?.code === 'ENOENT') throw new GitError('git was not found on PATH');
    if (result.error) throw new GitError(`git ${args[0]}: ${result.error.message}`);
    return result;
  }

  run(args, options) {
    const result = this.try(args, options);
    if (result.status !== 0) {
      const lines = String(result.stderr).trim().split('\n');
      const reason = lines.find((line) => /^(fatal|error|remote):/.test(line)) ?? lines[0];
      throw new GitError(`git ${args[0]} failed: ${reason}`);
    }
    return result.stdout;
  }

  resolve(rev) {
    const result = this.try(['rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`]);
    return result.status === 0 ? result.stdout.trim() : null;
  }

  isAncestor(older, newer) {
    return this.try(['merge-base', '--is-ancestor', older, newer]).status === 0;
  }

  commits(include, exclude = []) {
    const revs = [...include, ...exclude.map((rev) => `^${rev}`)].join('\n');
    const format = ['%H', '%P', '%ae', '%at', '%an', '%cn', '%s'].join('%x1f');
    const out = this.run(['log', `--format=${format}`, '--stdin'], { input: `${revs}\n` });
    return out.split('\n').filter(Boolean).map((line) => {
      const [id, parents, email, time, author, committer, ...subject] = line.split('\x1f');
      return {
        id, email, author, committer,
        parents: parents ? parents.split(' ') : [],
        time: Number(time),
        subject: subject.join(' '),
      };
    });
  }

  // Changes of each commit against its first parent, as Map(id -> Map(path -> change)).
  changes(commits) {
    const input = commits.map(({ id, parents }) => [id, ...parents.slice(0, 1)].join(' ')).join('\n');
    const out = this.run(
      ['diff-tree', '--stdin', '--root', '-r', '--raw', '--no-renames', '--no-abbrev', '--always'],
      { input: `${input}\n` },
    );
    const result = new Map(commits.map(({ id }) => [id, new Map()]));
    let current;
    for (const line of out.split('\n')) {
      if (line.startsWith(':')) {
        const [meta, path] = line.split('\t');
        const [oldMode, newMode, oldId, newId] = meta.slice(1).split(' ');
        current.set(path, { oldMode, newMode, oldId, newId });
      } else if (line) {
        current = result.get(line.trim());
      }
    }
    return result;
  }

  // Downloads missing file contents in one request. Git would otherwise fetch
  // them one at a time, and still does when a server refuses this request.
  prefetch(side, ids) {
    const remote = this.remotes[side];
    if (!remote || !ids.length) return;
    this.try(
      ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--filter=blob:none', '--stdin', remote],
      { input: `${[...new Set(ids)].join('\n')}\n` },
    );
  }

  blob(id) {
    return this.run(['cat-file', 'blob', id], { encoding: 'latin1' });
  }

  diffBlobs(oldId, newId) {
    return this.run(
      ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '-U0', oldId, newId],
      { encoding: 'latin1' },
    );
  }

  isSigned(id) {
    const [header] = this.run(['cat-file', 'commit', id], { encoding: 'latin1' }).split('\n\n', 1);
    return /^gpgsig/m.test(header);
  }
}
