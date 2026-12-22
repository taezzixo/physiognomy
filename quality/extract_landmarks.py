# 사진 폴더 → 얼굴 기준점 JSON (로컬 전용, 결과를 저장소에 올리지 않는다)
#   python3 quality/extract_landmarks.py <사진 폴더> <저장소 밖의 출력.json>   (pip install playwright, Chrome 필요)
#   파일 이름: 번호 두 자리 + 성별 M/F, 예: 01F.jpg
import json,os,sys,threading,http.server,functools
from playwright.sync_api import sync_playwright
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__))); IMG=sys.argv[1]; OUT=sys.argv[2]
h=functools.partial(http.server.SimpleHTTPRequestHandler,directory=ROOT)
s=http.server.ThreadingHTTPServer(('127.0.0.1',8123),h); threading.Thread(target=s.serve_forever,daemon=True).start()
out={}
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    pg=b.new_page(); pg.on('pageerror',lambda e:print('ERR',e)); pg.goto('http://127.0.0.1:8123/app/index.html')
    pg.wait_for_function('window.__gw&&window.__gw.landmarker',timeout=90000)
    pg.evaluate("document.querySelector('input[name=mode][value=upload]').click()")
    for f in sorted(os.listdir(IMG)):
        pg.set_input_files('#slots input >> nth=0',os.path.join(IMG,f))
        pg.wait_for_timeout(1500)
        out[f[:3]]=pg.evaluate("""()=>{const s=window.__gw.slots[0];const r=s.res;return {W:s.canvas.width,H:s.canvas.height,exif:s.exif,stats:s.stats,img:[s.img.naturalWidth,s.img.naturalHeight],ok:s.photo.ok,score:s.photo.score,
          res:{faceLandmarks:r.faceLandmarks,faceBlendshapes:r.faceBlendshapes,facialTransformationMatrixes:r.facialTransformationMatrixes.map(m=>({data:[...m.data]}))}}}""")
        print(f,out[f[:3]]['ok'],out[f[:3]]['score'],out[f[:3]]['exif'])
    b.close()
json.dump(out,open(OUT,'w'))
