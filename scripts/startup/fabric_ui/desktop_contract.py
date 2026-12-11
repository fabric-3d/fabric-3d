# SPDX-License-Identifier: GPL-2.0-or-later
"""Public desktop v1 validation, independent of Blender and local scripting.

Mirrors server docs/desktop.md and its published command/property schemas.
Remote capability/schema claims never expand this client's reviewed allowlist.
"""
import base64
import copy
import hashlib
import json
import math
import re
import struct

VERSION = 1
EDITORS = {'VIEW_3D','PROPERTIES','OUTLINER','DOPESHEET_EDITOR','GRAPH_EDITOR','NLA_EDITOR','IMAGE_EDITOR','NODE_EDITOR'}
MODES = {'OBJECT','EDIT','SCULPT','POSE','VERTEX_PAINT','WEIGHT_PAINT','TEXTURE_PAINT'}
OPERATORS = {
    'object.select_all': {'action': ('enum', {'SELECT','DESELECT','INVERT','TOGGLE'})},
    'mesh.select_all': {'action': ('enum', {'SELECT','DESELECT','INVERT','TOGGLE'})},
    'object.mode_set': {'mode': ('enum', MODES), 'toggle': ('bool',)},
    'object.shade_smooth': {}, 'object.shade_flat': {},
    'transform.translate': {'value': ('vector',), 'orient_type': ('enum', {'GLOBAL','LOCAL'})},
    'transform.rotate': {'value': ('number',), 'orient_axis': ('enum', {'X','Y','Z'}), 'orient_type': ('enum', {'GLOBAL','LOCAL'})},
    'transform.resize': {'value': ('vector',), 'orient_type': ('enum', {'GLOBAL','LOCAL'})},
    'view3d.view_selected': {'use_all_regions': ('bool',)},
}
VIEW = {'workspace': ('name',), 'editor': ('enum', EDITORS), 'area_id': ('pattern', r'[0-9]{1,24}'),
        'area_index': ('int',0,100), 'region': ('enum', {'WINDOW','UI','HEADER'})}
COMMANDS = {
    'mesh_cleanup': {'object': ('name',), 'mode': ('enum',{'preview','apply'}), 'merge_distance': ('bounded_number',0,0.01), 'clear_custom_normals': ('bool',), 'recalculate_normals': ('bool',)},
    'get_scene_info': {'object': ('name',)}, 'get_object_info': {'object': ('name',)},
    'blender_ui_info': {}, 'blender_operator_info': {'operator': ('enum',set(OPERATORS))},
    'blender_operator': {**VIEW,'operator': ('enum',set(OPERATORS)), 'properties': ('dict',)},
    'blender_ui': {**VIEW,'editor_type': ('enum',EDITORS),
        'ui_type': ('enum',{'ShaderNodeTree','GeometryNodeTree','CompositorNodeTree','DOPESHEET','TIMELINE'}),
        'properties_context': ('enum',{'RENDER','OUTPUT','VIEW_LAYER','SCENE','WORLD','COLLECTION','OBJECT','MODIFIER','PARTICLES','PHYSICS','OBJECT_DATA','MATERIAL','CONSTRAINT','BONE','BONE_CONSTRAINT'}),
        'object': ('name',),'mode': ('enum',MODES),'frame': ('int',-1048574,1048574)},
    'capture_viewport': {**VIEW,'width': ('int',64,2048),'height': ('int',64,2048)},
    'export_asset': {'objects': ('names',1000),'selection_only': ('bool',)},
    'import_asset': {'base64': ('text',1,70_000_000),'format': ('enum',{'glb','fbx'}),'name': ('name',)},
}
MUTATING = {'mesh_cleanup','blender_operator','blender_ui','import_asset'}


class ContractError(ValueError):
    def __init__(self,message,code='invalid_desktop_request'):
        super().__init__(message)
        self.code=code

    def result(self):
        return {'error': {'code':self.code,'message':str(self)}}


def field(value,spec,path):
    kind=spec[0]
    valid=False
    if kind=='bool':valid=type(value) is bool
    elif kind=='dict':valid=type(value) is dict
    elif kind=='number':valid=type(value) in {int,float} and math.isfinite(value) and -1_000_000<=value<=1_000_000
    elif kind=='bounded_number':valid=type(value) in {int,float} and math.isfinite(value) and spec[1]<=value<=spec[2]
    elif kind=='int':valid=type(value) is int and spec[1]<=value<=spec[2]
    elif kind=='enum':valid=isinstance(value,str) and value in spec[1]
    elif kind=='text':valid=isinstance(value,str) and spec[1]<=len(value)<=spec[2]
    elif kind=='pattern':valid=isinstance(value,str) and re.fullmatch(spec[1],value) is not None
    elif kind=='name':valid=isinstance(value,str) and 1<=len(value)<=128 and not re.search(r'[\x00-\x1f/\\]',value)
    elif kind=='vector':
        valid=type(value) is list and len(value)==3
        if valid:
            for item in value:field(item,('number',),path)
    elif kind=='names':
        valid=type(value) is list and len(value)<=spec[1]
        if valid:
            for item in value:field(item,('name',),path)
    if not valid:raise ContractError('Invalid '+path+'.')


