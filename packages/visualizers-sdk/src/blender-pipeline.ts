/**
 * @socrates/visualizers-sdk — Headless Blender (`bpy`) Script Compiler & Asset Pipeline.
 *
 * Compiles validated `BlenderAssetSpec` definitions into deterministic,
 * runnable headless Blender Python (`bpy`) scripts that import verified
 * open anatomical atlases / CAD meshes or scaffold parametric parts, apply
 * Principled BSDF materials, configure cutaway boolean/clipping markers and
 * animations, and export compressed GLB assets.
 */
import { BlenderAssetSpecSchema, type BlenderAssetSpec } from '@socrates/contracts';

export interface ProvenanceValidationResult {
  valid: boolean;
  requiresAtlasWarning: boolean;
  provenance: BlenderAssetSpec['sourceProvenance'];
  warnings: string[];
  recommendation: string | null;
}

/**
 * Enforce Source-Grounding provenance checks on 3D assets.
 * Flags a warning/requirement if an anatomy asset uses `procedural_blender`
 * without a verified `sourceCitationId`, recommending verified open anatomical
 * atlases (e.g., BodyParts3D / Open Anatomy) for medical truth.
 */
export function validate3DAssetProvenance(spec: BlenderAssetSpec): ProvenanceValidationResult {
  const parsed = BlenderAssetSpecSchema.parse(spec);
  const warnings: string[] = [];
  let requiresAtlasWarning = false;
  let recommendation: string | null = null;

  if (parsed.domain === 'anatomy' && parsed.sourceProvenance === 'procedural_blender') {
    if (!parsed.sourceCitationId || parsed.sourceCitationId.trim().length === 0) {
      requiresAtlasWarning = true;
      recommendation =
        'Use a verified open anatomical atlas (sourceProvenance: "verified_open_atlas" with baseMeshPath and sourceCitationId) for medical/anatomical accuracy instead of unverified procedural Blender geometry.';
      warnings.push(
        'UNVERIFIED_PROCEDURAL_ANATOMY: Anatomy asset uses procedural_blender without sourceCitationId. Verified open anatomical atlas recommended for medical truth.',
      );
    } else {
      warnings.push(
        'PROCEDURAL_ANATOMY_ADVISORY: Anatomy asset has a citation but uses procedural geometry; prefer verified_open_atlas mesh imports where available.',
      );
    }
  }

  if (parsed.sourceProvenance === 'verified_open_atlas' && !parsed.baseMeshPath) {
    warnings.push(
      'MISSING_ATLAS_MESH_PATH: sourceProvenance is verified_open_atlas, but baseMeshPath is null.',
    );
  }

  return {
    valid: !requiresAtlasWarning,
    requiresAtlasWarning,
    provenance: parsed.sourceProvenance,
    warnings,
    recommendation,
  };
}

function pyStr(value: string): string {
  return JSON.stringify(value);
}

function hexToLinearRgba(hex: string): [number, number, number, number] {
  const clean = hex.replace('#', '');
  let r = 0.78;
  let g = 0.29;
  let b = 0.29;
  if (clean.length === 3) {
    r = parseInt(clean[0] + clean[0], 16) / 255;
    g = parseInt(clean[1] + clean[1], 16) / 255;
    b = parseInt(clean[2] + clean[2], 16) / 255;
  } else if (clean.length >= 6) {
    const n = parseInt(clean.slice(0, 6), 16);
    if (!Number.isNaN(n)) {
      r = ((n >> 16) & 255) / 255;
      g = ((n >> 8) & 255) / 255;
      b = (n & 255) / 255;
    }
  }
  const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return [
    Number(toLinear(r).toFixed(4)),
    Number(toLinear(g).toFixed(4)),
    Number(toLinear(b).toFixed(4)),
    1.0,
  ];
}

/**
 * Compile a `BlenderAssetSpec` into a clean, runnable headless Blender (`bpy`)
 * Python script that produces a compressed GLB at `spec.outputGlbRelativePath`.
 */
