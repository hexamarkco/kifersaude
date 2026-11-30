const operations = new Set<Promise<void>>();

export function trackPageReloadOperation(operation: Promise<void>): void {
  operations.add(operation);
  const release = () => { operations.delete(operation); };
  void operation.then(release, release);
}

export async function runAfterPageReloadOperations<T>(action: () => T): Promise<T> {
  while (operations.size > 0) {
    await Promise.allSettled(operations);
  }
  return action();
}
