// Expansion is transient UI state, independent of restored thumbnail focus.
(root=>{
  function attach(stack,dialog,document){
    const expand=()=>{if(!dialog.open)stack.dataset.spread='true'};
    const collapse=()=>{delete stack.dataset.spread};
    stack.addEventListener('pointerenter',expand);
    stack.addEventListener('pointerleave',()=>{if(!dialog.open)collapse()});
    stack.addEventListener('focusin',expand);
    stack.addEventListener('focusout',event=>{if(!stack.contains(event.relatedTarget)&&!dialog.open)collapse()});
    dialog.addEventListener('close',collapse);
    document.addEventListener('pointerdown',event=>{if(!stack.contains(event.target)&&!dialog.contains(event.target))collapse()},true);
    document.addEventListener('keydown',event=>{if(event.key==='Escape')collapse()});
    return {collapse};
  }
  if(typeof module==='object'&&module.exports)module.exports={attach};
  else root.FabricReviewGallery={attach};
})(typeof window==='undefined'?globalThis:window);
