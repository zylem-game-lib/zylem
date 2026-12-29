import { expect, it } from 'vitest';
import { BUILT_IN_ENTITY_TYPES } from '../../../src/lib/entities/editor/entity-catalog';
import { buildCatalogDescriptors, registerEntityTypes } from '../../../src/lib/entities/entity-registry';
import { createLevelActor } from '../../../src/lib/level/catalog-placement';

it('offers a world-space Rect and host types in 2D while keeping the full stage catalog', async () => {
	const unregister = registerEntityTypes([
		...BUILT_IN_ENTITY_TYPES,
		{ id: 'hopper', label: 'Hopper', create: () => null },
	]);
	try {
		const descriptors = buildCatalogDescriptors();
		expect(descriptors).toHaveLength(BUILT_IN_ENTITY_TYPES.length + 1);
		expect(descriptors.filter(type => type.placeableIn2D !== false).map(type => type.id))
			.toEqual(['rect', 'hopper']);
		const direct = await BUILT_IN_ENTITY_TYPES.find(type => type.id === 'rect')?.create({
			position: { x: 0, y: 0, z: 0 }, props: {},
		});
		expect(direct?.options).toMatchObject({ stickToViewport: true });
		const rect = await createLevelActor({
			id: 'rect-1', name: 'Rect', typeId: 'catalog', catalog: { typeId: 'rect' },
			pose: { position: { x: 2, y: 4, z: 0 } }, props: {},
		});
		expect(rect.options).toMatchObject({ stickToViewport: false, position: { x: 2, y: 4, z: 0 } });
	} finally {
		unregister();
	}
});
