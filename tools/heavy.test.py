import os as _os, sys as _sys; _sys.path.insert(0, _os.path.dirname(_os.path.abspath(__file__))); import legacy_env  # noqa: E401,E702,F401  legacy environment names, see docs/NAMES.md
import json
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


# Ends a hang; it judges nothing. A machine that stalls for 16 s once failed these tests on limits of 5 and
# 10 s (#913), so they wait for the thing itself (a slot taken, a job queued), and a job meant to outlast a
# step sleeps far longer than this.
LIMIT = 120
LONG = '900'


class HeavyCase(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)  # registered first, so it runs after every process has been stopped
        self.root = Path(temp.name)
        self.slots = self.root / 'slots'; self.slots.mkdir()
        self.env = clean_heavy_env(self.slots, '2')

    def start(self, args, env=None, **kwargs):
        """A process in a group of its own, stopped at the end of the test whatever happens in it."""
        process = subprocess.Popen(args, env=env or self.env, start_new_session=True, **kwargs)
        self.addCleanup(self.stop, process)
        return process

    def stop(self, process):
        if process.poll() is None:
            os.killpg(process.pid, signal.SIGTERM)
            process.wait(timeout=LIMIT)
        if process.stdout: process.stdout.close()

    def heavy(self, *args, env=None, **kwargs):
        return self.start(['sh', str(SCRIPT), *args], env, **kwargs)

    def run_job(self, code, **kwargs):
        return self.heavy('python3', '-c', code, **kwargs)

    def until(self, what, happened):
        deadline = time.monotonic() + LIMIT
        while not happened():
            self.assertLess(time.monotonic(), deadline, f'never happened: {what}')
            time.sleep(.05)

    def until_taken(self, slot):
        owner = self.slots / f'{slot}.owner'
        self.until(f'{slot} taken', lambda: owner.exists() and owner.read_text())

    def until_waiting(self, count, pattern='waiting-*'):
        self.until(f'{count} in the queue', lambda: len(list(self.slots.glob(pattern))) >= count)

    def hold_text(self):
        try:
            return (self.slots / 'hold').read_text()
        except FileNotFoundError:
            return ''


