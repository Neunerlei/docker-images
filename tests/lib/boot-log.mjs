// Boot log collection and the warning set (04-03-contracts.md "The warning set").
//
// bootLog(handle) returns what the two pipes of startDetached() collected — the
// streams stay separate; docker logs merges them and is never used.
//
// The warning set classifies a boot-log line as a warning line by one rule: the
// line contains one of the literal markers Warning, WARNING, Error, ERROR or
// deprecated, matched as a whole word with ASCII word boundaries. A substring
// match would misclassify the variable export lines of the boot log (a name
// like NGINX_ERROR_ROOT or a value like "E_ALL & ~E_DEPRECATED" contain the
// markers as substrings). Both streams are classified; a classified line keeps
// its stream. The bracketed severities of nginx ([error], [emerg], [warn]) are
// not classified by the warning set.
//
// assertWarningSet(log, phrases) asserts a bijection between the classified
// lines and the expected phrases: every classified line contains exactly one
// expected phrase, and every expected phrase matches exactly one classified
// line. Phrases are stable literal substrings, never complete lines and never
// regular expressions.
//
// Observation mode (phase 4, the compare mode's warning report): when the
// environment variable NL_TEST_OBSERVED_WARNINGS names a file, every line this
// module classifies — through warningLines(), including the calls
// assertWarningSet() makes internally — is recorded in a module-level list,
// and the recorded lines are appended to that file at process exit, one JSON
// object per line: { stream, line }. The runner sets the variable per contract
// file and stores the lines in its --report entries as observedWarnings; the
// compare mode reads them from there, so the warning report classifies lines
// identically to the contract assertions. Without the variable nothing is
// recorded and nothing is written: a contract file run directly with
// `node --test` behaves exactly as before. Exact duplicates are recorded once
// — a line classified repeatedly (a direct warningLines() call and an
// assertWarningSet() call on the same log) is one observation, not two.
//
// Stable surface (01-01-contracts-and-stability.md): this module exports
// exactly bootLog(handle), warningLines(log) and assertWarningSet(log, phrases).

import { AssertionError } from 'node:assert/strict';
import fs from 'node:fs';

// JavaScript \w is exactly [A-Za-z0-9_], so \b is the ASCII word boundary.
const MARKER_PATTERN = /\b(?:Warning|WARNING|Error|ERROR|deprecated)\b/;

// The observation target: the file NL_TEST_OBSERVED_WARNINGS names, read once
// at import. null — the usual case — disables the whole observation mode.
const OBSERVED_FILE = process.env.NL_TEST_OBSERVED_WARNINGS ?? null;
const observedLines = [];
const observedKeys = new Set();

if (OBSERVED_FILE !== null) {
  process.on('exit', () => {
    if (observedLines.length === 0) return;
    try {
      fs.appendFileSync(
        OBSERVED_FILE,
        `${observedLines.map((entry) => JSON.stringify(entry)).join('\n')}\n`,
      );
    } catch {
      // A write at process exit must never fail the process; the runner treats
      // a missing or unreadable file as "no observed warnings".
    }
  });
}

/** Records one classified line for the observation file (exact duplicates once). */
function recordObserved(entry) {
  if (OBSERVED_FILE === null) return;
  const key = `${entry.stream}\u0000${entry.line}`;
  if (observedKeys.has(key)) return;
  observedKeys.add(key);
  observedLines.push(entry);
}

/**
 * Returns the boot log a startDetached() handle has collected so far, as two
 * separate stream strings.
 *
 * @param {{ _stdout: Buffer[], _stderr: Buffer[] }} handle
 * @returns {{ stdout: string, stderr: string }}
 */
export function bootLog(handle) {
  if (!handle || !Array.isArray(handle._stdout) || !Array.isArray(handle._stderr)) {
    throw new TypeError('bootLog: expected a startDetached() handle');
  }
  return {
    stdout: Buffer.concat(handle._stdout).toString('utf8'),
    stderr: Buffer.concat(handle._stderr).toString('utf8'),
  };
}

/**
 * The classified warning lines of a boot log.
 *
 * @param {{ stdout?: string, stderr?: string }} log - a bootLog() result
 * @returns {Array<{ stream: 'stdout' | 'stderr', line: string }>}
 */
export function warningLines(log) {
  const classified = [];
  for (const stream of ['stdout', 'stderr']) {
    const text = typeof log?.[stream] === 'string' ? log[stream] : '';
    for (const rawLine of text.split('\n')) {
      const line = rawLine.replace(/\r$/, '');
      if (MARKER_PATTERN.test(line)) {
        const entry = { stream, line };
        classified.push(entry);
        recordObserved(entry);
      }
    }
  }
  return classified;
}

/**
 * Asserts the bijection between the classified boot-log lines and the expected
 * literal phrases. A contract that expects no warnings passes [].
 *
 * @param {{ stdout?: string, stderr?: string }} log - a bootLog() result
 * @param {string[]} phrases - stable literal phrases, one per expected warning line
 * @throws {AssertionError} when the classified lines and the phrases do not biject
 */
export function assertWarningSet(log, phrases) {
  if (!Array.isArray(phrases)) throw new TypeError('assertWarningSet: phrases must be an array');
  for (const phrase of phrases) {
    if (typeof phrase !== 'string' || phrase === '') {
      throw new TypeError('assertWarningSet: every phrase must be a non-empty literal string');
    }
  }
  const classified = warningLines(log);

  const problems = [];
  const lineHits = classified.map((entry) => ({
    ...entry,
    phrases: phrases.filter((phrase) => entry.line.includes(phrase)),
  }));
  for (const entry of lineHits) {
    if (entry.phrases.length !== 1) {
      problems.push(
        `classified line (${entry.stream}) contains ${entry.phrases.length} expected phrases, expected exactly 1: ${JSON.stringify(entry.line)}`,
      );
    }
  }
  for (const phrase of phrases) {
    const matching = lineHits.filter((entry) => entry.line.includes(phrase));
    if (matching.length !== 1) {
      problems.push(`phrase ${JSON.stringify(phrase)} matches ${matching.length} classified lines, expected exactly 1`);
    }
  }

  if (problems.length > 0) {
    throw new AssertionError({
      message: [
        'the warning set does not match the expected phrases (04-03-contracts.md: the warning set is a bijection)',
        `expected phrases: ${JSON.stringify(phrases)}`,
        `classified lines: ${JSON.stringify(lineHits.map(({ stream, line }) => ({ stream, line })))}`,
        ...problems.map((problem) => `- ${problem}`),
      ].join('\n'),
      actual: lineHits.map(({ stream, line }) => ({ stream, line })),
      expected: phrases,
    });
  }
}
