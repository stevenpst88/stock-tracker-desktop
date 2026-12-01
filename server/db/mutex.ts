/** 最簡單的 FIFO 非同步鎖：同一時間只有一個 holder */
export class Mutex {
  private tail: Promise<void> = Promise.resolve();
  private locked = false;

  get isLocked(): boolean {
    return this.locked;
  }

  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>(r => { release = r; });
    await prev;
    this.locked = true;
    try {
      return await fn();
    } finally {
      this.locked = false;
      release();
    }
  }

  /** 等目前排隊中的 holder 都結束（不佔鎖） */
  async idle(): Promise<void> {
    while (this.locked) await this.tail;
  }
}
