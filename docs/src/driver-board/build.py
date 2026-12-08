# Generates ../../driver-board.html: the ClearPath opto driver board (6 low-side NPN
# switches between the interface board's green terminal S1–S8 and the drives).
# Run from this folder:  python3 -I build.py
#
# Grid: one unit = one perfboard hole (2.54 mm). Top view, components side.
# Channel i (0..5) occupies rows 4i..4i+3:
#   row y0   : "+" output pole (19,y0) -> underside bridge to +5V bus (col 20)
#   row y0+1 : input jumper ends (7), bridge 7-8, Rb 10k (8..12), bridge 12-13-down to B
#              optional Schottky D (13 anode .. 17 cathode), bridge 17 down to the collector run
#   row y0+2 : transistor E(11) B(12) C(13), flat side facing up (north);
#              E -> GND bus (col 10); C -> "−" output pole (19,y0+2)
#   row y0+3 : Rpd 100k (8..12), bridge 12 up to B, bridge 8-9-10 to the GND bus
import html

PX = 30
OX, OY = 250, 150          # pixel origin of grid (0,0)
def X(c): return OX + c * PX
def Y(r): return OY + r * PX

CH = [("X EN", "motx"), ("X DIR", "motx"), ("X STEP", "motx"),
      ("A STEP", "mota"), ("A DIR", "mota"), ("A EN", "mota")]
STEP_CH = {2, 3}           # channels that get the Schottky clamp
J1 = [("+5V", "v5", "S8"), ("GND", "gnd", "S7")] + [(n, c, f"S{i+1}") for i, (n, c) in enumerate(CH)]
J1_ROW = [-3, -1] + [2 * i + 1 for i in range(6)]

o = []
a = o.append
def txt(x, y, s, cls="t", anc="start"):
    a(f'<text x="{x:.1f}" y="{y:.1f}" class="{cls}" text-anchor="{anc}">{html.escape(s)}</text>')
def line(pts, cls):
    d = " ".join(f"{X(x):.1f},{Y(y):.1f}" for x, y in pts)
    a(f'<polyline points="{d}" class="{cls}"/>')

COLS = range(-2, 22)
ROWS = range(-4, 25)
VW, VH = X(21.6) + 260, Y(24.9) + 40
a(f'<svg viewBox="0 0 {VW} {VH}" role="img" aria-label="Top view of the ClearPath driver board: input terminal J1 on the left, six transistor channels in the middle, output terminals J2 (X axis) and J3 (A axis) on the right, with every wire and part drawn.">')
a(f'<rect x="{X(-2.6)}" y="{Y(-4.6)}" width="{X(21.6)-X(-2.6)}" height="{Y(24.6)-Y(-4.6)}" rx="8" class="pcb"/>')
for c in COLS:
    for r in ROWS:
        a(f'<circle cx="{X(c)}" cy="{Y(r)}" r="3.2" class="hole"/>')

# ---------- wires ----------
UNDER, TOP = [], []        # (class, points)
# power buses (underside, bare wire)
UNDER.append(("v5", [(0, -3), (20, -3), (20, 20)]))
UNDER.append(("gnd", [(0, -1), (10, -1), (10, 23)]))
for i, (name, c) in enumerate(CH):
    y0 = 4 * i
    pin_row = 2 * i + 1
    # J1 pin -> neighbour hole (underside), then insulated jumper on top
    UNDER.append((c, [(0, pin_row), (1, pin_row)]))
    if i == 0:
        TOP.append((c, [(1, pin_row), (7, y0 + 1)]))
    else:
        lane = 7 - i
        TOP.append((c, [(1, pin_row), (lane, pin_row), (lane, y0 + 1), (7, y0 + 1)]))
    UNDER.append((c, [(7, y0 + 1), (8, y0 + 1)]))                       # jumper -> Rb
    UNDER.append((c, [(12, y0 + 1), (13, y0 + 1)]))                     # Rb -> diode anode hole
    UNDER.append((c, [(12, y0 + 1), (12, y0 + 2), (12, y0 + 3)]))       # B net
    UNDER.append(("gnd", [(11, y0 + 2), (10, y0 + 2)]))                 # E -> GND bus
    UNDER.append(("gnd", [(8, y0 + 3), (10, y0 + 3)]))                  # Rpd -> GND bus
    UNDER.append((c + " out", [(13, y0 + 2), (19, y0 + 2)]))            # C -> "−" pole
    UNDER.append(("v5", [(19, y0), (20, y0)]))                          # "+" pole -> +5V bus
    if i in STEP_CH:
        UNDER.append((c + " out", [(17, y0 + 1), (17, y0 + 2)]))        # diode cathode -> C run
