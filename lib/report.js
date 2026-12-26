const FILES_SHOWN = 12;
const LINES_SHOWN = 3;
const LINE_WIDTH = 100;
const SIGNS = { extra: '+', different: '~', missing: '-' };

// Commit messages and file names come from the repository under suspicion.
const clean = (text) => text.replace(/[\p{Cc}\p{Cf}]/gu, '?');

function trimLine(line) {
  const text = clean(line.replace(/\t/g, ' ').replace(/ {8,}/g, (run) => ` [${run.length} spaces] `).trim());
  return text.length > LINE_WIDTH ? `${text.slice(0, LINE_WIDTH)}... (${line.length} characters)` : text;
}

function describeFile({ path, kind, isNew, binary, added, removed, notes }) {
  if (kind === 'missing') return [`  - ${clean(path)}  (changed by the original only)`];
  const details = [
    isNew && 'new file',
    binary ? 'binary' : `+${added.length} -${removed.length} lines`,
    kind === 'extra' && 'not touched by the original',
  ].filter(Boolean).join(', ');
  const lines = [`  ${SIGNS[kind]} ${clean(path)}  (${details})`];
  lines.push(...notes.map((note) => `      ${note}`));
  if (!isNew) lines.push(...added.slice(0, LINES_SHOWN).map((line) => `      > ${trimLine(line)}`));
  return lines;
}

function describeSide(commit) {
  const parents = commit.parents.length > 1 ? `, merge of ${commit.parents.length} parents` : '';
  return `${commit.id.slice(0, 12)}  committed by ${clean(commit.committer)}, ${commit.signed ? 'signed' : 'not signed'}${parents}`;
}

function describeTwin({ original, copy, files, labels }) {
  const lines = [
    `ALTERED  ${clean(copy.subject)}`,
    `  author    ${clean(copy.author)}, ${new Date(copy.time * 1000).toISOString()}`,
    `  original  ${describeSide(original)}`,
    `  copy      ${describeSide(copy)}`,
    ...labels.map((label) => `  seen in   ${clean(label)}`),
  ];
  if (original.subject !== copy.subject) lines.push(`  the original message was: ${clean(original.subject)}`);
  const withNotesFirst = [...files].sort((a, b) => (b.notes.length > 0) - (a.notes.length > 0));
  lines.push(...withNotesFirst.slice(0, FILES_SHOWN).flatMap(describeFile));
  if (files.length > FILES_SHOWN) lines.push(`  and ${files.length - FILES_SHOWN} more files (use --json for all)`);
  return lines.join('\n');
}

export function toText({ altered, comparisons, reduced, replayed, unmatched, skipped }) {
  const blocks = altered.map(describeTwin);
  blocks.push([
    `${comparisons} comparison${comparisons === 1 ? '' : 's'}: ${altered.length} altered ${altered.length === 1 ? 'copy' : 'copies'}, `
      + `${reduced} with only part of the original, ${replayed} replayed unchanged, ${unmatched} new with no original`,
    ...skipped.map((reason) => `not checked: ${clean(reason)}`),
  ].join('\n'));
  return blocks.join('\n\n');
}

export function toJson({ altered, ...totals }) {
  const side = ({ id, committer, signed, parents, subject }) => ({ id, committer, signed, parents, subject });
  return JSON.stringify({
    ...totals,
    altered: altered.map(({ original, copy, files, labels }) => ({
      author: copy.author,
      authorDate: new Date(copy.time * 1000).toISOString(),
      original: side(original),
      copy: side(copy),
      seenIn: labels,
      files: files.map(({ added, removed, ...file }) => (
        { ...file, added: added.length, removed: removed.length })),
    })),
  }, null, 2);
}
