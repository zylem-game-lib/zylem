/**
 * Builds runnable `Stage` instances from serialized `StageBlueprint` data.
 *
 * Converts the data-only blueprint representation (used for saving/loading and
 * the stage manager's sliding-window persistence) into a live `Stage`,
 * delegating entity reconstruction to `EntityFactory`. Exists as the
 * deserialization counterpart to blueprints so stages can be persisted and
 * rehydrated rather than only authored in code.
 */
import { StageBlueprint } from '../core/blueprints';
import { createStage, Stage } from './stage';
import { EntityFactory } from '../entities/entity-factory';

export const StageFactory = {
  async createFromBlueprint(blueprint: StageBlueprint): Promise<Stage> {
    // StageManager saves this blueprint when leaving, including any newly measured bounds.
    blueprint.metadata ??= {};
    const stage = createStage({ uuid: blueprint.uuid, name: blueprint.name, metadata: blueprint.metadata });

    if (blueprint.entities) {
      for (const entityBlueprint of blueprint.entities) {
        try {
          const entity = await EntityFactory.createFromBlueprint(entityBlueprint);
          stage.add(entity);
        } catch (e) {
          console.error(`Failed to create entity ${entityBlueprint.id} for stage ${blueprint.id}`, e);
        }
      }
    }

    return stage;
  }
};
