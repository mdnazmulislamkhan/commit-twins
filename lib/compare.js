const NONE = /^0+$/;
const SUBMODULE = '160000';
const BINARY_NAME = /\.(woff2?|ttf|otf|eot|png|jpe?g|gif|ico|webp)$/i;

const authorKey = (commit) => `${commit.email.toLowerCase()} ${commit.time}`;

// Line endings are dropped: the rewrites seen in practice convert whole files to
// CRLF, which would bury the one line that matters.
function splitLines(text) {
  const lines = text.split('\n').map((line) => line.replace(/\r$/, ''));
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

// Lines a change adds and removes. Null when git treats the content as binary.
function lineChanges(repo, change) {
  if ([change.oldMode, change.newMode].includes(SUBMODULE)) return null;
  const { oldId, newId } = change;
  if (oldId === newId) return { added: [], removed: [] };
  if (NONE.test(oldId) || NONE.test(newId)) {
    const text = repo.blob(NONE.test(oldId) ? newId : oldId);
    if (text.includes('\0')) return null;
    const lines = splitLines(text);
    return NONE.test(oldId) ? { added: lines, removed: [] } : { added: [], removed: lines };
  }
  const diff = repo.diffBlobs(oldId, newId);
  const body = diff.indexOf('\n@@');
  if (body === -1) return null;
  const lines = splitLines(diff.slice(body + 1));
  const starting = (sign) => lines.filter((line) => line.startsWith(sign)).map((line) => line.slice(1));
  const added = starting('+');
  const removed = starting('-');
  return { added: without(added, removed), removed: without(removed, added) };
}

function without(lines, known) {
  const left = new Map();
  for (const line of known) left.set(line, (left.get(line) ?? 0) + 1);
  return lines.filter((line) => {
    const count = left.get(line) ?? 0;
    if (count) left.set(line, count - 1);
    return !count;
  });
}

function notesFor(repo, path, change, added) {
  const notes = [];
  if (NONE.test(change.newId) || change.newMode === SUBMODULE) return notes;
  if (/(^|\/)\.vscode\/tasks\.json"?$/.test(path) && /"runOn"\s*:\s*"folderOpen"/.test(added.join('\n'))) {
    notes.push('runs a command when the folder is opened in VS Code');
  }
  if (BINARY_NAME.test(path) && !repo.blob(change.newId).includes('\0')) {
    notes.push('has a font or image name but contains plain text');
  }
  const hidden = added.map((line) => line.match(/[ \t]{100,}(?=\S)/)).find(Boolean);
  if (hidden) notes.push(`has text pushed off-screen behind ${hidden[0].length} spaces or tabs`);
  return notes;
}

const isSame = (original, copy) => Boolean(original && copy)
  && original.oldId === copy.oldId && original.newId === copy.newId && original.newMode === copy.newMode;

function compareFile(repo, path, original, copy) {
  if (isSame(original, copy)) return null;
  if (!copy) return { path, kind: 'missing', isNew: false, added: [], removed: [], notes: [] };

  const theirs = lineChanges(repo, copy);
  const ours = original ? lineChanges(repo, original) : { added: [], removed: [] };
  let added = theirs?.added ?? [];
  let removed = theirs?.removed ?? [];
  if (theirs && ours) {
    added = without(theirs.added, ours.added);
    removed = without(theirs.removed, ours.removed);
    const nothingMissing = !original
      || (theirs.added.length === ours.added.length && theirs.removed.length === ours.removed.length);
    if (original && !added.length && !removed.length && nothingMissing && original.newMode === copy.newMode) return null;
  }
  const notes = notesFor(repo, path, copy, added);
  if (original && original.newMode !== copy.newMode) {
    notes.push(`has file mode ${copy.newMode}, the original has ${original.newMode}`);
  }
  if (!original && theirs && !added.length && !removed.length && copy.oldMode === copy.newMode) {
    notes.push('only line endings or line order changed');
  }
  return {
    path, kind: original ? 'different' : 'extra', isNew: NONE.test(copy.oldId), binary: !theirs, added, removed, notes,
  };
}

function compareChanges(repo, original, copy) {
  const paths = new Set([...copy.keys(), ...original.keys()]);
  return [...paths].map((path) => compareFile(repo, path, original.get(path), copy.get(path))).filter(Boolean);
}

const goesBeyondOriginal = ({ kind, binary, added, removed, notes }) => kind === 'extra'
  || (kind === 'different' && (binary || added.length + removed.length + notes.length > 0));

function blobsToCompare(own, other) {
  return [...own].filter(([path, change]) => !isSame(change, other.get(path)))
    .flatMap(([, { oldId, newId, oldMode, newMode }]) => [oldMode === SUBMODULE || oldId, newMode === SUBMODULE || newId])
    .filter((id) => typeof id === 'string' && !NONE.test(id));
}

// Finds commits reachable only from `suspect` that carry the author and author
// date of a commit reachable from `trusted`, and compares what the two change.
export function findTwins(repo, trusted, suspect) {
  const onlySuspect = repo.commits(suspect, trusted);
  if (!onlySuspect.length) return { altered: [], reduced: 0, replayed: 0, unmatched: 0 };

  const wanted = new Set(onlySuspect.map(authorKey));
  const originals = new Map();
  for (const commit of repo.commits(trusted)) {
    const key = authorKey(commit);
    if (!wanted.has(key)) continue;
    if (!originals.has(key)) originals.set(key, []);
    originals.get(key).push(commit);
  }

  const copies = onlySuspect.filter((commit) => originals.has(authorKey(commit)));
  const changes = repo.changes([...copies, ...[...originals.values()].flat()]);
  const pairs = copies.map((copy) => ({
    copy,
    candidates: originals.get(authorKey(copy)).filter((original) => original.subject === copy.subject
      || [...changes.get(original.id).keys()].some((path) => changes.get(copy.id).has(path))),
  })).filter(({ candidates }) => candidates.length);
  const needed = (own, other) => pairs.flatMap((pair) => pair.candidates.flatMap((original) => {
    const sides = { original: changes.get(original.id), copy: changes.get(pair.copy.id) };
    return blobsToCompare(sides[own], sides[other]);
  }));
  repo.prefetch('trusted', needed('original', 'copy'));
  repo.prefetch('suspect', needed('copy', 'original'));

  const altered = [];
  let reduced = 0;
  let replayed = 0;
  for (const { copy, candidates } of pairs) {
    const best = candidates
      .map((original) => (
        { original, copy, files: compareChanges(repo, changes.get(original.id), changes.get(copy.id)) }))
      .reduce((a, b) => (b.files.length < a.files.length ? b : a));
    if (best.files.some(goesBeyondOriginal)) {
      best.original.signed = repo.isSigned(best.original.id);
      copy.signed = repo.isSigned(copy.id);
      altered.push(best);
    } else if (best.files.length) {
      reduced += 1;
    } else {
      replayed += 1;
    }
  }
  return { altered, reduced, replayed, unmatched: onlySuspect.length - pairs.length };
}
