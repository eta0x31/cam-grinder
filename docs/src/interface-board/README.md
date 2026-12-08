# interface-board.html sources

Generator for `../../interface-board.html`. Edit `layout.py` (pins, wires, parts),
then rebuild from this folder:

```bash
python3 -I build.py > /dev/null            # wire list -> wirelist.html
python3 -I render.py layout.py > board.svg # board drawing
python3 -I -c "h=open('head.html').read(); b=open('body.html').read(); b=b.replace('%%SVG%%',open('board.svg').read()).replace('%%WIRES%%',open('wirelist.html').read()); open('../../interface-board.html','w').write(h+b)"
```
