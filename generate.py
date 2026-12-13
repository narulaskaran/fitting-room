"""Build a textured portrait in millimetre-like reference pixel coordinates."""
import numpy as np
from numpy import sin,cos,pi,exp,abs,clip,sqrt
from scipy.interpolate import PchipInterpolator, RBFInterpolator
from scipy.ndimage import map_coordinates, gaussian_filter
from PIL import Image
from pathlib import Path
import trimesh as tm
from trimesh.visual import TextureVisuals
from trimesh.visual.material import PBRMaterial

import argparse
import os
parser=argparse.ArgumentParser(description='Build the demo mannequin or a private fitted model.')
parser.add_argument('--personal',type=Path,help='Private data directory outside the repo')
private=parser.parse_args().personal
if private:
    private=private.resolve()
    if private.is_relative_to(Path(__file__).resolve().parent):
        parser.error('Choose a private directory outside the checkout')
    os.chdir(private)
scene=tm.Scene()
photo=np.asarray(Image.open('reference.png').convert('RGB')) if private else None
rng=np.random.default_rng(43)
def curve(y,*points):
    a,b=np.array(points).T
    return PchipInterpolator(a,b)(clip(y,a[0],a[-1]))
def smooth(a,b,x):
    t=clip((x-a)/(b-a),0,1)
    return t*t*(3-2*t)
def mix(a,b,t):
    return a+(b-a)*t
def sample(x,y):
    return np.stack([map_coordinates(c,[y,x],order=1,mode='nearest') for c in photo.transpose(2,0,1)],-1).astype(float)
def grid(w,h):
    return np.meshgrid(np.linspace(-pi,pi,w+1),np.linspace(0,1,h+1))
def surface(name,x,y,z,color,step=1,reverse=False):
    im=Image.fromarray(clip(color,0,255).astype('uint8'))
    im.format='JPEG'
    xyz=np.stack([x,650-y,z],-1)[::step,::step]
    h,w,_=xyz.shape
    a=np.arange(h*w).reshape(h,w)[:-1,:-1].ravel()
    faces=np.vstack([np.stack(f,1) for f in [(a,a+w,a+1),(a+1,a+w,a+w+1)]])
    if reverse: faces=faces[:,::-1]
    u,v=np.meshgrid(np.linspace(0,1,w),np.linspace(1,0,h))
    mat=PBRMaterial(name=name,baseColorTexture=im,roughnessFactor=1,metallicFactor=0,doubleSided=True)
    vis=TextureVisuals(uv=np.stack([u,v],-1).reshape(-1,2),material=mat)
    mesh=tm.Trimesh(xyz.reshape(-1,3)*.00039,faces,visual=vis,process=False)
    n=mesh.vertex_normals.copy().reshape(h,w,3)
    if name=="Portrait":
        n=gaussian_filter(n,(.64,.86,0),mode=("nearest","wrap","nearest"))
        n/=np.maximum(1e-6,np.linalg.norm(n,axis=2,keepdims=True))
    n[:,0]=n[:,-1]=(n[:,0]+n[:,-1])/2
    mesh.vertex_normals=n.reshape(-1,3)
    scene.add_geometry(mesh,node_name=name,geom_name=name)

def portrait_fit():
    # Sample a landmark-constrained displacement and UV field on a fine grid.
    template=np.loadtxt('face.txt')
    fit=np.loadtxt('shape.txt')
    uv=np.loadtxt('projection.txt')
    mapping=RBFInterpolator(template[:,:2],np.c_[fit-template,uv],smoothing=33)
    Y,X=np.mgrid[200:803:2,0:506:2]
    return mapping(np.c_[X.ravel(),Y.ravel()]).T.reshape(5,*X.shape)

