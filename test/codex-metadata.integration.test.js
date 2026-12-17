'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const {
  enrichCodexProcessTools,
  readCodexThreadMetadata,
  readCodexTurnMetadata
} = require('../dist/codex-metadata');

test('Codex transcript metadata reads newer thread_settings_applied records', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-metadata-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const transcript = path.join(directory, 'rollout.jsonl');
  fs.writeFileSync(transcript, [
    JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-old', effort: 'low' } }),
    JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'thread_settings_applied',
        thread_settings: { model: 'gpt-new', reasoning_effort: 'high' }
      }
    })
  ].join('\n'));

  assert.deepEqual(readCodexTurnMetadata(transcript), {
    model: 'gpt-new',
    effort: 'high'
  });
});

test('Codex state metadata matches a thread by cwd and falls back to config', (t) => {
  const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-'));
  t.after(() => fs.rmSync(codexHome, { recursive: true, force: true }));

  fs.writeFileSync(path.join(codexHome, 'config.toml'), [
    'model = "gpt-config"',
    'model_reasoning_effort = "medium"',
    '[tui]',
    'theme = "gruvbox-dark"'
  ].join('\n'));

  assert.deepEqual(readCodexThreadMetadata('/tmp/example-project', codexHome), {
    model: 'gpt-config',
    effort: 'medium'
  });

  const database = new DatabaseSync(path.join(codexHome, 'state_5.sqlite'));
  database.exec(`
    create table threads (
      id text primary key,
      model text,
      reasoning_effort text,
      cwd text,
      created_at_ms integer,
      updated_at_ms integer
    )
  `);
  database.prepare(
    'insert into threads (id, model, reasoning_effort, cwd, created_at_ms, updated_at_ms) values (?, ?, ?, ?, ?, ?)'
  ).run('codex-session', 'gpt-thread', 'xhigh', '/tmp/example-project', 100, 200);
  database.close();

  assert.deepEqual(readCodexThreadMetadata('/tmp/example-project', codexHome), {
    model: 'gpt-thread',
    effort: 'xhigh',
    sessionId: 'codex-session'
  });
});

test('process-detected Codex tools receive model metadata even without hooks', async (t) => {
  const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-'));
  t.after(() => fs.rmSync(codexHome, { recursive: true, force: true }));
  const database = new DatabaseSync(path.join(codexHome, 'state_5.sqlite'));
  database.exec(`
    create table threads (
      id text primary key,
      model text,
      reasoning_effort text,
      cwd text,
      created_at_ms integer,
      updated_at_ms integer
    )
  `);
  database.prepare(
    'insert into threads (id, model, reasoning_effort, cwd, created_at_ms, updated_at_ms) values (?, ?, ?, ?, ?, ?)'
  ).run('codex-session', 'gpt-thread', 'high', '/tmp/example-project', 100, 200);
  database.close();

  const [codex] = await enrichCodexProcessTools([{
    key: 'codexCli',
    family: 'codex',
    details: 'Using Codex',
    state: 'Codex CLI',
    source: 'process',
    cwd: '/tmp/example-project'
  }], codexHome);

  assert.equal(codex.model, 'gpt-thread');
  assert.equal(codex.effort, 'high');
  assert.equal(codex.sessionId, 'codex-session');
});
