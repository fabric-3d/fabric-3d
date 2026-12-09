# Blender upstream maintenance

Fabric development tracks reviewed snapshots of `https://github.com/blender/blender.git`,
branch `main`. The initial port revision is recorded in `PROVENANCE.json`.
The current integrated revision is established from Git's common ancestor, so
later merges update the baseline naturally without rewriting the port's history.

Keep the distributed release pinned to its tested commit. Upstream updates produce
a new candidate; they do not change an existing signed installer. Reconsider a
stable/LTS base when planning a production release rather than silently switching
the upstream branch under this process.

## Weekly review

`Blender upstream review` runs each Monday at **14:23 UTC**, and can also be run
from **Actions → Blender upstream review → Run workflow**. It fetches commit
history without LFS downloads and publishes a job summary plus a 30-day report
artifact containing:

- Exact Fabric, Blender and common-ancestor revisions and ahead/behind counts.
- Complete upstream changed-file and commit lists in JSON.
- Shared paths, merge conflicts and priority keyword hints for review.

The merge simulation uses `git merge-tree`; it does not change the checkout or
index. A clean simulation establishes only that Git can combine the changes.
The workflow has read-only repository permissions and no persisted checkout
credentials. It never pushes branches, opens PRs, merges, signs or publishes.
Every Git push still requires the user's explicit approval for that push.

GitHub must allow Actions in this fork. If Actions are disabled, enable the
workflows in the repository's Actions tab after this change is pushed to `main`.
Scheduled runs only use workflows on the default branch. Check the Actions tab
regularly: GitHub can disable scheduled workflows after prolonged inactivity.

## Local check

One-time setup (leave `main` tracking `origin/main`):

```sh
git remote add -t main upstream https://github.com/blender/blender.git
git remote set-url --push upstream no_push://blender-upstream
git config remote.pushDefault origin
```

If `upstream` already exists, verify its fetch URL instead of adding it again.
Then fetch and generate a report with Git 2.38+ and Python 3.10+:

```sh
git fetch --no-tags --filter=blob:none upstream main
python3 fabric/tools/upstream_check.py --output ../fabric-upstream-review
```

The script deliberately does not fetch by itself. If Git history is shallow,
unshallow the checkout first. `--skip-merge-check` provides a faster metadata-only
report and explicitly marks merge compatibility as unchecked. A missing ref,
unrelated history or Git failure is an error, not a clean report.

## Integrate a reviewed target

1. Review the report. Prioritize critical bug/security fixes promptly. For a
   routine update, select the exact reported Blender commit and review the
   changes as a batch. Do not merge a moving `main` ref after reviewing a
   different commit.
2. Keep the main checkout's in-progress work intact. Prepare the candidate in
   an isolated checkout, with **one active integration branch**. For example,
   after verifying the branch name is unused:

   ```sh
   git worktree add -b upstream/blender-review ../fabric-upstream origin/main
   cd ../fabric-upstream
   git merge --no-ff --no-commit REPORTED_BLENDER_COMMIT
   ```

   Replace `REPORTED_BLENDER_COMMIT` with the full reviewed SHA. Resolve conflicts
   individually, preserve Fabric's behavior, and complete the local merge commit
   after review. Preserve upstream ancestry; do not squash/rebase Blender's
   history. Abort a rejected candidate with `git merge --abort`.
3. Run the portable checks below, build the candidate using its pinned libraries,
   and complete the native gate. Record the actual candidate SHA, toolchain,
   results and any accepted upstream behavior changes in the PR.
4. Ask for approval naming the exact local commit and destination branch **before
   pushing**. An implementation request or the weekly report does not authorize
   a push. After approval, push only that branch and open a PR against `main`
   using `.github/PULL_REQUEST_TEMPLATE/upstream.md`. Never auto-merge the PR.
5. Merge after review and passing checks. Delete the integration branch after
   merge so branches do not accumulate. For distribution, build/sign/notarize a
   new release from the merged commit and retain the previous release for rollback.

If a critical fix is cherry-picked instead of merging the full upstream target,
record its upstream SHA and validation in the PR. The weekly comparison continues
to show the remaining ancestry gap; a cherry-pick does not mean full synchronization.

## Validation gates

`Fabric checks` runs these portable tests on every PR to `main`, every push to
`main`, and manual dispatch. Tests run with Node 24 and Python 3.13, use local
fixtures, and do not require cloud credentials or a paid model request:

```sh
node --test fabric/tests/*.test.js fabric/tests/*.test.cjs
for test in fabric/tests/*_test.py; do python3 "$test" || exit; done
```

The green portable check **does not replace the native macOS gate**. Before
accepting an upstream integration, follow the build instructions in `README.md`
using the candidate's pinned `lib/macos_arm64` revision, install into its own
build directory, then run these fixtures against that exact application. Use
fresh profiles; do not test against the user's normal saved workspace:

```sh
fabric_app="/absolute/path/to/candidate-build/bin/Fabric3D.app/Contents/MacOS/Fabric3D"
fabric_profiles=$(mktemp -d "${TMPDIR:-/tmp}/fabric-upstream.XXXXXX")
for fixture in native_cloud_tools native_workspace_bindings native_background_close; do
  mkdir -p "$fabric_profiles/$fixture"
  BLENDER_USER_CONFIG="$fabric_profiles/$fixture" "$fabric_app" \
    --background --factory-startup --python-exit-code 1 \
    --python "$PWD/fabric/tests/$fixture.py" || exit
done
FABRIC_BINDINGS_VERIFY=1 \
BLENDER_USER_CONFIG="$fabric_profiles/native_workspace_bindings" "$fabric_app" \
  --background --factory-startup --python-exit-code 1 \
  --python "$PWD/fabric/tests/native_workspace_bindings.py" || exit
mkdir -p "$fabric_profiles/ui"
BLENDER_USER_CONFIG="$fabric_profiles/ui" \
FABRIC_UI_RESULT="$fabric_profiles/native-ui.json" "$fabric_app" \
  --factory-startup --python fabric/tests/native_workspace_bindings_ui.py
python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); assert r["passed"], r' \
  "$fabric_profiles/native-ui.json"
```

Also manually check Layout, Properties tabs, theme, popups, window controls,
conversation switching, image attachment/paste, Texture Paint, Animation,
Rendering and cancellation. Review any changed exporters, drivers and build
libraries. Expand the test matrix as the Windows/Linux ports become releasable.

Attach the reports and checklist to the PR. Release validation additionally
includes Developer ID signatures, notarization, the stapled ticket, Gatekeeper,
and final installer checksums. Signing credentials stay in Keychain and are
never supplied to PR or scheduled checks.
