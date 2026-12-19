'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  createTestEnvironment,
  readRpcEvents,
  runCli,
  startDaemon,
  waitFor
} = require('./helpers');

test('multiple active sessions of one tool are visible through a session count marker', async (t) => {
  const { env, rpcLogFile } = createTestEnvironment(t);
  const daemon = startDaemon(t, env);

  await waitFor(
    () => daemon.output().stdout.includes('for hook updates'),
    'the daemon state watcher to start'
  );

  const base = [
    'hook',
    '--tool', 'codex',
    '--surface', 'cli',
    '--status', 'running'
  ];
  await runCli([...base, '--session-id', 'multi-a', '--cwd', process.cwd(), '--activity', 'First alpha session'], env);
  await runCli([...base, '--session-id', 'multi-b', '--cwd', path.join(process.cwd(), 'scripts'), '--activity', 'Second beta session'], env);

  const activity = await waitFor(
    () => readRpcEvents(rpcLogFile).find(
      (event) => event.method === 'setActivity'
        && event.activity.details.includes('👥 2')
    ),
    'the session count marker to reach Discord RPC'
  );
  assert.match(activity.activity.details, /^👥 2 \|/);
  assert.match(activity.activity.details, /Second beta session/);
  assert.equal(daemon.output().stderr, '');
});

test('activity status is decorated with an emoji on the details line', async (t) => {
  const { env, rpcLogFile } = createTestEnvironment(t);
  const daemon = startDaemon(t, env);

  await waitFor(
    () => daemon.output().stdout.includes('for hook updates'),
    'the daemon state watcher to start'
  );

  await runCli([
    'hook',
    '--tool', 'pi',
    '--surface', 'cli',
    '--status', 'thinking',
    '--session-id', 'emoji-session',
    '--cwd', process.cwd(),
    '--model', 'deepseek-v4-flash',
    '--effort', 'high',
    '--activity', 'Thinking deeply'
  ], env);

  const activity = await waitFor(
    () => readRpcEvents(rpcLogFile).find(
      (event) => event.method === 'setActivity'
        && event.activity.details.includes('Thinking deeply')
    ),
    'the emoji-decorated activity to reach Discord RPC'
  );
  assert.match(activity.activity.details, /^[🧠⚡✨⏳✋🛂💤⏸️🐛👾]+ Thinking deeply \|/u);
  assert.match(activity.activity.state, /^deepseek-v4-flash · high/);
  assert.equal(daemon.output().stderr, '');
});

test('hook changes update and clear Discord Rich Presence without waiting for polling', async (t) => {
  const { env, rpcLogFile } = createTestEnvironment(t);
  const daemon = startDaemon(t, env);

  await waitFor(
    () => daemon.output().stdout.includes('for hook updates'),
    'the daemon state watcher to start'
  );

  const commonArgs = [
    'hook',
    '--tool', 'codex',
    '--surface', 'cli',
    '--status', 'running',
    '--session-id', 'integration-session',
    '--cwd', process.cwd()
  ];

  await runCli([...commonArgs, '--activity', 'Integration first activity'], env);
  const first = await waitFor(
    () => readRpcEvents(rpcLogFile).find(
      (event) => event.method === 'setActivity'
        && event.activity.details.includes('Integration first activity')
    ),
    'the first hook activity to reach Discord RPC'
  );
  assert.equal(first.clientId, '1517375602662051900');

  await runCli([...commonArgs, '--activity', 'Integration changed activity'], env);
  await waitFor(
    () => readRpcEvents(rpcLogFile).find(
      (event) => event.method === 'setActivity'
        && event.activity.details.includes('Integration changed activity')
    ),
    'the changed hook activity to reach Discord RPC'
  );

  await runCli(['clear', '--session-id', 'integration-session'], env);
  await waitFor(
    () => readRpcEvents(rpcLogFile).find((event) => event.method === 'clearActivity'),
    'the cleared hook session to clear Discord RPC'
  );

  const setActivities = readRpcEvents(rpcLogFile)
    .filter((event) => event.method === 'setActivity');
  assert.ok(setActivities.length >= 2, 'expected a Discord update for both hook states');
  assert.equal(daemon.output().stderr, '');
});

