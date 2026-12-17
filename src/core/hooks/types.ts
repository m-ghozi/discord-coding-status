'use strict';

export interface HookSessionState {
  tool: string;
  surface: string;
  status: string;
  session_id: string;
  cwd: string;
  updated_at: number;
  started_at?: number;
  project?: string;
  package?: string;
  title?: string;
  activity?: string;
  model?: string;
  effort?: string;
  context?: string;
  claude_quota_eligible?: boolean;
}

export interface HookStateFile {
  version: 1;
  sessions: Record<string, HookSessionState>;
  /** Start times kept briefly after a session expires so its timer resumes. */
  session_starts?: Record<string, number>;
  /** Last known state of expired sessions, reused only while their process is open. */
  dormant_sessions?: Record<string, HookSessionState>;
}
