export * from './protocol';
export {
	boxBrush,
	brushBounds,
	brushCenter,
	brushFromPoints,
	clipBrush,
	compileBrush,
	setBrushVertex,
	translateBrush,
	type BrushBounds,
	type BrushPlane,
	type BrushSurface,
	type BrushVec3,
	type CompiledBrush,
	type CompiledFace,
} from './level/brush';
export {
	carrySurfaces,
	copySurface,
	createSurface,
	sameSurface,
	surfaceAxes,
	surfaceProjector,
	surfaceUv,
	type SurfaceAxes,
	type SurfaceUv,
} from './level/brush-surface';
export {
	BUILTIN_TEXTURES,
	BUILTIN_TEXTURE_PREFIX,
	BUILTIN_TEXTURE_SIZE,
	builtinTextureKey,
	builtinTexturePixels,
	type BuiltinTexture,
	type BuiltinTextureKey,
} from './level/builtin-textures';
export {
	DEFAULT_ARCH_SEGMENTS,
	DEFAULT_ARCH_THICKNESS,
	DEFAULT_CYLINDER_SIDES,
	DEFAULT_DRAW_SHAPE,
	archBrushes,
	cylinderBrush,
	frameForPlane,
	framePoint,
	orderFootprint,
	pointInFrame,
	primitiveBrushes,
	wedgeBrush,
	type BrushFootprint,
	type BrushFrame,
	type BrushShape,
	type BrushShapeOptions,
} from './level/brush-shapes';
export {
	MAX_SUBDIVIDE_PIECES,
	brushEdges,
	brushTopology,
	deleteBrushElements,
	elementPositions,
	extrudeFace,
	findElementAt,
	moveElements,
	moveElementsBy,
	moveFace,
	moveFaces,
	rotateBrush,
	scaleBrush,
	shearFaces,
	subdivideBrush,
	type BrushEdge,
	type BrushElementKey,
	type BrushElementKind,
	type BrushTopology,
	type ElementMove,
	type ElementMoveResult,
} from './level/brush-edit';
export {
	DEFAULT_SECTOR_SIZE,
	parseSectorKey,
	sectorAt,
	sectorBounds,
	sectorKey,
	sectorOf,
	sectorSizeOf,
	sectorTint,
	type SectorBounds,
	type SectorCoord,
} from './level/sectors';
export { BridgeChannel, mergePayloads, type BridgeHandler } from './channel';
export { applySwatchesToSelection } from './swatches';
export {
	getZylemBridge,
	announceBridgeReady,
	type ZylemBridge,
} from './registry';
export {
	bridgeDebug,
	isBridgeDebugEnabled,
	type BridgeDebugApi,
	type BridgeDebugOptions,
	type BridgeEventKind,
	type BridgeTraceEvent,
	type BridgeTraceListener,
	type BridgeTypeStats,
} from './instrumentation';

export * from './navigation';
export * from './level/terrain';
export type * from './level/tilemap';