test('Codex hook shows the active model and reasoning effort from transcript metadata', async (t) => {
  const { directory, env, rpcLogFile } = createTestEnvironment(t);
  const transcriptPath = path.join(directory, 'codex-session.jsonl');
  fs.writeFileSync(transcriptPath, `${JSON.stringify({
    type: 'turn_context',
    payload: {
      model: 'gpt-5.6-sol',
      effort: 'xhigh'
    }
  })}\n`);
  const daemon = startDaemon(t, env);

  await waitFor(
    () => daemon.output().stdout.includes('for hook updates'),
    'the daemon state watcher to start'
  );

  await runCli(
    ['codex-hook', '--event', 'UserPromptSubmit'],
    env,
    15000,
    JSON.stringify({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'model-effort-session',
      cwd: process.cwd(),
      transcript_path: transcriptPath,
      model: 'gpt-5.6-sol',
      prompt: 'test prompt'
    })
  );

  const activity = await waitFor(
    () => readRpcEvents(rpcLogFile).find(
      (event) => event.method === 'setActivity'
        && event.activity.state.includes('gpt-5.6-sol · xhigh')
    ),
    'the model and reasoning effort to reach Discord RPC'
  );
  assert.match(activity.activity.state, /^gpt-5\.6-sol · xhigh \|/);

  const stateResult = await runCli(['state'], env);
  const state = JSON.parse(stateResult.stdout);
  assert.equal(state.sessions['model-effort-session'].model, 'gpt-5.6-sol');
  assert.equal(state.sessions['model-effort-session'].effort, 'xhigh');
  assert.equal(daemon.output().stderr, '');
});

test('display layout can hide blocks while showing project, context, and package', async (t) => {
  const { env, rpcLogFile } = createTestEnvironment(t, {
    DISCORD_CODING_STATUS_SHOW_ACTIVITY: 'false',
    DISCORD_CODING_STATUS_SHOW_PROJECT: 'true',
    DISCORD_CODING_STATUS_SHOW_MODEL: 'false',
    DISCORD_CODING_STATUS_SHOW_QUOTA: 'false',
    DISCORD_CODING_STATUS_SHOW_CONTEXT: 'true',
    DISCORD_CODING_STATUS_SHOW_PACKAGE: 'true'
  });
  const daemon = startDaemon(t, env);

  await waitFor(
    () => daemon.output().stdout.includes('for hook updates'),
    'the daemon state watcher to start'
  );

  await runCli([
    'hook',
    '--tool', 'codex',
    '--surface', 'cli',
    '--status', 'running',
    '--session-id', 'display-layout-session',
    '--cwd', process.cwd(),
    '--activity', 'This activity must be hidden',
    '--project', 'display-project',
    '--package', 'display-package',
    '--model', 'gpt-hidden',
    '--effort', 'xhigh',
    '--context', '42%'
  ], env);

  const event = await waitFor(
    () => readRpcEvents(rpcLogFile).find(
      (candidate) => candidate.method === 'setActivity'
        && candidate.activity.details.includes('display-project')
    ),
    'the custom display layout to reach Discord RPC'
  );

  assert.doesNotMatch(event.activity.details, /This activity must be hidden/);
  assert.match(event.activity.state, /^ctx 42% \| pkg display-package$/);
  assert.doesNotMatch(event.activity.state, /gpt-hidden|quota/i);
  assert.equal(daemon.output().stderr, '');
});

test('normal activity style replaces humorous Codex hook messages', async (t) => {
  const { env } = createTestEnvironment(t, {
    DISCORD_CODING_STATUS_ACTIVITY_STYLE: 'normal'
  });

  await runCli(
    ['codex-hook', '--event', 'PreToolUse'],
    env,
    15000,
    JSON.stringify({
      hook_event_name: 'PreToolUse',
      session_id: 'normal-activity-session',
      cwd: process.cwd(),
      tool_name: 'Bash'
    })
  );

  const stateResult = await runCli(['state'], env);
  const state = JSON.parse(stateResult.stdout);
  assert.equal(state.sessions['normal-activity-session'].activity, 'Using Bash');
});

