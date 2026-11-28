import bpy
import bmesh
import math
import os
import sys
from mathutils import Matrix, Vector

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
OUT_DIR = os.path.join(ROOT, 'public', 'assets', 'characters')
BASE_BLEND = '/tmp/human-base-v1.4.1/human-base-meshes-bundle-v1.4.1/human_base_meshes_bundle.blend'


def srgb(hex_value):
    value = hex_value.lstrip('#')
    channels = []
    for i in (0, 2, 4):
        channel = int(value[i:i + 2], 16) / 255.0
        channels.append(channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4)
    return tuple(channels) + (1.0,)


def material(name, color, roughness=0.6, metallic=0.0):
    mat = bpy.data.materials.get(name)
    if mat:
        return mat
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get('Principled BSDF')
    bsdf.inputs['Base Color'].default_value = srgb(color)
    bsdf.inputs['Roughness'].default_value = roughness
    bsdf.inputs['Metallic'].default_value = metallic
    return mat


def duplicate_object(source, collection, suffix):
    obj = source.copy()
    obj.data = source.data.copy()
    obj.name = f'{source.name}.{suffix}'
    collection.objects.link(obj)
    return obj


def bake_world_transform(obj):
    obj.data.transform(obj.matrix_world)
    obj.matrix_world = Matrix.Identity(4)


def apply_modifiers(obj):
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    for modifier in list(obj.modifiers):
        try:
            bpy.ops.object.modifier_apply(modifier=modifier.name)
        except Exception as exc:
            print('modifier apply skipped', obj.name, modifier.name, exc)
    obj.select_set(False)


def is_arm_region(x, z, height):
    return abs(x) > 0.31 and z < height * 0.79


def assign_uniform_material(body, mat):
    body.data.materials.clear()
    body.data.materials.append(mat)
    for poly in body.data.polygons:
        poly.material_index = 0


def create_clothing_shell(source, name, predicate, mat, offset=0.006, thickness=0.014, height=1.7):
    shell = source.copy()
    shell.data = source.data.copy()
    shell.name = name
    bpy.context.collection.objects.link(shell)
    bm = bmesh.new()
    bm.from_mesh(shell.data)
    bm.normal_update()
    remove = [face for face in bm.faces if not predicate(face.calc_center_median(), height)]
    bmesh.ops.delete(bm, geom=remove, context='FACES')
    bm.normal_update()
    for vertex in bm.verts:
        vertex.co += vertex.normal * offset
    bm.to_mesh(shell.data)
    bm.free()
    shell.data.materials.clear()
    shell.data.materials.append(mat)
    for poly in shell.data.polygons:
        poly.material_index = 0
        poly.use_smooth = True
    solidify = shell.modifiers.new('cloth thickness', 'SOLIDIFY')
    solidify.thickness = thickness
    solidify.offset = 1.0
    solidify.use_rim = True
    bpy.context.view_layer.objects.active = shell
    shell.select_set(True)
    bpy.ops.object.modifier_apply(modifier=solidify.name)
    shell.select_set(False)
    return shell


def shirt_region(center, height):
    x = abs(center.x)
    z = center.z
    if z < height * 0.59 or z > height * 0.875:
        return False
    if x < height * 0.17:
        return True
    return x < height * 0.27 and z > height * 0.66


def pants_region(center, height):
    x = abs(center.x)
    z = center.z
    if x > height * 0.2:
        return False
    return z < height * 0.61 or (x < height * 0.17 and z < height * 0.66)


def shoe_region(center, height):
    return center.z < height * 0.075 and abs(center.x) < height * 0.2


def assign_body_materials(body, mats, height):
    body.data.materials.clear()
    for mat in mats:
        body.data.materials.append(mat)
    skin_i, shirt_i, pants_i, shoes_i = range(4)
    body.data.calc_loop_triangles()
    for poly in body.data.polygons:
        center = poly.center
        x = center.x
        z = center.z
        if z < height * 0.072:
            poly.material_index = shoes_i
        elif is_arm_region(x, z, height):
            # Bare forearms and hands; the upper arms stay fully sleeved. The
            # old broad x-test turned every upper arm into skin, which read as
            # a sleeveless leotard from the chase camera.
            poly.material_index = skin_i if z < height * 0.585 else shirt_i
        elif z < height * 0.665:
            poly.material_index = pants_i
        elif z < height * 0.875:
            poly.material_index = shirt_i
        else:
            poly.material_index = skin_i


