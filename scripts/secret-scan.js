#!/usr/bin/env node
/**
 * Refuses credentials in the repository. Prints file, line and rule only,
 * never the matched value.
 *
 *   node scripts/secret-scan.js               every tracked file
 *   node scripts/secret-scan.js --staged      lines added in the index (pre-commit)
 *   node scripts/secret-scan.js --diff <ref>  lines added by any commit since <ref> (CI),
 *                                            even if a later commit removed them
 *   node scripts/secret-scan.js --history     lines added by every commit on every ref
 *                                            (audit; reports counts per rule, no lines)
 *   node scripts/secret-scan.js --help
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
  // JWT-shaped values (header.payload.signature), e.g. Supabase anon or
  // service-role keys, or a pasted session token.
  { id: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  // JS/TS/JSON object literal or assignment of a secret-looking name to a
  // quoted literal (object key, JSON key or assignment).
  {
    id: 'secret-literal',
    re: /(?:^|[^A-Za-z0-9_])["']?[A-Za-z0-9_]*(?:password|passwd|secret|api_?key|private_?key|access_?key|auth_?token|access_?token|client_?secret)["']?\s*[:=]\s*(['"`])([^'"`\s]{8,})\1/i,
    group: 2,
    // Placeholders, references, and words/field names (no digit or symbol
    // other than separators) are fine.
    unless: /^(?:\$\{?|<|your|change|example|xxx|placeholder|dummy|redacted|\*{3})|^[A-Za-z_.\-]+$/i,
    // Test files use throwaway passwords for test users.
    skipFile: /(^|\/)(test|tests|__tests__)\/|\.(spec|int-spec|e2e-spec|test)\.[jt]sx?$/,
  },
  // ENV-style assignment of a secret-looking name to a literal value.
  {
    id: 'secret-assignment',
    re: /^\s*(?:export\s+)?[A-Z0-9_]*(?:PASSWORD|SECRET|SECRET_KEY|SECRET_HASH|PRIVATE_KEY|ACCESS_KEY|API_KEY|TOKEN)[A-Z0-9_]*\s*=\s*['"]?([^\s'"#]{8,})/,
    // Placeholders and references are fine.
    unless: /^(?:\$\{?|<|your|change|example|xxx|placeholder|dummy|test|ci\b|local)/i,
  },
];

// The vendored Scalar bundle is a third-party build (see its README): its
// translated labels ("password", "API key" in other languages) look like
// secret literals, and a minified file can't carry allow comments.
const SKIP_FILE =
  /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$|\.(png|jpe?g|gif|webp|ico|pdf|woff2?|ttf|zip|gz)$|(^|\/)public\/developers\/vendor\/scalar\/standalone\.js$/i;
const ALLOW = /secret-scan:allow/;

/** Findings in one line of text (of `file`, when known): rule ids. Exported for tests. */
function scanLine(line, file) {
  if (ALLOW.test(line)) return [];
  const found = [];
  for (const rule of RULES) {
    if (rule.skipFile && file && rule.skipFile.test(file)) continue;
    const m = rule.re.exec(line);
    if (!m) continue;
    if (rule.unless && rule.unless.test(m[rule.group || 1] || '')) continue;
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

const USAGE = `Usage: node scripts/secret-scan.js [--staged | --diff <ref> | --history | --help]
  (none)        every tracked file in the working tree
  --staged      lines added in the index (the pre-commit hook)
  --diff <ref>  lines added by any commit in <ref>..HEAD (CI)
  --history     lines added by any commit reachable from any ref; prints
                counts per rule and the number of files, never lines or values
Values are never printed. Exit code 1 when something is found.`;

/** Rule ids for one line of one file. */
function findings(file, text) {
  if (SKIP_FILE.test(file)) return [];
  // Committed env files are refused whatever they contain (except examples).
  const envFile = /(^|\/)\.env(\.|$)/.test(file) && !/\.env\.example$/.test(file);
  return envFile ? ['committed-env-file'] : scanLine(text, file);
}

function main(argv) {
  if (argv[0] === '--help' || argv[0] === '-h') {
    console.log(USAGE);
    return 0;
  }
  if (argv[0] === '--history') {
    const lines = addedLines(git(['log', '--all', '-p', '--unified=0', '--no-color', '--no-renames', '--format=']));
    const perRule = {};
    const files = new Set();
    for (const { file, text } of lines) {
      for (const rule of findings(file, text)) {
        perRule[rule] = (perRule[rule] || 0) + 1;
        files.add(file);
      }
    }
    const total = Object.values(perRule).reduce((a, b) => a + b, 0);
    for (const [rule, n] of Object.entries(perRule)) console.error(`${rule}: ${n}`);
    console.error(`secret-scan --history: ${total} added line(s) in ${files.size} file(s) over ${lines.length} added lines. Values are not printed.`);
    return total ? 1 : 0;
  }
  let lines;
  if (argv[0] === '--staged') lines = addedLines(git(['diff', '--cached', '--unified=0', '--no-color']));
  else if (argv[0] === '--diff') lines = addedLines(git(['log', '-p', '--unified=0', '--no-color', '--format=', `${argv[1]}..HEAD`]));
  else if (argv.length) {
    console.error(USAGE);
    return 2;
  } else lines = trackedLines();

  let count = 0;
  for (const { file, line, text } of lines) {
    for (const rule of findings(file, text)) {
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
