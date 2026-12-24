import { describe, expect, it } from 'vitest';
import { createGame, createStage } from '@zylem/game-lib/core';
import { convertNodes } from '../../../src/lib/core/utility/nodes';

describe('create a basic game', () => {
	it('default configuration', () => {
		const result = createGame();
		expect(result).toMatchSnapshot({ options: [{ uuid: expect.any(String) }] });
	});
	it('scopes stage UUIDs to one game and permits repeated names', async () => {
		const harbor = createStage({ uuid: 'f587f695-fb12-43dc-a81e-e2553a13ae53', name: 'Coast' });
		const beach = createStage({ name: 'Coast' });
		const duplicate = createStage({ uuid: harbor.uuid.toUpperCase(), name: 'Pier' });
		expect(() => createGame(harbor, duplicate)).toThrow(/Duplicate stage UUID/);
		expect(() => createGame({ stages: [harbor, duplicate] })).toThrow(/Duplicate stage UUID/);
		expect(() => createGame(harbor, beach)).not.toThrow();
		expect(() => createGame(duplicate)).not.toThrow();
		const game = createGame({ stages: [harbor, beach] });
		expect((await convertNodes(game.options)).stages).toEqual([harbor, beach]);
	});
	it('should create a game with multiple stages', async () => {
		const result = createGame(
			createStage(),
			createStage(),
			createStage()
		);
		expect(result.options.length).toEqual(3);
	});
	it('accepts a stage as the only argument when input is configured fluently', async () => {
		const stage = createStage({ input: { cursor: { hover: 'hand.png' } } });
		const game = createGame(stage).setInputConfiguration({ cursor: { default: 'arrow.png' } });
		expect((await convertNodes(game.options)).stages).toEqual([stage]);
	});
});
