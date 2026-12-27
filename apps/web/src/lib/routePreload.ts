let runnerPreloaded = false;

export const loadRunnerPage = () =>
  import('../pages/RunnerPage').then((m) => ({ default: m.RunnerPage }));

export function preloadRunnerPage(): void {
  if (runnerPreloaded) return;
  runnerPreloaded = true;
  void loadRunnerPage().catch(() => {
    // Allow future hover/click retry if offline when preloaded
    runnerPreloaded = false;
  });
}
