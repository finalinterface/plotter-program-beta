"""Acknowledged GRBL streaming. Coordinates in millimetres, bottom-left work zero."""
import math
import ipaddress
import socket
import threading
import time
import uuid
WIDTH, HEIGHT = (210, 300)
SPEEDS = (3000, 4000, 8000, 13000)
UP, DOWN = ('G0 Z0.65 F200', 'G0 Z0 F200')
PARK = 'G1 X0 Y0 F4500'

def validate(pages, speed):
    if speed not in SPEEDS or not isinstance(pages, list) or (not 1 <= len(pages) <= 500):
        raise ValueError('Проверь страницы и скорость.')
    count = 0
    for page in pages:
        if not page:
            raise ValueError('В очереди есть пустая страница.')
        for path in page:
            if len(path) < 2:
                raise ValueError('Пустой штрих.')
            for x, y in path:
                if not (0 <= x <= WIDTH and 0 <= y <= HEIGHT):
                    raise ValueError('Штрих выходит за поле 210 × 300 мм.')
                count += 1
                if count > 2000000:
                    raise ValueError('Раздели работу на несколько очередей.')

def commands(page, speed):
    yield from ('G21', 'G90', UP)
    for path in page:
        x, y = path[0]
        yield f'G1 X{x:.3f} Y{y:.3f} F4500'
        yield DOWN
        yield f'G1 F{speed}'
        for x, y in path[1:]:
            yield f'G1 X{x:.3f} Y{y:.3f}'
        yield UP
    yield PARK

class Wire:

    def __init__(self, kind, address):
        self.kind = kind
        self.buffer = b''
        if kind == 'wifi':
            host, sep, port = address.partition(':')
            ip = ipaddress.IPv4Address(host.strip())
            if not (ip.is_private and (not ip.is_unspecified) and (not ip.is_multicast)):
                raise ValueError('Нужен локальный IPv4-адрес плоттера.')
            self.io = socket.create_connection((str(ip), int(port) if sep else 23), 3)
            self.io.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            self.io.settimeout(0.2)
        elif kind == 'usb':
            import serial
            self.io = serial.Serial(address, 115200, timeout=0.2, write_timeout=2)
            time.sleep(1.6)
            self.io.reset_input_buffer()
        else:
            raise ValueError('Неизвестный способ подключения.')

    def write(self, b):
        if self.kind == 'usb':
            self.io.write(b)
        else:
            self.io.sendall(b)

    def line(self):
        if b'\n' not in self.buffer:
            if self.kind == 'usb':
                self.buffer += self.io.read(max(1, min(self.io.in_waiting, 4096)))
            else:
                try:
                    part = self.io.recv(4096)
                except socket.timeout:
                    return ''
                if not part:
                    raise OSError('Плоттер отключился.')
                self.buffer += part
        if len(self.buffer) > 65536:
            raise OSError('Неизвестный ответ контроллера.')
        if b'\n' not in self.buffer:
            return ''
        a, self.buffer = self.buffer.split(b'\n', 1)
        return a.strip().decode('ascii', 'replace')

    def close(self):
        self.io.close()

class Demo:

    def __init__(self):
        self.reply = ''
        self.xy = [0.0, 0.0]
        self.relative = False

    def write(self, b):
        words = b.decode('ascii').split()
        if words and words[0] in ('G90','G91'):
            self.relative = words[0] == 'G91'
        if words and words[0] in ('G0','G1','G92'):
            for word in words[1:]:
                if word[0] in 'XY':
                    axis = 'XY'.index(word[0])
                    value = float(word[1:])
                    self.xy[axis] = self.xy[axis] + value if self.relative and words[0] != 'G92' else value
        self.reply = {b'?': f'<Idle|WPos:{self.xy[0]},{self.xy[1]},0>', b'$$\n': '$13=0\nok'}.get(b, 'ok')

    def line(self):
        line, _, self.reply = self.reply.partition('\n')
        return line

    def close(self):
        pass

class ControllerState(Exception):
    def __init__(self, phase, report):
        super().__init__(report)
        self.phase = phase


