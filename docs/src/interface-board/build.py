import sys, html
exec(open('layout.py').read())
NAMES = {1:"E-STOP_OK",2:"GND",3:"X STEP",4:"X DIR",5:"X EN",6:"3V3",7:"A STEP",8:"A DIR",9:"A EN",
10:"X EN (5 V)",11:"X DIR (5 V)",12:"X STEP (5 V)",13:"A STEP (5 V)",14:"A DIR (5 V)",15:"A EN (5 V)",
16:"GND",17:"+5V",18:"E-STOP_OK",19:"E-STOP_OK",20:"E-STOP_OK",21:"Encoder A",22:"Encoder B",23:"Select X",
24:"Select Y",25:"x1",26:"x10",27:"x100",28:"Worklight",29:"GND rail",30:"GND",31:"LED+",32:"LED−",33:"Base",
34:"GND",35:"3V3",36:"3V3",37:"3V3",38:"3V3 (tie)",39:"GND",40:"GND",41:"GND",42:"5V",43:"5V",44:"5V",45:"5V"}
GROUPS = [("1 · Power (underside, dashed)", [35,36,37,38,42,43,44,45,39,40,41]),
          ("2 · Power on top", [6,2,16,17]),
          ("3 · X axis → U1 → S1–S3", [3,4,5,12,11,10]),
          ("4 · A axis → U2 → S4–S6", [7,8,9,13,14,15]),
          ("5 · Handwheel → G3–G9", [21,22,23,24,25,26,27]),
          ("6 · E-stop", [1,18,19,30,20]),
          ("7 · Worklight", [28,33,31,32,34,29])]
byid = {w[0]: w for w in W}
assert sorted(sum((g[1] for g in GROUPS), [])) == sorted(byid), "group mismatch"
rows = []
for title, ids in GROUPS:
    rows.append(f'<tr><td class="grp" colspan="5">{title}</td></tr>')
    for i in ids:
        wid, c, layer, pts, fa, fb = byid[i]
        rows.append(f'<tr><td class="mono">W{wid}</td><td><span class="sw-dot" style="background:var(--{c})"></span>{NAMES[wid]}</td>'
                    f'<td class="mono">{html.escape(fa)}</td><td class="mono">{html.escape(fb)}</td><td>{"underside" if layer=="bottom" else "top"}</td></tr>')
open('wirelist.html','w').write("\n".join(rows))
print(len(rows))
