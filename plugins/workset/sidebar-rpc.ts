import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { localPickerResult } from "./local-picker-contract";
import { focusSortModeSchema, projectIdSchema, projectThreadLimitSchema, projectVisibilityResultSchema } from "./sidebar-preferences";

const projectInput = z.object({ projectId: projectIdSchema }).strict();
const moveInput = z.object({ projectId: projectIdSchema, beforeProjectId: projectIdSchema.nullable() }).strict();
const focusIds = z.array(projectIdSchema).refine((ids) => new Set(ids).size === ids.length);

export const sidebarRpcContract = defineRpcContract({
  getProjectVisibility: { input: z.null(), output: projectVisibilityResultSchema },
  setFocusPreference: { input: z.object({ key: z.enum(["autoAddThreads", "returnResumedThreads"]), enabled: z.boolean() }).strict(), output: projectVisibilityResultSchema },
  migratePersonalFocus: { input: z.object({ ids: focusIds }).strict(), output: projectVisibilityResultSchema },
  rememberFocusPins: { input: z.object({ pins: z.array(z.object({ id: projectIdSchema, pinnedAt: z.int().nonnegative().nullable() }).strict()) }).strict(), output: projectVisibilityResultSchema },
  migrateFocusPins: { input: z.object({ ids: focusIds }).strict(), output: projectVisibilityResultSchema },
  setFocusOrder: { input: z.object({ ids: focusIds }).strict(), output: projectVisibilityResultSchema },
  setFocusPinnedOrder: { input: z.object({ ids: focusIds }).strict(), output: projectVisibilityResultSchema },
  setFocusSortMode: { input: z.object({ mode: focusSortModeSchema }).strict(), output: projectVisibilityResultSchema },
  setFocusMembership: { input: z.object({ threadId: projectIdSchema, included: z.boolean() }).strict(), output: projectVisibilityResultSchema },
  syncProjects: { input: z.null(), output: projectVisibilityResultSchema },
  createProjectSection: { input: z.object({ name: z.string().trim().min(1).max(80) }), output: projectVisibilityResultSchema },
  renameProjectSection: { input: z.object({ id: projectIdSchema, name: z.string().trim().min(1).max(80) }), output: projectVisibilityResultSchema },
  deleteProjectSection: { input: z.object({ id: projectIdSchema }), output: projectVisibilityResultSchema },
  reorderProjectSection: { input: z.object({ id: projectIdSchema, beforeId: projectIdSchema.nullable() }), output: projectVisibilityResultSchema },
  assignProjectSection: { input: z.object({ projectId: projectIdSchema, sectionId: projectIdSchema.nullable(), beforeProjectId: projectIdSchema.nullable(), displayedOrder: focusIds.optional(), restoreHidden: z.literal(true).optional() }), output: projectVisibilityResultSchema },
  setProjectSortMode: { input: z.object({ mode: z.enum(["custom", "activity"]) }).strict(), output: projectVisibilityResultSchema },
  addProjectFolder: { input: z.object({ hostId: projectIdSchema, path: z.string().min(1), sectionId: projectIdSchema.nullable() }).strict(), output: projectVisibilityResultSchema.extend({ createdProjectId: projectIdSchema }) },
  pickLocalFolder: { input: z.object({ hostId: projectIdSchema }).strict(), output: localPickerResult },
  pinProject: { input: projectInput, output: projectVisibilityResultSchema },
  unpinProject: { input: projectInput, output: projectVisibilityResultSchema },
  hideProject: { input: projectInput, output: projectVisibilityResultSchema },
  showProject: { input: projectInput, output: projectVisibilityResultSchema },
  moveProject: { input: moveInput, output: projectVisibilityResultSchema },
  movePinnedProject: { input: moveInput, output: projectVisibilityResultSchema },
  sortProjectsByName: { input: z.null(), output: projectVisibilityResultSchema },
  selectManualOrder: { input: z.null(), output: projectVisibilityResultSchema },
  setGrouping: { input: z.object({ grouping: z.enum(["project", "none"]) }).strict(), output: projectVisibilityResultSchema },
  setShowSearch: { input: z.object({ showSearch: z.boolean() }).strict(), output: projectVisibilityResultSchema },
  setShowPersonalThreads: { input: z.object({ showPersonalThreads: z.boolean() }).strict(), output: projectVisibilityResultSchema },
  setThreadIndicators: { input: z.object({ threadIndicators: z.enum(["dots", "icons"]) }).strict(), output: projectVisibilityResultSchema },
  setProjectThreadLimit: { input: z.object({ projectThreadLimit: projectThreadLimitSchema }).strict(), output: projectVisibilityResultSchema },
  setSectionActions: { input: z.object({ section: z.enum(["projects", "named", "focus"]), mode: z.enum(["hover", "always"]) }).strict(), output: projectVisibilityResultSchema },
  collapseProject: { input: projectInput, output: projectVisibilityResultSchema },
  expandProject: { input: projectInput, output: projectVisibilityResultSchema },
  setProjectsCollapsed: { input: z.object({ projectIds: focusIds, collapsed: z.boolean() }).strict(), output: projectVisibilityResultSchema },
});
