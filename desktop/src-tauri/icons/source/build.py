import sys, base64, io, os
from PIL import Image
R=sys.argv[1]; I=R+'/desktop/src-tauri/icons'; P=R+'/app/public'
rnd=Image.open('/tmp/icone/icon-1024.png').convert('RGBA')
sq=Image.open('/tmp/icone/icon-square-1024.png').convert('RGBA')
def sz(im,n): return im.resize((n,n),Image.LANCZOS)
sz(rnd,1024).save(I+'/icon.png')
for n,name in [(32,'32x32.png'),(64,'64x64.png'),(128,'128x128.png'),(256,'128x128@2x.png'),(50,'StoreLogo.png')]: sz(rnd,n).save(I+'/'+name)
for n in [310,284,150,142,107,89,71,44,30]: sz(rnd,n).save(I+f'/Square{n}x{n}Logo.png')
# icns
d='/tmp/icone/out/icon.iconset'; os.makedirs(d,exist_ok=True)
for b in [16,32,128,256,512]:
  sz(rnd,b).save(f'{d}/icon_{b}x{b}.png'); sz(rnd,b*2).save(f'{d}/icon_{b}x{b}@2x.png')
rnd.save(I+'/icon.ico',sizes=[(16,16),(24,24),(32,32),(48,48),(64,64),(256,256)])
# web / phone
sz(rnd,512).save(P+'/icon-512.png')
sz(sq,180).save(P+'/apple-touch-icon.png')
# maskable: full-bleed ground, art inside the 80% safe circle
bg=Image.new('RGBA',(512,512)); top=(255,255,255); bot=(0xdc,0xe3,0xff)
for y in range(512):
  t=y/511; c=tuple(round(top[i]+(bot[i]-top[i])*t) for i in range(3))+(255,)
  bg.paste(c,(0,y,512,y+1))
art=sz(sq,416); bg.paste(art,(48,48)); 
# feather the art edge into the ground: use rounded art instead
bg2=bg.copy(); bg2.alpha_composite(sz(rnd,416),(48,48)); bg2.save(P+'/icon-maskable-512.png')
def svg(im,n,out):
  buf=io.BytesIO(); sz(im,n).save(buf,'PNG',optimize=True)
  s=f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{n}" height="{n}" viewBox="0 0 {n} {n}"><image width="{n}" height="{n}" href="data:image/png;base64,{base64.b64encode(buf.getvalue()).decode()}" xlink:href="data:image/png;base64,{base64.b64encode(buf.getvalue()).decode()}"/></svg>\n'
  open(out,'w').write(s); print(out,len(s))
svg(rnd,64,P+'/favicon.svg')
svg(rnd,256,P+'/app-icon.svg')
svg(rnd,64,R+'/shared/entrada/favicon.svg')
svg(rnd,64,R+'/assets/brand/favicon.svg')
