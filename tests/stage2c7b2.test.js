const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { ApiError, ERROR_CODES } = require('../cloudfunctions/warehouse-api/common/errors.js');
const { createMembershipId } = require('../cloudfunctions/warehouse-api/common/idempotency.js');
const { ACTION_HANDLERS } = require('../cloudfunctions/warehouse-api/router.js');
const {
  leaveTeam,
  cancelJoinApplication,
  disbandTeam
} = require('../cloudfunctions/warehouse-api/modules/team/member-service.js');
const { requireCurrentTeamAccess } = require('../cloudfunctions/warehouse-api/common/permissions.js');
const { applyToJoin } = require('../cloudfunctions/warehouse-api/modules/team/invite-service.js');
const teamContext = require('../miniprogram/utils/team-context.js');
const clientTeamService = require('../miniprogram/services/team-service.js');
const teamPageUtils = require('../miniprogram/pages/team/team-utils.js');

const IDS = {
  owner: 'user_owner_2c7b2',
  admin: 'user_admin_2c7b2',
  viewer: 'user_viewer_2c7b2',
  pending: 'user_pending_2c7b2',
  other: 'user_other_2c7b2',
  teamA: 'team_alpha_2c7b2',
  teamB: 'team_beta_2c7b2',
  teamC: 'team_gamma_2c7b2'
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
    warehouse_products: new Map(),
    stock_records: new Map(),
    product_image_assets: new Map()
  };
  const originalCollections = Object.keys(documents).sort();
  let clock = 0;

  function put(collection, document) {
    documents[collection].set(document._id, Object.assign({}, document));
  }
  function warehouseId(teamId) {
    return 'warehouse_' + teamId.slice(5);
  }
  function addUser(id, currentTeamId) {
    put('users', {
      _id: id,
      openId: 'openid_' + id,
      displayName: id,
      status: 'active',
      currentTeamId: currentTeamId || '',
      currentWarehouseId: currentTeamId ? warehouseId(currentTeamId) : ''
    });
  }
  function addTeam(teamId, ownerId, status) {
    put('teams', {
      _id: teamId,
      name: 'Team ' + teamId,
      ownerId,
      status: status || 'active',
      defaultWarehouseId: warehouseId(teamId)
    });
    put('warehouses', {
      _id: warehouseId(teamId),
      teamId,
      name: 'Warehouse ' + teamId,
      status: status || 'active',
      isDefault: true
    });
  }
  function addMembership(teamId, userId, role, status, extra) {
    const id = createMembershipId(teamId, userId);
    put('team_members', Object.assign({
      _id: id,
      teamId,
      userId,
      role,
      status,
      joinedAt: status === 'active' ? new Date('2026-07-01T00:00:00Z') : null,
      appliedAt: status === 'pending' ? new Date('2026-07-02T00:00:00Z') : null,
      createdAt: new Date('2026-07-01T00:00:00Z'),
      updatedAt: new Date('2026-07-01T00:00:00Z'),
      removedAt: null,
      removalReason: '',
      adminNote: teamId + ' private note'
    }, extra || {}));
    return id;
  }

  addTeam(IDS.teamA, IDS.owner);
  addTeam(IDS.teamB, IDS.other);
  addTeam(IDS.teamC, IDS.other);
  addUser(IDS.owner, IDS.teamA);
  addUser(IDS.admin, IDS.teamA);
  addUser(IDS.viewer, IDS.teamA);
  addUser(IDS.pending, IDS.teamB);
  addUser(IDS.other, IDS.teamB);
  addMembership(IDS.teamA, IDS.owner, 'owner', 'active');
  addMembership(IDS.teamA, IDS.admin, 'admin', 'active');
  addMembership(IDS.teamA, IDS.viewer, 'viewer', 'active');
  addMembership(IDS.teamA, IDS.pending, 'viewer', 'pending', { inviteId: 'invite_a' });
  addMembership(IDS.teamB, IDS.admin, 'viewer', 'active');
  addMembership(IDS.teamB, IDS.owner, 'admin', 'active');
  addMembership(IDS.teamB, IDS.other, 'owner', 'active');
  addMembership(IDS.teamC, IDS.pending, 'viewer', 'pending', { inviteId: 'invite_c' });
  put('invites', {
    _id: 'invite_a',
    teamId: IDS.teamA,
    code: 'ABC234',
    status: 'active',
    maxUses: 10,
    usedCount: 0,
    expiresAt: new Date(Date.now() + 86400000)
  });
  put('products', { _id: 'product_a', teamId: IDS.teamA, status: 'active', name: 'Product A' });
  put('warehouse_products', { _id: 'wp_a', teamId: IDS.teamA, warehouseId: warehouseId(IDS.teamA), productId: 'product_a', status: 'active' });
  put('stock_records', { _id: 'stock_a', teamId: IDS.teamA, warehouseId: warehouseId(IDS.teamA), quantity: 3 });
  put('product_image_assets', { _id: 'image_a', teamId: IDS.teamA, status: 'bound', productId: 'product_a' });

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
  db.serverDate = () => new Date(Date.UTC(2026, 7, 3, 0, 0, clock++));
  db.runTransaction = async (callback) => callback(source());
  return {
    db,
    documents,
    originalCollections,
    warehouseId,
    user(id) {
      return documents.users.get(id);
    },
    snapshot(collection) {
      return JSON.stringify(Array.from(documents[collection].entries()));
    }
  };
}

