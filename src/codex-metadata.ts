'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import { CODEX_HOME, asRecord, extractString } from './env';
import { resolveHomePath } from './commands/config/settings';
import { getCwdForProcess } from './adapters/system/processes';
import type { ActiveTool } from './core/tools/types';

export interface CodexMetadata {
  model: string | null;
  effort: string | null;
  sessionId?: string | null;
}

const TRANSCRIPT_TAIL_BYTES = 2 * 1024 * 1024;

function metadataFromTranscriptRecord(record: Record<string, unknown> | null): CodexMetadata | null {
  if (!record) {
    return null;
  }

  if (record.type === 'turn_context') {
    const payload = asRecord(record.payload);
    if (!payload) {
      return null;
    }

    const model = extractString(payload.model);
    if (!model) {
      return null;
    }

    return {
      model,
      effort: extractString(
        payload.effort
          ?? payload.reasoning_effort
          ?? payload.reasoningEffort
          ?? payload.model_reasoning_effort
          ?? payload.modelReasoningEffort
      )
    };
  }

  if (record.type === 'event_msg') {
    const payload = asRecord(record.payload);
    if (!payload || payload.type !== 'thread_settings_applied') {
      return null;
    }

    const settings = asRecord(payload.thread_settings);
    if (!settings) {
      return null;
    }

    const model = extractString(settings.model);
    if (!model) {
      return null;
    }

    return {
      model,
      effort: extractString(
        settings.reasoning_effort
          ?? settings.reasoningEffort
          ?? settings.effort
      )
    };
  }

  return null;
}

export function readCodexTurnMetadata(transcriptPath: string | null): CodexMetadata {
  const unavailable: CodexMetadata = { model: null, effort: null };
  if (!transcriptPath) {
    return unavailable;
  }

  let fd: number | null = null;

  try {
    const resolvedPath = path.resolve(resolveHomePath(transcriptPath));
    const stat = fs.statSync(resolvedPath);
    const length = Math.min(stat.size, TRANSCRIPT_TAIL_BYTES);
    const start = Math.max(0, stat.size - length);
    const buffer = Buffer.alloc(length);
    fd = fs.openSync(resolvedPath, 'r');
    fs.readSync(fd, buffer, 0, length, start);

    let text = buffer.toString('utf8');
    if (start > 0) {
      const firstNewline = text.indexOf('\n');
      text = firstNewline === -1 ? '' : text.slice(firstNewline + 1);
    }

    const lines = text.split('\n');
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index].trim();
      if (!line) {
        continue;
      }

      try {
        const metadata = metadataFromTranscriptRecord(asRecord(JSON.parse(line)));
        if (metadata?.model) {
          return metadata;
        }
      } catch (_) {
        // Ignore incomplete or non-JSON transcript lines while scanning backwards.
      }
    }
  } catch (_) {
    // Transcript metadata is best-effort; fall back to Codex state/config.
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (_) {
        // Best effort cleanup for a local transcript read.
      }
    }
  }

  return unavailable;
}

function readCodexConfigMetadata(codexHome: string): CodexMetadata {
  const configPath = path.join(codexHome, 'config.toml');
  let content = '';
  try {
    content = fs.readFileSync(configPath, 'utf8');
  } catch (_) {
    return { model: null, effort: null };
  }

  let model: string | null = null;
  let effort: string | null = null;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }

    if (line.startsWith('[')) {
      break;
    }

    const match = line.match(/^([A-Za-z0-9_-]+)\s*=\s*["']([^"']+)["']/);
    if (!match) {
      continue;
    }

    if (match[1] === 'model') {
      model = match[2].trim() || null;
    } else if (match[1] === 'model_reasoning_effort') {
      effort = match[2].trim() || null;
    }
  }

  return { model, effort };
}

function readCodexStateThreadMetadata(cwd: string | null, codexHome: string): CodexMetadata | null {
  const databasePath = path.join(codexHome, 'state_5.sqlite');
  if (!fs.existsSync(databasePath)) {
    return null;
  }

  let database: { close(): void } | null = null;
  try {
    // node:sqlite is available on modern Node (22.5+). Keep the fallback for
    // older runtimes that still support the rest of the daemon.
    const getBuiltinModule = (process as unknown as {
      getBuiltinModule?: (id: string) => unknown;
    }).getBuiltinModule;
    const sqlite = getBuiltinModule?.('node:sqlite') as typeof import('node:sqlite') | undefined;
    if (!sqlite) {
      return null;
    }

    const opened = new sqlite.DatabaseSync(databasePath, { readOnly: true });
    database = opened;
    const statement = cwd
      ? opened.prepare(
        "select id, model, reasoning_effort, created_at_ms, updated_at_ms "
        + "from threads where model is not null and trim(model) <> '' and cwd = ? "
        + 'order by updated_at_ms desc limit 1'
      )
      : opened.prepare(
        "select id, model, reasoning_effort, created_at_ms, updated_at_ms "
        + "from threads where model is not null and trim(model) <> '' "
        + 'order by updated_at_ms desc limit 1'
      );
    const row = (cwd ? statement.get(cwd) : statement.get()) as Record<string, unknown> | undefined;
    if (!row) {
      return null;
    }

    const model = extractString(row.model);
    if (!model) {
      return null;
    }

    return {
      model,
      effort: extractString(row.reasoning_effort),
      sessionId: extractString(row.id)
    };
  } catch (_) {
    return null;
  } finally {
    if (database) {
      try {
        database.close();
      } catch (_) {
        // Best effort cleanup for the read-only lookup.
      }
    }
  }
}

/**
 * Reads Codex model/effort metadata for a working directory from the local
 * Codex thread state database, falling back to config.toml. This lets
 * process-only presence and hooks that run before their transcript exists
 * still show the active model.
 */
export function readCodexThreadMetadata(
  cwd: string | null | undefined,
  codexHome = CODEX_HOME
): CodexMetadata {
  const normalizedCwd = cwd ? path.resolve(resolveHomePath(cwd)) : null;
  const thread = readCodexStateThreadMetadata(normalizedCwd, codexHome);
  if (thread) {
    return thread;
  }

  return readCodexConfigMetadata(codexHome);
}

export async function enrichCodexProcessTools(
  tools: ActiveTool[],
  codexHome = CODEX_HOME
): Promise<ActiveTool[]> {
  return Promise.all(tools.map(async (tool) => {
    if (tool.family !== 'codex') {
      return tool;
    }

    if (tool.model && tool.effort && tool.cwd) {
      return tool;
    }

    const cwd = tool.cwd || await getCwdForProcess(tool.processInfo);
    const metadata = readCodexThreadMetadata(cwd, codexHome);
    const model = tool.model || metadata.model;
    const effort = tool.effort || metadata.effort;

    if (!cwd && !model && !effort) {
      return tool;
    }

    return {
      ...tool,
      cwd: tool.cwd || cwd,
      model,
      effort,
      sessionId: tool.sessionId || metadata.sessionId || null
    };
  }));
}
