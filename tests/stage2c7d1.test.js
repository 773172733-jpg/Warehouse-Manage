const assert = require('assert');
const childProcess = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const appMeta = require('../miniprogram/config/app-meta.js');
let checks = 0;

function check(condition, message) {
  assert.ok(condition, message);
  checks += 1;
}

function equal(actual, expected, message) {
  assert.deepStrictEqual(actual, expected, message);
  checks += 1;
}

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

function exists(relativePath) {
  return fs.existsSync(path.join(root, relativePath));
}

function walk(relativeDirectory) {
  const absoluteDirectory = path.join(root, relativeDirectory);
  return fs.readdirSync(absoluteDirectory, { withFileTypes: true }).flatMap((entry) => {
    const relativePath = path.posix.join(relativeDirectory, entry.name);
    return entry.isDirectory() ? walk(relativePath) : [relativePath];
  });
}

function countOccurrences(source, text) {
  return source.split(text).length - 1;
}

function testUnifiedMetadata() {
  equal(appMeta.APP_NAME, '口袋Box', 'APP_NAME必须统一为口袋Box');
  equal(appMeta.DISPLAY_VERSION, 'V1.1', 'DISPLAY_VERSION必须统一为V1.1');
  equal(appMeta.RELEASE_CHANNEL, 'stable', 'RELEASE_CHANNEL必须统一为stable');

  const frontendFiles = walk('miniprogram').filter((file) => /\.(js|json|wxml|wxss)$/.test(file));
  const versionFiles = frontendFiles.filter((file) => read(file).includes('V1.1'));
  equal(versionFiles, ['miniprogram/config/app-meta.js'], '展示版本只能在统一模块中硬编码一次');
  const frontendSource = frontendFiles.map(read).join('\n');
  check(!/V1\.0\s+bate/i.test(frontendSource), '不得出现V1.0 bate错误拼写');
  check(!/bate\s*版本/i.test(frontendSource), '不得出现bate版本错误拼写');
}

function testHelpPageAndRegistration() {
  const quartet = ['.js', '.json', '.wxml', '.wxss'];
  quartet.forEach((extension) => {
    check(exists(`miniprogram/pages/help/help${extension}`), `帮助页${extension}必须存在`);
  });

  const app = JSON.parse(read('miniprogram/app.json'));
  check(app.pages.includes('pages/help/help'), 'app.json必须注册帮助页');
  const routes = read('miniprogram/constants/routes.js');
  check(routes.includes("HELP: '/pages/help/help'"), '帮助页路由必须正确');

  const profileJs = read('miniprogram/pages/profile/profile.js');
  const profileWxml = read('miniprogram/pages/profile/profile.wxml');
  check(profileJs.includes('openHelp') && profileJs.includes('ROUTES.HELP'), '我的页帮助入口必须跳转正式路由');
  equal(countOccurrences(profileWxml, '>使用帮助</text>'), 1, '使用帮助入口不得重复');
  equal(countOccurrences(profileWxml, '>关于口袋Box</text>'), 1, '关于入口不得重复');
  check(profileWxml.includes('catchtap="openHelp"'), '使用帮助入口必须有完整点击区域');
  check(profileWxml.includes('data-modal="about"'), '关于入口必须继续打开唯一关于弹层');
}

function testVersionConsumers() {
  const profileJs = read('miniprogram/pages/profile/profile.js');
  const profileUtils = read('miniprogram/pages/profile/profile-utils.js');
  const profileWxml = read('miniprogram/pages/profile/profile.wxml');
  const helpJs = read('miniprogram/pages/help/help.js');
  const helpWxml = read('miniprogram/pages/help/help.wxml');

  check(
    profileJs.includes('require' + "('../../config/app-meta.js')"),
    '关于区域必须读取统一版本模块'
  );
  check(profileUtils.includes('appMeta.DISPLAY_VERSION'), '我的页版本后备值必须读取统一版本模块');
  check(profileWxml.includes('{{appInfo.version}}'), '我的页和关于区域必须绑定统一版本值');
  check(
    helpJs.includes('require' + "('../../config/app-meta.js')"),
    '帮助页必须读取统一版本模块'
  );
  check(helpJs.includes('displayVersion: appMeta.DISPLAY_VERSION'), '帮助页必须注入统一展示版本');
  check(helpWxml.includes('{{displayVersion}}'), '帮助页不得硬编码展示版本');
  check(profileWxml.includes('{{appInfo.releaseLabel}}') && helpWxml.includes('{{releaseLabel}}'), '关于和帮助必须显示正式版本辅助文案');
  check(profileWxml.includes('{{appInfo.version}} {{appInfo.releaseLabel}}'), '我的页当前版本必须显示V1.1正式版');
}

