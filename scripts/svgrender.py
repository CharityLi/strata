
"""极小 SVG 渲染器：覆盖 lucide / tabler（stroke 线稿）与 bootstrap-icons / phosphor（fill 实心）。
支持 path(M L H V C S Q T A Z) / circle / ellipse / line / rect / polyline / polygon，
stroke 用 Pillow 描边、fill 用 numpy 扫描线 even-odd 填充，4x 超采样，透明底输出。"""
import math, re
import xml.etree.ElementTree as ET
import numpy as np
from PIL import Image, ImageDraw

NUM = re.compile(r"[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?")

def nums(s):
    return [float(x) for x in NUM.findall(s)]

def bez(p0, p1, p2, p3, n=26):
    out = []
    for i in range(1, n + 1):
        t = i / n; mt = 1 - t
        out.append((mt**3*p0[0] + 3*mt*mt*t*p1[0] + 3*mt*t*t*p2[0] + t**3*p3[0],
                    mt**3*p0[1] + 3*mt*mt*t*p1[1] + 3*mt*t*t*p2[1] + t**3*p3[1]))
    return out

def quad(p0, p1, p2, n=22):
    out = []
    for i in range(1, n + 1):
        t = i / n; mt = 1 - t
        out.append((mt*mt*p0[0] + 2*mt*t*p1[0] + t*t*p2[0],
                    mt*mt*p0[1] + 2*mt*t*p1[1] + t*t*p2[1]))
    return out

def arc_to(p0, rx, ry, rot, large, sweep, p1, n=30):
    x1, y1 = p0; x2, y2 = p1
    if rx == 0 or ry == 0:
        return [p1]
    phi = math.radians(rot)
    cosp, sinp = math.cos(phi), math.sin(phi)
    dx2 = (x1 - x2) / 2; dy2 = (y1 - y2) / 2
    x1p = cosp*dx2 + sinp*dy2
    y1p = -sinp*dx2 + cosp*dy2
    rx, ry = abs(rx), abs(ry)
    lam = x1p**2/rx**2 + y1p**2/ry**2
    if lam > 1:
        s = math.sqrt(lam); rx *= s; ry *= s
    num = rx*rx*ry*ry - rx*rx*y1p*y1p - ry*ry*x1p*x1p
    den = rx*rx*y1p*y1p + ry*ry*x1p*x1p
    co = math.sqrt(max(0.0, num/(den + 1e-12)))
    if large == sweep:
        co = -co
    cxp = co * rx * y1p / ry
    cyp = -co * ry * x1p / rx
    cx = cosp*cxp - sinp*cyp + (x1 + x2)/2
    cy = sinp*cxp + cosp*cyp + (y1 + y2)/2
    def ang(ux, uy, vx, vy):
        d = (ux*vx + uy*vy) / (math.hypot(ux, uy) * math.hypot(vx, vy) + 1e-12)
        a = math.acos(max(-1.0, min(1.0, d)))
        return -a if (ux*vy - uy*vx) < 0 else a
    th1 = ang(1, 0, (x1p - cxp)/rx, (y1p - cyp)/ry)
    dth = ang((x1p - cxp)/rx, (y1p - cyp)/ry, (-x1p - cxp)/rx, (-y1p - cyp)/ry)
    if not sweep and dth > 0: dth -= 2*math.pi
    if sweep and dth < 0: dth += 2*math.pi
    out = []
    for i in range(1, n + 1):
        t = th1 + dth*i/n
        out.append((cx + rx*math.cos(t)*cosp - ry*math.sin(t)*sinp,
                    cy + rx*math.cos(t)*sinp + ry*math.sin(t)*cosp))
    return out

