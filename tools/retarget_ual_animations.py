"""Retarget Quaternius UAL locomotion/combat clips onto the shipped characters.

The Blender Studio host rig and the UAL mo-cap rig have different rest poses and
bone naming, so copying local quaternions produces visibly broken legs and
arms. This tool remaps rotations in armature space, using the source Idle pose
as the neutral A-pose. The result keeps the detailed host mesh and skinning while
replacing hand-authored animation with professional, CC0 UAL motion.

Usage:
    blender -b --python tools/retarget_ual_animations.py
"""
import math
import os

import bpy

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
CHAR_DIR = os.path.join(ROOT, 'public', 'assets', 'characters')
UAL_PATH = os.path.join(ROOT, 'tools', 'source', 'universal-animation-library.glb')
TARGET_FPS = 30

# UAL (Unreal-style) -> Blender Studio host rig.
BONE_MAP = {
    'pelvis': 'hips',
    'spine_01': 'spine',
    'spine_03': 'chest',
    'neck_01': 'neck',
    'Head': 'head',
    'clavicle_l': 'shoulder.L',
    'upperarm_l': 'upper_arm.L',
    'lowerarm_l': 'forearm.L',
    'hand_l': 'hand.L',
    'clavicle_r': 'shoulder.R',
    'upperarm_r': 'upper_arm.R',
    'lowerarm_r': 'forearm.R',
    'hand_r': 'hand.R',
    'thigh_l': 'thigh.L',
    'calf_l': 'shin.L',
    'foot_l': 'foot.L',
    'thigh_r': 'thigh.R',
    'calf_r': 'shin.R',
    'foot_r': 'foot.R',
}

# Runtime names are stable and deliberately short for state-machine readability.
CLIPS = [
    ('Idle_Loop', 'Idle', True),
    ('Idle_Talking_Loop', 'IdleTalk', True),
    ('Walk_Loop', 'Walk', True),
    ('Jog_Fwd_Loop', 'Jog', True),
    ('Sprint_Loop', 'Sprint', True),
    ('Crouch_Idle_Loop', 'CrouchIdle', True),
    ('Crouch_Fwd_Loop', 'CrouchWalk', True),
    ('Driving_Loop', 'DriveLoop', True),
    ('Pistol_Idle_Loop', 'Aim', True),
    ('Pistol_Reload', 'Reload', False),
    ('Pistol_Shoot', 'Shoot', False),
    ('Punch_Jab', 'PunchJab', False),
    ('Punch_Cross', 'PunchCross', False),
    ('Hit_Chest', 'Hit', False),
    ('Hit_Head', 'HitHead', False),
    ('Interact', 'Interact', False),
    ('Death01', 'Death', False),
]


def import_target(path):
    bpy.ops.import_scene.gltf(filepath=path)
    target = next(
        obj for obj in bpy.context.scene.objects
        if obj.type == 'ARMATURE' and obj.name != 'UAL_Source'
    )
    target.name = 'CharacterArmature'
    target.animation_data_create()
    target.animation_data.action = None
    for track in list(target.animation_data.nla_tracks):
        target.animation_data.nla_tracks.remove(track)

    # Remove the old hand-authored host clips. Source clips are removed later,
    # after sampling, so the exporter never sees foreign action targets.
    for action in list(bpy.data.actions):
        if action.name in {'Aim', 'Idle', 'Run', 'Walk'}:
            bpy.data.actions.remove(action)

    def uses_target(obj):
        if obj.type != 'MESH':
            return False
        if any(mod.type == 'ARMATURE' and mod.object == target for mod in obj.modifiers):
            return True
        parent = obj.parent
        while parent:
            if parent == target:
                return True
            parent = parent.parent
        return False

    meshes = [obj for obj in bpy.context.scene.objects if uses_target(obj)]
    return target, meshes


def target_hierarchy_order(target):
    order = []

    def visit(bone):
        order.append(bone.name)
        for child in bone.children:
            visit(child)

    for bone in target.data.bones:
        if bone.parent is None:
            visit(bone)
    return order


def reset_pose(armature):
    for pose_bone in armature.pose.bones:
        pose_bone.rotation_mode = 'QUATERNION'
        pose_bone.location = (0.0, 0.0, 0.0)
        pose_bone.rotation_quaternion = (1.0, 0.0, 0.0, 0.0)
        pose_bone.scale = (1.0, 1.0, 1.0)
    bpy.context.view_layer.update()


def sample_source(armature, action, source_fps, time):
    start, end = action.frame_range
    source_frame = start + time * (end - start)
    integral = math.floor(source_frame)
    bpy.context.scene.frame_set(integral, subframe=source_frame - integral)
    bpy.context.view_layer.update()


