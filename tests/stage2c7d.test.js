const assert = require('assert');
const childProcess = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
let checks = 0;

function check(condition, message) {
  assert.ok(condition, message);
  checks += 1;
}

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

function readJson(relativePath) {
  return JSON.parse(read(relativePath));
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

function trackedFiles() {
  return childProcess.execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8'
  }).split('\0').filter(Boolean);
}

function testFormalConfiguration() {
  const project = readJson('project.config.json');
  const envSource = read('miniprogram/config/env.js');
  const forbiddenAppId = 'wx662868' + '060656c41a';
  const forbiddenEnvironment = 'cloud1-d4g6' + 'xf04d9d84b08a';
  const trackedText = trackedFiles()
    .filter((file) => /\.(js|json|md|wxml|wxss|txt|yml|yaml)$/.test(file))
    .map(read)
    .join('\n');

  check(project.appid === 'wxd5819a772c90b7a2', '正式 AppID 必须唯一且正确');
  check(
    /WAREHOUSE_CLOUD_ENV:\s*'cloud1-d8gm59cz2be4e7c23'/.test(envSource),
    '正式 CloudBase 环境必须正确'
  );
  check(!trackedText.includes(forbiddenAppId), '不得混入禁止 AppID');
  check(!trackedText.includes(forbiddenEnvironment), '不得混入禁止 CloudBase 环境');
  check(!/eventTree/i.test(read('project.config.json')), '不得混入事件树配置');
}

function testPagesAndTabBar() {
  const app = readJson('miniprogram/app.json');
  const pageExtensions = ['.js', '.json', '.wxml', '.wxss'];
  check(Array.isArray(app.pages) && app.pages.length > 0, 'app.json 必须注册正式页面');
  app.pages.forEach((page) => {
    pageExtensions.forEach((extension) => {
      check(exists(`miniprogram/${page}${extension}`), `${page}${extension} 必须存在`);
    });
  });

  const expectedTabs = [
    ['pages/inventory/inventory', '库存'],
    ['pages/records/records', '出入库'],
    ['pages/team/team', '团队'],
    ['pages/profile/profile', '我的']
  ];
  check(app.tabBar && app.tabBar.list.length === 4, 'TabBar 必须保留四个入口');
  expectedTabs.forEach(([pagePath, text], index) => {
    const item = app.tabBar.list[index];
    check(item.pagePath === pagePath && item.text === text, `TabBar 第 ${index + 1} 项必须正确`);
    check(exists(`miniprogram/${item.iconPath}`), `${item.iconPath} 必须存在`);
    check(exists(`miniprogram/${item.selectedIconPath}`), `${item.selectedIconPath} 必须存在`);
  });
}

