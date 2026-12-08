import sys
exec(open(sys.argv[1]).read())
PX = 30
def X(c): return 70 + c * PX
def Y(r): return 215 + r * PX
o = []
a = o.append
def txt(x, y, s, cls="t", anc="start"): a(f'<text x="{x:.1f}" y="{y:.1f}" class="{cls}" text-anchor="{anc}">{s}</text>')
VW, VH = 1170, 1075
a(f'<svg viewBox="0 0 {VW} {VH}" role="img" aria-label="Top view of the cam grinder interface board: grey pendant terminals left, green stepper terminal top, two TXB0104 modules in the middle, Raspberry Pi header on the right, with every wire drawn.">')
# board
a(f'<rect x="{X(-0.7)}" y="{Y(-2.9)}" width="{X(24.8)-X(-0.7)}" height="{Y(27.6)-Y(-2.9)}" rx="8" class="pcb"/>')
for c in range(0, 24):
    for r in range(-1, 27):
        a(f'<circle cx="{X(c)}" cy="{Y(r)}" r="3.2" class="hole"/>')
for c in range(0, 24):
    a(f'<rect x="{X(c)-5}" y="{Y(-2.3)-8}" width="10" height="16" rx="5" class="edgepad"/>')
    a(f'<rect x="{X(c)-5}" y="{Y(27.1)-8}" width="10" height="16" rx="5" class="edgepad"/>')
# header
a(f'<rect x="{X(21.55)}" y="{Y(-0.55)}" width="{X(23.45)-X(21.55)}" height="{Y(19.55)-Y(-0.55)}" rx="4" class="hdr"/>')
for n in range(1, 41):
    c, r = P(n)
    cls = PINS.get(n, (None, "unused"))[1]
    a(f'<rect x="{X(c)-7}" y="{Y(r)-7}" width="14" height="14" rx="{2 if n==1 else 7}" class="pin {cls}"/>')
# grey terminals
def gterm(i):
    _, r = G[i]
    a(f'<rect x="{X(-1.4)}" y="{Y(r-1.0)}" width="{X(7.7)-X(-1.4)}" height="{2.0*PX}" rx="3" class="gbody"/>')
    a(f'<rect x="{X(1.2)}" y="{Y(r-0.82)}" width="{X(7.5)-X(1.2)}" height="{1.64*PX}" rx="4" class="glever"/>')
    net, desc, c = G_NET[i]
    txt(X(-1.0), Y(r) + 4, f"G{i}", "t m s b", "start")
    txt(X(1.6), Y(r) - 1, net, f"t b gnet", "start")
    txt(X(1.6), Y(r) + 12, desc, "t xs mut2", "start")
    a(f'<circle cx="{X(G[i][0])}" cy="{Y(r)}" r="5" class="pin {c}"/>')
for i in range(1, 13): gterm(i)
# green terminal
a(f'<rect x="{X(7.0)}" y="{Y(-6.2)}" width="{X(19.5)-X(7.0)}" height="{Y(-2.6)-Y(-6.2)}" rx="4" class="sbody"/>')
for i, (c, r) in S.items():
    net, cl = S_NET[i]
    a(f'<circle cx="{X(c)}" cy="{Y(-5.3)}" r="13" class="screw"/>')
    a(f'<line x1="{X(c)-8}" y1="{Y(-5.3)+5}" x2="{X(c)+8}" y2="{Y(-5.3)-5}" class="slot"/>')
    txt(X(c), Y(-4.05), f"S{i}", "t m xs b sdark", "middle")
    txt(X(c), Y(-3.35), net, "t xs b sdark", "middle")
    a(f'<circle cx="{X(c)}" cy="{Y(r)}" r="5" class="pin {cl}"/>')
