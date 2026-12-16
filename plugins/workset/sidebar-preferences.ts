import { z } from "zod";

export const PROJECT_VISIBILITY_CHANNEL = "project-visibility-changed";
export const PROJECT_VISIBILITY_KV_KEY = "workset:project-visibility";
export const PROJECT_VISIBILITY_STATE_VERSION = 2 as const;
export const personalProjectName = "General";

export const projectIdSchema = z.string().min(1);
export const focusSortModeSchema = z.enum(["activity", "project", "custom"]);
export const projectThreadLimitSchema = z.union([z.int().positive(), z.literal("all")]);
export const defaultProjectThreadLimit = 5;
export const projectIdListSchema = z.array(projectIdSchema).superRefine((ids, context) => {
  if (new Set(ids).size !== ids.length) {
    context.addIssue({ code: "custom", message: "Project IDs must not contain duplicates." });
  }
});

const membershipsSchema = z.object({
  revision: z.number().int().nonnegative(),
  pinnedProjectIds: projectIdListSchema,
  hiddenProjectIds: projectIdListSchema,
});

function validateMemberships(
  value: { pinnedProjectIds: readonly string[]; hiddenProjectIds: readonly string[] },
  context: z.RefinementCtx,
): void {
  const hidden: ReadonlySet<string> = new Set(value.hiddenProjectIds);
  if (value.pinnedProjectIds.some((id) => hidden.has(id))) {
    context.addIssue({ code: "custom", message: "Projects cannot be both pinned and hidden." });
  }
}

export const legacyVisibilityStateSchema = membershipsSchema.extend({
  version: z.literal(1),
}).strict().superRefine(validateMemberships);

export const projectVisibilityStateSchema = membershipsSchema.extend({
  version: z.literal(PROJECT_VISIBILITY_STATE_VERSION),
  projectOrder: projectIdListSchema,
  sorting: z.enum(["name", "manual"]),
  nativePreferencesMigrated: z.boolean().default(false),
  grouping: z.enum(["project", "none"]),
  showSearch: z.boolean(),
  // Default keeps v2 snapshots saved before this field existed valid.
  showPersonalThreads: z.boolean().default(true),
  autoAddThreads: z.boolean().default(true),
  // Unix milliseconds: exclude automatic entries created in [start, end), null = still paused.
  autoAddPauses: z.array(z.object({
    start: z.int().nonnegative(),
    end: z.int().nonnegative().nullable(),
  }).strict()).default([]),
  returnResumedThreads: z.boolean().default(true),
  resumeAfter: z.int().nonnegative().default(0),
  threadIndicators: z.enum(["dots", "icons"]).default("dots"),
  projectsSectionActions: z.enum(["hover", "always"]).default("hover"),
  namedSectionActions: z.enum(["hover", "always"]).default("hover"),
  focusSectionActions: z.enum(["hover", "always"]).default("always"),
  projectThreadLimit: projectThreadLimitSchema.default(defaultProjectThreadLimit),
  lastCustomProjectThreadLimit: z.int().positive().default(defaultProjectThreadLimit),
  collapsedProjectIds: projectIdListSchema,
  focusSince: z.number().int().nonnegative().nullable().default(null),
  focusOrder: projectIdListSchema.default([]),
  focusPinnedOrder: projectIdListSchema.default([]),
  focusSortMode: focusSortModeSchema.default("custom"),
  projectSortMode: z.enum(["custom", "activity"]).default("custom"),
  focusAdded: projectIdListSchema.default([]),
  personalFocusMigrated: z.boolean().default(false),
  focusPinsMigrated: z.boolean().default(false),
  focusRemoved: projectIdListSchema.default([]),
  focusRemovedAt: z.record(projectIdSchema, z.number().int().nonnegative()).default({}),
  projectSections: z.array(z.object({ id: projectIdSchema, name: z.string().trim().min(1).max(80), projectIds: projectIdListSchema })).default([]),
  unassignedProjectOrder: projectIdListSchema.default([]),
}).strict().superRefine(validateMemberships);

export const projectVisibilityResultSchema = z.object({
  snapshot: projectVisibilityStateSchema,
}).strict();

export type ProjectVisibilityState = z.infer<typeof projectVisibilityStateSchema>;
export type ProjectVisibilityResult = z.infer<typeof projectVisibilityResultSchema>;

export function createInitialProjectVisibilityState(): ProjectVisibilityState {
  return {
    version: PROJECT_VISIBILITY_STATE_VERSION,
    revision: 0,
    pinnedProjectIds: [],
    hiddenProjectIds: [],
    projectOrder: [],
    sorting: "name",
    nativePreferencesMigrated: false,
    grouping: "project",
    showSearch: false,
    showPersonalThreads: false,
    autoAddThreads: true,
    autoAddPauses: [],
    returnResumedThreads: true,
    resumeAfter: 0,
    threadIndicators: "dots",
    projectsSectionActions: "hover",
    namedSectionActions: "hover",
    focusSectionActions: "always",
    projectThreadLimit: defaultProjectThreadLimit,
    lastCustomProjectThreadLimit: defaultProjectThreadLimit,
    collapsedProjectIds: [],
    focusSince: null,
    focusOrder: [],
    focusPinnedOrder: [],
    focusSortMode: "activity",
    projectSortMode: "custom",
    focusAdded: [],
    personalFocusMigrated: false,
    focusPinsMigrated: false,
    focusRemoved: [],
    focusRemovedAt: {},
    projectSections: [],
    unassignedProjectOrder: [],
  };
}

/** Validated v1 migration preserves visibility; malformed data is never reset. */
export function parseStoredPreferences(value: unknown): ProjectVisibilityState {
  const legacy = legacyVisibilityStateSchema.safeParse(value);
  if (legacy.success) {
    return { ...createInitialProjectVisibilityState(), ...legacy.data, version: 2, showPersonalThreads: true, focusSortMode: "custom" };
  }
  return projectVisibilityStateSchema.parse(value);
}
