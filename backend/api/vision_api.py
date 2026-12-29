"""Local-only JSON vision API, without a web framework or independent UI.

Run from the project root: python -m backend.api.vision_api
"""

import argparse
from contextlib import nullcontext
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import signal
from threading import RLock
from urllib.parse import urlsplit

from backend.robot.gimbal.tilt import TiltConfig, TiltController
from backend.robot.gimbal.tracking import TiltTracking, TrackingConfig, TrackingConflict
from backend.robot.motion.chassis import Chassis
from backend.robot.program import Program, ProgramConflict
from backend.robot.sensors.ultrasonic_service import UltrasonicService
from backend.robot.lighting import Lighting
from backend.robot.line_follow.task import LineConflict, LineTask
from backend.robot.buzzer import Buzzer, BuzzerConflict, BuzzerWriteError
from backend.robot.vision import CAMERA_CONTROLS_PATH, VISION_CONFIG_PATH
from backend.robot.vision.ball_follow import BallFollow
from backend.robot.vision.vision_service import StaleFrame, VisionService


def make_handler(service, tracking=None, ultrasonic=None, ball_follow=None, *, program_chassis=None, lighting=None, buzzer=None, line=None):
    gate = RLock()
    web_owner = object()

    def read_vision(image=False):
        result = service.snapshot(image)
        if tracking is not None:
            result['tracking'] = tracking.snapshot()
        if ball_follow is not None:
            result['ball_follow'] = ball_follow.snapshot()
        if line is not None:
            result['line_follow'] = line.snapshot()
        return result

    def camera(enabled):
        if type(enabled) is not bool:
            raise ValueError('enabled 必须为布尔值')
        with gate:
            try:
                if not enabled and line is not None and line.blocks_control():
                    line.stop()
            finally:
                with ball_follow.lock if ball_follow is not None else nullcontext():
                    with tracking.lock if tracking is not None else nullcontext():
                        service.set_camera(enabled)
                        if tracking is not None and not enabled:
                            tracking.vision_changed(closed=True)
                    if ball_follow is not None and not enabled:
                        ball_follow.vision_changed()
        return service.snapshot()

    def mode(value):
        with gate, ball_follow.lock if ball_follow is not None else nullcontext():
            if line is not None and service.task != 'color':
                raise LineConflict('Select color recognition before changing colors')
            with tracking.lock if tracking is not None else nullcontext():
                old_mode = service.snapshot()['mode'] if ball_follow is not None else None
                service.set_mode(value)
                result = service.snapshot()
                if tracking is not None and result['state'] != 'streaming':
                    tracking.vision_changed()
            if ball_follow is not None and (result['mode'] != old_mode or result['state'] != 'streaming'):
                ball_follow.vision_changed()
        return result

    def switch_task(task):
        if task not in ('color', 'line'):
            raise ValueError('Expected vision task color or line')
        with gate:
            if task == service.task:
                return
            if task == 'color':
                line.stop()
            else:
                if tracking is not None:
                    with tracking.lock:
                        tracking.action({'action': 'stop'})
                        tracking.vision_changed()
                if program is not None:
                    stop_program_motion()
                if ball_follow is not None:
                    with ball_follow.lock:
                        if ball_follow.active or ball_follow.stop_status == 'unconfirmed':
                            result = ball_follow.action({'action': 'stop'})
                            if result['stop_status'] != 'sent_unverified':
                                raise RuntimeError(f"Motor stop unconfirmed: {result['error'] or 'ball follow'}")
            service.set_task(task)

    def stop_program_motion():
        try:
            program._stop_chassis()
        except (OSError, RuntimeError) as exc:
            raise RuntimeError(f'Motor stop unconfirmed: {exc}') from exc

    def line_action(data, owner=None):
        action = data.get('action')
        with gate:
            if action == 'configure':
                return line.configure({key: value for key, value in data.items() if key != 'action'})
            if set(data) != {'action'}:
                raise ValueError('Invalid line following fields')
            if action == 'stop':
                if owner is not None and line.blocks_control() and line.owned(owner) is None:
                    raise LineConflict('Line following is owned by another task, so use the panel Stop')
                return line.stop(owner=owner)
            if action != 'start':
                raise ValueError('Invalid line following action')
            camera_state = service.snapshot()
            if not camera_state.get('enabled') or camera_state['state'] in ('error', 'stale'):
                raise LineConflict('Open a working camera before starting line following')
            # A previous switch can leave the line preview selected while ordinary motion runs.
            if service.task != 'line':
                switch_task('line')
            elif program is not None:
                stop_program_motion()
            if owner is not None:
                program._check()
            return line.start(web_owner if owner is None else owner)

    program = Program(ball_follow, ultrasonic, program_chassis, camera, mode, read_vision, tracking,
                      lighting=lighting, buzzer=buzzer, line=line, line_action=line_action,
                      switch_task=switch_task, control_lock=gate) if program_chassis else None

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def setup(self):
            super().setup()
            self.connection.settimeout(10)

        def respond(self, status, content):
            body = json.dumps(content, ensure_ascii=False, allow_nan=False).encode('utf-8')
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.end_headers()
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def local_request(self):
            hosts = {f'127.0.0.1:{self.server.server_port}', f'localhost:{self.server.server_port}'}
            host = self.headers.get('Host')
            origin = self.headers.get('Origin')
            return host in hosts and (origin is None or origin == f'http://{host}')

        def _dispatch(self, post=False):
            if not self.local_request():
                self.respond(403, {'error': '只允许本机视觉服务地址'})
                return
            path = urlsplit(self.path).path
            try:
                if not post:
                    if path in ('/api/frame', '/api/status'):
                        result = read_vision(path == '/api/frame')
                    elif path in ('/api/program/status', '/api/program/logs') and program is not None:
                        result = program.snapshot()
                        if path.endswith('/logs'):
                            result = {'id': result['id'], 'logs': result['logs']}
                    elif path == '/api/colors':
                        result = service.colors()
                    elif path == '/api/camera/controls':
                        result = service.controls()
                    elif path == '/api/ultrasonic' and ultrasonic is not None:
                        result = ultrasonic.snapshot()
                    elif path == '/api/lighting' and lighting is not None:
                        result = lighting.snapshot()
                    elif path == '/api/buzzer' and buzzer is not None:
                        result = buzzer.snapshot()
                    elif path == '/api/line-follow' and line is not None:
                        with gate:
                            sample = service.snapshot()
                            result = {**line.snapshot(), 'task': sample['task'], 'detection': sample.get('line'),
                                      'fps': sample.get('fps')}
                    else:
                        self.respond(404, {'error': 'Not found'})
                        return
                else:
                    if self.headers.get('Transfer-Encoding') is not None:
                        raise ValueError('Transfer-Encoding is not supported')
                    length = int(self.headers.get('Content-Length', '0'))
                    if not 0 < length <= 8192 or self.headers.get_content_type() != 'application/json':
                        raise ValueError('Expected a small JSON body')
                    raw = self.rfile.read(length)
                    if len(raw) != length:
                        raise ValueError('Incomplete JSON body')
                    def invalid_number(value):
                        raise ValueError(f'Invalid JSON number: {value}')
                    data = json.loads(raw, parse_constant=invalid_number)
                    if not isinstance(data, dict):
                        raise ValueError('Expected a JSON object')
                    if path == '/api/program/run' and program is not None and set(data) == {'id', 'program'}:
                        result = program.run(data['program'], data['id'])
                    elif path == '/api/program/heartbeat' and program is not None and set(data) == {'id'}:
                        if not isinstance(data['id'], str) or not 1 <= len(data['id']) <= 64:
                            raise ValueError('Invalid program request ID')
                        result = program.heartbeat(data['id'])
                    elif path == '/api/program/stop' and program is not None and set(data) <= {'id'}:
                        result = program.stop(data.get('id'))
                    elif path == '/api/tracking' and tracking is not None:
                        with gate, tracking.lock:
                            action = data.get('action')
                            if line is not None and (action == 'start' and service.task != 'color'
                                                     or action == 'manual' and line.blocks_control()):
                                raise LineConflict('Stop line following or select color recognition first')
                            result = tracking.action(data)
                    elif path == '/api/ball-follow' and ball_follow is not None:
                        with gate, ball_follow.lock:
                            if line is not None and (line.blocks_control() or service.task == 'line' and data.get('action') == 'start'):
                                raise LineConflict('Stop line following or select color recognition first')
                            if program is not None:
                                current = program.snapshot()
                                stop_tracking = data == {'action': 'stop'} and (ball_follow.active or ball_follow.stop_status == 'unconfirmed')
                                if (current['active'] and not stop_tracking
                                        or data.get('action') == 'start' and current['stop_status'] == 'unconfirmed'):
                                    raise ProgramConflict('Blockly program owns the chassis or its stop is unconfirmed')
                            result = ball_follow.action(data)
                    elif path == '/api/ultrasonic' and ultrasonic is not None:
                        result = ultrasonic.action(data)
                    elif path == '/api/lighting' and lighting is not None:
                        result = lighting.action(data)
                    elif path == '/api/buzzer' and buzzer is not None:
                        result = buzzer.action(data)
                    elif path == '/api/line-follow' and line is not None:
                        result = line_action(data)
                    elif path == '/api/vision-task' and line is not None and set(data) == {'task'}:
                        with gate:
                            switch_task(data['task'])
                            result = read_vision()
                    elif path == '/api/camera':
                        result = camera(data.get('enabled'))
                    elif path == '/api/mode':
                        result = mode(data.get('mode'))
                    elif path == '/api/colors':
                        with gate, ball_follow.lock if ball_follow is not None else nullcontext():
                            if line is not None and service.task != 'color':
                                raise LineConflict('Select color recognition before editing colors')
                            with tracking.lock if tracking is not None else nullcontext():
                                result = service.update_colors(data)
                                if tracking is not None:
                                    tracking.vision_changed()
                            if ball_follow is not None:
                                ball_follow.vision_changed()
                    elif path == '/api/calibration':
                        for flag in ('stop', 'raw_only'):
                            if flag in data and type(data[flag]) is not bool:
                                raise ValueError(f'{flag} 必须为布尔值')
                        result = service.calibration_frame(data)
                    elif path == '/api/calibration/sample':
                        result = service.pick_color(data)
                    elif path == '/api/camera/controls':
                        result = service.controls(data)
                    else:
                        self.respond(404, {'error': 'Not found'})
                        return
            except TrackingConflict as exc:
                self.respond(409, {'error': str(exc), 'code': exc.code})
                return
            except (StaleFrame, ProgramConflict, BuzzerConflict, LineConflict) as exc:
                self.respond(409, {'error': str(exc)})
                return
            except BuzzerWriteError as exc:
                self.respond(503, {'error': str(exc), 'code': exc.status})
                return
            except (ValueError, UnicodeError, RecursionError) as exc:
                self.respond(400, {'error': str(exc)})
                return
            except (OSError, RuntimeError) as exc:
                self.respond(503, {'error': str(exc)})
                return
            self.respond(200, result)

        def do_GET(self):
            self._dispatch()

        def do_POST(self):
            self._dispatch(post=True)

    Handler.program = program
    return Handler


