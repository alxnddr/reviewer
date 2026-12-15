import math
import subprocess
import tempfile
from pathlib import Path

import bpy
import bmesh
from mathutils import Vector

BUILD = Path(__file__).resolve().parent.parent / "build"
ICON = BUILD / "icon.icon"
ICTOOL = "Applications/Icon Composer.app/Contents/Executables/ictool"
SIZE = 1024
TILE = 824

INK = {
    "light": dict(page="#faf8f3", quiet="#c9c3b5", loud="#45433e", red="#f5330f", wood="#f0c792", glow=0.08, world=0.62, fill=1300),
    "dark": dict(page="#1d1e22", quiet="#50535d", loud="#b4b8c4", red="#f5330f", wood="#f0c792", glow=0.45, world=0.42, fill=700),
    "tinted": dict(page="#151515", quiet="#4a4a4a", loud="#9a9a9a", red="#f4f4f4", wood="#8c8c8c", glow=0.3, world=0.42, fill=700),
}
LINES = [(-3.6, 2.5, 2.6, "quiet"), (-2.65, -0.45, 3.0, "loud"), (-3.6, -3.4, 3.2, "quiet")]
LINE_HEIGHT = 1.25


def linear(color):
    channels = [int(color[i : i + 2], 16) / 255 for i in (1, 3, 5)]
    return (*(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels), 1)


def material(color, rough, coat=0.0, glow=0.0, bump=0.0, scale=60):
    made = bpy.data.materials.new("m")
    made.use_nodes = True
    tree = made.node_tree
    shader = tree.nodes["Principled BSDF"]
    shader.inputs["Base Color"].default_value = linear(color)
    shader.inputs["Roughness"].default_value = rough
    shader.inputs["Coat Weight"].default_value = coat
    shader.inputs["Coat Roughness"].default_value = 0.06
    shader.inputs["Emission Color"].default_value = linear(color)
    shader.inputs["Emission Strength"].default_value = glow
    if bump:
        noise = tree.nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = scale
        noise.inputs["Detail"].default_value = 6
        coords = tree.nodes.new("ShaderNodeTexCoord")
        relief = tree.nodes.new("ShaderNodeBump")
        relief.inputs["Strength"].default_value = bump
        relief.inputs["Distance"].default_value = 0.02
        tree.links.new(coords.outputs["Object"], noise.inputs["Vector"])
        tree.links.new(noise.outputs[0], relief.inputs["Height"])
        tree.links.new(relief.outputs[0], shader.inputs["Normal"])
    return made


def place(mesh, materials, location, rotation=(0, 0, 0)):
    made = bpy.data.objects.new("o", mesh)
    made.location = location
    made.rotation_euler = rotation
    bpy.context.scene.collection.objects.link(made)
    for item in materials:
        mesh.materials.append(item)
    for face in mesh.polygons:
        face.use_smooth = True
    mesh.set_sharp_from_angle(angle=math.radians(32))
    return made


def prism(outline, height, materials, location=(0, 0, 0), rotation=(0, 0, 0), bevel=0.0):
    solid = bmesh.new()
    base = solid.faces.new([solid.verts.new((x, y, 0)) for x, y in outline])
    grown = bmesh.ops.extrude_face_region(solid, geom=[base])["geom"]
    bmesh.ops.translate(solid, verts=[v for v in grown if isinstance(v, bmesh.types.BMVert)], vec=(0, 0, height))
    bmesh.ops.recalc_face_normals(solid, faces=solid.faces)
    mesh = bpy.data.meshes.new("prism")
    solid.to_mesh(mesh)
    made = place(mesh, materials, location, rotation)
    if bevel:
        edge = made.modifiers.new("bevel", "BEVEL")
        edge.width = bevel
        edge.segments = 6
        edge.limit_method = "ANGLE"
        edge.angle_limit = math.radians(40)
        edge.harden_normals = True
    return made


def turned(profile, materials, location, rotation=(0, 0, 0), steps=256):
    solid = bmesh.new()
    angles = [2 * math.pi * i / steps for i in range(steps)]
    rings = [
        [solid.verts.new((0, 0, z))] if r < 1e-6 else [solid.verts.new((r * math.cos(a), r * math.sin(a), z)) for a in angles]
        for r, z in profile
    ]
    for low, high in zip(rings, rings[1:]):
        for i in range(steps):
            j = (i + 1) % steps
            corners = dict.fromkeys([low[i % len(low)], low[j % len(low)], high[j % len(high)], high[i % len(high)]])
            if len(corners) > 2:
                solid.faces.new(list(corners))
    bmesh.ops.recalc_face_normals(solid, faces=solid.faces)
    mesh = bpy.data.meshes.new("turned")
    solid.to_mesh(mesh)
    return place(mesh, materials, location, rotation)


def pill(width, height):
    r = height / 2
    right = [(width / 2 - r + r * math.cos(a), r * math.sin(a)) for a in (math.radians(-90 + 180 * i / 28) for i in range(29))]
    return right + [(-x, -y) for x, y in right]


def light(location, size, power, color=(1, 1, 1)):
    lamp = bpy.data.lights.new("light", "AREA")
    lamp.energy, lamp.size, lamp.color = power, size, color
    made = bpy.data.objects.new("light", lamp)
    made.location = location
    made.rotation_euler = (-Vector(location)).to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.collection.objects.link(made)


