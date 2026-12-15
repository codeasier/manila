import math, wave, array, subprocess, tempfile
from pathlib import Path
out=Path(__file__).resolve().parents[1]/'miniprogram/assets/audio'
out.mkdir(exist_ok=True)
rate=22050
def render(name,length,notes):
    buf=[0.0]*round(length*rate)
    for start,midi,dur,vol in notes:
        freq=440*2**((midi-69)/12)
        for j in range(int(dur*rate)):
            t=j/rate
            x=math.tau*freq*t
            env=min(1,t*300)*math.exp(-5*t/dur)*min(1,(dur-t)*100)
            buf[(round(start*rate)+j)%len(buf)]+=vol*env*(math.sin(x)+.24*math.sin(2.01*x)+.1*math.sin(3*x))
    with tempfile.TemporaryDirectory() as tmp:
        src=Path(tmp)/'mix.wav'
        with wave.open(str(src),'wb') as w:
            w.setparams((1,2,rate,0,'NONE','NONE'))
            w.writeframes(array.array('h',(int(25000*math.tanh(v)) for v in buf)).tobytes())
        subprocess.run(['afconvert','-f','m4af','-d','aac','-b','40000',str(src),str(out/(name+'.m4a'))],check=True)
notes=[]
for bar,(root,third,mel) in enumerate([(50,4,74),(45,4,69),(47,3,71),(43,4,67),(50,4,78),(43,4,76),(45,4,73),(50,4,74)]):
    for step,offset in enumerate([0,7,12+third,12,7,12+third]):
        notes.append((bar*2.4+step*.4,root+offset,1.4,.32 if not step else .19))
    notes.append((bar*2.4+.8,mel,1.5,.18))
render('harbor',19.2,notes)
for name,seq,gap,dur in [('wood',[62,49],.028,.09),('dice',[68,52,74,60,65,55],.064,.07),('bell',[74,81],.14,.65),('coin',[88,93],.07,.29),('storm',[43,38,32],.11,.36),('raid',[46,53,47,41],.12,.31)]:
    render(name,(len(seq)-1)*gap+dur,[(i*gap,n,dur,.8) for i,n in enumerate(seq)])
