'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  displayLayoutFromEntries,
  loadEnvironmentFiles,
  normalizeActivityStyle,
  normalizeCodexQuotaSource,
  normalizeDetailLevel,
  parseDotEnv,
  parseJsonConfig
} = require('../dist/commands/config/settings');

test('config parsers normalize JSON aliases and dotenv values', () => {
  assert.deepEqual(parseJsonConfig(JSON.stringify({
    detailLevel: 'full',
    showContext: true,
    preferCodexCli: false
  })), {
    DISCORD_CODING_STATUS_DETAIL_LEVEL: 'full',
    DISCORD_CODING_STATUS_SHOW_CONTEXT: 'true',
    DISCORD_CODING_STATUS_PREFER_CODEX_CLI: 'false'
  });

  assert.deepEqual(parseDotEnv('FOO="bar"\n# ignored\nEMPTY='), {
    FOO: 'bar',
    EMPTY: ''
  });
});

test('config normalization and display defaults stay deterministic', () => {
  assert.equal(normalizeDetailLevel('FULL'), 'full');
  assert.equal(normalizeDetailLevel('invalid'), 'safe');
  assert.equal(normalizeCodexQuotaSource('invalid'), 'oauth');
  assert.equal(normalizeActivityStyle('invalid'), 'fun');
  assert.deepEqual(displayLayoutFromEntries({
    DISCORD_CODING_STATUS_DETAIL_LEVEL: 'full',
    DISCORD_CODING_STATUS_SHOW_CONTEXT: 'true',
    DISCORD_CODING_STATUS_SHOW_PACKAGE: 'false'
  }), {
    activity: true,
    project: true,
    model: true,
    quota: true,
    context: true,
    package: false
  });
});

test('environment loading ignores .env files in the current working directory', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dcs-env-test-'));
  const repo = path.join(root, 'repo');
  const configFile = path.join(root, 'config.json');
  const legacyFile = path.join(root, 'legacy.env');
  const cwdKey = 'DISCORD_CODING_STATUS_TEST_CWD_ENV';
  const legacyKey = 'DISCORD_CODING_STATUS_TEST_LEGACY_ENV';
  const previousCwd = process.cwd();
  const previousCwdValue = process.env[cwdKey];
  const previousLegacyValue = process.env[legacyKey];

  t.after(() => {
    process.chdir(previousCwd);
    if (previousCwdValue === undefined) delete process.env[cwdKey];
    else process.env[cwdKey] = previousCwdValue;
    if (previousLegacyValue === undefined) delete process.env[legacyKey];
    else process.env[legacyKey] = previousLegacyValue;
    fs.rmSync(root, { recursive: true, force: true });
  });

  delete process.env[cwdKey];
  delete process.env[legacyKey];
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(repo, '.env'), `${cwdKey}=from-repo\n`);
  fs.writeFileSync(legacyFile, `${legacyKey}=from-user-config\n`);

  process.chdir(repo);
  loadEnvironmentFiles(configFile, legacyFile);

  assert.equal(process.env[cwdKey], undefined);
  assert.equal(process.env[legacyKey], 'from-user-config');
});