for c, pts in UNDER:
    line(pts, f"w under {c}")
for c, pts in TOP:
    line(pts, "halo")
    line(pts, f"w {c}")
# solder-joint dots where something lands on a bus
for (x, y), c in [((4, -3), "v5"), ((4, -1), "gnd")] + \
        [((10, 4 * i + 2), "gnd") for i in range(6)] + [((10, 4 * i + 3), "gnd") for i in range(6)] + \
        [((20, 4 * i), "v5") for i in range(6)]:
    a(f'<circle cx="{X(x)}" cy="{Y(y)}" r="4.5" class="dot {c}"/>')

# ---------- terminals ----------
def terminal(col, rows, body_x0, body_x1, screw_col, labels, label_side, title):
    r0, r1 = min(rows) - 0.95, max(rows) + 0.95
    a(f'<rect x="{X(body_x0)}" y="{Y(r0)}" width="{X(body_x1)-X(body_x0)}" height="{Y(r1)-Y(r0)}" rx="4" class="sbody"/>')
    for r, (lab, cls, sub) in zip(rows, labels):
        a(f'<circle cx="{X(screw_col)}" cy="{Y(r)}" r="12" class="screw"/>')
        a(f'<line x1="{X(screw_col)-7}" y1="{Y(r)+5}" x2="{X(screw_col)+7}" y2="{Y(r)-5}" class="slot"/>')
        a(f'<circle cx="{X(col)}" cy="{Y(r)}" r="5" class="pin {cls.split()[0]}"/>')
        if label_side == "left":
            txt(X(body_x0) - 12, Y(r) + 4, lab, "t s b", "end")
            txt(X(body_x0) - 12, Y(r) + 17, sub, "t m xs mut", "end")
        else:
            txt(X(body_x1) + 12, Y(r) + 4, lab, "t s b", "start")
            txt(X(body_x1) + 12, Y(r) + 17, sub, "t m xs mut", "start")
    tx = X(body_x0) - 150 if label_side == "left" else X(body_x1) + 170
    ty = (Y(r0) + Y(r1)) / 2
    a(f'<text x="{tx:.1f}" y="{ty:.1f}" class="t m s b" text-anchor="middle" transform="rotate(-90 {tx:.1f} {ty:.1f})">{html.escape(title)}</text>')
    yb0, yb1 = Y(r0) + 6, Y(r1) - 6
    bx = tx + 8
    a(f'<polyline points="{bx-4},{yb0} {bx},{yb0} {bx},{yb1} {bx-4},{yb1}" class="bracket"/>' if label_side == "left" else
      f'<polyline points="{tx-4},{yb0} {tx-8},{yb0} {tx-8},{yb1} {tx-4},{yb1}" class="bracket"/>')

terminal(0, J1_ROW, -2.35, 0.55, -1.25,
         [(n, c, f"from {s}") for n, c, s in J1], "left", "J1 · from interface board")
out_rows_x = [0, 2, 4, 6, 8, 10]
out_rows_a = [12, 14, 16, 18, 20, 22]
def outlabels(chs):
    res = []
    for name, c in chs:
        res += [(f"{name} +", "v5", "ClearPath IN+"), (f"{name} −", c, "ClearPath IN−")]
    return res
terminal(19, out_rows_x, 18.45, 21.35, 20.25, outlabels(CH[:3]), "right", "J2 · X axis ClearPath")
terminal(19, out_rows_a, 18.45, 21.35, 20.25, outlabels(CH[3:]), "right", "J3 · A axis ClearPath")