def parse_path(d):
    toks = re.findall(r"[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?", d)
    i = 0; cur = (0.0, 0.0); start = (0.0, 0.0); cmd = None; prev_ctrl = None
    subs = []; pts = []
    def flush():
        nonlocal pts
        if len(pts) >= 2:
            subs.append(pts[:])
        pts = []
    while i < len(toks):
        t = toks[i]
        if re.fullmatch(r"[A-Za-z]", t):
            cmd = t; i += 1
            if cmd in "Zz":
                if pts: pts.append(start); flush()
                cur = start; prev_ctrl = None
                continue
        rel = cmd.islower(); c = cmd.upper()
        def take(k):
            nonlocal i
            v = [float(x) for x in toks[i:i+k]]; i += k; return v
        if c == "M":
            x, y = take(2)
            if rel: x += cur[0]; y += cur[1]
            if pts: flush()
            cur = (x, y); start = cur; pts = [cur]; prev_ctrl = None
            cmd = "l" if rel else "L"
        elif c == "L":
            x, y = take(2)
            if rel: x += cur[0]; y += cur[1]
            cur = (x, y); pts.append(cur); prev_ctrl = None
        elif c == "H":
            (x,) = take(1)
            if rel: x += cur[0]
            cur = (x, cur[1]); pts.append(cur); prev_ctrl = None
        elif c == "V":
            (y,) = take(1)
            if rel: y += cur[1]
            cur = (cur[0], y); pts.append(cur); prev_ctrl = None
        elif c == "C":
            x1, y1, x2, y2, x, y = take(6)
            if rel:
                x1 += cur[0]; y1 += cur[1]; x2 += cur[0]; y2 += cur[1]; x += cur[0]; y += cur[1]
            pts += bez(cur, (x1, y1), (x2, y2), (x, y)); prev_ctrl = (x2, y2); cur = (x, y)
        elif c == "S":
            x2, y2, x, y = take(4)
            if rel: x2 += cur[0]; y2 += cur[1]; x += cur[0]; y += cur[1]
            if prev_ctrl:
                x1 = 2*cur[0] - prev_ctrl[0]; y1 = 2*cur[1] - prev_ctrl[1]
            else:
                x1, y1 = cur
            pts += bez(cur, (x1, y1), (x2, y2), (x, y)); prev_ctrl = (x2, y2); cur = (x, y)
        elif c == "Q":
            x1, y1, x, y = take(4)
            if rel: x1 += cur[0]; y1 += cur[1]; x += cur[0]; y += cur[1]
            pts += quad(cur, (x1, y1), (x, y)); prev_ctrl = (x1, y1); cur = (x, y)
        elif c == "T":
            x, y = take(2)
            if rel: x += cur[0]; y += cur[1]
            if prev_ctrl:
                x1 = 2*cur[0] - prev_ctrl[0]; y1 = 2*cur[1] - prev_ctrl[1]
            else:
                x1, y1 = cur
            pts += quad(cur, (x1, y1), (x, y)); prev_ctrl = (x1, y1); cur = (x, y)
        elif c == "A":
            rx, ry, rot, large, sweep, x, y = take(7)
            if rel: x += cur[0]; y += cur[1]
            pts += arc_to(cur, rx, ry, rot, int(large), int(sweep), (x, y))
            cur = (x, y); prev_ctrl = None
        else:
            i += 1
    if pts: flush()
    return subs

def fill_polys(arr, polys, W):
    """even-odd 扫描线填充，polys 为设备坐标点列（不自动闭合）"""
    edges = []
    for pts in polys:
        if len(pts) < 3: continue
        n = len(pts)
        for i in range(n):
            x1, y1 = pts[i]; x2, y2 = pts[(i + 1) % n]
            if y1 == y2: continue
            edges.append((x1, y1, x2, y2))
    if not edges: return
    E = np.array(edges, dtype=np.float64)
    x1, y1, x2, y2 = E[:, 0], E[:, 1], E[:, 2], E[:, 3]
    H = arr.shape[0]
    r0 = max(0, int(math.floor(y1.min()))); r1 = min(H - 1, int(math.ceil(y2.max())))
    if r1 <= r0: return
    yc = (np.arange(r0, r1 + 1, dtype=np.float64) + 0.5)[:, None]
    mask = ((y1 <= yc) & (yc < y2)) | ((y2 <= yc) & (yc < y1))
    t = (yc - y1) / (y2 - y1)
    xs = np.where(mask, x1 + t * (x2 - x1), np.inf)
    xs.sort(axis=1)
    for idx in range(xs.shape[0]):
        row = xs[idx]
        cnt = int(np.count_nonzero(~np.isinf(row)))
        for j in range(0, cnt - 1, 2):
            a = int(round(row[j])); b = int(round(row[j + 1]))
            if b > a:
                arr[r0 + idx, max(0, a):min(W, b)] = 255

def circle_poly(cx, cy, r, n=160):
    return [(cx + r*math.cos(2*math.pi*i/n), cy + r*math.sin(2*math.pi*i/n)) for i in range(n)]

