"""Unit tests for tools/nexus/nexus-queue.py auto-supersede and non-quiet run concurrency."""
from __future__ import annotations

import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import types
import unittest

QUEUE_SCRIPT = Path(__file__).with_name('nexus-queue.py').resolve()


def load_queue_module(home: Path, extra_env: dict[str, str] | None = None):
    """Load nexus-queue.py in-process with HOME pointed at an isolated temporary directory."""
    old_home = os.environ.get('HOME')
    saved = {}
    env_updates = {'HOME': str(home), 'NEXUS_NIGHT': 'off', **(extra_env or {})}
    for k in ('NEXUS_FAST_SLOTS', 'NEXUS_RUN_SLOTS', 'NEXUS_BUSY_LIMIT', 'NEXUS_LOAD_LIMIT'):
        if k not in env_updates:
            saved[k] = os.environ.get(k)
            os.environ.pop(k, None)
    for k, v in env_updates.items():
        saved[k] = os.environ.get(k)
        os.environ[k] = v
    try:
        spec = importlib.util.spec_from_file_location('nexus_queue_mod', QUEUE_SCRIPT)
        mod = importlib.util.module_from_spec(spec)
        assert spec and spec.loader
        spec.loader.exec_module(mod)
        return mod
    finally:
        for k, prev in saved.items():
            if prev is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = prev
        if old_home is not None:
            os.environ['HOME'] = old_home


class QueueCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix='mira-nq-test-')
        self.addCleanup(self._tmp.cleanup)
        self.home = Path(self._tmp.name)
        self.queue = self.home / 'mira-queue'
        self.waiting = self.queue / 'waiting'
        self.running = self.queue / 'running'
        self.done = self.queue / 'done'
        self.results = self.queue / 'results'
        self.runner = self.home / 'mira-runner'
        self.bin_dir = self.home / 'bin'
        for d in (self.waiting, self.running, self.done, self.results, self.runner, self.bin_dir):
            d.mkdir(parents=True, exist_ok=True)
        # Keep nexus_keep and nexus_space deterministic regardless of host disk headroom.
        (self.queue / 'keep.jsonl').write_text(
            json.dumps({'file': 'x.tgz', 'by': 't', 'sha256': '0', 'size': 1, 'at': 1, 'why': 'test'}) + '\n'
        )
        free_file = self.home / 'free.txt'
        free_file.write_text('200 500\n')
        self.repo = self.home / 'mira'
        subprocess.run(['git', 'init', '-q', str(self.repo)], check=True)
        self.base_env = {
            **os.environ,
            'HOME': str(self.home),
            'PATH': f'{self.bin_dir}:{os.environ["PATH"]}',
            'NEXUS_NIGHT': 'off',
            'NEXUS_LOAD_FOR_TEST': '4',
            'NEXUS_FREE_FOR_TEST': str(free_file),
        }
        for k in ('NEXUS_FAST_SLOTS', 'NEXUS_RUN_SLOTS', 'NEXUS_BUSY_LIMIT', 'NEXUS_LOAD_LIMIT'):
            self.base_env.pop(k, None)

    def git(self, *args: str) -> str:
        r = subprocess.run(
            ['git', '-C', str(self.repo), '-c', 'user.name=t', '-c', 'user.email=t@t', *args],
            capture_output=True,
            text=True,
            check=True,
        )
        return r.stdout.strip()

    def commit(self, msg: str) -> str:
        self.git('commit', '-q', '--allow-empty', '-m', msg)
        return self.git('rev-parse', 'HEAD')

    def set_remote(self, branch: str, sha: str) -> None:
        self.git('update-ref', f'refs/remotes/origin/{branch}', sha)

    def set_local(self, branch: str, sha: str) -> None:
        self.git('update-ref', f'refs/heads/{branch}', sha)

    def q(self, *args: str, env_extra: dict[str, str] | None = None, check: bool = True):
        env = {**self.base_env, **(env_extra or {})}
        return subprocess.run(
            [sys.executable, '-I', str(QUEUE_SCRIPT), *args],
            env=env,
            capture_output=True,
            text=True,
            check=check,
            timeout=30,
        )

    def add(self, *args: str, env_extra: dict[str, str] | None = None) -> tuple[str, str]:
        r = self.q('add', *args, env_extra=env_extra)
        return r.stdout.strip().splitlines()[-1], r.stderr

    def waiting_ids(self) -> set[str]:
        return {p.stem for p in self.waiting.glob('*.json')}

    def read_job(self, folder: Path, jid: str) -> dict:
        return json.loads((folder / f'{jid}.json').read_text())


