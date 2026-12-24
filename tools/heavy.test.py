import os as _os, sys as _sys; _sys.path.insert(0, _os.path.dirname(_os.path.abspath(__file__))); import legacy_env  # noqa: E401,E702,F401  legacy environment names, see docs/NAMES.md
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import time
import unittest

SCRIPT = Path(__file__).with_name('heavy.sh').resolve()


def clean_heavy_env(root_dir, slots='2', **overrides):
    env = {k: v for k, v in os.environ.items() if not k.startswith(('MIRA_HEAVY_', 'SYN3H_HEAVY_'))}  # rename-keep
    env.update({'MIRA_HEAVY_ROOT': str(root_dir), 'MIRA_HEAVY_SLOTS': str(slots), **{k: str(v) for k, v in overrides.items()}})
    return env


class HeavyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.env = clean_heavy_env(self.root / 'slots', '2')
    def tearDown(self):
        self.temp.cleanup()
    def run_job(self, code, **kwargs):
        return subprocess.Popen(['sh', str(SCRIPT), 'python3', '-c', code], env=self.env, **kwargs)
    def test_a_job_over_its_time_limit_is_stopped_and_frees_its_slot(self):
        # A hung job held a slot for 84 minutes on 25 November.
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '1', 'MIRA_HEAVY_TIMEOUT_S': '1'}
        started = time.time()
        hung = subprocess.run(['sh', str(SCRIPT), 'python3', '-c', 'import time; time.sleep(60)'], env=env, capture_output=True, text=True, timeout=40)
        self.assertEqual(hung.returncode, 124)
        self.assertLess(time.time() - started, 30)
        self.assertIn('stopped pid', hung.stderr)
        logged = (self.root / 'slots' / 'heavy.log').read_text()
        self.assertIn('time.sleep(60)', logged)
        self.assertIn(f' in {os.getcwd()}:', logged, 'the log names the worktree the job ran in')
        after = subprocess.run(['sh', str(SCRIPT), 'true'], env=env, timeout=20)
        self.assertEqual(after.returncode, 0, 'the slot is free again')

    def test_a_finished_job_leaves_nothing_holding_its_slot(self):
        # 26 November: a bounded job's watchdog, `( sleep 1800; kill $$ ) &`, inherited the slot's
        # lock and pinned the slot for up to 30 minutes after the job ended.
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '1'}
        done = subprocess.run(['sh', str(SCRIPT), 'sh', '-c', '( sleep 60 ) & echo started'], env=env, capture_output=True, text=True, timeout=30)
        self.assertEqual(done.returncode, 0)
        started = time.time()
        after = subprocess.run(['sh', str(SCRIPT), 'true'], env=env, timeout=20)
        self.assertEqual(after.returncode, 0)
        self.assertLess(time.time() - started, 8, 'the slot is free within seconds')

    def test_a_priority_waiter_goes_before_an_older_ordinary_one(self):
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '1'}
        order = self.root / 'order'
        holder = subprocess.Popen(['sh', str(SCRIPT), 'sleep', '3'], env=env)
        time.sleep(0.8)
        ordinary = subprocess.Popen(['sh', str(SCRIPT), 'sh', '-c', f'echo ordinary >> {order}'], env=env)
        time.sleep(0.8)
        priority = subprocess.Popen(['sh', str(SCRIPT), 'sh', '-c', f'echo priority >> {order}'], env={**env, 'MIRA_HEAVY_PRIORITY': '1'})
        for p in (holder, ordinary, priority):
            p.wait(timeout=30)
        self.assertEqual(order.read_text().split(), ['priority', 'ordinary'])

    def test_ordinary_waiters_go_oldest_first(self):
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '1'}
        order = self.root / 'order'
        holder = subprocess.Popen(['sh', str(SCRIPT), 'sleep', '3'], env=env)
        time.sleep(0.8)
        waiters = []
        for name in ('first', 'second', 'third'):
            waiters.append(subprocess.Popen(['sh', str(SCRIPT), 'sh', '-c', f'echo {name} >> {order}'], env=env))
            time.sleep(0.5)
        for p in (holder, *waiters):
            p.wait(timeout=30)
        self.assertEqual(order.read_text().split(), ['first', 'second', 'third'])

    def test_a_release_job_is_never_outranked_by_waiters_the_hold_confines(self):
        # 26 November: release 130 waited 17 minutes with two slots free, ranked behind older
        # waiters that its own hold confined to the one busy shared slot.
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '3', 'MIRA_HEAVY_RUNNING_SLOTS': '1'}
        slots = self.root / 'slots'; slots.mkdir(parents=True, exist_ok=True)
        holder = subprocess.Popen(['sleep', '60'])
        busy = older = None
        try:
            (slots / 'hold').write_text(f'{holder.pid}\nrunning\n')
            busy = subprocess.Popen(['sh', str(SCRIPT), 'sleep', '20'], env=env)  # takes slot 3, the shared one
            time.sleep(1.5)
            older = subprocess.Popen(['sh', str(SCRIPT), 'true'], env=env)  # confined to slot 3: waits
            time.sleep(1.5)
            started = time.time()
            release = subprocess.run(['sh', str(SCRIPT), 'true'], env={**env, 'MIRA_HEAVY_RELEASE': '1'}, timeout=15)
            self.assertEqual(release.returncode, 0)
            self.assertLess(time.time() - started, 5, 'the release takes a free slot at once')
        finally:
            for p in (busy, older):
                if p and p.poll() is None: p.terminate(); p.wait(timeout=10)
            holder.kill(); holder.wait()

    def test_status_does_not_call_a_held_slot_free(self):
        import fcntl
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '1'}
        slots = self.root / 'slots'; slots.mkdir(parents=True, exist_ok=True)
        with open(slots / 'slot-1.lock', 'a+') as held:  # a leftover holding the lock, no owner file
            fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
            (slots / 'waiting-999999').write_text('999999 1700000000 gone\n')  # a dead waiter
            out = subprocess.run(['sh', str(SCRIPT), 'status'], env=env, capture_output=True, text=True, timeout=10)
        self.assertIn('slot 1: held by a leftover of a finished job', out.stdout)
        self.assertFalse((slots / 'waiting-999999').exists(), 'a dead waiter file is removed')

    def test_status_lists_holders_and_waiters_without_taking_a_slot(self):
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '1'}
        holder = subprocess.Popen(['sh', str(SCRIPT), 'python3', '-c', 'import time; time.sleep(30)'], env=env)
        try:
            time.sleep(1.5)
            waiter = subprocess.Popen(['sh', str(SCRIPT), 'python3', '-c', 'print("waiting job")'], env=env)
            time.sleep(1.5)
            out = subprocess.run(['sh', str(SCRIPT), 'status'], env=env, capture_output=True, text=True, timeout=10)
            self.assertEqual(out.returncode, 0)
            self.assertIn('slot 1: pid', out.stdout)
            self.assertIn('time.sleep(30)', out.stdout)
            self.assertIn('waiting: pid', out.stdout)
            self.assertIn('waiting job', out.stdout)
            self.assertIsNone(waiter.poll(), 'status took no slot: the waiter still waits')
        finally:
            for p in (holder, locals().get('waiter')):
                if p and p.poll() is None:
                    p.terminate(); p.wait(timeout=10)

    def test_limits_concurrency_and_preserves_failure(self):
        log = self.root / 'events'
        code = f"import time; p={str(log)!r}; open(p,'a').write('1\\n'); time.sleep(.2); open(p,'a').write('-1\\n')"
        jobs = [self.run_job(code) for _ in range(6)]
        for job in jobs:
            self.assertEqual(job.wait(timeout=12), 0)
        count = maximum = 0
        for event in log.read_text().splitlines():
            count += int(event); maximum = max(maximum, count)
        self.assertEqual(count, 0)
        self.assertLessEqual(maximum, 2)
        self.assertEqual(self.run_job('raise SystemExit(7)').wait(timeout=5), 7)
    def test_hold_waits_for_a_live_release_and_ignores_a_dead_one(self):
        slots = self.root / 'slots'; slots.mkdir(parents=True, exist_ok=True)
        holder = subprocess.Popen(['sleep', '30'])
        try:
            (slots / 'hold').write_text(f'{holder.pid}\n')
            job = self.run_job('pass')
            time.sleep(1.5)
            self.assertIsNone(job.poll(), 'a job started while a live release held the machine')
            released = subprocess.Popen(['sh', str(SCRIPT), 'python3', '-c', 'pass'], env={**self.env, 'MIRA_HEAVY_RELEASE': '1'})
            self.assertEqual(released.wait(timeout=5), 0)
            holder.kill(); holder.wait()
            self.assertEqual(job.wait(timeout=8), 0)
        finally:
            if holder.poll() is None: holder.kill()
        # A hold naming a process that no longer exists holds nothing.
        self.assertEqual(self.run_job('pass').wait(timeout=5), 0)

    def test_a_hold_starts_no_new_job_but_lets_a_running_one_finish(self):
        # release-97, 21 Nov: a release waiting at its load gate holds the machine from that
        # moment. A job already running finishes; no queued job starts until the hold lifts;
        # the release's own jobs (MIRA_HEAVY_RELEASE) are never held.
        slots = self.root / 'slots'; slots.mkdir(parents=True, exist_ok=True)
        log = self.root / 'events'
        mark = lambda name, secs: f"import time; p={str(log)!r}; open(p,'a').write({name!r} + ' start\\n'); time.sleep({secs}); open(p,'a').write({name!r} + ' end\\n')"
        running = self.run_job(mark('running', 1.5))
        deadline = time.time() + 5
        while not (log.exists() and 'running start' in log.read_text()) and time.time() < deadline: time.sleep(.05)
        holder = subprocess.Popen(['sleep', '30'])
        try:
            (slots / 'hold').write_text(f'{holder.pid}\n')
            queued = self.run_job(mark('queued', 0))
            release = subprocess.Popen(['sh', str(SCRIPT), 'python3', '-c', mark('release', 0)], env={**self.env, 'MIRA_HEAVY_RELEASE': '1'})
            self.assertEqual(release.wait(timeout=10), 0)
            self.assertEqual(running.wait(timeout=10), 0)
            time.sleep(2.5)  # several of heavy.py's polls after the running job has gone
            self.assertNotIn('queued start', log.read_text())
            self.assertIsNone(queued.poll())
            holder.kill(); holder.wait()  # the release exits
            self.assertEqual(queued.wait(timeout=10), 0)
            events = log.read_text().splitlines()
            self.assertLess(events.index('running end'), events.index('queued start'))
            self.assertLess(events.index('release end'), events.index('queued start'))
        finally:
            if holder.poll() is None: holder.kill(); holder.wait()

    def test_held_slots_setting_lets_other_jobs_share_one_slot(self):
        self.env['MIRA_HEAVY_HELD_SLOTS'] = '1'
        slots = self.root / 'slots'; slots.mkdir(parents=True, exist_ok=True)
        holder = subprocess.Popen(['sleep', '30'])
        log = self.root / 'events'
        try:
            (slots / 'hold').write_text(f'{holder.pid}\n')
            code = f"import time; p={str(log)!r}; open(p,'a').write('1\\n'); time.sleep(.6); open(p,'a').write('-1\\n')"
            jobs = [self.run_job(code) for _ in range(3)]
            for job in jobs:
                self.assertEqual(job.wait(timeout=12), 0)
            count = maximum = 0
            for event in log.read_text().splitlines():
                count += int(event); maximum = max(maximum, count)
            # Two slots, one held for the release: other jobs still run, one at a time.
            self.assertEqual(maximum, 1)
        finally:
            holder.kill(); holder.wait()

    def test_stale_hold_is_ignored_and_a_release_lifts_its_own(self):
        slots = self.root / 'slots'; slots.mkdir(parents=True, exist_ok=True)
        hold = slots / 'hold'
        # Names a live process (this test) but is over three hours old: a recycled PID.
        hold.write_text(f'{os.getpid()}\n')
        old = time.time() - 4 * 3600
        os.utime(hold, (old, old))
        self.assertEqual(self.run_job('pass').wait(timeout=5), 0)
        # A wrapper whose own PID is in the hold removes it when its command ends.
        code = f"import os; from pathlib import Path; Path({str(hold)!r}).write_text(str(os.getppid()) + '\\n')"
        self.assertEqual(self.run_job(code).wait(timeout=5), 0)
        self.assertFalse(hold.exists())

    def test_child_keeps_lock_after_wrapper_is_killed(self):
        self.env['MIRA_HEAVY_SLOTS'] = '1'
        started = self.root / 'started'
        ended = self.root / 'ended'
        first = self.run_job(f"import time; from pathlib import Path; Path({str(started)!r}).touch(); time.sleep(1.5); Path({str(ended)!r}).touch()")
        deadline = time.monotonic() + 5
        while not started.exists() and time.monotonic() < deadline:
            time.sleep(.02)
        self.assertTrue(started.exists())
        first.kill(); first.wait()
        second = self.run_job(f"from pathlib import Path; assert Path({str(ended)!r}).exists()")
        self.assertEqual(second.wait(timeout=8), 0)

    def test_termination_during_spawn_is_forwarded(self):
        # Deliver TERM after the OS child exists but before Popen returns its handle.
        script = str(SCRIPT.with_suffix('.py'))
        code = f'''
import os, runpy, signal, subprocess, sys
real = subprocess.Popen
def interrupted(*args, **kwargs):
    child = real(*args, **kwargs)
    os.kill(os.getpid(), signal.SIGTERM)
    return child
subprocess.Popen = interrupted
sys.argv = [{script!r}, 'python3', '-c', 'import time; time.sleep(30)']
runpy.run_path({script!r}, run_name='__main__')
'''
        result = subprocess.run(['python3', '-c', code], env=self.env, timeout=5)
        self.assertEqual(result.returncode, 143)
        self.assertEqual(self.run_job('pass').wait(timeout=5), 0)

    def test_term_reaches_command_process_group(self):
        ready = self.root / 'ready'
        stopped = self.root / 'stopped'
        child_code = f"import signal,time; from pathlib import Path; signal.signal(signal.SIGTERM,lambda *_:(Path({str(stopped)!r}).touch(),exit(0))); Path({str(ready)!r}).touch(); time.sleep(30)"
        command = f"import subprocess,time; subprocess.Popen(['python3','-c',{child_code!r}]); time.sleep(30)"
        wrapper = self.run_job(command)
        try:
            deadline = time.monotonic() + 5
            while not ready.exists() and time.monotonic() < deadline:
                time.sleep(.02)
            self.assertTrue(ready.exists())
            wrapper.terminate()
            self.assertEqual(wrapper.wait(timeout=5), 143)
            deadline = time.monotonic() + 3
            while not stopped.exists() and time.monotonic() < deadline:
                time.sleep(.02)
            self.assertTrue(stopped.exists())
        finally:
            if wrapper.poll() is None:
                wrapper.kill(); wrapper.wait()

    def test_fast_lane_runs_typecheck_and_unit_jobs_without_waiting_for_heavy_slots(self):
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '1', 'MIRA_HEAVY_FAST_SLOTS': '2'}
        slots_dir = self.root / 'slots'
        bin_dir = self.root / 'bin'; bin_dir.mkdir()
        for tool in ('tsc', 'vitest', 'npx', 'npm'):
            path = bin_dir / tool
            path.write_text('#!/bin/sh\nexit 0\n')
            path.chmod(0o755)
        mjs_test = self.root / 'sample.test.mjs'
        mjs_test.write_text("import test from 'node:test';\ntest('ok', () => {});\n")
        py_test = self.root / 'sample.test.py'
        py_test.write_text("import unittest\nclass T(unittest.TestCase):\n    def test_ok(self): pass\nunittest.main()\n")
        fast_env = {**env, 'PATH': f'{bin_dir}:{os.environ["PATH"]}'}
        holder = subprocess.Popen(['sh', str(SCRIPT), 'sleep', '20'], env=env)
        forced_heavy = None
        try:
            deadline = time.monotonic() + 5
            while not (slots_dir / 'slot-1.owner').exists() and time.monotonic() < deadline:
                time.sleep(0.05)
            self.assertTrue((slots_dir / 'slot-1.owner').exists())
            commands = [
                (['sh', str(SCRIPT), 'tsc', '--noEmit'], fast_env),
                (['sh', str(SCRIPT), 'npx', 'tsc', '--noEmit'], fast_env),
                (['sh', str(SCRIPT), 'vitest', 'run', 'tests/net/wire.test.ts'], fast_env),
                (['sh', str(SCRIPT), 'npx', 'vitest', 'run', '--maxWorkers', '2', 'tests/net'], fast_env),
                (['sh', str(SCRIPT), 'npm', 'run', 'typecheck'], fast_env),
                (['sh', str(SCRIPT), 'npm', 'run', 'test:tools'], fast_env),
                (['sh', str(SCRIPT), 'node', '--test', str(mjs_test)], fast_env),
                (['sh', str(SCRIPT), 'python3', str(py_test)], fast_env),
                (['sh', str(SCRIPT), 'true'], {**fast_env, 'MIRA_HEAVY_LANE': 'fast'}),
                (['sh', str(SCRIPT), 'true'], {**fast_env, 'MIRA_HEAVY_FAST': '1'}),
            ]
            for cmd, cmd_env in commands:
                started = time.monotonic()
                res = subprocess.run(cmd, env=cmd_env, capture_output=True, text=True, timeout=5)
                self.assertEqual(res.returncode, 0, f'{cmd}: {res.stdout}\n{res.stderr}')
                self.assertLess(time.monotonic() - started, 4, f'{cmd} waited behind busy heavy slot')
                self.assertIsNone(holder.poll())
            forced_heavy = subprocess.Popen(['sh', str(SCRIPT), 'tsc', '--noEmit'], env={**fast_env, 'MIRA_HEAVY_LANE': 'heavy'})
            time.sleep(1.2)
            self.assertIsNone(forced_heavy.poll(), 'explicit heavy lane waits for the busy heavy slot')
            holder.terminate(); holder.wait(timeout=10)
            self.assertEqual(forced_heavy.wait(timeout=8), 0)
        finally:
            for p in (forced_heavy, holder):
                if p and p.poll() is None:
                    p.terminate(); p.wait(timeout=10)

    def test_a_full_suite_takes_a_heavy_slot(self):
        # #832: a bare `npx vitest run` took a fast slot, so two full suites ran at once.
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '1'}
        bin_dir = self.root / 'bin'; bin_dir.mkdir()
        for tool in ('vitest', 'npx', 'npm'):
            (bin_dir / tool).write_text('#!/bin/sh\nexit 0\n'); (bin_dir / tool).chmod(0o755)
        env['PATH'] = f'{bin_dir}:{os.environ["PATH"]}'
        holder = subprocess.Popen(['sh', str(SCRIPT), 'sleep', '30'], env=env)
        suites = []
        try:
            deadline = time.monotonic() + 5
            while not (self.root / 'slots' / 'slot-1.owner').exists() and time.monotonic() < deadline:
                time.sleep(0.05)
            for command in ('npx vitest run', 'vitest run --maxWorkers=2', 'npx vitest run --reporter verbose',
                            'env CI=1 npx vitest run tests/', 'npm test'):
                suites.append((command, subprocess.Popen(['sh', str(SCRIPT), *command.split()], env=env)))
            time.sleep(2.5)
            for command, job in suites:
                self.assertIsNone(job.poll(), f'{command} did not wait for a heavy slot')
            holder.terminate(); holder.wait(timeout=10)
            for command, job in suites:
                self.assertEqual(job.wait(timeout=20), 0, command)
        finally:
            for p in (holder, *(job for _, job in suites)):
                if p.poll() is None:
                    p.terminate(); p.wait(timeout=10)

    def test_fast_lane_limits_concurrency_orders_priority_and_respects_gate_hold(self):
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '1', 'MIRA_HEAVY_FAST_SLOTS': '1'}
        slots_dir = self.root / 'slots'; slots_dir.mkdir(parents=True, exist_ok=True)
        # Bounded fast concurrency.
        conc_log = self.root / 'fast-conc'
        conc_code = f"import time; p={str(conc_log)!r}; open(p,'a').write('1\\n'); time.sleep(.25); open(p,'a').write('-1\\n')"
        jobs = [subprocess.Popen(['sh', str(SCRIPT), 'python3', '-c', conc_code], env={**env, 'MIRA_HEAVY_LANE': 'fast'}) for _ in range(4)]
        for j in jobs:
            self.assertEqual(j.wait(timeout=12), 0)
        count = maximum = 0
        for line in conc_log.read_text().splitlines():
            count += int(line); maximum = max(maximum, count)
        self.assertEqual((count, maximum), (0, 1))
        # Priority ordering inside the fast lane.
        order = self.root / 'fast-order'
        fast_holder = subprocess.Popen(['sh', str(SCRIPT), 'sleep', '3'], env={**env, 'MIRA_HEAVY_LANE': 'fast'})
        time.sleep(0.8)
        ordinary = subprocess.Popen(['sh', str(SCRIPT), 'sh', '-c', f'echo ordinary >> {order}'], env={**env, 'MIRA_HEAVY_LANE': 'fast'})
        time.sleep(0.8)
        priority = subprocess.Popen(['sh', str(SCRIPT), 'sh', '-c', f'echo priority >> {order}'], env={**env, 'MIRA_HEAVY_LANE': 'fast', 'MIRA_HEAVY_PRIORITY': '1'})
        for p in (fast_holder, ordinary, priority):
            p.wait(timeout=30)
        self.assertEqual(order.read_text().split(), ['priority', 'ordinary'])
        # Gate pauses fast jobs; running shares one fast slot even when the shared heavy slot is busy.
        rel_holder = subprocess.Popen(['sleep', '30'])
        heavy_busy = gated_fast = None
        gated_marker = self.root / 'gated-ran'
        try:
            (slots_dir / 'hold').write_text(f'{rel_holder.pid}\ngate\n')
            gated_fast = subprocess.Popen(['sh', str(SCRIPT), 'sh', '-c', f'echo ran > {gated_marker}'], env={**env, 'MIRA_HEAVY_LANE': 'fast'})
            time.sleep(2.2)
            self.assertIsNone(gated_fast.poll(), 'fast lane must wait while release is at gate')
            self.assertFalse(gated_marker.exists())
            (slots_dir / 'hold').write_text(f'{rel_holder.pid}\nrunning\n')
            heavy_busy = subprocess.Popen(['sh', str(SCRIPT), 'sleep', '20'], env=env)
            self.assertEqual(gated_fast.wait(timeout=8), 0)
            self.assertTrue(gated_marker.exists())
            self.assertIsNone(heavy_busy.poll(), 'fast lane finished while the heavy slot stayed busy')
        finally:
            for p in (heavy_busy, gated_fast):
                if p and p.poll() is None:
                    p.terminate(); p.wait(timeout=10)
            if rel_holder.poll() is None:
                rel_holder.kill(); rel_holder.wait()

    def test_status_names_orphaned_children_and_agrees_with_lsof(self):
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '1', 'MIRA_HEAVY_FAST_SLOTS': '1'}
        slots_dir = self.root / 'slots'
        orphan_a = child_b = None
        wrapper_b = f_holder = f_waiter = None

        def wait_dead(pid, timeout=5.0):
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                try:
                    os.kill(pid, 0)
                except ProcessLookupError:
                    return True
                time.sleep(0.05)
            return False

        try:
            # Case A: detached child inherits lock and outlives a normally exited job (owner unlinked).
            orphan_a_file = self.root / 'orphan-a.pid'
            spawn_orphan = (
                'import pathlib, subprocess, sys; '
                'p = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"], '
                'start_new_session=True, close_fds=False); '
                f'pathlib.Path({str(orphan_a_file)!r}).write_text(str(p.pid))'
            )
            done = subprocess.run(['sh', str(SCRIPT), 'python3', '-c', spawn_orphan], env=env, timeout=15)
            self.assertEqual(done.returncode, 0)
            orphan_a = int(orphan_a_file.read_text().strip())
            lsof_a = subprocess.run(['lsof', '-t', str(slots_dir / 'slot-1.lock')], capture_output=True, text=True, timeout=10).stdout.split()
            self.assertIn(str(orphan_a), lsof_a)
            out_a = subprocess.run(['sh', str(SCRIPT), 'status'], env=env, capture_output=True, text=True, timeout=10)
            self.assertEqual(out_a.returncode, 0)
            self.assertIn('slot 1: held by a leftover of a finished job', out_a.stdout)
            self.assertIn(str(orphan_a), out_a.stdout)
            self.assertNotIn('slot 1: free', out_a.stdout)
            os.kill(orphan_a, signal.SIGKILL)
            self.assertTrue(wait_dead(orphan_a))
            orphan_a = None
            out_a2 = subprocess.run(['sh', str(SCRIPT), 'status'], env=env, capture_output=True, text=True, timeout=10)
            self.assertIn('slot 1: free', out_a2.stdout)

            # Case B: killed wrapper leaves stale owner while child still holds lock, then cleans up when child exits.
            child_b_file = self.root / 'orphan-b.pid'
            ready_b = self.root / 'ready-b'
            hold_code = (
                'import os, pathlib, time; '
                f'pathlib.Path({str(child_b_file)!r}).write_text(str(os.getpid())); '
                f'pathlib.Path({str(ready_b)!r}).touch(); '
                'time.sleep(30)'
            )
            wrapper_b = subprocess.Popen(['sh', str(SCRIPT), 'python3', '-c', hold_code], env=env)
            deadline = time.monotonic() + 8
            while not (ready_b.exists() and (slots_dir / 'slot-1.owner').exists()) and time.monotonic() < deadline:
                time.sleep(0.05)
            self.assertTrue(ready_b.exists())
            child_b = int(child_b_file.read_text().strip())
            wrapper_b.kill(); wrapper_b.wait(timeout=5)
            wrapper_b = None
            lsof_b = subprocess.run(['lsof', '-t', str(slots_dir / 'slot-1.lock')], capture_output=True, text=True, timeout=10).stdout.split()
            self.assertIn(str(child_b), lsof_b)
            out_b = subprocess.run(['sh', str(SCRIPT), 'status'], env=env, capture_output=True, text=True, timeout=10)
            self.assertEqual(out_b.returncode, 0)
            self.assertIn('slot 1: held by a leftover of a finished job', out_b.stdout)
            self.assertIn(str(child_b), out_b.stdout)
            self.assertNotIn('slot 1: free', out_b.stdout)
            os.kill(child_b, signal.SIGKILL)
            self.assertTrue(wait_dead(child_b))
            child_b = None
            out_b2 = subprocess.run(['sh', str(SCRIPT), 'status'], env=env, capture_output=True, text=True, timeout=10)
            self.assertIn('slot 1: free', out_b2.stdout)
            self.assertFalse((slots_dir / 'slot-1.owner').exists())

            # Case C: fast lane holder and waiter appear in status.
            f_holder = subprocess.Popen(['sh', str(SCRIPT), 'sleep', '20'], env={**env, 'MIRA_HEAVY_LANE': 'fast'})
            deadline = time.monotonic() + 5
            while not (slots_dir / 'fast-1.owner').exists() and time.monotonic() < deadline:
                time.sleep(0.05)
            self.assertTrue((slots_dir / 'fast-1.owner').exists())
            f_waiter = subprocess.Popen(['sh', str(SCRIPT), 'true'], env={**env, 'MIRA_HEAVY_LANE': 'fast'})
            deadline = time.monotonic() + 5
            while not list(slots_dir.glob('fast-waiting-*')) and time.monotonic() < deadline:
                time.sleep(0.05)
            out_c = subprocess.run(['sh', str(SCRIPT), 'status'], env=env, capture_output=True, text=True, timeout=10)
            self.assertEqual(out_c.returncode, 0)
            self.assertIn('fast 1: pid', out_c.stdout)
            self.assertIn('waiting (fast): pid', out_c.stdout)
        finally:
            for pid in (orphan_a, child_b):
                if pid is not None:
                    try:
                        os.kill(pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
            for p in (f_waiter, f_holder, wrapper_b):
                if p and p.poll() is None:
                    p.terminate(); p.wait(timeout=10)

    def test_suite_passes_when_invoked_from_priority_release_or_fast_lane(self):
        env = {
            **os.environ,
            'MIRA_HEAVY_PRIORITY': '1',
            'SYN3H_HEAVY_PRIORITY': '1',  # rename-keep
            'MIRA_HEAVY_RELEASE': '1',
            'MIRA_HEAVY_LANE': 'fast',
            'MIRA_HEAVY_FAST': '1',
            'MIRA_HEAVY_BYPASS': '1',
        }
        res = subprocess.run(
            ['python3', str(Path(__file__).resolve()), 'HeavyTests.test_a_priority_waiter_goes_before_an_older_ordinary_one'],
            env=env, capture_output=True, text=True, timeout=40,
        )
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)


