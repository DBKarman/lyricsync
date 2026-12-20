#!/usr/bin/env python3
"""Backwards-compatible entry point delegating to tests.runner.cli."""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from tests.runner.cli import main

if __name__ == "__main__":
    main()