test('only the most recently updated session is submitted; older tools are cleared', async (t) => {
  const { env, rpcLogFile, stateFile } = createTestEnvironment(t);
  const daemon = startDaemon(t, env);

  await waitFor(
    () => daemon.output().stdout.includes('for hook updates'),
    'the daemon state watcher to start'
  );

  const older = Date.now() - 60_000;
  const newer = Date.now();
  const writeState = (sessions) => {
    fs.writeFileSync(stateFile, JSON.stringify({ version: 1, sessions }));
  };

  writeState({
    'codex-old': {
      tool: 'codex',
      surface: 'cli',
      status: 'running',
      session_id: 'codex-old',
      cwd: process.cwd(),
      updated_at: older,
      started_at: older,
      activity: 'Older codex session'
    }
  });

  const codexActivity = await waitFor(
    () => readRpcEvents(rpcLogFile).find(
      (event) => event.method === 'setActivity'
        && event.clientId === '1517375602662051900'
        && event.activity.details.includes('Older codex session')
    ),
    'the first codex session to reach Discord RPC'
  );
  assert.ok(codexActivity);

  writeState({
    'codex-old': {
      tool: 'codex',
      surface: 'cli',
      status: 'running',
      session_id: 'codex-old',
      cwd: process.cwd(),
      updated_at: older,
      started_at: older,
      activity: 'Older codex session'
    },
    'opencode-new': {
      tool: 'opencode',
      surface: 'cli',
      status: 'running',
      session_id: 'opencode-new',
      cwd: process.cwd(),
      updated_at: newer,
      started_at: newer,
      activity: 'Newer opencode session'
    }
  });

  const opencodeActivity = await waitFor(
    () => readRpcEvents(rpcLogFile).find(
      (event) => event.method === 'setActivity'
        && event.clientId === '1538957549364322404'
        && event.activity.details.includes('Newer opencode session')
    ),
    'the newest opencode session to reach Discord RPC'
  );
  assert.ok(opencodeActivity);

  const codexClear = await waitFor(
    () => readRpcEvents(rpcLogFile).find(
      (event) => event.method === 'clearActivity'
        && event.clientId === '1517375602662051900'
    ),
    'the older codex session to clear Discord RPC'
  );
  assert.ok(codexClear);
  assert.equal(daemon.output().stderr, '');
});

test('session start time survives state expiry so the presence timer does not reset', async (t) => {
  const { env, stateFile } = createTestEnvironment(t, {
    DISCORD_CODING_STATUS_STATE_MAX_AGE_MS: '150'
  });

  const base = [
    'hook',
    '--tool', 'codex',
    '--surface', 'cli',
    '--status', 'running',
    '--session-id', 'timer-session',
    '--cwd', process.cwd()
  ];
  await runCli([...base, '--activity', 'Before idle'], env);
  const before = JSON.parse(fs.readFileSync(stateFile, 'utf8')).sessions['timer-session'];
  assert.ok(before.started_at);

  await new Promise((resolve) => setTimeout(resolve, 250));

  // A separate hook write prunes the expired session from the state file.
  await runCli([
    'hook',
    '--tool', 'codex',
    '--surface', 'cli',
    '--status', 'running',
    '--session-id', 'other-session',
    '--cwd', path.join(process.cwd(), 'scripts'),
    '--activity', 'Other session'
  ], env);
  const prunedState = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(prunedState.sessions['timer-session'], undefined);
  assert.equal(prunedState.dormant_sessions['timer-session'].started_at, before.started_at);
  assert.equal(prunedState.dormant_sessions['timer-session'].activity, 'Before idle');

  await runCli([...base, '--activity', 'After idle'], env);
  const resumedState = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const after = resumedState.sessions['timer-session'];
  assert.equal(after.started_at, before.started_at);
  assert.ok(after.updated_at > before.updated_at);
  assert.equal(resumedState.dormant_sessions?.['timer-session'], undefined);

  await runCli(['clear', '--session-id', 'timer-session'], env);
  await runCli([...base, '--activity', 'Fresh session'], env);
  const fresh = JSON.parse(fs.readFileSync(stateFile, 'utf8')).sessions['timer-session'];
  assert.ok(fresh.started_at > before.started_at);
});

test('session start time resets after a long idle period', async (t) => {
  const { env, stateFile } = createTestEnvironment(t, {
    DISCORD_CODING_STATUS_STATE_MAX_AGE_MS: '100',
    DISCORD_CODING_STATUS_SESSION_IDLE_RESET_MS: '200'
  });

  const base = [
    'hook',
    '--tool', 'codex',
    '--surface', 'cli',
    '--status', 'running',
    '--session-id', 'idle-reset-session',
    '--cwd', process.cwd()
  ];
  await runCli([...base, '--activity', 'Before long idle'], env);
  const before = JSON.parse(fs.readFileSync(stateFile, 'utf8')).sessions['idle-reset-session'];
  assert.ok(before.started_at);

  await new Promise((resolve) => setTimeout(resolve, 300));

  await runCli([...base, '--activity', 'After long idle'], env);
  const after = JSON.parse(fs.readFileSync(stateFile, 'utf8')).sessions['idle-reset-session'];
  assert.ok(after.started_at > before.started_at, 'start time should move forward after long idle');
  assert.ok(after.started_at >= after.updated_at - 50, 'start time should reflect the resumed activity time');
});