def bake_character_vertex_colors(body):
    mesh = body.data
    attribute = mesh.color_attributes.get('Color')
    if attribute is None:
        attribute = mesh.color_attributes.new(name='Color', type='FLOAT_COLOR', domain='CORNER')
    materials = list(mesh.materials)
    for poly in mesh.polygons:
        material = materials[poly.material_index] if poly.material_index < len(materials) else None
        color = (1.0, 1.0, 1.0, 1.0)
        if material and material.use_nodes:
            bsdf = material.node_tree.nodes.get('Principled BSDF')
            if bsdf:
                color = tuple(bsdf.inputs['Base Color'].default_value)
        for loop_index in poly.loop_indices:
            attribute.data[loop_index].color = color
    mesh.color_attributes.active_color = attribute
    mesh.materials.clear()
    mat = bpy.data.materials.new('CharacterVertexColor')
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    bsdf = nodes.get('Principled BSDF')
    bsdf.inputs['Roughness'].default_value = 0.64
    bsdf.inputs['Metallic'].default_value = 0.01
    vertex_color = nodes.new('ShaderNodeVertexColor')
    vertex_color.layer_name = 'Color'
    links.new(vertex_color.outputs['Color'], bsdf.inputs['Base Color'])
    mesh.materials.append(mat)


def add_normal_map(mat, path, strength=0.45):
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    bsdf = nodes.get('Principled BSDF')
    texture = nodes.new('ShaderNodeTexImage')
    texture.image = bpy.data.images.load(os.path.join(ROOT, path), check_existing=True)
    texture.image.colorspace_settings.name = 'Non-Color'
    texture.interpolation = 'Linear'
    normal = nodes.new('ShaderNodeNormalMap')
    normal.inputs['Strength'].default_value = strength
    links.new(texture.outputs['Color'], normal.inputs['Color'])
    links.new(normal.outputs['Normal'], bsdf.inputs['Normal'])
    return texture


def add_box(name, location, scale, mat, bevel=0.01, rotation=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location, rotation=rotation)
    obj = bpy.context.object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if bevel > 0:
        mod = obj.modifiers.new('soft edges', 'BEVEL')
        mod.width = bevel
        mod.segments = 3
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=mod.name)
    obj.data.materials.append(mat)
    return obj


def add_uv(name, location, scale, mat, segments=24, rings=16):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=segments, ring_count=rings, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.data.materials.append(mat)
    return obj


def add_ring(name, location, major_radius, minor_radius, mat, scale=(1, 1, 1), rotation=(0, 0, 0)):
    bpy.ops.mesh.primitive_torus_add(major_radius=major_radius, minor_radius=minor_radius, major_segments=20, minor_segments=6, location=location, rotation=rotation)
    obj = bpy.context.object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.data.materials.append(mat)
    return obj


def add_curve(name, points, bevel, mat):
    curve = bpy.data.curves.new(name, 'CURVE')
    curve.dimensions = '3D'
    curve.resolution_u = 1
    curve.bevel_depth = bevel
    curve.bevel_resolution = 2
    spline = curve.splines.new('BEZIER')
    spline.bezier_points.add(len(points) - 1)
    for point, co in zip(spline.bezier_points, points):
        point.co = co
        point.handle_left_type = 'AUTO'
        point.handle_right_type = 'AUTO'
    obj = bpy.data.objects.new(name, curve)
    bpy.context.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.convert(target='MESH')
    obj.select_set(False)
    obj.data.materials.append(mat)
    return obj


def jacket_region(center, height):
    """Open-front overshirt mask for the realistic body surface."""
    x = abs(center.x)
    y = center.y
    z = center.z
    if z < height * 0.575 or z > height * 0.89:
        return False
    if x > height * 0.34:
        return False
    # Keep the center of the chest open so the shirt and its texture read as a
    # separate layer instead of the jacket looking sprayed onto the torso.
    if y < -height * 0.018 and x < height * 0.072 and z < height * 0.86:
        return False
    return True


def rigid_skin(obj, arm, bone_name):
    group = obj.vertex_groups.new(name=bone_name)
    group.add(list(range(len(obj.data.vertices))), 1.0, 'REPLACE')
    mod = obj.modifiers.new('Armature', 'ARMATURE')
    mod.object = arm
    obj.parent = arm



def point_segment_distance(point, head, tail):
    ab = tail - head
    denom = ab.length_squared
    if denom < 1e-9:
        return (point - head).length
    t = max(0.0, min(1.0, (point - head).dot(ab) / denom))
    return (point - (head + ab * t)).length


