# Quectel Pi M2 Educational Robot

English | [中文](README_zh.md)

This project is a visual programming platform for an educational robot built on the Quectel Pi M2. Drag and connect Blockly blocks in a browser to write programs that control the robot’s motion, use its sensors, and integrate software with hardware. Built-in examples and accompanying lesson guides help you learn programming, robot control, and machine vision.

## Robot and Web Interface
![Assembled Educational Robot](docs/images/Car.jpg)
![Educational Robot Web Interface](docs/images/main-page-en.png)

## Features

- Create and edit programs by dragging Blockly blocks.
- Control the mecanum-wheel chassis in six directions, with timed or continuous motion.
- Generate Python example code in real time.
- Preview the camera feed, detect colors, and calibrate color thresholds.
- Control the camera mount, search for objects, and track them.
- Use vision-based line following, ultrasonic ranging, smart obstacle avoidance, and automatic parking.
- Control RGB lights and the buzzer.
- Explore 12 built-in examples with accompanying lesson guides.
- Switch the interface between English and Chinese.
- Control the robot from the web and start the services automatically at boot.

## Hardware Requirements

| Hardware | Quantity |
| --- | :---: |
| Quectel Pi M2 controller board | 1 |
| Hiwonder robot car (standard edition) | 1 set |

## Hardware Wiring

**Signal connection:** Align the expansion board’s 40-pin female socket with the Quectel Pi M2’s 40-pin male header. Match pin 1, seat the connector fully, and make sure it is not offset by one pin. Serial communication uses the UART pins on the header (pins 8 and 10, `/dev/ttyS1`), so no extra wiring is needed. The expansion board handles the logic levels.

**Motor connection:** Plug the four motors directly into the M1–M4 interfaces on the expansion board. The motor mapping is front left (FL) to M1, front right (FR) to M2, rear right (RR) to M4, and rear left (RL) to M3. Turn off power before plugging or unplugging motor cables. Do not disconnect the 40-pin header while commands are being sent.

![Hardware Wiring Diagram](docs/images/Wiring%20Diagram-EN.jpg)

## Runtime Environment

### Board Runtime

- Hardware: Quectel Pi M2
- Operating system: Debian 13
- Python: 3.10 or later
- Browser: Chrome, Edge, or Chromium

### Frontend Build Environment (Optional)

- Node.js: v24.22.3
- npm: 11.19.1
- Blockly: 13.5.1
- Vite: 8.4.2

The project includes a prebuilt frontend. No rebuild is needed for deployment.

## Quick Start

### 1. Get the Project Code

```bash
git clone https://github.com/Quectel-Pi/demo-educational-robot.git
cd demo-educational-robot
```

### 2. Install M2 Runtime Dependencies

On the Quectel Pi M2 development board, run:

```bash
apt-get update
apt-get install -y python3 python3-opencv python3-numpy python3-serial python3-smbus2 v4l-utils iproute2 util-linux
```

### 3. Deploy the Project

Connect the M2 board to your Windows computer, verify the ADB connection, and open the project directory you just cloned:

```powershell
adb shell "mkdir -p /root/demo-educational-robot"
adb push . /root/demo-educational-robot/
```

### 4. Start the Services

Open a shell on the M2 board:

```bash
adb shell
cd /root/demo-educational-robot
bash run.sh
```

### 5. Open the Web Interface

#### Option 1: Connect over USB

Make sure your computer is connected to the M2 board over USB, then run this command on your computer:

```bash
adb forward tcp:8080 tcp:8080
```

Open the following address in your computer’s browser:

http://127.0.0.1:8080/

#### Option 2: Connect over the Local Network

Connect your computer and the M2 board to the same local network, or enable your computer’s mobile hotspot and connect the M2 board to it.

On the M2 board, run the following command to find its IP address:

```bash
hostname -I
```

If the board’s local IP address is `192.168.1.100`, open the following address in your computer’s browser:

