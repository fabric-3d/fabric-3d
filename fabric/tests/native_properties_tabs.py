"""Full native context icons, including disabled contextual tabs, without UI automation."""
import bpy
from types import SimpleNamespace
from bl_ui.space_properties import PROPERTIES_PT_navigation_bar
view=next(area.spaces.active for area in bpy.context.screen.areas if area.type=='PROPERTIES')
items=list(view.bl_rna.properties['context'].enum_items_static)
assert {'FABRIC', 'COMPOSITOR'}.issubset({item.identifier for item in items})
assert view.bl_rna.properties['available_context_flags'].is_readonly
class Layout:
 def __init__(self):self.calls=[];self.enabled=True
 def separator(self,**kwargs):pass
 def column(self,**kwargs):return self
 def row(self,**kwargs):return self
 def menu(self,name,**kwargs):
  pass
 def prop(self,*args,**kwargs):pass
 def operator(self,name,**kwargs):
  assert name=='buttons.fabric_context'
  assert ('icon_value' not in kwargs or isinstance(kwargs['icon_value'],int)),kwargs
  assert ('icon' not in kwargs or isinstance(kwargs['icon'],str)),kwargs
  icons=bpy.types.UILayout.bl_rna.functions['operator'].parameters['icon'].enum_items
  assert kwargs.get('icon_value',0) or kwargs.get('icon') in icons,kwargs
  result=SimpleNamespace();self.calls.append((self.enabled,kwargs,result));return result
layout=Layout()
context=SimpleNamespace(window_manager=SimpleNamespace(fabric=SimpleNamespace(show_properties_tabs=False)),space_data=SimpleNamespace(bl_rna=view.bl_rna,available_context_flags=1<<next(item.value for item in items if item.identifier=='FABRIC'),data_context_icon=0,context='FABRIC'))
PROPERTIES_PT_navigation_bar.draw(SimpleNamespace(layout=layout),context)
assert len(layout.calls)==1
assert layout.calls[0][2].context_id=='FABRIC'
context.window_manager.fabric.show_properties_tabs=True
layout.calls.clear()
PROPERTIES_PT_navigation_bar.draw(SimpleNamespace(layout=layout),context)
assert len(layout.calls)==len(items)
assert sum(enabled for enabled,_,_ in layout.calls)==1
assert [result.context_id for _,_,result in layout.calls][0]=='FABRIC'
assert set(result.context_id for _,_,result in layout.calls)==set(item.identifier for item in items)
assert any(result.context_id=='DATA' and kwargs.get('icon')=='MESH_DATA' for _,kwargs,result in layout.calls)
print('NATIVE_PROPERTIES_TABS_PASS: Chat only by default; every native context in dropdown, availability preserved')
