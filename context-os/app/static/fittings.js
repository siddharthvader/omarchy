const photoInput = (id,label) => '<label class="upload">'+label+'<input type="file" id="'+id+'" accept="image/jpeg,image/png,image/webp"></label>';
async function jpeg(file) {
  const image=await createImageBitmap(file);
  try{
    const scale=Math.min(1,1152/Math.max(image.width,image.height)),canvas=document.createElement("canvas");
    canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
    const ctx=canvas.getContext("2d");ctx.fillStyle="white";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
    return canvas.toDataURL("image/jpeg",.87).split(",")[1];
  }finally{image.close();}
}
export function fittingForm({panel,api,context,refresh,escape}) {
  const cid=context.id, url="/api/contexts/"+cid+"/fittings";
  const submit=async body=>{await api(url,body);document.getElementById("panel").close();await refresh(cid);};
  panel("Photo fitting",'<form class="new-form" id="fit-form"><p>Render a new upper-body try-on inside this VM. Use the sample photos or select your own.</p><label>Look name<input id="fit-label" value="New fitting" maxlength="64" required></label><div class="input-photos">'+photoInput("fit-person","Person photo")+photoInput("fit-garment","Garment photo")+'</div><label>Garment photo type<select id="fit-mode"><option value="model">Worn by a person</option><option value="flat-lay">Flat lay or product photo</option></select></label><button class="primary">Render fitting</button><small id="fit-error">Default inputs: olive jacket portrait and oat linen garment.</small></form>');
  document.getElementById("fit-form").onsubmit=async e=>{
    e.preventDefault();const form=e.currentTarget,b=form.querySelector("button");b.disabled=true;
    try{
      const a=document.getElementById("fit-person").files[0], g=document.getElementById("fit-garment").files[0];
      if([a,g].some(f=>f&&f.size>15_000_000))throw new Error("Choose images smaller than 15 MB.");
      await submit({label:document.getElementById("fit-label").value,photoType:document.getElementById("fit-mode").value,person:a?await jpeg(a):"sample:olive-black",garment:g?await jpeg(g):"sample:oat-black"});
    }catch(err){document.getElementById("fit-error").textContent=err.message;b.disabled=false;}
  };
}
export function fittingList(c,escape) {
  if(!c.fittings?.length)return "";
  const base="/api/contexts/"+c.id+"/fittings/";
  return '<div class="fit-library"><h2>Photo fittings</h2>'+c.fittings.map(f=>'<article class="fit-item">'+(f.status==="completed"?'<button class="fit-thumb" data-fit-id="'+f.id+'"><img src="'+base+f.id+'/result" alt="'+escape(f.label)+'"></button>':'')+'<div><strong>'+escape(f.label)+'</strong><p>'+escape(f.status==="running"?"Rendering in this VM…":f.detail)+'</p></div>'+(f.status==="failed"?'<button class="quiet" data-fit-retry="'+f.id+'">Retry</button>':f.status==="completed"?'<button class="quiet" data-fit-id="'+f.id+'">Inspect result</button>':'')+'</article>').join("")+'</div>';
}
export function inspectFit(c,id,panel,escape) {
  const f=c.fittings.find(x=>x.id===id);if(!f)return;
  const url="/api/contexts/"+c.id+"/fittings/"+id+"/";
  panel(f.label,'<div class="fit-proof">'+[["person","Person"],["garment","Garment"],["result","Generated"]].map(([k,n])=>'<figure><img src="'+url+k+'" alt="'+n+' photo"><figcaption>'+n+'</figcaption></figure>').join("")+'</div><p>'+escape(f.detail)+'</p>');
}

