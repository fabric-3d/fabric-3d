# SPDX-License-Identifier: GPL-2.0-or-later
"""Generic scene display and ordinary Blender UI operations.

No Fabric remeshing, fitting, rigging or other private algorithms belong here.
"""
import base64
from collections import Counter
import math
import bpy


def viewport_meshes(objects, triangle_budget=14000):
    rows=[]
    graph=bpy.context.evaluated_depsgraph_get()
    share=max(1,triangle_budget//max(1,len(objects)))
    for obj in objects:
        evaluated=obj.evaluated_get(graph)
        mesh=evaluated.to_mesh()
        try:
            mesh.calc_loop_triangles()
            triangles=list(mesh.loop_triangles)
            stride=max(1,math.ceil(len(triangles)/share))
            faces=[list(triangle.vertices) for triangle in triangles[::stride]]
            vertices=[list(obj.matrix_world @ vertex.co) for vertex in mesh.vertices]
            color=list(obj.color[:3])
            if obj.active_material:
                color=list(obj.active_material.diffuse_color[:3])
            counts={'vertices':len(mesh.vertices),'edges':len(mesh.edges),'faces':len(mesh.polygons),
                    'triangles':len(triangles)}
            rows.append({'name':obj.name,'vertices':vertices,'faces':faces,
                'triangles':len(triangles),'evaluated_triangles':len(triangles),'counts':counts,
                'polygon_arities':dict(Counter(len(p.vertices) for p in mesh.polygons)),
                'colors':[color],'color':color,'edge_masks':[7]*len(faces),'normals':None,
                'topology':{'inline':False,'vertices':len(mesh.vertices),'faces':len(mesh.polygons)}})
        finally:
            evaluated.to_mesh_clear()
    return rows


def scene_bones():
    return [{'name':b.name,'rig':rig.name,'parent':b.parent.name if b.parent else None,
             'head':list(rig.matrix_world @ b.head_local),'tail':list(rig.matrix_world @ b.tail_local)}
            for rig in bpy.context.scene.objects if rig.type=='ARMATURE' for b in rig.data.bones]


def apply_edits(edits, **_):
    if edits:
        raise ValueError('Use native Blender controls for manual edits in this UI stage.')


def polygon_topology_file(*_):
    raise ValueError('Simple polygon editing is deferred; use Blender view for native mesh editing.')


def capture_viewport(folder):
    scene=bpy.context.scene
    old_path,old_format=scene.render.filepath,scene.render.image_settings.file_format
    path=folder/'viewport.png'
    try:
        scene.render.filepath=str(path)
        scene.render.image_settings.file_format='PNG'
        bpy.ops.render.opengl(write_still=True,view_context=True)
        return {'base64':base64.b64encode(path.read_bytes()).decode(),'mime':'image/png','purpose':'inspection_preview'}
    finally:
        scene.render.filepath=old_path
        scene.render.image_settings.file_format=old_format
