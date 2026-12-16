---
name: workset
description: Manage project sections, placement, and visibility in the Workset sidebar for bb.
---

# Workset

Use `bb workset` to organize projects in the sidebar.

| Task | Command (`bb workset` unless shown in full) |
| --- | --- |
| List sections and their projects | `section list` |
| Create a section | `section create <name>` |
| Delete a section without deleting its projects | `section delete <section> --yes` |
| Delete a project and all its threads | `bb project delete <id>` |
| Create a project directly in a section | `create-project --section <section> …` |
| Move existing projects | `move-project <project>… --section <section>` |
| Hide or restore a project without changing its section | `hide-project <project>` / `unhide-project <project>` |

From a bb thread on the target machine, omit `--machine` and use `--root .` for the current directory:

```sh
bb workset create-project --name Acme --root . --section Work --json
```

For another machine, or if the CLI cannot infer one, pass an absolute `--root` and `--machine` (ID or unique name from `bb machine list --json`).

`hide-project` and `unhide-project` with `--json` return `projectId`, `sectionId`, and `hidden`; that response confirms the change. Use `section list --json` for a snapshot of projects, their sections, and visibility. Use `--help` for arguments.
