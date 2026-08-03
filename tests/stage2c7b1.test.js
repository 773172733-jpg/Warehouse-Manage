const assert = require('assert');
const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');
const { ApiError, ERROR_CODES } = require('../cloudfunctions/warehouse-api/common/errors.js');
const {
  createTeamId,
  createWarehouseId,
  createMembershipId
} = require('../cloudfunctions/warehouse-api/common/idempotency.js');
const {
  createTeam,
  listOwnTeams,
  switchTeam
} = require('../cloudfunctions/warehouse-api/modules/team/team-service.js');
const { applyToJoin } = require('../cloudfunctions/warehouse-api/modules/team/invite-service.js');
const { reviewMember } = require('../cloudfunctions/warehouse-api/modules/team/member-service.js');
const {
  getBootstrapTeamState,
  repairCurrentPointers
} = require('../cloudfunctions/warehouse-api/modules/user/user-service.js');
const { requireCurrentTeamAccess } = require('../cloudfunctions/warehouse-api/common/permissions.js');
const {
  validateTeamMineListInput,
  validateTeamSwitchInput
} = require('../cloudfunctions/warehouse-api/common/validators.js');
const teamContext = require('../miniprogram/utils/team-context.js');
const clientTeamService = require('../miniprogram/services/team-service.js');

const IDS = {
  user: 'user_multi_12345678',
  target: 'user_target_12345678',
  targetEmpty: 'user_empty_12345678',
  other: 'user_other_12345678',
  teamA: 'team_alpha_12345678',
  teamB: 'team_beta_12345678',
  teamC: 'team_pending_12345678',
  teamD: 'team_removed_12345678',
  teamDeleted: 'team_deleted_12345678'
};

let checks = 0;
function check(value, message) {
  assert.ok(value, message);
  checks += 1;
}

async function expectCode(callback, code) {
  await assert.rejects(callback, (error) => error instanceof ApiError && error.code === code);
  checks += 1;
}

function createFixture() {
  const documents = {
    users: new Map(),
    teams: new Map(),
    team_members: new Map(),
    warehouses: new Map(),
    invites: new Map(),
    products: new Map(),
    stock_records: new Map()
  };
  const originalCollections = Object.keys(documents).sort();
  let clock = 0;

  function put(collection, document) {
    documents[collection].set(document._id, Object.assign({}, document));
  }

  function addUser(id, currentTeamId, currentWarehouseId) {
    put('users', {
      _id: id,
      openId: 'openid_' + id,
      displayName: id,
      status: 'active',
      currentTeamId: currentTeamId || '',
      currentWarehouseId: currentWarehouseId || ''
    });
  }

  function warehouseId(teamId) {
    return 'warehouse_' + teamId.slice(5);
  }

  function addTeam(teamId, ownerId, status) {
    const whId = warehouseId(teamId);
    put('teams', {
      _id: teamId,
      name: '名称-' + teamId,
      ownerId,
      status: status || 'active',
      defaultWarehouseId: whId
    });
    put('warehouses', {
      _id: whId,
      teamId,
      name: '仓库-' + teamId,
      status: 'active',
      isDefault: true
    });
    return whId;
  }

  function addMembership(teamId, userId, role, status, extra) {
    const id = createMembershipId(teamId, userId);
    put('team_members', Object.assign({
      _id: id,
      teamId,
      userId,
      role,
      status,
      teamNickname: teamId + '-昵称',
      avatarKey: 'pixel_01',
      adminNote: teamId + '-内部备注',
      joinedAt: new Date('2026-07-01T00:00:00.000Z'),
      createdAt: new Date('2026-07-01T00:00:00.000Z'),
      updatedAt: new Date('2026-07-01T00:00:00.000Z')
    }, extra || {}));
    return id;
  }

  const whA = addTeam(IDS.teamA, IDS.user);
  const whB = addTeam(IDS.teamB, IDS.other);
  addTeam(IDS.teamC, IDS.other);
  addTeam(IDS.teamD, IDS.other);
  addTeam(IDS.teamDeleted, IDS.other, 'deleted');
  addUser(IDS.user, IDS.teamA, whA);
  addUser(IDS.target, IDS.teamB, whB);
  addUser(IDS.targetEmpty, '', '');
  addUser(IDS.other, IDS.teamB, whB);
  addMembership(IDS.teamA, IDS.user, 'owner', 'active');
  addMembership(IDS.teamB, IDS.user, 'viewer', 'active');
  addMembership(IDS.teamC, IDS.user, 'viewer', 'pending', {
    appliedAt: new Date('2026-07-02T00:00:00.000Z')
  });
  addMembership(IDS.teamD, IDS.user, 'viewer', 'removed');
  addMembership(IDS.teamDeleted, IDS.user, 'admin', 'active');
  addMembership(IDS.teamB, IDS.target, 'admin', 'active');
  addMembership(IDS.teamB, IDS.other, 'owner', 'active');

  function matches(item, where) {
    return Object.keys(where || {}).every((key) => {
      const actual = key === '_id' ? item._id : item[key];
      const expected = where[key];
      if (expected && typeof expected === 'object' && expected.$gt !== undefined) {
        return actual > expected.$gt;
      }
      return actual === expected;
    });
  }

  function source() {
    return {
      collection(name) {
        const collection = documents[name];
        assert.ok(collection, 'unknown collection ' + name);
        let where = {};
        let limit = Infinity;
        const orders = [];
        const query = {
          doc(id) {
            return {
              async get() {
                return { data: collection.get(id) || null };
              },
              async set({ data }) {
                collection.set(id, Object.assign({ _id: id }, data));
              },
              async update({ data }) {
                const current = collection.get(id);
                assert.ok(current, 'missing ' + name + '/' + id);
                collection.set(id, Object.assign({}, current, data));
              }
            };
          },
          where(value) {
            where = value || {};
            return query;
          },
          orderBy(field, direction) {
            orders.push({ field, direction });
            return query;
          },
          limit(value) {
            limit = value;
            return query;
          },
          async get() {
            const data = Array.from(collection.values()).filter((item) => matches(item, where));
            data.sort((left, right) => {
              for (const order of orders) {
                const a = order.field === '_id' ? left._id : left[order.field];
                const b = order.field === '_id' ? right._id : right[order.field];
                if (a === b) continue;
                const result = a < b ? -1 : 1;
                return order.direction === 'desc' ? -result : result;
              }
              return 0;
            });
            return { data: data.slice(0, limit) };
          }
        };
        return query;
      }
    };
  }

  const db = source();
  db.command = { gt: (value) => ({ $gt: value }) };
  db.serverDate = () => new Date(Date.UTC(2026, 6, 20, 0, 0, clock++));
  db.runTransaction = async (callback) => callback(source());
  return {
    db,
    documents,
    originalCollections,
    addUser,
    addMembership,
    warehouseId,
    user(id) {
      return documents.users.get(id);
    }
  };
}