SHIP = Path(__file__).with_name('ship.sh').resolve()
NOTES_TOOL = Path(__file__).with_name('release-notes.mjs').resolve()
RELEASE = Path(__file__).with_name('release.sh').resolve()


class PhaseTests(unittest.TestCase):
    """The hold's phase (tools/ship.sh writes 'gate', release.sh 'running') decides how many
    other jobs may start: none at the gate, one while running, none for a hold without one."""
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.slots = self.root / 'slots'; self.slots.mkdir()
        self.env = clean_heavy_env(self.slots, '2')
        self.log = self.root / 'events'
    def tearDown(self):
        self.temp.cleanup()
    def job(self, name, secs=0.6):
        code = f"import time; p={str(self.log)!r}; open(p,'a').write({name!r} + ' +\\n'); time.sleep({secs}); open(p,'a').write({name!r} + ' -\\n')"
        return subprocess.Popen(['sh', str(SCRIPT), 'python3', '-c', code], env=self.env)
    def most_at_once(self):
        count = most = 0
        for line in self.log.read_text().splitlines():
            count += 1 if line.endswith('+') else -1; most = max(most, count)
        return most

    def test_gate_starts_nothing_and_running_shares_one_slot(self):
        holder = subprocess.Popen(['sleep', '60'])
        try:
            (self.slots / 'hold').write_text(f'{holder.pid}\ngate\n')
            jobs = [self.job(f'j{i}') for i in range(3)]
            time.sleep(3)
            self.assertFalse(self.log.exists(), 'a job started while the release waits at its gate')
            (self.slots / 'hold').write_text(f'{holder.pid}\nrunning\n')
            for j in jobs: self.assertEqual(j.wait(timeout=20), 0)
            self.assertEqual(self.most_at_once(), 1, 'past the gate, other jobs share one slot')
        finally:
            holder.kill(); holder.wait()

    def quiet_release(self, body):
        # A release as release.sh runs one: its hold names the PID that heavy.sh then keeps.
        path = self.root / 'quiet-release'
        path.write_text(f'#!/bin/sh\npython3 "{SCRIPT.with_suffix(".py")}" phase quiet\n{body}\n'); path.chmod(0o755)
        start = f'printf "%s\\nrunning\\n" $$ > "{self.slots}/hold"; exec sh "{SCRIPT}" "{path}"'
        return subprocess.Popen(['sh', '-c', start], env={**self.env, 'MIRA_HEAVY_RELEASE': '1'}, stdout=subprocess.PIPE, text=True)

    def test_quiet_waits_out_a_running_capture_and_starts_no_other_but_keeps_fast_jobs(self):
        # #832: a WebGPU capture shared the machine with the staging smoke test, which fell to 1.29 fps.
        # Three slots, as on the Mac: with two, the shared slot is the release's own and proves nothing.
        self.env['MIRA_HEAVY_SLOTS'] = '3'
        say = lambda text: f'echo {text} >> {self.log}'
        capture = subprocess.Popen(['sh', str(SCRIPT), 'sh', '-c', f'{say("capture-start")}; sleep 4; {say("capture-end")}'], env=self.env)
        jobs = [capture]
        try:
            deadline = time.time() + 5
            while not self.log.exists() and time.time() < deadline: time.sleep(.05)
            release = self.quiet_release(f'{say("smoke-start")}; sleep 4; {say("smoke-end")}'); jobs.append(release)
            deadline = time.time() + 5
            while 'quiet' not in ((self.slots / 'hold').read_text() if (self.slots / 'hold').exists() else '') and time.time() < deadline: time.sleep(.05)
            self.assertEqual((self.slots / 'hold').read_text().split()[1:], ['quiet'])
            jobs.append(subprocess.Popen(['sh', str(SCRIPT), 'sh', '-c', say('builder-capture')], env=self.env))
            jobs.append(subprocess.Popen(['sh', str(SCRIPT), 'sh', '-c', say('typecheck')], env={**self.env, 'MIRA_HEAVY_LANE': 'fast'}))
            for job in jobs: self.assertEqual(job.wait(timeout=30), 0)
            at = self.log.read_text().split().index
            self.assertLess(at('capture-end'), at('smoke-start'), 'the smoke test started beside a running capture')
            self.assertLess(at('smoke-end'), at('builder-capture'), 'a capture started beside the smoke test')
            self.assertLess(at('typecheck'), at('smoke-end'), 'a fast job was paused by the release')
        finally:
            for job in jobs:
                if job.poll() is None: job.terminate(); job.wait(timeout=10)
                if job.stdout: job.stdout.close()

    def test_quiet_does_not_wait_for_ever_for_a_stuck_job(self):
        self.env['MIRA_HEAVY_QUIET_WAIT_S'] = '1'
        stuck = subprocess.Popen(['sh', str(SCRIPT), 'sleep', '40'], env=self.env)
        try:
            deadline = time.time() + 5
            while not list(self.slots.glob('slot-*.owner')) and time.time() < deadline: time.sleep(.05)
            out, _ = self.quiet_release('echo smoke ran').communicate(timeout=20)
            self.assertIn('smoke ran', out)
            self.assertRegex(out, r'NOT QUIET[^\n]*\n  slot \d: pid \d+, [^\n]*sleep 40')
            self.assertIsNone(stuck.poll(), 'the running job was left alone')
        finally:
            stuck.terminate(); stuck.wait(timeout=10)

    def take_hold_as_release_sh_does(self):
        line = next(l for l in RELEASE.read_text().splitlines() if 'heavy.py hold running' in l)
        return subprocess.run(['sh', '-c', line + '\necho $$'], cwd=RELEASE.parent.parent, env=self.env, capture_output=True, text=True)

    def test_release_sh_holds_the_machine_as_running(self):
        out = self.take_hold_as_release_sh_does()
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual((self.slots / 'hold').read_text().split(), [out.stdout.strip(), 'running'])

    def test_a_second_release_is_refused_and_cannot_change_the_first_ones_phase(self):
        # #832: the second overwrote the first's hold, then each waited out the other and deployed beside it.
        first = self.quiet_release('sleep 30')
        try:
            deadline = time.time() + 10
            while 'quiet' not in ((self.slots / 'hold').read_text() if (self.slots / 'hold').exists() else '') and time.time() < deadline: time.sleep(.05)
            held = (self.slots / 'hold').read_text()
            self.assertEqual(held.split(), [str(first.pid), 'quiet'])
            second = self.take_hold_as_release_sh_does()
            self.assertEqual((second.returncode, second.stdout), (3, ''), 'release.sh went on')
            self.assertIn(f'another release (pid {first.pid})', second.stderr)
            # By hand or from another release: neither ends the first one's quiet.
            other = subprocess.run(['python3', str(SCRIPT.with_suffix('.py')), 'phase', 'running'], env=self.env, capture_output=True, text=True)
            self.assertEqual(other.returncode, 0)
            self.assertIn('left as it is', other.stdout)
            self.assertEqual((self.slots / 'hold').read_text(), held)
        finally:
            first.terminate(); first.wait(timeout=20); first.stdout.close()
        self.assertEqual(self.take_hold_as_release_sh_does().returncode, 0, 'free again once the first has ended')

    def test_ship_is_refused_while_another_release_holds_the_machine(self):
        other = subprocess.Popen(['sleep', '60'])
        try:
            (self.slots / 'hold').write_text(f'{other.pid}\nrunning\n')
            load = self.root / 'load'; load.write_text('1.00')
            self.ship(load, self.fake_release(0)).communicate(timeout=30)
            self.assertIn('another release holds the machine', (self.root / 'mira-ship-7.done').read_text())
            self.assertFalse((self.root / 'release-ran').exists())
            self.assertEqual((self.slots / 'hold').read_text().split()[0], str(other.pid))
        finally:
            other.kill(); other.wait()

    def notes(self, version=None):
        # Release notes for the version ship.sh will compute, in a folder of their own
        # (MIRA_RELEASE_NOTES_DIR), so the check it runs first passes; or for `version`.
        root = self.root / 'notes'
        (root / 'releases').mkdir(parents=True, exist_ok=True); (root / 'player').mkdir(exist_ok=True)
        (root / 'history.tsv').write_text('')
        env = {**self.env, 'MIRA_RELEASE_NOTES_DIR': str(root)}
        version = version or subprocess.run(['node', str(NOTES_TOOL), 'next'], env=env, capture_output=True, text=True, check=True).stdout.strip()
        (root / 'releases' / f'{version}.md').write_text(f'## Mira {version}\n\nDeck.\n\nhttps://mira.cc/?v={version[1:]}\n')
        (root / 'player' / f'{version}.md').write_text('Deck\n\n- First change.\n- Second change.\n')
        return root

    def ship(self, load_file, release, extra=None):
        notes = self.notes() if not (extra or {}).get('MIRA_RELEASE_NOTES_DIR') else None
        bin_dir = self.root / 'bin'; bin_dir.mkdir(exist_ok=True)
        (bin_dir / 'sysctl').write_text(f'#!/bin/sh\necho "{{ $(cat {load_file}) 1.00 1.00 }}"\n'); (bin_dir / 'sysctl').chmod(0o755)
        env = {**self.env, 'PATH': f'{bin_dir}:{os.environ["PATH"]}', 'MIRA_SHIP_GAP_S': '0', 'MIRA_SHIP_DRY': '0',
               'MIRA_GATE_LOAD': '12', 'MIRA_GATE_HOLD_S': '1', 'MIRA_GATE_POLL_S': '1', 'MIRA_GATE_TIMEOUT_S': '60',
               'MIRA_SHIP_RELEASE': str(release), 'MIRA_SHIP_OUT': str(self.root), 'MIRA_SHIP_STABLE': str(self.root / 'stable'),
               **({'MIRA_RELEASE_NOTES_DIR': str(notes)} if notes else {}), **(extra or {})}
        return subprocess.Popen(['sh', str(SHIP), '7', 'test release'], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)

    def fake_release(self, secs):
        # Stands in for release.sh: takes the hold over as 'running', as the real one does.
        path = self.root / 'release'
        path.write_text(f'#!/bin/sh\npython3 "{SCRIPT.with_suffix(".py")}" hold running $$ || exit 3\necho started >> {self.root}/release-ran\nsleep {secs}\n')
        path.chmod(0o755)
        return path

    def test_ship_holds_fully_at_the_gate_then_shares_once_the_release_runs(self):
        load = self.root / 'load'; load.write_text('20.00')
        ship = self.ship(load, self.fake_release(4))
        try:
            deadline = time.time() + 10
            while not (self.slots / 'hold').exists() and time.time() < deadline: time.sleep(.1)
            self.assertEqual((self.slots / 'hold').read_text().split(), [str(ship.pid), 'gate'])
            queued = self.job('builder', 0.2)
            time.sleep(3)
            self.assertFalse(self.log.exists(), 'a builder job started during the gate wait')
            load.write_text('3.00')  # the load falls: the gate passes, release.sh takes over
            self.assertEqual(queued.wait(timeout=20), 0)
            self.assertTrue((self.root / 'release-ran').exists(), 'the builder job started before the release')
            self.assertEqual((self.slots / 'hold').read_text().split()[1], 'running')
            out, _ = ship.communicate(timeout=20)
            self.assertIn('GATE WAIT', out); self.assertIn('GATE PASSED', out)
            self.assertEqual((self.root / 'mira-ship-7.done').read_text().strip(), 'release rc=0')
        finally:
            if ship.poll() is None: ship.kill()

    def test_ship_gives_up_at_the_gate_timeout_and_lifts_its_hold(self):
        load = self.root / 'load'; load.write_text('20.00')
        ship = self.ship(load, self.fake_release(0), {'MIRA_GATE_TIMEOUT_S': '2'})
        out, _ = ship.communicate(timeout=20)
        self.assertIn('gate timeout', (self.root / 'mira-ship-7.done').read_text())
        self.assertFalse((self.root / 'release-ran').exists())
        self.assertFalse((self.slots / 'hold').exists(), 'its own hold is lifted')

    def test_ship_stops_first_when_the_notes_are_for_another_version(self):
        # A train prepared before midnight Pacific ships with the next day's number: notes for
        # another version stop ship.sh before the gap, the dry run, the hold or the release.
        load = self.root / 'load'; load.write_text('1.00')
        notes = self.notes('v27.1.121')
        ship = self.ship(load, self.fake_release(0), {'MIRA_RELEASE_NOTES_DIR': str(notes), 'MIRA_SHIP_GAP_S': '3600'})
        out, _ = ship.communicate(timeout=30)
        self.assertIn('Version: v', out)
        self.assertIn('the release notes are not for', (self.root / 'mira-ship-7.done').read_text())
        self.assertFalse((self.root / 'release-ran').exists())
        self.assertFalse((self.slots / 'hold').exists(), 'nothing was held')