def project_face(fx,y,c,front_color):
    region=np.s_[220:810,525:1396]
    coords=[(y[region]-200)/2,fx[region]/2]
    dx,dy,dz,u,v=[map_coordinates(field,coords,order=3,mode='nearest') for field in portrait_fit()]
    # Use actual eye, smile and facial hair detail. Match broad lighting to
    # the turnaround to keep the light continuous around the cheeks.
    source=np.asarray(Image.open('build/front.png'),float)
    real=np.stack([map_coordinates(channel,[v,u],order=3,mode='nearest')
                   for channel in source.transpose(2,0,1)],-1)
    front=front_color[region]
    low=lambda arr: gaussian_filter(arr,(21,30,0))
    diff=real-front
    delta=diff-.84*low(diff)
    # Preserve fine detail where the image is sharper than the photograph.
    delta+=.53*(front-gaussian_filter(front,(1.9,2.4,0)))
    mask=(smooth(.35,.72,c[region])*smooth(248,324,y[region])*smooth(738,675,y[region]))
    front+=delta*(mask*.86)[...,None]
    return region,mask*dx,mask*dy,mask*dz

def sculpt(x,y,side,c):
    # Soft lid margins, orbital hollows and the smile crease follow the
    # frontal projection with downward curvature at the outer corners.
    eye=abs(x)-73
    row=y-428-.055*x/2-.006*eye**2
    radius=clip(1-(eye/40)**2,0,1)
    g=lambda d,w: exp(-(d/w)**2)
    lid=radius*(3.8*g(row,12)+2.7*g(row+11*radius,4)-3.5*g(row+19*radius,5)
                +2.3*g(row-10*radius,4)-2.1*g(row-19*radius,6))
    cheek=3.4*g(abs(x)-113,39)*g(y-505,38)
    lip=y-600+.0025*x**2
    mouth=smooth(85,61,abs(x))*(3.4*g(lip+26,7)+4.2*g(lip-27,9)
                               -3.1*g(lip-45,9)-5*g(lip,16))
    crease=-4.2*g(abs(x)-85,11)*g(lip,15)
    nostril=-5*g(abs(x)-29,11)*g(y-522,5)
    return side-(lid+cheek+mouth+crease+nostril)*smooth(.34,.69,c)

def face_depth():
    x,y,d=np.loadtxt('face.txt').T
    x-=258
    d-=.023*x
    xy=np.c_[np.r_[x,-x],np.tile(y,2)]
    fit=RBFInterpolator(xy,np.tile(d,2),smoothing=48)
    Y,X=np.mgrid[220:781:3,0:190:3]
    return fit(np.c_[X.ravel(),Y.ravel()]).reshape(X.shape)
