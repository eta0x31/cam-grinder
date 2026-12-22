// motiond - real-time step/dir/enable output for the Cam Grinder (Raspberry Pi 5).
//
// Started and supervised by ui/lib/server/motion.ts. Owns the X and A driver
// outputs (pin map: docs/pinout.md) through ONE RP1 PIO state machine, so both
// axes share one hardware-timed timeline.
//
// Motion input is a stream of timestamped position setpoints from the UI's
// motion model. They are buffered (--buffer-ms) and replayed on the PIO clock:
//   setpoints -> playback clock (buffered) -> linear interpolation
//     -> per-axis limiter (hard speed/accel limits, safety net)
//     -> exact step times inside each 1 ms segment -> edge stream -> PIO (DMA).
// Generation runs LOOKAHEAD_S ahead of the PIO's real position, which the PIO
// reports back through progress marks in its RX FIFO.
//
// The daemon does not care about absolute coordinates: the UI keeps the stream
// continuous (re-zeroing shifts an offset on its side). Whenever an axis starts
// stepping (enabled, homing finished, E-stop cleared) or the stream restarts,
// the axis adopts the current setpoint WITHOUT stepping.
//
// Protocol (one command per line):
//   stdin   sp <t_s> <x_mm> <a_deg>      setpoint, t = UI motion time (s)
//           enable x|a 0|1               driver enable output
//           home x                       (re)enable X; ClearPath homes on its
//                                        own; no steps until `homed x`
//           homed x                      homing finished (the server sees the
//                                        drive's HLFB go high): X steps again
//           halt                         stop dead, drop queued setpoints,
//                                        report the position (soft E-stop)
//           resume                       accept setpoints again after halt
//           estop 0|1                    1: all drivers disabled, no steps
//           cfg <xSteps/mm> <aSteps/deg> <xVmax> <xAmax> <aVmax> <aAmax>
//           test 0|1                     step-output test (Settings > Motor
//                                        test): setpoints are ignored, each
//                                        axis runs at a constant step rate
//           tv <x_hz> <a_hz>             test step rates (signed = direction),
//                                        ramped at the axis' hard accel;
//                                        steps go out regardless of EN
//           quit
//   stdout  {"type":"ready"}
//           {"type":"status",...}        every 100 ms (test: xHz/aHz = live rate)
//           {"type":"homed","axis":"x"}
//           {"type":"halted","x":mm,"a":deg}
//           {"type":"error","message":"..."}   fatal, followed by exit

#include <errno.h>
#include <fcntl.h>
#include <getopt.h>
#include <stdarg.h>
#include <math.h>
#include <sched.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>

#include "piolib.h"
#include "stepgen.pio.h"

// --- PIO word format ---------------------------------------------------------
#define PIN_BASE 9
#define PIN_COUNT 19
#define MARK_SHIFT 19
#define DELAY_SHIFT 20
#define DELAY_MAX 4095
#define WORD_OVERHEAD 8
#define WORD_MAX (DELAY_MAX + WORD_OVERHEAD)
#define BIT(gpio) (1u << ((gpio) - PIN_BASE))

#define TICK_HZ_WANTED 20e6
#define SEG_S 0.001          // planner segment
#define LOOKAHEAD_S 0.030    // generated ahead of the PIO
#define MARK_S 0.001         // progress mark interval
#define STATUS_S 0.1
#define XFER_BYTES 16384
#define XFER_BUFS 4

// Pins (BCM), docs/pinout.md.
#define X_STEP 17
#define X_DIR 27
#define X_EN 22
#define A_STEP 10
#define A_DIR 9
#define A_EN 11

static struct {
    double x_spm, a_spd;            // steps per mm / per degree
    double x_vmax, x_amax, a_vmax, a_amax;
    double buffer_s;
    double pw_us, setup_us, hold_us;
    double pw_min_us, off_comp_us;
    int x_inv, a_inv, en_low;
} opt = {
    .x_spm = 800, .a_spd = 1200.0 / 360.0,
    .x_vmax = 150, .x_amax = 500, .a_vmax = 720, .a_amax = 1800,
    .buffer_s = 0.1,
    .pw_us = 2.5, .setup_us = 5, .hold_us = 2,
    // Adaptive pulse width (see axis_step): never below 1 µs; the driver
    // board's transistor turns off ~0.75-1.5 µs late (storage time), which
    // stretches every pulse at the opto by about that much.
    .pw_min_us = 1.0, .off_comp_us = 0.75,
};

