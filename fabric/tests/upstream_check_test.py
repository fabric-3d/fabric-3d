"""Exercise real Git graphs and prove the upstream check leaves a dirty checkout alone."""
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('upstream_check', Path(__file__).parents[1] / 'tools/upstream_check.py')
checker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checker)


class UpstreamCheck(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.repo = Path(self.folder.name) / 'repo'
        self.repo.mkdir()
        self.run_git('init', '-b', 'main')
        self.run_git('config', 'user.name', 'Fixture')
        self.run_git('config', 'user.email', 'fixture@example.invalid')
        self.commit('shared.txt', 'original\n', 'Baseline')
        self.base = self.run_git('rev-parse', 'HEAD')
        self.run_git('branch', 'upstream-main')
        self.commit('fabric.txt', 'Fabric UI\n', 'Fabric changes')

    def run_git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.repo), *args], text=True).strip()

    def commit(self, filename, content, message):
        (self.repo / filename).write_text(content)
        self.run_git('add', filename)
        self.run_git('commit', '-qm', message)

    def upstream(self, filename='blender.txt', content='Native fix\n', message='Fix crash'):
        self.run_git('checkout', '-q', 'upstream-main')
        self.commit(filename, content, message)
        self.run_git('checkout', '-q', 'main')

    def test_clean_merge_counts_and_dirty_worktree_are_preserved(self):
        self.upstream()
        (self.repo / 'fabric.txt').write_text('Uncommitted user change\n')
        self.run_git('add', 'fabric.txt')
        (self.repo / 'untracked.txt').write_text('Keep me\n')
        before = {name: self.run_git(*args) for name, args in {
            'head': ('rev-parse', 'HEAD'), 'status': ('status', '--porcelain'),
            'index': ('diff', '--cached'), 'refs': ('show-ref',),
        }.items()}
        report = checker.inspect(self.repo, 'HEAD', 'upstream-main')
        self.assertEqual((report['ahead'], report['behind']), (1, 1))
        self.assertEqual(report['merge_base'], self.base)
        self.assertEqual(report['merge_check'], {'status': 'clean', 'conflicts': []})
        self.assertEqual(report['overlapping_files'], [])
        self.assertIn('Fix crash', checker.markdown(report))
        after = {name: self.run_git(*args) for name, args in {
            'head': ('rev-parse', 'HEAD'), 'status': ('status', '--porcelain'),
            'index': ('diff', '--cached'), 'refs': ('show-ref',),
        }.items()}
        self.assertEqual(before, after)
        self.assertEqual((self.repo / 'untracked.txt').read_text(), 'Keep me\n')
        self.assertFalse((self.repo / '.git/MERGE_HEAD').exists())

    def test_conflicts_are_reported_without_a_real_merge(self):
        self.commit('shared.txt', 'Fabric\n', 'Fabric native customization')
        self.upstream('shared.txt', 'Blender\n')
        report = checker.inspect(self.repo, 'main', 'upstream-main')
        self.assertEqual(report['merge_check'], {'status': 'conflicts', 'conflicts': ['shared.txt']})
        self.assertEqual(report['overlapping_files'], ['shared.txt'])
        self.assertEqual((self.repo / 'shared.txt').read_text(), 'Fabric\n')
        self.assertEqual(self.run_git('status', '--porcelain'), '')

    def test_metadata_only_report_does_not_claim_a_clean_merge(self):
        self.upstream()
        report = checker.inspect(self.repo, 'main', 'upstream-main', check_merge=False)
        self.assertEqual(report['merge_check']['status'], 'not_checked')

    def test_missing_ref_fails_and_writes_a_summary(self):
        output = Path(self.folder.name) / 'report'
        output.mkdir()
        (output / 'report.json').write_text('{"stale":true}')
        result = checker.main(['--repo', str(self.repo), '--upstream-ref', 'missing', '--output', str(output)])
        self.assertEqual(result, 1)
        self.assertIn('failed', (output / 'summary.md').read_text())
        self.assertFalse((output / 'report.json').exists())

    def test_cli_writes_machine_readable_and_reviewable_outputs(self):
        self.upstream()
        output = Path(self.folder.name) / 'report'
        self.assertEqual(checker.main(['--repo', str(self.repo), '--upstream-ref', 'upstream-main', '--output', str(output)]), 0)
        report = json.loads((output / 'report.json').read_text())
        self.assertEqual(report['behind'], 1)
        self.assertIn('Required before integration', (output / 'summary.md').read_text())

    def test_markdown_does_not_render_commit_subjects_as_html(self):
        self.upstream(message='Fix crash <img src=x> | `markup`')
        rendered = checker.markdown(checker.inspect(self.repo, 'main', 'upstream-main'))
        self.assertNotIn('<img', rendered)
        self.assertIn('&lt;img', rendered)


if __name__ == '__main__':
    unittest.main()