async function testCreateMultipleTeams() {
  const fixture = createFixture();
  const oldTeam = Object.assign({}, fixture.documents.teams.get(IDS.teamA));
  const requestKey = 'create_second_1234';
  const result = await createTeam(fixture.db, fixture.user(IDS.user), {
    name: '第二团队', warehouseName: '第二仓库', requestKey
  });
  const teamId = createTeamId(IDS.user, requestKey);
  const warehouseId = createWarehouseId(teamId);
  check(result.team.id === teamId, '创建第二团队返回新团队');
  check(fixture.documents.teams.has(teamId), '第二团队已创建');
  check(fixture.documents.warehouses.has(warehouseId), '第二默认仓库已创建');
  check(fixture.documents.team_members.get(createMembershipId(teamId, IDS.user)).role === 'owner', '新团队角色为owner');
  check(fixture.documents.team_members.get(createMembershipId(teamId, IDS.user)).memberCode === '001', '创建者固定成员编号为001');
  check(fixture.documents.teams.get(teamId).nextMemberSequence === 2, '新团队成员编号从002继续');
  check(fixture.user(IDS.user).currentTeamId === teamId, '创建后自动切换');
  check(fixture.user(IDS.user).currentWarehouseId === warehouseId, '创建后同步仓库');
  assert.deepStrictEqual(fixture.documents.teams.get(IDS.teamA), oldTeam);
  checks += 1;
  check(fixture.documents.team_members.get(createMembershipId(IDS.teamA, IDS.user)).status === 'active', '旧关系保留');
}