def skin_body_to_rig(body, arm, height):
    deform_bones = []
    for bone in arm.data.bones:
        if bone.name == 'root':
            continue
        deform_bones.append((bone.name, bone.head_local.copy(), bone.tail_local.copy()))
    groups = {name: body.vertex_groups.new(name=name) for name, _, _ in deform_bones}
    for vertex in body.data.vertices:
        co = vertex.co
        candidates = []
        for bone_name, head, tail in deform_bones:
            if co.x > height * 0.035 and bone_name.endswith('.R'):
                continue
            if co.x < -height * 0.035 and bone_name.endswith('.L'):
                continue
            distance = point_segment_distance(co, head, tail)
            # Bones near the torso should not steal nearby arm/leg vertices.
            candidates.append((distance, bone_name))
        candidates.sort(key=lambda item: item[0])
        chosen = candidates[:2]
        weights = []
        for distance, bone_name in chosen:
            weights.append((bone_name, 1.0 / max(distance, height * 0.008) ** 3.4))
        total = sum(value for _, value in weights) or 1.0
        for bone_name, weight in weights:
            groups[bone_name].add([vertex.index], weight / total, 'REPLACE')
    mod = body.modifiers.new('Armature', 'ARMATURE')
    mod.object = arm
    body.parent = arm


def create_armature(height, name):
    arm_data = bpy.data.armatures.new(name + 'Armature')
    arm = bpy.data.objects.new(name + 'Armature', arm_data)
    bpy.context.collection.objects.link(arm)
    bpy.context.view_layer.objects.active = arm
    arm.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT')
    eb = arm_data.edit_bones

    bones = {}
    def bone(bone_name, head, tail, parent=None, connected=False):
        b = eb.new(bone_name)
        b.head = head
        b.tail = tail
        if parent:
            b.parent = bones[parent]
            b.use_connect = connected
        bones[bone_name] = b
        return b

    hip_z = height * 0.54
    spine_z = height * 0.62
    chest_z = height * 0.76
    neck_z = height * 0.88
    head_z = height * 0.925
    top_z = height * 1.02
    shoulder_z = height * 0.84
    elbow_z = height * 0.70
    wrist_z = height * 0.55
    knee_z = height * 0.306
    ankle_z = height * 0.075
    x_hip = height * 0.061
    x_shoulder = height * 0.13
    x_elbow = height * 0.225
    x_wrist = height * 0.31

    bone('root', (0, 0, 0), (0, 0, height * 0.06))
    bone('hips', (0, 0, hip_z), (0, 0, spine_z), 'root')
    bone('spine', (0, 0, spine_z), (0, 0, chest_z), 'hips', True)
    bone('chest', (0, 0, chest_z), (0, 0, neck_z), 'spine', True)
    bone('neck', (0, 0, neck_z), (0, 0, head_z), 'chest', True)
    bone('head', (0, 0, head_z), (0, 0, top_z), 'neck', True)

    for suffix, side in [('L', 1), ('R', -1)]:
        bone(f'shoulder.{suffix}', (0, 0, shoulder_z), (side * x_shoulder, 0, shoulder_z), 'chest')
        bone(f'upper_arm.{suffix}', (side * x_shoulder, 0, shoulder_z), (side * x_elbow, 0, elbow_z), f'shoulder.{suffix}', True)
        bone(f'forearm.{suffix}', (side * x_elbow, 0, elbow_z), (side * x_wrist, 0, wrist_z), f'upper_arm.{suffix}', True)
        bone(f'hand.{suffix}', (side * x_wrist, 0, wrist_z), (side * (x_wrist + height * 0.028), 0, wrist_z - height * 0.055), f'forearm.{suffix}', True)
        bone(f'thigh.{suffix}', (side * x_hip, 0, hip_z), (side * (x_hip + height * 0.009), 0, knee_z), 'hips')
        bone(f'shin.{suffix}', (side * (x_hip + height * 0.009), 0, knee_z), (side * (x_hip + height * 0.012), 0, ankle_z), f'thigh.{suffix}', True)
        bone(f'foot.{suffix}', (side * (x_hip + height * 0.012), 0, ankle_z), (side * (x_hip + height * 0.012), height * 0.13, height * 0.035), f'shin.{suffix}', True)

    bpy.ops.object.mode_set(mode='OBJECT')
    arm.select_set(False)
    return arm


def set_pose(arm, rotations):
    for bone_name, rot in rotations.items():
        pb = arm.pose.bones[bone_name]
        pb.rotation_mode = 'XYZ'
        pb.rotation_euler = rot


def make_action(arm, action_name, frames, frame_end, cyclic=True):
    action = bpy.data.actions.new(action_name)
    arm.animation_data_create()
    arm.animation_data.action = action
    for frame, pose in frames:
        bpy.context.scene.frame_set(frame)
        rotations = dict(pose)
        root_location = rotations.pop('__root_location__', (0.0, 0.0, 0.0))
        for pb in arm.pose.bones:
            pb.rotation_mode = 'XYZ'
            pb.rotation_euler = (0, 0, 0)
            pb.location = (0, 0, 0)
        set_pose(arm, rotations)
        arm.pose.bones['root'].location = root_location
        for pb in arm.pose.bones:
            if pb.name in rotations or pb.name == 'root':
                pb.keyframe_insert('rotation_euler', frame=frame, group=pb.name)
                if pb.name == 'root':
                    pb.keyframe_insert('location', frame=frame, group=pb.name)

    # Organic curves with a cyclic modifier keep the loop seam from losing
    # velocity. The glTF exporter samples these curves into compact key tracks.
    fcurves = []
    for layer in action.layers:
        for strip in layer.strips:
            for channelbag in strip.channelbags:
                fcurves.extend(channelbag.fcurves)
    for fcurve in fcurves:
        for point in fcurve.keyframe_points:
            point.interpolation = 'BEZIER'
            point.handle_left_type = 'AUTO_CLAMPED'
            point.handle_right_type = 'AUTO_CLAMPED'
        if cyclic:
            fcurve.modifiers.new(type='CYCLES')
    action.use_fake_user = True
    return action