def _run_parallel():
    """Run all isolated test methods concurrently when invoked without CLI filters (#706)."""
    from concurrent.futures import ThreadPoolExecutor
    import io
    loader = unittest.defaultTestLoader
    suite = unittest.TestSuite([loader.loadTestsFromTestCase(HeavyTests), loader.loadTestsFromTestCase(PhaseTests)])
    cases = [t for group in suite for t in group]
    started = time.monotonic()

    def run_one(case):
        buf = io.StringIO()
        res = unittest.TextTestRunner(stream=buf, verbosity=0).run(case)
        return case, res, buf.getvalue()

    failures = []
    errors = []
    dots = []
    with ThreadPoolExecutor(max_workers=min(8, len(cases) or 1)) as pool:
        for case, res, _ in pool.map(run_one, cases):
            if res.errors:
                dots.append('E')
                errors.extend(res.errors)
            elif res.failures:
                dots.append('F')
                failures.extend(res.failures)
            else:
                dots.append('.')

    elapsed = time.monotonic() - started
    out = _sys.stderr
    out.write(''.join(dots) + '\n')
    for label, items in (('ERROR', errors), ('FAIL', failures)):
        for case, tb in items:
            out.write('=' * 70 + '\n')
            out.write(f'{label}: {case}\n')
            out.write('-' * 70 + '\n')
            out.write(tb + '\n')
    out.write('-' * 70 + '\n')
    out.write(f'Ran {len(cases)} tests in {elapsed:.3f}s\n\n')
    if failures or errors:
        parts = []
        if failures: parts.append(f'failures={len(failures)}')
        if errors: parts.append(f'errors={len(errors)}')
        out.write(f'FAILED ({", ".join(parts)})\n')
        out.flush()
        _sys.exit(1)
    out.write('OK\n')
    out.flush()
    _sys.exit(0)


if __name__ == '__main__':
    if len(_sys.argv) == 1 and os.environ.get('MIRA_HEAVY_TEST_SERIAL') != '1':
        _run_parallel()
    else:
        unittest.main()
