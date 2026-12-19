'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  attachDormantStateToProcessTools,
  mergeActiveTools,
  selectNewestTool
} = require('../dist/presence');
const { detectActiveTools } = require('../dist/core/detection/active-tools');
const { toolProviders } = require('../dist/providers/registry');

const NOW = 1787131925747;

function hookTool(family, ageMs = 0, extra = {}) {
  return {
    key: `state:${family}`,
    family,
    source: 'hook',
    updatedAt: NOW - ageMs,
    ...extra
  };
}

function processTool(family, extra = {}) {
  // Process detection re-stamps `updatedAt` with the detection time on every
  // poll, so a process tool is always the freshest thing in the list.
  return { key: `${family}Cli`, family, source: 'process', updatedAt: NOW, ...extra };
}

test('a hook-reported session outranks process detection regardless of timestamps', () => {
  const claude = hookTool('claude', 30_000);
  const opencode = processTool('opencode');

  // The reported bug: `opencode serve` ran in the background while the user
  // typed in Claude Code, and its fresher timestamp won every poll.
  assert.equal(selectNewestTool([claude, opencode]).family, 'claude');
  assert.equal(selectNewestTool([opencode, claude]).family, 'claude');
});

test('a much older hook session still outranks an actively working process', () => {
  const staleClaude = hookTool('claude', 14 * 60_000);
  assert.equal(selectNewestTool([staleClaude, processTool('pi')]).family, 'claude');
});

test('ties inside one source fall back to the newest timestamp', () => {
  const older = hookTool('codex', 600_000);
  const newer = hookTool('claude', 1_000);
  assert.equal(selectNewestTool([older, newer]).family, 'claude');
  assert.equal(selectNewestTool([newer, older]).family, 'claude');

  const slowProcess = { ...processTool('opencode'), updatedAt: NOW - 5_000 };
  const freshProcess = processTool('pi');
  assert.equal(selectNewestTool([slowProcess, freshProcess]).family, 'pi');
});

test('process detection still wins when no hook session is reporting', () => {
  assert.equal(selectNewestTool([processTool('opencode')]).family, 'opencode');
  assert.equal(selectNewestTool([]), null);
});

test('tools carry the source that produced them', () => {
  const tools = detectActiveTools(
    [{ line: '/opt/homebrew/bin/codex', pid: 4242, cpuMs: 10_000 }],
    toolProviders,
    { idleGraceMs: 5 * 60_000, activeCpuMs: 0 }
  );

  assert.ok(tools.length > 0, 'expected the codex CLI to be detected');
  for (const tool of tools) {
    assert.equal(tool.source, 'process');
  }
});

test('a revived session never shows a timer older than its process start', () => {
  const processStartedAt = Date.now() - 5 * 60_000;
  const dormantCodex = {
    ...hookTool('codex', 20 * 60_000),
    key: 'state:codex-session',
    source: 'process',
    providerId: 'codexCli',
    startedAt: processStartedAt - 24 * 60 * 60_000,
    activity: 'Started before the last shutdown'
  };
  const processCodex = {
    ...processTool('codex'),
    providerId: 'codexCli',
    processInfo: {
      pid: 4242,
      line: 'codex',
      raw: 'codex',
      startedAt: processStartedAt
    }
  };

  const [revived] = attachDormantStateToProcessTools([processCodex], [dormantCodex]);
  assert.equal(revived.startedAt, processStartedAt);
  assert.equal(revived.activity, 'Started before the last shutdown');
});

test('merging keeps one tool per family with the hook report ahead of the process', () => {
  const merged = mergeActiveTools([hookTool('claude', 30_000)], [
    processTool('claude'),
    processTool('opencode')
  ]);

  assert.deepEqual(merged.map((tool) => tool.family), ['claude', 'opencode']);
  assert.equal(merged[0].source, 'hook', 'the hook report represents the claude family');
  assert.equal(selectNewestTool(merged).family, 'claude');
});

test('an open process revives expired hook metadata and keeps the session timer', () => {
  const startedAt = NOW - 60 * 60_000;
  const dormantCodex = {
    ...hookTool('codex', 20 * 60_000),
    key: 'state:codex-session',
    source: 'process',
    providerId: 'codexCli',
    startedAt,
    activity: 'Ready when the keyboard is'
  };
  const processCodex = {
    ...processTool('codex'),
    providerId: 'codexCli',
    processInfo: { pid: 4242, line: 'codex', raw: 'codex' }
  };

  const [revived] = attachDormantStateToProcessTools([processCodex], [dormantCodex]);
  assert.equal(revived.key, 'state:codex-session');
  assert.equal(revived.startedAt, startedAt);
  assert.equal(revived.activity, 'Ready when the keyboard is');
  assert.equal(revived.source, 'process');
  assert.equal(revived.processInfo.pid, 4242);

  const [unrelated] = attachDormantStateToProcessTools([processTool('pi')], [dormantCodex]);
  assert.equal(unrelated.key, 'piCli');
});