def gait_pose(lead, stage, running=False):
    specs = {
        'walk': {
            'contact': ((0.68, -0.06, 0.16), (-0.52, 0.52, -0.36), 0.002, -0.018),
            'down': ((0.40, 0.24, 0.02), (-0.28, 0.82, -0.22), -0.020, -0.024),
            'pass': ((-0.05, 0.12, -0.04), (0.04, 0.86, 0.22), 0.010, -0.008),
            'up': ((-0.38, 0.24, -0.34), (0.48, 0.52, 0.14), 0.024, 0.012),
        },
        'run': {
            'contact': ((0.85, -0.12, 0.08), (-0.62, 1.00, -0.22), 0.015, -0.012),
            'down': ((0.48, 0.30, -0.02), (-0.30, 1.18, -0.12), -0.012, -0.018),
            'push': ((-0.22, 0.30, -0.40), (0.36, 0.94, 0.14), 0.025, 0.010),
            'flight': ((-0.58, 0.72, -0.28), (0.72, 0.58, 0.16), 0.055, 0.000),
        },
    }
    lead_values, trail_values, bob, sway = specs['run' if running else 'walk'][stage]
    lateral = 1.0 if lead == 'L' else -1.0
    lead_suffix = lead
    trail_suffix = 'R' if lead == 'L' else 'L'
    lean = 0.15 if running else 0.038
    hip_yaw = 0.085 if running else 0.050
    hip_roll = 0.042 if running else 0.026
    arm_swing = 0.68 if running else 0.41
    elbow_base = 0.46 if running else 0.19

    pose = {
        f'thigh.{lead_suffix}': (lead_values[0], 0.0, 0.0),
        f'shin.{lead_suffix}': (lead_values[1], 0.0, 0.0),
        f'foot.{lead_suffix}': (lead_values[2], 0.0, 0.0),
        f'thigh.{trail_suffix}': (trail_values[0], 0.0, 0.0),
        f'shin.{trail_suffix}': (trail_values[1], 0.0, 0.0),
        f'foot.{trail_suffix}': (trail_values[2], 0.0, 0.0),
        'hips': (lean * 0.42, lateral * hip_yaw, lateral * hip_roll),
        'spine': (lean * 0.30, -lateral * hip_yaw * 0.35, -lateral * hip_roll * 0.40),
        'chest': (lean, -lateral * hip_yaw * 1.15, -lateral * hip_roll * 0.58),
        'neck': (-lean * 0.30, lateral * hip_yaw * 0.20, lateral * hip_roll * 0.18),
        'head': (-lean * 0.34, lateral * hip_yaw * 0.28, lateral * hip_roll * 0.20),
        f'upper_arm.{lead_suffix}': (-arm_swing, 0.0, 0.0),
        f'upper_arm.{trail_suffix}': (arm_swing, 0.0, 0.0),
        f'forearm.{lead_suffix}': (-elbow_base - arm_swing * 0.24, 0.0, 0.0),
        f'forearm.{trail_suffix}': (-elbow_base - arm_swing * 0.52, 0.0, 0.0),
        f'hand.{lead_suffix}': (0.025, 0.0, 0.0),
        f'hand.{trail_suffix}': (-0.02, 0.0, 0.0),
        '__root_location__': (lateral * sway, bob, 0.0),
    }
    return pose