async function testJoinMultipleTeams() {
  const fixture = createFixture();
  const teamId = 'team_join_12345678';
  fixture.documents.teams.set(teamId, {
    _id: teamId, name: '加入团队', ownerId: IDS.other, status: 'active',
    defaultWarehouseId: fixture.warehouseId(teamId)
  });
  fixture.documents.warehouses.set(fixture.warehouseId(teamId), {
    _id: fixture.warehouseId(teamId), teamId, name: '加入仓库', status: 'active', isDefault: true
  });
  fixture.documents.invites.set('invite_join_12345678', {
    _id: 'invite_join_12345678', teamId, code: 'ABC234', status: 'active',
    expiresAt: new Date(Date.now() + 86400000), maxUses: 10, usedCount: 0
  });
  const originalTeamId = fixture.user(IDS.user).currentTeamId;
  const response = await applyToJoin(fixture.db, fixture.user(IDS.user), {
    code: 'ABC234', requestKey: 'join_second_1234'
  });
  check(response.application.status === 'pending', '其他active团队不阻止申请');
  check(fixture.user(IDS.user).currentTeamId === originalTeamId, '申请不覆盖当前团队');
  check(fixture.documents.team_members.get(createMembershipId(teamId, IDS.user)).role === 'viewer', '申请不继承角色');
  await expectCode(() => applyToJoin(fixture.db, fixture.user(IDS.user), {
    code: 'ABC234', requestKey: 'join_pending_1234'
  }), ERROR_CODES.JOIN_REQUEST_ALREADY_PENDING);
  fixture.documents.team_members.get(createMembershipId(teamId, IDS.user)).status = 'active';
  await expectCode(() => applyToJoin(fixture.db, fixture.user(IDS.user), {
    code: 'ABC234', requestKey: 'join_active_12345'
  }), ERROR_CODES.ALREADY_IN_TEAM);
  const relation = fixture.documents.team_members.get(createMembershipId(teamId, IDS.user));
  relation.status = 'removed';
  relation.applyRequestKey = 'old_removed_1234';
  const reapplied = await applyToJoin(fixture.db, fixture.user(IDS.user), {
    code: 'ABC234', requestKey: 'reapply_new_1234'
  });
  check(reapplied.application.status === 'pending', 'removed允许新请求重新申请');
}

async function testReviewPreservesContext() {
  const fixture = createFixture();
  const inviteId = 'invite_review_12345678';
  fixture.documents.invites.set(inviteId, {
    _id: inviteId, teamId: IDS.teamA, status: 'active', maxUses: 10, usedCount: 0
  });
  const targetMemberId = fixture.addMembership(IDS.teamA, IDS.target, 'viewer', 'pending', { inviteId });
  await reviewMember(fixture.db, fixture.user(IDS.user), {
    memberId: targetMemberId, decision: 'approve', remark: '', requestKey: 'review_keep_1234'
  });
  check(fixture.documents.team_members.get(targetMemberId).status === 'active', '目标关系通过');
  check(fixture.documents.team_members.get(targetMemberId).memberCode === '002', '首位审核通过成员编号为002');
  check(fixture.user(IDS.target).currentTeamId === IDS.teamB, '有效当前团队不被覆盖');
  check(fixture.documents.team_members.get(createMembershipId(IDS.teamB, IDS.target)).role === 'admin', '其他团队角色不变');

  const emptyMemberId = fixture.addMembership(IDS.teamA, IDS.targetEmpty, 'viewer', 'pending', { inviteId });
  await reviewMember(fixture.db, fixture.user(IDS.user), {
    memberId: emptyMemberId, decision: 'approve', remark: '', requestKey: 'review_set_12345'
  });
  check(fixture.user(IDS.targetEmpty).currentTeamId === IDS.teamA, '无有效上下文时设置新团队');
  check(fixture.user(IDS.targetEmpty).currentWarehouseId === fixture.warehouseId(IDS.teamA), '审核同步默认仓库');
  check(fixture.documents.team_members.get(emptyMemberId).memberCode === '003', '后续成员编号顺序递增');
}

