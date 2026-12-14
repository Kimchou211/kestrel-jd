import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import mt5_bridge_agent


class ConnectRouteTests(unittest.TestCase):
    def test_connect_uses_shared_initializer(self):
        terminal = SimpleNamespace(name="MetaTrader 5", build=12345)

        with patch.object(mt5_bridge_agent, "initialize_mt5", return_value=terminal) as initialize:
            response = mt5_bridge_agent.connect_mt5(mt5_bridge_agent.ConnectRequest())

        initialize.assert_called_once_with()
        self.assertEqual(
            response,
            {"connected": True, "terminalName": "MetaTrader 5", "terminalBuild": 12345},
        )


if __name__ == "__main__":
    unittest.main()
