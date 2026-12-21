#!/usr/bin/env node
/**
 * Refuses credentials in the repository. Prints file, line and rule only,
 * never the matched value.
 *
 *   node scripts/secret-scan.js               every tracked file
 *   node scripts/secret-scan.js --staged      lines added in the index (pre-commit)
 *   node scripts/secret-scan.js --diff <ref>  lines added by any commit since <ref> (CI),
 *                                            even if a later commit removed them
 *
 * Exit code 1 when something is found. A line can be allowed with a
 * trailing comment containing "secret-scan:allow" (say why).
 */
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');

const RULES = [
  { id: 'flutterwave-secret-key', re: /FLWSECK(?:_TEST)?-[A-Za-z0-9]{12,}/ },
  { id: 'flutterwave-encryption-key', re: /FLWSECK_TEST[a-f0-9]{12}/ },
  { id: 'flutterwave-public-key', re: /FLWPUBK(?:_TEST)?-[A-Za-z0-9]{12,}/ },
  { id: 'database-url-with-password', re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s/'"]+:[^@\s'"$<{]{3,}@/ },
  { id: 'aws-access-key-id', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { id: 'private-key', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/ },
  { id: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
  { id: 'slack-token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { id: 'stripe-live-key', re: /\b[sr]k_live_[A-Za-z0-9]{16,}/ },
  { id: 'google-service-account', re: /"type"\s*:\s*"service_account"/ },
  // ENV-style assignment of a secret-looking name to a literal value.
  {
    id: 'secret-assignment',
    re: /^\s*(?:export\s+)?[A-Z0-9_]*(?:PASSWORD|SECRET|SECRET_KEY|SECRET_HASH|PRIVATE_KEY|ACCESS_KEY|API_KEY|TOKEN)[A-Z0-9_]*\s*=\s*['"]?([^\s'"#]{8,})/,
    // Placeholders and references are fine.
    unless: /^(?:\$\{?|<|your|change|example|xxx|placeholder|dummy|test|ci\b|local)/i,
  },
];

const SKIP_FILE = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$|\.(png|jpe?g|gif|webp|ico|pdf|woff2?|ttf|zip|gz)$/i;
const ALLOW = /secret-scan:allow/;

/** Findings in one line of text: [{ rule }]. Exported for tests. */
function scanLine(line) {
  if (ALLOW.test(line)) return [];
  const found = [];
  for (const rule of RULES) {
    const m = rule.re.exec(line);
    if (!m) continue;
    if (rule.unless && rule.unless.test(m[1] || '')) continue;
    found.push(rule.id);
  }
  return found;
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

/** Added lines of a unified diff: [{ file, line, text }]. */
function addedLines(diff) {
  const out = [];
  let file = null;
  let lineNo = 0;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++ ')) {
      file = raw.startsWith('+++ b/') ? raw.slice(6) : null;
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(raw);
    if (hunk) {
      lineNo = Number(hunk[1]);
      continue;
    }
    if (!file) continue;
    if (raw.startsWith('+')) out.push({ file, line: lineNo++, text: raw.slice(1) });
    else if (!raw.startsWith('-')) lineNo++;
  }
  return out;
}

function trackedLines() {
  const out = [];
  for (const file of git(['ls-files', '-z']).split('\0').filter(Boolean)) {
    if (SKIP_FILE.test(file) || !fs.existsSync(file)) continue;
    const buf = fs.readFileSync(file);
    if (buf.includes(0)) continue; // binary
    buf.toString('utf8').split('\n').forEach((text, i) => out.push({ file, line: i + 1, text }));
  }
  return out;
}

function main(argv) {
  let lines;
  if (argv[0] === '--staged') lines = addedLines(git(['diff', '--cached', '--unified=0', '--no-color']));
  else if (argv[0] === '--diff') lines = addedLines(git(['log', '-p', '--unified=0', '--no-color', '--format=', `${argv[1]}..HEAD`]));
  else lines = trackedLines();

  let count = 0;
  for (const { file, line, text } of lines) {
    if (SKIP_FILE.test(file)) continue;
    // Committed env files are refused whatever they contain (except examples).
    const envFile = /(^|\/)\.env(\.|$)/.test(file) && !/\.env\.example$/.test(file);
    const rules = envFile ? ['committed-env-file'] : scanLine(text);
    for (const rule of rules) {
      console.error(`${file}:${line}  ${rule}`);
      count++;
    }
  }
  if (count) {
    console.error(`\nsecret-scan: ${count} possible secret(s). Values are not printed.`);
    console.error('Move them to the environment, or mark a false positive with "secret-scan:allow" and a reason.');
    return 1;
  }
  console.log('secret-scan: clean');
  return 0;
}

module.exports = { scanLine, addedLines };
if (require.main === module) process.exit(main(process.argv.slice(2)));
