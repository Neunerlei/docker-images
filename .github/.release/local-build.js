const path = require('node:path');
const fs = require('node:fs');
const yaml = require('yaml');
const constants = require('./util/constants');
const {getAllTags, parseVersionTags, resolvePartialVersion, sortVersionList, buildImageNameByArgs, buildTagFilterByArgs} = require('./util/docker-version-utils');
const {generateBuildMatrix, findImageCommonDir} = require('./util/build-matrix-generation');
const child_process = require('node:child_process');

/* =============================
 * IMPORTANT!
 *
 * This is a development helper script, to locally build a specific image version
 * See the /bin/build.sh script for how to use it. It will internally call this script.
 * ============================= */

(async () => {
    const imageName = process.argv[2] || '';
    const sourceVersion = process.argv[3] || '';
    const imageTypeInput = process.argv[4] || '';

    if (!imageName || !sourceVersion) {
        console.error('Image name and source version are required arguments.');
        // Show usage
        console.error('Usage: bin/build.sh <image-name> <source-version> [image-type]');
        console.error('The source version can be partial (e.g. 3.13), it will then be resolved to the newest matching version (e.g. 3.13.8)');
        process.exit(1);
    }

    const workflowFilePath = path.join(__dirname, '..', 'workflows', imageName + '.yml');

    if (!fs.existsSync(workflowFilePath)) {
        console.error(`Workflow file for image "${imageName}" does not exist at path: ${workflowFilePath}`);
        process.exit(1);
    }

    const workflowContent = fs.readFileSync(workflowFilePath, 'utf-8');
    const workflowData = yaml.parse(workflowContent);
    const workflowJobs = workflowData.jobs || {};

    const targetJobCandidates = ['call-build-engine'];
    if (imageTypeInput) {
        targetJobCandidates.push(`call-build-engine-${imageTypeInput}`);
        targetJobCandidates.push(`call-${imageTypeInput}`);
    }

    let targetJob = null;
    for (const candidate of targetJobCandidates) {
        if (workflowJobs[candidate]) {
            targetJob = workflowJobs[candidate];
            break;
        }
    }

    if (!targetJob) {
        console.error(`No suitable job found in the workflow file for image "${imageName}". Checked candidates: "${targetJobCandidates.join('", "')}" against available jobs: "${Object.keys(workflowJobs).join('", "')}"`);
        process.exit(1);
    }

    const jobWith = targetJob ? targetJob.with || {} : {};
    if (jobWith['image-name'] && jobWith['image-name'] !== imageName) {
        console.error(`The "image-name" in the job definition does not match the provided image name.`);
        process.exit(1);
    }

    const imageType = jobWith['image-type'] || '';
    const sourceImageNamespace = jobWith['source-image-namespace'] || '';
    const sourceImageName = jobWith['source-image-name'] || '';

    if (!sourceImageNamespace || !sourceImageName) {
        console.error('Source image namespace and name must be defined in the workflow file.');
        process.exit(1);
    }

    const sourceImageType = jobWith['source-image-type'] || '';
    const sourceImageOs = jobWith['source-image-os'] || '';
    const sourceImageSuffix = jobWith['source-image-suffix'] || '';
    const trackedVersions = parseInt(jobWith['tracked-versions'] || '3', 10);
    const trackedPatchVersions = parseInt(jobWith['tracked-patch-versions'] || '1', 10);
    const rollingTags = typeof jobWith['rolling-tags'] === 'boolean'
        ? jobWith['rolling-tags']
        : (jobWith['rolling-tags'] || 'true').toLowerCase() === 'true';
    const deprecatedVersion = jobWith['deprecated'] || '';
    const versionPrecision = parseInt(jobWith['version-precision'] || '3', 10);
    const detectLatestVersion = typeof jobWith['latest-tag'] === 'boolean'
        ? jobWith['latest-tag']
        : (jobWith['latest-tag'] || 'false').toLowerCase() === 'true';

    const sourceImage = buildImageNameByArgs({
        namespace: sourceImageNamespace,
        name: sourceImageName
    });
    const targetImage = buildImageNameByArgs({
        namespace: constants.IMAGE_NAMESPACE,
        name: imageName
    });

    console.log('Building image:', targetImage);
    console.log('Using source image:', sourceImage);
    console.log('Source version to build:', sourceVersion);
    if (imageType && imageType.length > 0) {
        console.log('Image type:', imageType);
    }
    console.log('Tracked versions:', trackedVersions);
    console.log('Tracked patch versions:', trackedPatchVersions);
    console.log('Rolling tags:', rollingTags);
    console.log('Deprecated version:', deprecatedVersion);
    console.log('Version precision:', versionPrecision);
    console.log('Detect latest version:', detectLatestVersion);

    const imageFilter = buildTagFilterByArgs({
        type: sourceImageType,
        os: sourceImageOs,
        suffix: sourceImageSuffix
    });

    console.log('Using image filter for tags:', imageFilter);

    const allSourceTags = await getAllTags(sourceImage);
    const sourceVersions = parseVersionTags(allSourceTags, versionPrecision, imageFilter);

    console.log(`Found ${sourceVersions.size} source versions:`, Array.from(sourceVersions.keys()));

    const resolvedVersion = resolvePartialVersion(sourceVersions, sourceVersion);
    if (!resolvedVersion) {
        console.error(`Source version "${sourceVersion}" not found among available source image tags.`);
        console.log('Available source versions:', Array.from(sourceVersions.keys()));
        process.exit(1);
    }
    if (resolvedVersion !== sourceVersion) {
        console.log(`Resolved source version "${sourceVersion}" to "${resolvedVersion}"`);
    }

    // Mirror the CI behavior: if the resolved version is the newest discovered version,
    // and the workflow uses the "latest" tag, the local build is tagged as "latest" as well
    const newestVersion = sortVersionList(sourceVersions.keys())[0];
    const isLatestVersion = detectLatestVersion && resolvedVersion === newestVersion;

    const buildMatrix = generateBuildMatrix({
        sourceImage,
        sourceVersions: new Map([[resolvedVersion, sourceVersions.get(resolvedVersion)]]),
        targetImageName: imageName,
        targetImageType: imageType,
        detectLatestVersion: isLatestVersion,
        trackedVersions: 1,
        trackedPatchVersions: 1,
        rollingTags
    });

    if (buildMatrix === null) {
        console.error('No build matrix could be generated for the specified source version.');
        process.exit(1);
    }

    const buildEntry = buildMatrix.include[0];
    console.log('Build Entry:');
    console.log(` - Version: ${buildEntry.version}`);
    console.log(` - Tag: ${buildEntry.tag}`);
    console.log(` - Rolling Tag: ${buildEntry.rollingTag || 'none'}`);
    console.log(` - Latest Tag: ${buildEntry.isLatest ? 'yes' : 'no'}`);
    console.log(` - Source Image with Tag: ${buildEntry.sourceImageWithTag}`);
    console.log(` - Build Path: ${buildEntry.buildPath}`);

    // The named build contexts of the build: the repository-wide common layer, plus the
    // image type's shared overlay (src/<image>/_common) when the type has one. Same rule
    // as the CI pipeline (discover-build-matrix.js): docker fails on a named context
    // whose directory does not exist, even when the Dockerfile never references it.
    const commonDirPath = path.join(__dirname, '..', '..', 'src', '_common');
    const imageCommonDirPath = findImageCommonDir(imageName, imageType);
    const buildContexts = [`common="${commonDirPath}"`];
    if (imageCommonDirPath) {
        buildContexts.push(`image-common="${imageCommonDirPath}"`);
    }

    // Apply the same tags the CI pipeline would publish, so the local build can be tested like the published one
    const tagsToApply = [buildEntry.tag];
    if (buildEntry.rollingTag && buildEntry.rollingTag.length > 0) {
        tagsToApply.push(buildEntry.rollingTag);
    }
    if (buildEntry.isLatest) {
        tagsToApply.push('latest');
    }
    console.log('Applying tags:', tagsToApply.map(tag => `${targetImage}:${tag}`).join(', '));

    const dockerBuildCommand = `cd "${buildEntry.buildPath}" && docker build ${tagsToApply.map(tag => `-t ${targetImage}:${tag}`).join(' ')} ${buildContexts.map(context => `--build-context ${context}`).join(' ')} --progress=plain --build-arg SOURCE_IMAGE=${buildEntry.sourceImageWithTag} .`;
    child_process.execSync(dockerBuildCommand, {stdio: 'inherit'});
})();
