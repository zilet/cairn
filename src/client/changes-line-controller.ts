// @ts-check
// The one path and cache key of the Changes read (GET /api/brain/changes): the notices by
// today's lift, the changes line and its folds all share the one warm copy.
{
  const CAIRN_CHANGES_LINE_CONTROLLER = {
    key: "brain:changes",
    path: "/brain/changes" as const,
  };

  Object.assign(globalThis, { CairnChangesLineController: CAIRN_CHANGES_LINE_CONTROLLER });
}