class AutoSupersedeTests(QueueCase):
    def test_supersedes_older_waiting_suite_run_and_capture_on_same_branch_and_tag(self):
        c1 = self.commit('c1')
        self.set_remote('feat/900-vel', c1)

        s1, _ = self.add('--by', 't1', 'suite', c1)
        r_types1, _ = self.add('--by', 't1', 'run', c1, '900-types', '--', 'npm run typecheck')
        r_unit1, _ = self.add('--by', 't1', 'run', c1, '900-unit', '--', 'npx vitest run tests/a.test.ts')
        cap_v1, _ = self.add('--by', 't1', 'capture', c1, '900-look-v1', '--', 'node tools/snap.mjs --a')
        cap_distinct1, _ = self.add('--by', 't1', 'capture', c1, '900-shot-alpha', '--', 'node tools/same-script.mjs')

        # Backdate s1 so we can verify wait-time inheritance.
        s1_data = self.read_job(self.waiting, s1)
        s1_data['added'] -= 1800
        (self.waiting / f'{s1}.json').write_text(json.dumps(s1_data))

        # A job on a different branch must never be affected.
        b_other = self.commit('other-branch')
        self.set_remote('feat/901-other', b_other)
        other_run, _ = self.add('--by', 't1', 'run', b_other, '900-types', '--', 'npm run typecheck')

        # Advance feat/900-vel to c2.
        self.git('checkout', '-q', c1)
        c2 = self.commit('c2')
        self.set_remote('feat/900-vel', c2)

        s2, err_s = self.add('--by', 't1', 'suite', c2)
        r_types2, _ = self.add('--by', 't1', 'run', c2, '900-types', '--', 'npm run typecheck')
        cap_v2, _ = self.add('--by', 't1', 'capture', c2, '900-look-v2', '--', 'node tools/snap.mjs --b')
        # Distinct name/tag on the same branch + kind must NOT supersede cap_distinct1 even with the same command.
        cap_distinct2, _ = self.add('--by', 't1', 'capture', c2, '900-shot-beta', '--', 'node tools/same-script.mjs')

        self.assertIn(s1, err_s)
        waiting = self.waiting_ids()
        self.assertEqual(waiting, {s2, r_types2, r_unit1, cap_v2, cap_distinct1, cap_distinct2, other_run})

        for old_id in (s1, r_types1, cap_v1):
            done = self.read_job(self.done, old_id)
            self.assertEqual(done['rc'], 'replaced')
            self.assertIn('NEXUS REPLACED', (self.results / f'{old_id}.txt').read_text())

        # Newer suite inherited the older waiting suite's queue timestamp.
        s2_data = self.read_job(self.waiting, s2)
        self.assertLessEqual(abs(s2_data['added'] - s1_data['added']), 1.0)

    def test_never_drops_base_baselines_or_when_adding_base(self):
        c1 = self.commit('c1')
        self.set_remote('feat/902-base', c1)
        base_flag, _ = self.add('--by', 't1', '--base', 'capture', c1, '902-shot', '--', 'node tools/snap.mjs')
        base_named, _ = self.add('--by', 't1', 'capture', c1, '902-before', '--', 'node tools/snap.mjs')

        c2 = self.commit('c2')
        self.set_remote('feat/902-base', c2)
        newer_shot, _ = self.add('--by', 't1', 'capture', c2, '902-shot', '--', 'node tools/snap.mjs')
        newer_named, _ = self.add('--by', 't1', 'capture', c2, '902-before', '--', 'node tools/snap.mjs')

        # Both older baseline jobs must stay untouched in waiting.
        self.assertEqual(self.waiting_ids(), {base_flag, base_named, newer_shot, newer_named})

        # Queueing a new --base job must also never drop an existing waiting job.
        c3 = self.commit('c3')
        self.set_remote('feat/902-base', c3)
        base_new, _ = self.add('--by', 't1', '--base', 'capture', c3, '902-shot', '--', 'node tools/snap.mjs')
        self.assertEqual(self.waiting_ids(), {base_flag, base_named, newer_shot, newer_named, base_new})

    def test_never_drops_running_jobs(self):
        c1 = self.commit('c1')
        self.set_remote('feat/903-run', c1)
        r1, _ = self.add('--by', 't1', 'run', c1, '903-check', '--', 'npm run typecheck')
        # Move r1 into running/ as if the worker already started it.
        os.rename(self.waiting / f'{r1}.json', self.running / f'{r1}.json')

        c2 = self.commit('c2')
        self.set_remote('feat/903-run', c2)
        r2, _ = self.add('--by', 't1', 'run', c2, '903-check', '--', 'npm run typecheck')

        self.assertTrue((self.running / f'{r1}.json').exists())
        self.assertFalse((self.done / f'{r1}.json').exists())
        self.assertEqual(self.waiting_ids(), {r2})

    def test_never_drops_quiet_scheduled_slots(self):
        night_env = {'NEXUS_NIGHT': '0-7'}
        c1 = self.commit('c1')
        self.set_remote('feat/904-quiet', c1)

        night_run, _ = self.add('--by', 't1', '--night', 'run', c1, '904-bench', '--', 'node tools/bench.mjs', env_extra=night_env)
        alone_cap, _ = self.add('--by', 't1', '--alone', 'capture', c1, '904-frame', '--', 'node tools/frame.mjs', env_extra=night_env)
        auto_sweep, _ = self.add(
            '--by', 't1', 'run', c1, '904-sweep', '--limit', '2000', '--', 'node tools/sweep.mjs', env_extra=night_env
        )

        c2 = self.commit('c2')
        self.set_remote('feat/904-quiet', c2)

        new_bench, _ = self.add('--by', 't1', 'run', c2, '904-bench', '--', 'node tools/bench.mjs', env_extra=night_env)
        new_frame, _ = self.add('--by', 't1', 'capture', c2, '904-frame', '--', 'node tools/frame.mjs', env_extra=night_env)
        new_sweep, _ = self.add('--by', 't1', 'run', c2, '904-sweep', '--', 'node tools/sweep.mjs', env_extra=night_env)

        self.assertEqual(self.waiting_ids(), {night_run, alone_cap, auto_sweep, new_bench, new_frame, new_sweep})

    def test_keep_older_opt_out_preserves_older_waiting_jobs(self):
        c1 = self.commit('c1')
        self.set_remote('feat/905-keep', c1)
        old_normal, _ = self.add('--by', 't1', 'run', c1, '905-a', '--', 'npm run typecheck')
        old_protected, _ = self.add('--by', 't1', '--keep-older', 'run', c1, '905-b', '--', 'npm run check:rules')

        c2 = self.commit('c2')
        self.set_remote('feat/905-keep', c2)
        # Opting out on the new add preserves old_normal.
        new_keep, _ = self.add('--by', 't1', '--keep-older', 'run', c2, '905-a', '--', 'npm run typecheck')
        # Opting out on the earlier job preserves old_protected even when the new add omits --keep-older.
        new_plain, _ = self.add('--by', 't1', 'run', c2, '905-b', '--', 'npm run check:rules')

        self.assertEqual(self.waiting_ids(), {old_normal, old_protected, new_keep, new_plain})
        self.assertTrue(self.read_job(self.waiting, old_protected).get('keep_older'))
        self.assertTrue(self.read_job(self.waiting, new_keep).get('keep_older'))

    def test_never_drops_descendant_commit_or_legacy_untyped_waiting_entry(self):
        c1 = self.commit('c1')
        c2 = self.commit('c2')
        # A legacy or minimal waiting JSON lacking 'type' (as in scratch.sh) must never crash add().
        (self.waiting / 'legacy-40.json').write_text(json.dumps({'id': 'legacy-40', 'added': 1, 'needs': [], 'args': ['x', 'y']}))
        # Queue c2 first, then move ref backwards to c1 and queue c1: c2 must not be dropped.
        self.set_remote('feat/906-order', c2)
        j_desc, _ = self.add('--by', 't1', 'suite', c2)
        self.set_remote('feat/906-order', c1)
        j_anc, _ = self.add('--by', 't1', 'suite', c1)
        self.assertEqual(self.waiting_ids(), {'legacy-40', j_desc, j_anc})

    def test_bundled_branch_only_supersedes_same_thread(self):
        c1 = self.commit('c1')
        c2 = self.commit('c2')
        self.set_local('fix/907-bundle', c1)
        b1, _ = self.add('--by', 't1', 'suite', c1)
        self.set_local('fix/907-bundle', c2)
        b2_other, _ = self.add('--by', 't2', 'suite', c2)
        self.assertIn(b1, self.waiting_ids())
        self.assertIn(b2_other, self.waiting_ids())

        # Remove t2's exact-same-commit suite so t1's add does not deduplicate onto b2_other.
        self.q('drop', '--by', 't2', b2_other, 'done')
        b2_same, _ = self.add('--by', 't1', 'suite', c2)
        self.assertNotIn(b1, self.waiting_ids())
        self.assertEqual(self.read_job(self.done, b1)['rc'], 'replaced')
        self.assertIn(b2_same, self.waiting_ids())

    def test_keeps_older_when_commit_missing_and_announces_lost_mark(self):
        c1 = self.commit('c1')
        c2 = self.commit('c2')
        self.set_remote('feat/908-mark', c1)
        marked_id, _ = self.add('--by', 't1', 'run', c1, '908-types', '--', 'npm run typecheck')
        self.q('next', '--by', 'coord', marked_id, 'owner word')
        self.assertTrue(self.read_job(self.waiting, marked_id).get('next'))

        # Missing commit on an older waiting job must NOT be dropped when git cannot compare.
        missing_job = {
            'id': 'ghost-old',
            'kind': 'v2',
            'type': 'run',
            'branch': 'feat/908-mark',
            'issues': ['908'],
            'name': '908-ghost',
            'args': ['deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', '908-ghost', '--', 'npm run typecheck'],
            'added': time.time() - 600,
            'by': 't1',
        }
        (self.waiting / 'ghost-old.json').write_text(json.dumps(missing_job))

        self.set_remote('feat/908-mark', c2)
        newer_marked, err_marked = self.add('--by', 't1', 'run', c2, '908-types', '--', 'npm run typecheck')
        self.assertIn('mark `next` does not go along', err_marked)
        self.assertFalse(self.read_job(self.waiting, newer_marked).get('next', False))
        self.assertEqual(self.read_job(self.done, marked_id)['rc'], 'replaced')

        newer_ghost, _ = self.add('--by', 't1', 'run', c2, '908-ghost', '--', 'npm run typecheck')
        self.assertIn('ghost-old', self.waiting_ids())
        self.assertIn(newer_ghost, self.waiting_ids())