export function compileBlenderAssetScript(spec: BlenderAssetSpec): string {
  const parsed = BlenderAssetSpecSchema.parse(spec);
  const provenance = validate3DAssetProvenance(parsed);

  const partConfigs = parsed.parts.map((part, idx) => ({
    id: part.id,
    label: part.label,
    rgba: hexToLinearRgba(part.colorHex),
    description: part.description,
    index: idx,
  }));

  const lines: string[] = [
    '#!/usr/bin/env python3',
    `"""`,
    `Socrates Headless Blender Asset Pipeline`,
    `Asset ID: ${parsed.assetId}`,
    `Title: ${parsed.title}`,
    `Domain: ${parsed.domain} | Provenance: ${parsed.sourceProvenance}`,
    ...(provenance.warnings.length > 0 ? [`Provenance Warnings: ${provenance.warnings.join(' ; ')}`] : []),
    `"""`,
    'import math',
    'import os',
    'import bpy',
    '',
    '# 1. Reset scene cleanly',
    'bpy.ops.wm.read_factory_settings(use_empty=True)',
    'scene = bpy.context.scene',
    'collection = bpy.context.collection',
    '',
    'def apply_principled_material(obj, mat_name: str, rgba: tuple) -> None:',
    '    mat = bpy.data.materials.new(name=mat_name)',
    '    mat.use_nodes = True',
    '    bsdf = mat.node_tree.nodes.get("Principled BSDF")',
    '    if bsdf is not None:',
    '        bsdf.inputs["Base Color"].default_value = rgba',
    '        if "Roughness" in bsdf.inputs:',
    '            bsdf.inputs["Roughness"].default_value = 0.42',
    '    if obj.data is not None and hasattr(obj.data, "materials"):',
    '        obj.data.materials.clear()',
    '        obj.data.materials.append(mat)',
    '',
  ];

  if (parsed.baseMeshPath) {
    lines.push(
      `# 2. Import verified base mesh: ${parsed.baseMeshPath}`,
      `base_mesh_path = ${pyStr(parsed.baseMeshPath)}`,
      'ext = os.path.splitext(base_mesh_path)[1].lower()',
      'if ext in (".glb", ".gltf"):',
      '    bpy.ops.import_scene.gltf(filepath=base_mesh_path)',
      'elif ext == ".stl":',
      '    if hasattr(bpy.ops.wm, "stl_import"):',
      '        bpy.ops.wm.stl_import(filepath=base_mesh_path)',
      '    else:',
      '        bpy.ops.import_mesh.stl(filepath=base_mesh_path)',
      'elif ext == ".obj":',
      '    bpy.ops.wm.obj_import(filepath=base_mesh_path)',
      'elif ext == ".fbx":',
      '    bpy.ops.import_scene.fbx(filepath=base_mesh_path)',
      'else:',
      '    raise ValueError(f"Unsupported baseMeshPath extension: {ext}")',
      '',
    );
  } else {
    lines.push('# 2. Scaffold parametric named parts (no baseMeshPath provided)');
  }

  lines.push('# 3. Configure deterministic part nodes and Principled BSDF materials');
  lines.push(`PARTS_SPEC = ${JSON.stringify(partConfigs, null, 2)}`);
  lines.push('');
  lines.push('created_objects = []');
  lines.push('for part in PARTS_SPEC:');
  lines.push('    pid = part["id"]');
  lines.push('    existing = bpy.data.objects.get(pid)');
  lines.push('    if existing is None:');
  lines.push('        angle = (part["index"] / max(1, len(PARTS_SPEC))) * math.tau');
  lines.push('        radius = 0.65 if len(PARTS_SPEC) > 1 else 0.0');
  lines.push('        loc = (math.cos(angle) * radius, math.sin(angle) * radius, 0.0)');
  lines.push('        bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=16, radius=0.35, location=loc)');
  lines.push('        existing = bpy.context.active_object');
  lines.push('        existing.name = pid');
  lines.push('        if existing.data is not None:');
  lines.push('            existing.data.name = f"{pid}_mesh"');
  lines.push('    existing["socrates_label"] = part["label"]');
  lines.push('    existing["socrates_description"] = part["description"]');
  lines.push('    apply_principled_material(existing, f"mat_{pid}", tuple(part["rgba"]))');
  lines.push('    created_objects.append(existing)');
  lines.push('');

  if (parsed.cutawayEnabled) {
    lines.push(
      '# 4. Set up cutaway boolean / clipping plane marker',
      'bpy.ops.object.empty_add(type="PLAIN_AXES", location=(0.0, 0.0, 0.0))',
      'cutaway_marker = bpy.context.active_object',
      'cutaway_marker.name = "socrates_cutaway_plane"',
      'cutaway_marker["cutaway_axis"] = "Z"',
      'cutaway_marker["cutaway_enabled"] = True',
      '',
    );
  }

  if (parsed.animationPreset !== 'none') {
    lines.push(`# 5. Keyframe animation preset: ${parsed.animationPreset}`);
    lines.push('scene.frame_start = 1');
    lines.push('scene.frame_end = 60');
    if (parsed.animationPreset === 'cardiac_cycle') {
      lines.push('for obj in created_objects:');
      lines.push('    obj.scale = (1.0, 1.0, 1.0)');
      lines.push('    obj.keyframe_insert(data_path="scale", frame=1)');
      lines.push('    obj.scale = (1.08, 1.08, 1.08)');
      lines.push('    obj.keyframe_insert(data_path="scale", frame=20)');
      lines.push('    obj.scale = (0.96, 0.96, 0.96)');
      lines.push('    obj.keyframe_insert(data_path="scale", frame=45)');
      lines.push('    obj.scale = (1.0, 1.0, 1.0)');
      lines.push('    obj.keyframe_insert(data_path="scale", frame=60)');
    } else if (parsed.animationPreset === 'exploded_assembly') {
      lines.push('for idx, obj in enumerate(created_objects):');
      lines.push('    base_loc = tuple(obj.location)');
      lines.push('    obj.keyframe_insert(data_path="location", frame=1)');
      lines.push('    obj.location = (base_loc[0] * 1.8, base_loc[1] * 1.8, base_loc[2] + idx * 0.15)');
      lines.push('    obj.keyframe_insert(data_path="location", frame=30)');
      lines.push('    obj.location = base_loc');
      lines.push('    obj.keyframe_insert(data_path="location", frame=60)');
    } else if (parsed.animationPreset === 'orbit_flow') {
      lines.push('for obj in created_objects:');
      lines.push('    obj.rotation_euler = (0.0, 0.0, 0.0)');
      lines.push('    obj.keyframe_insert(data_path="rotation_euler", frame=1)');
      lines.push('    obj.rotation_euler = (0.0, 0.0, math.tau)');
      lines.push('    obj.keyframe_insert(data_path="rotation_euler", frame=60)');
    }
    lines.push('');
  }

  lines.push(
    '# 6. Export compressed GLB',
    `output_path = os.path.abspath(${pyStr(parsed.outputGlbRelativePath)})`,
    'os.makedirs(os.path.dirname(output_path), exist_ok=True)',
    'bpy.ops.export_scene.gltf(',
    '    filepath=output_path,',
    '    export_format="GLB",',
    '    export_apply=True,',
    '    export_extras=True,',
    '    export_draco_mesh_compression_enable=False,',
    ')',
    'print(f"SOCRATES_BLENDER_EXPORT_OK:{output_path}")',
    '',
  );

  return lines.join('\n');
}

/**
 * Build the headless Blender CLI invocation for child_process / Core Engine.
 */
export function buildBlenderHeadlessCommand(
  scriptPath: string,
  blenderBinary = 'blender',
): { command: string; args: string[] } {
  return {
    command: blenderBinary,
    args: ['--background', '--python', scriptPath],
  };
}
