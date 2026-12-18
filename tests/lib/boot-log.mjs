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
// Stable surface (01-01-contracts-and-stability.md): this module exports
// exactly bootLog(handle), warningLines(log) and assertWarningSet(log, phrases).

import { AssertionError } from 'node:assert/strict';

// JavaScript \w is exactly [A-Za-z0-9_], so \b is the ASCII word boundary.
const MARKER_PATTERN = /\b(?:Warning|WARNING|Error|ERROR|deprecated)\b/;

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
      if (MARKER_PATTERN.test(line)) classified.push({ stream, line });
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
