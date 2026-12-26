import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../bin/commit-twins.js', import.meta.url));

export function makeRepo(t) {
  const dir = mkdtempSync(join(tmpdir(), 'commit-twins-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let clock = 1_760_000_000;
  const git = (args, env = {}) => execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', ...env },
  }).trim();
  const write = (files) => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    git(['add', '-A']);
  };
  git(['init', '--quiet', '-b', 'main']);
  git(['config', 'user.name', 'Ann']);
  git(['config', 'user.email', 'ann@example.com']);
  git(['config', 'commit.gpgsign', 'false']);
  git(['config', 'core.autocrlf', 'false']);
  return {
    dir,
    git,
    commit(subject, files, time) {
      clock += 60;
      write(files);
      const date = `${time ?? clock} +0000`;
      git(['commit', '--quiet', '--allow-empty', '-m', subject], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
      return git(['rev-parse', 'HEAD']);
    },
    amend(files) {
      write(files);
      git(['commit', '--quiet', '--amend', '--no-edit']);
      return git(['rev-parse', 'HEAD']);
    },
  };
}

export function cli(args, cwd) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
  return { status, stdout, stderr };
}
