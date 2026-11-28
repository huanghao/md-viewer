const POLL_INTERVAL_MS = 5000;

export function scheduleWorkspacePolling(scan: () => Promise<void>): void {
  let timer: number | undefined;
  let running = false;
  let resumePending = false;

  const poll = async () => {
    if (document.hidden || running) return;

    running = true;
    try {
      await scan();
    } finally {
      running = false;
      if (resumePending) {
        resumePending = false;
        void poll();
      }
    }
  };

  const startTimer = () => {
    timer ??= window.setInterval(() => void poll(), POLL_INTERVAL_MS);
  };

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      window.clearInterval(timer);
      timer = undefined;
      resumePending = false;
      return;
    }

    startTimer();
    // An in-flight scan can contain data from before the tab was hidden.
    if (running) resumePending = true;
    else void poll();
  });

  // Startup hydration already runs the initial scan.
  if (!document.hidden) startTimer();
}
