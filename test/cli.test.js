import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Repo } from '../lib/git.js';
import { githubForcePushes } from '../lib/sources.js';
import { cli, makeRepo } from './helpers.js';

function forgedPair(t) {
  const repo = makeRepo(t);
  repo.commit('one', { one: '1\n' });
  const before = repo.commit('two', { two: '2\n' });
  const after = repo.amend({ evil: 'evil\n' });
  return { repo, before, after };
}

test('two revisions: exit 1 when altered, 0 when not', (t) => {
  const { repo, before, after } = forgedPair(t);
  const bad = cli([before, after], repo.dir);
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /ALTERED {2}two[\s\S]*\+ evil/);
  assert.equal(cli([after, after], repo.dir).status, 0);
});

test('two repositories are compared branch by branch and never checked out', (t) => {
  const { repo, before } = forgedPair(t);
  const upstream = makeRepo(t);
  upstream.git(['fetch', '--quiet', repo.dir, before]);
  upstream.git(['reset', '--quiet', '--hard', before]);
  const { status, stdout } = cli(['--json', upstream.dir, repo.dir], upstream.dir);
  const result = JSON.parse(stdout);
  assert.equal(status, 1);
  assert.deepEqual(result.altered[0].seenIn, ['main']);
  assert.deepEqual(result.altered[0].files.map(({ path }) => path), ['evil']);
  assert.equal(existsSync(join(upstream.dir, 'evil')), false);
});

test('without arguments the clone reports a branch that was force-pushed since the last fetch', (t) => {
  const { repo, before, after } = forgedPair(t);
  repo.git(['reset', '--quiet', '--hard', before]);
  const clone = makeRepo(t);
  clone.git(['remote', 'add', 'origin', repo.dir]);
  clone.git(['fetch', '--quiet', 'origin']);
  assert.equal(cli([], clone.dir).status, 0);
  repo.git(['reset', '--quiet', '--hard', after]);
  clone.git(['fetch', '--quiet', 'origin']);
  const { status, stdout } = cli([], clone.dir);
  assert.equal(status, 1);
  assert.match(stdout, /seen in {3}origin\/main, fetched \d{4}-/);
});

test('control characters from the repository do not reach the terminal', (t) => {
  const repo = makeRepo(t);
  repo.commit('one', { one: '1\n' });
  const before = repo.commit('two \u001b[2J\u202e', { two: '2\n' });
  const { stdout } = cli([before, repo.amend({ three: '3\n' })], repo.dir);
  assert.match(stdout, /ALTERED {2}two \?\[2J\?/);
});

test('mistakes are explained and exit with 2', (t) => {
  const { repo, before } = forgedPair(t);
  for (const [args, message] of [
    [['one'], /trusted and a suspect/],
    [['--nope'], /Unknown option/],
    [['--github', 'nope'], /owner\/name/],
    [[before, 'not a repo'], /not one of each/],
    [['nope', 'nope'], /not a revision/],
  ]) {
    const { status, stderr } = cli(args, repo.dir);
    assert.equal(status, 2, args.join(' '));
    assert.match(stderr, message);
  }
});

test('GitHub force pushes are fetched by commit id, and lost commits are listed', async (t) => {
  const { repo, before, after } = forgedPair(t);
  repo.git(['config', 'uploadpack.allowAnySHA1InWant', 'true']);
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  const push = { ref: 'refs/heads/main', timestamp: '2026-11-26T14:27:36Z', actor: { login: 'ann' } };
  globalThis.fetch = async () => Response.json([
    { ...push, before, after },
    { ...push, before: 'f'.repeat(40), after },
  ]);
  const realRun = Repo.prototype.run;
  t.mock.method(Repo.prototype, 'run', function run(args, options) {
    const local = args.map((arg) => (arg === 'https://github.com/ann/demo.git' ? repo.dir : arg));
    return realRun.call(this, local, options);
  });
  const source = await githubForcePushes('ann/demo');
  source.repo.dispose();
  assert.deepEqual(source.comparisons.map(({ trusted, suspect }) => [trusted[0], suspect[0]]), [[before, after]]);
  assert.match(source.skipped[0], /force-pushed 2026-11-26T14:27:36Z by ann/);
});
