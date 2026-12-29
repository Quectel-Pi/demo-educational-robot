# Quectel Pi M2 教育机器人

[English](README.md) | 中文

本项目是一款基于 Quectel Pi M2 的教育机器人可视化编程平台，采用 Blockly 图形化编程方式，用户通过浏览器拖拽和拼接积木即可完成程序设计，实现机器人运动控制、智能感知及软硬件交互。平台内置丰富的教学案例及配套课程解析，帮助用户轻松学习编程、机器人控制及机器视觉相关知识。

## 机器人实物与 Web 界面展示
![教育机器人整机实物图](docs/images/Car.jpg)
![教育机器人主页面](docs/images/main-page-zh.png)

## 功能特性

- 支持 Blockly 图形化编程，通过拖拽积木创建及编辑程序。
- 支持麦克纳姆轮底盘六方向运动、定时运动及持续运动。
- 支持实时生成Python示例代码。
- 支持摄像头预览、颜色识别及颜色阈值标定。
- 支持云台控制、物体寻找及物体追踪。
- 支持视觉循迹、超声波测距、智能避障及自动停车。
- 支持RGB灯光及蜂鸣器控制。
- 内置12个教学案例及配套课程解析。
- 支持中英文界面切换。
- 支持 Web 控制及开机自动启动。

## 硬件清单

| 硬件 | 数量 |
| --- | :---: |
| Quectel Pi M2 智能主控板 | 1 |
| 幻尔小车（标准版） | 1 套 |

## 硬件连接

**信号连接：** 将扩展板的 40pin 母座对准 Quectel Pi M2 的 40pin 公针对插，注意对准第1脚，插到底，不要错位一位。串口走 40pin 内的 UART 两脚（Pin8/Pin10，即 `/dev/ttyS1`），不需要额外接线，电平由扩展板处理。

**电机连接：** 四路电机直接插入扩展板 M1~M4 接口，本车接线为左前 LF=M1、右前 FR=M2、右后 RR=M4、左后 RL=M3，插拔电机线务必断电，发指令过程中不要拔 40pin。

![硬件接线图](docs/images/Wiring%20Diagram-ZH.jpg)

## 运行环境

### 板端运行环境

- 硬件平台：Quectel Pi M2
- 操作系统：Debian 13
- Python：3.10 及以上版本
- 浏览器：Chrome、Edge 或 Chromium

### 前端编译环境（可选）

- Node.js：v24.22.3
- npm：11.19.1
- Blockly：13.5.1
- Vite：8.4.2

本项目已提供前端编译产物，直接部署使用时无需重新编译前端。

## 快速开始

### 1. 获取项目代码

```bash
git clone https://github.com/Quectel-Pi/demo-educational-robot.git
cd demo-educational-robot
```

### 2. 安装 M2 运行依赖

在 Quectel Pi M2 开发板上执行：

```bash
apt-get update
apt-get install -y python3 python3-opencv python3-numpy python3-serial python3-smbus2 v4l-utils iproute2 util-linux
```

### 3. 部署项目

在 Windows 电脑上连接 M2 开发板，确认 ADB 连接正常，然后进入刚才克隆的项目目录：

```powershell
adb shell "mkdir -p /root/demo-educational-robot"
adb push . /root/demo-educational-robot/
```

### 4. 启动服务

进入 M2 开发板：

```bash
adb shell
cd /root/demo-educational-robot
bash run.sh
```

### 5. 访问 Web 页面

#### 方式一：通过 USB 连接访问

确保电脑与 M2 开发板通过 USB 连接，并在电脑端执行：

```bash
adb forward tcp:8080 tcp:8080
```

打开电脑浏览器，访问：

http://127.0.0.1:8080/

#### 方式二：通过局域网访问

确保电脑与 M2 开发板连接至同一局域网，或开启电脑的移动热点，并将 M2 开发板连接至该热点。

在 M2 开发板上执行以下命令，查看开发板的 IP 地址：

```bash
hostname -I
```

假设开发板的局域网 IP 地址为 `192.168.1.100`，则在电脑浏览器中访问：

