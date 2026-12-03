// The low-storage banner and the alert before a job. `disk_status`
// (disk_guard.rs) reports free space on the disks holding the projects folder
// and the temp folder, and how much Fabric's own temp files use. Below 5 GB
// the app asks before a job starts; below 1 GB no job starts until space is
// freed. Plain functions, so Node tests can load them.
(root => {
  const LOW_BYTES = 5 * 1024 ** 3;
  const CRITICAL_BYTES = 1024 ** 3;
  // How often the app checks while it runs.
  const CHECK_MS = 60_000;
  // How often a save that failed for lack of space is retried (until it
  // saves: space can come back at any time).
  const RETRY_SAVE_MS = 30_000;
  // Other failures: a few retries further apart, then Fabric stops and says
  // so (the next change saves again). One that fails the same way every time
  // is retried once.
  const RETRY_OTHER_MS = [30_000, 120_000, 600_000];

  function formatBytes(bytes) {
    const value = Math.max(0, Number(bytes) || 0);
    if (value >= 1024 ** 3) return (value / 1024 ** 3).toFixed(1) + ' GB';
    if (value >= 1024 ** 2) return Math.round(value / 1024 ** 2) + ' MB';
    if (value >= 1024) return Math.round(value / 1024) + ' KB';
    return value + ' bytes';
  }

  // The smallest free figure among the volumes that answered, or null.
  function lowestFree(status) {
    const free = [status?.projects, status?.temp]
      .map(volume => volume?.free)
      .filter(value => Number.isFinite(value));
    return free.length ? Math.min(...free) : null;
  }

  function thresholds(status) {
    return {
      low: Number.isFinite(status?.low_bytes) ? status.low_bytes : LOW_BYTES,
      critical: Number.isFinite(status?.critical_bytes) ? status.critical_bytes : CRITICAL_BYTES,
    };
  }

  // 'ok', 'low' or 'critical'. An unknown figure counts as 'ok': a failed
  // check never blocks work.
  function level(status) {
    const free = lowestFree(status);
    if (free === null) return 'ok';
    const {low, critical} = thresholds(status);
    return free < critical ? 'critical' : free < low ? 'low' : 'ok';
  }

  // Before a job: run it, ask first, or refuse until space is freed.
  function gate(status) {
    return {ok: 'run', low: 'ask', critical: 'block'}[level(status)];
  }

  function tempText(status) {
    const temp = status?.fabric_temp;
    if (!temp?.items) return 'Fabric’s temporary files use no space now.';
    const removable = Math.max(0, (temp.bytes || 0) - (temp.in_use_bytes || 0));
    return 'Fabric’s temporary files use ' + formatBytes(temp.bytes) + (temp.in_use_bytes
      ? ' (' + formatBytes(removable) + ' can be cleaned up; the rest belongs to a running job).'
      : '.');
  }

  // Why a save failed: `storage` only when the disk (or a storage quota) is
  // full, from the store's own "disk full" message or the OS and web engine
  // errors for it; `repeats` when the same save would fail the same way
  // (a value too large to encode, a rejected request), so retrying on a timer
  // can't help.
  function saveFailure(error) {
    const name = String(error?.name ?? '');
    const text = String(error?.message ?? error ?? 'unknown error').trim() || 'unknown error';
    const storage = name === 'QuotaExceededError'
      || /disk (is )?full|no space left|not enough space|quota|ENOSPC|EDQUOT|storage ?full/i.test(text);
    const repeats = !storage && (error instanceof RangeError || error instanceof TypeError || name === 'RangeError' || name === 'TypeError'
      || /invalid string length|invalid array buffer length|array buffer allocation failed|out of memory|invalid|was deleted/i.test(text));
    const message = /^Couldn.t save/.test(text) ? text : 'Couldn’t save: ' + text.replace(/\.?$/, '.');
    return {message, storage, repeats};
  }

  // Milliseconds until retry number `attempt` (0 for the first) of a failed
  // save, or null to stop retrying.
  function retryDelay(failure, attempt) {
    if (failure?.storage) return RETRY_SAVE_MS;
    if (failure?.repeats) return attempt < 1 ? RETRY_SAVE_MS : null;
    return RETRY_OTHER_MS[attempt] ?? null;
  }

  // The banner above the chat, or null. A failed save shows first: it means
  // unsaved work is held in memory. `saveError` is a saveFailure (or its
  // message), with `retrying` false once Fabric has stopped retrying. Only a
  // full disk gets the storage advice and the Clean up button.
  function banner(status, saveError) {
    const free = lowestFree(status);
    const {critical} = thresholds(status);
    if (saveError) {
      const failure = typeof saveError === 'string' ? {...saveFailure(saveError), retrying: true} : saveError;
      const kept = ' Your latest changes are kept while Fabric stays open, and nothing already saved is lost.';
      if (failure.storage) {
        return {kind: 'save', cleanup: true, text: failure.message + kept + ' Free some space (or use Clean up) and Fabric saves again on its own.'};
      }
      return {kind: 'save', cleanup: false, text: failure.message + kept + (failure.retrying === false
        ? ' Fabric stopped retrying; it tries again when you next change something. If it keeps failing, export the scene to keep a copy.'
        : ' Fabric will try again shortly.')};
    }
    switch (level(status)) {
      case 'critical':
        return {kind: 'critical', cleanup: true, text: 'Only ' + formatBytes(free) + ' free on disk. Fabric won’t start new jobs until at least '
          + formatBytes(critical) + ' is free. ' + tempText(status)};
      case 'low':
        return {kind: 'low', cleanup: true, text: 'Disk space is low: ' + formatBytes(free) + ' free. ' + tempText(status)};
      default:
        return null;
    }
  }

  // The alert before a job when space is low or critical.
  function prompt(status) {
    const free = lowestFree(status);
    const {critical} = thresholds(status);
    const blocked = level(status) === 'critical';
    const removable = Math.max(0, (status?.fabric_temp?.bytes || 0) - (status?.fabric_temp?.in_use_bytes || 0));
    const canCleanup = !!(status?.fabric_temp?.items && removable > 0);
    return {
      heading: blocked ? 'Not enough disk space' : 'Disk space is low',
      available: formatBytes(free),
      detail: blocked
        ? 'Free at least ' + formatBytes(critical) + ' before starting this job.'
        : 'Blender and downloads may need several GB of working space.',
      usage: canCleanup ? formatBytes(removable) + ' of temporary files can be removed.' : 'No temporary files to remove.',
      canContinue: !blocked,
      canCleanup,
      cleanupLabel: canCleanup ? 'Clean up' : 'Check again',
    };
  }

  // A sentence for the cleanup result.
  function cleanupText(result) {
    const swept = result?.swept;
    if (!swept?.removed_items) return 'There were no Fabric temporary files to remove.';
    return 'Removed ' + swept.removed_items + ' temporary ' + (swept.removed_items === 1 ? 'item' : 'items')
      + ' and freed ' + formatBytes(swept.freed_bytes) + '.';
  }

  const api = {LOW_BYTES, CRITICAL_BYTES, CHECK_MS, RETRY_SAVE_MS, RETRY_OTHER_MS, saveFailure, retryDelay, formatBytes, lowestFree, level, gate, banner, prompt, cleanupText};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricDisk = api;
})(typeof window === 'undefined' ? globalThis : window);
