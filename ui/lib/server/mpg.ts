import { createReadStream, type ReadStream } from "node:fs";
import { readdir } from "node:fs/promises";

/**
 * MPG handwheel reader (server side only).
 *
 * The quadrature decoding is done by the kernel: the `rotary-encoder` device
 * tree overlay (see deploy/setup.sh) turns the encoder on GPIO5/GPIO6 into a
 * Linux input device that emits one EV_REL/REL_X event (+1 / -1) per detent.
 * This module reads those raw `struct input_event`s and fans the detent deltas
 * out to all subscribers (the SSE route).
 *
 * When the device does not exist (dev Mac, overlay missing) it keeps retrying,
 * so the handwheel shows up as soon as it becomes available.
 */

const INPUT_BY_PATH = "/dev/input/by-path";
/** by-path entry created by the overlay: platform-rotary@<pin_a>-event. */
const DEVICE_MATCH = /^platform-rotary@[0-9a-f]+-event$/;
const RETRY_MS = 2000;

/** struct input_event on 64-bit Linux: timeval (16) + type (2) + code (2) + value (4). */
const EVENT_SIZE = 24;
const EV_REL = 0x02;
const REL_X = 0x00;

export type MpgMessage =
  | { type: "status"; connected: boolean; device: string | null }
  | { type: "delta"; delta: number };

type Listener = (msg: MpgMessage) => void;

class MpgReader {
  private listeners = new Set<Listener>();
  private stream: ReadStream | null = null;
  private device: string | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private pending = Buffer.alloc(0);

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn({ type: "status", connected: this.stream != null, device: this.device });
    if (!this.stream && !this.retryTimer) void this.open();
    return () => {
      this.listeners.delete(fn);
    };
  }

  /** Dev only (no hardware): inject handwheel detents. */
  simulateDelta(delta: number): boolean {
    if (process.env.NODE_ENV === "production" || this.stream) return false;
    this.emit({ type: "delta", delta });
    return true;
  }

  private emit(msg: MpgMessage) {
    for (const fn of this.listeners) fn(msg);
  }

  private async findDevice(): Promise<string | null> {
    try {
      const entries = await readdir(INPUT_BY_PATH);
      const hit = entries.find((e) => DEVICE_MATCH.test(e));
      return hit ? `${INPUT_BY_PATH}/${hit}` : null;
    } catch {
      return null;
    }
  }

  private scheduleRetry() {
    if (this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.open();
    }, RETRY_MS);
  }

  private async open() {
    if (this.stream) return;
    const device = await this.findDevice();
    if (!device) {
      this.scheduleRetry();
      return;
    }
    const stream = createReadStream(device, { highWaterMark: EVENT_SIZE * 64 });
    this.stream = stream;
    this.device = device;
    this.pending = Buffer.alloc(0);

    stream.on("open", () => {
      this.emit({ type: "status", connected: true, device });
    });
    stream.on("data", (chunk) => this.onData(chunk as Buffer));
    const close = (err?: Error) => {
      if (this.stream !== stream) return;
      if (err) console.error(`[mpg] ${device}: ${err.message}`);
      this.stream = null;
      this.device = null;
      this.emit({ type: "status", connected: false, device: null });
      this.scheduleRetry();
    };
    stream.on("error", close);
    stream.on("close", () => close());
  }

  private onData(chunk: Buffer) {
    const buf = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    let delta = 0;
    let off = 0;
    for (; off + EVENT_SIZE <= buf.length; off += EVENT_SIZE) {
      const type = buf.readUInt16LE(off + 16);
      const code = buf.readUInt16LE(off + 18);
      if (type === EV_REL && code === REL_X) delta += buf.readInt32LE(off + 20);
    }
    this.pending = Buffer.from(buf.subarray(off));
    if (delta !== 0) this.emit({ type: "delta", delta });
  }
}

// Survive Next.js dev hot reloads: one reader per process.
const g = globalThis as unknown as { __camGrinderMpg?: MpgReader };
export const mpgReader: MpgReader = (g.__camGrinderMpg ??= new MpgReader());