# wires: underside first (dashed), then top with halo
for wid, c, layer, pts, fa, fb in sorted(W, key=lambda t: t[2] != "bottom"):
    d = " ".join(f"{X(x):.1f},{Y(y):.1f}" for x, y in pts)
    if layer == "bottom":
        a(f'<polyline points="{d}" class="w under {c}"/>')
    else:
        a(f'<polyline points="{d}" class="halo"/>')
        a(f'<polyline points="{d}" class="w {c}"/>')
for (x, y), c in DOTS:
    a(f'<circle cx="{X(x)}" cy="{Y(y)}" r="4.5" class="dot {c}"/>')
for x, y in VIAS:
    a(f'<circle cx="{X(x)}" cy="{Y(y)}" r="6" class="via"/>')
# modules
for name, r0, ax in (("U1", 3, "X axis"), ("U2", 13, "A axis")):
    a(f'<rect x="{X(11.45)}" y="{Y(r0-0.55)}" width="{X(16.55)-X(11.45)}" height="{Y(r0+5.55)-Y(r0-0.55)}" rx="6" class="mod"/>')
    txt(X(14), Y(r0+2.3), name, "t b modt", "middle")
    txt(X(14), Y(r0+2.95), "TXB0104", "t m s modt", "middle")
    txt(X(14), Y(r0+3.55), ax, "t s modt", "middle")
    for (n, k), (c, r) in U.items():
        if n != name: continue
        a(f'<circle cx="{X(c)}" cy="{Y(r)}" r="6" class="mpad"/>')
        txt(X(c) + (11 if c == 12 else -11), Y(r) + 4, k, "t m xs modt", "start" if c == 12 else "end")
# parts
for name, ((c1, r1), (c2, r2), val) in PARTS.items():
    if r1 == r2:
        a(f'<line x1="{X(c1)}" y1="{Y(r1)}" x2="{X(c2)}" y2="{Y(r2)}" class="lead"/>')
        a(f'<rect x="{X((c1+c2)/2)-24}" y="{Y(r1)-8}" width="48" height="16" rx="7" class="res"/>')
        txt(X((c1+c2)/2), Y(r1) + 4, name, "t xs b resn", "middle")
        txt(X((c1+c2)/2), Y(r1) - 12, val, "t xs mut", "middle")
    else:
        a(f'<rect x="{X(c1)-8}" y="{Y(r1)-2}" width="16" height="{Y(r2)-Y(r1)+4}" rx="6" class="res"/>')
        txt(X(c1) + 14, Y(r2) + 22, f"{name} {val}, standing", "t xs mut", "start")
    for c, r in ((c1, r1), (c2, r2)):
        a(f'<circle cx="{X(c)}" cy="{Y(r)}" r="4.5" class="ppad"/>')
a(f'<path d="M{X(8.55)},{Y(24)+9} L{X(11.45)},{Y(24)+9} A{1.6*PX},{1.15*PX} 0 0 0 {X(8.55)},{Y(24)+9} Z" class="to92"/>')
txt(X(10), Y(24) - 5, "Q1", "t xs b modt", "middle")
for c, r, k in Q1:
    a(f'<circle cx="{X(c)}" cy="{Y(r)}" r="4.5" class="ppad"/>')
    txt(X(c), Y(r) + 20, k, "t xs mut", "middle")
# header legend (right of board)
LX = X(25.2)
txt(LX, Y(-1.6), "pin  odd (inner)", "t m xs mut")
txt(LX + 170, Y(-1.6), "pin  even (outer)", "t m xs mut")
for r in range(20):
    for k, n in enumerate((2 * r + 1, 2 * r + 2)):
        lab, cl = PINS.get(n, ("–", "unused"))
        x0 = LX + k * 170
        a(f'<rect x="{x0}" y="{Y(r)-6}" width="12" height="12" rx="6" class="pin {cl}"/>')
        txt(x0 + 18, Y(r) + 4, f"{n:>2}", "t m xs mut")
        txt(x0 + 40, Y(r) + 4, lab, "t m xs" + (" mut" if cl == "unused" else ""))
a('</svg>')
sys.stdout.write("\n".join(o))