def idle_pose(breath=0.0, shift=0.0, look=(0.0, -0.01, 0.0)):
    return {
        'hips': (0.012 + breath * 0.004, shift * 0.016, shift * 0.018),
        'spine': (0.010 - breath * 0.006, -shift * 0.012, -shift * 0.010),
        'chest': (0.008 - breath * 0.022, -shift * 0.014, -shift * 0.008),
        'neck': (-breath * 0.010, look[1] * 0.35, look[2] * 0.35),
        'head': (look[0], look[1], look[2]),
        'shoulder.L': (0.0, 0.0, -0.018 - breath * 0.008),
        'shoulder.R': (0.0, 0.0, 0.018 + breath * 0.008),
        'upper_arm.L': (-0.025, 0.0, -0.035),
        'upper_arm.R': (-0.018, 0.0, 0.035),
        'forearm.L': (-0.16 - breath * 0.012, 0.0, 0.015),
        'forearm.R': (-0.13 - breath * 0.010, 0.0, -0.015),
        'hand.L': (0.03, 0.0, 0.0),
        'hand.R': (0.02, 0.0, 0.0),
        'thigh.L': (0.008, 0.0, 0.0),
        'thigh.R': (-0.008, 0.0, 0.0),
        'shin.L': (0.018, 0.0, 0.0),
        'shin.R': (0.018, 0.0, 0.0),
        'foot.L': (-0.012, 0.0, 0.0),
        'foot.R': (-0.012, 0.0, 0.0),
        '__root_location__': (shift * 0.008, breath * 0.002, 0.0),
    }


def aim_pose(breath=0.0):
    return {
        'hips': (0.010, 0.008, 0.0),
        'spine': (0.012, -0.010, 0.0),
        'chest': (0.016 - breath * 0.008, -0.026, 0.018),
        'neck': (-0.004, 0.008, 0.0),
        'head': (0.0, -0.022 + breath * 0.004, 0.0),
        'upper_arm.R': (-1.16, 0.02, -0.04),
        'forearm.R': (-0.30, 0.02, 0.08),
        'hand.R': (0.02, 0.0, 0.0),
        'upper_arm.L': (-0.28 - breath * 0.01, -0.02, 0.16),
        'forearm.L': (-0.42, 0.0, -0.08),
        'thigh.L': (0.018, 0.0, 0.0),
        'thigh.R': (-0.018, 0.0, 0.0),
        'shin.L': (0.035, 0.0, 0.0),
        'shin.R': (0.035, 0.0, 0.0),
        '__root_location__': (0.0, breath * 0.0015, 0.0),
    }



def create_animations(arm):
    idle = make_action(arm, 'Idle', [
        (1, idle_pose(0.0, 0.0, (0.0, -0.012, 0.004))),
        (31, idle_pose(1.0, 0.30, (0.008, -0.028, 0.010))),
        (61, idle_pose(0.15, 0.85, (0.0, -0.004, -0.006))),
        (91, idle_pose(0.75, 0.20, (-0.006, 0.018, -0.012))),
        (121, idle_pose(0.0, 0.0, (0.0, -0.012, 0.004))),
    ], 121)
    aim = make_action(arm, 'Aim', [
        (1, aim_pose(0.0)),
        (16, aim_pose(0.8)),
        (31, aim_pose(0.2)),
        (61, aim_pose(0.9)),
        (91, aim_pose(0.0)),
    ], 91)
    walk = make_action(arm, 'Walk', [
        (1, gait_pose('L', 'contact')),
        (5, gait_pose('L', 'down')),
        (9, gait_pose('L', 'pass')),
        (13, gait_pose('L', 'up')),
        (17, gait_pose('R', 'contact')),
        (21, gait_pose('R', 'down')),
        (25, gait_pose('R', 'pass')),
        (29, gait_pose('R', 'up')),
        (33, gait_pose('L', 'contact')),
    ], 33)
    run = make_action(arm, 'Run', [
        (1, gait_pose('L', 'contact', True)),
        (3, gait_pose('L', 'down', True)),
        (5, gait_pose('L', 'push', True)),
        (7, gait_pose('L', 'flight', True)),
        (9, gait_pose('R', 'contact', True)),
        (11, gait_pose('R', 'down', True)),
        (13, gait_pose('R', 'push', True)),
        (15, gait_pose('R', 'flight', True)),
        (17, gait_pose('L', 'contact', True)),
    ], 17)
    arm.animation_data.action = None
    for track_name, action in [('Idle', idle), ('Walk', walk), ('Run', run), ('Aim', aim)]:
        track = arm.animation_data.nla_tracks.new()
        track.name = track_name
        strip = track.strips.new(track_name, 1, action)
        strip.name = track_name