```text
http://192.168.1.100:8080/
```

Use the actual local IP address assigned to your board.

## Optional: Frontend Development and Rebuild

## Frontend Build (Optional)

The project includes a prebuilt frontend, so no rebuild is needed for normal deployment.
If you need to modify the frontend source, install Node.js and npm on your development machine, then run these commands from the project root:

```bash
npm --prefix frontend ci
npm --prefix frontend run build
```
When the build finishes, replace the entire `frontend/dist/` directory in the project on the M2 board with the generated directory.

## Project Structure

```text
demo-educational-robot/
├── frontend/                      # Browser application and Vite build configuration
│   ├── src/                       # Blockly editor, localization, device panels, and simulator
│   │   ├── api/                   # Backend API client
│   │   ├── blockly/               # Block definitions, toolbox, workspace, and Python example generation
│   │   ├── buzzer/                # Buzzer panel and commands
│   │   ├── i18n/                  # English and Chinese interface strings
│   │   ├── lighting/              # RGB lighting panel and color settings
│   │   ├── simulator/             # Block program compilation and browser simulation
│   │   ├── vision/                # Camera preview, calibration, tracking, and sensor panels
│   │   ├── hardware-run.js         # Board program control and status polling
│   │   ├── main.js                 # Frontend application entry point
│   │   └── project.js              # JSON project import and export
│   ├── examples/                  # Lesson programs, course guides, and an example JSON project
│   │   ├── courses.js             # 12 built-in lesson examples
│   │   ├── course-guides.js        # Accompanying lesson guides
│   │   └── basic_motion.json       # Basic motion example project
│   ├── dist/                      # Prebuilt frontend and local Blockly media
│   └── scripts/                   # M2 frontend gateway and Vite API proxy
│       ├── serve-m2.py             # Serves static pages and forwards backend API requests
│       └── vision-proxy.js         # API proxy for Vite development and preview
├── backend/                       # Python services and hardware integration
│   ├── api/                       # HTTP API and service entry point
│   │   └── vision_api.py           # HTTP API routes and backend service entry point
│   ├── robot/                     # Blockly execution, motion, vision, and peripheral control
│   │   ├── buzzer/                # Buzzer control
│   │   ├── gimbal/                # Camera tilt and tracking
│   │   ├── hardware/              # M2 hardware integration and camera task management
│   │   ├── lighting/              # RGB lighting control
│   │   ├── line_follow/           # Vision-based line-following control and task scheduling
│   │   ├── motion/                # Chassis motion control
│   │   ├── sensors/               # Infrared line-following and ultrasonic drivers and services
│   │   ├── vision/                # Camera capture, color detection, object tracking, and black-line detection
│   │   └── program.py             # Blockly program validation and execution
│   └── vendor/                    # Bundled Hiwonder controller SDK
│       └── hiwonder/              # Serial communication SDK for the Hiwonder controller
├── config/                        # Camera, color recognition, and line-following configuration
│   ├── vision.json                # Camera, color detection, and vision calibration settings
│   └── line_follow.json            # Vision-based line detection and control parameters
├── docs/                          # Third-party licenses and notices
│   ├── LICENSE-Apache-2.0.txt       # Full Apache 2.0 license text
│   └── THIRD-PARTY-LICENSES.txt    # Third-party license notices for the prebuilt frontend
├── run.sh                         # M2 service installation and management
├── README.md                      # English project documentation
└── README_zh.md                   # Chinese project documentation
```


## Demonstration

- [Educational Robot Demo – Hardware Operation and Blockly Web Programming](docs/images/educational-robot.mp4)

## Issue Reporting
If you encounter any issues while using this project, please visit the [Quectel Official Forum](https://forumschinese.quectel.com/c/quectel-pi/58) for technical support. Our technical support team will be happy to assist you. We also welcome Issues and Pull Requests to help improve this project.