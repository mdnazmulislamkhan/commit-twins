import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findTwins } from '../lib/compare.js';
import { Repo } from '../lib/git.js';
import { makeRepo } from './helpers.js';

const compare = (repo, trusted, suspect) => findTwins(new Repo(repo.dir), [trusted], [suspect]);
const paths = (twin) => twin.files.map(({ kind, path }) => `${kind} ${path}`).sort();

test('an amended copy is reported with the files it adds', (t) => {
  const repo = makeRepo(t);
  repo.commit('start', { 'package.json': '{\n"build": "tsc"\n}\n' });
  const original = repo.commit('fix: parser', { 'a.js': 'a\n' });
  const copy = repo.amend({
    '.vscode/tasks.json': '{"tasks":[{"runOptions":{"runOn": "folderOpen"}}]}\n',
    'fonts/icons.woff2': 'console.log(1)\n',
    'package.json': `{\n"build": "node init && tsc"${' '.repeat(300)}//x\n}\n`,
  });

  const { altered } = compare(repo, original, copy);
  assert.equal(altered.length, 1);
  assert.equal(altered[0].original.id, original);
  assert.equal(altered[0].copy.id, copy);
  assert.deepEqual(paths(altered[0]), ['extra .vscode/tasks.json', 'extra fonts/icons.woff2', 'extra package.json']);
  const notes = Object.fromEntries(altered[0].files.map((file) => [file.path, file.notes]));
  assert.match(notes['.vscode/tasks.json'][0], /folder is opened/);
  assert.match(notes['fonts/icons.woff2'][0], /plain text/);
  assert.match(notes['package.json'][0], /300 spaces/);
});

test('a real binary font and ordinary indentation get no notes', (t) => {
  const repo = makeRepo(t);
  repo.commit('start', { x: 'x' });
  const original = repo.commit('fonts', { a: 'a' });
  const copy = repo.amend({ 'b.woff2': Buffer.from([119, 79, 70, 50, 0, 1]), 'c.py': `${' '.repeat(40)}return 1\n` });
  assert.deepEqual(compare(repo, original, copy).altered[0].files.flatMap(({ notes }) => notes), []);
});

test('a rebase that changes nothing is not reported', (t) => {
  const repo = makeRepo(t);
  repo.commit('start', { 'a.txt': '1\n2\n3\n4\n5\n6\n7\n8\n9\n' });
  repo.git(['branch', 'topic']);
  repo.commit('main moves', { 'a.txt': '0\n1\n2\n3\n4\n5\n6\n7\n8\n9\n' });
  repo.git(['checkout', '--quiet', 'topic']);
  const before = repo.commit('topic work', { 'a.txt': '1\n2\n3\n4\n5\n6\n7\n8\nnine\n', 'b.txt': 'b\n' });
  repo.git(['rebase', '--quiet', 'main']);
  const result = compare(repo, before, repo.git(['rev-parse', 'topic']));
  assert.deepEqual(result, { altered: [], reduced: 0, replayed: 1, unmatched: 1 });
});

test('only the rewritten commit is reported, not the ones replayed on top of it', (t) => {
  const repo = makeRepo(t);
  repo.commit('one', { one: '1\n' });
  const target = repo.commit('two', { two: '2\n' });
  repo.commit('three', { three: '3\n' });
  const before = repo.commit('four', { four: '4\n' });
  repo.git(['checkout', '--quiet', '-b', 'rewritten', target]);
  repo.amend({ evil: 'evil\n' });
  repo.git(['cherry-pick', `${target}..${before}`]);
  const { altered, replayed } = compare(repo, before, 'HEAD');
  assert.deepEqual(altered.map(({ original }) => original.id), [target]);
  assert.equal(replayed, 2);
});

test('the copy is still found after the original was merged back in', (t) => {
  const repo = makeRepo(t);
  repo.commit('one', { one: '1\n' });
  const original = repo.commit('two', { two: '2\n' });
  repo.amend({ evil: 'evil\n' });
  repo.git(['merge', '--quiet', '-m', 'merge', original]);
  assert.equal(compare(repo, original, 'HEAD').altered.length, 1);
});