async function testLeaveRules() {
  const fixture = createFixture();
  const stockBefore = fixture.snapshot('stock_records');
  const productsBefore = fixture.snapshot('products');
  const otherMembershipBefore = Object.assign({}, fixture.documents.team_members.get(createMembershipId(IDS.teamB, IDS.admin)));
  const result = await leaveTeam(fixture.db, fixture.user(IDS.admin), { requestKey: 'leave_admin_1234' });
  const membership = fixture.documents.team_members.get(createMembershipId(IDS.teamA, IDS.admin));
  check(membership.status === 'removed', 'admin can leave current team');
  check(membership.removalReason === 'member_left', 'leave records member_left reason');
  check(fixture.user(IDS.admin).currentTeamId === IDS.teamB, 'leave switches to next active team');
  check(result.team.id === IDS.teamB && result.warehouse.id === fixture.warehouseId(IDS.teamB), 'leave returns bootstrap for next team');
  assert.deepStrictEqual(fixture.documents.team_members.get(createMembershipId(IDS.teamB, IDS.admin)), otherMembershipBefore);
  checks += 1;
  assert.strictEqual(fixture.snapshot('stock_records'), stockBefore);
  checks += 1;
  assert.strictEqual(fixture.snapshot('products'), productsBefore);
  checks += 1;
  await leaveTeam(fixture.db, fixture.user(IDS.admin), { requestKey: 'leave_admin_1234' });
  check(fixture.documents.team_members.get(createMembershipId(IDS.teamA, IDS.admin)).status === 'removed', 'leave requestKey is idempotent');

  const viewerOnly = createFixture();
  viewerOnly.documents.team_members.get(createMembershipId(IDS.teamB, IDS.admin)).status = 'removed';
  const viewerResult = await leaveTeam(viewerOnly.db, viewerOnly.user(IDS.viewer), { requestKey: 'leave_viewer_123' });
  check(viewerOnly.documents.team_members.get(createMembershipId(IDS.teamA, IDS.viewer)).status === 'removed', 'viewer can leave');
  check(viewerOnly.user(IDS.viewer).currentTeamId === '' && viewerOnly.user(IDS.viewer).currentWarehouseId === '', 'no next team clears pointers');
  check(viewerResult.onboardingRequired === true, 'no next team returns onboarding state');

  await expectCode(() => leaveTeam(createFixture().db, createFixture().user(IDS.owner), { requestKey: 'leave_owner_1234' }), ERROR_CODES.OWNER_CANNOT_LEAVE);
  await expectCode(() => leaveTeam(fixture.db, fixture.user(IDS.pending), { requestKey: 'leave_pending_12' }), ERROR_CODES.NO_ACTIVE_TEAM);
}