def render(svg_path, size=1024, color=(255, 255, 255, 255), stroke_scale=1.0):
    root = ET.parse(svg_path).getroot()
    vx, vy, vw, vh = [float(x) for x in NUM.findall(root.get("viewBox") or "0 0 24 24")]
    ss = 4
    W = size * ss
    k = W / max(vw, vh)
    fill_arr = np.zeros((W, W), dtype=np.uint8)
    pil = Image.new("L", (W, W), 0)
    dr = ImageDraw.Draw(pil)
    def sx(x): return (x - vx) * k
    def sy(y): return (y - vy) * k
    def walk(el, inherited):
        tag = el.tag.split("}")[-1]
        attrs = dict(inherited); attrs.update(el.attrib)
        fill = attrs.get("fill"); stroke = attrs.get("stroke")
        do_fill = fill not in (None, "none")
        do_stroke = stroke not in (None, "none")
        try:
            sw = float(attrs.get("stroke-width") or 2)
        except ValueError:
            sw = 2.0
        wd = max(1.0, sw * k * stroke_scale * (max(vw, vh) / 24.0))
        def stroke_pts(pts, closed=False):
            p = [(sx(x), sy(y)) for x, y in pts]
            if closed: p.append(p[0])
            w = max(1, int(round(wd)))
            dr.line(p, fill=255, width=w, joint="curve")
            r = w / 2
            for (x, y) in (p[0], p[-1]):
                dr.ellipse([x - r, y - r, x + r, y + r], fill=255)
        polys = []
        if tag == "path":
            subs = parse_path(el.get("d", ""))
            if do_stroke:
                for pts in subs: stroke_pts(pts)
            if do_fill:
                polys += [[(sx(x), sy(y)) for x, y in pts] for pts in subs]
        elif tag == "circle":
            cx, cy, r = float(el.get("cx", 0)), float(el.get("cy", 0)), float(el.get("r", 0))
            if do_stroke:
                dr.ellipse([sx(cx - r), sy(cy - r), sx(cx + r), sy(cy + r)], outline=255, width=max(1, int(round(wd))))
            if do_fill:
                polys.append([(sx(x), sy(y)) for x, y in circle_poly(cx, cy, r)])
        elif tag == "ellipse":
            cx, cy = float(el.get("cx", 0)), float(el.get("cy", 0))
            rx, ry = float(el.get("rx", 0)), float(el.get("ry", 0))
            if do_stroke:
                dr.ellipse([sx(cx - rx), sy(cy - ry), sx(cx + rx), sy(cy + ry)], outline=255, width=max(1, int(round(wd))))
            if do_fill:
                polys.append([(sx(cx + rx*math.cos(2*math.pi*i/160)), sy(cy + ry*math.sin(2*math.pi*i/160))) for i in range(160)])
        elif tag == "line":
            if do_stroke:
                stroke_pts([(float(el.get("x1", 0)), float(el.get("y1", 0))), (float(el.get("x2", 0)), float(el.get("y2", 0)))])
        elif tag == "rect":
            x, y = float(el.get("x", 0)), float(el.get("y", 0))
            w, h = float(el.get("width", 0)), float(el.get("height", 0))
            rx = float(el.get("rx", 0) or 0)
            if do_stroke:
                dr.rounded_rectangle([sx(x), sy(y), sx(x + w), sy(y + h)], radius=rx*k, outline=255, width=max(1, int(round(wd))))
            if do_fill:
                polys.append([(sx(x + i * w / 4), sy(y)) for i in range(5)] + [(sx(x + w), sy(y + i * h / 4)) for i in range(5)]
                             + [(sx(x + w - i * w / 4), sy(y + h)) for i in range(5)] + [(sx(x), sy(y + h - i * h / 4)) for i in range(5)])
        elif tag in ("polyline", "polygon"):
            pts = nums(el.get("points", ""))
            pts = list(zip(pts[0::2], pts[1::2]))
            if do_stroke: stroke_pts(pts, closed=(tag == "polygon"))
            if do_fill and tag == "polygon":
                polys.append([(sx(x), sy(y)) for x, y in pts])
        if polys:
            fill_polys(fill_arr, polys, W)
        for ch in list(el):
            walk(ch, attrs)
    walk(root, {})
    combined = np.maximum(np.array(pil), fill_arr)
    out_img = Image.fromarray(combined).resize((size, size), Image.LANCZOS)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(Image.new("RGBA", (size, size), color), (0, 0), out_img)
    return out

if __name__ == "__main__":
    import sys
    im = render(sys.argv[1], 1024)
    im.save(sys.argv[2])
    print(sys.argv[2], im.size)