async function testListAndSwitch() {
  const fixture = createFixture();
  const first = await listOwnTeams(fixture.db, fixture.user(IDS.user), {
    limit: 1, statuses: ['active', 'pending']
  });
  check(first.items.length === 1 && first.items[0].teamId === IDS.teamA, '当前团队稳定优先');
  check(Boolean(first.nextCursor), '列表返回分页游标');
  const all = [];
  let cursor = '';
  do {
    const page = await listOwnTeams(fixture.db, fixture.user(IDS.user), {
      cursor, limit: 2, statuses: ['active', 'pending']
    });
    all.push(...page.items);
    cursor = page.nextCursor || '';
  } while (cursor && all.length < 20);
  check(all.some((item) => item.teamId === IDS.teamC && !item.canSwitch), 'pending显示但不可切换');
  check(!all.some((item) => item.teamId === IDS.teamD), 'removed不显示');
  check(!all.some((item) => item.teamId === IDS.teamDeleted), 'deleted团队不显示');
  all.forEach((item) => {
    check(!Object.prototype.hasOwnProperty.call(item, 'adminNote'), '列表不返回adminNote');
    check(!Object.prototype.hasOwnProperty.call(item, 'openId'), '列表不返回openId');
    check(!Object.prototype.hasOwnProperty.call(item, 'userId'), '列表不返回userId');
  });

  const switched = await switchTeam(fixture.db, fixture.user(IDS.user), {
    targetTeamId: IDS.teamB, requestKey: 'switch_beta_1234'
  });
  check(switched.team.id === IDS.teamB, '可切换active团队');
  check(switched.membership.role === 'viewer', '切换后使用目标团队角色');
  check(fixture.user(IDS.user).currentWarehouseId === fixture.warehouseId(IDS.teamB), '切换同步默认仓库');
  const userAfterSwitch = Object.assign({}, fixture.user(IDS.user));
  await switchTeam(fixture.db, fixture.user(IDS.user), {
    targetTeamId: IDS.teamB, requestKey: 'switch_beta_1234'
  });
  assert.deepStrictEqual(fixture.user(IDS.user), userAfterSwitch);
  checks += 1;
  await expectCode(() => switchTeam(fixture.db, fixture.user(IDS.user), {
    targetTeamId: IDS.teamC, requestKey: 'switch_pending_12'
  }), ERROR_CODES.MEMBERSHIP_NOT_ACTIVE);
  await expectCode(() => switchTeam(fixture.db, fixture.user(IDS.user), {
    targetTeamId: IDS.teamD, requestKey: 'switch_removed_12'
  }), ERROR_CODES.MEMBERSHIP_NOT_ACTIVE);
  await expectCode(() => switchTeam(fixture.db, fixture.user(IDS.user), {
    targetTeamId: IDS.teamDeleted, requestKey: 'switch_deleted_12'
  }), ERROR_CODES.TEAM_NOT_ACTIVE);
  await expectCode(() => switchTeam(fixture.db, fixture.user(IDS.user), {
    targetTeamId: 'team_foreign_12345678', requestKey: 'switch_foreign_12'
  }), ERROR_CODES.MEMBERSHIP_NOT_ACTIVE);
  check(fixture.user(IDS.user).currentTeamId === IDS.teamB, '失败不改变原指针');
  fixture.documents.warehouses.get(fixture.warehouseId(IDS.teamA)).teamId = IDS.teamB;
  await expectCode(() => switchTeam(fixture.db, fixture.user(IDS.user), {
    targetTeamId: IDS.teamA, requestKey: 'switch_badwh_1234'
  }), ERROR_CODES.WAREHOUSE_NOT_ACTIVE);
}

async function testBootstrapAndStrictAccess() {
  const fixture = createFixture();
  const valid = await getBootstrapTeamState(fixture.db, fixture.user(IDS.user));
  check(valid.team._id === IDS.teamA, 'bootstrap保留有效当前团队');
  fixture.user(IDS.user).currentTeamId = 'team_invalid_12345678';
  fixture.user(IDS.user).currentWarehouseId = 'warehouse_invalid_12345678';
  const fallback = await getBootstrapTeamState(fixture.db, fixture.user(IDS.user));
  const activeIds = [
    createMembershipId(IDS.teamA, IDS.user),
    createMembershipId(IDS.teamB, IDS.user)
  ].sort();
  check(fallback.membership._id === activeIds[0], 'bootstrap按_id确定性回退');
  const repaired = await repairCurrentPointers(fixture.db, fallback);
  check(repaired.user.currentTeamId === fallback.team._id, 'bootstrap修复currentTeamId');
  check(repaired.user.currentWarehouseId === fallback.warehouse._id, 'bootstrap修复currentWarehouseId');

  const onlyPending = createFixture();
  for (const membership of onlyPending.documents.team_members.values()) {
    if (membership.userId === IDS.user && membership.status === 'active') membership.status = 'removed';
  }
  onlyPending.user(IDS.user).currentTeamId = IDS.teamC;
  onlyPending.user(IDS.user).currentWarehouseId = onlyPending.warehouseId(IDS.teamC);
  const noActive = await getBootstrapTeamState(onlyPending.db, onlyPending.user(IDS.user));
  check(!noActive.team && !noActive.warehouse, '仅pending不进入正式仓库');

  const strict = createFixture();
  strict.user(IDS.user).currentTeamId = '';
  strict.user(IDS.user).currentWarehouseId = '';
  await expectCode(
    () => requireCurrentTeamAccess(strict.db, strict.user(IDS.user)),
    ERROR_CODES.NO_ACTIVE_TEAM
  );
  check(strict.documents.team_members.get(createMembershipId(IDS.teamA, IDS.user)).status === 'active', '严格Action未任取第一条active');
}

