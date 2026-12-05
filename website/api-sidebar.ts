import type { PluginOptions } from '@docusaurus/plugin-content-docs';

type Topic = {
	label: string;
	module: string;
	names?: string[];
	pattern?: RegExp;
};

type Domain = {
	label: string;
	description: string;
	topics: Topic[];
};

// Each import has a default topic. Shared imports can assign individual exports
// to the domain where a game author would use them.
const domains: Domain[] = [
	{
		label: 'Game',
		description: 'Start the game loop, handle player input, share state across stages, and play audio.',
		topics: [
			{ label: 'Game lifecycle', module: 'core', names: ['Game', 'createGame', 'GameLoadingEvent', 'SetupContext', 'UpdateContext'] },
			{ label: 'Game globals', module: 'globals' },
			{ label: 'Game events', module: 'events' },
			{ label: 'Player input', module: 'input' },
			{ label: 'Audio playback', module: 'audio' },
		],
	},
	{
		label: 'Stage',
		description: 'Build a scene, place its cameras, stream levels, and run physics and cutscenes.',
		topics: [
			{ label: 'Stages and cameras', module: 'core' },
			{ label: 'Stage variables', module: 'globals', pattern: /variable/i },
			{ label: 'Stage events', module: 'events', names: ['StageEvents'] },
			{ label: 'Rendering and environments', module: 'graphics' },
			{ label: 'Physics and simulation', module: 'runtime' },
			{ label: 'Navigation meshes', module: 'navigation' },
			{ label: 'Cutscene playback', module: 'cinematics' },
		],
	},
	{
		label: 'Entity',
		description: 'Create objects, attach behaviors and actions, and give entities materials and collision shapes.',
		topics: [
			{ label: 'Entity factories and components', module: 'entity' },
			{ label: 'Behaviors', module: 'behavior' },
			{ label: 'Actions', module: 'actions' },
			{ label: 'Placement', module: 'placement' },
			{
				label: 'Groups and transforms', module: 'core', names: ['vessel', 'StageEntity', 'Vect3'],
				pattern: /^(Vec[23]|VEC[23]_|normalizeVec|toThreeVector)/,
			},
			{ label: 'Entity events', module: 'events', names: ['EntityEvents'] },
			{ label: 'Materials and celestial bodies', module: 'graphics', pattern: /Material|Entity|CelestialBody/ },
			{
				label: 'Bodies and colliders', module: 'runtime', pattern: /^(build|bundleRuntime|packCollision)/,
				names: [
					'EntityDefinition', 'EntityHandle', 'SimulationBody', 'SimulationBodyDefinition', 'SimulationColliderDefinition',
					'RuntimeBodyOptions', 'RuntimeColliderOptions', 'RuntimeCollisionBundle',
				],
			},
		],
	},
	{
		label: 'Configuration',
		description: 'Choose game and stage defaults, map controls, and describe assets with typed data and JSON schemas.',
		topics: [
			{
				label: 'Game and stage settings', module: 'core',
				names: [
					'gameConfig', 'stageConfig', 'GameConfigLike', 'ZylemGameConfig', 'GameDeviceConfig', 'DeviceProfile',
					'ResolveGameConfigRuntime', 'StageConfigLike', 'StageOptions', 'StageBlueprint',
					'AspectRatio', 'AspectRatioValue', 'getDisplayAspect', 'getPresetResolution', 'parseResolution',
					'ResolutionInput', 'RetroPreset', 'RetroPresetKey', 'RetroResolution',
					'GameInputConfig', 'GameInputPlayerConfig', 'KeyboardMapping', 'MouseConfig', 'MouseMapping',
					'VirtualTouchButtonConfig', 'VirtualTouchButtonsConfig', 'VirtualTouchButtonSlot', 'VirtualTouchConfig',
					'VirtualTouchJoystickConfig', 'VirtualTouchJoysticksConfig', 'VirtualTouchPosition', 'VirtualTouchStyle',
				],
			},
			{ label: 'Input presets', module: 'input', pattern: /^use/, names: ['mergeInputConfigs'] },
			{ label: 'Touch controls', module: 'input-ui' },
			{ label: 'Blueprints and JSON schemas', module: 'schema' },
			{
				label: 'Song definitions', module: 'audio', pattern: /Schema$/,
				names: [
					'SongDefinition', 'InstrumentDefinition', 'InstrumentEffect', 'InstrumentPreset', 'OscillatorType', 'Envelope',
					'EffectType', 'SongTrack', 'SongClip', 'NoteClip', 'AudioClip', 'SongNote', 'TimeSignature', 'SongLoop',
				],
			},
			{
				label: 'Cutscene definitions', module: 'cinematics', pattern: /Schema$/,
				names: [
					'CutsceneDefinition', 'CutsceneScene', 'CutsceneCamera', 'CutsceneCameraKind', 'CutsceneEasing',
					'CameraKeyframe', 'CameraPoseDef', 'CameraShot', 'CameraTrack', 'EventTrack', 'AudioTrack', 'CutsceneTrack',
					'DollyPath', 'ShotBlend', 'CutsceneEvent', 'EventItem', 'AudioItem', 'SceneTransition', 'SceneTransitionType', 'Vec3Def',
				],
			},
		],
	},
	{
		label: 'Editor',
		description: 'Embed a running game in an editor, exchange bridge messages, and inspect or preview a scene.',
		topics: [
			{ label: 'Editor bridge', module: 'bridge' },
			{ label: 'Entity catalog and swatches', module: 'catalog' },
			{ label: 'Debug tools', module: 'debug' },
			{ label: 'Web component host', module: 'web-components' },
			{ label: 'Cutscene preview', module: 'cinematics', names: ['CutscenePreviewController'] },
			{ label: 'Frame profiling', module: 'core', names: ['setStageFrameProfilerEnabled'] },
		],
	},
];