def open_tilt(duration_s):
    from backend.robot.hardware.m2_board import get_board

    return TiltController(get_board(), TiltConfig(channel=1, duration_s=duration_s))


def open_chassis():
    from backend.robot.hardware.m2_board import get_board

    return Chassis(get_board())


def main(argv=None):
    from backend.robot.hardware.camera_task import claim_camera_task

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', type=Path, default=VISION_CONFIG_PATH)
    parser.add_argument('--controls-profile', type=Path, default=CAMERA_CONTROLS_PATH)
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--enable-programs', action='store_true', help='Enable Blockly hardware execution on loopback')
    args = parser.parse_args(argv)
    if not 1 <= args.port <= 65535:
        parser.error('port must be within 1–65535')

    def on_term(*_):
        raise KeyboardInterrupt

    previous = signal.signal(signal.SIGTERM, on_term)
    chassis = lru_cache(maxsize=1)(open_chassis)
    buzzer = Buzzer()
    try:
        line_config = json.loads((VISION_CONFIG_PATH.parent / 'line_follow.json').read_text(encoding='utf-8-sig'))
        with claim_camera_task(), VisionService(args.config, controls_path=args.controls_profile,
                                                line_vision=line_config['vision']) as service:
            config = TrackingConfig(**service.config.get('tracking', {}))
            with TiltTracking(service, lambda: open_tilt(config.duration_s), config) as tracking:
                with UltrasonicService() as ultrasonic, BallFollow(
                    service, chassis, **service.config.get('ball_follow', {})) as ball_follow, LineTask(
                        service, chassis, line_config) as line:
                    handler = make_handler(service, tracking, ultrasonic, ball_follow,
                                           program_chassis=chassis if args.enable_programs else None,
                                           lighting=Lighting(), buzzer=buzzer, line=line)
                    with ThreadingHTTPServer(('127.0.0.1', args.port), handler) as server:
                        print(f'Vision API ready on 127.0.0.1:{args.port}; camera is off', flush=True)
                        try:
                            server.serve_forever()
                        finally:
                            if handler.program is not None:
                                handler.program.close()
    except KeyboardInterrupt:
        pass
    finally:
        try:
            buzzer.close()
        finally:
            signal.signal(signal.SIGTERM, previous)


if __name__ == '__main__':
    main()