def retarget_clip(source, target, action, source_fps, source_reference,
                  target_rest, target_rest_head, bone_order, scale, clip_name):
    source.animation_data.action = action
    start, end = action.frame_range
    duration = (end - start) / source_fps
    frame_count = max(2, round(duration * TARGET_FPS) + 1)

    baked = bpy.data.actions.new(clip_name)
    target.animation_data.action = baked
    reset_pose(target)

    source_to_target = {source_name: target_name for source_name, target_name in BONE_MAP.items()}
    target_to_source = {target_name: source_name for source_name, target_name in BONE_MAP.items()}

    for frame_index in range(frame_count):
        time = frame_index / (frame_count - 1)
        sample_source(source, action, source_fps, time)
        reset_pose(target)

        source_hips = source.pose.bones['pelvis']
        hips_delta = source_hips.head - source_reference['pelvis'][1]
        hips_position = target_rest_head['hips'] + hips_delta * scale

        for target_name in bone_order:
            source_name = target_to_source.get(target_name)
            if not source_name:
                continue
            source_pose_rotation = source.pose.bones[source_name].matrix.to_quaternion()
            source_reference_rotation = source_reference[source_name][0]
            delta = source_pose_rotation @ source_reference_rotation.inverted()
            desired_rotation = delta @ target_rest[target_name]

            pose_bone = target.pose.bones[target_name]
            current = pose_bone.matrix.copy()
            desired = desired_rotation.to_matrix().to_4x4()
            desired.translation = hips_position if target_name == 'hips' else current.translation
            pose_bone.matrix = desired
            bpy.context.view_layer.update()

        for pose_bone in target.pose.bones:
            pose_bone.keyframe_insert('rotation_quaternion', frame=frame_index, group=pose_bone.name)
            if pose_bone.name == 'hips':
                pose_bone.keyframe_insert('location', frame=frame_index, group=pose_bone.name)

    baked.use_fake_user = True
    print(f'  {clip_name}: {duration:.3f}s / {frame_count} samples')
    return baked


def export_target(target, meshes, output_path, actions):
    target.animation_data.action = None
    for obj in list(bpy.context.scene.objects):
        if obj.type in {'ARMATURE', 'MESH'} and obj != target and obj not in meshes:
            bpy.data.objects.remove(obj, do_unlink=True)

    keep = set(actions)
    for action in list(bpy.data.actions):
        if action not in keep:
            bpy.data.actions.remove(action)

    bpy.ops.object.select_all(action='DESELECT')
    target.select_set(True)
    for mesh in meshes:
        mesh.select_set(True)
    bpy.context.view_layer.objects.active = target
    bpy.ops.export_scene.gltf(
        filepath=output_path,
        export_format='GLB',
        use_selection=True,
        export_apply=True,
        export_yup=True,
        export_animations=True,
        export_animation_mode='ACTIONS',
        export_nla_strips=False,
        export_def_bones=False,
        export_optimize_animation_size=True,
        export_skins=True,
        export_morph=False,
        export_meshopt_compression_enable=True,
        export_vertex_color='ACTIVE',
        export_all_vertex_colors=False,
    )
    print('  exported', os.path.basename(output_path), os.path.getsize(output_path), 'bytes')


def rebuild_character(path):
    print('\nRETARGET', os.path.basename(path))
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=UAL_PATH)
    source = next(obj for obj in bpy.context.scene.objects if obj.type == 'ARMATURE')
    source.name = 'UAL_Source'
    source.animation_data_create()
    source_fps = bpy.context.scene.render.fps
    source_actions = {action.name: action for action in bpy.data.actions}
    source.animation_data.action = source_actions['Idle_Loop']
    bpy.context.scene.frame_set(0)
    bpy.context.view_layer.update()
    source_reference = {
        name: (
            source.pose.bones[name].matrix.to_quaternion().copy(),
            source.pose.bones[name].head.copy(),
        )
        for name in BONE_MAP
    }

    target, meshes = import_target(path)
    bpy.context.scene.render.fps = TARGET_FPS
    target_rest = {
        name: target.data.bones[name].matrix_local.to_quaternion().copy()
        for name in BONE_MAP.values()
    }
    target_rest_head = {
        name: target.data.bones[name].head_local.copy()
        for name in BONE_MAP.values()
    }
    scale = target_rest_head['hips'].z / source_reference['pelvis'][1].z
    bone_order = target_hierarchy_order(target)

    baked_actions = []
    for source_name, target_name, _loop in CLIPS:
        action = source_actions.get(source_name)
        if action is None:
            print('  MISSING', source_name)
            continue
        baked_actions.append(retarget_clip(
            source, target, action, source_fps, source_reference,
            target_rest, target_rest_head, bone_order, scale, target_name,
        ))

    export_target(target, meshes, path, baked_actions)


def main():
    for filename in sorted(os.listdir(CHAR_DIR)):
        if not filename.endswith('.glb'):
            continue
        rebuild_character(os.path.join(CHAR_DIR, filename))


if __name__ == '__main__':
    main()
