#!/bin/bash
# Turn one person's outfit picture into a walking model for the riverwalk. Costs 35 Meshy credits (30 model + 5 rig).
#   tools/outfits/make-outfit.sh make mild him   -> model, shrink; then LOOK at work/mild-him-slim.glb before paying to rig
#   tools/outfits/make-outfit.sh rig  mild him   -> rig + walk, then writes riverwalk/models/mild-him.glb
# Needs work/<outfit>.png (the 2048x2048 picture with both people) and, once, in work/:
#   npm i three@0.170 @gltf-transform/cli && pip install pillow
set -euo pipefail
step=$1 o=$2 who=$3 n=$2-$3 root=$(git rev-parse --show-toplevel); mkdir -p "$root/work"; cd "$root/work"
m() { npm exec --yes --package=meshy-cli@0.4.0 -- meshy "$@" --output-schema v1 --format json --no-update-check; }
id() { python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['result']['task_id'])" "$1"; }
fetch() { python3 - "$@" <<'P'
import json,subprocess,sys
t=json.load(open(sys.argv[1]));print(t['status'],t['consumed_credits'],'credits')
for k in sys.argv[3].split('.'): t=t[k]
subprocess.run(['curl','-sS','--fail','-o',sys.argv[2],t],check=True)
P
}
G=node_modules/.bin/gltf-transform
if [ "$step" = make ]; then
  [ -e $n-gen.json ] && { echo "already submitted: wait on $(id $n-gen.json) instead of paying twice"; exit 1; }
  python3 -c "
from PIL import Image
Image.open('$o.png').convert('RGB').crop((0,80,1010,2048) if '$who'=='him' else (1010,80,2048,2048)).save('$n.png')"
  m image-to-3d create --image-url $n.png --model-type standard --should-texture true --enable-pbr false --texture-resolution 4k --pose-mode a-pose --target-formats glb --async --operation-id $n-gen1 > $n-gen.json
  m image-to-3d wait "$(id $n-gen.json)" --timeout 900 --save-json $n-task.json >/dev/null
  fetch $n-task.json $n.glb model_urls.glb
  r=$(python3 -c "
import struct,json
f=open('$n.glb','rb');f.read(12);l,_=struct.unpack('<II',f.read(8));g=json.loads(f.read(l))
print(min(1,75000/sum(g['accessors'][p['indices']]['count']//3 for m in g['meshes'] for p in m['primitives'])))")
  $G weld $n.glb $n-w.glb; $G simplify $n-w.glb $n-s.glb --ratio $r --error 0.002; $G resize $n-s.glb $n-r.glb --width 2048 --height 2048; $G jpeg $n-r.glb $n-slim.glb --quality 92 --formats '*'; rm $n-[wsr].glb
else
  [ -e $n-rig.json ] && { echo "already submitted: wait on $(id $n-rig.json) instead of paying twice"; exit 1; }
  m rigging create --model-url $n-slim.glb --height-meters $([ $who = him ] && echo 1.8 || echo 1.7) --async --operation-id $n-rig1 > $n-rig.json
  m rigging wait "$(id $n-rig.json)" --timeout 300 --save-json $n-rig-task.json >/dev/null
  fetch $n-rig-task.json $n-walk.glb result.basic_animations.walking_glb_url
  $G optimize $n-walk.glb ../riverwalk/models/$n.glb --compress meshopt --texture-compress webp --texture-size 2048 --simplify false --join false --flatten false --palette false
fi
