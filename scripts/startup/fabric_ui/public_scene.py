# SPDX-License-Identifier: GPL-2.0-or-later
"""Generic scene display and ordinary Blender UI operations.

No Fabric remeshing, fitting, rigging or other private algorithms belong here.
"""
import base64
from collections import Counter
import math
import bpy


def native_mesh_summaries(objects):
    """Names, native counts and bounds; full display geometry is requested on view switch."""
    import fabric_ui
    from mathutils import Vector
    graph=bpy.context.evaluated_depsgraph_get();rows=[]
    for obj in objects:
        evaluated=obj.evaluated_get(graph);mesh=evaluated.data
        faces,tri,quad=fabric_ui.native_mesh_face_counts(mesh)
        triangles=max(0,len(mesh.loops)-2*faces)
        rows.append({'name':obj.name,'vertices':[list(obj.matrix_world@Vector(corner)) for corner in evaluated.bound_box],
                     'faces':[],'triangles':triangles,'evaluated_triangles':triangles,
                     'counts':{'vertices':len(mesh.vertices),'edges':len(mesh.edges),'faces':faces,'triangles':triangles},
                     'polygon_arities':{3:tri,4:quad},'topology':{'inline':False,'vertices':len(mesh.vertices),'faces':faces},
                     'color':list(obj.color[:3]),'colors':[],'normals':None,'edge_masks':[]})
    return rows


def viewport_meshes(objects, triangle_budget=14000):
    rows=[]
    graph=bpy.context.evaluated_depsgraph_get()
    share=max(1,triangle_budget//max(1,len(objects)))
    for obj in objects:
        evaluated=obj.evaluated_get(graph)
        mesh=evaluated.to_mesh()
        try:
            mesh.calc_loop_triangles()
            triangles=mesh.loop_triangles
            stride=max(1,math.ceil(len(triangles)/share))
            sampled=[tuple(triangles[index].vertices) for index in range(0,len(triangles),stride)]
            used=sorted({index for face in sampled for index in face})
            remap={index:offset for offset,index in enumerate(used)}
            faces=[[remap[index] for index in face] for face in sampled]
            vertices=[list(obj.matrix_world @ mesh.vertices[index].co) for index in used]
            # Keep exact evaluated bounds, even when triangle sampling skips an extremity.
            from mathutils import Vector
            vertices.extend(list(obj.matrix_world @ Vector(corner)) for corner in evaluated.bound_box)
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
    """Ordinary user edits against the live scene, in Blender world coordinates."""
    from mathutils import Matrix, Quaternion, Vector
    def vector(value, count=3):
        if not isinstance(value, (list, tuple)) or len(value) != count:
            raise ValueError('Invalid transform vector.')
        if any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) for v in value):
            raise ValueError('Transforms must contain finite numbers.')
        return Vector(value)
    prepared = []
    for edit in edits:
        obj = bpy.context.scene.objects.get(edit.get('name', ''))
        if obj is None and edit.get('action') == 'delete':
            continue
        if obj is None:
            raise ValueError('Object is no longer in this conversation: ' + str(edit.get('name')))
        action = edit.get('action')
        world = obj.matrix_world.copy()
        if action in {'move', 'rotate', 'scale', 'transform'}:
            delta = vector(edit.get('delta', [0, 0, 0]))
            factor = vector(edit.get('factor', [1, 1, 1]))
            axis = vector(edit.get('axis', [0, 0, 1]))
            angle = edit.get('angle', 0)
            if not isinstance(angle, (int, float)) or not math.isfinite(angle) or (angle and axis.length < 1e-10):
                raise ValueError('Invalid rotation.')
            rotation = Quaternion(axis.normalized(), angle).to_matrix() if angle else Matrix.Identity(3)
            basis = rotation @ world.to_3x3() @ Matrix.Diagonal(factor)
            result = basis.to_4x4()
            result.translation = world.translation + delta
            prepared.append((obj, 'transform', result))
        elif action == 'delete':
            prepared.append((obj, action, None))
        elif action == 'visibility' and isinstance(edit.get('visible'), bool):
            prepared.append((obj, action, edit['visible']))
        else:
            raise ValueError('Unsupported scene edit: ' + str(action))
    # Validate the whole batch before changing any object.
    for obj, action, value in prepared:
        if action == 'transform':
            obj.matrix_world = value
        elif action == 'visibility':
            obj.hide_set(not value)
        else:
            with bpy.context.temp_override(selected_objects=[obj], selected_editable_objects=[obj], active_object=obj, object=obj):
                bpy.ops.object.delete(use_global=False)
    bpy.context.view_layer.update()
    return [obj.name for obj, action, _ in prepared if action != 'delete']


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
