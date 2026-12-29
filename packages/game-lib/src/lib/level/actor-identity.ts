import type { EntitySummaryPayload } from '@zylem/bridge';

/**
 * Link a live actor to its authored placement without changing serializable node options.
 * A replacement actor gets its own link even when it has the same name and catalog type.
 */
export const actorPlacements = new WeakMap<object, NonNullable<EntitySummaryPayload['levelPlacement']>>();
