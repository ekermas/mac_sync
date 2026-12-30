#!/usr/bin/env python3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent
GIT = ['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
       '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']


def g(cwd, *args):
    return subprocess.check_output(GIT + list(args), cwd=cwd, text=True).strip()


def rev(cwd, name):
    return g(cwd, 'rev-parse', name)


class FetchPullTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.remote = self.root / 'remote.git'
        subprocess.check_output(GIT + ['init', '-q', '--bare', '-b', 'main', str(self.remote)])
        self.work1 = self.root / 'work1'
        self.work2 = self.root / 'work2'
        subprocess.check_output(GIT + ['clone', '-q', str(self.remote), str(self.work1)])
        self.write(self.work1, 'file.txt', 'base\n')
        g(self.work1, 'add', '.')
        g(self.work1, 'commit', '-qm', 'base')
        g(self.work1, 'push', '-q', '-u', 'origin', 'main')
        subprocess.check_output(GIT + ['clone', '-q', str(self.remote), str(self.work2)])

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, cwd, rel, text):
        path = cwd / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def commit(self, cwd, text, msg):
        self.write(cwd, 'file.txt', text)
        g(cwd, 'add', '.')
        g(cwd, 'commit', '-qm', msg)

    def advance_remote(self, text='remote\n', msg='remote change'):
        self.commit(self.work2, text, msg)
        g(self.work2, 'push', '-q', 'origin', 'main')
        return rev(self.work2, 'HEAD')

    def run_sync(self, work, *extra, out_name='session.html'):
        out = self.root / out_name
        result = subprocess.run(
            [sys.executable, str(ROOT / 'sync.py'), '--repo', 'example/demo',
             '--base', 'origin/main', '-o', str(out), *extra],
            cwd=work, capture_output=True, text=True)
        return result, out

    def test_local_ahead_builds_package(self):
        self.commit(self.work1, 'local\n', 'local change')
        head = rev(self.work1, 'HEAD')
        result, out = self.run_sync(self.work1)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue(out.exists())
        self.assertEqual(rev(self.work1, 'HEAD'), head)

    def test_remote_ahead_fast_forwards(self):
        tip = self.advance_remote()
        result, out = self.run_sync(self.work1)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Новых коммитов нет', result.stdout + result.stderr)
        self.assertEqual(rev(self.work1, 'HEAD'), tip)
        self.assertFalse(out.exists())

    def test_diverged_aborts_before_pull(self):
        self.commit(self.work1, 'local\n', 'local change')
        self.advance_remote()
        head = rev(self.work1, 'HEAD')
        result, out = self.run_sync(self.work1)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('разошлись', (result.stdout + result.stderr).lower())
        self.assertEqual(rev(self.work1, 'HEAD'), head)
        self.assertEqual(g(self.work1, 'status', '--porcelain'), '')
        self.assertFalse(out.exists())

    def test_dirty_tracked_aborts_before_pull(self):
        self.advance_remote()
        head = rev(self.work1, 'HEAD')
        self.write(self.work1, 'file.txt', 'dirty\n')
        result, out = self.run_sync(self.work1)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(rev(self.work1, 'HEAD'), head)
        self.assertEqual((self.work1 / 'file.txt').read_text(), 'dirty\n')
        self.assertFalse(out.exists())

    def test_no_fetch_pull_uses_stale_base(self):
        self.commit(self.work1, 'local\n', 'local change')
        self.advance_remote()
        head, upstream = rev(self.work1, 'HEAD'), rev(self.work1, 'origin/main')
        result, out = self.run_sync(self.work1, '--no-fetch-pull')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue(out.exists())
        self.assertEqual(rev(self.work1, 'HEAD'), head)
        self.assertEqual(rev(self.work1, 'origin/main'), upstream)


if __name__ == '__main__':
    unittest.main(verbosity=2)
