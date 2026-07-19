const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const childProcess = require('child_process');
const memberEntry = require('../miniprogram/pages/inventory/inventory-members.js');
const avatarCatalog = require('../miniprogram/constants/member-avatars.js');

const root = path.resolve(__dirname, '..');
let checks = 0;

function check(condition, message) {
  assert.ok(condition, message);
  checks += 1;
}

function equal(actual, expected, message) {
  assert.deepStrictEqual(actual, expected, message);
  checks += 1;
}

function createMember(index, overrides = {}) {
  return Object.assign({
    id: `member_${index}`,
    displayName: `成员${index}`,
    avatarKey: `pixel_${String((index % 12) + 1).padStart(2, '0')}`,
    role: 'viewer',
    status: 'active',
    isCurrentUser: index === 0,
    adminNote: `内部备注${index}`,
    openId: `openid_${index}`,
    userId: `user_${index}`,
    _id: `database_${index}`
  }, overrides);
}

function buildMembers(count) {
  return Array.from({ length: count }, (_, index) => createMember(index));
}

function testDisplayModels() {
  const zero = memberEntry.buildMemberEntryModel({ members: [] });
  equal(zero, { visibleMembers: [], total: 0, overflow: 0 }, '0人模型不正确');

  for (const count of [1, 2, 3]) {
    const model = memberEntry.buildMemberEntryModel({ members: buildMembers(count) });
    equal(model.visibleMembers.length, count, `${count}人头像数量不正确`);
    equal(model.total, count, `${count}人总数不正确`);
    equal(model.overflow, 0, `${count}人不应显示溢出数`);
  }

  const four = memberEntry.buildMemberEntryModel({ members: buildMembers(4) });
  equal(four.visibleMembers.length, 3, '4人时应只显示3个头像');
  equal(four.total, 4, '4人总数不正确');
  equal(four.overflow, 1, '4人时应显示+1');

  const ten = memberEntry.buildMemberEntryModel({ members: buildMembers(10) });
  equal(ten.visibleMembers.length, 3, '10人时应只显示3个头像');
  equal(ten.total, 10, '10人总数不正确');
  equal(ten.overflow, 7, '10人时应显示+7');

  const many = memberEntry.buildMemberEntryModel({ members: buildMembers(150) });
  equal(many.visibleMembers.length, 3, '超过100人时可见头像仍不得超过3个');
  equal(many.total, 150, '超过100人的响应应安全计数');
  equal(many.overflow, 147, '超过100人的+N计算不正确');

  const filtered = memberEntry.buildMemberEntryModel({
    members: [
      createMember(1),
      createMember(2, { status: 'pending' }),
      createMember(3, { status: 'removed' }),
      createMember(4, { status: 'rejected' })
    ]
  });
  equal(filtered.total, 1, 'pending/removed/rejected不得计入正式成员');
  equal(filtered.visibleMembers[0].id, 'member_1', '正式成员顺序或过滤不正确');

  const ordered = memberEntry.buildMemberEntryModel({
    members: [createMember(8), createMember(3), createMember(6), createMember(1)]
  });
  equal(
    ordered.visibleMembers.map((member) => member.id),
    ['member_8', 'member_3', 'member_6'],
    '首页必须保留服务端成员顺序'
  );

  const missingAvatar = memberEntry.mapActiveMember(
    createMember(22, { id: 'stable_member', avatarKey: '' })
  );
  equal(
    missingAvatar.avatarKey,
    avatarCatalog.getStableAvatarKey('stable_member'),
    '缺失avatarKey应使用稳定默认头像'
  );
  const invalidAvatar = memberEntry.mapActiveMember(
    createMember(23, { id: 'invalid_member', avatarKey: 'pixel_99' })
  );
  equal(
    invalidAvatar.avatarKey,
    avatarCatalog.getStableAvatarKey('invalid_member'),
    '非法avatarKey应使用稳定默认头像'
  );

  const projected = memberEntry.mapActiveMember(createMember(5));
  equal(
    Object.keys(projected),
    ['id', 'displayName', 'avatarKey', 'avatarPath', 'role', 'isCurrentUser'],
    '首页成员对象必须只保留安全展示字段'
  );
  check(!Object.prototype.hasOwnProperty.call(projected, 'adminNote'), '不得保存adminNote');
  check(!Object.prototype.hasOwnProperty.call(projected, 'openId'), '不得保存openId');
  check(!Object.prototype.hasOwnProperty.call(projected, 'userId'), '不得保存内部userId');
  check(!Object.prototype.hasOwnProperty.call(projected, '_id'), '不得保存数据库_id');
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

function loadInventoryPage(options = {}) {
  const source = fs.readFileSync(
    path.join(root, 'miniprogram/pages/inventory/inventory.js'),
    'utf8'
  );
  const memberCalls = [];
  const productCalls = [];
  const switchCalls = [];
  const toastCalls = [];
  const stopPullCalls = [];
  const teamImplementation = options.listMembers || (() => Promise.resolve({
    members: buildMembers(2),
    total: 2
  }));
  let pageConfig;
  const app = {
    globalData: {
      bootstrapStatus: 'success',
      currentMembership: { role: 'viewer' },
      currentTeam: { id: 'team_1' },
      currentWarehouse: { id: 'warehouse_1', name: '主仓库' },
      currentRole: 'viewer'
    },
    bootstrap: () => Promise.resolve({
      membership: { role: 'viewer' },
      team: { id: 'team_1' },
      warehouse: { id: 'warehouse_1', name: '主仓库' },
      onboardingRequired: false
    })
  };
  const sandbox = {
    Page(config) {
      pageConfig = config;
    },
    getApp: () => app,
    wx: {
      switchTab(config) {
        switchCalls.push(config.url);
        if (options.switchTabFails) config.fail();
      },
      showToast(config) {
        toastCalls.push(config);
      },
      stopPullDownRefresh() {
        stopPullCalls.push(true);
      },
      navigateTo() {},
      reLaunch() {},
      showActionSheet() {}
    },
    require(modulePath) {
      if (modulePath === '../../constants/routes.js') {
        return require('../miniprogram/constants/routes.js');
      }
      if (modulePath === '../../services/team-service.js') {
        return {
          listMembers(filters) {
            memberCalls.push(filters);
            return teamImplementation(filters);
          }
        };
      }
      if (modulePath === '../../services/product-service.js') {
        return {
          listProducts(params) {
            productCalls.push(params);
            return Promise.resolve({ items: [], hasMore: false, nextCursor: null });
          }
        };
      }
      if (modulePath === '../../utils/product-view.js') {
        return {
          PRODUCT_CATEGORIES: ['全部'],
          SEARCH_DEBOUNCE_MS: 300,
          buildListParams: () => ({}),
          normalizeListResponse: (response) => response,
          mergeInventoryItems: (current, items) => current.concat(items || []),
          getLoadedSummary: () => ({ total: 0, lowCount: 0, outCount: 0 }),
          isContextInvalid: () => false,
          getLoadErrorMessage: () => '库存加载失败'
        };
      }
      if (modulePath === '../../constants/member-avatars.js') {
        return avatarCatalog;
      }
      if (modulePath === './inventory-members.js') {
        return memberEntry;
      }
      throw new Error(`unexpected require: ${modulePath}`);
    },
    Promise,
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
  return {
    page,
    app,
    memberCalls,
    productCalls,
    switchCalls,
    toastCalls,
    stopPullCalls
  };
}

async function testPageLifecycle() {
  const deferred = createDeferred();
  const runtime = loadInventoryPage({ listMembers: () => deferred.promise });
  runtime.page.onLoad();
  runtime.page.onShow();
  const duplicatePromise = runtime.page.refreshTeamMembers();
  equal(runtime.memberCalls.length, 1, 'onLoad/onShow/loading期间不得重复请求');
  check(duplicatePromise === runtime.page.memberRequestPromise, '重复请求必须复用同一Promise');
  deferred.resolve({ members: buildMembers(4), total: 4 });
  await runtime.page.memberRequestPromise;
  equal(runtime.page.data.memberEntryStatus, 'ready', '成员请求成功后状态应为ready');
  equal(runtime.page.data.memberAvatars.length, 3, '页面状态最多保存3个可见成员');
  equal(runtime.page.data.memberOverflow, 1, '页面+N状态不正确');
  equal(runtime.productCalls.length, 1, '库存主加载应独立执行');
  equal(runtime.memberCalls[0].status, 'active', '首页必须只请求active成员');
  equal(Object.keys(runtime.memberCalls[0]), ['status'], '首页成员请求不得携带身份字段');

  runtime.page.onShow();
  await runtime.page.memberRequestPromise;
  equal(runtime.memberCalls.length, 2, 'onShow必须刷新成员列表');

  const returnDeferred = createDeferred();
  let returnRequestCount = 0;
  const returning = loadInventoryPage({
    listMembers: () => {
      returnRequestCount += 1;
      return returnRequestCount === 1
        ? returnDeferred.promise
        : Promise.resolve({ members: buildMembers(3), total: 3 });
    }
  });
  returning.page.onLoad();
  returning.page.onShow();
  returning.page.onHide();
  returning.page.onShow();
  equal(returning.memberCalls.length, 1, '旧请求未结束时不得并发刷新');
  returnDeferred.resolve({ members: buildMembers(1), total: 1 });
  await returning.page.memberRequestPromise;
  await Promise.resolve();
  await returning.page.memberRequestPromise;
  equal(returning.memberCalls.length, 2, '从团队页返回后必须顺序刷新最新成员');
  equal(returning.page.data.memberTotal, 3, '返回首页后应使用最新成员响应');

  const failing = loadInventoryPage({
    listMembers: () => Promise.reject(new Error('network disconnected'))
  });
  failing.page.onLoad();
  failing.page.onShow();
  await failing.page.memberRequestPromise;
  await failing.page.preparingPromise;
  equal(failing.page.data.memberEntryStatus, 'error', '成员失败必须进入轻量降级状态');
  equal(failing.page.data.memberAvatars.length, 0, '成员失败不得展示假头像');
  equal(failing.productCalls.length, 1, '成员失败不得阻塞库存商品加载');
  equal(failing.toastCalls.length, 0, '成员失败不得连续弹出Toast');

  const unloadDeferred = createDeferred();
  const unloaded = loadInventoryPage({ listMembers: () => unloadDeferred.promise });
  unloaded.page.onLoad();
  unloaded.page.onUnload();
  unloadDeferred.resolve({ members: buildMembers(2), total: 2 });
  await unloaded.page.memberRequestPromise;
  equal(unloaded.page.data.memberEntryStatus, 'loading', '页面卸载后不得继续setData');

  const refresh = loadInventoryPage();
  refresh.page.onLoad();
  await refresh.page.memberRequestPromise;
  await refresh.page.onPullDownRefresh();
  equal(refresh.memberCalls.length, 2, '下拉刷新必须重新读取成员');
  equal(refresh.stopPullCalls.length, 1, '下拉刷新结束必须停止刷新动画');

  const navigation = loadInventoryPage();
  navigation.page.onLoad();
  navigation.page.openTeamTab();
  navigation.page.openTeamTab();
  equal(navigation.switchCalls, ['/pages/team/team'], '快速重复点击只能switchTab一次');

  const failedNavigation = loadInventoryPage({ switchTabFails: true });
  failedNavigation.page.onLoad();
  failedNavigation.page.openTeamTab();
  equal(failedNavigation.toastCalls.length, 1, '团队Tab跳转失败应轻量提示');
  equal(failedNavigation.page.teamNavigationPending, false, '跳转失败后应允许重试');
}

function testStaticIntegration() {
  const app = JSON.parse(fs.readFileSync(path.join(root, 'miniprogram/app.json'), 'utf8'));
  const inventorySource = fs.readFileSync(
    path.join(root, 'miniprogram/pages/inventory/inventory.js'),
    'utf8'
  );
  const helperSource = fs.readFileSync(
    path.join(root, 'miniprogram/pages/inventory/inventory-members.js'),
    'utf8'
  );
  const markup = fs.readFileSync(
    path.join(root, 'miniprogram/pages/inventory/inventory.wxml'),
    'utf8'
  );
  const routes = app.tabBar.list.map((item) => item.pagePath);
  const labels = app.tabBar.list.map((item) => item.text);

  equal(routes, [
    'pages/inventory/inventory',
    'pages/records/records',
    'pages/team/team',
    'pages/profile/profile'
  ], '四个Tab路由不得改变');
  equal(labels, ['库存', '记录', '团队', '我的'], '四个Tab文字不得改变');
  check(!app.tabBar.custom, '必须保持原生TabBar');
  check(inventorySource.includes("teamService.listMembers({ status: 'active' })"), '应复用成员Service');
  check(!inventorySource.includes('wx.cloud.database'), '首页不得客户端直查数据库');
  check(inventorySource.includes('wx.switchTab({'), '团队入口必须使用wx.switchTab');
  check(inventorySource.includes('url: ROUTES.TEAM'), '团队入口必须使用统一路由常量');
  const teamMethod = inventorySource.slice(
    inventorySource.indexOf('openTeamTab()'),
    inventorySource.indexOf('prepareAndReload(')
  );
  check(!teamMethod.includes('navigateTo'), '不得使用navigateTo打开团队Tab');
  check(markup.includes('bindtap="openTeamTab"'), '整个头像组容器必须可点击');
  check(markup.includes('mode="aspectFit"'), '成员头像必须使用aspectFit');
  check(markup.includes('+{{memberOverflow}}'), '模板必须显示+N');
  check(!inventorySource.includes('Promise.all'), '成员与库存加载不得用Promise.all耦合');
  for (const token of ['adminNote', 'openId', 'userId', '_id']) {
    check(!inventorySource.includes(token), `首页逻辑不得出现${token}`);
    check(!helperSource.includes(token), `安全投影不得出现${token}`);
    check(!markup.includes(token), `首页模板不得渲染${token}`);
  }

  const iconPaths = app.tabBar.list.flatMap((item) => [item.iconPath, item.selectedIconPath]);
  equal(iconPaths.length, 8, '原生TabBar必须配置8个图标');
  iconPaths.forEach((iconPath) => {
    check(!/^https?:/i.test(iconPath), `${iconPath}不得使用网络地址`);
    const buffer = fs.readFileSync(path.join(root, 'miniprogram', iconPath));
    equal(buffer.readUInt32BE(16), 48, `${iconPath}宽度必须为48`);
    equal(buffer.readUInt32BE(20), 48, `${iconPath}高度必须为48`);
    equal(buffer[25], 6, `${iconPath}必须为带透明通道的RGBA PNG`);
  });
  app.tabBar.list.forEach((item) => {
    const normal = fs.readFileSync(path.join(root, 'miniprogram', item.iconPath));
    const active = fs.readFileSync(path.join(root, 'miniprogram', item.selectedIconPath));
    equal(normal.readUInt32BE(16), active.readUInt32BE(16), '正常和选中图标宽度必须一致');
    equal(normal.readUInt32BE(20), active.readUInt32BE(20), '正常和选中图标高度必须一致');
    check(!normal.equals(active), '正常和选中图标必须有明确视觉差异');
  });

  const diffFiles = childProcess.execFileSync('git', ['diff', '--name-only'], {
    cwd: root,
    encoding: 'utf8'
  }).trim().split(/\r?\n/).filter(Boolean);
  check(!diffFiles.some((file) => file.startsWith('cloudfunctions/')), '不得修改服务端');
  check(!diffFiles.some((file) => file.includes('stock_records')), '不得修改stock_records');
  check(!fs.existsSync(path.join(root, 'miniprogram/custom-tab-bar')), '不得转换TabBar架构');

  const serviceSource = fs.readFileSync(
    path.join(root, 'miniprogram/services/team-service.js'),
    'utf8'
  );
  check(serviceSource.includes("cloudService.callApi('team.member.list'"), 'Service Action必须保持一致');
  check(!inventorySource.includes('setInterval'), '不得使用轮询');
  check(!inventorySource.includes('WebSocket'), '不得使用WebSocket');
}

async function run() {
  testDisplayModels();
  await testPageLifecycle();
  testStaticIntegration();
  check(checks >= 35, 'stage2c7b专项检查数量不足35项');
  console.log(`stage2c7b tests passed: ${checks} checks`);
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