def build_character(sex, variant, palette):
    bpy.ops.wm.open_mainfile(filepath=BASE_BLEND)
    body_source = bpy.data.objects[f'GEO-body_{sex}_realistic']
    eye_l_source = bpy.data.objects[f'GEO-body_{sex}_realistic.eye.L']
    eye_r_source = bpy.data.objects[f'GEO-body_{sex}_realistic.eye.R']
    bpy.context.scene.render.fps = 30
    bpy.context.view_layer.objects.active = body_source

    collection = bpy.data.collections.new(f'Export_{sex}_{variant}')
    bpy.context.scene.collection.children.link(collection)

    body = duplicate_object(body_source, collection, f'{sex}_{variant}')
    eye_l = duplicate_object(eye_l_source, collection, f'{sex}_{variant}')
    eye_r = duplicate_object(eye_r_source, collection, f'{sex}_{variant}')
    body_level = 1 if variant == 'player' else 0
    body.modifiers[0].levels = body_level
    body.modifiers[0].sculpt_levels = body_level
    body.modifiers[0].render_levels = body_level
    apply_modifiers(body)

    bake_world_transform(body)
    bake_world_transform(eye_l)
    bake_world_transform(eye_r)

    min_z = min(v.co.z for v in body.data.vertices)
    xs = [v.co.x for v in body.data.vertices]
    ys = [v.co.y for v in body.data.vertices]
    center_x = (min(xs) + max(xs)) * 0.5
    center_y = (min(ys) + max(ys)) * 0.5
    shift = Vector((-center_x, -center_y, -min_z))
    for obj in (body, eye_l, eye_r):
        obj.data.transform(Matrix.Translation(shift))

    height = max(v.co.z for v in body.data.vertices)
    skin = material(f'{sex}_{variant}_skin', palette['skin'], 0.48)
    shirt = material(f'{sex}_{variant}_shirt', palette['shirt'], 0.72)
    pants = material(f'{sex}_{variant}_pants', palette['pants'], 0.78)
    jacket = material(f'{sex}_{variant}_jacket', palette['jacket'], 0.66)
    jacket_edge = material(f'{sex}_{variant}_jacket_edge', palette.get('jacketTrim', '#20343a'), 0.58, 0.08)
    shoes = material(f'{sex}_{variant}_shoes', palette['shoes'], 0.42, 0.05)
    add_normal_map(shoes, 'tools/textures/leather_normal_1k.webp', 0.34)
    add_normal_map(shirt, 'tools/textures/cotton_normal_1k.webp', 0.48)
    add_normal_map(pants, 'tools/textures/denim_normal_1k.webp', 0.55)
    hair = material(f'{sex}_{variant}_hair', palette['hair'], 0.56)
    eye_white = material(f'{sex}_{variant}_eye_white', '#e8e2d9', 0.25)
    iris = material(f'{sex}_{variant}_iris', palette['iris'], 0.18)
    pupil = material('Pupil', '#080809', 0.18)
    lip = material('Lip', palette.get('lip', '#925e5c'), 0.5)
    player_gold = material('PlayerGold', '#c7a45b', 0.26, 0.9)
    sunglass_lens = material('PlayerSunglassLens', '#080b11', 0.12, 0.42)

    assign_body_materials(body, [skin, shirt, pants, shoes], height)
    jacket_shell = create_clothing_shell(
        body,
        'OpenOvershirt',
        jacket_region,
        jacket,
        offset=height * 0.011,
        thickness=height * 0.009,
        height=height,
    )
    eye_l.data.materials.append(eye_white)
    eye_r.data.materials.append(eye_white)

    accessories = []
    head_z = height * 0.93
    # A shaped, side-swept hair mass reads better than a solid helmet cap while
    # still keeping the character lightweight enough for large crowds.
    scalp = add_uv('HairCap', (0, height * 0.019, height * 0.974), (height * 0.068, height * 0.059, height * 0.056), hair, 32, 20)
    bm = bmesh.new()
    bm.from_mesh(scalp.data)
    bm.normal_update()
    remove = []
    for face in bm.faces:
        c = scalp.matrix_world @ face.calc_center_median()
        side_lift = 0.027 if abs(c.x) > height * 0.047 else 0.012
        back_lift = 0.032 if c.y > height * 0.025 else 0.012
        if c.z < head_z + height * max(side_lift, back_lift) or (c.y < -height * 0.032 and c.z < head_z + height * 0.057):
            remove.append(face)
    bmesh.ops.delete(bm, geom=remove, context='FACES')
    bm.to_mesh(scalp.data)
    bm.free()
    fringe = add_uv('HairFringe', (-height * 0.008, -height * 0.056, head_z + height * 0.061), (height * 0.036, height * 0.0095, height * 0.0105), hair, 22, 12)
    fringe.rotation_euler[0] = -0.13
    fringe.rotation_euler[2] = -0.12
    sweep = add_uv('HairSweep', (-height * 0.012, -height * 0.026, head_z + height * 0.079), (height * 0.047, height * 0.033, height * 0.0155), hair, 26, 14)
    sweep.rotation_euler[0] = -0.12
    sweep.rotation_euler[2] = -0.08
    accessories.extend([(scalp, 'head'), (fringe, 'head'), (sweep, 'head')])
    for side in (-1, 1):
        sideburn = add_uv(
            f'Sideburn{side}',
            (side * height * 0.057, -height * 0.012, head_z + height * 0.011),
            (height * 0.007, height * 0.017, height * 0.026), hair, 12, 8,
        )
        accessories.append((sideburn, 'head'))
    if sex == 'female':
        back_hair = add_uv(
            'BackHair',
            (0, height * 0.046, head_z - height * 0.042),
            (height * 0.052, height * 0.032, height * 0.083), hair, 22, 14,
        )
        accessories.append((back_hair, 'head'))

    # Eyes are real meshes from the Blender Studio base rather than decals.
    eye_front_y = -height * 0.083
    for side, eye in [(-1, eye_l), (1, eye_r)]:
        eye_x = side * height * 0.027
        eye_z = height * 0.932
        iris_obj = add_uv(f'Iris{side}', (eye_x, eye_front_y - height * 0.0015, eye_z), (height * 0.0058, height * 0.002, height * 0.0058), iris, 16, 10)
        pupil_obj = add_uv(f'Pupil{side}', (eye_x, eye_front_y - height * 0.0032, eye_z), (height * 0.0027, height * 0.0015, height * 0.0027), pupil, 12, 8)
        brow = add_curve(
            f'Brow{side}',
            [(eye_x - height * 0.022, -height * 0.073, eye_z + height * 0.018),
             (eye_x, -height * 0.077, eye_z + height * 0.023),
             (eye_x + height * 0.022, -height * 0.073, eye_z + height * 0.018)],
            height * 0.00125, hair,
        )
        accessories.extend([(iris_obj, 'head'), (pupil_obj, 'head'), (brow, 'head')])

    mouth = add_curve(
        'Mouth',
        [(-height * 0.022, -height * 0.092, height * 0.855),
         (0, -height * 0.097, height * 0.852),
         (height * 0.022, -height * 0.092, height * 0.855)],
        height * 0.0015, lip,
    )
    accessories.append((mouth, 'head'))

    if variant == 'player':
        # A face is the hardest part of a lightweight human to sell. The
        # player's Wayfarer-style glasses make that read deliberate, while the
        # gold chain catches the same sunset highlights as the cars and neon.
        for side in (-1, 1):
            lens = add_box(
                f'PlayerLens{side}',
                (side * height * 0.027, eye_front_y - height * 0.002, eye_z),
                (height * 0.031, height * 0.006, height * 0.013),
                sunglass_lens,
                bevel=height * 0.0025,
                rotation=(0, 0, side * 0.08),
            )
            temple = add_box(
                f'PlayerTemple{side}',
                (side * height * 0.058, eye_front_y + height * 0.024, eye_z),
                (height * 0.005, height * 0.055, height * 0.005),
                player_gold,
                bevel=height * 0.0015,
            )
            accessories.extend([(lens, 'head'), (temple, 'head')])
        bridge = add_box(
            'PlayerGlassesBridge',
            (0, eye_front_y - height * 0.002, eye_z),
            (height * 0.014, height * 0.004, height * 0.004),
            player_gold,
            bevel=height * 0.001,
        )
        accessories.append((bridge, 'head'))
        chain = add_ring(
            'PlayerChain',
            (0, 0, head_z - height * 0.117),
            height * 0.061,
            height * 0.0037,
            player_gold,
            (1.0, 0.66, 1.0),
        )
        pendant = add_box(
            'PlayerPendant',
            (0, -height * 0.052, head_z - height * 0.165),
            (height * 0.012, height * 0.0035, height * 0.018),
            player_gold,
            bevel=height * 0.0015,
            rotation=(0.1, 0, 0),
        )
        accessories.extend([(chain, 'chest'), (pendant, 'chest')])

    # Piping covers the cut boundary of the open shell and gives the jacket a
    # crisp tailored edge instead of exposing the low-poly body seam.
    for side in (-1, 1):
        jacket_edge_curve = add_curve(
            f'JacketEdge{side}',
            [
                (side * height * 0.078, -height * 0.069, head_z - height * 0.105),
                (side * height * 0.103, -height * 0.079, height * 0.744),
                (side * height * 0.091, -height * 0.071, height * 0.61),
            ],
            height * 0.0036,
            jacket_edge,
        )
        accessories.append((jacket_edge_curve, 'chest'))

    # Collar band and open front tips anchor the head to the shirt instead of
    # leaving the neck as a bare white tube.
    collar = add_ring('ShirtCollar', (0, 0, head_z - height * 0.087), height * 0.052, height * 0.006, shirt, (1.02, 0.72, 1.0))
    accessories.append((collar, 'chest'))
    for side in (-1, 1):
        collar_tip = add_box(
            f'CollarTip{side}',
            (side * height * 0.018, -height * 0.058, head_z - height * 0.105),
            (height * 0.026, height * 0.005, height * 0.018),
            shirt,
            bevel=height * 0.002,
            rotation=(0, 0, side * 0.36),
        )
        accessories.append((collar_tip, 'chest'))

    # Clothing details: lapel panels, pockets, belt, buttons and shoes.
    for index in range(3):
        bpy.ops.mesh.primitive_cylinder_add(radius=height * 0.0055, depth=height * 0.004, vertices=12, location=(0, -height * 0.077, height * (0.74 - index * 0.055)), rotation=(math.pi / 2, 0, 0))
        button = bpy.context.object
        button.data.materials.append(shoes)
        accessories.append((button, 'chest'))

    waistband = add_ring('Waistband', (0, 0, height * 0.66), height * 0.092, height * 0.009, pants, (1.1, 0.66, 1.0))
    accessories.append((waistband, 'hips'))
    belt = add_ring('Belt', (0, 0, height * 0.666), height * 0.093, height * 0.006, shoes, (1.1, 0.66, 1.0))
    accessories.append((belt, 'hips'))

    join_targets = [body, jacket_shell, eye_l, eye_r, *[obj for obj, _ in accessories]]
    # Join rigid accessories by their intended bone later; joining everything would
    # erase the one-bone weighting, so keep them as separate skinned primitives.

    arm = create_armature(height, f'{sex}_{variant}')
    skin_body_to_rig(body, arm, height)
    skin_body_to_rig(jacket_shell, arm, height)
    rigid_skin(eye_l, arm, 'head')
    rigid_skin(eye_r, arm, 'head')
    for obj, bone_name in accessories:
        rigid_skin(obj, arm, bone_name)

    # Merge all skinned pieces into a single mesh. glTF then creates one render
    # primitive per material instead of one draw call per eye, button and hair clump.
    bpy.ops.object.select_all(action='DESELECT')
    parts = [body, jacket_shell, eye_l, eye_r, *[obj for obj, _ in accessories]]
    for part in parts:
        part.select_set(True)
    bpy.context.view_layer.objects.active = body
    bpy.ops.object.join()
    body.name = f'Human_{sex}_{variant}'
    for poly in body.data.polygons:
        poly.use_smooth = True
    bake_character_vertex_colors(body)

    create_animations(arm)
    bpy.ops.object.select_all(action='DESELECT')
    for obj in [arm, body]:
        obj.hide_set(False)
        obj.select_set(True)
    bpy.context.view_layer.objects.active = arm

    out_path = os.path.join(OUT_DIR, f'human_{sex}_{variant}.glb')
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format='GLB',
        use_selection=True,
        export_apply=True,
        export_yup=True,
        export_animations=True,
        export_animation_mode='ACTIONS',
        export_nla_strips=True,
        export_def_bones=False,
        export_optimize_animation_size=True,
        export_skins=True,
        export_morph=False,
        export_meshopt_compression_enable=True,
        export_vertex_color='ACTIVE',
        export_all_vertex_colors=False,
    )
    print('EXPORTED', out_path, os.path.getsize(out_path), 'bytes', 'height', height, 'verts', len(body.data.vertices), 'faces', len(body.data.polygons), 'actions', [a.name for a in bpy.data.actions if a.name in ['Idle','Walk','Run','Aim']])


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    sex = argv[0] if argv else 'male'
    variant = argv[1] if len(argv) > 1 else 'player'
    palettes = {
        'player': dict(skin='#b97c5f', hair='#2b1d18', shirt='#e9dfcc', jacket='#143f4b', pants='#202d40', shoes='#17171b', iris='#4f3825'),
        'casual': dict(skin='#8d5b45', hair='#2b1c18', shirt='#2c7d78', jacket='#d7b56c', pants='#3b4654', shoes='#2a2524', iris='#352719'),
        'summer': dict(skin='#d39b7d', hair='#50301f', shirt='#d85d71', jacket='#f0d9c4', pants='#293744', shoes='#e5ded1', iris='#405e50'),
        'night': dict(skin='#6e4939', hair='#100e12', shirt='#191d2a', jacket='#5e2636', pants='#22232a', shoes='#101114', iris='#291d18'),
        'valet': dict(skin='#9a6248', hair='#1b1516', shirt='#b92f45', jacket='#20272b', pants='#17191f', shoes='#121216', iris='#33241b'),
        'tourist': dict(skin='#d9a584', hair='#b98955', shirt='#e8c954', jacket='#4e7891', pants='#b08d68', shoes='#ece5d8', iris='#3e6670'),
        'neon': dict(skin='#a96c51', hair='#211513', shirt='#472451', jacket='#39b8c9', pants='#1c2534', shoes='#d84879', iris='#3a2136'),
        'denim': dict(skin='#dda889', hair='#8b633d', shirt='#e9f0e6', jacket='#c96f58', pants='#3f5c7b', shoes='#d1c3a7', iris='#496b5f'),
    }
    build_character(sex, variant, palettes[variant])


if __name__ == '__main__':
    main()
