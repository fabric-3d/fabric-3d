# SPDX-License-Identifier: GPL-2.0-or-later
"""Standard native mesh cleanup on an isolated copy; no remote helper execution."""
import math
import bmesh
import bpy


def stats(bm):
    bm.verts.index_update()
    seen = set();duplicates = 0
    for face in bm.faces:
        key = tuple(sorted(vertex.index for vertex in face.verts))
        duplicates += key in seen;seen.add(key)
    return {'vertices': len(bm.verts), 'faces': len(bm.faces),
            'triangles': sum(max(0, len(face.verts)-2) for face in bm.faces),
            'boundary_edges': sum(edge.is_boundary for edge in bm.edges),
            'non_manifold_edges': sum(not edge.is_manifold and not edge.is_boundary for edge in bm.edges),
            'inconsistent_winding': sum(edge.is_manifold and not edge.is_contiguous for edge in bm.edges),
            'duplicate_faces': duplicates,
            'degenerate_faces': sum(face.calc_area() < 1e-14 for face in bm.faces)}


def cleanup(scene, args):
    obj = scene.objects.get(args['object'])
    if obj is None or obj.type != 'MESH':raise ValueError('Choose an existing mesh in this conversation.')
    source = obj.data
    if obj.library or source.library or obj.override_library:
        raise ValueError('Linked library geometry cannot be cleaned in place.')
    if source.shape_keys or obj.vertex_groups:
        raise ValueError('This mesh has deformation data. Use a preservation-aware rig workflow before changing its topology.')
    if obj.mode != 'OBJECT':raise ValueError('Return the target to Object Mode before mesh cleanup.')
    distance = args.get('merge_distance', 0.000001)
    points = [vertex.co for vertex in source.vertices]
    diagonal = math.sqrt(sum((max(p[i] for p in points)-min(p[i] for p in points))**2 for i in range(3))) if points else 0
    if not source.polygons or not diagonal:raise ValueError('The target needs a non-empty finite surface.')
    if not math.isfinite(diagonal):raise ValueError('The mesh has non-finite coordinates.')
    if distance > diagonal*0.001:
        raise ValueError('Merge distance exceeds 0.1% of this mesh extent. Use a smaller measured distance.')
    draft = source.copy();draft.name = source.name+' (cleaned)'
    bm = bmesh.new();applied = False
    try:
        if args.get('clear_custom_normals', True) and draft.has_custom_normals:
            # Blender stores custom split normals in this standard corner attribute.
            attribute = draft.attributes.get('custom_normal')
            if attribute is None:raise ValueError('This Blender build cannot clear custom normals through its mesh data API.')
            draft.attributes.remove(attribute)
        if args.get('recalculate_normals', True) and draft.has_custom_normals:
            raise ValueError('Clear custom normals before recalculating face normals.')
        bm.from_mesh(draft)
        before = stats(bm)
        corner = bm.loops.layers.int.new('_fabric_cleanup_corner')
        face_id = bm.faces.layers.int.new('_fabric_cleanup_face')
        uv_layers = list(bm.loops.layers.uv.items())
        originals = {};materials = {};index = 0
        for number, face in enumerate(bm.faces):
            face[face_id] = number+1;materials[number+1] = (face.material_index, face.smooth)
            for loop in face.loops:
                index += 1;loop[corner] = index
                originals[index] = (loop.vert.co.copy(), {name: tuple(loop[layer].uv) for name,layer in uv_layers})
        if distance:bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=distance)
        # Welding removes coincident duplicate faces in BMesh. Remove any
        # remaining exact topological duplicates without rebuilding materials.
        seen = {};duplicates = []
        bm.verts.index_update()
        for face in bm.faces:
            key = tuple(sorted(v.index for v in face.verts))
            if key in seen:duplicates.append(face)
            else:seen[key] = face
        if duplicates:bmesh.ops.delete(bm, geom=duplicates, context='FACES_ONLY')
        bmesh.ops.dissolve_degenerate(bm, dist=max(distance, diagonal*1e-10), edges=list(bm.edges))
        loose = [edge for edge in bm.edges if not edge.link_faces]
        if loose:bmesh.ops.delete(bm, geom=loose, context='EDGES')
        loose = [vertex for vertex in bm.verts if not vertex.link_faces]
        if loose:bmesh.ops.delete(bm, geom=loose, context='VERTS')
        if args.get('recalculate_normals', True):bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
        bm.normal_update();after = stats(bm)
        if not bm.faces:raise ValueError('Cleanup would remove the entire surface; original mesh kept.')
        # Validate retained corners and face slots before committing any data.
        # UV seams remain loop data, even when their spatial vertices are welded.
        for face in bm.faces:
            if materials.get(face[face_id]) != (face.material_index, face.smooth):
                raise ValueError('Cleanup changed a material region or shading flag; original mesh kept.')
            for loop in face.loops:
                original = originals.get(loop[corner])
                if original is None or (loop.vert.co-original[0]).length > max(distance*2, diagonal*1e-7):
                    raise ValueError('Cleanup changed retained surface corners; original mesh kept.')
                for name,layer in uv_layers:
                    if any(abs(a-b)>1e-7 for a,b in zip(loop[layer].uv, original[1][name])):
                        raise ValueError('Cleanup changed retained UV coordinates; original mesh kept.')
        bm.loops.layers.int.remove(corner);bm.faces.layers.int.remove(face_id)
        bm.to_mesh(draft);draft.update()
        if list(draft.materials) != list(source.materials) or [layer.name for layer in draft.uv_layers] != [layer.name for layer in source.uv_layers]:
            raise ValueError('Cleanup changed material slots or UV layers; original mesh kept.')
        allowed_removed = {'custom_normal'} if args.get('clear_custom_normals', True) else set()
        # Blender omits all-default built-in flag/slot attributes on writeback.
        # Their absence retains the same false/zero values.
        for attribute in source.attributes:
            if attribute.name in {'sharp_edge','sharp_face','material_index'} and all(not item.value for item in attribute.data):
                allowed_removed.add(attribute.name)
        missing = {a.name for a in source.attributes}-{a.name for a in draft.attributes}-allowed_removed
        if missing:raise ValueError('Cleanup cannot preserve these mesh attributes: '+', '.join(sorted(missing)))
        result = {'object':obj.name,'mode':args['mode'],'before':before,'after':after,
                  'removed_vertices':before['vertices']-after['vertices'],
                  'removed_faces':before['faces']-after['faces'],
                  'custom_normals_cleared':bool(source.has_custom_normals and not draft.has_custom_normals),
                  'uv_layers_preserved':[layer.name for layer in source.uv_layers],
                  'materials_preserved':True,'merge_distance':distance,
                  'watertight':after['boundary_edges']==0 and after['non_manifold_edges']==0,
                  'source_preserved':args['mode']=='preview'}
        if args['mode']=='apply':obj.data=draft;applied=True
        return result, applied
    finally:
        bm.free()
        if not applied and draft.users==0:bpy.data.meshes.remove(draft)
