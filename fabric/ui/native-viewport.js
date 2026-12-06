// The web shell owns chat and reference images. Blender owns all 3D rendering.
// This adapter keeps shared history/selection callbacks independent of a GPU viewer.
(()=>{
 class NativeViewport {
  constructor(panel){
   this.panel=panel;this.canvas=panel.querySelector('canvas');this.panel.hidden=true;
   this.asset=this.target=this.model=this.renderer=this.editMode=this.sceneOps=null;
   this.busy=this.loading=false;this.work=Promise.resolve();this.tags=new WeakMap();
  }
  unload(){this.asset=this.target=null;this.hide()}
  hide(){this.panel.hidden=true}
  tagAsset(asset,revision,images){if(asset&&typeof asset==='object')this.tags.set(asset,{revision,images})}
  tagOf(asset){return asset&&this.tags.get(asset)}
  frameNamed(names){return window.__TAURI__.core.invoke('workspace_focus_objects',{names,sceneId:window.__fabricSceneId}).catch(console.error)}
  showPins(){} // Surface annotations belong to the native viewport.
  setTransforms(){} // The native edit has already applied these transforms.
  adopt(){}
  screenCorners(){return null}
  pointAt(){return null}
  dropAt(){return null}
 }
 window.FabricNativeViewport=NativeViewport;
})();
