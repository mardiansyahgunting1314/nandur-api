# Sumber logo NANDUR. Pemakaian: python logo.py <BricolageGrotesque.ttf> <folder keluaran>
import sys,os
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.boundsPen import BoundsPen
font,out=sys.argv[1:3]; os.makedirs(out,exist_ok=True)
DAUN,HIJAU,KUNYIT,PUTIH='#12372A','#2F8560','#E3A92B','#FFFFFF'
def mark(leaf,accent,ring,small=False):
    rs,w=((15,31),9) if small else ((12,23,34),6)
    a=''.join(f'<path d="M{50-r} 54A{r} {r} 0 0 0 {50+r} 54" fill="none" stroke="{ring}" stroke-width="{w}" stroke-linecap="round"/>' for r in rs)
    return (a+f'<path d="M50 54V{50 if small else 47}" fill="none" stroke="{leaf}" stroke-width="{w}" stroke-linecap="round"/>'
      f'<path d="M50 44C50 24 62 11 83 11C83 32 71 44 50 44Z" fill="{accent}"/>'
      f'<path d="M50 50C50 35 40 25 22 25C22 41 32 50 50 50Z" fill="{leaf}"/>')
def word(color,h=1):
    f=TTFont(font)
    if 'fvar' in f:
        from fontTools.varLib.instancer import instantiateVariableFont
        ax={a.axisTag:a.defaultValue for a in f['fvar'].axes}; ax['wght']=700; f=instantiateVariableFont(f,ax)
    gs,cm=f.getGlyphSet(),f.getBestCmap(); x=0; ps=[]
    s=62/f['head'].unitsPerEm
    for c in 'nandur':
        g=cm[ord(c)]; p=SVGPathPen(gs,ntos=lambda v:f'{v:.2f}'.rstrip('0').rstrip('.')); gs[g].draw(TransformPen(p,(s,0,0,-s,x*s,0))); ps.append(p.getCommands()); x+=gs[g].width-6
    return f'<path fill="{color}" d="{"".join(ps)}"/>',x*s
def svg(n,vb,body): open(f'{out}/{n}.svg','w').write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vb}" role="img" aria-label="NANDUR"><title>NANDUR</title>{body}</svg>\n')
svg('mark','0 0 100 100',mark(DAUN,KUNYIT,HIJAU)); svg('mark-terbalik','0 0 100 100',mark(PUTIH,KUNYIT,'#7DBE9C'))
svg('mark-kecil','0 0 100 100',mark(DAUN,KUNYIT,HIJAU,True)); svg('mark-satu-warna','0 0 100 100',mark('#000000','#000000','#000000'))
def icon(n,scale,bg,r=0,small=False,c=(PUTIH,KUNYIT,'#7DBE9C')):
    t=50-50*scale; b=f'<rect width="100" height="100" rx="{r}" fill="{DAUN}"/>' if bg else ''
    svg(n,'0 0 100 100',b+f'<g transform="translate({t} {t}) scale({scale})">{mark(*c,small)}</g>')
icon('ikon-aplikasi',.84,True); icon('ikon-bulat-sudut',.84,True,22); icon('favicon',.94,True,22,True)
icon('android-foreground',.56,False); icon('android-monochrome',.56,False,0,False,('#000000',)*3)
for n,c,wc in(('logo',(DAUN,KUNYIT,HIJAU),DAUN),('logo-terbalik',(PUTIH,KUNYIT,'#7DBE9C'),PUTIH)):
    p,w=word(wc); svg(n,f'0 0 {106+w+8:.0f} 100',mark(*c)+f'<g transform="translate(106 70)">{p}</g>')