static void emit(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
static void emit(const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    vprintf(fmt, ap);
    va_end(ap);
    putchar('\n');
    fflush(stdout);
}

static void fatal(const char *msg) {
    emit("{\"type\":\"error\",\"message\":\"%s\"}", msg);
    exit(2);
}

// --- Edges -------------------------------------------------------------------
typedef struct { int64_t tick; uint32_t mask, level; } Edge;
static Edge *edges;
static size_t n_edges, cap_edges;

static void edge_push(int64_t tick, uint32_t mask, int high) {
    if (n_edges == cap_edges) {
        cap_edges = cap_edges ? cap_edges * 2 : 4096;
        edges = realloc(edges, cap_edges * sizeof(Edge));
        if (!edges) fatal("out of memory");
    }
    edges[n_edges++] = (Edge){tick, mask, high ? mask : 0};
}

static int edge_cmp(const void *a, const void *b) {
    const Edge *x = a, *y = b;
    return (x->tick > y->tick) - (x->tick < y->tick);
}

static int64_t T_PW, T_PW_MIN, T_OFF_COMP, T_SETUP, T_HOLD, T_MINPER;
static double tick_hz;
// Highest step rate the planner may demand (steps/s): 95 % of 1 / T_MINPER.
// Demanding more makes axis_step() push every step later than planned; the
// backlog of edges beyond the horizon then grows without bound (the daemon
// slowed down, starved the PIO and finally died "out of memory" on a fast X
// return: 100 mm/s x 6500 steps/mm = 650 kHz vs. 200 kHz).
static double max_step_hz;
static int64_t max64(int64_t a, int64_t b) { return a > b ? a : b; }

// --- Axes --------------------------------------------------------------------
typedef struct {
    const char *name;
    int step_pin, dir_pin, en_pin;
    double *spu;           // steps per unit (mm or deg)
    double *vmax, *amax;   // hard limits (units/s, units/s²)
    int *inv;
    double pos, vel;       // commanded position / velocity (units)
    int dir;               // current logical DIR (+1/-1)
    int64_t last_rise;
    int enabled;           // requested EN state
    int en_out;            // EN level currently in the stream (-1 = unknown)
    int stepping, was_stepping;
    uint64_t steps;
    double tv, thz, tpos;  // test mode: target / current rate (steps/s), position (steps)
} Axis;

static Axis X = {"x", X_STEP, X_DIR, X_EN, &opt.x_spm, &opt.x_vmax, &opt.x_amax, &opt.x_inv,
                 0, 0, 1, INT64_MIN / 4, 0, -1, 0, 0, 0, 0, 0, 0};
static Axis A = {"a", A_STEP, A_DIR, A_EN, &opt.a_spd, &opt.a_vmax, &opt.a_amax, &opt.a_inv,
                 0, 0, 1, INT64_MIN / 4, 0, -1, 0, 0, 0, 0, 0, 0};

static void axis_step(Axis *ax, int64_t ts, int d) {
    int64_t t = ts;
    if (d != ax->dir) {
        int64_t dir_t = max64(t - T_SETUP, ax->last_rise + T_PW + T_HOLD);
        int level = (d > 0) ^ *ax->inv;
        edge_push(dir_t, BIT(ax->dir_pin), level);
        ax->dir = d;
        t = max64(t, dir_t + T_SETUP);
    }
    t = max64(t, ax->last_rise + T_MINPER);
    // Pulse width: the full 2.5 µs at normal rates; at high rates shrink it
    // so the ClearPath input still sees a long enough LOW phase. Target: the
    // stretched pulse (width + turn-off delay) ends at half the period.
    // 200 kHz: 1.75 µs electrical -> ~2.5-3 µs on / ~2-2.5 µs off at the opto
    // (ClearPath minimum: 0.75 µs each).
    int64_t pw = (t - ax->last_rise) / 2 - T_OFF_COMP;
    pw = pw > T_PW ? T_PW : pw < T_PW_MIN ? T_PW_MIN : pw;
    edge_push(t, BIT(ax->step_pin), 1);
    edge_push(t + pw, BIT(ax->step_pin), 0);
    ax->last_rise = t;
    ax->steps++;
}

// Steps for a linear move p0 -> p1 (in steps) between ticks t0 and t1.
static void axis_segment(Axis *ax, double p0, double p1, double t0, double t1) {
    if (p1 > p0) {
        for (int64_t k = (int64_t)floor(p0) + 1; k <= (int64_t)floor(p1); k++)
            axis_step(ax, llround(t0 + (k - p0) / (p1 - p0) * (t1 - t0)), +1);
    } else if (p1 < p0) {
        for (int64_t k = (int64_t)floor(p0); k > (int64_t)floor(p1); k--)
            axis_step(ax, llround(t0 + (p0 - k) / (p0 - p1) * (t1 - t0)), -1);
    }
}

// Same trapezoidal follower as ui/lib/machine/motion.ts `stepToward`.
static double approach(double v, double vdes, double dv) {
    return vdes > v ? fmin(vdes, v + dv) : fmax(vdes, v - dv);
}
static void follow(Axis *ax, double target, double dt) {
    double a = fmax(*ax->amax, 1e-6), dist = target - ax->pos;
    double vmax = fmin(*ax->vmax, max_step_hz / *ax->spu);
    if (fabs(dist) < 1e-9 && fabs(ax->vel) <= a * dt) { ax->pos = target; ax->vel = 0; return; }
    double dir = dist > 0 ? 1 : -1;
    double vstop = sqrt(2 * a * fabs(dist));
    double nv = approach(ax->vel, dir * fmin(vmax, vstop), a * dt);
    double np = ax->pos + nv * dt;
    if ((target - np) * dir <= 0) { ax->pos = target; ax->vel = 0; return; }
    ax->pos = np;
    ax->vel = nv;
}

// --- Setpoint queue + playback clock ----------------------------------------
typedef struct { double t, p[2]; } Sp;
#define QN 16384
static Sp q[QN];
static int qh, qn;
#define QAT(i) q[(qh + (i)) % QN]
static double pc;              // playback clock (UI motion time)
static int anchored, starved, resync_pending = 1, halted;
static uint64_t starve_count;

static void queue_reset(void) { qh = qn = 0; anchored = 0; starved = 0; }

static int test_mode_active(void);
static void sp_push(double t, double x, double a) {
    if (halted || test_mode_active()) return;
    if (qn > 0) {
        double lt = QAT(qn - 1).t;
        if (t <= lt) {
            if (t < lt - 1e-6) { queue_reset(); resync_pending = 1; } // UI restarted
            else return;                                             // duplicate
        } else if (t > lt + 0.5) {
            queue_reset(); resync_pending = 1;                       // stream gap
        }
    }
    if (qn == QN) { qh = (qh + 1) % QN; qn--; }
    QAT(qn) = (Sp){t, {x, a}};
    qn++;
    if (!anchored) { pc = t - opt.buffer_s; anchored = 1; starved = 0; }
}

// Advance the playback clock by dt; returns 1 and the target when available.
static int playback(double dt, double out[2]) {
    if (!anchored || qn == 0) return 0;
    double last_t = QAT(qn - 1).t, depth = last_t - pc;
    if (starved) {
        if (depth >= opt.buffer_s) starved = 0;
    } else {
        double rate = 1 + fmax(-0.002, fmin(0.002, 0.02 * (depth - opt.buffer_s)));
        pc += dt * rate;
        if (pc >= last_t) { pc = last_t; starved = 1; starve_count++; }
    }
    while (qn >= 2 && QAT(1).t <= pc) { qh = (qh + 1) % QN; qn--; }
    Sp *s0 = &QAT(0);
    if (qn == 1 || pc <= s0->t) { out[0] = s0->p[0]; out[1] = s0->p[1]; return 1; }
    Sp *s1 = &QAT(1);
    double f = (pc - s0->t) / (s1->t - s0->t);
    for (int i = 0; i < 2; i++) out[i] = s0->p[i] + f * (s1->p[i] - s0->p[i]);
    return 1;
}

// --- Words / PIO -------------------------------------------------------------
static uint32_t *words;
static size_t n_words, cap_words;
static uint32_t open_pins;
static int64_t open_start;
#define MARK_RING (1 << 16)
static int64_t mark_tick[MARK_RING];
static uint32_t marks_set;
static int64_t next_mark, mark_every;

static void word_push(uint32_t pins, int64_t delay, int64_t start) {
    uint32_t mark = 0;
    if (start >= next_mark) {
        mark = 1u << MARK_SHIFT;
        mark_tick[marks_set++ % MARK_RING] = start;
        next_mark = start + mark_every;
    }
    if (n_words == cap_words) {
        cap_words = cap_words ? cap_words * 2 : 8192;
        words = realloc(words, cap_words * 4);
        if (!words) fatal("out of memory");
    }
    words[n_words++] = (pins & ((1u << PIN_COUNT) - 1)) | mark | ((uint32_t)delay << DELAY_SHIFT);
}

static void close_open_word(int64_t T) {
    int64_t dur = T - open_start;
    while (dur > WORD_MAX) {
        int64_t piece = WORD_MAX;
        if (dur - piece < WORD_OVERHEAD) piece = dur - WORD_OVERHEAD;
        word_push(open_pins, piece - WORD_OVERHEAD, T - dur);
        dur -= piece;
    }
    word_push(open_pins, dur - WORD_OVERHEAD, T - dur);
    open_start = T;
}

static void flush_edges(int64_t horizon) {
    qsort(edges, n_edges, sizeof(Edge), edge_cmp);
    size_t i = 0;
    while (i < n_edges && edges[i].tick < horizon) {
        int64_t T = max64(edges[i].tick, open_start + WORD_OVERHEAD);
        close_open_word(T);
        while (i < n_edges && edges[i].tick <= T) {
            open_pins = (open_pins & ~edges[i].mask) | edges[i].level;
            i++;
        }
    }
    memmove(edges, edges + i, (n_edges - i) * sizeof(Edge));
    n_edges -= i;
    // Keep the timeline (and the progress marks) running while idle: close the
    // open word at the horizon so the PIO always has words up to it.
    if (horizon != INT64_MAX && horizon - open_start > WORD_OVERHEAD) close_open_word(horizon);
}

static PIO pio;
static int sm;

static void send_words(void) {
    size_t off = 0, bytes = n_words * 4;
    while (off < bytes) {
        size_t chunk = bytes - off > XFER_BYTES ? XFER_BYTES : bytes - off;
        if (pio_sm_xfer_data(pio, sm, PIO_DIR_TO_SM, chunk, (uint8_t *)words + off) < 0)
            fatal("pio_sm_xfer_data failed");
        off += chunk;
    }
    n_words = 0;
}

static int64_t pio_tick; // last reported PIO position
static void read_progress(void) {
    int got = 0;
    uint32_t v = 0;
    while (!pio_sm_is_rx_fifo_empty(pio, sm)) { v = pio_sm_get(pio, sm); got = 1; }
    if (got) pio_tick = mark_tick[v % MARK_RING];
}

// --- Machine state -----------------------------------------------------------
static int estop;
// EN off time before X is re-enabled for a re-homing (the ClearPath homes on
// every enable).
#define HOME_EN_GAP_S 0.3
static int home_phase;          // 0 idle, 1 EN gap before re-enable, 2 homing
static double home_until;      // end of the EN gap (phase 1)

// Step-output test: 0 off, 1 running, 2 ramping down before leaving.
static int test_mode;
#define TEST_MAX_HZ 200000.0 // = 1 / (2 x pulse width), see T_MINPER

static int test_mode_active(void) { return test_mode != 0; }

static void update_stepping(Axis *ax) {
    ax->stepping = ax->enabled && !estop && !(ax == &X && home_phase);
}

static double gen_t; // timeline position of generation (s, PIO time)

// Test mode: constant step rate per axis, ramped at the axis' hard accel.
// Steps are output whatever the EN state (a scope works without drives); the
// E-stop stops them dead.
static void plan_test_segment(Axis **axes, double tk0, double tk1) {
    int still = 1;
    for (int i = 0; i < 2; i++) {
        Axis *ax = axes[i];
        int en_level = ax->enabled ^ opt.en_low;
        if (ax->en_out != en_level) {
            edge_push(llround(tk0), BIT(ax->en_pin), en_level);
            ax->en_out = en_level;
        }
        double tv = (estop || halted || test_mode == 2) ? 0 : ax->tv;
        if (estop || halted) ax->thz = 0;
        double v0 = ax->thz;
        double dv = fmax(*ax->amax * *ax->spu, 1.0) * SEG_S;
        ax->thz = approach(v0, tv, dv);
        double p0 = ax->tpos;
        ax->tpos += (v0 + ax->thz) / 2 * SEG_S;
        axis_segment(ax, p0, ax->tpos, tk0, tk1);
        if (ax->thz != 0) still = 0;
    }
    if (test_mode == 2 && still) {
        // Leave test mode: the motors moved, so adopt the next UI setpoint
        // without stepping (like a stream restart).
        test_mode = 0;
        queue_reset();
        resync_pending = 1;
        for (int i = 0; i < 2; i++) axes[i]->vel = 0;
    }
}

static void plan_segment(void) {
    double t0 = gen_t, t1 = gen_t + SEG_S;
    double tk0 = t0 * tick_hz, tk1 = t1 * tick_hz;

    // X homing sequence.
    if (home_phase == 1 && t0 >= home_until) {
        X.enabled = 1;
        home_phase = 2; // until `homed x` (HLFB, decided by the server)
    }

    Axis *axes[2] = {&X, &A};
    if (test_mode) {
        plan_test_segment(axes, tk0, tk1);
        gen_t = t1;
        return;
    }

    double target[2];
    int have = halted ? 0 : playback(SEG_S, target);
    for (int i = 0; i < 2; i++) {
        Axis *ax = axes[i];
        update_stepping(ax);
        int en_level = ax->enabled ^ opt.en_low;
        if (ax->en_out != en_level) {
            edge_push(llround(tk0), BIT(ax->en_pin), en_level);
            ax->en_out = en_level;
        }
        double tgt = have ? target[i] : ax->pos;
        if (have && (resync_pending || (ax->stepping && !ax->was_stepping))) {
            ax->pos = tgt; // adopt without stepping
            ax->vel = 0;
        }
        if (ax->stepping) {
            double p0 = ax->pos;
            follow(ax, tgt, SEG_S);
            axis_segment(ax, p0 * *ax->spu, ax->pos * *ax->spu, tk0, tk1);
        } else {
            ax->pos = tgt;
            ax->vel = 0;
        }
        ax->was_stepping = ax->stepping;
    }
    if (have) resync_pending = 0;
    gen_t = t1;
}

// --- Commands ----------------------------------------------------------------
static Axis *axis_by_name(const char *s) {
    return !strcmp(s, "x") ? &X : !strcmp(s, "a") ? &A : NULL;
}

static volatile sig_atomic_t stop_flag;

static void command(char *line) {
    char a1[16] = "", a2[16] = "";
    double t, x, a, v[6];
    if (sscanf(line, "sp %lf %lf %lf", &t, &x, &a) == 3) {
        sp_push(t, x, a);
    } else if (sscanf(line, "enable %15s %15s", a1, a2) == 2) {
        Axis *ax = axis_by_name(a1);
        if (ax && !(estop && a2[0] == '1')) {
            ax->enabled = a2[0] == '1';
            if (ax == &X && !ax->enabled) home_phase = 0;
        }
    } else if (sscanf(line, "homed %15s", a1) == 1 && !strcmp(a1, "x")) {
        if (home_phase == 2) {
            home_phase = 0;
            emit("{\"type\":\"homed\",\"axis\":\"x\"}");
        }
    } else if (sscanf(line, "home %15s", a1) == 1 && !strcmp(a1, "x")) {
        if (estop) return;
        if (X.enabled) { // toggle EN so the drive sees a fresh enable
            X.enabled = 0;
            home_phase = 1;
            home_until = gen_t + HOME_EN_GAP_S;
        } else {
            X.enabled = 1;
            home_phase = 2;
        }
    } else if (!strcmp(line, "halt")) {
        halted = 1;
        queue_reset();
        X.vel = A.vel = 0;
        emit("{\"type\":\"halted\",\"x\":%.6f,\"a\":%.6f}", X.pos, A.pos);
    } else if (!strcmp(line, "resume")) {
        halted = 0;
    } else if (sscanf(line, "estop %15s", a1) == 1) {
        estop = a1[0] == '1';
        if (estop) { X.enabled = A.enabled = 0; home_phase = 0; }
    } else if (sscanf(line, "cfg %lf %lf %lf %lf %lf %lf", &v[0], &v[1], &v[2], &v[3], &v[4], &v[5]) == 6) {
        for (int i = 0; i < 6; i++) if (!(v[i] > 0)) return;
        opt.x_spm = v[0]; opt.a_spd = v[1];
        opt.x_vmax = v[2]; opt.x_amax = v[3]; opt.a_vmax = v[4]; opt.a_amax = v[5];
    } else if (sscanf(line, "test %15s", a1) == 1) {
        if (a1[0] == '1') {
            if (!test_mode) {
                X.tpos = A.tpos = 0;
                X.thz = A.thz = X.tv = A.tv = 0;
                queue_reset();
            }
            test_mode = 1;
        } else if (test_mode) {
            test_mode = 2; // ramp down, then leave (plan_test_segment)
        }
    } else if (sscanf(line, "tv %lf %lf", &v[0], &v[1]) == 2) {
        for (int i = 0; i < 2; i++) v[i] = fmax(-TEST_MAX_HZ, fmin(TEST_MAX_HZ, v[i]));
        X.tv = v[0];
        A.tv = v[1];
    } else if (!strcmp(line, "quit")) {
        stop_flag = 1;
    }
}

static char inbuf[65536];
static size_t inlen;

static void read_stdin(void) {
    for (;;) {
        ssize_t n = read(0, inbuf + inlen, sizeof inbuf - 1 - inlen);
        if (n == 0) { stop_flag = 1; return; } // supervisor gone
        if (n < 0) return;                     // EAGAIN
        inlen += n;
        size_t start = 0;
        for (size_t i = 0; i < inlen; i++) {
            if (inbuf[i] == '\n') {
                inbuf[i] = 0;
                command(inbuf + start);
                start = i + 1;
            }
        }
        memmove(inbuf, inbuf + start, inlen - start);
        inlen -= start;
        if (inlen >= sizeof inbuf - 1) inlen = 0; // garbage line
    }
}

static void on_signal(int s) { (void)s; stop_flag = 1; }

static void usage(void) {
    fprintf(stderr,
            "motiond --x-spm N --a-spd N --x-vmax --x-amax --a-vmax --a-amax\n"
            "        [--buffer-ms 100] [--x-invert-dir] [--a-invert-dir] [--enable-active-low]\n");
}

int main(int argc, char **argv) {
    static struct option lo[] = {
        {"x-spm", 1, 0, 1}, {"a-spd", 1, 0, 2}, {"x-vmax", 1, 0, 3}, {"x-amax", 1, 0, 4},
        {"a-vmax", 1, 0, 5}, {"a-amax", 1, 0, 6}, {"buffer-ms", 1, 0, 7},
        {"x-invert-dir", 0, 0, 8}, {"a-invert-dir", 0, 0, 9}, {"enable-active-low", 0, 0, 10},
        {"help", 0, 0, 'h'}, {0, 0, 0, 0}};
    int c;
    while ((c = getopt_long(argc, argv, "h", lo, NULL)) != -1) {
        double v = optarg ? atof(optarg) : 0;
        switch (c) {
        case 1: opt.x_spm = v; break;
        case 2: opt.a_spd = v; break;
        case 3: opt.x_vmax = v; break;
        case 4: opt.x_amax = v; break;
        case 5: opt.a_vmax = v; break;
        case 6: opt.a_amax = v; break;
        case 7: opt.buffer_s = v / 1000; break;
        case 8: opt.x_inv = 1; break;
        case 9: opt.a_inv = 1; break;
        case 10: opt.en_low = 1; break;
        default: usage(); return c == 'h' ? 0 : 1;
        }
    }

    struct sched_param sp = {.sched_priority = 50};
    sched_setscheduler(0, SCHED_FIFO, &sp); // best effort (needs CAP_SYS_NICE)
    mlockall(MCL_CURRENT | MCL_FUTURE);

    pio = pio0;
    if (PIO_IS_ERR(pio)) fatal("PIO not available (/dev/pio0)");
    sm = pio_claim_unused_sm(pio, false);
    if (sm < 0) fatal("no free PIO state machine");
    uint offset = pio_add_program(pio, &stepgen_program);
    uint32_t clk = clock_get_hz(clk_sys);
    double div = clk / TICK_HZ_WANTED;
    tick_hz = clk / div;

    pio_sm_config cfg = stepgen_program_get_default_config(offset);
    sm_config_set_out_pins(&cfg, PIN_BASE, PIN_COUNT);
    sm_config_set_out_shift(&cfg, true, true, 32);
    sm_config_set_clkdiv(&cfg, div);
    const int pins[] = {X_STEP, X_DIR, X_EN, A_STEP, A_DIR, A_EN};
    for (int i = 0; i < 6; i++) {
        pio_gpio_init(pio, pins[i]);
        pio_sm_set_consecutive_pindirs(pio, sm, pins[i], 1, true);
    }
    pio_sm_init(pio, sm, offset, &cfg);
    pio_sm_exec(pio, sm, pio_encode_set(pio_y, 0));
    if (pio_sm_config_xfer(pio, sm, PIO_DIR_TO_SM, XFER_BYTES, XFER_BUFS) < 0)
        fatal("pio_sm_config_xfer failed");
    pio_sm_set_enabled(pio, sm, true);

    T_PW = llround(opt.pw_us * 1e-6 * tick_hz);
    T_PW_MIN = llround(opt.pw_min_us * 1e-6 * tick_hz);
    T_OFF_COMP = llround(opt.off_comp_us * 1e-6 * tick_hz);
    T_SETUP = llround(opt.setup_us * 1e-6 * tick_hz);
    T_HOLD = llround(opt.hold_us * 1e-6 * tick_hz);
    T_MINPER = 2 * T_PW;
    max_step_hz = 0.95 * tick_hz / T_MINPER;
    mark_every = llround(MARK_S * tick_hz);
    const int64_t margin = T_SETUP + T_PW + T_HOLD + 2;

    // Start with both drivers disabled; DIR "+" for both.
    open_pins = (opt.en_low ? BIT(X_EN) | BIT(A_EN) : 0) |
                (opt.x_inv ? 0 : BIT(X_DIR)) | (opt.a_inv ? 0 : BIT(A_DIR));
    X.en_out = A.en_out = opt.en_low;
    open_start = 0;

    fcntl(0, F_SETFL, fcntl(0, F_GETFL) | O_NONBLOCK);
    signal(SIGTERM, on_signal);
    signal(SIGINT, on_signal);
    signal(SIGPIPE, SIG_IGN);
    emit("{\"type\":\"ready\",\"tickHz\":%.0f}", tick_hz);

    double next_status = 0;
    // Watchdog: the PIO must keep consuming words. If it does not (e.g. the RP1
    // DMA channel is wedged after a process was SIGKILLed mid-transfer), report
    // it instead of hanging silently.
    int64_t seen_tick = -1;
    struct timespec now_ts;
    clock_gettime(CLOCK_MONOTONIC, &now_ts);
    double last_progress = now_ts.tv_sec + now_ts.tv_nsec * 1e-9;
    while (!stop_flag) {
        read_stdin();
        read_progress();
        clock_gettime(CLOCK_MONOTONIC, &now_ts);
        double wall = now_ts.tv_sec + now_ts.tv_nsec * 1e-9;
        if (pio_tick != seen_tick) {
            seen_tick = pio_tick;
            last_progress = wall;
        } else if (wall - last_progress > 2.0) {
            fatal("PIO output stalled (RP1 DMA stuck?) - reboot the Pi");
        }
        while (gen_t * tick_hz - pio_tick < LOOKAHEAD_S * tick_hz) plan_segment();
        flush_edges(llround(gen_t * tick_hz) - margin);
        send_words();
        if (gen_t >= next_status) {
            next_status = gen_t + STATUS_S;
            double depth = (anchored && qn) ? (QAT(qn - 1).t - pc) * 1e3 : 0;
            emit("{\"type\":\"status\",\"x\":%.6f,\"a\":%.6f,\"xEn\":%d,\"aEn\":%d,"
                 "\"homing\":%d,\"estop\":%d,\"halted\":%d,\"depthMs\":%.1f,\"starved\":%llu,"
                 "\"xSteps\":%llu,\"aSteps\":%llu,\"test\":%d,\"xHz\":%.1f,\"aHz\":%.1f}",
                 X.pos, A.pos, X.enabled, A.enabled, home_phase != 0, estop, halted, depth,
                 (unsigned long long)starve_count, (unsigned long long)X.steps,
                 (unsigned long long)A.steps, test_mode != 0, X.thz, A.thz);
        }
        usleep(1000);
    }

    // Shutdown: let queued steps finish, then disable both drivers.
    flush_edges(INT64_MAX);
    close_open_word(open_start + WORD_OVERHEAD);
    open_pins = (open_pins & ~(BIT(X_EN) | BIT(A_EN))) | (opt.en_low ? BIT(X_EN) | BIT(A_EN) : 0);
    word_push(open_pins, 0, open_start);
    send_words();
    for (int i = 0; i < 400 && !pio_sm_is_tx_fifo_empty(pio, sm); i++) usleep(500);
    usleep(2000);
    pio_sm_set_enabled(pio, sm, false);
    return 0;
}
