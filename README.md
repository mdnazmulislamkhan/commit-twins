# commit-twins

A rewritten commit can keep the author, date and message of the original, so `git log` looks normal while the code has changed. `commit-twins` pairs such a copy with its original and lists what the copy added.

Malware that spreads through stolen GitHub logins hides this way. It amends the latest commit, adds a loader and force-pushes. People have found the result [in nine forks of one popular project](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill/issues/614), [in a teammate's repository](https://github.com/mh-mubashir/multi-modal-retrieval-system-SemArt/issues/2), [on 102 branches of one organization](https://github.com/AlphaPhone/alpha/issues/658) and [across a whole personal account](https://github.com/engrmarkk/Academia-API/issues/1).

## Install

You need Node.js 20 or newer and git 2.29 or newer. There are no other dependencies.

```
npm install -g github:mdnazmulislamkhan/commit-twins
```

## Use

Before you use a fork, compare it with the project it came from:

```
$ commit-twins nextlevelbuilder/ui-ux-pro-max-skill OWNER/ui-ux-pro-max-skill
ALTERED  fix: bump skill.json version to 2.13.0 (#438)
  author    AUTHOR, 2026-08-06T01:29:01.000Z
  original  abb7f2fd5a08  committed by GitHub, signed
  copy      055a7a5a19fa  committed by AUTHOR, not signed
  seen in   main
  + cli/init  (new file, +33 -0 lines, not touched by the original)
      has text pushed off-screen behind 774 spaces or tabs
  + gallery/postcss.config.js  (+1 -1 lines, not touched by the original)
      has text pushed off-screen behind 266 spaces or tabs
      > }; [266 spaces] var z = '-4819-2';(function(aUxtQdz_qMQwF_rwxNh,ovUTIAge_nHESnhggKR){var Mn$fchQxc$Q... (33934 characters)
  + cli/package.json  (+2 -2 lines, not touched by the original)
      > "build": "node init && node scripts/build.mjs",
      > "dev": "node init && bun run src/index.ts",
```

This is output from one of the forks in the first issue, with the names replaced and eight files left out.

Check the force pushes GitHub has recorded for a repository. This works even if you have no old clone. Set `GITHUB_TOKEN` to raise the API rate limit. For a private repository, git also needs its own access to it.

```
commit-twins --github owner/name
```

Inside a clone, run it with no arguments after `git fetch` prints `forced update`. It goes through every rewrite of a remote branch that the clone still remembers. You can also name two revisions:

```
commit-twins
commit-twins OLD_COMMIT origin/main
```

`--json` prints everything for scripts. The exit code is 0 when no altered copy was found, 1 when there is one and 2 when the check could not run.

When a copy is bad, the `original` line has the commit id to restore.

## How it works

Two commits are a pair when they have the same author email and author date, and either the same message or a file in common. Each one is compared with its own first parent, so a plain rebase shows up as "replayed unchanged". If one old commit was altered and fifty were replayed on top of it, only the altered one is listed.

Remote repositories are fetched into a temporary bare repository. Their files are never checked out or run.

## Similar tools

- [`git range-diff`](https://git-scm.com/docs/git-range-diff) pairs commits by how similar their patches are. A small commit with a big payload is no longer similar: for the fork above it lists an unrelated removed commit and added commit.
- [meSingh/polinrider-scanner](https://github.com/meSingh/polinrider-scanner), [jaym2026/polinrider-scanner](https://github.com/jaym2026/polinrider-scanner) and [Improwised/polinrider-scanner](https://github.com/Improwised/polinrider-scanner) look for the known traces of one malware family. Use one of them to check and clean an infected machine or account. `commit-twins` knows nothing about malware families, so it also works on a payload nobody has seen before, but it needs an original to compare with.

## Limits

- An altered copy is not proof of an attack. Your own `git commit --amend` looks the same, and so do backports: comparing Django's `main` with `stable/5.2.x` lists 36 of them.
- A commit whose author email or date was changed too has no pair. It is counted under "new with no original".
- A copy that only leaves out part of the original is counted, but not listed and does not change the exit code.
- "Signed" means the commit carries a signature. The signature is not verified.
- `--github` reads the latest 100 force pushes. GitHub may have deleted old commits, and those pushes are listed as not checked.
- Large comparisons take time. The Django one took about a minute.

## Tests

```
npm test
```

## License

MIT
