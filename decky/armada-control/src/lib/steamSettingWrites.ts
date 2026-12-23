const WRITE_GRACE_MS = 5000;

// Native setters can acknowledge before their read caches advance. Keep the
// values Steam may still echo, including intermediate choices in a burst.
export class SteamSettingWrites<Key, Value> {
  private readonly pending = new Map<Key, { value: Value; previous: Set<Value>; expires: number }>();
  private readonly queues = new Map<Key, Promise<void>>();

  read(key: Key, native: Value | undefined): Value | undefined {
    return this.reconcile(key, native, this.pending.get(key));
  }

  async readAsync(key: Key, read: () => Promise<Value | undefined>): Promise<Value | undefined> {
    const before = this.pending.get(key);
    const native = await read();
    // A read started before a newer write cannot acknowledge or invalidate it.
    return this.reconcile(key, native, before);
  }

  private reconcile(key: Key, native: Value | undefined, before: ReturnType<typeof this.pending.get>): Value | undefined {
    const written = this.pending.get(key);
    if (!written) return native;
    if (Date.now() < written.expires && (written !== before || native === undefined
      || (!Object.is(written.value, native) && (!written.previous.size || written.previous.has(native))))) return written.value;
    this.pending.delete(key);
    return native;
  }

  async write(key: Key, value: Value, read: () => Value | undefined | Promise<Value | undefined>,
    write: () => unknown): Promise<void> {
    const queued = this.queues.get(key);
    const task = (async () => {
      await queued?.catch(() => {});
      // Take the raw snapshot; a reconciled read would lose the stale baseline.
      const native = await read();
      const previous = this.pending.get(key);
      await write();
      const now = Date.now();
      const stale = previous && now < previous.expires ? new Set([...previous.previous, previous.value]) : new Set<Value>();
      if (native !== undefined) stale.add(native);
      for (const [id, pending] of this.pending) if (now >= pending.expires) this.pending.delete(id);
      this.pending.set(key, { value, previous: stale, expires: now + WRITE_GRACE_MS });
    })();
    this.queues.set(key, task);
    try {
      await task;
    } finally {
      if (this.queues.get(key) === task) this.queues.delete(key);
    }
  }
}