class HeavyTests(HeavyCase):
    def test_host_slots_and_release_hold_ignore_session_tmpdir(self):
        scratch = self.root / 'temporary files'
        scratch.mkdir()
        env = {**self.env, 'TMPDIR': str(scratch) + '/'}
        self.assertEqual(self.heavy('true', env=env).wait(timeout=LIMIT), 0)
        self.assertTrue((self.slots / 'slot-1.lock').is_file())
        del env['MIRA_HEAVY_ROOT']
        # Keep the mkdir probe, environment and runpy's interpreter changes out of the
        # other test threads (#1635). Stop before creating the real Host lock directory.
        expected = Path('/tmp/syn3h-heavy-v2')
        probe = '''
import runpy, sys
from pathlib import Path

def observe(path, *args, **kwargs):
    print(path)
    raise SystemExit(0)

Path.mkdir = observe
runpy.run_path(sys.argv[1])
'''
        root = subprocess.check_output([_sys.executable, '-c', probe, str(SCRIPT.with_suffix('.py'))],
                                       env=env, text=True, timeout=LIMIT)
        self.assertEqual(root.strip(), str(expected))
        hold = next(line for line in SHIP.read_text().splitlines() if line.startswith('HOLD_ROOT='))
        result = subprocess.check_output(['sh', '-c', hold + '\necho "$HOLD"'], env=env, text=True, timeout=LIMIT)
        self.assertEqual(result.strip(), str(expected / 'hold'))

    def test_a_job_over_its_time_limit_is_stopped_and_frees_its_slot(self):
        # A hung job held a slot for 84 minutes on 25 November.
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '1', 'MIRA_HEAVY_TIMEOUT_S': '1'}
        hung = subprocess.run(['sh', str(SCRIPT), 'python3', '-c', f'import time; time.sleep({LONG})'], env=env, capture_output=True, text=True, timeout=LIMIT)
        self.assertEqual(hung.returncode, 124)
        self.assertIn('stopped pid', hung.stderr)
        logged = (self.root / 'slots' / 'heavy.log').read_text()
        self.assertIn(f'time.sleep({LONG})', logged)
        self.assertIn(f' in {os.getcwd()}:', logged, 'the log names the worktree the job ran in')
        # The next job has all the time it needs: on a busy machine even `true` can take longer than a second.
        after = subprocess.run(['sh', str(SCRIPT), 'true'], env={**env, 'MIRA_HEAVY_TIMEOUT_S': str(LIMIT)}, timeout=LIMIT)
        self.assertEqual(after.returncode, 0, 'the slot is free again')

    def test_a_job_that_ends_as_its_limit_strikes_is_done_and_not_stopped(self):
        # 27 December 2026, at a load above 40: a job ended while its runner looked at the processes for the last
        # time. macOS refuses a signal to a group that has just ended, and the runner ended with 1 in its place.
        # Here `ps` lets the job go at that very look, and answers once it has ended.
        stub = self.root / 'bin'; stub.mkdir()
        (stub / 'ps').write_text(f'''#!/bin/sh
case "$*" in *time=*) mkdir "{self.root}/first" 2>/dev/null || {{ touch "{self.root}/look"
  until [ -e "{self.root}/ending" ]; do sleep .05; done; sleep 1; }};; esac
exec /bin/ps "$@"
''')
        (stub / 'ps').chmod(0o755)
        job = f'until [ -e "{self.root}/look" ]; do sleep .05; done; touch "{self.root}/ending"; exit 7'
        env = {**self.env, 'MIRA_HEAVY_TIMEOUT_S': '5', 'PATH': f'{stub}:{os.environ["PATH"]}'}
        done = subprocess.run(['sh', str(SCRIPT), 'sh', '-c', job], env=env, capture_output=True, text=True, timeout=LIMIT)
        self.assertTrue((self.root / 'ending').exists(), 'the job ended by itself')
        self.assertEqual(done.returncode, 7, done.stderr)
        self.assertNotIn('stopped pid', done.stderr)

    def test_a_job_is_told_when_it_will_be_stopped(self):
        # The fault: on 24 December 2026 a production tier believed it had 7,200 s while its runner
        # stopped it at 2,700, because nothing told the job the limit that applied (#1103).
        show = 'import os; print(os.environ.get("MIRA_HEAVY_DEADLINE", "none"))'
        before = time.time()
        told = subprocess.run(['sh', str(SCRIPT), 'python3', '-c', show], env={**self.env, 'MIRA_HEAVY_TIMEOUT_S': '600'}, capture_output=True, text=True, timeout=LIMIT)
        self.assertEqual(told.returncode, 0, told.stderr)
        self.assertGreaterEqual(float(told.stdout), before + 599)
        self.assertLessEqual(float(told.stdout), time.time() + 601)
        # An outer wrapper's earlier deadline stands: a longer inner limit must not hide it.
        outer = subprocess.run(['sh', str(SCRIPT), 'python3', '-c', show], env={**self.env, 'MIRA_HEAVY_TIMEOUT_S': '600', 'MIRA_HEAVY_DEADLINE': '1000'}, capture_output=True, text=True, timeout=LIMIT)
        self.assertEqual(outer.stdout.strip(), '1000')

    def test_a_finished_job_leaves_nothing_holding_its_slot(self):
        # 26 November: a bounded job's watchdog, `( sleep 1800; kill $$ ) &`, inherited the slot's
        # lock and pinned the slot for up to 30 minutes after the job ended.
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '1'}
        done = subprocess.run(['sh', str(SCRIPT), 'sh', '-c', f'( sleep {LONG} ) & echo started'], env=env, capture_output=True, text=True, timeout=LIMIT)
        self.assertEqual(done.returncode, 0)
        after = subprocess.run(['sh', str(SCRIPT), 'true'], env=env, timeout=LIMIT)
        self.assertEqual(after.returncode, 0, 'the slot is free long before the watchdog would end')

    def test_a_priority_waiter_goes_before_an_older_ordinary_one(self):
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '1'}
        order = self.root / 'order'
        holder = self.heavy('sleep', LONG, env=env)
        self.until_taken('slot-1')
        ordinary = self.heavy('sh', '-c', f'echo ordinary >> {order}', env=env)
        self.until_waiting(1)
        priority = self.heavy('sh', '-c', f'echo priority >> {order}', env={**env, 'MIRA_HEAVY_PRIORITY': '1'})
        self.until_waiting(2)
        holder.terminate()
        for p in (ordinary, priority):
            p.wait(timeout=LIMIT)
        self.assertEqual(order.read_text().split(), ['priority', 'ordinary'])

    def test_ordinary_waiters_go_oldest_first(self):
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '1'}
        order = self.root / 'order'
        holder = self.heavy('sleep', LONG, env=env)
        self.until_taken('slot-1')
        waiters = []
        for name in ('first', 'second', 'third'):
            waiters.append(self.heavy('sh', '-c', f'echo {name} >> {order}', env=env))
            self.until_waiting(len(waiters))
        holder.terminate()
        for p in waiters:
            p.wait(timeout=LIMIT)
        self.assertEqual(order.read_text().split(), ['first', 'second', 'third'])

    def test_a_release_job_is_never_outranked_by_waiters_the_hold_confines(self):
        # 26 November: release 130 waited 17 minutes with two slots free, ranked behind older
        # waiters that its own hold confined to the one busy shared slot.
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '3', 'MIRA_HEAVY_RUNNING_SLOTS': '1'}
        holder = self.start(['sleep', LONG])
        (self.slots / 'hold').write_text(f'{holder.pid}\nrunning\n')
        busy = self.heavy('sleep', LONG, env=env)  # takes slot 3, the shared one
        self.until_taken('slot-3')
        older = self.heavy('true', env=env)  # confined to slot 3: waits
        self.until_waiting(1)
        release = subprocess.run(['sh', str(SCRIPT), 'true'], env={**env, 'MIRA_HEAVY_RELEASE': '1'}, timeout=LIMIT)
        self.assertEqual(release.returncode, 0)
        self.assertEqual((busy.poll(), older.poll()), (None, None), 'the release took a free slot while the others waited')

    def test_status_does_not_call_a_held_slot_free(self):
        import fcntl
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '1'}
        slots = self.root / 'slots'; slots.mkdir(parents=True, exist_ok=True)
        with open(slots / 'slot-1.lock', 'a+') as held:  # a leftover holding the lock, no owner file
            fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
            (slots / 'waiting-999999').write_text('999999 1700000000 gone\n')  # a dead waiter
            out = subprocess.run(['sh', str(SCRIPT), 'status'], env=env, capture_output=True, text=True, timeout=LIMIT)
        self.assertIn('slot 1: held by a leftover of a finished job', out.stdout)
        self.assertFalse((slots / 'waiting-999999').exists(), 'a dead waiter file is removed')

    def test_status_lists_holders_and_waiters_without_taking_a_slot(self):
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '1'}
        self.heavy('python3', '-c', f'import time; time.sleep({LONG})', env=env)
        self.until_taken('slot-1')
        waiter = self.heavy('python3', '-c', 'print("waiting job")', env=env)
        self.until_waiting(1)
        out = subprocess.run(['sh', str(SCRIPT), 'status'], env=env, capture_output=True, text=True, timeout=LIMIT)
        self.assertEqual(out.returncode, 0)
        self.assertIn('slot 1: pid', out.stdout)
        self.assertIn(f'time.sleep({LONG})', out.stdout)
        self.assertIn('waiting: pid', out.stdout)
        self.assertIn('waiting job', out.stdout)
        self.assertIsNone(waiter.poll(), 'status took no slot: the waiter still waits')

    def test_limits_concurrency_and_preserves_failure(self):
        log = self.root / 'events'
        code = f"import time; p={str(log)!r}; open(p,'a').write('1\\n'); time.sleep(.2); open(p,'a').write('-1\\n')"
        jobs = [self.run_job(code) for _ in range(6)]
        for job in jobs:
            self.assertEqual(job.wait(timeout=LIMIT), 0)
        count = maximum = 0
        for event in log.read_text().splitlines():
            count += int(event); maximum = max(maximum, count)
        self.assertEqual(count, 0)
        self.assertLessEqual(maximum, 2)
        self.assertEqual(self.run_job('raise SystemExit(7)').wait(timeout=LIMIT), 7)
    def test_hold_waits_for_a_live_release_and_ignores_a_dead_one(self):
        holder = self.start(['sleep', LONG])
        (self.slots / 'hold').write_text(f'{holder.pid}\n')
        job = self.run_job('pass')
        self.until_waiting(1)
        time.sleep(1.5)
        self.assertIsNone(job.poll(), 'a job started while a live release held the machine')
        released = self.run_job('pass', env={**self.env, 'MIRA_HEAVY_RELEASE': '1'})
        self.assertEqual(released.wait(timeout=LIMIT), 0)
        holder.kill(); holder.wait()
        self.assertEqual(job.wait(timeout=LIMIT), 0)
        # A hold naming a process that no longer exists holds nothing.
        self.assertEqual(self.run_job('pass').wait(timeout=LIMIT), 0)

    def test_a_hold_starts_no_new_job_but_lets_a_running_one_finish(self):
        # release-97, 21 Nov: a release waiting at its load gate holds the machine from that
        # moment. A job already running finishes; no queued job starts until the hold lifts;
        # the release's own jobs (MIRA_HEAVY_RELEASE) are never held.
        log = self.root / 'events'
        mark = lambda name, secs: f"import time; p={str(log)!r}; open(p,'a').write({name!r} + ' start\\n'); time.sleep({secs}); open(p,'a').write({name!r} + ' end\\n')"
        running = self.run_job(mark('running', 1.5))
        self.until('the first job running', lambda: log.exists() and 'running start' in log.read_text())
        holder = self.start(['sleep', LONG])
        (self.slots / 'hold').write_text(f'{holder.pid}\n')
        queued = self.run_job(mark('queued', 0))
        release = self.run_job(mark('release', 0), env={**self.env, 'MIRA_HEAVY_RELEASE': '1'})
        self.assertEqual(release.wait(timeout=LIMIT), 0)
        self.assertEqual(running.wait(timeout=LIMIT), 0)
        self.until_waiting(1)
        time.sleep(2.5)  # several of heavy.py's polls after the running job has gone
        self.assertNotIn('queued start', log.read_text())
        self.assertIsNone(queued.poll())
        holder.kill(); holder.wait()  # the release exits
        self.assertEqual(queued.wait(timeout=LIMIT), 0)
        events = log.read_text().splitlines()
        self.assertLess(events.index('running end'), events.index('queued start'))
        self.assertLess(events.index('release end'), events.index('queued start'))

    def test_held_slots_setting_lets_other_jobs_share_one_slot(self):
        self.env['MIRA_HEAVY_HELD_SLOTS'] = '1'
        holder = self.start(['sleep', LONG])
        log = self.root / 'events'
        (self.slots / 'hold').write_text(f'{holder.pid}\n')
        code = f"import time; p={str(log)!r}; open(p,'a').write('1\\n'); time.sleep(.6); open(p,'a').write('-1\\n')"
        jobs = [self.run_job(code) for _ in range(3)]
        for job in jobs:
            self.assertEqual(job.wait(timeout=LIMIT), 0)
        count = maximum = 0
        for event in log.read_text().splitlines():
            count += int(event); maximum = max(maximum, count)
        # Two slots, one held for the release: other jobs still run, one at a time.
        self.assertEqual(maximum, 1)

    def test_stale_hold_is_ignored_and_a_release_lifts_its_own(self):
        hold = self.slots / 'hold'
        # Names a live process (this test) but is over three hours old: a recycled PID.
        hold.write_text(f'{os.getpid()}\n')
        old = time.time() - 4 * 3600
        os.utime(hold, (old, old))
        self.assertEqual(self.run_job('pass').wait(timeout=LIMIT), 0)
        # A wrapper whose own PID is in the hold removes it when its command ends.
        code = f"import os; from pathlib import Path; Path({str(hold)!r}).write_text(str(os.getppid()) + '\\n')"
        self.assertEqual(self.run_job(code).wait(timeout=LIMIT), 0)
        self.assertFalse(hold.exists())

    def test_child_keeps_lock_after_wrapper_is_killed(self):
        self.env['MIRA_HEAVY_SLOTS'] = '1'
        started = self.root / 'started'
        ended = self.root / 'ended'
        first = self.run_job(f"import time; from pathlib import Path; Path({str(started)!r}).touch(); time.sleep(1.5); Path({str(ended)!r}).touch()")
        self.until('the first job running', started.exists)
        first.kill(); first.wait()
        second = self.run_job(f"from pathlib import Path; assert Path({str(ended)!r}).exists()")
        self.assertEqual(second.wait(timeout=LIMIT), 0)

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
sys.argv = [{script!r}, 'python3', '-c', 'import time; time.sleep({LONG})']
runpy.run_path({script!r}, run_name='__main__')
'''
        result = subprocess.run(['python3', '-c', code], env=self.env, timeout=LIMIT)
        self.assertEqual(result.returncode, 143)
        self.assertEqual(self.run_job('pass').wait(timeout=LIMIT), 0)

    def test_a_refused_signal_is_said_only_when_the_job_lives(self):
        # macOS refuses a signal to a job that has just ended. To one that lives it is a real refusal: the
        # runner says so and stays with the job. Both ways the job's own exit code comes through.
        script = str(SCRIPT.with_suffix('.py'))
        for ended in (True, False):
            waits, go, said = (self.root / f'{name}-{ended}' for name in ('waits', 'go', 'said'))
            code = f'''
import os, runpy, subprocess, sys, time
from pathlib import Path
real, wait = os.killpg, subprocess.Popen.wait
def waiting(self, timeout=None):  # from here on the runner does nothing but wait for its job
    if self.args[0] == 'nice':
        Path({str(waits)!r}).touch()
    return wait(self, timeout)