```text
http://192.168.1.100:8080/
```

请根据开发板实际获取的局域网 IP 地址进行访问。

## 可选：前端开发与重新编译

## 前端编译（可选）

本项目已提供前端编译产物，常规部署无需重新编译。
如需修改前端源码，请在开发机上安装 Node.js 和 npm，并在项目根目录执行：

```bash
npm --prefix frontend ci
npm --prefix frontend run build
```
编译完成后，将生成的 `frontend/dist/` 目录整体替换至 M2 开发板项目中的对应目录。

## 项目结构

```text
demo-educational-robot/
├── frontend/                      # 浏览器应用及 Vite 构建配置
│   ├── src/                       # Blockly 编辑器、国际化、设备面板及模拟器
│   │   ├── api/                   # 后端 API 客户端
│   │   ├── blockly/               # 积木定义、工具箱、工作区及 Python 示例代码生成
│   │   ├── buzzer/                # 蜂鸣器面板及控制指令
│   │   ├── i18n/                  # 中英文界面文案
│   │   ├── lighting/              # RGB 灯光面板及颜色配置
│   │   ├── simulator/             # 积木程序编译及浏览器模拟执行
│   │   ├── vision/                # 摄像头预览、标定、追踪及传感器面板
│   │   ├── hardware-run.js         # 板端程序控制及运行状态查询
│   │   ├── main.js                 # 前端应用入口
│   │   └── project.js              # 项目 JSON 导入与导出
│   ├── examples/                  # 教学案例、课程解析及 JSON 工程示例
│   │   ├── courses.js             # 12 个内置教学案例
│   │   ├── course-guides.js        # 配套课程解析
│   │   └── basic_motion.json       # 基础运动工程示例
│   ├── dist/                      # 预编译前端和本地 Blockly 媒体
│   └── scripts/                   # M2 前端网关及 Vite API 代理
│       ├── serve-m2.py             # 提供静态页面并转发后端 API 请求
│       └── vision-proxy.js         # Vite 开发及预览使用的 API 代理
├── backend/                       # Python 服务及硬件集成
│   ├── api/                       # HTTP API 及服务入口
│   │   └── vision_api.py           # HTTP API 路由及后端服务入口
│   ├── robot/                     # Blockly 执行、运动、视觉及外设控制
│   │   ├── buzzer/                # 蜂鸣器控制
│   │   ├── gimbal/                # 云台俯仰及追踪
│   │   ├── hardware/              # M2 板级硬件适配及摄像头任务管理
│   │   ├── lighting/              # RGB 灯光控制
│   │   ├── line_follow/           # 视觉循迹控制及任务调度
│   │   ├── motion/                # 底盘运动控制
│   │   ├── sensors/               # 红外循迹及超声波驱动与服务
│   │   ├── vision/                # 相机采集、颜色识别、目标跟踪及黑线检测
│   │   └── program.py             # Blockly 程序校验与执行
│   └── vendor/                    # 随附的 Hiwonder 控制板 SDK
│       └── hiwonder/              # Hiwonder 控制板串口通信 SDK
├── config/                        # 摄像头、颜色识别及循迹配置
│   ├── vision.json                # 摄像头、颜色识别及视觉标定配置
│   └── line_follow.json            # 视觉循迹检测与控制参数
├── docs/                          # 第三方许可证及声明
│   ├── LICENSE-Apache-2.0.txt       # Apache 2.0 许可证全文
│   └── THIRD-PARTY-LICENSES.txt    # 预编译前端第三方许可声明
├── run.sh                         # M2 服务安装与管理
├── README.md                      # 英文项目说明
└── README_zh.md                   # 中文项目说明
```


## 效果演示

- [教育机器人功能演示（实物运行与 Blockly Web 可视化编程）](docs/images/educational-robot.mp4)

## 问题反馈
如在使用过程中遇到问题，欢迎在[移远官方论坛](https://forumschinese.quectel.com/c/quectel-pi/58)提交技术咨询，我们的技术支持团队将及时为您解答。欢迎提交Issue和Pull Request来改进此项目。