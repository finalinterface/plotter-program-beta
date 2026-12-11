import unittest
from unittest.mock import patch

from machine import Demo, Machine, commands, validate


class RecordingController(Demo):
    def __init__(self):
        super().__init__()
        self.lines = []

    def write(self, data):
        self.lines.append(data)
        super().write(data)


class PageQueueTest(unittest.TestCase):
    page = [[[1.0, 2.0], [3.0, 4.0]]]

    def setUp(self):
        self.machine = Machine()
        self.record = RecordingController()
        with patch('machine.Demo', return_value=self.record):
            self.action('connect', kind='demo')
        self.assertEqual(self.record.lines, [b'?'])
        self.action('zero')

    def action(self, action, **options):
        self.machine.run(action, options)
        if self.machine.thread:
            self.machine.thread.join(1)
            self.assertFalse(self.machine.thread.is_alive())
        return self.machine.state()

    def test_selected_pages_wait_for_operator(self):
        ready = self.action('prepare', pages=[self.page, self.page], labels=[2, 5], speed=4000)
        self.assertEqual(ready['phase'], 'ready')
        self.assertEqual(ready['labels'], [2, 5])
        self.action('pendown')
        self.assertEqual(self.machine.pen, 'down')
        self.action('penup')
        self.assertEqual(self.machine.pen, 'up')
        self.assertEqual(self.record.lines.count(b'G0 Z0 F200\n'), 1)
        stamp = dict(jobid=ready['jobid'], index=0)
        first = self.action('next', **stamp)
        self.assertEqual((first['phase'], first['index']), ('ready', 1))
        self.assertEqual(self.record.lines[-2:], [b'G1 X0 Y0 F4500\n', b'?'])
        with self.assertRaises(ValueError):
            self.action('next', **stamp)
        last = self.action('next', jobid=ready['jobid'], index=1)
        self.assertEqual(last['phase'], 'done')

    def interrupt_page(self):
        page = [[[1, 2], [3, 4], [5, 6]], [[10, 12], [12, 14]]]
        ready = self.action('prepare', pages=[page,page], labels=[2,4], speed=4000)
        stamp = dict(jobid=ready['jobid'], index=0)
        write = self.record.write
        def interrupt(data):
            write(data)
            if data == b'G1 X3.000 Y4.000\n':
                self.machine.run('pause', {})
        with patch.object(self.record, 'write', side_effect=interrupt):
            paused = self.action('next', **stamp)
        self.assertEqual(paused['phase'], 'paused')
        self.assertEqual(self.machine.point, 2)
        self.assertEqual(paused['pen'], 'up')
        self.assertNotIn(b'G1 X5.000 Y6.000\n', self.record.lines)
        self.assertNotIn(b'\x18', self.record.lines)
        return stamp

    def test_pause_park_manual_pen_resume(self):
        stamp = self.interrupt_page()
        self.assertEqual(self.action('park')['phase'], 'paused')
        self.action('pendown')
        start = len(self.record.lines)
        self.assertEqual(self.action('resume', **stamp)['index'], 1)
        lines = self.record.lines[start:]
        self.assertLess(lines.index(b'G0 Z0.65 F200\n'), lines.index(b'G1 X3.000 Y4.000 F4500\n'))
        self.assertLess(lines.index(b'G1 X3.000 Y4.000 F4500\n'), lines.index(b'G0 Z0 F200\n'))
        self.assertIn(b'G1 X5.000 Y6.000\n', lines)
        self.assertNotIn(b'G1 X1.000 Y2.000 F4500\n', lines)

    def test_restart_waits_for_new_sheet(self):
        stamp = self.interrupt_page()
        self.assertEqual(self.action('restart', **stamp)['phase'], 'ready')
        self.assertEqual(self.machine.index, 0)
        start = len(self.record.lines)
        self.action('next', **stamp)
        self.assertIn(b'G1 X1.000 Y2.000 F4500\n', self.record.lines[start:])

    def test_autopark_after_idle(self):
        self.action('disconnect')
        self.record.lines.clear()
        with patch('machine.Demo', return_value=self.record):
            self.assertEqual(self.action('connect', kind='demo', autoPark=True)['phase'],'idle')
        self.assertEqual(self.record.lines, [b'?', b'$$\n', b'?', b'G21\n', b'G90\n', b'G0 Z0.65 F200\n', b'?', b'?'])

    def test_outside_work_area_refuses_auto_return_even_if_idle(self):
        self.action('disconnect')
        write = self.record.write
        self.record.lines.clear()
        def report(data):
            write(data)
            if data == b'?':
                self.record.reply = '<Idle|MPos:33.220,246.340,0|WCO:279.842,1778.112,0>'
        with patch('machine.Demo', return_value=self.record), patch.object(self.record, 'write', side_effect=report):
            result = self.action('connect', kind='demo', autoPark=True)
        self.assertEqual(result['phase'], 'unzeroed')
        self.assertIn('-246.62', result['error'])
        self.assertEqual(self.record.lines, [b'?', b'$$\n', b'?'])

    def test_alarm_on_connect_sends_no_motion(self):
        self.action('disconnect')
        write = self.record.write
        self.record.lines.clear()
        def alarm(data):
            write(data)
            if data == b'?':
                self.record.reply = '<Alarm|MPos:33.220,246.340,0.000|FS:0,0|WCO:279.842,1778.112,0>'
        with patch('machine.Demo', return_value=self.record), patch.object(self.record,'write',side_effect=alarm):
            self.assertEqual(self.action('connect',kind='demo',autoPark=True)['phase'],'alarm')
        self.assertEqual(self.record.lines,[b'?'])
        with self.assertRaises(ValueError):
            self.action('park',confirmed=True)
        self.assertEqual(self.action('homing',confirmed=True)['phase'],'alarm')
        self.assertNotIn(b'$H\n',self.record.lines)
        self.assertEqual(self.action('recover',confirmed=True)['phase'],'unzeroed')
        self.assertNotIn(b'G92 X0 Y0\n',self.record.lines)
        self.assertNotIn(b'G1 X0 Y0 F4500\n',self.record.lines)

    def test_abort_requires_new_reference(self):
        self.action('prepare', pages=[self.page], speed=3000)
        self.action('stop')
        self.assertEqual(self.machine.phase, 'fault')
        self.assertIn(b'\x18', self.record.lines)
        with self.assertRaises(ValueError):
            self.action('next')

    def test_bounds_and_feed(self):
        with self.assertRaises(ValueError):
            validate([[[[0, 0], [211, 5]]]], 4000)
        with self.assertRaises(ValueError):
            validate([self.page], 14000)
        self.assertIn('G1 F4000', list(commands(self.page, 4000)))


if __name__ == '__main__':
    unittest.main()
