#!/usr/bin/env node
/**
 * npm "prepare": turns on the repository's git hooks (.githooks: the
 * secret-scan pre-commit hook) for this clone. Never fails the install:
 * outside a git checkout (deploy builds, tarballs), in CI, or without git it
 * does nothing. A hooks path already set (e.g. by another tool) is kept.
 * Opt out with OJALANTA_SKIP_HOOKS=1.
 */
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');

/** git output, or null when git fails or is missing. */
function git(args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

function run() {
  if (process.env.OJALANTA_SKIP_HOOKS || process.env.CI) return 'skipped';
  if (!fs.existsSync(path.join(root, '.githooks', 'pre-commit'))) return 'no hooks';
  const top = git(['rev-parse', '--show-toplevel']);
  // Only this repository's own checkout, not a parent repo it sits inside.
  if (!top || fs.realpathSync(top) !== fs.realpathSync(root)) return 'not a git checkout';
  if (git(['config', '--get', 'core.hooksPath'])) return 'already set';
  return git(['config', 'core.hooksPath', '.githooks']) === null ? 'failed' : 'enabled';
}

const result = run();
if (result === 'enabled') console.log('git hooks: enabled (.githooks: secret scan before each commit)');
