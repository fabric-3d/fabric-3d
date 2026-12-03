// A small local preview mask. Complex backgrounds are left to the component segmenter.
(function(root){
  function foreground(pixels,width,height){
    const total=width*height;
    const corners=[0,width-1,total-width,total-1];
    const transparent=corners.filter(index=>pixels[index*4+3]<32).length>=3;
    if(transparent){
      return Uint8Array.from({length:total},(_,index)=>pixels[index*4+3]);
    }
    const color=corners.map(index=>pixels.subarray(index*4,index*4+3));
    function distance(index,[r,g,b]){
      const offset=index*4;
      return Math.max(Math.abs(pixels[offset]-r),Math.abs(pixels[offset+1]-g),Math.abs(pixels[offset+2]-b));
    }
    if(corners.some(index=>distance(index,color[0])>36))return null;
    const alpha=new Uint8Array(total).fill(255);
    const queue=new Int32Array(total);
    let head=0,tail=0;
    function visit(index){
      if(!alpha[index]||!color.some(sample=>distance(index,sample)<=26))return;
      alpha[index]=0;
      queue[tail++]=index;
    }
    for(let x=0;x<width;x++){
      visit(x);
      visit(total-width+x);
    }
    for(let y=1;y<height-1;y++){
      visit(y*width);
      visit(y*width+width-1);
    }
    while(head<tail){
      const index=queue[head++];
      const x=index%width;
      if(x>0)visit(index-1);
      if(x<width-1)visit(index+1);
      if(index>=width)visit(index-width);
      if(index<total-width)visit(index+width);
    }
    const subject=total-tail;
    return subject>total*.015&&subject<total*.9?alpha:null;
  }

  // Trace exposed pixel edges in order, keeping concave details (arms, legs,
  // handles, etc.). A bounding box or angle-sorted points cut across those details.
  function contour(alpha,width,height){
    const edges=new Map();
    const stride=width+1;
    const covered=(x,y)=>x>=0&&y>=0&&x<width&&y<height&&alpha[y*width+x]>=128;
    function edge(x,y,dx,dy,direction){
      const start=y*stride+x;
      const list=edges.get(start)||[];
      list.push({end:(y+dy)*stride+x+dx,direction});
      edges.set(start,list);
    }
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      if(!covered(x,y))continue;
      if(!covered(x,y-1))edge(x,y,1,0,0);
      if(!covered(x+1,y))edge(x+1,y,0,1,1);
      if(!covered(x,y+1))edge(x+1,y+1,-1,0,2);
      if(!covered(x-1,y))edge(x,y+1,0,-1,3);
    }
    let outline=[],largest=0;
    while(edges.size){
      const start=edges.keys().next().value;
      const loop=[];
      let vertex=start,direction=edges.get(start)[0].direction;
      do{
        loop.push([vertex%stride,Math.floor(vertex/stride)]);
        const list=edges.get(vertex);
        if(!list)break;
        // At a diagonal pixel contact, turn right to stay on the same island.
        const priority=[1,0,3,2];
        list.sort((a,b)=>priority.indexOf((a.direction-direction+4)%4)-priority.indexOf((b.direction-direction+4)%4));
        const next=list.shift();
        if(!list.length)edges.delete(vertex);
        vertex=next.end;direction=next.direction;
      }while(vertex!==start);
      const area=loop.reduce((sum,[x,y],i)=>{
        const [nx,ny]=loop[(i+1)%loop.length];
        return sum+x*ny-nx*y;
      },0);
      // Clockwise exterior loops have positive area; holes and specks lose.
      if(area>largest){largest=area;outline=loop}
    }
    if(!outline.length)return [];
    const lengths=outline.map(([x,y],i)=>{
      const [nx,ny]=outline[(i+1)%outline.length];
      return Math.hypot(nx-x,ny-y);
    });
    const perimeter=lengths.reduce((sum,length)=>sum+length,0);
    const count=Math.min(768,Math.max(32,Math.ceil(perimeter/2)));
    let segment=0,start=0;
    return Array.from({length:count},(_,index)=>{
      const distance=index*perimeter/count;
      while(start+lengths[segment]<distance){start+=lengths[segment++]}
      const t=(distance-start)/lengths[segment];
      const [x,y]=outline[segment], [nx,ny]=outline[(segment+1)%outline.length];
      return [(x+(nx-x)*t)/width,(y+(ny-y)*t)/height];
    });
  }

  // Match the image's object-fit:contain sizing, including reference margins.
  function fittedContour(preview,box){
    const scale=Math.min(box.width/preview.width,box.height/preview.height);
    const width=preview.width*scale,height=preview.height*scale;
    const left=box.left+(box.width-width)/2,top=box.top+(box.height-height)/2;
    return preview.contour.map(([x,y])=>[left+x*width,top+y*height]);
  }

  async function prepare(image){
    if(!image?.base64||!/^image\/(png|jpeg|webp)$/.test(image.mime))return null;
    const source=new Image();
    source.src='data:'+image.mime+';base64,'+image.base64;
    await source.decode();
    const scale=Math.min(1,288/Math.max(source.naturalWidth,source.naturalHeight));
    const canvas=document.createElement('canvas');
    const width=canvas.width=Math.max(1,Math.round(source.naturalWidth*scale));
    const height=canvas.height=Math.max(1,Math.round(source.naturalHeight*scale));
    const context=canvas.getContext('2d',{willReadFrequently:true});
    context.drawImage(source,0,0,width,height);
    const imageData=context.getImageData(0,0,width,height);
    const alpha=foreground(imageData.data,width,height);
    if(!alpha)return null;
    imageData.data.fill(0);
    alpha.forEach((value,index)=>{imageData.data[index*4+3]=value});
    context.putImageData(imageData,0,0);
    return {url:canvas.toDataURL('image/png'),width,height,contour:contour(alpha,width,height)};
  }

  async function make(image){return (await prepare(image))?.url??null}

  const api={foreground,contour,fittedContour,prepare,make};
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.FabricGenerationSilhouette=api;
})(globalThis);