subprocess.Popen.wait = waiting
def refuse(group, sig):
    os.killpg = real
    if {ended}:
        Path({str(go)!r}).touch()
        end = time.monotonic() + {LIMIT / 2}
        while time.monotonic() < end and not subprocess.run(['ps', '-o', 'state=', '-p', str(group)], capture_output=True, text=True).stdout.startswith('Z'):
            time.sleep(.05)
    raise PermissionError(1, 'Operation not permitted')
os.killpg = refuse
sys.argv = [{script!r}, 'sh', '-c', 'while [ -d "{self.root}" ] && [ ! -e "{go}" ]; do sleep .05; done; exit 5']
runpy.run_path({script!r}, run_name='__main__')
'''
            with self.subTest(ended=ended), open(said, 'w') as err:
                wrapper = self.start(['python3', '-c', code], stderr=err)
                self.until('the runner waiting for its job', waits.exists)
                wrapper.terminate()
                if not ended:
                    self.until('the refusal said', lambda: 'did not reach pid' in said.read_text())
                    self.assertIsNone(wrapper.poll(), 'the runner stays with its job')
                    go.touch()
                self.assertEqual(wrapper.wait(timeout=LIMIT), 5, said.read_text())
                self.assertEqual('did not reach pid' in said.read_text(), not ended)

    def test_term_reaches_command_process_group(self):
        ready = self.root / 'ready'
        stopped = self.root / 'stopped'
        child_code = f"import signal,time; from pathlib import Path; signal.signal(signal.SIGTERM,lambda *_:(Path({str(stopped)!r}).touch(),exit(0))); Path({str(ready)!r}).touch(); time.sleep({LONG})"
        command = f"import subprocess,time; subprocess.Popen(['python3','-c',{child_code!r}]); time.sleep({LONG})"
        wrapper = self.run_job(command)
        self.until('the grandchild running', ready.exists)
        wrapper.terminate()
        self.assertEqual(wrapper.wait(timeout=LIMIT), 143)
        self.until('the grandchild told to stop', stopped.exists)

    def test_fast_lane_runs_typecheck_and_unit_jobs_without_waiting_for_heavy_slots(self):
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '1', 'MIRA_HEAVY_FAST_SLOTS': '2'}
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
        holder = self.heavy('sleep', LONG, env=env)
        self.until_taken('slot-1')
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
            res = subprocess.run(cmd, env=cmd_env, capture_output=True, text=True, timeout=LIMIT)
            self.assertEqual(res.returncode, 0, f'{cmd}: {res.stdout}\n{res.stderr}')
            self.assertIsNone(holder.poll(), f'{cmd} waited behind the busy heavy slot')
        forced_heavy = self.heavy('tsc', '--noEmit', env={**fast_env, 'MIRA_HEAVY_LANE': 'heavy'})
        self.until_waiting(1)
        time.sleep(1.2)
        self.assertIsNone(forced_heavy.poll(), 'explicit heavy lane waits for the busy heavy slot')
        holder.terminate()
        self.assertEqual(forced_heavy.wait(timeout=LIMIT), 0)

    def test_a_full_suite_is_refused_whatever_reason_it_names(self):
        # #832: a bare `npx vitest run` took a fast slot, so two full suites ran at once. None runs here since #1050,
        # and no name in MIRA_HEAVY_NEEDS_MAC is one for a suite.
        bin_dir = self.root / 'bin'; bin_dir.mkdir()
        for tool in ('vitest', 'npx', 'npm'):
            (bin_dir / tool).write_text('#!/bin/sh\necho ran\n'); (bin_dir / tool).chmod(0o755)
        for command, name in (('npx vitest run', 'pixel'), ('vitest run --maxWorkers=2', 'shader-probe'), ('npx vitest run --reporter verbose', 'owner-preview'),
                              ('env CI=1 npx vitest run tests/', 'pixel'), ('npm test', 'shader-probe')):
            env = {**self.env, 'MIRA_HEAVY_NEEDS_MAC': name, 'PATH': f'{bin_dir}:{os.environ["PATH"]}'}
            out = subprocess.run(['sh', str(SCRIPT), *command.split()], env=env, capture_output=True, text=True, timeout=LIMIT)
            self.assertEqual((out.returncode, out.stdout), (2, ''), command)
            self.assertIn(f'MIRA_HEAVY_NEEDS_MAC={name} does not cover a full unit suite', out.stderr, command)

    def test_what_nexus_runs_is_refused_here_with_the_line_to_queue_it(self):
        # #1050: suites, builds and captures on the Host made the owner's answers take 10 to 30 seconds.
        bin_dir = self.root / 'bin'; bin_dir.mkdir()
        for tool in ('vitest', 'npx', 'npm', 'vite', 'node', 'tsx'):
            (bin_dir / tool).write_text('#!/bin/sh\necho ran-$0\n'); (bin_dir / tool).chmod(0o755)
        capture = self.root / 'shots.mjs'; capture.write_text("import { chromium } from 'playwright-core'\n")
        report = self.root / 'report.mjs'; report.write_text("console.log('no browser')\n")
        phone = self.root / 'device.mjs'; phone.write_text("import { chromium } from 'playwright-core'\nexecFileSync('adb', ['forward', 'tcp:9222', 'localabstract:chrome_devtools_remote'])\n")
        env = {**self.env, 'PATH': f'{bin_dir}:{os.environ["PATH"]}'}
        run = lambda command, **extra: subprocess.run(['sh', str(SCRIPT), *command], env={**env, **extra}, capture_output=True, text=True, timeout=LIMIT)
        for command, line in (
                (['npx', 'vitest', 'run'], 'nexus-queue.py add suite '),
                (['npm', 'test'], 'nexus-queue.py add suite '),
                (['env', 'CI=1', 'vitest', 'run', 'tests/'], 'nexus-queue.py add suite '),
                (['npm', 'run', 'build'], 'nexus-queue.py add run '),
                (['npx', 'vite', 'build'], 'nexus-queue.py add run '),
                (['npx', 'tsx', 'tools/cave-drive-report.ts'], "cave-drive-report --limit 1200 -- 'bash "),
                (['node', str(capture), '--out', '/tmp/x'], 'nexus-queue.py add capture ')):
            out = run(command)
            self.assertEqual(out.returncode, 2, f'{command}: {out.stdout}{out.stderr}')
            self.assertIn('refused', out.stderr, command)
            self.assertIn(line, out.stderr, command)
            self.assertNotIn('ran-', out.stdout, command)
        self.assertIn(f"-- 'node {capture} --out /tmp/x'", run(['node', str(capture), '--out', '/tmp/x']).stderr)
        # What may run here still does: named tests, a typecheck, a script that opens no browser, a preview's
        # dev server, and a script that drives the phone over USB.
        for command in (['npx', 'vitest', 'run', 'tests/net/wire.test.ts'], ['npm', 'run', 'typecheck'], ['node', str(report)],
                        ['npx', 'vite', '--host', '127.0.0.1', '--port', '5183'], ['node', str(phone)]):
            out = run(command)
            self.assertEqual(out.returncode, 0, f'{command}: {out.stderr}')
            self.assertIn('ran-', out.stdout, command)
        # Work that needs this machine names itself, and a release's own checks are let through.
        self.assertEqual(run(['node', str(capture)], MIRA_HEAVY_NEEDS_MAC='shader-probe').returncode, 0)
        self.assertIn('MIRA_HEAVY_NEEDS_MAC=shader-probe', (self.slots / 'heavy.log').read_text())
        self.assertEqual(run(['node', str(capture)], MIRA_HEAVY_RELEASE='1', PASEO_AGENT_ID='agent-7').returncode, 0)
        self.assertRegex((self.slots / 'heavy.log').read_text(), r"runs a browser capture here as a release's, by agent agent-7: node .*shots.mjs")
        # A name is good for its own kind of job only: a full suite once ran here as `pixel`.
        for name, command, code in (('pixel', ['npx', 'vitest', 'run'], 2), ('pixel', ['npm', 'run', 'build'], 0), ('pixel', ['sh', '-c', 'npm run build && npx vitest run'], 2),
                                    ('shader-probe', ['npm', 'run', 'build'], 2), ('owner-preview', ['node', str(capture)], 2)):
            out = run(command, MIRA_HEAVY_NEEDS_MAC=name)
            self.assertEqual(out.returncode, code, f'{name} {command}: {out.stderr}')
            self.assertEqual(f'MIRA_HEAVY_NEEDS_MAC={name} does not cover' in out.stderr, code == 2, out.stderr)
        unnamed = run(['node', str(capture)], MIRA_HEAVY_NEEDS_MAC='1')
        self.assertEqual(unnamed.returncode, 2)
        self.assertIn("MIRA_HEAVY_NEEDS_MAC='1' is not one of them", unnamed.stderr)

    def test_a_wrapper_a_script_or_npm_does_not_hide_what_nexus_runs(self):
        # The bug: a full suite or a build reached the Host behind `timeout`, `nice`, `npm run test`, `bash -c`, a
        # shell script or `node node_modules/vitest/vitest.mjs`, because only the first word was looked at (#1050).
        bin_dir = self.root / 'bin'; bin_dir.mkdir()
        for tool in ('vitest', 'npx', 'npm', 'vite', 'node', 'tsx', 'tsc', 'timeout', 'caffeinate'):
            (bin_dir / tool).write_text('#!/bin/sh\necho ran-$0\n'); (bin_dir / tool).chmod(0o755)
        (self.root / 'package.json').write_text(json.dumps({'scripts': {
            'dev': 'vite', 'build': 'tsc --noEmit && vite build', 'typecheck': 'tsc --noEmit', 'test:tools': 'node tools/run-tool-tests.mjs',
            'test': 'vitest run && npm run test:tools', 'check': 'npm run typecheck && npm test', 'prepublish': 'vite build', 'publish': 'echo'}}))
        def script(name, text):
            path = self.root / name; path.write_text(text); path.chmod(0o755)
            return f'./{name}'
        script('shots.mjs', "import { chromium } from 'playwright-core'\n")
        script('suite.sh', '#!/bin/bash\nset -euo pipefail\n# all of it\ncd "$(dirname "$0")"\nif true; then\n  CI=1 npx vitest run 2>&1 | tail -5\nfi\n')
        script('outer.sh', '#!/bin/sh\nfor i in 1 2; do ./suite.sh; done\n')
        script('shoot.sh', '#!/bin/bash\nHERE="$(cd "$(dirname "$0")" && pwd)"\nnode "$HERE/shots.mjs" --out /tmp/x\n')
        script('named.sh', '#!/bin/bash\n# npm test would be the full suite, and npx vite build a build\necho "not: npm test"\n'
                           "cat <<'NOTE' > /dev/null\nnpm test\nNOTE\nnpx vitest run tests/a.test.ts 2>&1\nnpx tsc --noEmit && npm run typecheck\n")
        env = {**self.env, 'PATH': f'{bin_dir}:{os.environ["PATH"]}'}
        def run(command, **extra):
            return subprocess.run(['sh', str(SCRIPT), *command], cwd=self.root, env={**env, **extra}, capture_output=True, text=True, timeout=LIMIT)
        refused = {
            'a full unit suite': (
                ['npm', 'run', 'test'], ['npm', 'run', 'test', '--', 'tests/a.test.ts'], ['npm', 'run', 'check'], ['npm', 'exec', 'vitest', 'run'],
                ['timeout', '900', 'npx', 'vitest', 'run'], ['timeout', '-k', '5', '900', 'nice', '-n', '5', 'npm', 'test'], ['env', '-S', 'CI=1 vitest run'],
                ['caffeinate', '-i', 'nohup', 'npx', 'vitest@4', 'run'], ['node', 'node_modules/vitest/vitest.mjs', 'run'], ['node_modules/.bin/vitest', 'run'],
                ['npx', '-c', 'vitest run'], ['bash', '-lc', 'cd /tmp && CI=1 npx vitest run | tail -5'], ['bash', '-euo', 'pipefail', '-c', 'npx vitest run "$@"'],
                ['sh', 'suite.sh'], ['./outer.sh'], ['zsh', '-c', 'echo "$(npx vitest run)"']),
            'a build': (['timeout', '600', 'npm', 'run', 'build'], ['npm', 'run', 'publish'], ['node', 'node_modules/vite/bin/vite.js', 'build'], ['sh', '-c', 'npm run build; echo done']),
            'a browser capture': (['nice', 'node', 'shots.mjs'], ['./shoot.sh'], ['node', 'node_modules/playwright-core/cli.js', 'screenshot']),
        }
        for what, commands in refused.items():
            for command in commands:
                out = run(command)
                self.assertEqual(out.returncode, 2, f'{command}: {out.stdout}{out.stderr}')
                self.assertIn(f'refused: {what}', out.stderr, command)
                self.assertNotIn('ran-', out.stdout, command)
        self.assertIn('(it runs `vitest run`)', run(['./outer.sh']).stderr)
        self.assertEqual(run(['npm', 'test'], MIRA_HEAVY_BYPASS='1').returncode, 2, 'a bypass takes no slot, and still runs no suite here')
        for command in (['timeout', '60', 'npx', 'vitest', 'run', 'tests/a.test.ts'], ['bash', 'named.sh'], ['bash', '-c', 'npx tsc --noEmit && npx vitest run tests/a.test.ts 2>&1'],
                        ['npm', 'run', 'dev'], ['npm', 'run', 'typecheck'], ['npm', 'run', 'test:tools'], ['node', '--test', 'shots.mjs'], ['sh', '-c', 'command -v vitest']):
            out = run(command)
            self.assertEqual(out.returncode, 0, f'{command}: {out.stderr}')

    def test_a_capture_is_found_one_step_away_and_behind_a_cd(self):
        # The bug: lobby-captures.mjs, cinema-batch.mjs and week.mjs only start or import the script that opens the
        # browser, and `bash -c 'cd <worktree> && node shots.mjs'` was looked up in the wrong folder, so all of them ran
        # on the Host (#1050).
        bin_dir = self.root / 'bin'; bin_dir.mkdir()
        for tool in ('vitest', 'npx', 'npm', 'node'):
            (bin_dir / tool).write_text('#!/bin/sh\necho ran-$0\n'); (bin_dir / tool).chmod(0o755)
        tree = self.root / 'tree'; tools = tree / 'tools'; (tools / 'lib').mkdir(parents=True); (tree / 'tests').mkdir()
        subprocess.run('git init -q . && git -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m x', shell=True, cwd=tree, check=True)
        head = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=tree, capture_output=True, text=True).stdout.strip()
        (tree / 'package.json').write_text(json.dumps({'scripts': {'build': 'vite build'}}))
        for name, text in {
                'tools/shots.mjs': "import { chromium } from 'playwright-core'\n",
                'tools/starts.mjs': "spawn(process.execPath, [join(here, 'shots.mjs'), ...args])\n",
                'tools/starts-from-root.mjs': "for (const script of ['tools/shots.mjs']) spawn(process.execPath, [script])\n",
                'tools/imports.mjs': "import { still } from './lib/still.mjs'\n", 'tools/lib/still.mjs': "const { chromium } = await import('playwright-core')\n",
                'tools/runs.mjs': 'spawn(process.execPath, process.argv.slice(2))\n',
                'tools/names.mjs': "// the pictures come from 'shots.mjs'\n * see 'shots.mjs'\nconsole.log('reads a list')\n",
                'tools/shots.test.mjs': "import { plan } from './shots.mjs'\n",
                'tools/phone.mjs': "import './shots.mjs'\nexecFileSync('adb', ['devices'])\n"}.items():
            (tree / name).write_text(text)
        env = {**self.env, 'PATH': f'{bin_dir}:{os.environ["PATH"]}'}
        def run(command, cwd=tree):
            return subprocess.run(['sh', str(SCRIPT), *command], cwd=cwd, env=env, capture_output=True, text=True, timeout=LIMIT)
        for command in (['node', 'tools/starts.mjs'], ['node', 'tools/starts-from-root.mjs'], ['node', 'tools/imports.mjs'], ['node', 'tools/runs.mjs', 'tools/shots.mjs']):
            out = run(command)
            self.assertEqual((out.returncode, 'a browser capture' in out.stderr), (2, True), f'{command}: {out.stdout}{out.stderr}')
        for text, line in ((f'cd {tree} && node tools/shots.mjs --out x', f"add capture {head} <name> -- 'node tools/shots.mjs --out x'"), (f'cd "{tree}/tools"; node starts.mjs', 'add capture '),
                           (f'cd {tree} && npm run build', f'add run {head} build-'), (f'cd {tree} && npx vitest run', f'add suite {head}')):
            out = run(['bash', '-c', text], cwd=self.root)
            self.assertEqual(out.returncode, 2, f'{text}: {out.stdout}{out.stderr}')
            self.assertIn(line, out.stderr, 'the line names the commit of the folder it runs in')
        for command in (['node', 'tools/names.mjs'], ['node', 'tools/shots.test.mjs'], ['node', 'tools/runs.mjs', 'tools/shots.test.mjs'], ['node', 'tools/phone.mjs'],
                        ['bash', '-c', f'cd {tree} && npx vitest run tests/a.test.ts']):
            out = run(command)
            self.assertEqual(out.returncode, 0, f'{command}: {out.stderr}')
        # A filter that every test file's path holds, and a pattern the shell filled in with all of them, name nothing.
        for n in range(101):
            (tree / f'tests/t{n}.test.ts').write_text('')
        for command in (['npx', 'vitest', 'run', 'test'], ['npx', 'vitest', 'run', '.test.ts'], ['sh', '-c', 'exec sh "$0" npx vitest run tests/*.test.ts', str(SCRIPT)]):
            self.assertIn('a full unit suite', run(command).stderr, command)
        self.assertEqual(run(['npx', 'vitest', 'run', 'tests/t1.test.ts', 'tests/net']).returncode, 0)
        # A pattern behind a `cd` was looked up in the folder the command was given in, found nothing there and was
        # refused as a full suite. One that matches no file anywhere runs no test, and Vitest says so.
        (tree / 'tests/net').mkdir(); (tree / 'tests/net/wire.test.ts').write_text('')
        for pattern, code in (('tests/net/*.test.ts', 0), ('tests/nowhere/*.test.ts', 0), ('tests/*.test.ts', 2), ('tests/*/none*/*.test.ts', 0), ('tests/*/*/*.test.ts', 2),
                              ('tests/*', 2), ('tests/n*', 0)):  # a folder stands for the files in it
            out = run(['bash', '-c', f'cd {tree} && npx vitest run {pattern}'], cwd=self.root)
            self.assertEqual(out.returncode, code, f'{pattern}: {out.stderr}')
        # Safari's engine crashes on Nexus, so the line it prints sends such a capture to the M5.
        (tree / 'tools/ipad.mjs').write_text("import { webkit } from 'playwright-core'\n")
        self.assertIn('nexus-queue.py add --away capture ', run(['node', 'tools/ipad.mjs']).stderr)
        # A phone's user agent in Chrome names that engine too, and so do CSS properties.
        (tree / 'tools/android.mjs').write_text("import { chromium } from 'playwright-core'\nconst agent = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140 Mobile Safari/537.36'\nstyle.webkitBackdropFilter ??= style['-webkit-mask']\n")
        for script in ('tools/shots.mjs', 'tools/android.mjs'):
            out = run(['node', script]).stderr
            self.assertIn('nexus-queue.py add capture ', out)

    def test_a_check_on_another_node_is_refused_with_the_way_to_get_the_right_one(self):
        # The bug: a login shell found Node 26 and a plain one 24, so two builders could see two results (#1050).
        home = self.root / 'home'; bins = {}
        for version in ('v26.9.0', 'v24.14.1', 'v24.9.0'):
            folder = home / '.nvm/versions/node' / version / 'bin'; folder.mkdir(parents=True); bins[version] = folder
            (folder / 'node').write_text(f'#!/bin/sh\n[ "$1" = -v ] && echo {version} || echo ran\n'); (folder / 'node').chmod(0o755)
            (folder / 'npx').write_text('#!/bin/sh\necho ran\n'); (folder / 'npx').chmod(0o755)
        def run(version, command, **extra):
            return subprocess.run(['sh', str(SCRIPT), *command], env={**self.env, 'HOME': str(home), 'PATH': f'{bins[version]}:{os.environ["PATH"]}', **extra}, capture_output=True, text=True, timeout=LIMIT)
        wrong = run('v26.9.0', ['npx', 'vitest', 'run', 'tests/a.test.ts'])
        self.assertEqual((wrong.returncode, wrong.stdout), (2, ''))
        self.assertEqual(wrong.stderr.strip(), f'heavy: refused: checks use Node 24 and this shell has v26.9.0: put PATH="{bins["v24.14.1"]}:$PATH" before the same command')
        for out in (run('v24.9.0', ['npx', 'tsc']), run('v26.9.0', ['env', f'PATH={bins["v24.14.1"]}:/usr/bin:/bin', 'npx', 'tsc']), run('v26.9.0', ['echo', 'ran']),
                    run('v26.9.0', ['node', 'x.mjs'], MIRA_HEAVY_RELEASE='1')):
            self.assertEqual((out.returncode, out.stdout.strip()), (0, 'ran'), out.stderr)

    def test_a_release_never_waits_behind_the_job_in_the_heavy_slot(self):
        # The bug: a preview server or a phone job held the one heavy slot for hours, and a release waited for it
        # without limit (#1050). It has a slot of its own, which nobody else may take.
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '1'}
        preview = self.heavy('sleep', LONG, env={**env, 'MIRA_HEAVY_NEEDS_MAC': 'owner-preview'})
        self.until_taken('slot-1')
        other = self.heavy('true', env=env)
        self.until_waiting(1)
        release = self.heavy('sleep', LONG, env={**env, 'MIRA_HEAVY_RELEASE': '1'})
        self.until_taken('slot-2')
        time.sleep(1.2)
        self.assertIsNone(preview.poll(), 'the preview goes on')
        self.assertIsNone(other.poll(), 'an ordinary job does not take the release slot')
        status = subprocess.run(['sh', str(SCRIPT), 'status'], env=env, capture_output=True, text=True, timeout=LIMIT).stdout
        self.assertRegex(status, r'release slot: pid \d+, .*sleep')
        release.terminate(); release.wait(timeout=LIMIT)
        self.assertIsNone(other.poll(), 'not even when the release has ended')
        preview.terminate()
        self.assertEqual(other.wait(timeout=LIMIT), 0)
        # With both free it takes its own, so that one other job may still share the machine with it.
        release = self.heavy('sleep', LONG, env={**env, 'MIRA_HEAVY_RELEASE': '1'})
        self.until_taken('slot-2')
        self.assertFalse((self.slots / 'slot-1.owner').exists())
        release.terminate(); release.wait(timeout=LIMIT)

    def test_a_rollback_by_hand_works_as_the_release_guide_says_and_waits_for_nothing(self):
        # Its smoke test opens a browser, so heavy.sh refused it as a capture (#1050). Production is broken then: the
        # lines in ops/RELEASE.md must run as they stand, and behind heavy.sh as well, past a full slot and a hold.
        guide = (SCRIPT.parent.parent / 'ops/RELEASE.md').read_text()
        lines = [line.split('#')[0].strip().replace('<n>', '3') for line in guide.splitlines() if line.startswith('    tools/rollback.sh')]
        self.assertGreaterEqual(len(lines), 2, 'ops/RELEASE.md says how to roll back')
        tools = self.root / 'tools'; tools.mkdir()
        (tools / 'net-smoke.mjs').write_text("import { chromium } from 'playwright-core'\n")
        for name in ('rollback.sh', 'domain.sh', 'other.sh'):
            (tools / name).write_text(f'#!/bin/sh\necho "{name} ran with $*"\nexit 0\nnode tools/net-smoke.mjs https://example.com\n'); (tools / name).chmod(0o755)
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '1'}
        preview = self.heavy('sleep', LONG, env={**env, 'MIRA_HEAVY_NEEDS_MAC': 'owner-preview'})
        self.until_taken('slot-1')
        holder = self.start(['sleep', LONG])
        subprocess.run(['sh', str(SCRIPT), 'hold', 'gate', str(holder.pid)], env=env, check=True, timeout=LIMIT)
        run = lambda command: subprocess.run(['sh', '-c', command], cwd=self.root, env=env, capture_output=True, text=True, timeout=LIMIT)
        for line in lines:
            for command in (line, f'sh {SCRIPT} {line}', f'sh {SCRIPT} env A=1 sh {line}', f'sh {SCRIPT} sh -e {line}', f"sh {SCRIPT} bash -o pipefail -c 'cd . && {line}'"):
                out = run(command)
                self.assertEqual((out.returncode, out.stdout), (0, f'rollback.sh ran with {line.partition(" ")[2]}\n'), f'{command}: {out.stderr}')
        holder.terminate(); preview.terminate(); holder.wait(timeout=LIMIT); preview.wait(timeout=LIMIT)
        self.assertEqual((self.slots / 'heavy.log').read_text().count('a rollback, past every rule'), 4 * len(lines), 'each one that came this way leaves a line')
        self.assertEqual(run(f'sh {SCRIPT} tools/domain.sh check').returncode, 0, 'a check of the live address runs here too')
        self.assertEqual(run(f'sh {SCRIPT} tools/other.sh').returncode, 2, 'any other script that opens a browser is refused')

    def test_one_heavy_and_one_fast_slot_by_default(self):
        env = {k: v for k, v in self.env.items() if k != 'MIRA_HEAVY_SLOTS'}
        out = subprocess.run(['sh', str(SCRIPT), 'status'], env=env, capture_output=True, text=True, timeout=LIMIT)
        self.assertIn('heavy: 1 slots, 1 fast slots', out.stdout)

    def test_fast_lane_limits_concurrency_orders_priority_and_respects_gate_hold(self):
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '1', 'MIRA_HEAVY_FAST_SLOTS': '1'}
        # Bounded fast concurrency.
        conc_log = self.root / 'fast-conc'
        conc_code = f"import time; p={str(conc_log)!r}; open(p,'a').write('1\\n'); time.sleep(.25); open(p,'a').write('-1\\n')"
        jobs = [self.run_job(conc_code, env={**env, 'MIRA_HEAVY_LANE': 'fast'}) for _ in range(4)]
        for j in jobs:
            self.assertEqual(j.wait(timeout=LIMIT), 0)
        count = maximum = 0
        for line in conc_log.read_text().splitlines():
            count += int(line); maximum = max(maximum, count)
        self.assertEqual((count, maximum), (0, 1))
        # Priority ordering inside the fast lane.
        order = self.root / 'fast-order'
        fast = {**env, 'MIRA_HEAVY_LANE': 'fast'}
        fast_holder = self.heavy('sleep', LONG, env=fast)
        self.until_taken('fast-1')
        ordinary = self.heavy('sh', '-c', f'echo ordinary >> {order}', env=fast)
        self.until_waiting(1, 'fast-waiting-*')
        priority = self.heavy('sh', '-c', f'echo priority >> {order}', env={**fast, 'MIRA_HEAVY_PRIORITY': '1'})
        self.until_waiting(2, 'fast-waiting-*')
        fast_holder.terminate()
        for p in (ordinary, priority):
            p.wait(timeout=LIMIT)
        self.assertEqual(order.read_text().split(), ['priority', 'ordinary'])
        # Gate pauses fast jobs; running shares one fast slot even when the shared heavy slot is busy.
        release = self.start(['sleep', LONG])
        gated_marker = self.root / 'gated-ran'
        (self.slots / 'hold').write_text(f'{release.pid}\ngate\n')
        gated_fast = self.heavy('sh', '-c', f'echo ran > {gated_marker}', env=fast)
        self.until_waiting(1, 'fast-waiting-*')
        time.sleep(2.2)
        self.assertIsNone(gated_fast.poll(), 'fast lane must wait while release is at gate')
        self.assertFalse(gated_marker.exists())
        (self.slots / 'hold').write_text(f'{release.pid}\nrunning\n')
        heavy_busy = self.heavy('sleep', LONG, env=env)
        self.assertEqual(gated_fast.wait(timeout=LIMIT), 0)
        self.assertTrue(gated_marker.exists())
        self.until_taken('slot-1')
        self.assertIsNone(heavy_busy.poll(), 'fast lane finished while the heavy slot stayed busy')

    def test_status_names_orphaned_children_and_agrees_with_lsof(self):
        env = {**self.env, 'MIRA_HEAVY_SLOTS': '1', 'MIRA_HEAVY_FAST_SLOTS': '1'}
        slots_dir = self.slots
        orphan_a = child_b = None

        def wait_dead(pid, timeout=LIMIT):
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
                'p = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(900)"], '
                'start_new_session=True, close_fds=False); '
                f'pathlib.Path({str(orphan_a_file)!r}).write_text(str(p.pid))'
            )
            done = subprocess.run(['sh', str(SCRIPT), 'python3', '-c', spawn_orphan], env=env, timeout=LIMIT)
            self.assertEqual(done.returncode, 0)
            orphan_a = int(orphan_a_file.read_text().strip())
            lsof_a = subprocess.run(['lsof', '-t', str(slots_dir / 'slot-1.lock')], capture_output=True, text=True, timeout=LIMIT).stdout.split()
            self.assertIn(str(orphan_a), lsof_a)
            out_a = subprocess.run(['sh', str(SCRIPT), 'status'], env=env, capture_output=True, text=True, timeout=LIMIT)
            self.assertEqual(out_a.returncode, 0)
            self.assertIn('slot 1: held by a leftover of a finished job', out_a.stdout)
            self.assertIn(str(orphan_a), out_a.stdout)
            self.assertNotIn('slot 1: free', out_a.stdout)
            os.kill(orphan_a, signal.SIGKILL)
            self.assertTrue(wait_dead(orphan_a))
            orphan_a = None
            out_a2 = subprocess.run(['sh', str(SCRIPT), 'status'], env=env, capture_output=True, text=True, timeout=LIMIT)
            self.assertIn('slot 1: free', out_a2.stdout)

            # Case B: killed wrapper leaves stale owner while child still holds lock, then cleans up when child exits.
            child_b_file = self.root / 'orphan-b.pid'
            ready_b = self.root / 'ready-b'
            hold_code = (
                'import os, pathlib, time; '
                f'pathlib.Path({str(child_b_file)!r}).write_text(str(os.getpid())); '
                f'pathlib.Path({str(ready_b)!r}).touch(); '
                f'time.sleep({LONG})'
            )
            wrapper_b = self.run_job(hold_code, env=env)
            self.until('the job running', ready_b.exists)
            child_b = int(child_b_file.read_text().strip())
            wrapper_b.kill(); wrapper_b.wait(timeout=LIMIT)
            lsof_b = subprocess.run(['lsof', '-t', str(slots_dir / 'slot-1.lock')], capture_output=True, text=True, timeout=LIMIT).stdout.split()
            self.assertIn(str(child_b), lsof_b)
            out_b = subprocess.run(['sh', str(SCRIPT), 'status'], env=env, capture_output=True, text=True, timeout=LIMIT)
            self.assertEqual(out_b.returncode, 0)
            self.assertIn('slot 1: held by a leftover of a finished job', out_b.stdout)
            self.assertIn(str(child_b), out_b.stdout)
            self.assertNotIn('slot 1: free', out_b.stdout)
            os.kill(child_b, signal.SIGKILL)
            self.assertTrue(wait_dead(child_b))
            child_b = None
            out_b2 = subprocess.run(['sh', str(SCRIPT), 'status'], env=env, capture_output=True, text=True, timeout=LIMIT)
            self.assertIn('slot 1: free', out_b2.stdout)
            self.assertFalse((slots_dir / 'slot-1.owner').exists())

            # Case C: fast lane holder and waiter appear in status.
            fast = {**env, 'MIRA_HEAVY_LANE': 'fast'}
            self.heavy('sleep', LONG, env=fast)
            self.until_taken('fast-1')
            self.heavy('true', env=fast)
            self.until_waiting(1, 'fast-waiting-*')
            out_c = subprocess.run(['sh', str(SCRIPT), 'status'], env=env, capture_output=True, text=True, timeout=LIMIT)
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
            env=env, capture_output=True, text=True, timeout=LIMIT,
        )
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)


SHIP = Path(__file__).with_name('ship.sh').resolve()
NOTES_TOOL = Path(__file__).with_name('release-notes.mjs').resolve()
RELEASE = Path(__file__).with_name('release.sh').resolve()


class PhaseTests(HeavyCase):
    """The hold's phase (tools/ship.sh writes 'gate', release.sh the rest) decides how many
    other jobs may start: none at the gate, one while running, none for a hold without one."""
    def setUp(self):
        super().setUp()
        self.log = self.root / 'events'
    def job(self, name, secs=0.6):
        code = f"import time; p={str(self.log)!r}; open(p,'a').write({name!r} + ' +\\n'); time.sleep({secs}); open(p,'a').write({name!r} + ' -\\n')"
        return self.run_job(code)
    def most_at_once(self):
        count = most = 0
        for line in self.log.read_text().splitlines():
            count += 1 if line.endswith('+') else -1; most = max(most, count)
        return most

    def test_gate_starts_nothing_and_running_shares_one_slot(self):
        release = self.start(['sleep', LONG])
        (self.slots / 'hold').write_text(f'{release.pid}\ngate\n')
        jobs = [self.job(f'j{i}') for i in range(3)]
        self.until_waiting(3)
        time.sleep(3)
        self.assertFalse(self.log.exists(), 'a job started while the release waits at its gate')
        (self.slots / 'hold').write_text(f'{release.pid}\nrunning\n')
        for j in jobs: self.assertEqual(j.wait(timeout=LIMIT), 0)
        self.assertEqual(self.most_at_once(), 1, 'past the gate, other jobs share one slot')

    def quiet_release(self, body):
        # A release as release.sh runs one: its hold names the PID that heavy.sh then keeps.
        path = self.root / 'quiet-release'
        path.write_text(f'#!/bin/sh\npython3 "{SCRIPT.with_suffix(".py")}" phase quiet\n{body}\n'); path.chmod(0o755)
        start = f'printf "%s\\nrunning\\n" $$ > "{self.slots}/hold"; exec sh "{SCRIPT}" "{path}"'
        return self.start(['sh', '-c', start], {**self.env, 'MIRA_HEAVY_RELEASE': '1'}, stdout=subprocess.PIPE, text=True)

    def test_quiet_waits_out_a_running_capture_and_starts_no_other_but_keeps_fast_jobs(self):
        # #832: a WebGPU capture shared the machine with the staging smoke test, which fell to 1.29 fps.
        # Three slots, as on the Mac: with two, the shared slot is the release's own and proves nothing.
        self.env['MIRA_HEAVY_SLOTS'] = '3'
        say = lambda text: f'echo {text} >> {self.log}'
        logged = lambda text: self.log.exists() and text in self.log.read_text().split()
        once = lambda path: f'while [ ! -e {path} ]; do sleep .1; done'
        capture_may_end, smoke_may_end = self.root / 'capture-may-end', self.root / 'smoke-may-end'
        capture = self.heavy('sh', '-c', f'{say("capture-start")}; {once(capture_may_end)}; {say("capture-end")}')
        self.until('a capture running', lambda: logged('capture-start'))
        release = self.quiet_release(f'{say("smoke-start")}; {once(smoke_may_end)}; {say("smoke-end")}')
        self.until('the release quiet', lambda: 'quiet' in self.hold_text())
        builder = self.heavy('sh', '-c', say('builder-capture'))
        self.until_waiting(1)
        time.sleep(2.5)  # several polls of both
        self.assertFalse(logged('smoke-start'), 'the smoke test started beside a running capture')
        capture_may_end.touch()
        self.until('the smoke test running', lambda: logged('smoke-start'))
        typecheck = self.heavy('sh', '-c', say('typecheck'), env={**self.env, 'MIRA_HEAVY_LANE': 'fast'})
        self.assertEqual(typecheck.wait(timeout=LIMIT), 0, 'a fast job was paused by the release')
        time.sleep(2.5)
        self.assertFalse(logged('builder-capture'), 'a capture started beside the smoke test')
        smoke_may_end.touch()
        for job in (capture, release, builder): self.assertEqual(job.wait(timeout=LIMIT), 0)
        self.assertEqual(self.log.read_text().split(), ['capture-start', 'capture-end', 'smoke-start', 'typecheck', 'smoke-end', 'builder-capture'])

    def test_quiet_names_an_idle_job_and_goes_on_beside_it(self):
        # #918: a file server that did nothing held a release for ten minutes.
        self.env.update({'MIRA_HEAVY_IDLE_S': '2', 'PASEO_AGENT_ID': 'pixel-lane'})
        server = self.heavy('sleep', LONG)
        self.until('the job marked idle', lambda: list(self.slots.glob('slot-*.idle')))
        out, _ = self.quiet_release('echo smoke ran').communicate(timeout=LIMIT)  # it would wait 600 s for a busy one
        self.assertIn('smoke ran', out)
        self.assertRegex(out, rf'idle job[^\n]*\n  slot \d: pid {server.pid}, [^\n]*idle for [^\n]*sleep {LONG}\n    started by agent pixel-lane in ')
        self.assertIsNone(server.poll(), 'the idle job was left running')
        self.assertIn('idle in slot-', (self.slots / 'heavy.log').read_text())

    def test_a_job_that_wakes_up_is_idle_no_longer(self):
        self.env['MIRA_HEAVY_IDLE_S'] = '2'
        go = self.root / 'go'
        # The work is in a grandchild with a group of its own, as a capture's browser is. Stopping the
        # job's group misses it, and each run once left a core burning for hours: so it ends itself as
        # soon as its parent has gone, however the test ends.
        pid = self.root / 'burner'
        burn = f'import os,sys; open({str(pid)!r},"w").write(str(os.getpid()))\nwhile os.getppid() == int(sys.argv[1]): pass'
        job = self.run_job(f"import os,subprocess,sys,time; from pathlib import Path\nwhile not Path({str(go)!r}).exists(): time.sleep(.3)\nsubprocess.Popen([sys.executable,'-c',{burn!r},str(os.getpid())],start_new_session=True).wait(timeout={LONG})")
        self.until('the job marked idle', lambda: list(self.slots.glob('slot-*.idle')))
        go.touch()
        self.until('the mark gone', lambda: not list(self.slots.glob('slot-*.idle')))
        # The start of the grandchild already counts as work. On a busy machine it has not written its number by then.
        self.until('the burner at work', lambda: pid.exists() and pid.read_text())
        self.stop(job)
        burner = pid.read_text()
        self.until('the burner ended', lambda: subprocess.run(['ps', '-p', burner], capture_output=True).returncode != 0)

    def test_quiet_does_not_wait_for_ever_for_a_stuck_job(self):
        self.env['MIRA_HEAVY_QUIET_WAIT_S'] = '1'
        stuck = self.heavy('sleep', LONG)
        self.until('a job running', lambda: list(self.slots.glob('slot-*.owner')))
        out, _ = self.quiet_release('echo smoke ran').communicate(timeout=LIMIT)
        self.assertIn('smoke ran', out)
        self.assertRegex(out, rf'NOT QUIET[^\n]*\n  slot \d: pid \d+, [^\n]*sleep {LONG}')
        self.assertIsNone(stuck.poll(), 'the running job was left alone')

    def take_hold_as_release_sh_does(self):
        line = next(l for l in RELEASE.read_text().splitlines() if 'heavy.py hold gate' in l)
        return subprocess.run(['sh', '-c', line + '\necho $$'], cwd=RELEASE.parent.parent, env=self.env, capture_output=True, text=True)

    def test_release_sh_keeps_the_full_hold_it_takes_over(self):
        # As 'running' it let a capture start in the second before the unit suite.
        out = self.take_hold_as_release_sh_does()
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual((self.slots / 'hold').read_text().split(), [out.stdout.strip(), 'gate'])

    def test_a_second_release_is_refused_and_cannot_change_the_first_ones_phase(self):
        # #832: the second overwrote the first's hold, then each waited out the other and deployed beside it.
        first = self.quiet_release(f'sleep {LONG}')
        self.until('the first release quiet', lambda: 'quiet' in self.hold_text())
        held = self.hold_text()
        self.assertEqual(held.split(), [str(first.pid), 'quiet'])
        second = self.take_hold_as_release_sh_does()
        self.assertEqual((second.returncode, second.stdout), (3, ''), 'release.sh went on')
        self.assertIn(f'another release (pid {first.pid})', second.stderr)
        # By hand or from another release: neither ends the first one's quiet.
        other = subprocess.run(['python3', str(SCRIPT.with_suffix('.py')), 'phase', 'running'], env=self.env, capture_output=True, text=True)
        self.assertEqual(other.returncode, 0)
        self.assertIn('left as it is', other.stdout)
        self.assertEqual(self.hold_text(), held)
        self.stop(first)
        self.assertEqual(self.take_hold_as_release_sh_does().returncode, 0, 'free again once the first has ended')

    def test_ship_is_refused_while_another_release_holds_the_machine(self):
        other = self.start(['sleep', LONG])
        (self.slots / 'hold').write_text(f'{other.pid}\nrunning\n')
        load = self.root / 'load'; load.write_text('1.00')
        self.ship(load, self.fake_release()).communicate(timeout=LIMIT)
        self.assertIn('another release holds the machine', (self.root / 'mira-ship-7.done').read_text())
        self.assertFalse((self.root / 'release-ran').exists())
        self.assertEqual(self.hold_text().split()[0], str(other.pid))

    def notes(self, version=None):
        # Release notes for the version ship.sh will compute, in a folder of their own
        # (MIRA_RELEASE_NOTES_DIR), so the check it runs first passes; or for `version`.
        root = self.root / 'notes'
        (root / 'releases').mkdir(parents=True, exist_ok=True); (root / 'player').mkdir(exist_ok=True)
        (root / 'history.tsv').write_text('')
        env = {**self.env, 'MIRA_RELEASE_NOTES_DIR': str(root)}
        version = version or subprocess.run(['node', str(NOTES_TOOL), 'next'], env=env, capture_output=True, text=True, check=True).stdout.strip()
        (root / 'releases' / f'{version}.md').write_text(
            f'## Mira {version}\n\nDeck.\n\n'
            '### The story so far\n\nStory.\n\n'
            '### Features\n\n- Feature.\n\n'
            '### Fixes\n\n- Fix.\n\n'
            '### Handling\n\n- Unchanged.\n\n'
            f'### Play\n\nhttps://mira.cc/?v={version[1:]}\n\n'
            '### Performance\n\n- Steady.\n\n'
            '### Known issues\n\n- None.\n'
        )
        (root / 'player' / f'{version}.md').write_text('Deck\n\n- First change.\n- Second change.\n')
        return root

    def ship(self, load_file, release, extra=None, *mode):
        notes = self.notes() if not (extra or {}).get('MIRA_RELEASE_NOTES_DIR') else None
        bin_dir = self.root / 'bin'; bin_dir.mkdir(exist_ok=True)
        (bin_dir / 'sysctl').write_text(f'#!/bin/sh\necho "{{ $(cat {load_file}) 1.00 1.00 }}"\n'); (bin_dir / 'sysctl').chmod(0o755)
        env = {**self.env, 'PATH': f'{bin_dir}:{os.environ["PATH"]}', 'MIRA_SHIP_GAP_S': '0', 'MIRA_SHIP_DRY': '0',
               'MIRA_GATE_LOAD': '12', 'MIRA_GATE_HOLD_S': '1', 'MIRA_GATE_POLL_S': '1', 'MIRA_GATE_TIMEOUT_S': LONG,
               'MIRA_SHIP_RELEASE': str(release), 'MIRA_SHIP_OUT': str(self.root), 'MIRA_SHIP_STABLE': str(self.root / 'stable'),
               **({'MIRA_RELEASE_NOTES_DIR': str(notes)} if notes else {}), **(extra or {})}
        return self.start(['sh', str(SHIP), '7', 'test release', *mode], env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)

    def fake_release(self, body=''):
        # Stands in for release.sh once it can share: takes the hold over as 'running'.
        path = self.root / 'release'
        path.write_text(f'#!/bin/sh\npython3 "{SCRIPT.with_suffix(".py")}" hold running $$ || exit 3\necho started >> {self.root}/release-ran\necho "$3" >> {self.root}/modes\n{body}\n')
        path.chmod(0o755)
        return path

    def test_ship_writes_its_result_under_tmpdir_by_default(self):
        scratch = self.root / 'temporary files'
        scratch.mkdir()
        env = {**self.env, 'TMPDIR': str(scratch), 'MIRA_SHIP_DRY': '1'}
        env.pop('MIRA_SHIP_OUT', None)
        # A dry promotion always stops before it can build or deploy.
        result = subprocess.run(['sh', str(SHIP), '7', 'fixture', '--promote'], env=env, capture_output=True, text=True, timeout=LIMIT)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('nothing released', (scratch / 'mira-ship-7.done').read_text())

    def test_ship_holds_fully_at_the_gate_then_shares_once_the_release_runs(self):
        load = self.root / 'load'; load.write_text('20.00')
        may_end = self.root / 'release-may-end'
        ship = self.ship(load, self.fake_release(f'while [ ! -e {may_end} ]; do sleep .1; done'))
        self.until('the gate hold', self.hold_text)
        self.assertEqual(self.hold_text().split(), [str(ship.pid), 'gate'])
        queued = self.job('builder', 0.2)
        self.until_waiting(1)
        time.sleep(3)
        self.assertFalse(self.log.exists(), 'a builder job started during the gate wait')
        load.write_text('3.00')  # the load falls: the gate passes, release.sh takes over
        self.assertEqual(queued.wait(timeout=LIMIT), 0)
        self.assertTrue((self.root / 'release-ran').exists(), 'the builder job started before the release')
        self.assertEqual(self.hold_text().split()[1], 'running')
        may_end.touch()
        out, _ = ship.communicate(timeout=LIMIT)
        self.assertIn('GATE WAIT', out); self.assertIn('GATE PASSED', out)
        self.assertEqual((self.root / 'mira-ship-7.done').read_text().strip(), 'release rc=0')

    def test_the_dry_run_waits_at_the_gate_too(self):
        # #920: it ran before the gate, on a busy machine, and its smoke test failed a good build.
        load = self.root / 'load'; load.write_text('20.00')
        ship = self.ship(load, self.fake_release(), {'MIRA_SHIP_DRY': '1'})
        self.until('the gate hold', self.hold_text)
        time.sleep(3)
        self.assertFalse((self.root / 'modes').exists(), 'the dry run started on a busy machine')
        load.write_text('3.00')
        out, _ = ship.communicate(timeout=LIMIT)
        self.assertEqual((self.root / 'modes').read_text().splitlines(), ['--dry-run', ''])
        self.assertEqual(out.count('GATE PASSED'), 2, 'one gate before the dry run and one before the release')

    def test_a_failed_dry_run_reports_how_busy_the_machine_was(self):
        load = self.root / 'load'; load.write_text('3.00')
        ship = self.ship(load, self.fake_release('echo "SMOKE MACHINE smoke start: idle 40%"; echo other; echo "SMOKE MACHINE smoke end: idle 41%"; exit 1'), {'MIRA_SHIP_DRY': '1'})
        out, _ = ship.communicate(timeout=LIMIT)
        result = ['dry run failed rc=1', 'SMOKE MACHINE smoke start: idle 40%', 'SMOKE MACHINE smoke end: idle 41%']
        self.assertEqual((self.root / 'mira-ship-7.done').read_text().splitlines(), result)
        self.assertIn('DONE: ' + '\n'.join(result), out)

    def test_ship_gives_up_at_the_gate_timeout_and_lifts_its_hold(self):
        load = self.root / 'load'; load.write_text('20.00')
        ship = self.ship(load, self.fake_release(), {'MIRA_GATE_TIMEOUT_S': '2'})
        out, _ = ship.communicate(timeout=LIMIT)
        self.assertIn('gate timeout', (self.root / 'mira-ship-7.done').read_text())
        self.assertFalse((self.root / 'release-ran').exists())
        self.assertFalse((self.slots / 'hold').exists(), 'its own hold is lifted')

    def test_a_beta_without_a_nexus_pass_stops_before_any_waiting(self):
        # The bug: ship.sh waited out the gap, the dry run and the load gate, and only then release.sh found that
        # Nexus had never passed this commit (#1050).
        load = self.root / 'load'; load.write_text('1.00')
        extra = {'MIRA_SHIP_GAP_S': '3600', 'MIRA_NEXUS_SUITE_RESULT': str(self.root / 'absent.json'), 'MIRA_BETA_SUITE_ON_MAC': '', 'MIRA_SKIP_TIER': ''}
        ship = self.ship(load, self.fake_release(), extra, '--beta')
        out, _ = ship.communicate(timeout=LIMIT)
        self.assertIn('no passing Nexus suite result', (self.root / 'mira-ship-7.done').read_text())
        self.assertRegex(out, r'nexus-queue\.py add suite [0-9a-f]{40}')
        self.assertNotIn('GAP OK', out)
        self.assertFalse((self.root / 'release-ran').exists())
        self.assertFalse((self.slots / 'hold').exists(), 'nothing was held')

    def test_ship_refuses_a_promotion_that_asks_for_a_dry_run(self):
        # The fault (#1103): ship.sh set MIRA_SHIP_DRY to 0 on a promotion, so one meant as a rehearsal shipped.
        load = self.root / 'load'; load.write_text('1.00')
        copy = self.root / 'stable' / 'frozen-a' / 'dist'; copy.mkdir(parents=True)
        (copy / 'build.json').write_text('{"version": "v27.1.121"}')
        notes = str(self.notes('v27.1.121'))
        promote = ('--promote', 'frozen-a', '--approved', 'v27.1.121', '--approval', 'ship it')
        ship = self.ship(load, self.fake_release(), {'MIRA_SHIP_DRY': '1', 'MIRA_RELEASE_NOTES_DIR': notes}, *promote)
        out, _ = ship.communicate(timeout=LIMIT)
        self.assertIn('there is no dry promotion', (self.root / 'mira-ship-7.done').read_text())
        self.assertIn('--require-receipt', out)
        self.assertFalse((self.root / 'release-ran').exists(), 'the release was started')
        self.assertFalse((self.slots / 'hold').exists(), 'nothing was held')
        # The same promotion without the request still reaches release.sh.
        ship = self.ship(load, self.fake_release(), {'MIRA_SHIP_DRY': '', 'MIRA_RELEASE_NOTES_DIR': notes}, *promote)
        ship.communicate(timeout=LIMIT)
        self.assertEqual((self.root / 'modes').read_text().splitlines(), ['--promote'])

    def test_ship_stops_first_when_the_notes_are_for_another_version(self):
        # A train prepared before midnight Pacific ships with the next day's number: notes for
        # another version stop ship.sh before the gap, the dry run, the hold or the release.
        load = self.root / 'load'; load.write_text('1.00')
        notes = self.notes('v27.1.121')
        ship = self.ship(load, self.fake_release(), {'MIRA_RELEASE_NOTES_DIR': str(notes), 'MIRA_SHIP_GAP_S': '3600'})
        out, _ = ship.communicate(timeout=LIMIT)
        self.assertIn('Version: v', out)
        self.assertIn('the release notes are not for', (self.root / 'mira-ship-7.done').read_text())
        self.assertFalse((self.root / 'release-ran').exists())
        self.assertFalse((self.slots / 'hold').exists(), 'nothing was held')


def _run_parallel():
    """Run all isolated test methods concurrently when invoked without CLI filters (#706)."""
    from concurrent.futures import ThreadPoolExecutor
    loader = unittest.defaultTestLoader
    suite = unittest.TestSuite([loader.loadTestsFromTestCase(HeavyTests), loader.loadTestsFromTestCase(PhaseTests)])
    cases = [t for group in suite for t in group]
    started = time.monotonic()

    def run_one(case):
        # TextTestRunner registers results globally and can change warning filters.
        return case.run(unittest.TestResult())

    failures = []
    errors = []
    skipped = 0
    dots = []
    with ThreadPoolExecutor(max_workers=min(8, len(cases) or 1)) as pool:
        for res in pool.map(run_one, cases):
            errors.extend(res.errors)
            failures.extend(res.failures)  # both: a failed cleanup must not hide why the test failed (#913)
            skipped += len(res.skipped)
            dots.append('F' if res.failures else 'E' if res.errors else 's' if res.skipped else '.')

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
    out.write(f'OK (skipped={skipped})\n' if skipped else 'OK\n')
    out.flush()
    _sys.exit(0)


if __name__ == '__main__':
    if len(_sys.argv) == 1 and os.environ.get('MIRA_HEAVY_TEST_SERIAL') != '1':
        _run_parallel()
    else:
        unittest.main()
