import { mpgReader } from "@/lib/server/mpg";
import { pendantHub } from "@/lib/server/pendant";

/**
 * Pendant actions from the UI (state itself is streamed by /api/mpg):
 *
 *   POST {"action":"limit"}   a handwheel detent was blocked by a soft limit
 *                             -> the worklight blinks briefly
 *   POST {"action":"lock","locked":true}
 *                             the UI latched / cleared a soft or motor-error
 *                             E-stop -> the worklight is off while locked
 *   POST {"action":"simulate","axis":"X"|"A"|null,"multiplier":1|10|100,
 *         "estopOk":true,"enable":true,"hlfbX":false,"hlfbA":true}
 *                             dev only, without hardware: fake the switches
 *   POST {"action":"detents","delta":5}
 *                             dev only, without hardware: fake handwheel detents
 */
export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }

  if (body.action === "limit") {
    pendantHub.limitHit();
    return Response.json({ ok: true });
  }

  if (body.action === "lock" && typeof body.locked === "boolean") {
    pendantHub.setLocked(body.locked);
    return Response.json({ ok: true });
  }

  if (body.action === "detents" && typeof body.delta === "number") {
    // Dev only, without hardware: fake handwheel detents.
    return mpgReader.simulateDelta(Math.trunc(body.delta))
      ? Response.json({ ok: true })
      : Response.json({ error: "simulation not available" }, { status: 409 });
  }

  if (body.action === "simulate") {
    const patch: Parameters<typeof pendantHub.simulate>[0] = {};
    if ("axis" in body) {
      patch.axis = body.axis === "X" || body.axis === "A" ? body.axis : null;
    }
    if (body.multiplier === 1 || body.multiplier === 10 || body.multiplier === 100) {
      patch.multiplier = body.multiplier;
    }
    if (typeof body.estopOk === "boolean") patch.estopOk = body.estopOk;
    if (typeof body.enable === "boolean") patch.enable = body.enable;
    if (typeof body.hlfbX === "boolean") patch.hlfbX = body.hlfbX;
    if (typeof body.hlfbA === "boolean") patch.hlfbA = body.hlfbA;
    const ok = pendantHub.simulate(patch);
    return ok
      ? Response.json({ ok: true })
      : Response.json({ error: "simulation not available" }, { status: 409 });
  }

  return Response.json({ error: "unknown action" }, { status: 400 });
}