def fields(value,schema,required=(),path='arguments'):
    if type(value) is not dict:raise ContractError(path+' must be an object.')
    if set(value)-set(schema):raise ContractError('Unknown field in '+path+'.')
    if not set(required)<=set(value):raise ContractError('Required field missing in '+path+'.')
    for key,item in value.items():field(item,schema[key],path+'.'+key)


def validate_command(name,args):
    if not isinstance(name,str) or name not in COMMANDS:
        raise ContractError('Unsupported cloud desktop operation.','unsupported_operation')
    required={'mesh_cleanup':('object','mode'),'blender_operator':('operator',),'blender_operator_info':('operator',),
              'import_asset':('base64','format')}.get(name,())
    fields(args,COMMANDS[name],required)
    if name=='blender_operator':
        operation=args['operator']
        required={'object.mode_set':('mode',),'transform.translate':('value',),
                  'transform.resize':('value',),'transform.rotate':('value','orient_axis')}.get(operation,())
        fields(args.get('properties',{}),OPERATORS[operation],required,'properties')
    return copy.deepcopy(args)


def validate_event(value):
    if type(value) is not dict:raise ContractError('Desktop request must be an object.')
    if type(value.get('desktop_protocol')) is not int or value['desktop_protocol']!=VERSION:
        raise ContractError('Unsupported desktop protocol. Update Fabric3D.','unsupported_protocol')
    kind=value.get('type')
    common={'type':('enum',{'execute','question'}),'id':('text',1,200),
            'desktop_protocol':('int',VERSION,VERSION),'agent':('name',)}
    if kind=='execute':
        fields(value,{**common,'tool':('text',1,128),'arguments':('dict',)},('type','id','desktop_protocol','tool','arguments'),'request')
        validate_command(value['tool'],value['arguments'])
    elif kind=='question':
        if set(value)-set(common)-{'question','options','images'}:raise ContractError('Unknown field in question.')
        fields({k:v for k,v in value.items() if k in common},common,('type','id','desktop_protocol'),'request')
        field(value.get('question'),('text',1,16000),'question')
        options=value.get('options',[]);images=value.get('images',[])
        if type(options) is not list or len(options)>12 or type(images) is not list or len(images)>4:raise ContractError('Invalid question attachments/options.')
        for option in options:field(option,('text',0,1000),'option')
        for image in images:
            fields(image,{'base64':('text',1,70_000_000),'mime':('enum',{'image/png','image/jpeg','image/webp'}),'name':('name',)},('base64','mime','name'),'image')
    else:raise ContractError('Unsupported desktop request type.')
    return copy.deepcopy(value)


def fingerprint(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest()


def prepare_asset(args):
    """Only embedded data formats reach native importers; never a .blend file."""
    try:raw=base64.b64decode(args['base64'],validate=True)
    except (ValueError,TypeError):raise ContractError('Invalid asset encoding.') from None
    if not raw or len(raw)>50_000_000:raise ContractError('Asset exceeds the supported size limit.')
    if args['format']=='fbx':
        if not raw.startswith(b'Kaydara FBX Binary  \x00\x1a\x00'):raise ContractError('Only binary FBX is supported.')
        return raw
    try:
        if len(raw)<20 or raw[:4]!=b'glTF' or struct.unpack_from('<II',raw,4)!=(2,len(raw)):
            raise ValueError()
        chunks=[];offset=12
        while offset<len(raw):
            length,kind=struct.unpack_from('<II',raw,offset);offset+=8
            if length%4 or offset+length>len(raw):raise ValueError()
            chunks.append((kind,raw[offset:offset+length]));offset+=length
        if not chunks or chunks[0][0]!=0x4e4f534a or len(chunks)>2 or (len(chunks)==2 and chunks[1][0]!=0x004e4942):raise ValueError()
        doc=json.loads(chunks[0][1])
        if not isinstance(doc,dict) or doc.get('asset',{}).get('version')!='2.0':raise ValueError()
        for buffer in doc.get('buffers',[]):
            if 'uri' in buffer:raise ValueError()
        for image in doc.get('images',[]):
            if 'uri' in image and not re.fullmatch(r'data:image/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+',image['uri']):raise ValueError()
        def scrub(value):
            if isinstance(value,dict):
                value.pop('extras',None)
                for item in value.values():scrub(item)
            elif isinstance(value,list):
                for item in value:scrub(item)
        scrub(doc)
        document=json.dumps(doc,separators=(',',':'),allow_nan=False).encode();document+=b' '*(-len(document)%4)
        chunks[0]=(chunks[0][0],document)
        payload=b''.join(struct.pack('<II',len(data),kind)+data for kind,data in chunks)
        return b'glTF'+struct.pack('<II',2,12+len(payload))+payload
    except (ValueError,TypeError,KeyError,struct.error,RecursionError,AttributeError):
        raise ContractError('Invalid GLB or external asset resource. Use a self-contained GLB.') from None
