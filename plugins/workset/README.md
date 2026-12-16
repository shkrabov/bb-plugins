# Workset

**One sidebar. Three ways to work.**

Workset replaces the thread list in [bb](https://getbb.app). Keep current work in **Focus**, browse by project in **Projects**, or find a conversation by date in **History**. A thread can leave Focus without being archived or moved out of its project.

![Workset sidebar views: Focus with pinned threads and nested agents, Projects organized into sections, and History grouped by day](screenshots/workset.png)

## Get started

After installing Workset, select it as your thread list in **Settings → Appearance → Sidebar** if it isn't already active. Both **Rail** and **Top list** navigation are supported.

Focus starts with your existing bb pins. New top-level threads in visible projects join automatically. To bring in an older thread, open its menu in Projects or History and choose **Add to Focus**.

## Focus

![Dragging a thread in Manual view below Pinned](screenshots/focus-views.png)

The same threads appear in three views. **Pinned** stays at the top in all three. Drag pinned threads to set their order, or drag a thread across the divider to pin or unpin it.

- **Recent** (default) puts the latest conversation activity first.
- **Grouped by project** follows your saved project order. Within each project, the most recently active thread comes first.
- **Manual** lets you drag threads into any order. New arrivals go to the top. Switching views preserves your arrangement.

When you drag a thread out of Pinned, it goes where you drop it in Manual. In the other views, the preview shows where the thread belongs.

**Unpin** keeps a thread in Focus. The **Remove from Focus** checkmark takes it out of Focus and clears its bb pin if it has one. By default, sending another message brings the thread back.

### Thread details

![Thread details in dark mode, including machine, project, branch, and model](screenshots/thread-details.png)

Hover over a thread to see its full title, machine, project, branch, and execution settings when available.

Click the agent icon or child count to expand a thread. Children stay under their parent even across projects. To follow a child independently, choose **Add to Focus** from its menu.

## Projects

![Add to Focus highlighted in the thread menu in Projects](screenshots/thread-menu.png)

Right-click a **thread** to add it to Focus or pin it, as shown above. Right-click a **project** for project actions. On touchscreens, long-press instead.

- **New section** creates a group. Drag projects between sections or drag a section by its header. Deleting a section leaves its projects in the unassigned list.
- **Custom** keeps your saved project order. **By last activity** sorts each section separately. Dragging a project in this mode switches Projects to Custom and preserves the displayed order.
- **Hidden** keeps projects out of the main list and History. Pinned or explicitly added threads can still appear in Focus. Choose **Show in list** to restore a project to its saved place.
- **View all threads** opens a project's full list and archive. If only archived threads remain, choose **View archived**.

The top toolbar expands or collapses projects across all visible sections. In bb Desktop, **Add project** appears when a local folder picker is available. For remote projects, create the project in bb first, then move it into a section.

## History

![History filter menu with All threads selected and the pointer over Archived](screenshots/history-views.png)

History groups threads from visible projects, including General, by day. **All threads** includes both **Active** and **Archived** conversations. Active means *not archived*, not necessarily running.

Choose **Load older threads** to go further back. To return an archived thread to Focus, first choose **Unarchive** in its project's archive.

## Settings

![Workset settings for Focus, Projects, and thread indicators](screenshots/settings.png)

Open **Settings → Installed plugins → Workset**.

- **Focus** controls whether new threads join automatically and whether dismissed threads return when you or their parent resume them. Both switches default to on. Turn both off for a handpicked list. Turning automatic additions back on won't import threads created during the pause.
- **Projects** controls how many recent threads appear per project and when section actions are visible. The default is **five** threads; the example shows **three**.
- **Thread indicators** lets you choose **Dots** (default) or **Icons** (shown here).

## CLI and agents

Use `bb workset` to organize projects from the command line. The bundled [agent skill](skills/workset/SKILL.md) covers project creation, visibility, and section management.

```sh
bb workset section create Work --json
bb workset move-project "Client Portal" --section Work --json
bb workset section list --json
bb workset --help
```

## Switch thread lists

Workset stores its preferences in bb's plugin storage and syncs them across windows. Pins and project visibility are shared with bb. Switching lists doesn't undo those changes.

```sh
# Use Workset
bb settings ui set sidebar.threadListProvider workset/workset

# Use bb's built-in thread list
bb settings ui set sidebar.threadListProvider thread-list/thread-list

# Let bb choose automatically (this may select Workset)
bb settings ui reset sidebar.threadListProvider
```

## Development

On Linux, the fallback folder picker uses XDG FileChooser via Python PyGObject.

From this plugin directory, with bb and npm installed:

```sh
npm ci
npm run typecheck
bb plugin doctor .
npm test
bb plugin install .
```

For live development, run `bb plugin dev .`. To rebuild and reload manually, run `npm run build` followed by `bb plugin reload workset`. Inspect logs with `bb plugin logs workset`.

## License

[MIT](LICENSE)
