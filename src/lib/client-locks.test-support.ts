/** Doble solo para los procesos de node:test sin Web Locks (Node 22). */
export function provideTestLocks() {
  if (navigator.locks) return;
  const queues = new Map<string, Promise<void>>();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request(name: string, operation: () => Promise<unknown>) {
        const previous = queues.get(name) ?? Promise.resolve();
        const result = previous.then(operation);
        queues.set(name, result.then(() => undefined, () => undefined));
        return result;
      },
    },
  });
}
