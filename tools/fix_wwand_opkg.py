#!/usr/bin/env python3
"""Run the same compatibility implementation that is installed on the router."""

import runpy
from pathlib import Path


if __name__ == "__main__":
    runpy.run_path(str(Path(__file__).resolve().parents[1] / "root/usr/lib/sms-inbox/opkg_compat.py"),
                   run_name="__main__")
