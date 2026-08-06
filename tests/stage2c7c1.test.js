const assert = require('assert');
const childProcess = require('child_process');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const avatarCatalog = require('../miniprogram/constants/member-avatars.js');
const memberGroup = require('../miniprogram/pages/inventory/inventory-members.js');
const ROUTES = require('../miniprogram/constants/routes.js');
const teamContext = require('../miniprogram/utils/team-context.js');
const teamPageUtils = require('../miniprogram/pages/team/team-utils.js');

const root = path.resolve(__dirname, '..');
let checks = 0;

function check(condition, message) {
  assert.ok(condition, message);
  checks += 1;
}

function equal(actual, expected, message) {
  assert.deepStrictEqual(
    JSON.parse(JSON.stringify(actual)),
    JSON.parse(JSON.stringify(expected)),
    message
  );
  checks += 1;
}

function createMember(index, overrides = {}) {
  return Object.assign({
    id: 'member_' + index,
    displayName: '成员' + index,
    avatarKey: 'pixel_' + String((index % 12) + 1).padStart(2, '0'),
    role: 'viewer',
    status: 'active',
    isCurrentUser: index === 0
  }, overrides);
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function testTeamInitial() {
  equal(teamPageUtils.getTeamInitial('  NABEL/HBI-慈溪店  '), 'N', '英文团队名使用首字');
  equal(teamPageUtils.getTeamInitial('  慈溪店  '), '慈', '中文团队名使用首字');
  equal(teamPageUtils.getTeamInitial(''), '仓', '空团队名使用安全后备字');
}

function applyData(target, updates) {
  Object.entries(updates).forEach(([key, value]) => {
    const match = key.match(/^([^\[]+)\[(\d+)\]\.([^\.]+)$/);
    if (match) {
      target[match[1]][Number(match[2])][match[3]] = value;
    } else {
      target[key] = value;
    }
  });
}

function createRuntime(options = {}) {
  const source = fs.readFileSync(
    path.join(root, 'miniprogram/pages/inventory/inventory.js'),
    'utf8'
  );
  const memberCalls = [];
  const productCalls = [];
  const navigateCalls = [];
  const switchCalls = [];
  const toastCalls = [];
  const scanCalls = [];
  let pageConfig;
  const active = options.active !== false;
  const app = {
    globalData: {
      bootstrapStatus: 'success',
      currentMembership: active ? { role: options.role || 'viewer', status: 'active' } : null,
      currentTeam: active ? { id: 'team_alpha', name: 'Alpha' } : null,
      currentWarehouse: active ? { id: 'warehouse_alpha', name: '主仓库' } : null,
      currentRole: active ? (options.role || 'viewer') : null,
      teamContextVersion: 0
    },
    bootstrap() {
      const current = this.globalData;
      const hasTeam = Boolean(current.currentMembership && current.currentTeam && current.currentWarehouse);
      return Promise.resolve({
        membership: current.currentMembership,
        team: current.currentTeam,
        warehouse: current.currentWarehouse,
        onboardingRequired: !hasTeam
      });
    },
    clearTeamContext() {
      teamContext.commitIdentity(this.globalData, {});
    }
  };
  const listMembers = options.listMembers || (() => Promise.resolve({
    members: [createMember(1), createMember(2), createMember(3), createMember(4)]
  }));
  const listProducts = options.listProducts || (() => Promise.resolve({
    items: [], hasMore: false, nextCursor: null, summary: { total: 0, lowCount: 0, outCount: 0 }
  }));
  const sandbox = {
    Page(config) {
      pageConfig = config;
    },
    getApp: () => app,
    wx: {
      getWindowInfo: () => ({ statusBarHeight: 24, windowWidth: 375 }),
      getMenuButtonBoundingClientRect: () => ({ top: 32, height: 32, left: 278 }),
      stopPullDownRefresh() {},
      showToast(config) { toastCalls.push(config); },
      navigateTo(config) { navigateCalls.push(config.url); },
      switchTab(config) { switchCalls.push(config.url); },
      showActionSheet() {},
      scanCode(config) {
        scanCalls.push(config);
        if (options.scanResult !== undefined) {
          config.success({ result: options.scanResult });
          config.complete();
        }
      }
    },
    ['require'](modulePath) {
      if (modulePath === '../../constants/routes.js') return ROUTES;
      if (modulePath === '../../services/product-service.js') {
        return { listProducts(params) { productCalls.push(params); return listProducts(params); } };
      }
      if (modulePath === '../../services/team-service.js') {
        return { listMembers(filters) { memberCalls.push(filters); return listMembers(filters); } };
      }
      if (modulePath === '../../utils/product-view.js') {
        return {
          PRODUCT_CATEGORIES: ['全部', '工具', '耗材'],
          SEARCH_DEBOUNCE_MS: 5,
          buildListParams(state, cursor) {
            return { keyword: state.keyword, category: state.selectedCategory, status: state.selectedStockStatus, cursor };
          },
          normalizeListResponse: (response) => response,
          mergeInventoryItems: (current, incoming) => current.concat(incoming || []),
          getLoadedSummary: () => ({ total: 0, lowCount: 0, outCount: 0 }),
          isContextInvalid: () => false,
          getLoadErrorMessage: () => '库存加载失败',
          markCoverImageFailed: () => ({ type: 'none', fallback: '仓' })
        };
      }
      if (modulePath === '../../utils/team-context.js') return teamContext;
      if (modulePath === '../../constants/member-avatars.js') return avatarCatalog;
      if (modulePath === './inventory-members.js') return memberGroup;
      throw new Error('Unexpected require: ' + modulePath);
    },
    Promise,
    Object,
    String,
    Boolean,
    Math,
    encodeURIComponent,
    setTimeout,
    clearTimeout,
    console
  };
  vm.runInNewContext(source, sandbox, { filename: 'inventory.js' });
  const page = Object.assign({}, pageConfig);
  page.data = JSON.parse(JSON.stringify(pageConfig.data));
  page.setData = function setData(updates, callback) {
    applyData(this.data, updates);
    if (callback) callback();
  };
  return { page, app, memberCalls, productCalls, navigateCalls, switchCalls, toastCalls, scanCalls };
}

function testSafeMemberGroup() {
  const sensitiveNames = ['admin' + 'Note', 'open' + 'Id', 'user' + 'Id', '_id'];
  const unsafeMember = createMember(1);
  sensitiveNames.forEach((name) => { unsafeMember[name] = 'private-value'; });
  const response = {
    members: [
      unsafeMember, createMember(2), createMember(3), createMember(4), createMember(5),
      createMember(6, { status: 'pending' })
    ]
  };
  const model = memberGroup.buildMemberGroup(response);
  equal(model.visibleMembers.length, 3, '首页最多显示三个头像');
  equal(model.total, 5, '只统计 active 成员');
  equal(model.overflow, 2, '超过三个成员显示正确的 +N');
  const projected = model.visibleMembers[0];
  equal(
    Object.keys(projected),
    ['id', 'displayName', 'avatarKey', 'avatarPath', 'role', 'isCurrentUser'],
    '成员模型只保留安全展示字段'
  );
  sensitiveNames.forEach((name) => {
    check(!Object.prototype.hasOwnProperty.call(projected, name), '成员模型不得保留 ' + name);
  });
  const fallback = memberGroup.mapActiveMember(createMember(9, { id: 'stable_member', avatarKey: '' }));
  equal(fallback.avatarKey, avatarCatalog.getStableAvatarKey('stable_member'), '缺失头像使用稳定本地默认头像');
  check(fallback.avatarPath.startsWith('/assets/avatars/'), '头像只使用本地安全资源');
}

async function testTeamIsolation() {
  const oldMembers = createDeferred();
  const newMembers = createDeferred();
  let request = 0;
  const runtime = createRuntime({
    listMembers: () => {
      request += 1;
      return request === 1 ? oldMembers.promise : newMembers.promise;
    }
  });
  runtime.page.onLoad();
  const oldPromise = runtime.page.refreshTeamMembers();
  runtime.page.data.memberAvatars = [memberGroup.mapActiveMember(createMember(8))];
  runtime.app.globalData.currentTeam = { id: 'team_beta', name: 'Beta' };
  runtime.app.globalData.currentWarehouse = { id: 'warehouse_beta', name: '新仓库' };
  runtime.app.globalData.teamContextVersion += 1;
  runtime.page.onShow();
  equal(runtime.page.data.memberAvatars, [], '团队变化时同步清空旧头像');
  equal(runtime.page.data.keyword, '', '团队变化时清除旧搜索条件');
  equal(runtime.page.data.items, [], '团队变化时清除旧商品和图片 URL');
  newMembers.resolve({ members: [createMember(20), createMember(21)] });
  await Promise.resolve();
  await Promise.resolve();
  oldMembers.resolve({ members: [createMember(1), createMember(2), createMember(3)] });
  await oldPromise;
  equal(runtime.page.data.memberTotal, 2, '旧团队迟到头像响应不得覆盖新团队');
  equal(runtime.memberCalls[0], { status: 'active' }, '头像组只请求当前 active 成员');

  const noTeam = createRuntime({ active: false });
  noTeam.page.onLoad();
  noTeam.page.onShow();
  await noTeam.page.preparingPromise;
  equal(noTeam.memberCalls.length, 0, '无团队或 pending 状态不请求正式成员');
  check(noTeam.page.data.noTeam && noTeam.page.data.items.length === 0, '无团队状态不显示历史商品');
}

async function testProductIsolation() {
  const deferred = createDeferred();
  const runtime = createRuntime({ listProducts: () => deferred.promise });
  runtime.page.onLoad();
  const promise = runtime.page.reloadInventory();
  runtime.app.globalData.currentTeam = { id: 'team_beta' };
  runtime.app.globalData.teamContextVersion += 1;
  deferred.resolve({
    items: [{ warehouseProductId: 'warehouse_product_old', cover: { imageUrl: 'https://old.example/image' } }],
    hasMore: false,
    nextCursor: null,
    summary: { total: 1, lowCount: 0, outCount: 0 }
  });
  await promise;
  equal(runtime.page.data.items, [], '旧商品和临时图片响应不得覆盖新团队');
}

async function testInteractionsAndPermissions() {
  const runtime = createRuntime({ scanResult: 'CODE-2026' });
  runtime.page.onLoad();
  runtime.page.applyCurrentContext();
  let reloads = 0;
  runtime.page.reloadInventory = () => { reloads += 1; return Promise.resolve(); };
  runtime.page.onSummaryTap({ currentTarget: { dataset: { status: 'low' } } });
  equal(runtime.page.data.selectedStockStatus, 'low', '统计卡同步状态筛选');
  runtime.page.onStockStatusTap({ currentTarget: { dataset: { status: 'out' } } });
  equal(runtime.page.data.selectedStockStatus, 'out', '状态 Tab 保留真实过滤');
  runtime.page.onCategoryTap({ currentTarget: { dataset: { category: '工具' } } });
  equal(runtime.page.data.selectedCategory, '工具', '分类胶囊保留真实过滤');
  equal(reloads, 3, '统计、状态和分类切换都重置并重新加载');
  runtime.page.onScanTap();
  equal(runtime.page.data.keyword, 'CODE-2026', '扫码结果进入现有关键词搜索');
  equal(runtime.scanCalls.length, 1, '扫码入口调用微信扫码能力');

  runtime.page.openProduct('warehouse_product_1');
  check(runtime.navigateCalls[0].includes('/pages/product-detail/product-detail'), '商品卡保留详情入口');
  runtime.page.onAddTap();
  equal(runtime.toastCalls.length, 1, 'Viewer 不能获得新增权限');
  check(!runtime.navigateCalls.some((url) => url.includes('mode=create')), 'Viewer 不进入新增页面');
  runtime.page.onCardMenu({ currentTarget: { dataset: { warehouseProductId: 'warehouse_product_2' } } });
  check(runtime.navigateCalls.some((url) => url.includes('warehouse_product_2')), 'Viewer 三点菜单只进入查看详情');

  runtime.page.openTeamTab();
  equal(runtime.switchCalls, ['/pages/team/team'], '头像组进入现有团队 Tab');
  const admin = createRuntime({ role: 'admin' });
  admin.page.onLoad();
  admin.page.applyCurrentContext();
  check(admin.page.data.canCreateProduct, 'Owner/Admin 保留新增权限');
  admin.page.onAddTap();
  check(admin.page.data.fabSpinning, '新增按钮点击后立即进入旋转状态');
  equal(admin.navigateCalls.length, 0, '旋转完成前不提前跳转');
  await new Promise((resolve) => setTimeout(resolve, 570));
  check(!admin.page.data.fabSpinning, '旋转一周后恢复静止状态');
  check(admin.navigateCalls.some((url) => url.includes('mode=create')), '旋转完成后进入原有新增流程');
}

function testStaticBoundaries() {
  const inventory = fs.readFileSync(path.join(root, 'miniprogram/pages/inventory/inventory.js'), 'utf8');
  const helper = fs.readFileSync(path.join(root, 'miniprogram/pages/inventory/inventory-members.js'), 'utf8');
  const markup = fs.readFileSync(path.join(root, 'miniprogram/pages/inventory/inventory.wxml'), 'utf8');
  const styles = fs.readFileSync(path.join(root, 'miniprogram/pages/inventory/inventory.wxss'), 'utf8');
  const config = JSON.parse(fs.readFileSync(path.join(root, 'miniprogram/pages/inventory/inventory.json'), 'utf8'));
  const app = JSON.parse(fs.readFileSync(path.join(root, 'miniprogram/app.json'), 'utf8'));
  const service = fs.readFileSync(path.join(root, 'miniprogram/services/team-service.js'), 'utf8');
  const teamPage = fs.readFileSync(path.join(root, 'miniprogram/pages/team/team.js'), 'utf8');
  const teamMarkup = fs.readFileSync(path.join(root, 'miniprogram/pages/team/team.wxml'), 'utf8');
  const teamStyles = fs.readFileSync(path.join(root, 'miniprogram/pages/team/team.wxss'), 'utf8');
  const profileMarkup = fs.readFileSync(path.join(root, 'miniprogram/pages/profile/profile.wxml'), 'utf8');

  check(inventory.includes("teamService.listMembers({ status: 'active' })"), '成员头像复用正式 Service');
  check(service.includes("cloudService.callApi('team.member.list'"), '前端 Action 与正式路由一致');
  check(inventory.includes('teamContext.capture') && inventory.includes('teamContext.isCurrent'), '成员和商品请求绑定团队版本');
  check(inventory.includes("items: []") && inventory.includes("keyword: ''"), '团队变化清理商品与搜索结果');
  check(markup.includes('catchtap="onScanTap"') && inventory.includes('wx.scanCode'), '搜索栏保留扫码入口');
  check(markup.includes('{{summary.total}}') && markup.includes('{{summary.lowCount}}') && markup.includes('{{summary.outCount}}'), '三张统计卡使用真实响应字段');
  check(markup.includes('{{item.stockText}}') && markup.includes('{{item.unit}}'), '商品卡保留库存数量和单位');
  check(markup.includes("item.stockStatus==='normal'") && markup.includes("item.stockStatus==='low'") && markup.includes("item.stockStatus==='out'"), '商品卡保留库存状态');
  check(markup.includes('bindtap="onCardTap"') && markup.includes('catchtap="onCardMenu"'), '商品详情与三点菜单入口保留');
  check(markup.includes('wx:if="{{canCreateProduct}}"') && markup.includes('wx:if="{{hasTeam}}"'), 'Viewer 不渲染悬浮新增按钮');
  check(markup.includes('创建仓库') && markup.includes('加入仓库'), '无团队状态提供创建和加入入口');
  check(markup.includes('+{{memberOverflow}}') && markup.includes('mode="aspectFit"'), '头像组显示 +N 并保持像素头像比例');
  check(styles.includes('env(safe-area-inset-bottom)') && styles.includes('@media (max-width: 360px)'), '底部安全区和窄屏响应式已处理');
  check(!markup.includes('/assets/brand/warehouse-go-mark.png') && !styles.includes('.inv-brand-mark'), '品牌标题不再显示纸盒图标');
  check(markup.includes('<text class="inv-brand-title">口袋</text>') &&
    markup.includes('<text class="inv-brand-title inv-brand-box">Box</text>') &&
    styles.includes('.inv-brand-box') && styles.includes('margin-left: 5rpx') &&
    styles.includes('#D9272E'), '品牌标题Go使用带微小间距的独立深红色');
  check(markup.includes('/assets/icons/stat-all.png') && markup.includes('/assets/icons/stat-low.png') && markup.includes('/assets/icons/stat-out.png'), '统计卡使用明确的业务图标');
  check(markup.includes('inv-fab-core') && markup.includes('inv-fab-plus--spinning'), '悬浮按钮使用居中的红色核心和独立加号层');
  check(!markup.includes('inv-fab-arrow') && !markup.includes('inv-fab-arc') && !markup.includes('inv-fab-rotor'), '悬浮按钮不再渲染箭头和分段圆弧');
  check(styles.includes('@keyframes inv-fab-plus-spin') && inventory.includes('FAB_ANIMATION_MS'), '仅加号旋转一周后进入新增流程');
  check(teamMarkup.includes('{{teamInitial}}') && !teamMarkup.includes('>轻</view>'), '团队标识不再写死为“轻”');
  check(teamPage.includes('utils.getTeamInitial(teamName)'), '团队标识跟随当前团队名刷新');
  check(!profileMarkup.includes('handleDisbandTeam') && !profileMarkup.includes('danger-warning-icon'), '个人页不再渲染解散入口和警告图标');
  check(teamMarkup.indexOf('danger-filled-button') > teamMarkup.indexOf('danger-section'), '解散入口位于团队页最底部危险操作区');
  check(teamMarkup.includes('bindtap="handleDisbandTeam"') && teamPage.includes('executeDisbandTeam(confirmTeamName)'), '团队页承接完整解散确认流程');
  check(/\.danger-filled-button\s*\{[\s\S]*?background: #E21D2B;[\s\S]*?color: #FFFFFF;/.test(teamStyles), '解散入口使用近通栏红底白字造型');
  check(config.navigationStyle === 'custom', '顶部按微信安全区使用自定义导航布局');
  check(app.pages.includes('pages/inventory/inventory'), 'inventory 页面仍正确注册');
  check(!app.tabBar.custom && app.tabBar.list.length === 4, '保持原生四项 TabBar');
  check(app.tabBar.selectedColor === '#E21D2B' && app.tabBar.list[1].text === '出入库', '原生 TabBar 使用红色选中态和完整业务名称');
  app.tabBar.list.forEach((item) => {
    check(fs.existsSync(path.join(root, 'miniprogram', item.iconPath)), 'TabBar 默认图标存在: ' + item.iconPath);
    check(fs.existsSync(path.join(root, 'miniprogram', item.selectedIconPath)), 'TabBar 选中图标存在: ' + item.selectedIconPath);
  });

  const forbiddenNames = ['admin' + 'Note', 'open' + 'Id', 'user' + 'Id'];
  forbiddenNames.forEach((name) => {
    check(!inventory.includes(name) && !helper.includes(name) && !markup.includes(name), '首页不得保存或渲染 ' + name);
  });
  check(!inventory.includes('wx.cloud.database'), '首页不直接访问数据库');

  const changed = childProcess.execFileSync('git', ['diff', '--name-only'], {
    cwd: root,
    encoding: 'utf8'
  }).trim().split(/\r?\n/).filter(Boolean);
  check(!changed.some((file) => file.startsWith('cloudfunctions/product-image-cleanup-worker/')), '本阶段不修改图片 Worker');
  check(!changed.some((file) => file.startsWith('database/')), '本阶段不修改集合、索引或权限');
  check(!changed.some((file) => file.includes('stock_records')), '本阶段不修改 stock_records');
  const themeScan = childProcess.spawnSync('git', ['grep', '-n', '-E', '#078B4B|#06713E|#EAF6EF|#8BBE9F', '--', 'miniprogram/*.wxss', 'miniprogram/**/*.wxss'], {
    cwd: root,
    encoding: 'utf8'
  });
  check(themeScan.status === 1 && !themeScan.stdout.trim(), '全部页面不得残留旧绿色主色变量');

  const testCount = fs.readdirSync(path.join(root, 'tests')).filter((file) => file.endsWith('.test.js')).length;
  equal(testCount, 28, '测试文件数应随 2C7D1 增加到 28');
  const localWip = childProcess.execFileSync('git', ['rev-parse', 'wip/2c7b-ui-20260719'], { cwd: root, encoding: 'utf8' }).trim();
  const remoteWip = childProcess.execFileSync('git', ['rev-parse', 'origin/wip/2c7b-ui-20260719'], { cwd: root, encoding: 'utf8' }).trim();
  equal(localWip, '72896795fbc5bb7644676ef49ae071e26604d7e2', '本地 WIP 指针不得变化');
  equal(remoteWip, localWip, '远端 WIP 指针不得变化');
}

async function run() {
  testTeamInitial();
  testSafeMemberGroup();
  await testTeamIsolation();
  await testProductIsolation();
  await testInteractionsAndPermissions();
  testStaticBoundaries();
  check(checks >= 45, '2C7C1 专项检查数量不足');
  console.log('stage2c7c1 tests passed: ' + checks + ' checks');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
