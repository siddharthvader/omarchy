"""Render a single garment substitution with the upstream FASHN model."""
import sys
from pathlib import Path
import torch
from PIL import Image
from fashn_vton import TryOnPipeline

job=Path(sys.argv[1])
torch.set_num_threads(6)
pipe=TryOnPipeline(weights_dir="/srv/context-os/fitting/weights",device="cpu")
# Use AMX BF16 when exposed by the hypervisor. Keep preprocessing in FP32 and retain the model's native weights.
if "amx_bf16" in Path("/proc/cpuinfo").read_text():
    pipe.tryon_model.to(dtype=torch.bfloat16)
    pipe.inference_dtype=torch.bfloat16
with torch.inference_mode():
    result=pipe(person_image=Image.open(job/"person.jpg").convert("RGB"),
        garment_image=Image.open(job/"garment.jpg").convert("RGB"),category="tops",
        garment_photo_type=sys.argv[2],num_samples=1,num_timesteps=20,seed=42)
result.images[0].save(job/"try-on.webp",quality=92)

