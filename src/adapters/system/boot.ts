'use strict';

import * as os from 'node:os';

/**
 * Returns the wall-clock time of the current OS boot, or null when the
 * platform does not expose uptime. Hook state can outlive a shutdown, so this
 * is used to avoid reviving a presence timer from a previous boot.
 */
export function getBootTime(now = Date.now()): number | null {
  const uptimeSeconds = os.uptime();
  if (!Number.isFinite(uptimeSeconds) || uptimeSeconds < 0) {
    return null;
  }

  const bootTime = now - uptimeSeconds * 1000;
  return Number.isFinite(bootTime) ? bootTime : null;
}