# ---------- parts ----------
def lying(c1, c2, r, name, val, kind="res"):
    a(f'<line x1="{X(c1)}" y1="{Y(r)}" x2="{X(c2)}" y2="{Y(r)}" class="lead"/>')
    cx = X((c1 + c2) / 2)
    if kind == "res":
        a(f'<rect x="{cx-30}" y="{Y(r)-8}" width="60" height="16" rx="7" class="res"/>')
        txt(cx, Y(r) + 4, f"{name} {val}", "t xs b resn", "middle")
    else:  # diode, cathode at c2
        a(f'<rect x="{cx-22}" y="{Y(r)-7}" width="44" height="14" rx="3" class="diode"/>')
        a(f'<rect x="{cx+12}" y="{Y(r)-7}" width="6" height="14" class="band"/>')
        txt(cx - 4, Y(r) + 4, name, "t xs b modt", "middle")
    for c in (c1, c2):
        a(f'<circle cx="{X(c)}" cy="{Y(r)}" r="4.5" class="ppad"/>')

for i, (name, c) in enumerate(CH):
    y0 = 4 * i
    lying(8, 12, y0 + 1, f"R{2*i+1}", "10k")
    lying(8, 12, y0 + 3, f"R{2*i+2}", "100k")
    if i in STEP_CH:
        lying(13, 17, y0 + 1, f"D{1 if i == 2 else 2}", "", "diode")
    # TO-92, flat side facing up (north): E B C left to right
    r = y0 + 2
    a(f'<path d="M{X(10.45)},{Y(r)-9} L{X(13.55)},{Y(r)-9} A{1.65*PX},{1.2*PX} 0 0 1 {X(10.45)},{Y(r)-9} Z" class="to92"/>')
    for col, k in ((11, "E"), (12, "B"), (13, "C")):
        a(f'<circle cx="{X(col)}" cy="{Y(r)}" r="4.5" class="ppad"/>')
        txt(X(col), Y(r) + 19, k, "t xs b modt", "middle")
    txt(X(13.7), Y(r + 1) + 4, f"Q{i+1} · {name}", "t xs b qlab", "start")
# C1 10 µF across the power rails, + on the +5V row
a(f'<rect x="{X(4)-11}" y="{Y(-3)-4}" width="22" height="{Y(-1)-Y(-3)+8}" rx="10" class="cap"/>')
a(f'<rect x="{X(4)-11}" y="{Y(-3)-4}" width="22" height="9" rx="4" class="capband"/>')
for r in (-3, -1):
    a(f'<circle cx="{X(4)}" cy="{Y(r)}" r="4.5" class="ppad"/>')
txt(X(4.8), Y(-2) + 4, "C1 10 µF  (+ up)", "t xs b qlab", "start")
txt(X(14.5), Y(-3) - 9, "+5V bus", "t m xs qlab", "start")
txt(X(10.5), Y(-1) - 9, "GND bus", "t m xs qlab", "start")
a('</svg>')
svg = "\n".join(o)

head = open("../interface-board/head.html").read()
head = head.replace("<title>Cam Grinder Interface Board</title>", "<title>ClearPath Driver Board</title>")
head = head.replace("</style>", """svg .diode{fill:#2b2f34;stroke:#000} svg .band{fill:#d9d2b8}
svg .cap{fill:#1d3f8f;stroke:#0f2563} svg .capband{fill:#c9d4ee}
svg .qlab{fill:#e8f3ea} svg .bracket{fill:none;stroke:var(--mut);stroke-width:1.5}
svg .w.motx.out{stroke:var(--motx)} svg .w.mota.out{stroke:var(--mota)}
.steps{margin:0;padding-left:22px;display:grid;gap:6px}
.steps li{font-size:14.5px;max-width:80ch}
</style>""")
body = open("body.html").read().replace("%%SVG%%", svg)
open("../../driver-board.html", "w").write(head + body)
print("ok", len(head + body))