function testLocalAssets() {
  const runtimeFiles = walk('miniprogram').filter((file) => /\.(js|json|wxml|wxss)$/.test(file));
  const runtimeSource = runtimeFiles.map(read).join('\n');
  const imageReferences = new Set();
  const imagePattern = /\/?assets\/[A-Za-z0-9_./-]+\.(?:png|jpe?g|webp|gif)/gi;
  let match;
  while ((match = imagePattern.exec(runtimeSource))) {
    imageReferences.add(match[0].replace(/^\//, ''));
  }
  check(imageReferences.size > 0, '正式代码必须存在本地图片引用');
  imageReferences.forEach((reference) => {
    check(exists(`miniprogram/${reference}`), `本地图片引用不得 404: ${reference}`);
  });

  const governedAssets = [
    ...walk('miniprogram/assets/brand'),
    ...walk('miniprogram/assets/icons')
  ];
  governedAssets.forEach((file) => {
    const reference = file.replace(/^miniprogram\//, '');
    check(runtimeSource.includes(reference), `brand/icons 资源必须被正式代码引用: ${reference}`);
    check(fs.statSync(path.join(root, file)).size > 0, `正式资源不得为 0 字节: ${reference}`);
  });
}

function testCloudFunctionEntrypoints() {
  const apiPackage = readJson('cloudfunctions/warehouse-api/package.json');
  const workerPackage = readJson('cloudfunctions/product-image-cleanup-worker/package.json');
  check(apiPackage.main === 'index.js' && exists('cloudfunctions/warehouse-api/index.js'), 'warehouse-api 入口必须完整');
  check(apiPackage.dependencies['wx-server-sdk'], 'warehouse-api 依赖必须完整');
  check(workerPackage.main === 'index.js' && exists('cloudfunctions/product-image-cleanup-worker/index.js'), '图片清理 Worker 入口必须完整');
  check(workerPackage.dependencies['wx-server-sdk'], '图片清理 Worker 依赖必须完整');
}

function testTeamActionsAndPermissions() {
  const router = read('cloudfunctions/warehouse-api/router.js');
  const actions = [
    'team.leave',
    'team.join.cancel',
    'team.disband',
    'team.mine.list',
    'team.switch',
    'team.member.profile.update',
    'team.member.adminNote.update',
    'team.displayName.update'
  ];
  actions.forEach((action) => check(router.includes(`'${action}'`), `${action} 必须存在`));

  const memberService = read('cloudfunctions/warehouse-api/modules/team/member-service.js');
  const teamService = read('cloudfunctions/warehouse-api/modules/team/team-service.js');
  const permissions = read('cloudfunctions/warehouse-api/common/permissions.js');
  check(memberService.includes('OWNER_CANNOT_LEAVE') && memberService.includes('canLeaveTeam'), 'Owner 不能普通退出');
  check(memberService.includes("requireRole(access.membership, 'owner')") && memberService.includes("requireRole(membership, 'owner')"), 'Admin 不能调用团队解散');
  check(memberService.includes("membership.status !== 'pending'"), '只有 pending 申请可以取消');
  check(teamService.includes("membership.status !== 'active'") && teamService.includes('targetTeamId'), 'pending 团队不能切换');
  check(permissions.includes("team.status !== 'active'") && permissions.includes('TEAM_NOT_ACTIVE'), 'deleted 团队必须立即断权');
  check(memberService.includes("includeAdminNote: canViewAdminNotes") && memberService.includes("['owner', 'admin']"), '普通成员响应不得暴露 adminNote');
}

function testInventoryAndContextIsolation() {
  const inventoryJs = read('miniprogram/pages/inventory/inventory.js');
  const inventoryWxml = read('miniprogram/pages/inventory/inventory.wxml');
  const detailWxml = read('miniprogram/pages/product-detail/product-detail.wxml');
  const teamContext = read('miniprogram/utils/team-context.js');
  const guardedPages = [
    'inventory/inventory.js',
    'product-detail/product-detail.js',
    'product-edit/product-edit.js',
    'product-recycle-bin/product-recycle-bin.js',
    'catalog-recycle-bin/catalog-recycle-bin.js',
    'stock-operation/stock-operation.js',
    'stock-records/stock-records.js',
    'stock-alerts/stock-alerts.js',
    'records/records.js',
    'team/team.js',
    'team-switch/team-switch.js'
  ];

  check(teamContext.includes('teamContextVersion') && teamContext.includes('target.teamContextVersion'), '团队切换必须更新 teamContextVersion');
  guardedPages.forEach((page) => {
    check(read(`miniprogram/pages/${page}`).includes('teamContext.isCurrent'), `${page} 必须丢弃旧团队响应`);
  });
  check(teamContext.includes("'productImageUrlCache'") && teamContext.includes('invalidateTeamScopedState'), '旧商品图片临时 URL 不得跨团队复用');
  check(inventoryJs.includes("role === 'owner' || role === 'admin'") && inventoryWxml.includes('wx:if="{{canCreateProduct}}"'), 'Viewer 新增权限不得重新开放');
  check(detailWxml.includes('permissions.canEdit') && detailWxml.includes('permissions.canOperateStock'), 'Viewer 编辑和库存操作必须由权限标志隐藏');
  check(inventoryWxml.includes('创建仓库') && inventoryWxml.includes('加入仓库'), '无团队状态必须可进入创建和加入流程');

  const productService = read('cloudfunctions/warehouse-api/modules/product/product-service.js');
  const stockService = read('cloudfunctions/warehouse-api/modules/stock/stock-service.js');
  const recordService = read('cloudfunctions/warehouse-api/modules/stock/record-service.js');
  check(productService.includes('requireCurrentTeamAccess') && productService.includes('teamId: access.team._id'), '商品与回收站必须按可信团队隔离');
  check(stockService.includes('teamId: access.team._id') && stockService.includes('warehouseId: access.warehouse._id'), '库存写入必须按可信团队和仓库隔离');
  check(recordService.includes('teamId: access.team._id') && recordService.includes('warehouseId: access.warehouse._id'), '流水与预警必须按可信团队和仓库隔离');
}

function testImmutableRecordsAndImageSafety() {
  const cloudFiles = walk('cloudfunctions/warehouse-api').filter((file) => file.endsWith('.js'));
  const cloudSource = cloudFiles.map(read).join('\n');
  const stockWritePattern = /collection\(COLLECTIONS\.STOCK_RECORDS\)\s*\.doc\([^)]*\)\s*\.(?:update|remove)\s*\(/;
  check(!stockWritePattern.test(cloudSource), 'stock_records 不得存在编辑或删除逻辑');
  check(/collection\(COLLECTIONS\.STOCK_RECORDS\)\s*\.doc\([^)]*\)\s*\.set\s*\(/.test(cloudSource), 'stock_records 只能由库存事务追加');

  const indexes = read('database/indexes.md');
  check(indexes.includes('`fileId`不得建立唯一索引'), 'product_image_assets 不得要求 fileId 唯一索引');

  const worker = read('cloudfunctions/product-image-cleanup-worker/cleanup-worker.js');
  check(
    worker.includes("asset.status === 'rejected' || asset.status === 'orphaned'") &&
      worker.includes('product.coverAssetKey === asset._id') &&
      worker.includes('product.coverFileId === asset.fileId'),
    '清理 Worker 必须保护 bound 的 verified 图片'
  );
  check(!worker.includes('stock_records') && !worker.includes('team_members'), '图片 Worker 不得处理流水或团队成员');
}

function testReleaseHygiene() {
  const runtimeFiles = [
    ...walk('miniprogram'),
    ...walk('cloudfunctions/warehouse-api'),
    ...walk('cloudfunctions/product-image-cleanup-worker')
  ].filter((file) => /\.(js|json|wxml|wxss)$/.test(file));
  const runtimeSource = runtimeFiles.map(read).join('\n');
  check(!/\b(?:TODO|FIXME|HACK)\b/i.test(runtimeSource), '不得存在明显发布阻塞标记');
  check(!/console\.(?:log|debug)\s*\(/.test(runtimeSource), '不得存在 console 调试残留');
  check(!/(?:演示数据|敬请期待|功能开发中|临时占位)/.test(runtimeSource), '不得存在开发阶段占位文案');
  check(!runtimeSource.includes('wip/2c7b-ui-20260719'), '正式功能不得依赖 WIP 分支标识');

  const wipIsAncestor = childProcess.spawnSync(
    'git',
    ['merge-base', '--is-ancestor', 'wip/2c7b-ui-20260719', 'HEAD'],
    { cwd: root }
  ).status === 0;
  check(!wipIsAncestor, '正式 main 不得把冻结 WIP 提交并入历史');
}

testFormalConfiguration();
testPagesAndTabBar();
testLocalAssets();
testCloudFunctionEntrypoints();
testTeamActionsAndPermissions();
testInventoryAndContextIsolation();
testImmutableRecordsAndImageSafety();
testReleaseHygiene();

console.log(`stage2c7d tests passed: ${checks} checks`);
