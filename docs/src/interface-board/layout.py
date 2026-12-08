# Perfboard layout data (top view). Grid: col 22/23 = Pi header inner(odd)/outer(even),
# header row r holds pins 2r+1 / 2r+2. Modules: B column 12, A column 16.
def P(n):  # header pin -> grid
    return (22 if n % 2 else 23, (n - 1) // 2)

U = {}
for name, r0 in (("U1", 3), ("U2", 13)):
    for i, (a, b) in enumerate([("OE", "GND"), ("A4", "B4"), ("A3", "B3"), ("A2", "B2"), ("A1", "B1"), ("LV", "HV")]):
        U[(name, a)] = (16, r0 + i)
        U[(name, b)] = (12, r0 + i)

G_ROWS = [-1.4 + 2.2 * i for i in range(9)] + [21.6, 23.9, 26.2]
G = {i + 1: (6.6, r) for i, r in enumerate(G_ROWS)}
S = {i + 1: (8 + 1.5 * i, -2.3) for i in range(8)}

# Pendant terminals (G) and green stepper terminal (S)
G_NET = {1: ("3V3", "enc. +5V wire, E-STOP 1", "v33"), 2: ("GND", "0V + COM", "gnd"),
         3: ("A", "encoder A", "enc"), 4: ("B", "encoder B", "enc"), 5: ("X", "axis X", "sw"),
         6: ("Y", "axis Y", "sw"), 7: ("x1", "multiplier", "mul"), 8: ("x10", "multiplier", "mul"),
         9: ("x100", "multiplier", "mul"), 10: ("LED+", "worklight", "lamp"),
         11: ("LED−", "worklight", "lamp"), 12: ("E-STOP 2", "NC contact", "stop")}
S_NET = {1: ("X EN", "motx"), 2: ("X DIR", "motx"), 3: ("X STEP", "motx"), 4: ("A STEP", "mota"),
         5: ("A DIR", "mota"), 6: ("A EN", "mota"), 7: ("GND", "gnd"), 8: ("+5V", "v5")}

# Header pins in use: pin -> (label, class)
PINS = {1: ("3V3", "v33"), 2: ("5V", "v5"), 4: ("5V", "v5"), 6: ("GND", "gnd"), 7: ("GPIO4 E-STOP", "stop"),
        9: ("GND", "gnd"), 11: ("GPIO17 X STEP", "motx"), 13: ("GPIO27 X DIR", "motx"), 15: ("GPIO22 X EN", "motx"),
        17: ("3V3", "v33"), 19: ("GPIO10 A STEP", "mota"), 21: ("GPIO9 A DIR", "mota"), 23: ("GPIO11 A EN", "mota"), 27: ("GPIO0 enable btn", "sw"),
        29: ("GPIO5 enc A", "enc"), 31: ("GPIO6 enc B", "enc"), 32: ("GPIO12 sel X", "sw"), 33: ("GPIO13 sel Y", "sw"),
        35: ("GPIO19 x1", "mul"), 36: ("GPIO16 x10", "mul"), 37: ("GPIO26 x100", "mul"), 38: ("GPIO20 light", "lamp"),
        39: ("GND", "gnd")}

def L(*pts): return list(pts)
# Wires: (id, class, layer, points, from, to)
W = []
def w(c, pts, a, b, layer="top"): W.append((len(W) + 1, c, layer, pts, a, b))

# --- Pi -> U1 (straight across)
w("stop", L(P(7), U["U1", "OE"]), "pin 7", "U1 OE")
w("gnd", L(P(9), U["U1", "A4"]), "pin 9", "U1 A4")
w("motx", L(P(11), U["U1", "A3"]), "pin 11", "U1 A3")
w("motx", L(P(13), U["U1", "A2"]), "pin 13", "U1 A2")
w("motx", L(P(15), U["U1", "A1"]), "pin 15", "U1 A1")
w("v33", L(P(17), U["U1", "LV"]), "pin 17", "U1 LV")
# --- Pi -> U2 (lanes 17/18/19)
w("mota", L(P(19), (17, 9), (17, 15), U["U2", "A3"]), "pin 19", "U2 A3")
w("mota", L(P(21), (18, 10), (18, 16), U["U2", "A2"]), "pin 21", "U2 A2")
w("mota", L(P(23), (19, 11), (19, 17), U["U2", "A1"]), "pin 23", "U2 A1")
# --- U1 B -> S1..S3 (left lanes)
w("motx", L(U["U1", "B1"], (10.5, 7), (10.5, -1.5), (8, -1.5), S[1]), "U1 B1", "S1")
w("motx", L(U["U1", "B2"], (11, 6), (11, -1.68), (9.5, -1.68), S[2]), "U1 B2", "S2")
w("motx", L(U["U1", "B3"], (11.5, 5), (11.5, -1.85), (11, -1.85), S[3]), "U1 B3", "S3")
# --- U2 B -> S4..S6 (lanes under the modules)
w("mota", L(U["U2", "B3"], (13, 15), (13, -1.5), (12.5, -1.5), S[4]), "U2 B3", "S4")
w("mota", L(U["U2", "B2"], (13.75, 16), (13.75, -1.5), (14, -1.5), S[5]), "U2 B2", "S5")
w("mota", L(U["U2", "B1"], (14.5, 17), (14.5, -1.5), (15.5, -1.5), S[6]), "U2 B1", "S6")
# --- S7 GND, S8 +5V from the top header pins
w("gnd", L(P(6), (23, 1.5), (17, 1.5), S[7]), "pin 6", "S7")
w("v5", L(P(4), (23, 0.5), (18.5, 0.5), S[8]), "pin 4", "S8")
# --- E-stop net: U1 OE -> U2 OE (under the modules), pin 7 -> margin -> bottom -> R4 / G12
w("stop", L(U["U1", "OE"], (15.75, 3), (15.75, 13), U["U2", "OE"]), "U1 OE", "U2 OE")
w("stop", L(P(7), (22.5, 3.5), (23.75, 3.5), (23.75, 26), (14, 26)), "pin 7", "R4")
w("stop", L((14, 26), (7.6, 26), (7.6, G[12][1]), G[12]), "R4", "G12")
# --- pendant channel: pin -> lane -> turn row -> up-lane -> G
chan = [(29, "enc", 3), (31, "enc", 4), (32, "sw", 5), (33, "sw", 6), (35, "mul", 7), (36, "mul", 8), (37, "mul", 9)]
for i, (pin, c, g) in enumerate(chan):
    lane = 19.5 + 0.29 * i
    turn = 19.25 + 0.25 * i
    up = 10.25 - 0.35 * i
    x, y = P(pin)
    start = [P(pin)] if x == 22 else [P(pin), (23, y + 0.5), (22, y + 0.5)]
    w(c, start + [(lane, start[-1][1]), (lane, turn), (up, turn), (up, G[g][1]), G[g]], f"pin {pin}", f"G{g}")
# worklight GPIO -> R2
x, y = P(38)
w("lamp", L(P(38), (23, 18.5), (22, 18.5), (19.5 + 0.29 * 7, 18.5), (19.5 + 0.29 * 7, 21), (16, 21), (16, 24)), "pin 38", "R2")
# GND rail from pin 39
w("gnd", L(P(39), (19.5 + 0.29 * 8, 19), (19.5 + 0.29 * 8, 25), (11, 25)), "pin 39", "GND rail (bottom)")
w("gnd", L((14, 25), (14, 25.35)), "W29 (branch)", "R4")
# --- worklight parts
w("lamp", L(G[10], (7.6, 21.6), (7.6, 22), (8, 22)), "G10", "R1")
w("lamp", L(G[11], (9, 23.9), (9, 24)), "G11", "Q1 C")
w("lamp", L((12, 24), (12, 23), (10, 23), (10, 24)), "R2", "Q1 B")
w("gnd", L((11, 24), (11, 25)), "Q1 E", "W29 rail")
# --- underside (dashed): power distribution
w("v33", L(P(1), (20.5, 0)), "pin 1", "via V1")
w("v33", L((20.5, 0), (20.5, -1), (7.3, -1), (7.3, G[1][1]), G[1]), "via V1", "G1", "bottom")
w("v33", L(U["U1", "LV"], (16.5, 8), (16.5, 18), U["U2", "LV"]), "U1 LV", "U2 LV", "bottom")
w("v33", L((16.5, 14), U["U2", "A4"]), "W37 (branch)", "U2 A4", "bottom")
w("gnd", L(U["U1", "A4"], (14, 4), (14, 13), U["U2", "GND"]), "U1 A4", "U2 GND", "bottom")
w("gnd", L((14, 4), (14, 2.5), (12, 2.5), U["U1", "GND"]), "W39 (branch)", "U1 GND", "bottom")
w("gnd", L((12, 2.5), (7.3, 2.5), (7.3, G[2][1]), G[2]), "U1 GND", "G2", "bottom")
w("v5", L(P(2), (24.25, 0)), "pin 2", "via V2")
w("v5", L((24.25, 0), (24.25, 21.5), (12, 21.5), (12, 22)), "via V2", "R1", "bottom")
w("v5", L((11.5, 21.5), (11.5, 8), U["U1", "HV"]), "W43 (branch)", "U1 HV", "bottom")
w("v5", L((11.5, 18), U["U2", "HV"]), "W44 (branch)", "U2 HV", "bottom")

VIAS = [(20.5, 0), (24.25, 0)]
DOTS = [((16.5, 14), "v33"), ((14, 4), "gnd"), ((12, 2.5), "gnd"), ((11.5, 21.5), "v5"), ((11.5, 18), "v5"), ((14, 25), "gnd")]
PARTS = {"R1": ((8, 22), (12, 22), "150 Ω"), "R2": ((12, 24), (16, 24), "1 kΩ"), "R4": ((14, 25.35), (14, 26), "1 kΩ")}
Q1 = [(9, 24, "C"), (10, 24, "B"), (11, 24, "E")]