export const sidebarItemsGenerator: PluginOptions['sidebarItemsGenerator'] = (args) => {
	if (args.item.dirName !== 'api') return args.defaultSidebarItemsGenerator(args);

	const topics = domains.flatMap((domain) => domain.topics.map((topic) => ({
		...topic, dir: `api/${domain.label}/${topic.label}`,
	})));
	const categoriesMetadata = { ...args.categoriesMetadata };
	for (const [position, domain] of domains.entries()) {
		const slug = `/api/domains/${domain.label.toLowerCase()}`;
		categoriesMetadata[`api/${domain.label}`] = {
			position: position + 1,
			link: { type: 'generated-index', slug, description: domain.description },
		};
		for (const [index, topic] of domain.topics.entries()) {
			const shared = topics.some((other) => other.module === topic.module && (other.names || other.pattern));
			categoriesMetadata[`api/${domain.label}/${topic.label}`] = {
				label: topic.label,
				position: index + 1,
				link: shared
					? { type: 'generated-index', slug: `${slug}/${topic.label.toLowerCase().replaceAll(' ', '-')}` }
					: { type: 'doc', id: `api/${topic.module}/index` },
			};
		}
	}

	// Only change the directory tree seen by the sidebar generator. TypeDoc's
	// document IDs, relative links, URLs and import paths still refer to the module.
	const docs = args.docs.filter((doc) => doc.id.startsWith('api/')).map((doc) => {
		if (doc.id === 'api/index') return { ...doc, sidebarPosition: 0 };
		if (doc.id === 'api/modules') return {
			...doc, sidebarPosition: domains.length + 1,
			frontMatter: { ...doc.frontMatter, sidebar_label: 'Index by import path' },
		};

		const path = doc.id.split('/');
		const module = path[1];
		const name = path.at(-1)!;
		const choices = topics.filter((topic) => topic.module === module);
		const topic = choices.find(({ names, pattern }) => names?.includes(name) || pattern?.test(name))
			?? choices.find(({ names, pattern }) => !names && !pattern);
		if (!topic) throw new Error(`Missing API domain for ${doc.id}`);
		if (choices.length === 1) {
			return { ...doc, sourceDirName: doc.sourceDirName.replace(`api/${module}`, topic.dir) };
		}
		if (name === 'index') return {
			...doc, sourceDirName: topic.dir, sidebarPosition: 2,
			frontMatter: { ...doc.frontMatter, sidebar_label: `All @zylem/game-lib/${module} exports` },
		};
		return { ...doc, sourceDirName: topic.dir, sidebarPosition: 1 };
	});
	return args.defaultSidebarItemsGenerator({ ...args, docs, categoriesMetadata });
};
