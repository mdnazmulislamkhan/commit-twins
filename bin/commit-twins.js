#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { findTwins } from '../lib/compare.js';
import { toJson, toText } from '../lib/report.js';
import { githubForcePushes, localRewrites, twoSides, UsageError } from '../lib/sources.js';

const HELP = `Find commits that were rewritten but still look like the original.

  commit-twins                      check every history rewrite recorded in this clone
  commit-twins --github owner/name  check the force pushes GitHub recorded for a repository
  commit-twins <trusted> <suspect>  compare two repositories (owner/name, URL or folder)
                                    or two revisions of this clone

  --json   print the full result as JSON
  --help   show this text

Exit code: 0 no altered copies, 1 altered copies found, 2 the check could not run.`;

function readArguments() {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { github: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
    });
    if (![0, 2].includes(positionals.length) || (values.github !== undefined && positionals.length)) {
      throw new UsageError('give a trusted and a suspect side, or --github owner/name, or nothing');
    }
    return { ...values, sides: positionals };
  } catch (error) {
    throw new UsageError(error.message);
  }
}

function check({ repo, comparisons, skipped }) {
  const byCopy = new Map();
  const totals = { comparisons: comparisons.length, reduced: 0, replayed: 0, unmatched: 0, skipped };
  for (const { label, trusted, suspect } of comparisons) {
    const { altered, reduced, replayed, unmatched } = findTwins(repo, trusted, suspect);
    totals.reduced += reduced;
    totals.replayed += replayed;
    totals.unmatched += unmatched;
    for (const twin of altered) {
      const key = `${twin.original.id} ${twin.copy.id}`;
      if (!byCopy.has(key)) byCopy.set(key, { ...twin, labels: [] });
      byCopy.get(key).labels.push(label);
    }
  }
  return { ...totals, altered: [...byCopy.values()] };
}

async function main() {
  const options = readArguments();
  if (options.help) {
    console.log(HELP);
    return 0;
  }
  let source;
  if (options.github !== undefined) source = await githubForcePushes(options.github);
  else if (options.sides.length) source = twoSides(...options.sides, process.cwd());
  else source = localRewrites(process.cwd());

  try {
    const result = check(source);
    console.log(options.json ? toJson(result) : toText(result));
    return result.altered.length ? 1 : 0;
  } finally {
    source.repo.dispose?.();
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(`commit-twins: ${error.message}`);
  if (error instanceof UsageError) console.error('Run commit-twins --help for usage.');
  process.exitCode = 2;
}
