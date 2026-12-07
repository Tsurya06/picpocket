/**
 * Thin wrapper over expo-task-manager / expo-background-task.
 *
 * Both background jobs (WhatsApp backup and folder sync) run through the same
 * platform worker, so they share this loader and the enable/disable helpers.
 * The modules are loaded lazily: an Expo Go build or a binary without the
 * native module must keep working in the foreground.
 */
export type BackgroundModules = {
  readonly BackgroundTask: typeof import('expo-background-task');
  readonly TaskManager: typeof import('expo-task-manager');
};

export const loadBackgroundModules = (): BackgroundModules | null => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const TaskManager = require('expo-task-manager') as typeof import('expo-task-manager');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const BackgroundTask = require('expo-background-task') as typeof import('expo-background-task');
    return { BackgroundTask, TaskManager };
  } catch {
    return null;
  }
};

export function backgroundSupported(): boolean {
  return loadBackgroundModules() !== null;
}

const defined = new Set<string>();

/** Registers the JS task once per process; safe to call from any screen. */
export function defineBackgroundTask(
  name: string,
  run: () => Promise<'success' | 'failed'>,
): boolean {
  if (defined.has(name)) return true;
  const modules = loadBackgroundModules();
  if (!modules) return false;
  try {
    modules.TaskManager.defineTask(name, async () => {
      try {
        const outcome = await run();
        return outcome === 'success'
          ? modules.BackgroundTask.BackgroundTaskResult.Success
          : modules.BackgroundTask.BackgroundTaskResult.Failed;
      } catch {
        return modules.BackgroundTask.BackgroundTaskResult.Failed;
      }
    });
    defined.add(name);
    return true;
  } catch {
    return false;
  }
}

/** Returns false when this build cannot schedule background work at all. */
export async function setBackgroundTaskEnabled(name: string, enabled: boolean): Promise<boolean> {
  const modules = loadBackgroundModules();
  if (!modules) return false;
  try {
    if (!enabled) {
      await modules.BackgroundTask.unregisterTaskAsync(name);
      return true;
    }
    // The real schedule (time / weekday) is checked inside the worker; 15 min is
    // Android's minimum periodic fallback alongside the exact AlarmManager wake-up.
    await modules.BackgroundTask.registerTaskAsync(name, { minimumInterval: 15 });
    return true;
  } catch {
    return false;
  }
}

/** Debug builds can ask the system worker to run once, right now. */
export async function triggerBackgroundWorkerNow(): Promise<boolean> {
  const modules = loadBackgroundModules();
  if (!modules) return false;
  try {
    return await modules.BackgroundTask.triggerTaskWorkerForTestingAsync();
  } catch {
    return false;
  }
}
