import json
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

import yaml

import prepare


class InstallerConfigs(unittest.TestCase):
    def test_workflow_builds_before_attaching_to_a_published_release(self):
        path = prepare.ROOT.parent / ".github/workflows/desktop-apps.yml"
        workflow = yaml.load(path.read_text(), Loader=yaml.BaseLoader)
        self.assertEqual(workflow["on"]["release"]["types"], ["published"])
        self.assertIn("workflow_dispatch", workflow["on"])
        self.assertEqual(workflow["jobs"]["attach"]["needs"], "build")

    def test_release_version_and_channel_reach_both_packagers(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / "native"
            (root / "windows").mkdir(parents=True)
            (root / "linux").mkdir()
            brand = root.parent / "tools/brand/originals"
            brand.mkdir(parents=True)
            shutil.copy(prepare.ROOT / "channels.json", root)
            shutil.copy(prepare.ROOT.parent / "tools/brand/originals/mira3-icon-512.png", brand)
            with patch.object(prepare, "ROOT", root):
                icons = []
                for channel, c in json.loads((root / "channels.json").read_text()).items():
                    for platform in ["windows", "linux"]:
                        prepare.prepare(platform, channel, "v26.12.425")
                    win = json.loads((root / "windows/tauri.conf.json").read_text())
                    linux = json.loads((root / "linux/electron-builder.json").read_text())
                    self.assertEqual(win["identifier"], linux["appId"])
                    self.assertEqual(win["identifier"], c["id"])
                    self.assertEqual(win["version"], "26.12.425")
                    self.assertEqual(linux["extraMetadata"]["version"], win["version"])
                    self.assertEqual(win["plugins"]["mira"]["url"], c["url"])
                    self.assertEqual(json.loads((root / "linux/channel.json").read_text()), c)
                    icons.append((root / "linux/icon.png").read_bytes())
                self.assertNotEqual(*icons)


if __name__ == "__main__":
    unittest.main()
