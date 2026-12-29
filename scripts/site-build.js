'use strict';

// 배포 빌드: 화면 파일만 public/ 에 모은다. 서버 함수(api/)는 Vercel이 저장소에서 바로 만든다.
//   node scripts/site-build.js

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'public');
const SITE = ['index.html', 'common', 'game', 'race', 'roulette'];

function build() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT);
  for (const name of SITE) {
    fs.cpSync(path.join(ROOT, name), path.join(OUT, name), {
      recursive: true,
      filter: (file) => path.basename(file) !== 'README.md',
    });
  }
}

module.exports = { build, OUT, SITE };

if (require.main === module) {
  build();
  console.log('public/ 에 화면 파일을 모았습니다');
}