def stage(ink):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 128
    scene.cycles.use_denoising = True
    scene.render.resolution_x = scene.render.resolution_y = SIZE
    scene.view_settings.view_transform = "Khronos PBR Neutral"
    camera = bpy.data.cameras.new("camera")
    camera.type, camera.ortho_scale = "ORTHO", 10
    scene.camera = bpy.data.objects.new("camera", camera)
    scene.camera.location = (0, 0, 30)
    scene.collection.objects.link(scene.camera)
    scene.world = bpy.data.worlds.new("world")
    scene.world.use_nodes = True
    tree = scene.world.node_tree
    coords, split, ramp = (tree.nodes.new(f"ShaderNode{n}") for n in ("TexCoord", "SeparateXYZ", "ValToRGB"))
    tree.links.new(coords.outputs["Generated"], split.inputs[0])
    tree.links.new(split.outputs["Y"], ramp.inputs[0])
    tree.links.new(ramp.outputs[0], tree.nodes["Background"].inputs[0])
    ramp.color_ramp.elements[0].color = (0.25, 0.26, 0.30, 1)
    tree.nodes["Background"].inputs[1].default_value = ink["world"]
    light((-5, 7, 14), 9, 1500)
    light((0, 0, 18), 16, ink["fill"])
    light((9, 1, 7), 3, 160, (1, 0.94, 0.88))


def loop(mark):
    width, height, steps = 0.62, 0.09, 26
    points = []
    for i in range(steps):
        t = i / (steps - 1)
        angle, grow = math.radians(66 + 322 * t), 0.97 + 0.10 * t
        x = -1.15 + 2.75 * grow * math.cos(angle)
        y = -0.45 + 1.45 * grow * math.sin(angle) + 0.08 * math.cos(angle)
        points.append((x, y, 0.82 + 0.22 * math.sin(math.pi * t)))
    curve = bpy.data.curves.new("loop", "CURVE")
    curve.dimensions = "3D"
    spline = curve.splines.new("NURBS")
    spline.points.add(steps - 1)
    for point, (x, y, radius) in zip(spline.points, points):
        point.co, point.radius = (x, y, 0, 1), radius
    spline.use_endpoint_u, spline.order_u = True, 4
    curve.resolution_u, curve.bevel_depth, curve.bevel_resolution, curve.use_fill_caps = 24, width / 2, 8, True
    curve.materials.append(mark)
    made = bpy.data.objects.new("loop", curve)
    made.location, made.scale = (0, 0, 0.03), (1, 1, height / width)
    bpy.context.scene.collection.objects.link(made)
    for x, y, radius in (points[0], points[-1]):
        r = radius * width / 2
        dome = [(r * math.cos(a), r * math.sin(a) * height / width) for a in (math.radians(-90 + 10 * i) for i in range(19))]
        turned(dome, [mark], (x, y, 0.03))
    return points[-1]


def pencil(ink, at):
    radius, taper, heading = 1.6, 3.3, math.radians(50)
    slope = radius / taper
    aim = Vector((math.cos(heading), math.sin(heading), 0.2)).normalized()
    turn = Vector((0, 0, 1)).rotation_difference(aim).to_euler()
    tip = (at[0], at[1], 0.1)
    wood = material(ink["wood"], 0.6, bump=0.15, scale=14)
    corners = [(radius * math.cos(a), radius * math.sin(a)) for a in (math.radians(60 * i + 30) for i in range(6))]
    body = prism(corners, 12, [material(ink["red"], 0.36, coat=0.35), wood], tip, turn, bevel=0.14)
    cone = turned([(0, 0), (0.05, 0.04), (slope * taper * 4.2, taper * 4.2), (0, taper * 4.2)], [wood], tip, turn)
    cone.hide_render = True
    sharpen = body.modifiers.new("sharpen", "BOOLEAN")
    sharpen.operation, sharpen.object, sharpen.solver, sharpen.material_mode = "INTERSECT", cone, "EXACT", "TRANSFER"
    lead = 0.4 * taper
    turned([(0, -0.02), (0.08, 0.02), (slope * lead + 0.012, lead), (0, lead)], [material(ink["red"], 0.45)], tip, turn)


def render(name):
    ink = INK[name]
    stage(ink)
    prism([(-9, -9), (9, -9), (9, 9), (-9, 9)], -0.5, [material(ink["page"], 0.8, bump=0.18)])
    for x, y, width, tone in LINES:
        prism(pill(width, LINE_HEIGHT), 0.09, [material(ink[tone], 0.55)], (x + width / 2, y, 0), bevel=0.03)
    pencil(ink, loop(material(ink["red"], 0.6, glow=ink["glow"])))
    bpy.context.scene.render.filepath = str(ICON / "Assets" / f"{name}.png")
    bpy.ops.render.render(write_still=True)


def flatten():
    """Export the masked light icon with Apple's margin, for `bun run dev`."""
    xcode = Path(subprocess.check_output(["xcode-select", "-p"], text=True).strip()).parent
    with tempfile.TemporaryDirectory() as scratch:
        tile = Path(scratch) / "tile.png"
        size = ["--width", str(TILE), "--height", str(TILE), "--scale", "1"]
        export = ["--export-image", "--output-file", tile, "--platform", "macOS", "--rendition", "Default"]
        subprocess.run([xcode / ICTOOL, ICON, *export, *size], check=True, stdout=subprocess.DEVNULL)
        margin = ["-background", "none", "-gravity", "center", "-extent", f"{SIZE}x{SIZE}"]
        subprocess.run(["magick", tile, *margin, f"PNG32:{BUILD / 'icon.png'}"], check=True)


for appearance in INK:
    render(appearance)
flatten()
