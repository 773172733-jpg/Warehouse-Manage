const { ApiError, ERROR_CODES, isApiError } = require('../../common/errors.js');
const { requireOpenId } = require('../../common/auth.js');
const {
  COLLECTIONS,
  getDocument
} = require('../../common/database.js');
const { createUserId, createMembershipId } = require('../../common/idempotency.js');
const { buildBootstrapResponse } = require('../../common/presenters.js');

async function ensureUser(db, context) {
  const openId = requireOpenId(context);

  try {
    const existingResult = await db.collection(COLLECTIONS.USERS)
      .where({ openId })
      .limit(1)
      .get();
    const existingUser = existingResult.data && existingResult.data[0];
    const userId = existingUser ? existingUser._id : createUserId(openId);

    await db.runTransaction(async (transaction) => {
      const existing = await getDocument(transaction, COLLECTIONS.USERS, userId);
      const now = db.serverDate();

      if (existing) {
        if (existing.status !== 'active') {
          throw new ApiError(ERROR_CODES.USER_DISABLED, '当前用户已停用。');
        }
        await transaction.collection(COLLECTIONS.USERS).doc(userId).update({
          data: {
            lastLoginAt: now,
            updatedAt: now
          }
        });
        return { userId };
      }

      await transaction.collection(COLLECTIONS.USERS).doc(userId).set({
        data: {
          openId,
          displayName: '微信用户',
          avatarUrl: '',
          status: 'active',
          currentTeamId: '',
          currentWarehouseId: '',
          createdAt: now,
          updatedAt: now,
          lastLoginAt: now
        }
      });
      return { userId };
    }, 5);

    return getDocument(db, COLLECTIONS.USERS, userId);
  } catch (error) {
    if (isApiError(error)) {
      throw error;
    }
    throw new ApiError(ERROR_CODES.DATABASE_ERROR, '用户初始化失败，请稍后重试。');
  }
}

async function resolveMembershipContext(db, user, membership) {
  if (!membership || membership.userId !== user._id || membership.status !== 'active') {
    return null;
  }
  const team = await getDocument(db, COLLECTIONS.TEAMS, membership.teamId);
  if (!team || team.status !== 'active' || !team.defaultWarehouseId) {
    return null;
  }
  const warehouse = await getDocument(db, COLLECTIONS.WAREHOUSES, team.defaultWarehouseId);
  if (!warehouse || warehouse.teamId !== team._id || warehouse.status !== 'active') {
    return null;
  }
  return { user, membership, team, warehouse };
}

async function getCurrentTeamState(db, user) {
  try {
    if (!user.currentTeamId) {
      return { user, membership: null, team: null, warehouse: null };
    }
    const membership = await getDocument(
      db,
      COLLECTIONS.TEAM_MEMBERS,
      createMembershipId(user.currentTeamId, user._id)
    );
    return await resolveMembershipContext(db, user, membership) ||
      { user, membership: null, team: null, warehouse: null };
  } catch (error) {
    if (isApiError(error)) {
      throw error;
    }
    throw new ApiError(ERROR_CODES.DATABASE_ERROR, '团队状态读取失败，请稍后重试。');
  }
}

async function findDeterministicActiveState(db, user, options = {}) {
  const excludeTeamId = options.excludeTeamId || '';
  let afterId = '';
  while (true) {
    const where = { userId: user._id, status: 'active' };
    if (afterId) {
      where._id = db.command.gt(afterId);
    }
    const result = await db.collection(COLLECTIONS.TEAM_MEMBERS)
      .where(where)
      .orderBy('_id', 'asc')
      .limit(100)
      .get();
    const memberships = result.data || [];
    for (const membership of memberships) {
      if (membership.teamId === excludeTeamId) {
        continue;
      }
      const state = await resolveMembershipContext(db, user, membership);
      if (state) {
        return state;
      }
    }
    if (memberships.length < 100) {
      break;
    }
    afterId = memberships[memberships.length - 1]._id;
  }
  return { user, membership: null, team: null, warehouse: null };
}

async function listPendingApplications(db, user) {
  const result = await db.collection(COLLECTIONS.TEAM_MEMBERS)
    .where({ userId: user._id, status: 'pending' })
    .orderBy('_id', 'asc')
    .limit(20)
    .get();
  const applications = [];
  for (const membership of result.data || []) {
    const team = await getDocument(db, COLLECTIONS.TEAMS, membership.teamId);
    if (team && team.status === 'active') {
      applications.push({
        teamId: team._id,
        teamName: team.name,
        pendingAt: membership.appliedAt || membership.createdAt || null
      });
    }
  }
  return applications;
}

async function getBootstrapTeamState(db, user) {
  const current = await getCurrentTeamState(db, user);
  if (current.team) {
    return current;
  }
  return findDeterministicActiveState(db, user);
}

async function repairCurrentPointers(db, state) {
  const user = state.user;
  const teamId = state.team ? state.team._id : '';
  const warehouseId = state.warehouse ? state.warehouse._id : '';

  if (user.currentTeamId === teamId && user.currentWarehouseId === warehouseId) {
    return { user, stale: false };
  }

  try {
    return await db.runTransaction(async (transaction) => {
      const lockedUser = await getDocument(transaction, COLLECTIONS.USERS, user._id);
      if (!lockedUser || lockedUser.status !== 'active') {
        throw new ApiError(ERROR_CODES.USER_DISABLED, '当前用户不可用。');
      }
      if (lockedUser.currentTeamId !== user.currentTeamId ||
          lockedUser.currentWarehouseId !== user.currentWarehouseId) {
        return { user: lockedUser, stale: true };
      }
      await transaction.collection(COLLECTIONS.USERS).doc(user._id).update({
        data: {
          currentTeamId: teamId,
          currentWarehouseId: warehouseId,
          updatedAt: db.serverDate()
        }
      });
      return {
        user: Object.assign({}, lockedUser, {
          currentTeamId: teamId,
          currentWarehouseId: warehouseId
        }),
        stale: false
      };
    }, 5);
  } catch (error) {
    if (isApiError(error)) {
      throw error;
    }
    throw new ApiError(ERROR_CODES.DATABASE_ERROR, '用户当前团队状态修复失败，请稍后重试。');
  }
}

async function bootstrapCurrentUser(db, context) {
  const user = await ensureUser(db, context);
  let state = await getBootstrapTeamState(db, user);
  let repair = await repairCurrentPointers(db, state);
  if (repair.stale) {
    state = await getBootstrapTeamState(db, repair.user);
    repair = await repairCurrentPointers(db, state);
  }
  state.user = repair.user;
  if (!state.team) {
    state.pendingApplications = await listPendingApplications(db, state.user);
  }
  return buildBootstrapResponse(state);
}

module.exports = {
  ensureUser,
  getCurrentTeamState,
  getBootstrapTeamState,
  resolveMembershipContext,
  findDeterministicActiveState,
  listPendingApplications,
  repairCurrentPointers,
  bootstrapCurrentUser
};