class Machine:

    def __init__(self):
        self.lock = threading.RLock()
        self.wire = None
        self.pause_requested = threading.Event()
        self.stroke = self.point = 0
        self.pen = 'unknown'
        self.report = ''
        self.offset = None
        self.work_xy = None
        self.report_scale = 1.0
        self.thread = None
        self.stopflag = threading.Event()
        self.phase = 'offline'
        self.error = ''
        self.kind = ''
        self.pages = []
        self.labels = []
        self.jobname = ''
        self.jobid = ''
        self.index = self.percent = 0

    def state(self):
        with self.lock:
            return dict(phase=self.phase, error=self.error, kind=self.kind, index=self.index, total=len(self.pages), percent=self.percent, labels=self.labels, jobname=self.jobname, jobid=self.jobid, pen=self.pen, report=self.report)

    def read_position(self, line):
        fields = dict(field.split(':', 1) for field in line.strip('<>').split('|')[1:] if ':' in field)
        def pair(key):
            try:
                x, y, *_ = map(float, fields[key].split(','))
                return (x, y) if math.isfinite(x) and math.isfinite(y) else None
            except (ValueError, KeyError):
                return None
        self.offset = pair('WCO') or self.offset
        self.work_xy = pair('WPos')
        machine_xy = pair('MPos')
        if self.work_xy is None and machine_xy and self.offset:
            self.work_xy = tuple(pos - offset for pos, offset in zip(machine_xy, self.offset))

    def wait(self, status=False, connecting=False, timeout=None, collect=None, recovery=False, allow_banner=False):
        end = time.monotonic() + (timeout or (7 if connecting else 90 if status else 25))
        ask = 0
        while time.monotonic() < end:
            if self.stopflag.is_set():
                raise RuntimeError('Остановлено. Проверь положение пера и задай ноль заново.')
            if status and time.monotonic() >= ask:
                self.wire.write(b'?')
                ask = time.monotonic() + 0.3
            line = self.wire.line()
            if not line:
                continue
            if line.startswith('<'):
                self.report = line
                self.read_position(line)
            if collect is not None:
                collect.append(line)
            if line.startswith(('ALARM:', '<Alarm')) and not (recovery and line.startswith('<Alarm')):
                raise ControllerState('alarm', line)
            if line.startswith(('<Door', '<Hold', '<Sleep', '<Check')) or (connecting and line.startswith(('<Run','<Jog','<Home'))):
                raise ControllerState('interlocked', line)
            if line.startswith('error') or (line.startswith('Grbl ') and not allow_banner):
                raise RuntimeError('Ответ контроллера: ' + line)
            if status and (line.startswith(('<Idle|', '<Idle,')) or line == '<Idle>') or (not status and line == 'ok'):
                return
        raise TimeoutError('Плоттер не подтвердил команду или остановку движения.')

    def send(self, line, **wait_options):
        with self.lock:
            if self.stopflag.is_set():
                raise RuntimeError('Остановлено.')
            self.wire.write((line + '\n').encode('ascii'))
        self.wait(**wait_options)

    def move_pen(self, down):
        self.send(DOWN if down else UP)
        self.wait(True)
        self.pen = 'down' if down else 'up'

    def check_existing_origin(self):
        # G21 selects command units; $13 separately controls status-report units.
        settings = []
        self.send('$$', collect=settings)
        values = [line.split(' ')[0] for line in settings]
        if '$13=0' in values:
            self.report_scale = 1.0
        elif '$13=1' in values:
            self.report_scale = 25.4
        else:
            raise ControllerState('unzeroed', 'Переезд отменён: контроллер не сообщил единицы координат ($13). Проверь привязку в панели машины.')
        self.check_work_position()

    def check_work_position(self):
        self.offset = self.work_xy = None
        for _ in range(35):
            self.wait(True, connecting=True)
            if self.work_xy is not None:
                x, y = (v * self.report_scale for v in self.work_xy)
                if -0.05 <= x <= WIDTH + .05 and -0.05 <= y <= HEIGHT + .05:
                    return
                raise ControllerState('unzeroed', f'Переезд отменён: рабочая позиция X{x:.2f} Y{y:.2f} мм вне поля 210 × 300 мм. Восстанови привязку в панели машины.')
            time.sleep(.12)
        raise ControllerState('unzeroed', 'Переезд отменён: нет рабочего положения WPos или пары MPos и WCO.')

    def park(self):
        self.check_existing_origin()
        self.send('G21')
        self.send('G90')
        self.move_pen(False)
        self.finish_park(units_checked=True)

    def finish_park(self, units_checked=False):
        # Wait for the last lift and check current work coordinates before any XY move.
        if units_checked:
            self.check_work_position()
        else:
            self.wait(True)
            self.check_existing_origin()
        if max(map(abs, self.work_xy)) * self.report_scale <= 0.0005:
            return
        self.send(PARK)
        self.wait(True)
        if self.work_xy is None or max(map(abs, self.work_xy)) * self.report_scale > 0.05:
            raise RuntimeError('После парковки контроллер сообщил ненулевой XY. Проверь рабочую привязку: ' + self.report)

    def pause_at_checkpoint(self):
        if not self.pause_requested.is_set():
            return False
        # All acknowledged moves must finish before the checkpoint is usable.
        self.wait(True)
        self.move_pen(False)
        return True

    def print_page(self):
        page = self.pages[self.index]
        total = sum(len(path) for path in page)
        completed = sum(len(path) for path in page[:self.stroke]) + self.point
        self.send('G21')
        self.send('G90')
        self.move_pen(False)
        while self.stroke < len(page):
            path = page[self.stroke]
            if self.pause_at_checkpoint():
                return 'paused'
            x, y = path[max(0, self.point - 1)]
            self.send(f'G1 X{x:.3f} Y{y:.3f} F4500')
            self.send(DOWN)
            self.pen = 'down'
            self.send(f'G1 F{self.speed}')
            if self.point == 0:
                self.point = 1
                completed += 1
            while self.point < len(path):
                if self.pause_at_checkpoint():
                    return 'paused'
                x, y = path[self.point]
                self.send(f'G1 X{x:.3f} Y{y:.3f}')
                self.point += 1
                completed += 1
                self.percent = min(99, 100 * completed // total)
            self.send(UP)
            self.pen = 'up'
            self.stroke += 1
            self.point = 0
        self.finish_park()
        self.percent = 100
        self.index += 1
        self.stroke = self.point = 0
        return 'done' if self.index == len(self.pages) else 'ready'

    def run(self, action, args):
        with self.lock:
            if action == 'pause' and self.phase == 'printing':
                self.pause_requested.set()
                self.phase = 'pausing'
                return
            if action == 'stop':
                self.stopflag.set()
                self.phase = 'fault'
                self.pen = 'unknown'
                self.error = 'Остановлено. Подключись заново и проверь ноль.'
                if self.wire:
                    try:
                        self.wire.write(b'!')
                        self.wire.write(b'\x18')
                    except OSError:
                        pass
                return
            if self.thread and self.thread.is_alive():
                raise ValueError('Дождись окончания операции.')
            if action == 'disconnect':
                if self.wire:
                    self.wire.close()
                self.wire = None
                self.phase = 'offline'
                self.error = self.kind = self.jobname = ''
                self.pages = []
                self.labels = []
                self.index = self.percent = 0
                return
            previous = self.phase
            states = {'connect': ['offline', 'fault'], 'zero': ['unzeroed', 'idle', 'done'], 'prepare': ['idle', 'done'], 'next': ['ready'], 'cancel': ['ready'], 'jog': ['unzeroed']}
            states.update({
                'park': ['idle','ready','paused','done','unzeroed'],
                'penup': ['idle','ready','paused','done','unzeroed'],
                'pendown': ['idle','ready','paused','done','unzeroed'],
                'resume': ['paused'], 'restart': ['paused'], 'recover': ['alarm'],
                'homing': ['alarm','unzeroed'], 'status': ['alarm','interlocked','unzeroed'],
            })
            if self.phase not in states.get(action, []):
                raise ValueError('Эта команда сейчас недоступна.')
            if action in ('next','resume','restart') and (args.get('jobid') != self.jobid or args.get('index') != self.index):
                raise ValueError('Очередь уже изменилась. Проверь номер следующей страницы.')
            if action == 'jog':
                direction = args.get('direction')
                jogs = {'left': (-1, 0), 'right': (1, 0), 'up': (0, 1), 'down': (0, -1)}
                if direction not in jogs or args.get('step') not in (1, 5):
                    raise ValueError('Проверь шаг позиционирования.')
                dx, dy = (v * args['step'] for v in jogs[direction])
            if action == 'prepare':
                validate(args['pages'], args['speed'])
                labels = args.get('labels', list(range(1, len(args['pages']) + 1)))
                if not isinstance(labels, list) or len(labels) != len(args['pages']) or (not all((isinstance(n, int) and n > 0 for n in labels))):
                    raise ValueError('Неверные номера страниц.')
                self.jobid = uuid.uuid4().hex
                self.labels = labels
                self.jobname = str(args.get('name', ''))[:100]
                self.percent = 0
                self.pages = args['pages']
                self.speed = args['speed']
                self.index = 0
            if action in ('prepare','restart'):
                self.stroke = self.point = 0
            if action in ('next','resume'):
                self.pause_requested.clear()
            if action in ('recover','homing') or (action=='park' and previous=='unzeroed'):
                if args.get('confirmed') is not True:
                    raise ValueError('Подтверди операцию в окне плоттера.')
            if action == 'cancel':
                self.pages = []
                self.index = self.percent = 0
                self.phase = 'idle'
                return
            self.phase = 'printing' if action in ('next','resume') else 'busy'
            self.error = ''
            self.stopflag.clear()

            def worker():
                try:
                    if action in ('park','penup','pendown','jog','restart','prepare','resume','next'):
                        self.wait(True, connecting=True)
                    if action == 'connect':
                        if self.wire:
                            self.wire.close()
                        self.wire = None
                        self.pages = []
                        self.labels = []
                        self.jobname = ''
                        self.index = self.percent = 0
                        self.report = ''
                        self.offset = self.work_xy = None
                        self.pen = 'unknown'
                        self.kind = args['kind']
                        self.wire = Demo() if self.kind == 'demo' else Wire(self.kind, args.get('address', ''))
                        self.wait(True, connecting=True, allow_banner=True)
                        if args.get('autoPark') is True:
                            self.park()
                            phase = 'idle'
                        else:
                            phase = 'unzeroed'
                    elif action == 'status':
                        self.wait(True, connecting=True)
                        phase = 'unzeroed'
                    elif action == 'recover':
                        self.offset = self.work_xy = None
                        self.send('$X', recovery=True)
                        self.wait(True)
                        phase = 'unzeroed'
                    elif action == 'homing':
                        settings = []
                        self.send('$$', collect=settings, recovery=True)
                        if not any(line.split(' ')[0] == '$22=1' for line in settings):
                            self.error = 'Контроллер не подтвердил включённый поиск по концевикам ($22=1). Используй штатную калибровку.'
                            phase = previous
                        else:
                            self.offset = self.work_xy = None
                            self.send('$H', timeout=120, recovery=True)
                            self.wait(True)
                            phase = 'unzeroed'
                    elif action in ('penup','pendown'):
                        self.send('G21')
                        self.send('G90')
                        self.move_pen(action=='pendown')
                        phase = previous
                    elif action in ('park','restart'):
                        self.park()
                        if action == 'restart':
                            self.percent = 0
                            phase = 'ready'
                        else:
                            phase = 'idle' if previous=='unzeroed' else previous
                    elif action == 'jog':
                        for cmd in ('G21', 'G90', UP, 'G91', f'G1 X{dx} Y{dy} F600', 'G90'):
                            self.send(cmd)
                        self.wait(True)
                        phase = 'unzeroed'
                    elif action == 'zero':
                        self.wait(True)
                        self.offset = self.work_xy = None
                        for cmd in ('G21', 'G90', UP, 'G92 X0 Y0'):
                            self.send(cmd)
                        self.wait(True)
                        self.pen = 'up'
                        phase = 'idle'
                    elif action == 'prepare':
                        self.park()
                        phase = 'ready'
                    elif action in ('next','resume'):
                        phase = self.print_page()
                    with self.lock:
                        if not self.stopflag.is_set():
                            self.phase = phase
                except ControllerState as e:
                    with self.lock:
                        if self.stopflag.is_set():
                            return
                        self.phase = e.phase
                        self.error = str(e)
                        self.pen = 'unknown'
                except Exception as e:
                    # On transport/stream failure request a hold. A reset can invalidate position.
                    if self.wire and action in ('next','resume','park','prepare','jog','restart','homing'):
                        try:
                            self.wire.write(b'!')
                        except Exception:
                            pass
                    self.phase = 'fault'
                    self.error = str(e) if not isinstance(e, ImportError) else 'Для USB установи pyserial. Команда есть в инструкции.'
            self.thread = threading.Thread(target=worker, daemon=True)
            self.thread.start()
