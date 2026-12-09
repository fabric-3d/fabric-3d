#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Report upstream changes and test a merge without touching the checkout.

This command never checks out, merges, commits, pushes, or publishes a release.
merge-tree writes temporary Git objects, not an index or working-tree merge.
"""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import subprocess
import sys


def git(repo, *args, allowed=(0,)):
    result = subprocess.run(['git', '-C', str(repo), *args], capture_output=True)
    if result.returncode not in allowed:
        raise RuntimeError(result.stderr.decode(errors='replace').strip() or
                           f'git {args[0]} failed ({result.returncode})')
    return result


def text(repo, *args):
    return git(repo, *args).stdout.decode(errors='replace').strip()


def revision(repo, ref):
    return text(repo, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}')


def changed_files(repo, before, after):
    raw = git(repo, 'diff', '--no-renames', '--name-only', '-z', before, after).stdout
    return sorted(value.decode(errors='replace') for value in raw.split(b'\0') if value)


def inspect(repo, head, upstream, check_merge=True):
    head = revision(repo, head)
    upstream = revision(repo, upstream)
    base = text(repo, 'merge-base', head, upstream)
    ahead, behind = map(int, text(repo, 'rev-list', '--left-right', '--count',
                                 head + '...' + upstream).split())
    ours = changed_files(repo, base, head)
    theirs = changed_files(repo, base, upstream)
    commits = []
    for line in text(repo, 'log', '--format=%H%x00%cs%x00%s', base + '..' + upstream).splitlines():
        sha, date, subject = line.split('\0', 2)
        commits.append({'sha': sha, 'date': date, 'subject': subject})
    merge = {'status': 'not_checked', 'conflicts': []}
    if check_merge:
        # Git >= 2.38. Never run a real merge in the user's index/worktree.
        result = git(repo, 'merge-tree', '--write-tree', '--name-only',
                     '--no-messages', '-z', head, upstream, allowed=(0, 1))
        fields = result.stdout.split(b'\0')
        tree = fields[0].decode().strip()
        if not re.fullmatch(r'[0-9a-f]{40,64}', tree):
            raise RuntimeError('merge-tree did not return a valid merge tree.')
        conflicts = sorted(set(value.decode(errors='replace') for value in fields[1:] if value))
        merge = {'status': 'clean' if result.returncode == 0 else 'conflicts',
                 'conflicts': conflicts}
    return {
        'generated_at': datetime.now(timezone.utc).isoformat(),
        'fabric_revision': head, 'upstream_revision': upstream, 'merge_base': base,
        'ahead': ahead, 'behind': behind,
        'fabric_changed_files': ours, 'upstream_changed_files': theirs,
        'overlapping_files': sorted(set(ours) & set(theirs)),
        'upstream_commits': commits, 'merge_check': merge,
    }


def safe(value):
    return str(value).replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;').replace('`', '&#96;').replace('|', '&#124;')


def markdown(report):
    lines = ['# Blender upstream review', '',
             f'Fabric is **{report["behind"]} commits behind** and **{report["ahead"]} commits ahead**.', '',
             '| Revision | Commit |', '| --- | --- |',
             f'| Fabric | `{report["fabric_revision"]}` |',
             f'| Blender | `{report["upstream_revision"]}` |',
             f'| Common ancestor | `{report["merge_base"]}` |', '',
             f'Merge simulation: **{report["merge_check"]["status"]}**. '
             'A clean merge does not establish runtime compatibility.', '',
             f'Changed upstream files: {len(report["upstream_changed_files"])}. '
             f'Files changed by both sides: {len(report["overlapping_files"])}.', '',
             '## Conflicts', '']
    lines += [f'- `{safe(path)}`' for path in report['merge_check']['conflicts']] or ['None reported.']
    lines += ['', '## Shared paths to review', '']
    lines += [f'- `{safe(path)}`' for path in report['overlapping_files']] or ['None.']
    priority = [item for item in report['upstream_commits'] if re.search(
        r'\b(security|CVE|crash|overflow|corruption|use.after.free)\b', item['subject'], re.I)]
    lines += ['', '## Review first', '', 'Keyword hints only; this is not a security audit.', '']
    lines += [f'- `{item["sha"][:12]}` {safe(item["subject"])}' for item in priority] or ['No keyword matches.']
    lines += ['', '## Recent upstream commits', '']
    lines += [f'- `{item["sha"][:12]}` {safe(item["subject"])}' for item in report['upstream_commits'][:30]] or ['No new commits.']
    lines += ['', '## Required before integration', '',
              '- Review conflicts and shared paths; never accept an entire side blindly.',
              '- Pass Fabric checks and the native macOS build/UI checklist in `fabric/UPSTREAM.md`.',
              '- Obtain explicit approval for the specific branch push; then open a review PR.',
              '- Merge only after review. Pin, sign and notarize any new release separately.', '',
              'This report does not push branches, create PRs, merge code or change release files.', '']
    return '\n'.join(lines)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', type=Path, default=Path.cwd())
    parser.add_argument('--head', default='HEAD')
    parser.add_argument('--upstream-ref', default='refs/remotes/upstream/main')
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--skip-merge-check', action='store_true')
    args = parser.parse_args(argv)
    args.output.mkdir(parents=True, exist_ok=True)
    try:
        if text(args.repo, 'rev-parse', '--is-shallow-repository') == 'true':
            raise RuntimeError('Full commit history is required; fetch/unshallow first.')
        report = inspect(args.repo, args.head, args.upstream_ref, not args.skip_merge_check)
    except (RuntimeError, OSError, ValueError) as error:
        (args.output / 'report.json').unlink(missing_ok=True)
        (args.output / 'summary.md').write_text('# Upstream check failed\n\n' + safe(error) + '\n')
        print(str(error), file=sys.stderr)
        return 1
    (args.output / 'report.json').write_text(json.dumps(report, indent=2) + '\n')
    (args.output / 'summary.md').write_text(markdown(report))
    print(f'{report["behind"]} behind; {report["ahead"]} ahead; '
          f'{len(report["overlapping_files"])} shared paths; merge: {report["merge_check"]["status"]}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