function testHelpAccuracy() {
  const helpJs = read('miniprogram/pages/help/help.js');
  const helpWxml = read('miniprogram/pages/help/help.wxml');
  const helpSource = `${helpJs}\n${helpWxml}`;

  ['快速开始', '商品管理', '库存操作', '团队角色', '常见问题'].forEach((title) => {
    check(helpSource.includes(title), `帮助页必须包含${title}`);
  });
  check(helpJs.includes("role: 'Owner'") && helpJs.includes('不能直接退出自己拥有的团队'), 'Owner权限说明必须正确');
  check(helpJs.includes("role: 'Admin'") && helpJs.includes('可以退出团队，但不能解散团队'), 'Admin权限说明必须正确');
  check(helpJs.includes("role: 'Viewer'") && helpJs.includes('不能新增、编辑、入库、出库或盘点'), 'Viewer权限说明必须正确');
  check(helpJs.includes('Pending表示申请仍在等待团队创建者审核'), 'Pending说明必须符合正式审核权限');
  check(helpJs.includes('退出只移除当前成员') && helpJs.includes('解散只能由Owner执行'), '退出和解散区别必须明确');
  check(helpJs.includes('库存流水用于保留历史操作记录') && helpJs.includes('不会改写已有流水'), '流水保留说明必须准确');
  check(helpJs.includes('不同团队仓库的数据相互隔离'), '跨团队仓库隔离说明必须存在');
  check(helpJs.includes('toggleFaq') && helpWxml.includes('expandedFaqIndex'), '常见问题必须支持折叠展开');

  const unimplemented = ['Owner转让', '恢复团队', '一个团队多个仓库', '永久免费', '永久不限量'];
  unimplemented.forEach((text) => check(!helpSource.includes(text), `帮助页不得包含未实现或不实承诺: ${text}`));
}

function testPrivacyAndBoundaries() {
  const profileWxml = read('miniprogram/pages/profile/profile.wxml');
  const helpSource = read('miniprogram/pages/help/help.js') + read('miniprogram/pages/help/help.wxml');
  const publicCopy = `${profileWxml}\n${helpSource}`;
  ['adminNote', 'openId', 'internalUserId', 'CloudBase', 'wxd5819a772c90b7a2', '2C7D'].forEach((text) => {
    check(!publicCopy.includes(text), `公开帮助和关于内容不得泄露${text}`);
  });
  ['数据永远不会丢失', '完全绝对安全', '所有数据永久保存'].forEach((claim) => {
    check(!publicCopy.includes(claim), `不得作出绝对承诺: ${claim}`);
  });

  const helpJs = read('miniprogram/pages/help/help.js');
  check(!helpJs.includes('cloudService') && !helpJs.includes('teamService'), '帮助页不得调用云函数或业务服务');
  const changedWorker = childProcess.spawnSync(
    'git', ['diff', '--quiet', '576bba2ca82101b1be386e6fe9023bee20d458ca', '--', 'cloudfunctions/product-image-cleanup-worker'],
    { cwd: root }
  ).status;
  const changedDatabase = childProcess.spawnSync(
    'git', ['diff', '--quiet', '576bba2ca82101b1be386e6fe9023bee20d458ca', '--', 'database'],
    { cwd: root }
  ).status;
  check(changedWorker === 0, '不得修改图片Worker');
  check(changedDatabase === 0, '不得修改数据库集合、索引或权限');
}

function testStaticReleaseGate() {
  const testCount = fs.readdirSync(path.join(root, 'tests'))
    .filter((file) => file.endsWith('.test.js')).length;
  equal(testCount, 28, '测试文件数量必须增加到28');

  const relativeRequirePattern = /require\s*\(\s*(['"])(\.\.?\/[^'"]+)\1\s*\)/g;
  ['miniprogram/config/app-meta.js', 'miniprogram/pages/help/help.js', 'miniprogram/pages/profile/profile.js']
    .forEach((file) => {
      const source = read(file);
      for (const match of source.matchAll(relativeRequirePattern)) {
        check(match[2].endsWith('.js'), `${file}的相对require必须显式包含.js`);
      }
    });

  const localWip = childProcess.execFileSync(
    'git', ['rev-parse', 'wip/2c7b-ui-20260719'], { cwd: root, encoding: 'utf8' }
  ).trim();
  const remoteWip = childProcess.execFileSync(
    'git', ['rev-parse', 'origin/wip/2c7b-ui-20260719'], { cwd: root, encoding: 'utf8' }
  ).trim();
  equal(localWip, '72896795fbc5bb7644676ef49ae071e26604d7e2', '本地WIP指针不得变化');
  equal(remoteWip, localWip, '远端WIP指针不得变化');
}

testUnifiedMetadata();
testHelpPageAndRegistration();
testVersionConsumers();
testHelpAccuracy();
testPrivacyAndBoundaries();
testStaticReleaseGate();

console.log(`stage2c7d1 tests passed: ${checks} checks`);
