"""Additional surfaces for switching outfits in the fitting room."""
import numpy as np
from numpy import cos, sin, pi, exp
from scipy.interpolate import PchipInterpolator
from PIL import Image
import trimesh as tm

scene=tm.Scene()
rng=np.random.default_rng(47)
def grid(w=64,h=72):
    return np.meshgrid(np.linspace(-pi,pi,w+1),np.linspace(0,1,h+1))
def mesh(name,x,y,z,tex,mirror=1):
    x,y,z=np.broadcast_arrays(x,y,z)
    pts=np.stack([mirror*x,162-y,z],-1)*.0014625
    h,w=x.shape
    a=np.arange(h*w).reshape(h,w)[:-1,:-1].ravel()
    faces=np.vstack([np.stack(f,1) for f in [(a,a+w,a+1),(a+1,a+w,a+w+1)]])
    u,v=np.meshgrid(np.linspace(0,1,w),np.linspace(1,0,h))
    image=Image.fromarray(np.broadcast_to(tex,(h,w,3)).clip(0,255).astype('uint8'))
    material=tm.visual.material.PBRMaterial(baseColorTexture=image,metallicFactor=0,roughnessFactor=.95,doubleSided=True)
    vis=tm.visual.TextureVisuals(uv=np.stack([u,v],-1).reshape(-1,2),material=material)
    obj=tm.Trimesh(pts.reshape(-1,3),faces[:,::mirror],visual=vis,process=False)
    scene.add_geometry(obj,geom_name=name,node_name=name)
def limb(name,rows,sign):
    a,t=grid()
    r=np.array(rows)
    y=r[0,0]+t*(r[-1,0]-r[0,0])
    x,z,w,d=PchipInterpolator(r[:,0],r[:,1:])(y).transpose(2,0,1)
    shade=.97+.10*sin(a)-.15*exp(-((t-.08)/.08)**2)+rng.normal(0,.029,t.shape)
    skin=shade[...,None]*np.array([174,111,77])
    if name=='Leg':
        skin[y>1089]=((.96+.035*sin(a*29))[...,None]*np.array([236,233,225]))[y>1089]
    mesh(name+str(sign),x+w*sin(a),y,z+d*cos(a),skin,sign)
for sign in [-1,1]:
    limb('Forearm',[(340,141,-30,22,31),(383,149,-33,29,39),(426,154,-38,26,33),
          (451,154,-38,24,32),(485,151,-28,26,34),(535,144,-4,21,27),
          (579,132,20,15,21),(606,123,26,14,16),(626,115,21,10,14)],sign)
    limb('Leg',[(698,63,0,44,52),(758,68,4,47,55),(840,73,7,38,42),
          (878,74,4,34,39),(904,76,1,35,41),(926,76,-5,32,38),(977,79,-16,36,43),
          (1012,80,-20,33,39),(1085,82,-24,22,28),(1110,82,-26,21,26),(1164,82,-26,23,28)],sign)
    a,t=grid(64,20)
    # Folded collar from the back of the neck to the two front points.
    u=(a+pi)/2
    v=u+.012+.10*(1-t)*np.exp(-u*2)
    front=exp(-u*1.97)
    x=(43+27*t)*sin(v)+front*t*28
    z=(48+26*t)*cos(v)+12+front*3
    y=197+21*cos(v)+t*(24+24*front)+4*sin(pi*t)
    tint=(.93+.08*cos(pi*t)-.15*exp(-((t-.95)/.06)**2))[...,None]
    mesh('Collar'+str(sign),x,y,z,tint*np.array([244,240,230]),sign)
a,t=grid(20,44)
s=a/pi
y=225+88*t
z=PchipInterpolator([225,240,254,271,291,313],[63,68,73,78,84,91])(y)
mesh('Placket',s*9,y,z+2,(.87+.09*cos(pi*s))[...,None]*np.array([240,235,230]))
for i in range(3):
    a,t=grid(20,10)
    y=248+i*26
    mesh('Button'+str(i),3.4*sin(a)*sin(pi*t),y-3.4*cos(pi*t),
         74+8*i+2*cos(a)*sin(pi*t),np.array([199,184,154]))
scene.apply_translation([0,1.55025,0])
scene.export('public/variants.glb')
