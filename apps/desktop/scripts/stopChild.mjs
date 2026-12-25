/** Asks a child to stop, and kills that one process if it has not within `limit` ms, so a script never waits on it for good. */
export async function stopChild(child, name, limit = 10_000) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  let timer;
  const exited = new Promise(resolve => child.once("exit", () => resolve(true)));
  const waited = () => Promise.race([exited, new Promise(resolve => { timer = setTimeout(resolve, limit, false); })])
    .finally(() => clearTimeout(timer));
  child.kill();
  if (await waited()) return;
  console.error(`${name} (PID ${child.pid}) did not stop within ${limit / 1000}s, so it was killed.`);
  child.kill("SIGKILL");
  if (!await waited()) console.error(`${name} (PID ${child.pid}) is still running.`);
}