def head():
    a,t=grid(1920,960)
    y=155+606*(.5-.5*cos(pi*t))
    r=curve(y,(155,0),(160,51),(180,99),(220,153),(275,185),(360,203),(410,196),(470,172),(520,168),(585,163),(636,151),(678,126),(715,93),(747,57),(757,32),(760,16),(761,0))
    front=curve(y,(155,807),(161,751),(183,660),(222,592),(253,585),(275,587),(304,578),(355,556),(391,546),(404,546),(429,551),(445,547),(472,527),(510,500),(524,495),(537,502),(545,527),(560,526),(576,530),(588,539),(610,540),(626,531),(639,531),(661,535),(702,519),(724,522),(743,537),(754,559),(761,590))
    rear=curve(y,(155,807),(163,866),(200,947),(270,1010),(375,1038),(465,1024),(540,998),(600,973),(646,933),(688,838),(727,713),(750,651),(761,590))
    c=cos(a)
    x=r*sin(a)
    ax=abs(x)
    mid=(rear+front)/2+35*smooth(230,400,y)*smooth(716,552,y)
    side=mid-np.where(c>0,mid-front,rear-mid)*c
    D=face_depth()
    depth=map_coordinates(D,[(y-220)/3,ax/3],order=3,mode='nearest')
    center=map_coordinates(D,[(y-220)/3,ax*0],order=3,mode='nearest')
    # Calibrate depth to the silhouette with local adjustments for nose and lips.
    base=curve(y,(250,600),(310,580),(390,565),(440,581),(510,591),(556,581),(610,574),(652,571),(700,550),(760,579))
    target=base+depth+(front-base-center)*exp(-(ax/49)**2)
    side=mix(side,target,smooth(.19,.68,c)*smooth(279,360,y)*smooth(738,660,y))
    side=gaussian_filter(side,(3.3,4.5),mode=("nearest","wrap"))
    sy=y-curve(y,(155,0),(275,0),(431,11),(520,10),(600,8),(741,17))
    hair=smooth(288,226,y+30*c-80*smooth(.6,-.1,c)-315*smooth(.15,-.86,c))
    noise=0
    for freq,amp in [(34,3.8),(78,1.8),(190,.85),(410,.45)]:
        field=rng.normal(size=(freq//2,freq))
        noise+=amp*map_coordinates(field,[t*freq/2,(a/pi+1)*freq/2],mode='grid-wrap',order=3)
    noise*=hair*smooth(155,184,y)
    x+=noise*sin(a)
    x-=np.sign(x)*22*smooth(1.15,.3,((side-797)/61)**2+((y-512)/94)**2)*smooth(110,150,ax)
    side-=noise*c
    # Projection masks keep the background and the profile ear off the scalp.
    fx=252+x+6*smooth(.33,.9,c)
    front_color=sample(fx,y)
    region,dx,dy,dz=project_face(fx,y,c,front_color)
    back_color=sample(1290-x,sy)
    ss=np.maximum(side,front+14)
    ss=np.minimum(ss,rear-18)
    ss=clip(ss,500,1026)
    ear=smooth(1.0,.5,((ss-813)/62)**2+((sy-511)/93)**2)
    profile=sample(ss,sy)
    fill=mix(sample(746+4*sin(sy*.2),sy+6*cos(ss*.25)),sample(885+3*cos(sy*.2),sy+5*sin(ss*.25)),smooth(755,876,ss)[...,None])
    profile=mix(profile,fill,ear[...,None])
    color=mix(profile,front_color,smooth(.22,.68,c)[...,None])
    color=mix(color,back_color,smooth(-.33,-.84,c)[...,None])
    color=mix(color,sample(252+x*.85,np.minimum(y,746)),(smooth(670,741,y)*smooth(.25,-.4,c))[...,None])
    color=mix(color,sample(254+x*.82,y+18),smooth(213,169,y)[...,None])
    color*=1+.026*noise[...,None]
    # Short tapered sides and a fuller, less pointed beard.
    temple=smooth(.74,.15,c)*smooth(-.92,-.31,c)
    fade=temple*smooth(275,424,y)*smooth(512,448,y)
    skin=sample(140+24*sin(a*3),329+18*sin(5*a))
    strength=fade*(.465+.102*rng.normal(size=t.shape))*smooth(134,56,color[...,0])
    color=mix(color,skin,strength[...,None])
    taper=temple*smooth(218,355,y)*smooth(477,370,y)
    x*=1-.082*taper
    side+=9*taper*c
    side-=smooth(.1,-.71,c)*smooth(165,295,y)*smooth(642,480,y)*19
    beard=smooth(610,704,y)*smooth(761,724,y)
    x*=1+.108*beard
    color*=1-.17*(smooth(565,650,y)*smooth(146,75,color[...,0]))[...,None]
    # Darken the patch beneath the pinna toward the shadow on the neck.
    under_ear=smooth(526,615,y)*smooth(686,623,y)*smooth(745,792,side)*smooth(948,868,side)
    color*=1-.24*under_ear[...,None]*smooth(53,146,color[...,0:1])
    side=sculpt(x,y,side,c)
    x[region]+=dx
    y[region]+=dy
    side[region]+=dz
    surface('Portrait',x,y,790-side,color,4)

def ears():
    a,t=grid(384,192)
    r=sin(t*pi*.76)*smooth(1.01,.68,t)
    dy=79*r*sin(a)
    dz=46*r*cos(a)+dy*.29
    height=curve(t,(0,177),(.21,183),(.36,185),(.5,181),(.61,188),(.67,186),(.73,176),(.82,160),(.92,147),(1,135))
    x=height-.43*dz-5*exp(-((dy+7)/20)**2-((dz-9)/17)**2)
    y=521+dy
    z=-13+dz+7*smooth(.71,1,t)
    color=sample(813-dz*.97,510+dy*.96)
    color=mix(color,sample(1092+clip((212-x)*.17,0,9),515+dy*.62),smooth(.68,.742,t)[...,None])
    color*=1-.29*smooth(.72,1,t[...,None])
    for sign in [-1,1]:
        surface('Ear '+str(sign),sign*x,y,z,color,4,sign<0)

def neck():
    a,t=grid(1024,384)
    y=543+403*t
    c=cos(a)
    w=curve(y,(543,127),(608,147),(696,143),(774,144),(831,149),(946,151))
    z=curve(y,(543,-45),(652,-28),(755,-9),(850,0),(946,0))+w*c
    x=w*sin(a)
    shade=.76+.24*smooth(646,830,y)-.2*smooth(.25,1,c)*smooth(841,718,y)
    color=sample(248+x*.67,clip(782+(y-802)*.41,727,841))
    color=mix(color,sample(811-92*c,clip(698+(y-740)*.56,605,763)),smooth(.9,.31,c)[...,None])
    color=mix(color,sample(1292-x*.8,clip(699+(y-740)*.72,560,777)),smooth(-.25,-.85,c)[...,None])
    shade-=.08*exp(-((abs(sin(a))-.61+.0008*(y-803))/.13)**2)*smooth(610,810,y)
    color*=shade[...,None]
    color+=rng.normal(0,2,t.shape)[...,None]
    surface('Neck',x,y,z,color,8)
if private:
    head()
    ears()
    neck()
else:
    # Smooth retail mannequin. No photos or inferred landmarks are needed.
    a,t=grid(96,80)
    y=155+592*t
    width=curve(y,(155,0),(178,91),(253,165),(386,188),(515,173),(661,132),(723,82),(747,0))
    depth=curve(y,(155,0),(183,140),(280,215),(428,232),(548,205),(658,149),(720,80),(747,0))
    z=depth*cos(a)+curve(y,(155,0),(450,0),(630,63),(747,151))
    finish=np.full(a.shape+(3,),[183,158,137],dtype=float)
    surface('Mannequin',width*sin(a),y,z,finish)
    w=117+26*t**2
    surface('Neck',w*sin(a),493+448*t,w*cos(a)-13,finish)

# Place the portrait in the full-length reference frame. The body is built
# in turnaround coordinates, then converted to the original portrait scale.
scale=3.75
for part in scene.geometry.values():
    part.apply_translation([0,0,.018])
if private:
    photo=np.asarray(Image.open('clothes.png').convert('RGB'))
else:
    # Neutral albedo for the clothing templates in the demo.
    photo=np.full((1254,1254,3),[235,227,215],dtype=np.uint8)
    photo[604:1152]=[32,32,36]
    photo[1152:]=[230,228,222]

def garment(name,x,y,z,color,step=4,sign=1,flip=False):
    surface(name,sign*x*scale,155+(y-30)*scale,z*scale,color,step,(sign<0)!=flip)

def profile(y,rows):
    vals=np.array(rows)
    return PchipInterpolator(vals[:,0],vals[:,1:])(clip(y,vals[0,0],vals[-1,0])).transpose(2,0,1)

def bell(x,w):
    return exp(-(x/w)**2)

def knit(tex,shade):
    # Suppress the backdrop in grazing projections.
    fabric=np.array([239.,229.,214.])
    valid=smooth(157,197,tex[...,0])*smooth(2,12,tex[...,0]-tex[...,2])
    rgb=mix(fabric,tex,valid[...,None])
    return rgb*(shade+rng.normal(0,.012,shade.shape))[...,None]

def sweater():
    a,t=grid(1024,1024)
    c,s=cos(a),sin(a)
    y,w,d,center=profile(t,[
        (0,214,32,32,10),(.016,207,44,43,10),(.04,217,54,49,9),
        (.09,237,96,63,6),(.15,264,137,73,3),(.21,294,136,83,1),
        (.32,348,121,93,0),(.45,406,110,89,0),(.55,450,105,88,2),
        (.68,506,108,89,4),(.745,532,114,87,5),(.8,554,110,90,4),
        (.826,562,115,92,4),(.86,575,109,87,3),(.875,577,109,85,3),
        (.96,605,114,89,2),(.973,607,113,88,2),(1,601,90,66,2)])
    y+=(16*c+6*c*c)*smooth(.3,.04,t)-18*s*s*smooth(.68,.99,t)
    y+=2*sin(4*a+7*t)*smooth(.34,.72,t)
    folds=(1.15*sin(12*a+7*t)+.75*sin(21*a+sin(15*t))+.43*cos(34*a-5*t))*smooth(.16,.44,t)*smooth(.9,.73,t)
    folds+=sin(.19*y+4*sin(4*a)+3*a)*smooth(.57,.83,t)*smooth(.88,.8,t)*2.45
    hem=smooth(.867,.882,t)+smooth(.041,.032,t)
    seam=bell(t-.869,.005)+bell(t-.04,.004)
    x=(w+folds)*s
    z=center+(d+folds)*c*(1+.31*s*s)
    # Map both flat views over the broad panels. The armpits are occluded
    # by the sleeves in the side view, so extend the knit into those areas.
    fx=clip(x,-102,102)
    front=sample(225+fx*.965,clip(y,235,602-17*s*s))
    back=sample(1029-fx*.947,clip(y,210,602-15*s*s))
    tex=mix(back,front,smooth(-.4,.4,c)[...,None])
    tex=mix(tex,np.array([232,222,207]),(.79*smooth(.70,.98,abs(s)))[...,None])
    shade=1+.010*folds-.16*seam+.042*hem*cos(a*212)-.14*smooth(.76,1,abs(s))*bell(t-.42,.21)
    shade-=.22*smooth(.04,0,t)+.22*smooth(.972,1,t)
    garment('Crewneck',x,y,z,knit(tex,shade),8)

def arm(sign):
    a,t=grid(512,768)
    s,c=sin(a),cos(a)
    y,xc,zc,w,d=profile(t,[
        (0,253,113,-15,0,0),(.032,262,121,-18,20,32),
        (.09,282,129,-24,29,46),(.18,313,136,-27,32,52),
        (.27,349,142,-31,34,49),(.42,406,151,-37,33,45),
        (.49,435,155,-39,31,43),(.52,450,154,-37,33,44),
        (.57,469,153,-34,29,41),(.64,496,150,-25,30,39),
        (.74,532,144,-8,27,35),(.82,557,140,7,25,33),
        (.86,568,137,14,26,32),(.885,572,136,17,21,28),
        (.976,598,127,30,20,27),(1,596,126,30,12,14)])
    fold=(2.1*sin(.21*y+2*s+2*sin(3*a)+sign)+1.05*sin(.4*y-3*c+sign))*(
          bell(y-451,28)+.75*bell(y-548,21))
    fold+=sin(a*10+8*t)*smooth(.035,.24,t)*smooth(.88,.76,t)
    y+=(7*s+10*c)*smooth(.57,.96,t)-3*s*bell(t-.15,.12)
    x=xc+(w+fold)*s
    z=zc+(d+fold)*c
    v=clip(y,270,557)
    front=sample(223+sign*(xc+.81*w*s),v)
    back=sample(1031-sign*(xc+.8*w*s),v)
    side=sample(630-z*.92,clip(y,267,582))
    tex=mix(mix(back,front,smooth(-.42,.42,c)[...,None]),side,smooth(.32,.94,s)[...,None])
    shade=1+.012*fold-.18*bell(t-.882,.007)-.12*bell(t-.045,.009)
    shade-=.23*smooth(-.38,-1,s)+.22*smooth(.975,1,t)
    shade+=.05*cos(62*a)*smooth(.875,.9,t)
    tex=mix(tex,np.array([228,216,200]),smooth(.85,.89,t)[...,None])
    garment('Sleeve '+str(sign),x,y,z,knit(tex,shade),8,sign)
    # Hands disappear into slanted trouser pockets. Match the cuff angle.
    a,t=grid(192,96)
    s,c=sin(a),cos(a)
    y=580+94*t+(7*s+10*c)*(1-t)
    x=132-32*t-26*t*t+(12+4*sin(pi*t))*s
    z=24+20*t-45*t*t+(15+3*sin(pi*t))*c
    skin=sample(593+8*c,612+t*10) if private else np.array([183,158,137])
    shade=.86+.13*s-.23*bell(t-.23,.13)-.25*smooth(.52,.88,t)
    garment('Wrist '+str(sign),x,y,z,skin*shade[...,None],3,sign)
    if sign==-1:
        a,t=grid(192,48)
        r=1.65*cos(2*pi*t)
        x=122+(16.8+r)*sin(a)
        z=24+(21+r)*cos(a)
        y=605+7*sin(a)+9*cos(a)+1.65*sin(2*pi*t)
        metal=(.78+.21*cos(9*a+3*t)+.14*sin(13*t))[...,None]*np.array([206,202,192])
        garment('Silver bangle',x,y,z,metal,3,sign)

sweater()
for sign in [-1,1]:
    arm(sign)

def trousers(sign):
    a,t=grid(640,1152)
    a+=pi/2
    s,c=sin(a),cos(a)
    y=545+610*t
    xc,w,d,zc=profile(y,[
        (545,47,47,67,2),(586,51,51,70,1),(606,59,59,78,0),(633,64,64,84,-2),
        (667,63,63,78,4),(701,62,61,72,6),(770,68,54,65,5),
        (836,72,46,55,2),(891,75,41,51,-6),(919,76,40,50,-8),
        (963,78,41,47,-15),(1022,80,40,46,-21),(1087,81,39,43,-22),
        (1124,82,40,47,-22),(1147,82,40,53,-22),(1161,82,39,55,-22)])
    y+=smooth(1087,1150,y)*(3-6*c+1.3*sin(4*a))
    # The inner edges of the two trouser panels meet along the rise.
    rise=smooth(705,655,y)
    angle=clip(a,0,pi)
    hipx=(xc+w)*sin(angle)-.45
    hipz=d*c*(1+.15*sin(angle)**2)
    fold=(sin(9*a+y*.037)+.7*sin(15*a-y*.011))*.68
    fold+=sin(y*.146+3*s+cos(3*a)+sign)*(2.8*bell(y-911,46)+2.4*bell(y-1118,24)+2.5*bell(y-679,44))
    fold*=smooth(564,620,y)*smooth(1163,1143,y)
    x=mix(xc+w*s,hipx,rise)+fold*s*(1-rise)*smooth(682,730,y)
    x-=2.1*bell(y-686,19)*smooth(-.8,-1,s)
    z=zc+mix(d*c,hipz,rise)+fold*c
    # Project each pant leg separately to avoid picking up the background
    # through the gap between the knees.
    u=mix(xc+.79*w*s,.86*hipx,rise)
    front=sample(225+sign*u,clip(y,618,1139))
    back=sample(1029-sign*u,clip(y,618,1151))
    side=sample(630-z*.85,clip(y,637,1142))
    tex=mix(mix(back,front,smooth(-.3,.3,c)[...,None]),side,smooth(.59,.92,s)[...,None])
    dark=np.array([31.,31.,35.])
    tex=mix(dark,tex,smooth(79,47,tex[...,0])[...,None])
    seam=bell(c,.038)
    shade=.97+.038*fold-.16*seam-.32*smooth(-.49,-1,s)-.29*bell(y-598,30)
    shade-=.21*bell(y-1153,2)
    garment('Trousers '+str(sign),x,y,z,tex*shade[...,None],8,sign)

def shoe(sign):
    # Cross sections run from heel to toe. The toe lifts off the ground
    # slightly and curves over the front of a separate rubber sole.
    sections=[(-76,0,1186,1186),(-74,16,1174,1216),(-69,24,1164,1218),
              (-49,28,1143,1219),(-23,29,1129,1220),(4,28,1132,1220),
              (20,29,1144,1221),(44,33,1157,1222),(63,35,1168,1222),
              (83,35,1176,1221),(102,31,1181,1219),(114,24,1186,1217),
              (122,13,1192,1214),(125,0,1202,1202)]
    def spow(x,p):
        return np.sign(x)*abs(x)**p
    a,t=grid(320,480)
    z=-76+201*t
    w,top,bottom=profile(z,sections)
    s,c=spow(sin(a),.67),spow(cos(a),.47)
    y=mix(top,bottom,(1-c)/2)
    y=np.minimum(y,1207-4*smooth(75,125,z))
    sole=smooth(20,16,bottom-y)
    x=82+z*.095+(w+sole*.4)*s
    side=sample(627-.93*z,clip(y,1160,1214))
    front=sample(225+sign*(84+25*s),clip(y,1153,1215))
    tex=mix(side,front,(smooth(4,54,z)*smooth(.02,.9,c))[...,None])
    tex=mix(np.array([223,220,216]),tex,smooth(152,217,tex[...,0:1])*.62)
    shade=1-.13*bell(y-1201+4*smooth(75,125,z),1.25)-.14*bell(y-1156,10)
    shade-=.13*bell(z-82-9*c,1.4)*smooth(.15,.6,c)
    shade-=.14*bell(z+53+10*c,1.8)*(1-sole)
    shade-=.12*bell(abs(s)-.54,.049)*smooth(0,25,z)*smooth(78,55,z)*smooth(.1,.8,c)
    garment('Court shoe '+str(sign),x,y,z,tex*shade[...,None],8,sign)
    # A flat, stitched outsole gives each foot a continuous ground contact.
    a,t=grid(384,80)
    z=24+102*spow(cos(a),.70)
    width=34.3+6.4*smooth(3,65,z)-3.7*bell(z,23)
    rim=1-.018*bell(t,.09)-.06*bell(t-.93,.06)+.018*bell(t-.22,.05)
    inset=smooth(.93,1,t)
    z=mix(24+(z-24)*rim,24,inset)
    x=82+z*.095+width*spow(sin(a),.69)*rim*(1-inset)
    y=1201+21*np.minimum(t/.93,1)-5*smooth(75,125,z)
    rubber=(.97-.18*bell(t-.16,.045)-.14*bell(t-.84,.044)-.13*inset)[...,None]*np.array([236,233,225])
    garment('Outsole '+str(sign),x,y,z,rubber,4,sign)
    for j in range(5):
        a,t=grid(48,64)
        z=28+j*8+3*sin(pi*t)+1.65*cos(a)
        lateral=(t-.5)*35
        w,top,bottom=profile(z,sections)
        y=top+.5*(bottom-top)*(1-(1-abs(lateral/w)**(2/.67))**(.47/2))-.7+1.25*sin(a)
        x=82+z*.095+lateral
        col=(.93+.055*sin(a*3))[...,None]*np.array([253,251,245])
        garment('Lace %s.%s'%(sign,j),x,y,z,col,4,sign,True)

for sign in [-1,1]:
    trousers(sign)
    shoe(sign)
# Set the GLB origin at floor level so it can be placed directly in a scene.
scene.apply_translation([0,(155+(1222-30)*scale-650)*.00039,0])
target=private/'portrait.glb' if private else Path(__file__).resolve().parent/'public/mannequin.glb'
temp=target.with_suffix('.tmp.glb')
scene.export(temp)
temp.replace(target)
