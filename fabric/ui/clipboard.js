// Focused text copying must never fall through to scene/object shortcuts.
(root=>{
  function selectedText(document,event){
    if(event.altKey||event.shiftKey||!(event.ctrlKey||event.metaKey)||event.key?.toLowerCase()!=='c')return null;
    const active=document.activeElement;
    if(active?.matches?.('input,textarea')){
      if(active.type==='password'||typeof active.selectionStart!=='number')return null;
      return active.value.slice(active.selectionStart,active.selectionEnd)||null;
    }
    if(event.target?.closest?.('canvas,.viewport'))return null;
    const selection=document.getSelection();
    const anchor=selection?.anchorNode?.parentElement;
    return anchor?.closest?.('.transcript,[contenteditable]')?selection.toString()||null:null;
  }
  function install({document,writeText}){
    const handler=event=>{
      const text=selectedText(document,event);if(text===null)return;
      event.preventDefault();event.stopPropagation();
      Promise.resolve(writeText(text)).catch(error=>console.error('Could not copy selected text',error));
    };
    document.addEventListener('keydown',handler,true);
    return ()=>document.removeEventListener('keydown',handler,true);
  }
  if(typeof module==='object'&&module.exports)module.exports={selectedText,install};else root.FabricClipboard={selectedText,install};
})(typeof window==='undefined'?globalThis:window);
