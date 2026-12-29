#!/bin/bash
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 022

fail() { printf '错误：%s\n' "$*" >&2; exit 1; }
usage() { printf '用法：bash run.sh [status|stop|restart|uninstall]\n'; }
action=${1-install}
(( $# <= 1 )) || { usage >&2; exit 2; }
case "$action" in
    -h|--help) usage; exit 0 ;;
    install|status|stop|restart|uninstall) ;;
    *) usage >&2; exit 2 ;;
esac

[[ $(uname -s) == Linux && -d /run/systemd/system ]] || fail '请在运行 systemd 的 M2 Linux 系统上执行。'
script=$(realpath -- "${BASH_SOURCE[0]}")
root=${script%/*}
case "$root" in
    *[[:cntrl:]]*|*[[:space:]\\]) fail '部署目录不能包含控制字符，或以空白、反斜杠结尾。' ;;
esac
unit_dir=/etc/systemd/system
backend=educational-robot-backend.service
frontend=educational-robot-frontend.service
units=("$backend" "$frontend")
python=/usr/bin/python3
owner="# Managed by demo-educational-robot run.sh: $root"
cd -- "$root"

if [[ $action != status ]]; then
    printf -v quoted_script '%q' "$script"
    (( EUID == 0 )) || fail "需要管理员权限，请执行 sudo bash $quoted_script ${1-}"
    command -v flock >/dev/null || fail '缺少 flock（util-linux）。'
    exec 9>/run/educational-robot-deploy.lock
    flock -n 9 || fail '已有部署操作正在执行，请稍后重试。'
fi

# Check both names before touching either one. Never adopt another deployment.
managed=()
for unit in "${units[@]}"; do
    file=$unit_dir/$unit
    info=$(systemctl show --all -p LoadState -p ActiveState -p FragmentPath -p DropInPaths "$unit") ||
        grep -Fxq 'LoadState=not-found' <<< "$info" || fail "无法查询 $unit。"
    grep -Fxq 'DropInPaths=' <<< "$info" || fail "$unit 有额外的 systemd 配置，请先核对。"
    if [[ -e $file || -L $file ]]; then
        [[ -f $file && ! -L $file && $(head -n 1 -- "$file") == "$owner" ]] ||
            fail "$file 不属于当前部署目录，不会覆盖或移除。"
        grep -Fxq "FragmentPath=$file" <<< "$info" || fail "$unit 的实际配置不在 $file。"
        managed+=("$unit")
    else
        existing=$(systemctl list-unit-files --no-legend --type=service) || fail "无法检查同名服务 $unit。"
        grep -Fxq 'LoadState=not-found' <<< "$info" && grep -Fxq 'ActiveState=inactive' <<< "$info" &&
            ! awk -v unit="$unit" '$1 == unit { found=1 } END { exit !found }' <<< "$existing" ||
            fail "系统已有同名服务 $unit，不会接管。"
    fi
done

require_runtime() {
    [[ -x $python ]] || fail '缺少系统 Python：请由管理员准备 /usr/bin/python3（3.10 或更新）。'
    "$python" -IB -c 'import sys; sys.exit(sys.version_info < (3, 10))' || fail '系统 Python 需为 3.10 或更新。'
    command -v ip >/dev/null && command -v ss >/dev/null || fail '缺少 ip 或 ss（iproute2）。'
}

preflight() {
    require_runtime
    local missing=0 module symbols package unit port listeners
    while read -r module symbols package; do
        if ! "$python" -IB -c "from $module import $symbols"; then
            printf '缺少或无法加载 %s（系统依赖包：%s）。\n' "$module" "$package" >&2
            missing=1
        fi
    done <<'DEPS'
cv2 VideoCapture,CAP_V4L2 python3-opencv
numpy ndarray python3-numpy
serial Serial python3-serial
smbus2 SMBus,i2c_msg python3-smbus2
DEPS
    [[ -x /usr/bin/v4l2-ctl ]] || { printf '缺少 /usr/bin/v4l2-ctl（v4l-utils）。\n' >&2; missing=1; }
    (( missing == 0 )) || fail '请由管理员使用设备镜像对应的软件包或离线包补齐依赖，再重试；本脚本不会安装软件。'

    "$python" -IB - <<'PY' || fail '部署文件或设备预检失败。'
import json
import os
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlsplit

def require_file(path):
    if not path.is_file() or not os.access(path, os.R_OK) or not path.stat().st_size:
        raise ValueError(f'缺少、不可读或为空：{path}')

class BuildIndex(HTMLParser):
    assets = {'script': set(), 'stylesheet': set(), 'modulepreload': set()}

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        kind = 'script' if tag == 'script' else attrs.get('rel') if tag == 'link' else None
        ref = attrs.get('src' if tag == 'script' else 'href')
        if kind in self.assets and ref:
            url = urlsplit(ref)
            path = (dist / unquote(url.path)).resolve()
            if url.scheme or url.netloc or not path.is_relative_to(dist):
                raise ValueError(f'前端资源必须位于构建目录内：{ref}')
            require_file(path)
            self.assets[kind].add(path)

try:
    for name in ('backend/api/vision_api.py', 'backend/vendor/hiwonder/ros_robot_controller_sdk.py',
                 'frontend/scripts/serve-m2.py', 'config/vision.json', 'config/line_follow.json'):
        require_file(Path(name))
    config = Path('config')
    configs = {name: json.loads((config / f'{name}.json').read_text(encoding='utf-8-sig'))
               for name in ('vision', 'line_follow')}
    camera = Path(configs['vision']['camera']['device'])
    if not camera.is_absolute() or not camera.is_relative_to('/dev'):
        raise ValueError(f'请在 config/vision.json 中配置 /dev 下的摄像头设备：{camera}')
    dist = Path('frontend/dist').resolve()
    index = dist / 'index.html'
    require_file(index)
    page = BuildIndex()
    page.feed(index.read_text(encoding='utf-8-sig'))
    if not page.assets['script'] or not page.assets['stylesheet']:
        raise ValueError('前端首页没有构建后的 JS 或 CSS；请完整复制 frontend/dist。')
    for name in ('blockly-media/1x1.gif', 'blockly-media/click.mp3'):
        require_file(dist / name)
    unavailable = [str(path) for path in (camera, Path('/dev/ttyS1'), Path('/dev/i2c-3'))
                   if not path.is_char_device() or not os.access(path, os.R_OK | os.W_OK)]
    if unavailable:
        raise ValueError('设备不存在、不是字符设备或不可读写：' + '、'.join(unavailable))
    print(f'设备节点检查通过（未打开设备）：{camera}、/dev/ttyS1、/dev/i2c-3')
except (OSError, KeyError, TypeError, ValueError) as exc:
    raise SystemExit(str(exc)) from None
PY
    "$python" -EBs -m backend.api.vision_api --help >/dev/null || fail '后端模块无法加载。'
    "$python" -IB frontend/scripts/serve-m2.py --help >/dev/null || fail '前端网关无法加载。'
    for unit in "${units[@]}"; do
        port=8765
        [[ $unit != "$frontend" ]] || port=8080
        listeners=$(ss -H -ltnp "sport = :$port")
        if [[ -n $listeners ]]; then
            owns_port "$unit" "$port" || fail "端口 $port 已被其他进程监听，请先自行停止该进程；脚本不会终止它。"
        fi
    done
}

owns_port() {
    local pid listeners address=127.0.0.1
    [[ $1 != "$frontend" ]] || address=0.0.0.0
    pid=$(systemctl show -p MainPID --value "$1") || return 1
    [[ $pid =~ ^[1-9][0-9]*$ ]] || return 1
    listeners=$(ss -4H -ltnp "sport = :$2") || return 1
    awk -v local_address="$address:$2" -v owner_pid="pid=$pid," \
        '$4 == local_address && index($0, owner_pid) { found=1 } END { exit !found }' <<< "$listeners"
}

install_units() (
    workdir=${root//%/%%}  # WorkingDirectory= is a literal path, with systemd specifiers.
    staging=$(mktemp -d "$unit_dir/.educational-robot.XXXXXXXX")
    trap 'rm -f -- "$staging/$backend" "$staging/$frontend"; rmdir -- "$staging"' EXIT
    for unit in "${units[@]}"; do
        {
            printf '%s\n[Unit]\nDescription=Quectel Pi M2 %s\n' "$owner" "$unit"
            if [[ $unit == "$frontend" ]]; then
                printf 'Wants=%s\nAfter=%s\n' "$backend" "$backend"
            fi
            printf '\n[Service]\nType=exec\nWorkingDirectory=%s\n' "$workdir"
            printf 'Environment=PYTHONNOUSERSITE=1\nNoNewPrivileges=yes\n'
            if [[ $unit == "$backend" ]]; then
                printf 'ExecStart=%s -B -m backend.api.vision_api --port 8765 --enable-programs\n' "$python"
            else
                printf 'Environment=M2_GATEWAY_LAN=1\n'
                printf 'ExecStart=%s -B frontend/scripts/serve-m2.py --port 8080 --api-port 8765\n' "$python"
            fi
            printf 'Restart=on-failure\nRestartSec=2s\nKillSignal=SIGTERM\nTimeoutStopSec=30s\n\n[Install]\nWantedBy=multi-user.target\n'
        } > "$staging/$unit"
    done
    if command -v systemd-analyze >/dev/null; then
        systemd-analyze --generators=yes verify "$staging/$backend" "$staging/$frontend" || fail 'systemd 服务配置校验失败。'
    fi
    for unit in "${units[@]}"; do
        [[ -f $unit_dir/$unit ]] || ln -- "$staging/$unit" "$unit_dir/$unit"
    done
    rm -- "$staging/$backend" "$staging/$frontend"
    rmdir -- "$staging"
    trap - EXIT
    systemctl daemon-reload
)

healthy() {
    systemctl is-active --quiet "$backend" && systemctl is-active --quiet "$frontend" || return 1
    if (( EUID == 0 )); then
        owns_port "$backend" 8765 && owns_port "$frontend" 8080 || return 1
    fi
    "$python" -IB - <<'PY'
from http.client import HTTPConnection, HTTPException
import json
from pathlib import Path

def get(port, path, host='127.0.0.1'):
    conn = HTTPConnection(host, port, timeout=1)
    try:
        conn.request('GET', path)
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError(f'http://{host}:{port}{path}: HTTP {response.status}')
        return response.read()
    finally:
        conn.close()

try:
    for port in (8765, 8080):
        if 'active' not in json.loads(get(port, '/api/program/status')):
            raise ValueError(f'{port}: Blockly 状态响应无效')
    if get(8080, '/') != Path('frontend/dist/index.html').read_bytes():
        raise ValueError('前端首页与交付文件不一致')
except (OSError, ValueError, HTTPException) as exc:
    raise SystemExit(str(exc)) from None
PY
}

show_addresses() {
    local address iface cidr default_iface shown=0
    default_iface=$(ip -4 route show default | awk '{for (i=1;i<NF;i++) if ($i=="dev") {print $(i+1); exit}}')
    while read -r _ iface _ cidr _; do
        # Skip container bridges and VPNs unless they provide the default route.
        [[ $iface == "$default_iface" || -e /sys/class/net/$iface/device ]] || continue
        address=${cidr%/*}
        printf '局域网入口：http://%s:8080/（%s）\n' "$address" "$iface"
        shown=1
    done < <(ip -o -4 addr show up scope global)
    (( shown )) || printf '未检测到局域网 IPv4。请连接 Wi-Fi 或网线，再执行 bash run.sh status。\n'
}

show_status() {
    local unit
    printf '部署目录：%s\n' "$root"
    for unit in "${units[@]}"; do
        printf '%s：运行=%s，开机自启=%s\n' "$unit" \
            "$(systemctl is-active "$unit" || true)" "$(systemctl is-enabled "$unit" 2>/dev/null || true)"
    done
    show_addresses
}

wait_ready() {
    local attempt detail
    for ((attempt=0; attempt<20; attempt++)); do
        if detail=$(healthy 2>&1); then return 0; fi
        sleep 1
    done
    show_status
    [[ -z $detail ]] || printf '%s\n' "$detail" >&2
    fail "服务未通过健康检查。请查看 journalctl -u $backend -u $frontend -n 50 --no-pager。"
}

case "$action" in
    install)
        preflight
        (( ${#managed[@]} == 2 )) || install_units
        systemctl start "${units[@]}"
        wait_ready
        systemctl enable "${units[@]}"
        for unit in "${units[@]}"; do
            [[ $(systemctl is-enabled "$unit") == enabled ]] || fail "$unit 未永久启用。"
        done
        printf '两项服务已通过 HTTP 健康检查，开机自启已启用。\n'
        show_status
        ;;
    status)
        command -v ip >/dev/null || fail '缺少 ip（iproute2）。'
        show_status
        if (( ${#managed[@]} == 2 )); then
            require_runtime
            healthy || fail '服务未运行或 HTTP 健康检查失败。'
            printf 'HTTP 健康检查通过。\n'
        elif (( ${#managed[@]} )); then
            fail '服务安装不完整，请执行 bash run.sh 重试。'
        fi
        ;;
    stop)
        if (( ${#managed[@]} )); then systemctl stop "${managed[@]}"; fi
        printf '本项目服务已停止（未更改开机自启设置）。\n'
        ;;
    restart)
        (( ${#managed[@]} == 2 )) || fail '请先执行 bash run.sh 安装两项服务。'
        preflight
        systemctl stop "${units[@]}"
        systemctl start "${units[@]}"
        wait_ready
        printf '两项服务已重启并通过 HTTP 健康检查。\n'
        show_status
        ;;
    uninstall)
        if (( ${#managed[@]} )); then
            systemctl stop "${managed[@]}"
            systemctl disable "${managed[@]}"
            for unit in "${managed[@]}"; do rm -- "$unit_dir/$unit"; done
            systemctl daemon-reload
        fi
        printf '本项目服务未安装或已卸载；项目目录和数据未删除。\n'
        ;;
esac