class NonQuietConcurrencyTests(QueueCase):
    def test_defaults_and_room_allow_four_to_six_parallel_runs_with_safety_guards(self):
        mod = load_queue_module(self.home)
        self.assertEqual(mod.MOST['run'], 6)
        self.assertEqual(mod.MOST_LONG_RUN, 4)
        self.assertEqual(mod.FAST_SLOTS, 2)
        self.assertEqual(mod.DEFAULT_MEMORY_GIB, 46)

        box = types.SimpleNamespace(idle=24.0, gpu=0.0)
        # Up to 6 parallel lightweight runs fit when cores and memory allow.
        self.assertEqual(mod.room('run', ['run'] * 5, [], box, memory=48, light=True, long_runs=0), 'yes')
        self.assertEqual(mod.room('run', ['run'] * 6, [], box, memory=48, light=True, long_runs=0), 'enough')
        # Long runs (> 900 s) are capped at 4 so places 5 and 6 stay reserved for lightweight may_be_fast runs.
        self.assertEqual(mod.room('run', ['run'] * 3, [], box, memory=48, light=False, long_runs=3), 'yes')
        self.assertEqual(mod.room('run', ['run'] * 4, [], box, memory=48, light=False, long_runs=4), 'enough')
        self.assertEqual(mod.room('run', ['run'] * 4, [], box, memory=48, light=True, long_runs=4), 'yes')
        self.assertEqual(mod.room('run', ['run'] * 5, [], box, memory=48, light=True, long_runs=4), 'yes')
        self.assertEqual(mod.room('run', ['run'] * 6, [], box, memory=48, light=True, long_runs=4), 'enough')
        # Combined run + fast respects the 6-run ceiling.
        self.assertEqual(mod.room('run', ['run'] * 4 + ['fast'] * 2, [], box, memory=48, light=True, long_runs=4), 'enough')
        # 4 to 6 runs fit alongside captures when memory permits.
        self.assertEqual(mod.room('run', ['capture'] * 2 + ['run'] * 5, [], box, memory=48, light=True, long_runs=0), 'yes')
        # Memory guard remains strictly enforced (2 * 4.6 + 5 * 4 + 4 = 33.2 > 32).
        self.assertEqual(mod.room('run', ['capture'] * 2 + ['run'] * 5, [], box, memory=32, light=True, long_runs=0), 'full')
        # Idle-core guard remains intact (2 + 4 fresh + 1 keep_free = 7 > 6).
        tight_box = types.SimpleNamespace(idle=6.0, gpu=0.0)
        self.assertEqual(mod.room('run', ['run'], ['run', 'run'], tight_box, memory=48, light=True, long_runs=0), 'full')
        # Quiet timing / cost slot blocks all concurrent runs.
        self.assertEqual(mod.room('run', ['cost'], [], box, memory=48, light=True, long_runs=0), 'enough')

        # Shared-machine 75% (24 of 32 cores) busy gate holds the ordinary line intact.
        cores = os.cpu_count()
        busy_box = types.SimpleNamespace(idle=cores * 0.20, gpu=0.0)
        gate_by, _gate_why = mod.holds(busy_box)
        self.assertIn('cores', gate_by)
        clear_box = types.SimpleNamespace(idle=cores * 0.50, gpu=0.0)
        self.assertEqual(mod.holds(clear_box)[0], '')

        # Fast-lane load guard stays capped at 2 under core count, 1 between core count and LOAD_LIMIT, 0 above LOAD_LIMIT.
        self.assertEqual(mod.fast_slots_now(cores), 2)
        self.assertEqual(mod.fast_slots_now(cores + 1), 1)
        self.assertEqual(mod.fast_slots_now(mod.LOAD_LIMIT), 1)
        self.assertEqual(mod.fast_slots_now(mod.LOAD_LIMIT + 1), 0)

    def test_worker_runs_five_to_six_focused_runs_alongside_capture_and_stops_for_quiet_cost(self):
        # Stub iostat with 90% idle and stub runner scripts that log start/end timestamps.
        (self.bin_dir / 'iostat').write_text('#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n5 5 90 1 1 1\\n"\n')
        (self.bin_dir / 'iostat').chmod(0o755)
        events = self.home / 'events.log'
        for kind in ('capture', 'run'):
            script = self.runner / f'nexus-{kind}.sh'
            script.write_text(
                f'#!/bin/bash\n'
                f'echo "{kind} $2 start $(python3 -c "import time; print(time.time())")" >> "{events}"\n'
                f'sleep 5\n'
                f'echo "{kind} $2 end $(python3 -c "import time; print(time.time())")" >> "{events}"\n'
                f'echo "NEXUS CAPTURE DONE $2 rc=0 wall=5s"\n'
            )
            script.chmod(0o755)
        cost_script = self.runner / 'nexus-cost.sh'
        cost_script.write_text(
            f'#!/bin/bash\n'
            f'echo "[alone 00:00:00] nothing else of ours is running, load 4.0"\n'
            f'echo "cost $3 start $(python3 -c "import time; print(time.time())")" >> "{events}"\n'
            f'sleep 1.5\n'
            f'echo "cost $3 end $(python3 -c "import time; print(time.time())")" >> "{events}"\n'
            f'echo "NEXUS COST rc=0 out=/none"\n'
        )
        cost_script.chmod(0o755)

        now = time.time()
        def write_waiting(jid: str, kind: str, age_s: int, name: str):
            args = ['c1', 'c2', name] if kind == 'cost' else ['c1', name, '--', 'npm run typecheck']
            job = {
                'id': jid,
                'kind': 'v2',
                'type': kind,
                'branch': f'feat/{jid}',
                'issues': [],
                'name': name,
                'args': args,
                'added': now - age_s,
            }
            (self.waiting / f'{jid}.json').write_text(json.dumps(job))

        # 1 capture + 6 lightweight focused runs (non-quiet), followed by a quiet cost job and 1 trailing run.
        write_waiting('cap-1', 'capture', 200, 'cap-1')
        for i in range(1, 7):
            write_waiting(f'run-{i}', 'run', 190 - i, f'run-{i}')
        write_waiting('cost-1', 'cost', 50, 'cost-1')
        write_waiting('run-after', 'run', 10, 'run-after')

        worker = subprocess.Popen(
            [sys.executable, '-I', str(QUEUE_SCRIPT), 'work', '--hours', '0.02', '--memory', '48'],
            env=self.base_env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )
        try:
            deadline = time.monotonic() + 30
            expected = {'cap-1', *(f'run-{i}' for i in range(1, 7)), 'cost-1', 'run-after'}
            while time.monotonic() < deadline:
                done = {p.stem for p in self.done.glob('*.json')}
                if expected <= done:
                    break
                time.sleep(0.3)
            self.q('drain', check=False)
            out, _ = worker.communicate(timeout=20)
        finally:
            if worker.poll() is None:
                worker.kill()
                worker.wait(timeout=5)

        done_jobs = {p.stem: json.loads(p.read_text()) for p in self.done.glob('*.json')}
        self.assertEqual(set(done_jobs), expected, f'missing jobs; worker log:\n{out}')
        for jid, j in done_jobs.items():
            self.assertEqual(j['rc'], 0, f'{jid} failed; worker log:\n{out}')

        # Parse intervals from events.log to verify real wall-clock overlap.
        spans: dict[str, list[float]] = {}
        for line in events.read_text().splitlines():
            _kind, name, phase, ts = line.split()
            spans.setdefault(name, [0.0, 0.0])[0 if phase == 'start' else 1] = float(ts)

        run_spans = [spans[f'run-{i}'] for i in range(1, 7)]
        max_parallel_runs = max(
            sum(s <= t < e for s, e in run_spans)
            for s0, _ in run_spans
            for t in (s0 + 0.05,)
        )
        self.assertGreaterEqual(max_parallel_runs, 5, f'expected >=5 parallel runs, got {max_parallel_runs}; spans={spans}')
        self.assertLessEqual(max_parallel_runs, 6)

        # At least 4 focused runs overlapped the running capture.
        cap_s, cap_e = spans['cap-1']
        runs_beside_cap = sum(s < cap_e and e > cap_s for s, e in run_spans)
        self.assertGreaterEqual(runs_beside_cap, 4, f'expected >=4 runs alongside capture; spans={spans}')

        # The quiet cost slot ran alone: no run overlapped it, and run-after started only after cost-1 ended.
        cost_s, cost_e = spans['cost-1']
        for name, (s, e) in spans.items():
            if name == 'cost-1':
                continue
            self.assertTrue(e <= cost_s or s >= cost_e, f'{name} overlapped quiet cost-1: {spans}')
        self.assertGreaterEqual(spans['run-after'][0], cost_e)

    def test_four_long_runs_leave_places_five_and_six_for_two_short_runs(self):
        (self.bin_dir / 'iostat').write_text('#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n5 5 90 1 1 1\\n"\n')
        (self.bin_dir / 'iostat').chmod(0o755)
        events = self.home / 'long-short-events.log'
        run_script = self.runner / 'nexus-run.sh'
        run_script.write_text(
            f'#!/bin/bash\n'
            f'dur=5; case "$2" in short-*) dur=2 ;; esac\n'
            f'echo "$2 start $(python3 -c "import time; print(time.time())")" >> "{events}"\n'
            f'sleep "$dur"\n'
            f'echo "$2 end $(python3 -c "import time; print(time.time())")" >> "{events}"\n'
            f'echo "NEXUS CAPTURE DONE $2 rc=0 wall=${{dur}}s"\n'
        )
        run_script.chmod(0o755)

        now = time.time()
        def write_run(jid: str, age_s: int, limit_s: int | None):
            args = ['c1', jid, *(['--limit', str(limit_s)] if limit_s else []), '--', 'npm run typecheck']
            job = {'id': jid, 'kind': 'v2', 'type': 'run', 'branch': f'feat/{jid}', 'issues': [], 'name': jid, 'args': args, 'added': now - age_s}
            (self.waiting / f'{jid}.json').write_text(json.dumps(job))

        # 5 long runs (> 900 s) older than 2 short runs (<= 900 s): at most 4 long runs run at once,
        # while both short runs immediately take places 5 and 6 instead of waiting behind the 5th long run.
        for i in range(1, 6):
            write_run(f'long-{i}', 300 - i, 1500)
        write_run('short-1', 100, 300)
        write_run('short-2', 99, 300)

        worker = subprocess.Popen(
            [sys.executable, '-I', str(QUEUE_SCRIPT), 'work', '--hours', '0.02', '--memory', '48'],
            env=self.base_env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )
        try:
            deadline = time.monotonic() + 30
            expected = {*(f'long-{i}' for i in range(1, 6)), 'short-1', 'short-2'}
            while time.monotonic() < deadline:
                if expected <= {p.stem for p in self.done.glob('*.json')}:
                    break
                time.sleep(0.3)
            self.q('drain', check=False)
            out, _ = worker.communicate(timeout=20)
        finally:
            if worker.poll() is None:
                worker.kill()
                worker.wait(timeout=5)

        done_jobs = {p.stem: json.loads(p.read_text()) for p in self.done.glob('*.json')}
        self.assertEqual(set(done_jobs), expected, f'missing jobs; worker log:\n{out}')
        self.assertTrue(all(j['rc'] == 0 for j in done_jobs.values()), out)

        spans: dict[str, list[float]] = {}
        for line in events.read_text().splitlines():
            name, phase, ts = line.split()
            spans.setdefault(name, [0.0, 0.0])[0 if phase == 'start' else 1] = float(ts)

        long_spans = [spans[f'long-{i}'] for i in range(1, 6)]
        max_parallel_long = max(
            sum(s <= t < e for s, e in long_spans)
            for s0, _ in long_spans
            for t in (s0 + 0.05,)
        )
        self.assertLessEqual(max_parallel_long, 4, f'long runs exceeded 4: {max_parallel_long}; spans={spans}')
        # Both short runs started while the first 4 long runs were still active (before long-5 could start).
        first_four_end = min(spans[f'long-{i}'][1] for i in range(1, 5))
        self.assertLess(spans['short-1'][0], first_four_end, f'short-1 waited behind long runs: {spans}')
        self.assertLess(spans['short-2'][0], first_four_end, f'short-2 waited behind long runs: {spans}')
        self.assertGreaterEqual(spans['long-5'][0], first_four_end - 0.1, f'long-5 started before a long slot freed: {spans}')


if __name__ == '__main__':
    unittest.main()