async function testJoinCancelRules() {
  const fixture = createFixture();
  const currentBefore = Object.assign({}, fixture.user(IDS.pending));
  await cancelJoinApplication(fixture.db, fixture.user(IDS.pending), {
    targetTeamId: IDS.teamC,
    requestKey: 'cancel_join_1234'
  });
  const cancelled = fixture.documents.team_members.get(createMembershipId(IDS.teamC, IDS.pending));
  check(cancelled.status === 'removed', 'pending can cancel own join request');
  check(cancelled.removalReason === 'join_cancelled', 'cancel records join_cancelled reason');
  assert.deepStrictEqual(fixture.user(IDS.pending), currentBefore);
  checks += 1;
  check(fixture.documents.team_members.get(createMembershipId(IDS.teamA, IDS.pending)).status === 'pending', 'cancel does not affect other pending requests');
  await cancelJoinApplication(fixture.db, fixture.user(IDS.pending), {
    targetTeamId: IDS.teamC,
    requestKey: 'cancel_join_1234'
  });
  check(fixture.documents.team_members.get(createMembershipId(IDS.teamC, IDS.pending)).status === 'removed', 'cancel requestKey is idempotent');
  await expectCode(() => cancelJoinApplication(fixture.db, fixture.user(IDS.admin), {
    targetTeamId: IDS.teamA,
    requestKey: 'cancel_active_123'
  }), ERROR_CODES.MEMBERSHIP_NOT_PENDING);
  await expectCode(() => cancelJoinApplication(fixture.db, fixture.user(IDS.other), {
    targetTeamId: IDS.teamC,
    requestKey: 'cancel_other_123'
  }), ERROR_CODES.MEMBER_NOT_FOUND);
}

async function testDisbandRules() {
  const fixture = createFixture();
  const stockBefore = fixture.snapshot('stock_records');
  const productsBefore = fixture.snapshot('products');
  const membersBeforeCount = fixture.documents.team_members.size;
  const imagesBefore = fixture.snapshot('product_image_assets');
  const teamName = fixture.documents.teams.get(IDS.teamA).name;
  await expectCode(() => disbandTeam(fixture.db, fixture.user(IDS.owner), {
    confirmTeamName: 'wrong',
    requestKey: 'disband_bad_123'
  }), ERROR_CODES.INVALID_INPUT);
  check(fixture.documents.teams.get(IDS.teamA).status === 'active', 'failed disband leaves team active');

  const result = await disbandTeam(fixture.db, fixture.user(IDS.owner), {
    confirmTeamName: teamName,
    requestKey: 'disband_ok_1234'
  });
  check(fixture.documents.teams.get(IDS.teamA).status === 'deleted', 'owner can logically delete team');
  check(fixture.documents.warehouses.get(fixture.warehouseId(IDS.teamA)).status === 'deleted', 'default warehouse logically deleted');
  check(fixture.user(IDS.owner).currentTeamId === IDS.teamB, 'disband switches owner to next active team');
  check(result.team.id === IDS.teamB, 'disband returns bootstrap for next team');
  check(fixture.documents.team_members.size === membersBeforeCount, 'disband does not physically delete members');
  assert.strictEqual(fixture.snapshot('stock_records'), stockBefore);
  checks += 1;
  assert.strictEqual(fixture.snapshot('products'), productsBefore);
  checks += 1;
  assert.strictEqual(fixture.snapshot('product_image_assets'), imagesBefore);
  checks += 1;
  await expectCode(() => requireCurrentTeamAccess(fixture.db, Object.assign({}, fixture.user(IDS.viewer), {
    currentTeamId: IDS.teamA,
    currentWarehouseId: fixture.warehouseId(IDS.teamA)
  })), ERROR_CODES.TEAM_NOT_ACTIVE);
  await expectCode(() => applyToJoin(fixture.db, fixture.user(IDS.other), {
    code: 'ABC234',
    requestKey: 'join_deleted_123'
  }), ERROR_CODES.TEAM_NOT_ACTIVE);
  await disbandTeam(fixture.db, fixture.user(IDS.owner), {
    confirmTeamName: teamName,
    requestKey: 'disband_ok_1234'
  });
  check(fixture.documents.teams.get(IDS.teamA).status === 'deleted', 'disband requestKey is idempotent');

  await expectCode(() => disbandTeam(createFixture().db, createFixture().user(IDS.admin), {
    confirmTeamName: teamName,
    requestKey: 'disband_admin_12'
  }), ERROR_CODES.FORBIDDEN);
  await expectCode(() => disbandTeam(createFixture().db, createFixture().user(IDS.viewer), {
    confirmTeamName: teamName,
    requestKey: 'disband_viewer_1'
  }), ERROR_CODES.FORBIDDEN);

  const ownerOnly = createFixture();
  ownerOnly.documents.team_members.get(createMembershipId(IDS.teamB, IDS.owner)).status = 'removed';
  const noTeam = await disbandTeam(ownerOnly.db, ownerOnly.user(IDS.owner), {
    confirmTeamName: ownerOnly.documents.teams.get(IDS.teamA).name,
    requestKey: 'disband_no_next'
  });
  check(ownerOnly.user(IDS.owner).currentTeamId === '' && ownerOnly.user(IDS.owner).currentWarehouseId === '', 'disband clears pointers when no next team');
  check(noTeam.onboardingRequired === true, 'disband with no next team returns onboarding');
}

