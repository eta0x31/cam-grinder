import { motionHub } from "@/lib/server/motion";

/**
 * Motion commands from the UI (state is streamed by /api/mpg):
 *
 *   POST {"sp":[[t,x,a],...]}   setpoints of the UI motion model
 *                               (t = motion time s, x mm, a deg; motor coords)
 *   POST {"cmd":"homeX"}        enable X; the ClearPath drive homes itself
 *   POST {"cmd":"halt"}         soft E-stop: stop dead, report position
 *   POST {"cmd":"resume"}       accept setpoints again after a halt
 *   POST {"cmd":"resetDrive","axis":"x"|"a"}
 *                               motor error: disable the drive to clear its
 *                               fault (X stays off until Home X, A comes back)
 *   POST {"limits":{"axis":"x","speed":50,"accel":800}}   acceleration test:
 *                               raise the daemon's limits for one axis
 *   POST {"limits":{"axis":"x","reset":true}}             back to config.yaml
 *   POST {"test":{"armed":true,"xHz":1000,"aHz":-500}}
 *                               motor test heartbeat (Settings > Motor test):
 *                               signed step rates; output only while the
 *                               pendant Enable button is held
 */
export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }

  if (Array.isArray(body.sp)) {
    const points: [number, number, number][] = [];
    for (const p of body.sp) {
      if (
        Array.isArray(p) &&
        p.length === 3 &&
        p.every((v) => typeof v === "number" && Number.isFinite(v))
      ) {
        points.push(p as [number, number, number]);
      }
    }
    motionHub.setpoints(points);
    return Response.json({ ok: true });
  }

  if (body.limits && typeof body.limits === "object") {
    const l = body.limits as Record<string, unknown>;
    if (l.axis !== "x" && l.axis !== "a") {
      return Response.json({ error: "invalid axis" }, { status: 400 });
    }
    const speed = Number(l.speed);
    const accel = Number(l.accel);
    const valid = speed > 0 && accel > 0 && Number.isFinite(speed + accel);
    await motionHub.setLimitOverride(l.axis, l.reset || !valid ? null : { speed, accel });
    return Response.json({ ok: true });
  }

  if (body.test && typeof body.test === "object") {
    const t = body.test as Record<string, unknown>;
    motionHub.motorTest({
      armed: t.armed === true,
      xHz: Number(t.xHz) || 0,
      aHz: Number(t.aHz) || 0,
    });
    return Response.json({ ok: true });
  }

  switch (body.cmd) {
    case "homeX":
      return motionHub.homeX()
        ? Response.json({ ok: true })
        : Response.json({ error: "motion output not available" }, { status: 409 });
    case "halt":
      motionHub.halt();
      return Response.json({ ok: true });
    case "resume":
      motionHub.resume();
      return Response.json({ ok: true });
    case "resetDrive":
      if (body.axis !== "x" && body.axis !== "a") {
        return Response.json({ error: "invalid axis" }, { status: 400 });
      }
      motionHub.resetDrive(body.axis);
      return Response.json({ ok: true });
  }
  return Response.json({ error: "unknown command" }, { status: 400 });
}
