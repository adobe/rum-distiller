// A dry run publishes nothing, so it must not need npm credentials. Only the Release job
// can sign in to npm: it is the trusted publisher and runs without this flag.
const dryRun = process.argv.includes('--dry-run');

module.exports = {
  plugins: [
    "@semantic-release/commit-analyzer",
    "@semantic-release/release-notes-generator",
    ["@semantic-release/changelog", {
      "changelogFile": "CHANGELOG.md",
    }],
    ["@semantic-release/npm", {
      "npmPublish": !dryRun,
      "provenance": true
    }],
    ["@semantic-release/git", {
      "assets": [
        "package.json",
        "CHANGELOG.md",
      ],
      "message": "chore(release): ${nextRelease.version} [skip ci]\n\n${nextRelease.notes}"
    }],
    ["@semantic-release/github", {
    }],
  ],
  branches: [
    'main',
    {
      name: 'prerelease',
      prerelease: true
    }
  ],
};