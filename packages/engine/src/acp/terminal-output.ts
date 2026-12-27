/**
 * @primitive TerminalOutput
 * @invariants Keeps the newest `byteCap` bytes of a command's output, trimmed byte by byte from the start, never by
 * whole chunks only. `text()` never begins inside a multi-byte character.
 * @consumers `WorktreeBroker`
 */
export class TerminalOutput {
  private readonly chunks: Buffer[] = [];
  private totalBytes = 0;
  truncated = false;

  constructor(private readonly byteCap: number) {}

  append(chunk: Buffer): void {
    const { byteCap } = this;
    if (byteCap <= 0) {
      this.truncated = this.truncated || chunk.length > 0;
      return;
    }
    const incoming = chunk.length > byteCap ? chunk.subarray(chunk.length - byteCap) : chunk;
    if (incoming !== chunk) this.truncated = true;
    this.chunks.push(Buffer.from(incoming));
    this.totalBytes += incoming.length;
    while (this.totalBytes > byteCap && this.chunks.length > 0) {
      this.truncated = true;
      const head = this.chunks[0] as Buffer;
      const excess = this.totalBytes - byteCap;
      if (head.length <= excess) {
        this.chunks.shift();
        this.totalBytes -= head.length;
      } else {
        this.chunks[0] = Buffer.from(head.subarray(excess));
        this.totalBytes -= excess;
      }
    }
  }

  text(): string {
    let buf = Buffer.concat(this.chunks);
    if (this.truncated) {
      // Head trimming may cut a multi-byte UTF-8 sequence: skip orphan continuation bytes.
      let start = 0;
      while (start < Math.min(3, buf.length) && ((buf[start] as number) & 0xc0) === 0x80) {
        start += 1;
      }
      buf = buf.subarray(start);
    }
    return buf.toString('utf8');
  }
}