function testClientContextAndStaticSafety() {
  const globalData = {
    currentTeam: { id: IDS.teamA },
    currentWarehouse: { id: 'warehouse_alpha' },
    currentRole: 'owner',
    teamContextVersion: 4,
    inventoryRefreshRequired: true,
    stockRecordsRefreshRequired: { warehouseProductId: 'old' },
    productListCache: ['old'],
    productImageUrlCache: ['cloud://old']
  };
  const changed = teamContext.commitIdentity(globalData, {
    membership: { role: 'viewer' },
    team: { id: IDS.teamB },
    warehouse: { id: 'warehouse_beta' }
  });
  check(changed && globalData.teamContextVersion === 5, '切换后上下文版本递增');
  check(globalData.productListCache === null && globalData.productImageUrlCache === null, '商品与图片缓存清空');
  check(globalData.stockRecordsRefreshRequired === null && globalData.stockAlertsCache === null, '流水与预警状态清空');
  const unchanged = teamContext.commitIdentity(globalData, {
    membership: { role: 'viewer' },
    team: { id: IDS.teamB },
    warehouse: { id: 'warehouse_beta' }
  });
  check(!unchanged && globalData.teamContextVersion === 5, '相同上下文不递增');
  const oldVersion = teamContext.capture(globalData);
  teamContext.commitIdentity(globalData, {
    membership: { role: 'admin' },
    team: { id: IDS.teamB },
    warehouse: { id: 'warehouse_beta' }
  });
  check(!teamContext.isCurrent(globalData, oldVersion), '旧异步版本被识别为失效');

  assert.deepStrictEqual(clientTeamService.buildTeamSwitchPayload({
    targetTeamId: IDS.teamB,
    requestKey: 'switch_client_12',
    role: 'owner', userId: IDS.other, currentWarehouseId: 'forged'
  }), { targetTeamId: IDS.teamB, requestKey: 'switch_client_12' });
  checks += 1;
  assert.deepStrictEqual(validateTeamMineListInput({ limit: 10 }).statuses, ['active', 'pending']);
  checks += 1;
  assert.throws(
    () => validateTeamSwitchInput({ targetTeamId: IDS.teamB, requestKey: 'switch_valid_12', role: 'owner' }),
    (error) => error.code === ERROR_CODES.FORBIDDEN
  );
  checks += 1;

  const root = path.resolve(__dirname, '..');
  const router = fs.readFileSync(path.join(root, 'cloudfunctions/warehouse-api/router.js'), 'utf8');
  check(router.includes("'team.mine.list'") && router.includes("'team.switch'"), '路由注册两个Action');
  for (const handler of ['mine-list.js', 'switch.js']) {
    const source = fs.readFileSync(path.join(root, 'cloudfunctions/warehouse-api/modules/team', handler), 'utf8');
    check(source.includes('requireUser(db, context)'), handler + '使用可信用户');
    check(!source.includes('context.user'), handler + '不使用context.user');
  }
  const serverSource = fs.readFileSync(
    path.join(root, 'cloudfunctions/warehouse-api/modules/team/team-service.js'), 'utf8'
  );
  check(!serverSource.includes('stock_records'), '切换核心不修改stock_records');
  check(!serverSource.includes('activeTeamId') && !serverSource.includes('activeWarehouseId'), '未新增平行活动字段');
  const appJson = JSON.parse(fs.readFileSync(path.join(root, 'miniprogram/app.json'), 'utf8'));
  check(appJson.pages.includes('pages/team-switch/team-switch'), '最小切换页已注册');
  const databaseSource = fs.readFileSync(
    path.join(root, 'cloudfunctions/warehouse-api/common/database.js'), 'utf8'
  );
  check(!databaseSource.includes('TEAM_CONTEXT') && !databaseSource.includes('SWITCH_REQUESTS'), '未新增集合');
  const wipHead = childProcess.execFileSync(
    'git', ['rev-parse', 'wip/2c7b-ui-20260719'], { cwd: root, encoding: 'utf8' }
  ).trim();
  check(wipHead === '72896795fbc5bb7644676ef49ae071e26604d7e2', 'WIP分支未变化');
}

async function run() {
  await testCreateMultipleTeams();
  await testJoinMultipleTeams();
  await testReviewPreservesContext();
  await testListAndSwitch();
  await testBootstrapAndStrictAccess();
  testClientContextAndStaticSafety();
  check(checks >= 45, '至少覆盖45项');
  console.log('stage2c7b1 tests passed: ' + checks + ' checks');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
