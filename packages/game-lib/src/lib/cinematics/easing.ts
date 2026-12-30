import { Type, type Static } from '@sinclair/typebox';

export const CutsceneEasingSchema = Type.Union(
	[
		Type.Literal('linear'),
		Type.Literal('easeIn'),
		Type.Literal('easeOut'),
		Type.Literal('easeInOut'),
	],
	{ title: 'CutsceneEasing' }
);
export type CutsceneEasing = Static<typeof CutsceneEasingSchema>;

export function easeValue(easing: CutsceneEasing, t: number): number {
	const x = Math.min(1, Math.max(0, t));
	switch (easing) {
		case 'easeIn':
			return x * x;
		case 'easeOut':
			return 1 - (1 - x) * (1 - x);
		case 'easeInOut':
			return x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2;
		default:
			return x;
	}
}
