// sqgen - constant-frequency STEP pulses on X_STEP (GPIO17) and A_STEP (GPIO10)
// for testing the ClearPath driver board. Driven by steptest.py.
//
// Pulse width matches motiond (2.5 us). One RP1 PIO state machine per pin,
// 20 MHz tick. DIR/EN pins are not touched.
//
// stdin:  f <hz>   set frequency (0 = off, pins low)
//         q        quit
// stdout: ok <actual_hz> <period_us>   after every change
//         err <message>

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "piolib.h"
#include "sqgen.pio.h"

#define X_STEP 17
#define A_STEP 10
#define TICK_HZ_WANTED 20e6
#define PW_US 2.5
#define MIN_PERIOD_FACTOR 2 // same minimum period as motiond: 2 x pulse width

static PIO pio;
static int sms[2];
static const int pins[2] = {X_STEP, A_STEP};
static uint offset;
static double tick_hz;
static uint32_t pw_ticks;
static int running;

static void sm_stop_low(int sm) {
    pio_sm_set_enabled(pio, sm, false);
    pio_sm_exec(pio, sm, pio_encode_set(pio_pins, 0));
}

static void sm_start(int sm, uint32_t low) {
    pio_sm_clear_fifos(pio, sm);
    pio_sm_restart(pio, sm);
    pio_sm_put(pio, sm, pw_ticks - 2);
    pio_sm_exec(pio, sm, pio_encode_pull(false, true));
    pio_sm_exec(pio, sm, pio_encode_mov(pio_isr, pio_osr));
    pio_sm_put(pio, sm, low);
    pio_sm_exec(pio, sm, pio_encode_pull(false, true));
    pio_sm_exec(pio, sm, pio_encode_mov(pio_x, pio_osr));
    pio_sm_exec(pio, sm, pio_encode_jmp(offset));
}

static void set_freq(double hz) {
    if (!(hz > 0)) {
        for (int i = 0; i < 2; i++) sm_stop_low(sms[i]);
        running = 0;
        printf("ok 0 0\n");
        fflush(stdout);
        return;
    }
    uint32_t min_period = MIN_PERIOD_FACTOR * pw_ticks;
    double p = tick_hz / hz;
    uint32_t period = p < min_period ? min_period : p > 4e9 ? 4000000000u : (uint32_t)llround(p);
    uint32_t low = period - pw_ticks - 6;
    if (running) {
        // Live update: the SM picks the new value up at the next period start.
        // If the FIFO is still full (very low frequency), restart instead.
        int full = 0;
        for (int i = 0; i < 2; i++) full |= pio_sm_is_tx_fifo_full(pio, sms[i]);
        if (!full) {
            for (int i = 0; i < 2; i++) pio_sm_put(pio, sms[i], low);
        } else {
            for (int i = 0; i < 2; i++) sm_stop_low(sms[i]);
            running = 0;
        }
    }
    if (!running) {
        for (int i = 0; i < 2; i++) sm_start(sms[i], low);
        for (int i = 0; i < 2; i++) pio_sm_set_enabled(pio, sms[i], true);
        running = 1;
    }
    printf("ok %.3f %.3f\n", tick_hz / period, period / tick_hz * 1e6);
    fflush(stdout);
}

int main(void) {
    pio = pio0;
    if (PIO_IS_ERR(pio)) { printf("err PIO not available (/dev/pio0) - is motiond still running?\n"); return 2; }
    offset = pio_add_program(pio, &sqgen_program);
    uint32_t clk = clock_get_hz(clk_sys);
    double div = clk / TICK_HZ_WANTED;
    tick_hz = clk / div;
    pw_ticks = (uint32_t)llround(PW_US * 1e-6 * tick_hz);

    for (int i = 0; i < 2; i++) {
        int sm = pio_claim_unused_sm(pio, false);
        if (sm < 0) { printf("err no free PIO state machine\n"); return 2; }
        sms[i] = sm;
        pio_sm_config cfg = sqgen_program_get_default_config(offset);
        sm_config_set_set_pins(&cfg, pins[i], 1);
        sm_config_set_clkdiv(&cfg, div);
        pio_gpio_init(pio, pins[i]);
        pio_sm_set_consecutive_pindirs(pio, sm, pins[i], 1, true);
        pio_sm_init(pio, sm, offset, &cfg);
        sm_stop_low(sm);
    }
    printf("ready %.0f %.3f\n", tick_hz, pw_ticks / tick_hz * 1e6);
    fflush(stdout);

    char line[128];
    while (fgets(line, sizeof line, stdin)) {
        double hz;
        if (sscanf(line, "f %lf", &hz) == 1) set_freq(hz);
        else if (line[0] == 'q') break;
    }
    set_freq(0);
    return 0;
}
