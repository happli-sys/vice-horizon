"""Rebuild only the locomotion actions inside the shipped character GLBs.

This is the fast iteration path used after animation tuning. It preserves the
already-authored meshes, skin weights, vertex colors and materials, imports each
GLB, replaces its four actions, and re-exports with Meshopt compression.
"""
import bpy
import importlib.util
import os

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
CHAR_DIR = os.path.join(ROOT, 'public', 'assets', 'characters')
BUILD_SCRIPT = os.path.join(ROOT, 'tools', 'build_characters.py')

spec = importlib.util.spec_from_file_location('vh_character_builder', BUILD_SCRIPT)
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


def rebuild(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.render.fps = 30
    bpy.ops.import_scene.gltf(filepath=path)
    armature = next(obj for obj in bpy.context.scene.objects if obj.type == 'ARMATURE')
    if armature.animation_data:
        armature.animation_data.action = None
        for track in list(armature.animation_data.nla_tracks):
            armature.animation_data.nla_tracks.remove(track)
    for action in list(bpy.data.actions):
        bpy.data.actions.remove(action)
    builder.create_animations(armature)
    bpy.ops.object.select_all(action='DESELECT')
    armature.select_set(True)
    for obj in bpy.context.scene.objects:
        if obj.type == 'MESH':
            obj.select_set(True)
    bpy.context.view_layer.objects.active = armature
    bpy.ops.export_scene.gltf(
        filepath=path,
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
    print('REBUILT', os.path.basename(path), os.path.getsize(path), 'bytes')


if __name__ == '__main__':
    for filename in sorted(os.listdir(CHAR_DIR)):
        if filename.endswith('.glb'):
            rebuild(os.path.join(CHAR_DIR, filename))
