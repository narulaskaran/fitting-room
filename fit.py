"""Fit the portrait from five reference photos, in capture order."""
import sys
import mediapipe as mp
import numpy as np
from PIL import Image, ImageOps
from scipy.linalg import orthogonal_procrustes

crops=[(380,425,760,895),(427,338,866,849),(577,465,863,822),
       (536,95,1036,744),(528,716,1300,1765)]
v=mp.tasks.vision
model=v.FaceLandmarker.create_from_options(v.FaceLandmarkerOptions(
    base_options=mp.tasks.BaseOptions(model_asset_path='build/face.task')))
base=np.loadtxt('face.txt')
aligned=[]
for index,(file,box) in enumerate(zip(sys.argv[1:],crops,strict=True)):
    frame=ImageOps.exif_transpose(Image.open(file)).convert('RGB').crop(box)
    if index==3:
        frame=ImageOps.mirror(frame)
    w,h=frame.size
    landmarks=model.detect(mp.Image(image_format=mp.ImageFormat.SRGB,data=np.array(frame))).face_landmarks[0]
    p=np.array([(q.x*w,q.y*h,q.z*w) for q in landmarks[:468]])
    if index==0:
        np.savetxt('projection.txt',p[:,:2],fmt='%.3f')
        # Only the face region is needed for texture sampling.
        frame.save('build/front.png')
    X=p-p.mean(0)
    Y=base-base.mean(0)
    R,scale=orthogonal_procrustes(X,Y)
    aligned.append(X@R*(scale/(X*X).sum())+base.mean(0))

# Keep the smile from the first three shots. Restrict the closed-mouth shots
# to the nose, brows, upper cheeks and temples.
open_mouth=np.average(aligned[:3],axis=0,weights=[.55,.1,.35])
upper=np.average(aligned,axis=0,weights=[.32,.06,.22,.24,.16])
shape=open_mouth+(upper-open_mouth)*np.clip((555-base[:,1:2])/80,0,1)
np.savetxt('shape.txt',shape,fmt='%.3f')