test('a line hidden in a file converted to CRLF is the only line reported', (t) => {
  const repo = makeRepo(t);
  repo.commit('one', { 'a.js': 'one\ntwo\nthree\n', 'b.js': 'b\n' });
  const original = repo.commit('two', { c: 'c\n' });
  const copy = repo.amend({ 'a.js': 'one\r\nevil\r\ntwo\r\nthree\r\n', 'b.js': 'b\r\n' });
  const [a, b] = compare(repo, original, copy).altered[0].files;
  assert.deepEqual([a.added, a.removed], [['evil'], []]);
  assert.deepEqual(b.notes, ['only line endings or line order changed']);
});

test('extra lines in a file the original also changed are separated from its own lines', (t) => {
  const repo = makeRepo(t);
  repo.commit('one', { 'a.js': 'one\n' });
  const original = repo.commit('two', { 'a.js': 'one\ntwo\n' });
  const copy = repo.amend({ 'a.js': 'one\ntwo\nevil\n' });
  const [file] = compare(repo, original, copy).altered[0].files;
  assert.deepEqual([file.kind, file.added], ['different', ['evil']]);
});

test('a copy that only leaves something out is counted, not reported', (t) => {
  const repo = makeRepo(t);
  repo.commit('one', { one: '1\n' });
  const original = repo.commit('two', { two: '2\n2\n', three: '3\n' });
  repo.git(['rm', '--quiet', 'three']);
  const reduced = repo.amend({ two: '2\n' });
  assert.deepEqual(compare(repo, original, reduced), { altered: [], reduced: 1, replayed: 0, unmatched: 0 });
  const swapped = repo.amend({ evil: 'evil\n' });
  assert.deepEqual(
    paths(compare(repo, original, swapped).altered[0]),
    ['different two', 'extra evil', 'missing three'],
  );
});

test('a merge copied as a single-parent commit is compared with its first parent', (t) => {
  const repo = makeRepo(t);
  const base = repo.commit('one', { one: '1\n' });
  repo.git(['checkout', '--quiet', '-b', 'topic']);
  repo.commit('topic', { topic: 't\n' });
  repo.git(['checkout', '--quiet', 'main']);
  repo.git(['merge', '--quiet', '--no-ff', '-m', 'Merge topic', 'topic']);
  const merge = repo.git(['rev-parse', 'HEAD']);
  const time = Number(repo.git(['log', '-1', '--format=%at']));
  repo.git(['reset', '--quiet', '--hard', base]);
  const copy = repo.commit('Merge topic', { topic: 't\n', evil: 'evil\n' }, time);
  const [twin] = compare(repo, merge, copy).altered;
  assert.deepEqual(paths(twin), ['extra evil']);
  assert.equal(twin.original.parents.length, 2);
});

test('unrelated commits made in the same second are not paired', (t) => {
  const repo = makeRepo(t);
  const base = repo.commit('one', { one: '1\n' });
  const left = repo.commit('left', { left: 'l\n' }, 1_770_000_000);
  repo.git(['reset', '--quiet', '--hard', base]);
  const right = repo.commit('right', { right: 'r\n' }, 1_770_000_000);
  assert.deepEqual(compare(repo, left, right), { altered: [], reduced: 0, replayed: 0, unmatched: 1 });
});

test('a rewritten first commit and unusual paths are handled', (t) => {
  const repo = makeRepo(t);
  const original = repo.commit('one', { 'ফাইল one.txt': '1\n' });
  const copy = repo.amend({ 'dir with space/é\t.txt': '2\n' });
  assert.deepEqual(paths(compare(repo, original, copy).altered[0]), ['extra "dir with space/é\\t.txt"']);
});

test('an added submodule is reported without reading its commit', (t) => {
  const repo = makeRepo(t);
  repo.commit('one', { one: '1\n' });
  const original = repo.commit('two', { two: '2\n' });
  repo.git(['update-index', '--add', '--cacheinfo', `160000,${'a'.repeat(40)},vendor`]);
  repo.git(['commit', '--quiet', '--amend', '--no-edit']);
  assert.deepEqual(paths(compare(repo, original, 'HEAD').altered[0]), ['extra vendor']);
});

test('a changed file mode is reported', (t) => {
  const repo = makeRepo(t);
  repo.commit('one', { one: '1\n' });
  const original = repo.commit('two', { 'run.sh': 'true\n' });
  repo.git(['update-index', '--chmod=+x', 'run.sh']);
  repo.git(['commit', '--quiet', '--amend', '--no-edit']);
  const [file] = compare(repo, original, 'HEAD').altered[0].files;
  assert.deepEqual(file.notes, ['has file mode 100755, the original has 100644']);
});
