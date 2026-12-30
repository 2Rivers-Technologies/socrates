/**
 * @socrates/visualizers-sdk — public barrel.
 *
 * Carbon #3 nonce-CSP sandboxed iframe host + built-in `layered-svg` and
 * `step-diagram` plugins.
 */
export {
  assertValidCspNonce,
  buildSandboxedSrcdoc,
  buildVisualizerCsp,
  generateCspNonce,
  IFRAME_SANDBOX_ATTR,
  type BuildSandboxedSrcdocOptions,
} from './nonce-csp.js';

export {
  createLayeredSvgSrcdoc,
  LAYERED_SVG_PLUGIN_ID,
  type LayeredSvgTheme,
} from './plugins/layered-svg.js';

export {
  createStepDiagramSrcdoc,
  STEP_DIAGRAM_PLUGIN_ID,
  type StepDiagramDefinition,
  type StepDiagramEdge,
  type StepDiagramNode,
  type StepDiagramStep,
  type StepDiagramTheme,
} from './plugins/step-diagram.js';

export {
  createThreeCadSrcdoc,
  THREE_CAD_PLUGIN_ID,
  type ThreeCadPartDefinition,
  type ThreeCadSceneDefinition,
  type ThreeCadShapeKind,
  type ThreeCadTheme,
} from './plugins/three-cad-viewer.js';

export {
  CODE_LAB_PLUGIN_ID,
  createCodeLabSrcdoc,
  evaluateSandboxedCode,
  type CodeLabExerciseDefinition,
  type CodeLabTheme,
  type EvaluateSandboxedCodeRequest,
} from './plugins/code-lab.js';

export * from './plugins/three-telemetry.js';
export * from './plugins/interactive-schema.js';

export {
  buildBlenderHeadlessCommand,
  compileBlenderAssetScript,
  validate3DAssetProvenance,
  type ProvenanceValidationResult,
} from './blender-pipeline.js';

export {
  VisualizerHostController,
  type VisualizerEvent,
  type VisualizerEventHandler,
  type VisualizerHostOptions,
  type VisualizerLoadPayload,
  type VisualizerPluginId,
  type VisualizerTheme,
} from './host.js';
