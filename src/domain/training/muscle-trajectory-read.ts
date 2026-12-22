// The Train overview's strength body: the muscle groups, and beside them the few big lifts.
// One read for the route, the fan-in and the MCP tool, so the three can never disagree.
import { type BigLift, bigLifts } from "../../repo/lift-strength-words.js";
import { type MuscleGroupTrajectory, muscleGroupTrajectory } from "../../repo/muscle-trajectory.js";

export function muscleTrajectoryRead(date?: string): MuscleGroupTrajectory & { big_lifts: BigLift[] } {
  return { ...muscleGroupTrajectory(date), big_lifts: bigLifts(date) };
}