function testClientAndStaticRules() {
  assert.deepStrictEqual(clientTeamService.buildJoinCancelPayload({
    targetTeamId: IDS.teamA,
    requestKey: 'cancel_client_1',
    role: 'owner',
    userId: IDS.other
  }), { targetTeamId: IDS.teamA, requestKey: 'cancel_client_1' });
  checks += 1;
  assert.deepStrictEqual(clientTeamService.buildDisbandPayload({
    confirmTeamName: 'Team A',
    requestKey: 'disband_client',
    owner: true,
    warehouseId: 'forged'
  }), { confirmTeamName: 'Team A', requestKey: 'disband_client' });
  checks += 1;
  check(clientTeamService.leaveTeam.toString().includes('normalizeRequiredBootstrapResult'), 'client leave normalizes bootstrap');
  check(teamPageUtils.getPagePermissionFlags('owner').canDisbandTeam === true, 'owner sees disband permission on team page');
  check(teamPageUtils.getPagePermissionFlags('admin').canDisbandTeam !== true, 'admin cannot see disband permission');
  check(teamPageUtils.getPagePermissionFlags('viewer').canDisbandTeam !== true, 'viewer cannot see disband permission');

  const globalData = {
    currentMembership: { role: 'owner' },
    currentTeam: { id: IDS.teamA },
    currentWarehouse: { id: 'warehouse_alpha' },
    currentRole: 'owner',
    teamContextVersion: 9,
    productListCache: ['old']
  };
  const oldVersion = teamContext.capture(globalData);
  teamContext.commitIdentity(globalData, {
    membership: { role: 'admin' },
    team: { id: IDS.teamB },
    warehouse: { id: 'warehouse_beta' }
  });
  check(!teamContext.isCurrent(globalData, oldVersion), 'old async response is isolated after context changes');
  check(globalData.productListCache === null, 'team cache is cleared after context changes');

  const root = path.resolve(__dirname, '..');
  const router = fs.readFileSync(path.join(root, 'cloudfunctions/warehouse-api/router.js'), 'utf8');
  check(router.includes("'team.leave'") && router.includes("'team.join.cancel'") && router.includes("'team.disband'"), 'router registers new actions');
  const serviceSource = fs.readFileSync(
    path.join(root, 'cloudfunctions/warehouse-api/modules/team/member-service.js'),
    'utf8'
  );
  check(!serviceSource.includes('collection(COLLECTIONS.STOCK_RECORDS).doc'), 'stage does not write stock_records');
  check(!serviceSource.includes('collection(COLLECTIONS.PRODUCT_IMAGE_ASSETS).doc'), 'stage does not modify image assets');
  const cleanupSource = fs.readFileSync(
    path.join(root, 'cloudfunctions/product-image-cleanup-worker/cleanup-worker.js'),
    'utf8'
  );
  check(!cleanupSource.includes('team.disband'), 'image cleanup worker is untouched by disband flow');
  const databaseSource = fs.readFileSync(
    path.join(root, 'cloudfunctions/warehouse-api/common/database.js'),
    'utf8'
  );
  check(!databaseSource.includes('DISBAND_JOBS') && !databaseSource.includes('JOIN_CANCELS'), 'no new collections added');
  const collections = createFixture().originalCollections;
  assert.deepStrictEqual(collections, [
    'invites',
    'product_image_assets',
    'products',
    'stock_records',
    'team_members',
    'teams',
    'users',
    'warehouse_products',
    'warehouses'
  ]);
  checks += 1;
  check(typeof ACTION_HANDLERS['team.join.cancel'] === 'function', 'join cancel action handler exists');
  check(typeof ACTION_HANDLERS['team.disband'] === 'function', 'disband action handler exists');
}

async function run() {
  await testLeaveRules();
  await testJoinCancelRules();
  await testDisbandRules();
  testClientAndStaticRules();
  check(checks >= 40, 'at least 40 checks covered');
  console.log('stage2c7b2 tests passed: ' + checks + ' checks');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
