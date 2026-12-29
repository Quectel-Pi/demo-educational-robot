# Copyright 2026 Quectel Wireless Solutions Co., Ltd.
# SPDX-License-Identifier: Apache-2.0
"""Adapted from Line's I²C drivers; transport failures propagate to the caller."""

from contextlib import contextmanager


@contextmanager
def open_bus(number=3):
    from smbus2 import SMBus

    with SMBus(number) as bus:
        yield bus


class I2CLineFollowerSensor:
    def __init__(self, bus, address=0x78):
        self._bus, self._address = bus, address

    def read_channels(self):
        """Return raw bit 0..3, without assuming the physical mounting order."""
        value = self._bus.read_byte_data(self._address, 0x01)
        return tuple(bool(value & (1 << bit)) for bit in range(4))


class I2CUltrasonicSensor:
    def __init__(self, bus, address=0x77):
        self._bus, self._address = bus, address

    def set_rgb(self, indices, rgb):
        # Hiwonder Sonar: direct mode, followed by one byte per selected channel.
        self._bus.write_byte_data(self._address, 0x02, 0)
        for index in indices:
            for register, value in enumerate(rgb, start=0x03 + 3 * index):
                self._bus.write_byte_data(self._address, register, value)

    def read_distance_mm(self):
        from smbus2 import i2c_msg

        # Use two separate I²C transactions rather than a repeated start.
        self._bus.i2c_rdwr(i2c_msg.write(self._address, [0]))
        reply = i2c_msg.read(self._address, 2)
        self._bus.i2c_rdwr(reply)
        data = bytes(reply)
        if len(data) != 2:
            raise OSError('Expected two distance bytes')
        return int.from_bytes(data, 'little')