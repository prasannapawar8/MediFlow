/**
 * Interval poller that never overlaps calls and pauses while the tab is hidden.
 *
 *   const poller = createPoller(load, POLL.queue);
 *   poller.start();              // runs immediately, then every intervalMs after each call settles
 *   await poller.refresh();      // run now (e.g. after a write action), reschedule
 *   return () => poller.stop();  // ALWAYS stop it in your view's cleanup
 *
 * `fn` may be async. Errors are caught and logged so the poller keeps going — render your
 * own error state inside `fn`.
 */
export function createPoller(fn, intervalMs, { immediate = true } = {}) {
  let timer = null;
  let running = false;
  let inflight = null;

  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const schedule = () => {
    clear();
    if (running && !document.hidden) timer = setTimeout(tick, intervalMs);
  };

  async function tick() {
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        await fn();
      } catch (err) {
        console.warn('[poller]', err);
      } finally {
        inflight = null;
      }
    })();
    await inflight;
    schedule();
  }

  const onVisibility = () => {
    if (!running) return;
    if (document.hidden) clear();
    else tick();
  };

  return {
    start() {
      if (running) return this;
      running = true;
      document.addEventListener('visibilitychange', onVisibility);
      if (immediate) tick();
      else schedule();
      return this;
    },
    stop() {
      running = false;
      clear();
      document.removeEventListener('visibilitychange', onVisibility);
      return this;
    },
    /** Run now and reschedule. Resolves when the call finishes. */
    async refresh() {
      clear();
      if (inflight) await inflight;
      await tick();
    },
    get running() {
      return running;
    },
  };
}

export default createPoller;
