// Builds a tiny stand-in for sample-app in a given folder (synthetic). Used by the workspace, protected-tree and
// derive-state tests so that they do not depend on the real sample-app while other people edit it.
import fs from 'node:fs';
import path from 'node:path';

/** @param {string} dir @param {Record<string, string>} files relative path -> text */
export function writeFiles(dir, files) {
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
}

export const MINI_FILES = {
  'pom.xml': '<project><modelVersion>4.0.0</modelVersion></project>\n',
  mvnw: '#!/bin/sh\necho mini\n',
  'mvnw.cmd': '@echo mini\r\n',
  '.mvn/wrapper/maven-wrapper.properties': 'distributionUrl=https://example.invalid/maven.zip\n',
  '.specgate/config.json': '{"testsFirstMode":"all"}\n',
  'CLAUDE.md': '# mini app\n',
  'tickets/T-1.md': 'ticket one\n',
  'src/main/java/p/A.java': 'package p;\npublic class A { int one() { return 1; } }\n',
  'src/test/java/p/ATest.java': 'package p;\nclass ATest {}\n',
  'specs/.gitkeep': '',
};

/** Files that must never be copied into a workspace. */
export const MINI_EXCLUDED = {
  'target/classes/p/A.class': 'bytes',
  'specs/old/spec.md': '# old\n',
  '.specgate/approvals.json': '{}\n',
  '.specgate/audit.jsonl': '{"row":1}\n',
};

/** @param {string} dir */
export function makeMiniApp(dir) {
  fs.mkdirSync(dir, { recursive: true });
  writeFiles(dir, MINI_FILES);
  writeFiles(dir, MINI_EXCLUDED);
  return dir;
}
