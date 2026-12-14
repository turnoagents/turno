import importlib.util
import pathlib
import unittest

path = pathlib.Path(__file__).with_name('perf-container-events.py')
spec = importlib.util.spec_from_file_location('perf_events', path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class EventTests(unittest.TestCase):
    def test_only_whitelisted_fields_are_emitted(self):
        data = {'Action': 'start', 'timeNano': 123, 'id': 'a' * 64,
                'Actor': {'Attributes': {'com.docker.compose.service': 'server', 'other': 'private'}}}
        self.assertEqual(module.safe_event(data), {'time_ns': 123, 'service': 'server', 'event': 'start', 'container': 'a' * 12})
    def test_unrelated_or_malformed_events_are_dropped(self):
        event = {'Action': 'start', 'timeNano': 123, 'id': 'a' * 64,
                 'Actor': {'Attributes': {'com.docker.compose.service': 'server'}}}
        for update in ({'Action': 'exec_start: secret'}, {'id': 'bad'}, {'timeNano': 'x'}):
            self.assertIsNone(module.safe_event({**event, **update}))
        event['Actor']['Attributes']['com.docker.compose.service'] = 'unknown'
        self.assertIsNone(module.safe_event(event))

if __name__ == '__main__':
    unittest.main()