test('Discord start timestamp refreshes when a session resumes after long idle', async (t) => {
  const { env, rpcLogFile } = createTestEnvironment(t, {
    DISCORD_CODING_STATUS_STATE_MAX_AGE_MS: '100',
    DISCORD_CODING_STATUS_SESSION_IDLE_RESET_MS: '200'
  });
  const daemon = startDaemon(t, env);

  await waitFor(
    () => daemon.output().stdout.includes('for hook updates'),
    'the daemon state watcher to start'
  );

  const base = [
    'hook',
    '--tool', 'codex',
    '--surface', 'cli',
    '--status', 'running',
    '--session-id', 'idle-reset-presence',
    '--cwd', process.cwd()
  ];
  await runCli([...base, '--activity', 'Presence before long idle'], env);
  const first = await waitFor(
    () => readRpcEvents(rpcLogFile).find(
      (event) => event.method === 'setActivity'
        && event.activity.details.includes('Presence before long idle')
    ),
    'the initial presence to reach Discord RPC'
  );
  const firstStart = new Date(first.activity.startTimestamp).getTime();
  assert.ok(Number.isFinite(firstStart));

  await new Promise((resolve) => setTimeout(resolve, 300));

  await runCli([...base, '--activity', 'Presence after long idle'], env);
  const second = await waitFor(
    () => readRpcEvents(rpcLogFile).find(
      (event) => event.method === 'setActivity'
        && event.activity.details.includes('Presence after long idle')
    ),
    'the resumed presence to reach Discord RPC'
  );
  const secondStart = new Date(second.activity.startTimestamp).getTime();
  assert.ok(secondStart > firstStart, 'Discord presence timer should restart after long idle');
  assert.equal(daemon.output().stderr, '');
});

test('presence timer resets when hook state predates the current boot', async (t) => {
  const { env, stateFile } = createTestEnvironment(t);
  const now = Date.now();
  fs.writeFileSync(stateFile, JSON.stringify({
    version: 1,
    sessions: {
      'preboot-session': {
        tool: 'codex',
        surface: 'cli',
        status: 'waiting_input',
        session_id: 'preboot-session',
        cwd: process.cwd(),
        updated_at: now,
        started_at: 1_000
      }
    },
    session_starts: {
      'preboot-session': 1_000
    }
  }));

  await runCli([
    'hook',
    '--tool', 'codex',
    '--surface', 'cli',
    '--status', 'running',
    '--session-id', 'preboot-session',
    '--cwd', process.cwd(),
    '--activity', 'Resumed after reboot'
  ], env);

  const resumed = JSON.parse(fs.readFileSync(stateFile, 'utf8')).sessions['preboot-session'];
  assert.ok(resumed.started_at > 1_000, 'start time should not survive a boot');
  assert.ok(resumed.started_at >= now, 'timer should restart at the resumed activity');
});

test('context display rejects free-form text instead of exposing it to Discord', async (t) => {
  const { env, rpcLogFile } = createTestEnvironment(t, {
    DISCORD_CODING_STATUS_SHOW_MODEL: 'false',
    DISCORD_CODING_STATUS_SHOW_QUOTA: 'false',
    DISCORD_CODING_STATUS_SHOW_CONTEXT: 'true',
    DISCORD_CODING_STATUS_SHOW_PACKAGE: 'false'
  });
  const daemon = startDaemon(t, env);

  await waitFor(
    () => daemon.output().stdout.includes('for hook updates'),
    'the daemon state watcher to start'
  );

  await runCli([
    'hook',
    '--tool', 'codex',
    '--status', 'running',
    '--session-id', 'private-context-session',
    '--cwd', process.cwd(),
    '--activity', 'Context privacy check',
    '--context', 'secret prompt text 42%'
  ], env);

  const event = await waitFor(
    () => readRpcEvents(rpcLogFile).find(
      (candidate) => candidate.method === 'setActivity'
        && candidate.activity.details.includes('Context privacy check')
    ),
    'the sanitized context activity to reach Discord RPC'
  );

  assert.equal(event.activity.state, undefined);
  assert.doesNotMatch(JSON.stringify(event.activity), /secret prompt text/);
  assert.equal(daemon.output().stderr, '');
});
