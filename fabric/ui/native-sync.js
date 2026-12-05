// One native status request at a time. Changes wake it immediately; idle views rest.
(root=>{
  function start({run,simple,active,visible=()=>!document.hidden,clock=globalThis}){
    let timer=null,running=false,again=false,stopped=false;
    const delay=()=>!visible()?5000:active()?400:simple()?1200:1500;
    const schedule=ms=>{if(timer!==null)clock.clearTimeout(timer);timer=clock.setTimeout(tick,ms)};
    async function tick(){
      timer=null;
      if(stopped)return;
      if(running){again=true;return}
      if(!visible()){schedule(delay());return}
      running=true;
      try{await run()}finally{
        running=false;
        if(!stopped){const next=again?0:delay();again=false;schedule(next)}
      }
    }
    const wake=()=>{if(stopped)return;if(running)again=true;else schedule(0)};
    schedule(0);
    return {wake,stop(){stopped=true;if(timer!==null)clock.clearTimeout(timer)}};
  }
  if(typeof module==='object'&&module.exports)module.exports={start};
  else root.FabricNativeSync={start};
})(typeof window==='undefined'?globalThis:window);
