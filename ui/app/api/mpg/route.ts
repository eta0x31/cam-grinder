import { mpgReader, type MpgMessage } from "@/lib/server/mpg";
import { motionHub, type MotionEvent, type MotionState } from "@/lib/server/motion";
import { pendantHub, type PendantState } from "@/lib/server/pendant";

type StreamMessage =
  | MpgMessage
  | { type: "pendant"; pendant: PendantState }
  | { type: "motion"; motion: MotionState }
  | { type: "motionEvent"; event: MotionEvent };

/**
 * Server-Sent Events stream of MPG handwheel activity.
 *
 *   data: {"type":"status","connected":true,"device":"/dev/input/..."}
 *   data: {"type":"delta","delta":-3}
 *   data: {"type":"pendant","pendant":{"axis":"X","multiplier":10,...}}
 *   data: {"type":"motion","motion":{"present":true,"xEnabled":false,...}}
 *   data: {"type":"motionEvent","event":{"event":"homed","axis":"x"}}
 *
 * Deltas are detent counts (signed) since the previous message.
 */
export async function GET(request: Request) {
  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | null = null;
  let keepAlive: NodeJS.Timeout | null = null;

  const cleanup = () => {
    unsubscribe?.();
    unsubscribe = null;
    if (keepAlive) clearInterval(keepAlive);
    keepAlive = null;
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (msg: StreamMessage) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(msg)}\n\n`));
        } catch {
          cleanup();
        }
      };
      const offMpg = mpgReader.subscribe(send);
      const offPendant = pendantHub.subscribe((pendant) =>
        send({ type: "pendant", pendant }),
      );
      const offMotion = motionHub.subscribe(({ state, event }) => {
        if (state) send({ type: "motion", motion: state });
        if (event) send({ type: "motionEvent", event });
      });
      unsubscribe = () => {
        offMpg();
        offPendant();
        offMotion();
      };
      keepAlive = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          cleanup();
        }
      }, 15000);
      request.signal.addEventListener("abort", () => {
        cleanup();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      });
    },
    cancel: cleanup,
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
