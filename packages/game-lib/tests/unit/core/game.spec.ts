import { describe, expect, it } from 'vitest';
import { createGame, createStage } from '@zylem/game-lib/core';
import { convertNodes } from '../../../src/lib/core/utility/nodes';

describe('create a basic game', () => {
	it('default configuration', () => {
		const result = createGame();
		expect(result).toMatchSnapshot();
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
