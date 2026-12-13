import mediapipe as mp
import numpy as np
from PIL import Image
v=mp.tasks.vision
model=v.FaceLandmarker.create_from_options(v.FaceLandmarkerOptions(base_options=mp.tasks.BaseOptions(model_asset_path="build/face.task")))
im=np.array(Image.open('reference.png').convert('RGB'))[100:800,:500].copy()
pts=model.detect(mp.Image(image_format=mp.ImageFormat.SRGB,data=im)).face_landmarks[0]
a=np.array([[p.x*500,p.y*700+100,p.z*500] for p in pts])
np.savetxt('face.txt',a[:468],fmt='%.2f')
print(a[[1,4,6,10,152,234,454,33,263,13,14,17,61,291,168,199]])
