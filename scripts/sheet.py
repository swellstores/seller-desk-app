# Contact sheet of screenshots: python3 scripts/sheet.py <folder> <out.png> <width> <max height> <columns> names…
import sys
from PIL import Image
src, out, w, top, cols, *names = sys.argv[1:]
w, top, cols = int(w), int(top), int(cols)
ims = []
for n in names:
    im = Image.open(f'{src}/{n}.png').convert('RGB')
    im = im.resize((w, int(im.height * w / im.width)), Image.LANCZOS)
    ims.append(im.crop((0, 0, w, min(im.height, top))))
rows = [ims[i:i + cols] for i in range(0, len(ims), cols)]
s = Image.new('RGB', (cols * (w + 16), sum(max(i.height for i in r) + 16 for r in rows)), (120, 124, 132))
y = 0
for r in rows:
    for k, i in enumerate(r): s.paste(i, (k * (w + 16) + 8, y + 8))
    y += max(i.height for i in r) + 16
s.save(out)
