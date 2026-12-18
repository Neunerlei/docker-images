#!/usr/bin/env node
/**
 * resolve-latest-source-version.js — CI helper for the test workflows.
 *
 * Prints the version of the NEWEST version directory under
 * src/<image-name>/ on stdout (e.g. "8.6" for src/php-nginx/{7.4, 8.2, 8.6,
 * _common}). This applies the same directory-selection idiom as the release
 * tooling's findBuildPath() (util/build-matrix-generation.js): only numeric
 * version directories take part — everything else living next to them
 * ("_common", the image type's shared overlay) is not a version.
 *
 * The test engine feeds this value into resolve-source-image.js, so the
 * version line under test FOLLOWS THE REPO: adding a version directory
 * changes what CI tests without any workflow edit. There is deliberately
 * no hand-pinned "source-image-version" input that must be remembered to
 * be bumped — such a forgotten bump once made CI build the 8.6 sources on
 * the php:8.2 base, a combination no other consumer of this repository
 * ever builds (the local runner and the publish pipeline both derive their
 * version from the directories).
 *
 * Usage:
 *   node tests/lib/resolve-latest-source-version.js <image-name>
 *
 * Exits 1 with a readable error when the image directory does not exist or
 * contains no version directory.
 *
 * No external dependencies: version directories are plain dotted numbers,
 * so a numeric compare over the dot-separated segments is exact (and sorts
 * "8.10" after "8.9", unlike a string compare — findBuildPath filters with
 * semver.coerce for the same effect).
 */
const fs = require('fs');
const path = require('path');

const [imageName] = process.argv.slice(2);

if (!imageName) {
    console.error('Missing required argument: image-name');
    console.error('Usage: resolve-latest-source-version.js <image-name>');
    process.exit(1);
}

const baseDir = path.join(process.cwd(), 'src', imageName);

if (!fs.existsSync(baseDir)) {
    console.error(`No source directory for image '${imageName}': ${baseDir}`);
    process.exit(1);
}

const versionDirs = fs.readdirSync(baseDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d+(\.\d+)*$/.test(entry.name))
    .map((entry) => entry.name);

if (versionDirs.length === 0) {
    const found = fs.readdirSync(baseDir).join(', ') || 'nothing';
    console.error(`No version directories under ${baseDir} (found: ${found})`);
    process.exit(1);
}

versionDirs.sort((a, b) => {
    const pa = a.split('.').map(Number);
    const pb = b.split('.').map(Number);
    const segments = Math.max(pa.length, pb.length);
    for (let i = 0; i < segments; i += 1) {
        const da = pa[i] || 0;
        const db = pb[i] || 0;
        if (da !== db) {
            return db - da;
        }
    }
    return 0;
});

// Informational only — stdout carries exactly one line: the newest version
console.error(`Version directories of ${imageName}: ${versionDirs.join(', ')}`);
console.log(versionDirs[0]);
